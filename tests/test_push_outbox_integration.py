"""Notification outbox integration uses only isolated databases and fake providers."""
import io
import sqlite3
import time
from types import SimpleNamespace

import pytest
import app as app_module
import takt_push_queue as queue
from test_app import auth_headers, demo_login, make_test_app


def fixture(tmp_path, monkeypatch):
    monkeypatch.setattr(app_module, 'fcm_configured', lambda _: True)
    monkeypatch.setattr(app_module, 'push_configured', lambda _: True)
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    with application.app_context():
        connection = app_module.get_db()
        for user_id in (1, 2):
            connection.execute('''INSERT INTO native_push_subscriptions
                (user_id, device_id, platform, token, refresh_secret_hash, created_at, last_used_at)
                VALUES(?, ?, 'android', ?, 'hash', 'now', 'now')''',
                (user_id, f'phone-{user_id}', f'token-{user_id}'))
            connection.execute('''INSERT INTO push_subscriptions
                (user_id, device_id, endpoint, p256dh, auth, created_at, last_used_at)
                VALUES(?, ?, ?, 'key', 'auth', 'now', 'now')''',
                (user_id, f'web-{user_id}', f'https://push.example/{user_id}'))
        connection.commit()
    sent = []
    monkeypatch.setattr(app_module, 'send_fcm_push', lambda config, token, payload: sent.append(('native', token, payload)))
    monkeypatch.setattr(app_module, 'send_web_push', lambda config, subscription, payload: sent.append(('web', subscription['endpoint'], payload)))
    return application, client, headers, sent


def send(client, headers, client_id='durable-message'):
    response = client.post('/api/chats/1/messages', headers=headers, json={'body': 'Notification', 'client_id': client_id})
    assert response.status_code in (200, 201)
    return response.get_json()['message']['id']


def jobs_for(application, message_id):
    with sqlite3.connect(application.config['DATABASE']) as connection:
        return connection.execute('SELECT user_id, channel, status FROM push_deliveries WHERE message_id=?', (message_id,)).fetchall()


def test_enqueue_survives_missing_scheduler_and_duplicate_send(tmp_path, monkeypatch):
    application, client, headers, sent = fixture(tmp_path, monkeypatch)
    # Simulate a process stopping immediately after the successful transaction.
    monkeypatch.setattr(app_module, 'schedule_push_for_message', lambda *args: None)
    message_id = send(client, headers)
    assert sorted(jobs_for(application, message_id)) == [(2, 'native', 'pending'), (2, 'web', 'pending')]
    assert send(client, headers) == message_id
    assert len(jobs_for(application, message_id)) == 2
    # A new worker discovers persisted jobs without needing another message.
    worker = queue.DurablePushQueue(application.config['DATABASE'], lambda job: app_module.deliver_queued_push(application.config, job))
    worker.start()
    try:
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline and any(row[2] != 'sent' for row in jobs_for(application, message_id)):
            time.sleep(.01)
        assert all(row[2] == 'sent' for row in jobs_for(application, message_id))
    finally:
        worker.stop()
    assert len(sent) == 2
    assert {item[2]['user_id'] for item in sent} == {2}


@pytest.mark.parametrize('route', ['text', 'forward', 'media', 'attachment'])
def test_each_message_route_commits_notification_with_message(tmp_path, monkeypatch, route):
    observed = []
    def after_commit(config, chat_id, message_id, sender_id):
        observed.append(jobs_for(application, message_id))
    monkeypatch.setattr(app_module, 'schedule_push_for_message', after_commit)
    application, client, headers, _ = fixture(tmp_path, monkeypatch)
    if route == 'text':
        message_id = send(client, headers)
    elif route == 'forward':
        source = send(client, headers, 'source')
        observed.clear()
        response = client.post(f'/api/messages/{source}/forward', headers=headers, json={'chat_id': 1, 'client_id': 'forward'})
        assert response.status_code == 201
        message_id = response.get_json()['message']['id']
    elif route == 'media':
        response = client.post('/api/chats/1/media', headers=headers, json={
            'provider': 'giphy', 'kind': 'gif', 'provider_id': 'example',
            'url': 'https://media.giphy.com/media/example/giphy.gif', 'client_id': 'media',
        })
        assert response.status_code == 201
        message_id = response.get_json()['message']['id']
    else:
        response = client.post('/api/chats/1/attachments', headers=headers, data={
            'file': (io.BytesIO(b'isolated attachment'), 'fixture.txt'), 'client_id': 'attachment',
        })
        assert response.status_code == 201
        message_id = response.get_json()['message']['id']
    assert len(observed) == 1 and len(observed[0]) == 2
    assert len(jobs_for(application, message_id)) == 2


