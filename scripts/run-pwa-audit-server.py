"""Loopback only. Disposable web release switches and a local Web Push sink."""
import os
from pathlib import Path
import sys
import threading
from werkzeug.serving import make_server

root = Path(os.environ["TAKT_AUDIT_FIXTURE"]).resolve()
if Path(os.environ["TAKT_DATABASE"]).resolve() != root / "audit.sqlite3" or root == Path.cwd():
    raise SystemExit("An isolated audit directory is required")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app as server
from flask import Response, jsonify, request

app = server.app
app.config.update(TESTING=True, VAPID_PUBLIC_KEY="AQIDBA")
server.push_configured = lambda config: True
server.send_web_push = lambda *args: None
phase = "first"
slow_release = threading.Event()


@app.get("/static/qa-delayed.js")
def delayed_asset():
    def chunks():
        yield b"// pending static\n" * 512
        slow_release.wait(timeout=30)
        yield b"// completed"

    return Response(chunks(), mimetype="application/javascript", headers={"Cache-Control": "public, max-age=600"})


@app.post("/__audit/pwa/<step>")
def change_version(step):
    global phase
    assert step in {"first", "second", "legacy", "incomplete"}
    phase = step
    server.APP_RELEASE = "qa-" + phase
    if phase == "incomplete":
        slow_release.set()
    return jsonify(ok=True)


@app.before_request
def older_server():
    if phase == "incomplete" and request.path == "/static/css/messenger.css":
        return jsonify(error="Missing stylesheet"), 503
    if phase == "legacy" and request.path in {"/api/push/config", "/api/version"}:
        return jsonify(error="Unavailable"), 404


@app.get("/__audit/pwa")
def audit_registrations():
    rows = server.get_db().execute("SELECT user_id, device_id FROM push_subscriptions ORDER BY id")
    return jsonify([dict(row) for row in rows])


http = make_server("127.0.0.1", int(os.environ["PORT"]), app, threaded=True)
thread = threading.Thread(target=http.serve_forever, daemon=True)
thread.start()
try:
    sys.stdin.buffer.read()
finally:
    slow_release.set()
    http.shutdown()
    http.server_close()
