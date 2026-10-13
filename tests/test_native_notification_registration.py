"""Android registration and per-chat silence remain independent."""
import app as app_module
from test_app import auth_headers, demo_login, make_test_app


def native_fixture(tmp_path, monkeypatch):
    sent = []
    monkeypatch.setattr(app_module, 'fcm_configured', lambda _config: True)
    monkeypatch.setattr(app_module, 'send_fcm_push', lambda _config, token, payload: sent.append((token, payload)))
    # Explicit delivery below avoids racing the asynchronous scheduler.
    monkeypatch.setattr(app_module, 'schedule_push_for_message', lambda *_args: None)
    application = make_test_app(tmp_path, FEEDS_ENABLED=True, FEEDS_POLLING_ENABLED=False)
    client = application.test_client()
    client.environ_base['HTTP_X_TAKT_FEATURES'] = 'feeds-v1'
    device = 'android-regression-device-0123456789'
    headers = auth_headers(demo_login(client, device)) | {'X-Takt-Device-Id': device}
    token = 'fcm:isolated-regression-token-' + 'A' * 64
    registered = client.put('/api/push/native', headers=headers, json={
        'platform': 'android', 'token': token, 'read_sync': True,
    })
    assert registered.status_code == 200
    user_id = client.get('/api/state').get_json()['current_user']['id']
    return application, client, headers, device, token, user_id, registered.get_json()['registration_key'], sent


def test_native_test_notification_matches_the_registered_recipient(tmp_path, monkeypatch):
    _application, client, headers, _device, token, user_id, _key, sent = native_fixture(tmp_path, monkeypatch)
    assert client.post('/api/push/native/test', headers=headers, json={}).status_code == 200
    assert sent[-1][0] == token
    payload = sent[-1][1]
    # NotificationAccountPolicy requires this for test pushes too; do not bypass
    # its account boundary just because force_show is requested.
    assert payload.get('user_id') == user_id
    assert payload['force_show'] == 'true'


def test_personal_mute_and_default_muted_feeds_preserve_the_android_registration(tmp_path, monkeypatch):
    application, client, headers, device, token, user_id, _key, sent = native_fixture(tmp_path, monkeypatch)
    feed = client.post('/api/feeds/news/subscribe', headers=headers, json={}).get_json()['chat']
    assert feed['notification_mode'] == 'muted'
    sender = application.test_client()
    response = sender.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'})
    assert response.status_code == 200
    sender_headers = auth_headers(response.get_json()['csrf_token'])
    sender_id = sender.get('/api/state').get_json()['current_user']['id']
    direct_id = 1
    assert client.patch('/api/notifications/settings', headers=headers, json={
        'chat_id': direct_id, 'chat_mode': 'muted', 'timezone': 'UTC',
    }).status_code == 200
    message = sender.post(f'/api/chats/{direct_id}/messages', headers=sender_headers,
                          json={'body': 'Muted direct', 'client_id': 'muted-direct'}).get_json()['message']
    app_module.deliver_push_for_message(application.config, direct_id, message['id'], sender_id)
    assert sent == []
    with application.app_context():
        db = app_module.get_db()
        registered = db.execute('SELECT user_id,token FROM native_push_subscriptions WHERE device_id=?', (device,)).fetchone()
        assert registered['user_id'] == user_id and registered['token'] == token
        bot = db.execute('SELECT id FROM users WHERE platform_user_id=?', ('takt:feed:news',)).fetchone()['id']
        feed_message = db.execute('INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(?,?,?,?)',
                                  (feed['id'], bot, 'Muted feed', app_module.utc_now())).lastrowid
        db.commit()
    app_module.deliver_push_for_message(application.config, feed['id'], feed_message, bot)
    assert sent == []
    assert client.patch('/api/notifications/settings', headers=headers, json={
        'chat_id': direct_id, 'chat_mode': 'all', 'timezone': 'UTC',
    }).status_code == 200
    message = sender.post(f'/api/chats/{direct_id}/messages', headers=sender_headers,
                          json={'body': 'Unmuted direct', 'client_id': 'unmuted-direct'}).get_json()['message']
    app_module.deliver_push_for_message(application.config, direct_id, message['id'], sender_id)
    assert len(sent) == 1
    assert sent[0][0] == token and sent[0][1]['user_id'] == user_id and sent[0][1]['chat_id'] == direct_id
    assert sent[0][1]['body'] == 'Unmuted direct'
    assert client.post('/api/push/native/test', headers=headers, json={}).status_code == 200


def test_switching_recipient_rotates_the_native_refresh_key_and_test_ownership(tmp_path, monkeypatch):
    application, original, headers, device, token, user_id, old_key, sent = native_fixture(tmp_path, monkeypatch)
    other = application.test_client()
    response = other.post('/api/auth/login', headers={'X-Takt-Device-Id': device},
                          json={'username': 'anton', 'password': 'demo12345'})
    assert response.status_code == 200
    new_headers = auth_headers(response.get_json()['csrf_token']) | {'X-Takt-Device-Id': device}
    new_id = other.get('/api/state').get_json()['current_user']['id']
    assert new_id != user_id
    registered = other.put('/api/push/native', headers=new_headers, json={'platform': 'android', 'token': token})
    assert registered.status_code == 200
    assert original.post('/api/push/native/test', headers=headers, json={}).status_code == 404
    assert original.post('/api/push/native/refresh', json={
        'device_id': device, 'token': token, 'registration_key': old_key,
    }).status_code == 404
    assert other.post('/api/push/native/test', headers=new_headers, json={}).status_code == 200
    assert sent[-1][1].get('user_id') == new_id
    # The session layer may assign a new device ID when an existing ID belongs
    # to another account. Refresh the actual newly bound registration.
    with application.app_context():
        registered_device = app_module.get_db().execute(
            'SELECT device_id FROM native_push_subscriptions WHERE user_id=? AND token=?', (new_id, token),
        ).fetchone()['device_id']
    assert other.post('/api/push/native/refresh', json={
        'device_id': registered_device, 'token': token, 'registration_key': registered.get_json()['registration_key'],
    }).status_code == 200
