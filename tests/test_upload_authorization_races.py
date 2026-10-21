from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from threading import Event

import pytest

import app as module
from test_app import auth_headers, image_bytes, make_test_app


@pytest.mark.parametrize('revoke, expected_status', [('delete', 401), ('session', 401), ('member', 404)])
def test_upload_rechecks_access_after_file_write_before_publishing(tmp_path, monkeypatch, revoke, expected_status):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    coordinator, uploader, peer = [application.test_client() for _ in range(3)]
    token = coordinator.post('/api/auth/register', json={
        'username': 'upload_owner', 'display_name': 'Owner', 'password': 'strong-pass',
    }).json['csrf_token']
    device_id = 'inflight-upload-device-01'
    upload_token = uploader.post('/api/auth/login', headers={'X-Takt-Device-Id': device_id}, json={
        'username': 'upload_owner', 'password': 'strong-pass',
    }).json['csrf_token']
    state = coordinator.get('/api/state').json
    user_id = state['current_user']['id']
    chat_id = next(chat['id'] for chat in state['chats'] if chat['saved'])
    if revoke == 'member':
        peer_token = peer.post('/api/auth/register', json={
            'username': 'upload_peer', 'display_name': 'Peer', 'password': 'strong-pass',
        }).json['csrf_token']
        chat_id = peer.post('/api/chats', headers=auth_headers(peer_token), json={
            'kind': 'group', 'title': 'Upload boundary', 'usernames': ['upload_owner'],
        }).json['chat']['id']

    written, release = Event(), Event()
    original_save = module.save_uploaded_file_once
    paths = []

    def paused_save(upload, target, limit):
        result = original_save(upload, target, limit)
        paths.append(target)
        written.set()
        assert release.wait(15), 'Revocation did not complete while upload was paused'
        return result

    monkeypatch.setattr(module, 'save_uploaded_file_once', paused_save)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(lambda: uploader.post(f'/api/chats/{chat_id}/attachments', headers=auth_headers(upload_token),
            data={'file': (BytesIO(image_bytes()), 'race.png'), 'client_id': 'racing-upload'}, content_type='multipart/form-data'))
        try:
            assert written.wait(10)
            if revoke == 'delete':
                revoked = coordinator.delete('/api/account', headers=auth_headers(token), json={
                    'current_password': 'strong-pass', 'confirmation': 'upload_owner',
                })
            elif revoke == 'session':
                revoked = coordinator.delete(f'/api/sessions/{device_id}', headers=auth_headers(token))
            else:
                revoked = peer.delete(f'/api/chats/{chat_id}/members/{user_id}', headers=auth_headers(peer_token))
            assert revoked.status_code == 200
        finally:
            release.set()
        response = pending.result(timeout=10)
    assert response.status_code == expected_status
    with application.app_context():
        db = module.get_db()
        assert not db.execute('SELECT id FROM messages WHERE sender_id=? AND client_id=?', (user_id, 'racing-upload')).fetchone()
        assert not db.execute('SELECT id FROM attachments WHERE uploader_id=? AND client_id=?', (user_id, 'racing-upload')).fetchone()
        # Retaining the charged reservation allows concurrent late writers to
        # prove ownership and clean up; active accounts may still retry normally.
        assert db.execute('SELECT size FROM attachment_storage_reservations WHERE user_id=?', (user_id,)).fetchone()[0] == len(image_bytes())
        assert not db.execute('PRAGMA foreign_key_check').fetchall()
    assert paths[0].exists() is (revoke != 'delete')
    if revoke == 'session':
        retried = coordinator.post(f'/api/chats/{chat_id}/attachments', headers=auth_headers(token), data={
            'file': (BytesIO(image_bytes()), 'race.png'), 'client_id': 'racing-upload',
        }, content_type='multipart/form-data')
        assert retried.status_code == 201
        assert Path(paths[0]).read_bytes() == image_bytes()