@pytest.mark.parametrize('change', ['read', 'deleted', 'blocked', 'removed', 'trashed', 'muted', 'quiet', 'account', 'rotated'])
def test_delayed_notification_rechecks_privacy_and_read_state(tmp_path, monkeypatch, change):
    application, client, headers, sent = fixture(tmp_path, monkeypatch)
    message_id = send(client, headers)
    jobs = queue.claim(application.config['DATABASE'])
    assert len(jobs) == 2
    with sqlite3.connect(application.config['DATABASE']) as connection:
        if change == 'read':
            connection.execute('UPDATE chat_read_state SET last_read_message_id=? WHERE user_id=2 AND chat_id=1', (message_id,))
        elif change == 'deleted':
            connection.execute("UPDATE messages SET deleted_at='now' WHERE id=?", (message_id,))
        elif change == 'blocked':
            connection.execute("INSERT INTO user_blocks VALUES(2,1,'now')")
        elif change in ('removed', 'trashed'):
            connection.execute(f"UPDATE chat_members SET {change}_at='now' WHERE user_id=2 AND chat_id=1")
        elif change == 'muted':
            connection.execute("INSERT INTO chat_notification_settings VALUES(2,1,'muted','now')")
        elif change == 'quiet':
            connection.execute("INSERT INTO notification_settings VALUES(2,1,'00:00','00:00','UTC','now')")
        elif change == 'account':
            connection.execute('UPDATE native_push_subscriptions SET user_id=1 WHERE user_id=2')
            connection.execute('UPDATE push_subscriptions SET user_id=1 WHERE user_id=2')
        elif change == 'rotated':
            connection.execute("UPDATE native_push_subscriptions SET token='rotated' WHERE user_id=2")
            connection.execute("UPDATE push_subscriptions SET auth='rotated' WHERE user_id=2")
    for job in jobs:
        assert app_module.deliver_queued_push(application.config, job).status == 'skipped'
    assert sent == []


def test_retry_sends_only_failed_device_and_no_provider_io_holds_write_lock(tmp_path, monkeypatch):
    application, client, headers, sent = fixture(tmp_path, monkeypatch)
    message_id = send(client, headers)
    calls = []
    def temporary_outage(config, token, payload):
        # A separate writer can commit while provider I/O is running.
        with sqlite3.connect(config['DATABASE'], timeout=.1) as connection:
            connection.execute("UPDATE users SET last_seen='provider call' WHERE id=1")
        calls.append(token)
        if len(calls) == 1:
            error = RuntimeError('provider details must not be persisted')
            error.response = SimpleNamespace(status_code=503, headers={'Retry-After': '60'})
            raise error
        sent.append(('native', token, payload))
    monkeypatch.setattr(app_module, 'send_fcm_push', temporary_outage)
    app_module.deliver_push_for_message(application.config, 1, message_id, 1)
    assert sorted(jobs_for(application, message_id)) == [(2, 'native', 'pending'), (2, 'web', 'sent')]
    with sqlite3.connect(application.config['DATABASE']) as connection:
        connection.execute("UPDATE push_deliveries SET available_at=0 WHERE status='pending'")
    app_module.deliver_push_for_message(application.config, 1, message_id, 1)
    assert len(calls) == 2 and len(sent) == 2
    assert {item[0] for item in sent} == {'native', 'web'}


def test_expired_old_token_response_cannot_remove_rotated_registration(tmp_path, monkeypatch):
    application, client, headers, _ = fixture(tmp_path, monkeypatch)
    message_id = send(client, headers)
    def rotated_while_inflight(config, token, payload):
        with sqlite3.connect(config['DATABASE']) as connection:
            connection.execute("UPDATE native_push_subscriptions SET token='new-registration' WHERE token=?", (token,))
        error = RuntimeError('old registration is gone')
        error.response = SimpleNamespace(status_code=404)
        raise error
    monkeypatch.setattr(app_module, 'send_fcm_push', rotated_while_inflight)
    app_module.deliver_push_for_message(application.config, 1, message_id, 1)
    with sqlite3.connect(application.config['DATABASE']) as connection:
        assert connection.execute("SELECT user_id FROM native_push_subscriptions WHERE token='new-registration'").fetchone()[0] == 2
        # Metric dimensions are finite labels; no endpoint/token/error text.
        assert connection.execute("SELECT last_error FROM push_deliveries WHERE channel='native'").fetchone()[0] == 'expired'


def test_muted_message_does_not_reappear_after_unmuting(tmp_path, monkeypatch):
    application, client, headers, sent = fixture(tmp_path, monkeypatch)
    with sqlite3.connect(application.config['DATABASE']) as connection:
        connection.execute("INSERT INTO chat_notification_settings VALUES(2,1,'muted','now')")
    message_id = send(client, headers)
    assert jobs_for(application, message_id) == []
    with sqlite3.connect(application.config['DATABASE']) as connection:
        connection.execute("UPDATE chat_notification_settings SET mode='all' WHERE user_id=2")
    assert queue.claim(application.config['DATABASE']) == []
    assert sent == []
