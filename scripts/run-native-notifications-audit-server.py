"""Isolated browser audit: real FCM endpoints, an in-memory provider sink."""
import os
from pathlib import Path
import sys
import threading
from werkzeug.serving import make_server

repo = Path(__file__).resolve().parents[1]
fixture = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
assert fixture.is_relative_to(repo / 'output' / 'ui-audit')
assert fixture.name.startswith('native-notifications-')
assert Path(os.environ['TAKT_DATABASE']).resolve() == fixture / 'audit.sqlite3'
assert os.environ.get('TAKT_PRODUCTION') == '0'
assert not os.environ.get('TAKT_FCM_SERVICE_ACCOUNT_B64')
assert not os.environ.get('TAKT_VAPID_PRIVATE_KEY')
sys.path.insert(0, str(repo))
import app as app_module
from flask import jsonify, request

app = app_module.app
captured = []
lock = threading.Lock()
app_module.fcm_configured = lambda _config: True


def capture_push(_config, token, payload):
    assert token.startswith('fcm:isolated-browser-audit-')
    with lock:
        captured.append(dict(payload))


app_module.send_fcm_push = capture_push


@app.get('/__audit/native-notifications')
def notification_snapshot():
    with lock:
        sent = list(captured)
    db = app_module.get_db()
    registrations = [dict(row) for row in db.execute(
        'SELECT user_id,device_id,read_sync FROM native_push_subscriptions ORDER BY id')]
    return jsonify({'registrations': registrations, 'sent': sent})


@app.post('/__audit/feed-publication')
def feed_publication():
    data = request.get_json()
    assert data['key'] in ('news', 'memes')
    db = app_module.get_db()
    feed = db.execute('SELECT id FROM chats WHERE feed_key=?', (data['key'],)).fetchone()
    bot = db.execute('SELECT id FROM users WHERE platform_user_id=?', ('takt:feed:' + data['key'],)).fetchone()
    assert feed and bot
    message = db.execute('INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(?,?,?,?)',
                         (feed['id'], bot['id'], data['body'], app_module.utc_now())).lastrowid
    db.commit()
    app_module.deliver_push_for_message(app.config, feed['id'], message, bot['id'])
    return jsonify({'message_id': message, 'chat_id': feed['id']})


server = make_server('127.0.0.1', int(os.environ['PORT']), app, threaded=True)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    sys.stdin.buffer.read()
finally:
    server.shutdown()
    server.server_close()
