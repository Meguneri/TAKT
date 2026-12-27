"""An optional events_after ties an in-flight write to one group admission."""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from threading import Event

import pytest

import app as module
from test_app import image_bytes
from test_group_policy import group, invite


def rejoin(owner, peer, path, url):
    assert peer.delete(f'{path}/members/{peer.uid}').status_code == 200
    return peer.post(url).json['chat']['events_after']


@pytest.mark.parametrize('route', ['messages', 'draft', 'attachments'])
def test_group_write_checks_admission_inside_publication_transaction(group, monkeypatch, route):
    owner, peer, _, path = group
    url = invite(owner, path)
    before = peer.get(path + '/messages').json['chat']['events_after']
    old_path = f'{path}/{route}?events_after={before}'
    server = owner.application
    sender = server.test_client()
    sender.set_cookie('session', peer.get_cookie('session').value)
    sender.environ_base['HTTP_X_CSRF_TOKEN'] = peer.environ_base['HTTP_X_CSRF_TOKEN']
    entered, release = Event(), Event()

    if route == 'attachments':
        original = module.save_uploaded_file_once

        def wait_for_rejoin(*args, **kwargs):
            result = original(*args, **kwargs)
            entered.set()
            assert release.wait(10)
            return result

        monkeypatch.setattr(module, 'save_uploaded_file_once', wait_for_rejoin)
    else:
        original = server.request_class.get_json

        def wait_for_rejoin(request, *args, **kwargs):
            if request.path == f'{path}/{route}' and not entered.is_set():
                entered.set()
                assert release.wait(10)
            return original(request, *args, **kwargs)

        monkeypatch.setattr(server.request_class, 'get_json', wait_for_rejoin)

    def write():
        if route == 'attachments':
            return sender.post(old_path, data={'file': (BytesIO(image_bytes()), 'stale.png'), 'client_id': 'old-file'})
        method = sender.put if route == 'draft' else sender.post
        return method(old_path, json={'body': 'sent before leaving'})

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(write)
        try:
            assert entered.wait(10)
            current = rejoin(owner, peer, path, url)
            assert current > before
            assert peer.put(f'{path}/draft?events_after={current}', json={'body': 'current draft'}).status_code == 200
        finally:
            release.set()
        response = pending.result(timeout=10)
    assert response.status_code == 409 and response.json['code'] == 'CHAT_MEMBERSHIP_CHANGED'
    assert [draft['body'] for draft in peer.get('/api/state').json['drafts']] == ['current draft']
    with server.app_context():
        db = module.get_db()
        assert not db.execute("SELECT 1 FROM messages WHERE body='sent before leaving' OR client_id='old-file'").fetchone()
        assert not db.execute("SELECT 1 FROM attachments WHERE client_id='old-file'").fetchone()


def test_old_admission_cannot_clear_a_new_draft_or_mutate_visible_history(group):
    owner, peer, _, path = group
    chat_id = int(path.rsplit('/', 1)[-1])
    before = peer.get(path + '/messages').json['chat']['events_after']
    url = invite(owner, path)
    text = peer.post(f'{path}/messages?events_after={before}', json={'body': 'kept', 'client_id': 'known'}).json['message']
    message = f"/api/messages/{text['id']}"
    current = rejoin(owner, peer, path, url)
    assert peer.put(f'{path}/draft?events_after={current}', json={'body': 'kept draft'}).status_code == 200
    for method, target, data in [
        ('delete', path + '/draft', None), ('put', path + '/draft', {'body': ''}),
        ('post', path + '/messages', {'body': 'retry', 'client_id': 'known'}),
        ('post', path + '/media', {'kind': 'gif', 'provider': 'giphy', 'provider_id': 'demo',
                                  'url': 'https://media.giphy.com/media/demo/giphy.gif'}),
        ('post', message + '/forward', {'chat_id': chat_id}), ('patch', message, {'body': 'modified'}),
        ('put', message + '/reactions', {'emoji': '👍'}), ('put', message + '/pin', {}), ('delete', message, None),
    ]:
        result = getattr(peer, method)(f'{target}?events_after={before}', json=data)
        assert result.status_code == 409 and result.json['code'] == 'CHAT_MEMBERSHIP_CHANGED', (method, target)
    for invalid in ('-1', '', '1.0', '1x', str(2**53), f'{current}&events_after={current}'):
        bad = peer.post(f'{path}/messages?events_after={invalid}', json={'body': 'wrong version'})
        assert bad.status_code == 400 and bad.json['code'] == 'INVALID_EVENTS_AFTER'
    assert [draft['body'] for draft in peer.get('/api/state').json['drafts']] == ['kept draft']
    assert peer.delete(f'{path}/draft?events_after={current}').status_code == 200
    assert peer.post(path + '/messages', json={'body': 'legacy client'}).status_code == 201
    assert peer.post(f'{path}/messages?events_after={current}', json={'body': 'new client'}).status_code == 201
    rows = peer.get(path + '/messages').json['messages']
    assert [row['body'] for row in rows if row['kind'] == 'text'] == ['kept', 'legacy client', 'new client']
