"""Loopback only. Disposable web release switches and a local Web Push sink."""
import gzip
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
shell_requests = {"templates": 0, "errors": 0}


@app.get("/static/qa-delayed.js")
def delayed_asset():
    def chunks():
        yield b"// pending static\n" * 512
        # The browser must activate with this body still pending. Teardown
        # also releases the fixture if an assertion fails.
        slow_release.wait()
        yield b"// completed"

    return Response(chunks(), mimetype="application/javascript", headers={"Cache-Control": "public, max-age=600"})


@app.post("/__audit/pwa/<step>")
def change_version(step):
    global phase
    assert step in {"initial", "first", "second", "legacy", "legacy405", "incomplete"}
    phase = step
    server.APP_RELEASE = "qa-first" if phase == "initial" else "qa-" + phase
    if phase == "initial":
        shell_requests.update(templates=0, errors=0)
    if phase == "second":
        slow_release.set()
    return jsonify(ok=True)


@app.before_request
def simulate_rollout():
    if request.method == "GET" and request.path == "/" and request.args.get("source") == "offline-shell":
        shell_requests["templates"] += 1
        if phase == "initial" and shell_requests["templates"] == 1:
            shell_requests["errors"] += 1
            return jsonify(error="Temporarily unavailable"), 503
    if phase == "incomplete" and request.path == "/static/css/messenger.css":
        shell_requests["errors"] += 1
        return jsonify(error="Missing stylesheet"), 503
    if phase in {"legacy", "legacy405"} and request.path in {"/api/push/config", "/api/version"}:
        return jsonify(error="Unavailable"), 405 if phase == "legacy405" else 404


@app.get("/__audit/pwa/shell")
def audit_shell_fetches():
    return jsonify(shell_requests)


@app.after_request
def mark_served_assets(response):
    # A new query string alone does not prove the browser applied new bytes.
    if request.method != "GET" or response.status_code != 200:
        return response
    version = server.APP_RELEASE
    if request.path == "/static/js/boot.js":
        marker = f'\n;document.documentElement.dataset.auditScript="{version}";\n'
    elif request.path == "/static/css/messenger.css":
        marker = f'\n:root{{--takt-audit-style:{version}}}\n'
    else:
        return response
    response.direct_passthrough = False
    body = response.get_data()
    compressed = response.headers.get("Content-Encoding") == "gzip"
    body = (gzip.decompress(body) if compressed else body) + marker.encode("ascii")
    response.set_data(gzip.compress(body, mtime=0) if compressed else body)
    response.add_etag(overwrite=True)
    return response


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
