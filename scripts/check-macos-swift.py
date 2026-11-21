"""Exercise the real Swift client against an isolated Flask/SQLite instance.

No production credentials, network destinations, files or messages are used.
Run with python3 scripts/check-macos-swift.py. Compilation is macOS only.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
fixture = Path(tempfile.mkdtemp(prefix="takt-swift-check-"))
os.environ.update(TAKT_DATABASE=str(fixture / "test.sqlite3"), TAKT_UPLOAD_FOLDER=str(fixture / "uploads"),
                  TAKT_BACKUP_FOLDER=str(fixture / "backups"), TAKT_PRIVATE_DOWNLOAD_FOLDER=str(fixture / "downloads"),
                  TAKT_SECRET_KEY="isolated-swift-integration-fixture", TAKT_PRODUCTION="0", TAKT_DEMO_MODE="0",
                  TAKT_COOKIE_SECURE="0", TAKT_FEEDS_ENABLED="0", TAKT_FEEDS_POLLING_ENABLED="0",
                  TAKT_AI_SERVICE_URL="", TAKT_AI_SERVICE_TOKEN="", TAKT_HOST="127.0.0.1",
                  TAKT_VAPID_PRIVATE_KEY="", TAKT_FCM_SERVICE_ACCOUNT_B64="", TAKT_ALERT_WEBHOOK_URL="")
sys.path.insert(0, str(ROOT))
from flask import jsonify, request
from werkzeug.serving import make_server, WSGIRequestHandler
from app import app, get_db, utc_now

app.config.update(TESTING=True, RATE_LIMIT_MUTATIONS=1000)
control = {"drop_send": False, "delay_send": False, "delay_history": False, "fail_second_file": False, "delay_draft": False}

@app.before_request
def fail_partial_album():
    if request.method == "PUT" and request.path.endswith("/draft") and control["delay_draft"]:
        control["delay_draft"] = False
        time.sleep(0.7)
    if request.method == "POST" and request.path.endswith("/attachments") and control["fail_second_file"] and request.form.get("position") == "1":
        control["fail_second_file"] = False
        return jsonify(error="Тест: соединение потеряно перед вторым файлом"), 503

@app.post("/api/test/control")
def test_control():
    values = request.get_json() or {}
    for key in control:
        if key in values:
            control[key] = bool(values[key])
    return jsonify(ok=True)

@app.after_request
def simulate_connection_failure(response):
    if request.method == "GET" and request.path.endswith("/messages") and control["delay_history"]:
        control["delay_history"] = False
        time.sleep(0.7)
    if request.method == "POST" and request.path.endswith("/messages") and response.status_code in (200, 201):
        if control["delay_send"]:
            control["delay_send"] = False
            time.sleep(0.7)
        if control["drop_send"]:
            control["drop_send"] = False
            failure = jsonify(error="Тест: ответ потерян после сохранения сообщения")
            failure.status_code = 503
            return failure
    return response

@app.post("/api/test/message-event")
def message_event():
    from app import emit_chat_event
    values = request.get_json()
    db = get_db()
    message = db.execute("SELECT chat_id FROM messages WHERE id=?", (int(values["id"]),)).fetchone()
    action = values["action"]
    if action == "message-deleted":
        db.execute("UPDATE messages SET body='', deleted_at=? WHERE id=?", (utc_now(), int(values["id"])))
    else:
        db.execute("UPDATE messages SET body='Изменённая старая история', edited_at=? WHERE id=?", (utc_now(), int(values["id"])))
    emit_chat_event(db, int(message["chat_id"]), "chat", {"action": action, "message_id": int(values["id"])})
    db.commit()
    return jsonify(ok=True)

client = app.test_client()
for name in ("swift_alice", "swift_boris", "swift_carol"):
    result = client.post("/api/auth/register", json={"username": name, "password": "Fixture-pass-2026!", "display_name": name})
    assert result.status_code == 201, result.get_json()
result = client.post("/api/auth/login", json={"username": "swift_alice", "password": "Fixture-pass-2026!"})
csrf = result.get_json()["csrf_token"]
headers = {"X-CSRF-Token": csrf}
chat = client.post("/api/chats", json={"kind": "direct", "usernames": ["swift_boris"]}, headers=headers).get_json()["chat"]
other = client.post("/api/chats", json={"kind": "direct", "usernames": ["swift_carol"]}, headers=headers).get_json()["chat"]
with app.app_context():
    db = get_db()
    boris = db.execute("SELECT id FROM users WHERE username='swift_boris'").fetchone()[0]
    now = utc_now()
    db.executemany("INSERT INTO messages (chat_id,sender_id,body,kind,created_at) VALUES (?,?,?,'text',?)",
                   [(chat["id"], boris, f"Старая история номер {n}" + (" уникальная ёлочка" if n == 3 else ""), now) for n in range(130)])
    db.commit()

class QuietHandler(WSGIRequestHandler):
    def log_request(self, *args, **kwargs):
        pass

server = make_server("127.0.0.1", 0, app, threaded=True, request_handler=QuietHandler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    result = subprocess.run(["swift", "run", "--package-path", str(ROOT / "macos-native"), "TaktMacChecks", "--integration", f"http://127.0.0.1:{server.server_port}"], cwd=ROOT)
    raise SystemExit(result.returncode)
finally:
    server.shutdown(); server.server_close()
    # Keep only this small isolated fixture for diagnosis; no cache cleanup.
