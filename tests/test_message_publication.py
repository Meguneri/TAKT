"""Message publication must share a transaction with its final authorization."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest

import app as module
from test_app import auth_headers, make_test_app


@pytest.fixture
def publication(tmp_path, monkeypatch):
    monkeypatch.setattr(module, 'start_push_queue', lambda *args, **kwargs: False)
    monkeypatch.setattr(module, 'fcm_configured', lambda config: True)
    application = make_test_app(tmp_path, DEMO_MODE=False)
    sender, control, peer = [application.test_client() for _ in range(3)]
    device = 'pending-message-device-01'
    token = sender.post('/api/auth/register', headers={'X-Takt-Device-Id': device}, json={
        'username': 'pending_sender', 'display_name': 'Pending sender', 'password': 'original-password',
    }).json['csrf_token']
    control_token = control.post('/api/auth/login', json={
        'username': 'pending_sender', 'password': 'original-password',
    }).json['csrf_token']
    code = control.post('/api/account/recovery-code', headers=auth_headers(control_token),
                        json={'current_password': 'original-password'}).json['recovery_code']
    peer_token = peer.post('/api/auth/register', json={
        'username': 'pending_peer', 'display_name': 'Pending peer', 'password': 'peer-password',
    }).json['csrf_token']
    chat = peer.post('/api/chats', headers=auth_headers(peer_token), json={
        'kind': 'group', 'title': 'Publication race', 'usernames': ['pending_sender'],
    }).json['chat']['id']
    source = peer.post(f'/api/chats/{chat}/messages', headers=auth_headers(peer_token),
                       json={'body': 'Shared source message'}).json['message']['id']
    with application.app_context():
        db = module.get_db()
        db.execute("""INSERT INTO native_push_subscriptions
            (user_id,device_id,platform,token,refresh_secret_hash,created_at,last_used_at)
            VALUES(2,'peer-push-device-01','android','isolated-message-token','hash','now','now')""")
        db.commit()
    return application, sender, control, peer, token, control_token, peer_token, device, code, chat, source


def publication_request(kind, chat, source, client_id):
    if kind == 'text':
        return f'/api/chats/{chat}/messages', {'body': 'A delayed message', 'reply_to_id': source, 'client_id': client_id}
    if kind == 'forward':
        return f'/api/messages/{source}/forward', {'chat_id': chat, 'client_id': client_id}
    return f'/api/chats/{chat}/media', {
        'provider': 'giphy', 'provider_id': 'xT9IgG50Fb7Mi0prBC', 'kind': 'gif',
        'url': 'https://media3.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.gif', 'client_id': client_id,
    }


@pytest.mark.parametrize('kind', ['text', 'forward', 'media'])
@pytest.mark.parametrize('mutation', ['delete', 'revoke', 'recover', 'remove'])
def test_delayed_json_message_cannot_publish_after_access_ends(publication, monkeypatch, kind, mutation):
    app, sender, control, peer, token, control_token, peer_token, device, code, chat, source = publication
    path, payload = publication_request(kind, chat, source, 'delayed-publication')
    started, release = Event(), Event()
    original = app.request_class.get_json

    def delayed_json(request, *args, **kwargs):
        data = original(request, *args, **kwargs)
        if request.headers.get('X-Test-Delayed-Publish') == 'yes':
            started.set()
            assert release.wait(10), 'JSON parsing must not hold the SQLite writer lock'
        return data

    monkeypatch.setattr(app.request_class, 'get_json', delayed_json)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(sender.post, path, headers={**auth_headers(token), 'X-Test-Delayed-Publish': 'yes'}, json=payload)
        try:
            assert started.wait(10)
            if mutation == 'delete':
                changed = control.delete('/api/account', headers=auth_headers(control_token), json={
                    'current_password': 'original-password', 'confirmation': 'pending_sender',
                })
            elif mutation == 'revoke':
                changed = control.delete(f'/api/sessions/{device}', headers=auth_headers(control_token))
            elif mutation == 'recover':
                changed = app.test_client().post('/api/auth/recover', json={
                    'username': 'pending_sender', 'recovery_code': code, 'new_password': 'replacement-password',
                })
            else:
                changed = peer.delete(f'/api/chats/{chat}/members/1', headers=auth_headers(peer_token))
            assert changed.status_code == 200
        finally:
            release.set()
        assert future.result(timeout=10).status_code == (404 if mutation == 'remove' else 401)
    with app.app_context():
        db = module.get_db()
        assert db.execute("SELECT count(*) FROM messages WHERE client_id='delayed-publication'").fetchone()[0] == 0
        assert db.execute('SELECT count(*) FROM push_deliveries').fetchone()[0] == 0
        assert db.execute('SELECT body FROM messages WHERE id=?', (source,)).fetchone()[0] == 'Shared source message'


@pytest.mark.parametrize('kind', ['text', 'forward', 'media'])
def test_parallel_message_retries_keep_one_message_and_one_durable_notification(publication, monkeypatch, kind):
    app, sender, _, peer, token, _, _, _, _, chat, source = publication
    path, payload = publication_request(kind, chat, source, 'same-message-retry')
    barrier = Barrier(3)
    original = app.request_class.get_json

    def synchronized_json(request, *args, **kwargs):
        data = original(request, *args, **kwargs)
        if request.headers.get('X-Test-Retry') == 'yes':
            barrier.wait(timeout=10)
        return data

    monkeypatch.setattr(app.request_class, 'get_json', synchronized_json)
    cookie = sender.get_cookie('session').value

    def send(_):
        client = app.test_client(); client.set_cookie('session', cookie)
        return client.post(path, headers={**auth_headers(token), 'X-Test-Retry': 'yes'}, json=payload)

    with ThreadPoolExecutor(max_workers=3) as pool:
        responses = list(pool.map(send, range(3)))
    assert sorted(response.status_code for response in responses) == [200, 200, 201]
    ids = {response.json['message']['id'] for response in responses}
    assert len(ids) == 1
    with app.app_context():
        db = module.get_db()
        assert db.execute("SELECT count(*) FROM messages WHERE client_id='same-message-retry'").fetchone()[0] == 1
        assert db.execute('SELECT count(*) FROM push_deliveries WHERE message_id=?', (next(iter(ids)),)).fetchone()[0] == 1
    assert any(message['id'] in ids for message in peer.get(f'/api/chats/{chat}/messages').json['messages'])