def test_late_retry_after_account_deletion_cleans_its_newly_published_private_file(tmp_path, monkeypatch):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner, first, late = [application.test_client() for _ in range(3)]
    token = owner.post('/api/auth/register', json={
        'username': 'late_owner', 'display_name': 'Owner', 'password': 'strong-pass',
    }).json['csrf_token']
    for client in (first, late):
        client.set_cookie('session', owner.get_cookie('session').value)
    chat_id = next(chat['id'] for chat in owner.get('/api/state').json['chats'] if chat['saved'])
    first_written, late_ready, release_first, release_late = [Event() for _ in range(4)]
    original_save, targets = module.save_uploaded_file_once, []

    def interleaved_save(upload, target, limit):
        if module.request.headers.get('X-Test-Writer') == 'late':
            late_ready.set()
            assert release_late.wait(15)
            return original_save(upload, target, limit)
        result = original_save(upload, target, limit)
        targets.append(target)
        first_written.set()
        assert release_first.wait(15)
        return result

    monkeypatch.setattr(module, 'save_uploaded_file_once', interleaved_save)

    def upload(client, writer):
        return client.post(f'/api/chats/{chat_id}/attachments', headers={**auth_headers(token), 'X-Test-Writer': writer},
            data={'file': (BytesIO(image_bytes()), 'late.png'), 'client_id': 'shared-retry'}, content_type='multipart/form-data')

    with ThreadPoolExecutor(max_workers=2) as pool:
        pending_first = pool.submit(upload, first, 'first')
        assert first_written.wait(10)
        pending_late = pool.submit(upload, late, 'late')
        try:
            assert late_ready.wait(10)
            assert owner.delete('/api/account', headers=auth_headers(token), json={
                'current_password': 'strong-pass', 'confirmation': 'late_owner',
            }).status_code == 200
            release_first.set()
            assert pending_first.result(timeout=10).status_code == 401
            assert not targets[0].exists()
            release_late.set()
            assert pending_late.result(timeout=10).status_code == 401
            assert not targets[0].exists()
        finally:
            release_first.set()
            release_late.set()


def test_retired_upload_cannot_unlink_concurrently_committed_forwarded_original(tmp_path, monkeypatch):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner, uploader, peer = [application.test_client() for _ in range(3)]
    token = owner.post('/api/auth/register', json={
        'username': 'forward_owner', 'display_name': 'Owner', 'password': 'strong-pass',
    }).json['csrf_token']
    uploader.set_cookie('session', owner.get_cookie('session').value)
    peer.post('/api/auth/register', json={'username': 'forward_peer', 'display_name': 'Peer', 'password': 'strong-pass'})
    saved = next(chat['id'] for chat in owner.get('/api/state').json['chats'] if chat['saved'])
    direct = owner.post('/api/chats', headers=auth_headers(token), json={'kind': 'direct', 'usernames': ['forward_peer']}).json['chat']['id']
    written, release = Event(), Event()
    original_save = module.save_uploaded_file_once
    targets = []

    def paused_save(upload, target, limit):
        result = original_save(upload, target, limit)
        if module.request.headers.get('X-Test-Pause') == '1':
            targets.append(target)
            written.set()
            assert release.wait(15)
        return result

    monkeypatch.setattr(module, 'save_uploaded_file_once', paused_save)

    def upload(client, pause=False):
        return client.post(f'/api/chats/{saved}/attachments', headers={**auth_headers(token), 'X-Test-Pause': '1' if pause else '0'},
            data={'file': (BytesIO(image_bytes()), 'shared.png'), 'client_id': 'same-original'}, content_type='multipart/form-data')

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(upload, uploader, True)
        try:
            assert written.wait(10)
            winner = upload(owner)
            assert winner.status_code == 201
            message_id = winner.json['message']['id']
            assert owner.post(f'/api/messages/{message_id}/forward', headers=auth_headers(token), json={'chat_id': direct}).status_code == 201
            assert owner.delete('/api/account', headers=auth_headers(token), json={
                'current_password': 'strong-pass', 'confirmation': 'forward_owner',
            }).status_code == 200
        finally:
            release.set()
        assert pending.result(timeout=10).status_code == 401
    assert targets[0].read_bytes() == image_bytes()
    with application.app_context():
        attachment_id = module.get_db().execute('SELECT id FROM attachments WHERE client_id=?', ('same-original',)).fetchone()[0]
    assert peer.get(f'/api/attachments/{attachment_id}').status_code == 200
