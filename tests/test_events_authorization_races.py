from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest

import app as module
from test_app import auth_headers, make_test_app


@pytest.mark.parametrize('action, phase', [
    ('session', 'waiting'), ('recovery', 'waiting'), ('member', 'waiting'), ('valid', 'waiting'),
    ('session', 'decoding'), ('recovery', 'decoding'),
])
def test_waiting_poll_revalidates_credentials_without_changing_chat_membership(tmp_path, monkeypatch, action, phase):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner, poller, peer, recovered = [application.test_client() for _ in range(4)]
    token = owner.post('/api/auth/register', json={'username': 'poll_owner', 'display_name': 'Owner', 'password': 'strong-pass'}).json['csrf_token']
    device_id = 'poll-boundary-device-01'
    poller.post('/api/auth/login', headers={'X-Takt-Device-Id': device_id}, json={'username': 'poll_owner', 'password': 'strong-pass'})
    recovery_code = owner.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'strong-pass'}).json['recovery_code']
    peer_token = peer.post('/api/auth/register', json={'username': 'poll_peer', 'display_name': 'Peer', 'password': 'strong-pass'}).json['csrf_token']
    chat_id = peer.post('/api/chats', headers=auth_headers(peer_token), json={
        'kind': 'group', 'title': 'Still a member', 'usernames': ['poll_owner'],
    }).json['chat']['id']
    state = poller.get('/api/state').json
    user_id, after = state['current_user']['id'], state['event_cursor']
    entered, release = Event(), Event()
    original_broker = application.extensions['event_wakeups']

    class PausedWaiter:
        def wait(self, _timeout):
            entered.set()
            assert release.wait(15)

        def clear(self):
            pass

    class Broker:
        @contextmanager
        def subscribe(self, _user_id):
            yield PausedWaiter()

        def notify(self, users):
            original_broker.notify(users)

    application.extensions['event_wakeups'] = Broker()
    if phase == 'decoding':
        assert peer.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(peer_token), json={'body': 'after revocation secret'}).status_code == 201
        original_loads = module.json.loads

        def paused_loads(value, *args, **kwargs):
            result = original_loads(value, *args, **kwargs)
            if isinstance(result, dict) and result.get('body') == 'after revocation secret' and result.get('message_id'):
                entered.set()
                assert release.wait(15)
            return result

        monkeypatch.setattr(module.json, 'loads', paused_loads)
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(lambda: poller.get(f'/api/events?after={after}&wait=10000'))
            try:
                assert entered.wait(10)
                if action == 'session':
                    assert owner.delete(f'/api/sessions/{device_id}', headers=auth_headers(token)).status_code == 200
                elif action == 'recovery':
                    assert recovered.post('/api/auth/recover', json={
                        'username': 'poll_owner', 'recovery_code': recovery_code, 'new_password': 'new-strong-pass',
                    }).status_code == 200
                elif action == 'member':
                    assert peer.delete(f'/api/chats/{chat_id}/members/{user_id}', headers=auth_headers(peer_token)).status_code == 200
                if phase == 'waiting':
                    assert peer.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(peer_token), json={'body': 'after revocation secret'}).status_code == 201
            finally:
                release.set()
            result = pending.result(timeout=10)
    finally:
        release.set()
        application.extensions['event_wakeups'] = original_broker
    if action in {'session', 'recovery'}:
        assert result.status_code == 401
        assert result.json['code'] == 'SESSION_REVOKED'
        assert 'secret' not in result.get_data(as_text=True)
        assert poller.get('/api/state').status_code == 401
        active = recovered if action == 'recovery' else owner
        # Revocation changes credentials, not the account's access or backlog.
        assert any(chat['id'] == chat_id for chat in active.get('/api/state').json['chats'])
        current = active.get(f'/api/events?after={after}&wait=0')
        assert current.status_code == 200 and 'after revocation secret' in current.get_data(as_text=True)
    elif action == 'member':
        assert result.status_code == 200
        assert 'secret' not in result.get_data(as_text=True)
        assert result.json['events'][0]['payload'] == {'action': 'access-revoked'}
    else:
        assert result.status_code == 200
        assert 'after revocation secret' in result.get_data(as_text=True)
