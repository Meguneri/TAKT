"""Per-user alert preferences survive history refreshes and synchronize devices."""
import json
import app as app_module
from test_app import auth_headers, demo_login, make_test_app


def test_chat_alert_mode_is_serialized_in_state_and_history_after_save(tmp_path):
    application = make_test_app(tmp_path)
    desktop, phone = application.test_client(), application.test_client()
    token = demo_login(desktop)
    demo_login(phone)
    initial = phone.get('/api/state').get_json()
    chat = next(chat for chat in initial['chats'] if not chat['saved'])
    assert chat['notification_mode'] == 'all'
    cursor = initial['event_cursor']
    saved = desktop.patch('/api/notifications/settings', headers=auth_headers(token), json={
        'chat_id': chat['id'], 'chat_mode': 'muted', 'timezone': 'UTC',
    })
    assert saved.status_code == 200
    assert saved.get_json()['event_cursor'] > cursor
    current = phone.get('/api/state').get_json()
    assert next(item for item in current['chats'] if item['id'] == chat['id'])['notification_mode'] == 'muted'
    assert phone.get(f"/api/chats/{chat['id']}/messages?peek=1").get_json()['chat']['notification_mode'] == 'muted'
    changes = phone.get(f'/api/events?after={cursor}').get_json()['events']
    assert any(event['kind'] == 'chat' and event['chat_id'] == chat['id']
               and event['payload'] == {'action': 'notification-settings-changed', 'mode': 'muted'}
               for event in changes)
    assert next(event['id'] for event in changes if event['payload'].get('action') == 'notification-settings-changed') == saved.get_json()['event_cursor']
    with application.app_context():
        rows = app_module.get_db().execute("SELECT user_id FROM realtime_events WHERE json_extract(payload, '$.action')='notification-settings-changed'").fetchall()
        assert rows and all(row['user_id'] == current['current_user']['id'] for row in rows)


def test_feed_alerts_default_to_muted_and_can_be_changed_without_publishing(tmp_path):
    application = make_test_app(tmp_path, FEEDS_ENABLED=True, FEEDS_POLLING_ENABLED=False)
    client = application.test_client()
    client.environ_base['HTTP_X_TAKT_FEATURES'] = 'feeds-v1'
    headers = auth_headers(demo_login(client))
    feed = client.post('/api/feeds/news/subscribe', headers=headers, json={}).get_json()['chat']
    assert feed['notification_mode'] == 'muted'
    assert feed['read_only'] is True
    with application.app_context():
        db = app_module.get_db()
        db.execute('DELETE FROM chat_notification_settings WHERE chat_id=?', (feed['id'],))
        db.commit()
    assert client.get(f"/api/notifications/settings?chat_id={feed['id']}").get_json()['chat']['mode'] == 'muted'
    for mode in ['all', 'mentions', 'muted']:
        response = client.patch('/api/notifications/settings', headers=headers, json={
            'chat_id': feed['id'], 'chat_mode': mode, 'timezone': 'UTC',
        })
        assert response.status_code == 200
        chat = client.get(f"/api/chats/{feed['id']}/messages?peek=1").get_json()['chat']
        assert chat['notification_mode'] == mode and chat['read_only'] is True
    assert client.post(f"/api/chats/{feed['id']}/messages", headers=headers, json={'body': 'blocked'}).status_code == 403


def test_notification_settings_do_not_change_another_members_preferences(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    state = client.get('/api/state').get_json()
    chat = client.post('/api/chats', headers=headers,
                       json={'kind': 'group', 'title': 'Mentions', 'usernames': ['anton']}).get_json()['chat']
    assert client.patch('/api/notifications/settings', headers=headers, json={
        'chat_id': chat['id'], 'chat_mode': 'muted', 'timezone': 'UTC',
    }).status_code == 200
    with application.app_context():
        db = app_module.get_db()
        other_id = db.execute('SELECT user_id FROM chat_members WHERE chat_id=? AND user_id!=? LIMIT 1',
                              (chat['id'], state['current_user']['id'])).fetchone()['user_id']
        row = db.execute('SELECT * FROM chats WHERE id=?', (chat['id'],)).fetchone()
        assert app_module.chat_for_user(db, row, other_id)['notification_mode'] == 'all'


def test_realtime_mentions_use_full_body_and_remain_recipient_specific(tmp_path, monkeypatch):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    state = client.get('/api/state').get_json()
    chat = client.post('/api/chats', headers=headers,
                       json={'kind': 'group', 'title': 'Mentions', 'usernames': ['anton', 'mama', 'sergey']}).get_json()['chat']
    original_serializer = app_module.event_payload_json
    flags = []

    def observed_serializer(payload):
        if "mentioned" in payload:
            flags.append(payload["mentioned"])
        return original_serializer(payload)

    monkeypatch.setattr(app_module, "event_payload_json", observed_serializer)
    body = 'Подробности ' * 80 + '@' + state['current_user']['username']
    sent = client.post(f"/api/chats/{chat['id']}/messages", headers=headers, json={'body': body})
    assert sent.status_code == 201
    message_id = sent.get_json()['message']['id']
    with application.app_context():
        db = app_module.get_db()
        rows = db.execute("SELECT user_id,payload FROM realtime_events WHERE kind='message' AND json_extract(payload,'$.message_id')=?", (message_id,)).fetchall()
        payload = json.loads(next(row['payload'] for row in rows if row['user_id'] == state['current_user']['id']))
        assert '@' + state['current_user']['username'] not in payload['body']
        assert payload['mentioned'] is True
        assert all(json.loads(row['payload'])['mentioned'] is False for row in rows if row['user_id'] != state['current_user']['id'])
    assert sorted(flags) == [False, True]
    compact = app_module.event_payload_json({'message_id': message_id, 'mentioned': True, 'attachments': ['x' * 13000]})
    assert json.loads(compact)['mentioned'] is True
