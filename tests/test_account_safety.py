from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from threading import Event
import sqlite3

import pytest

import app as module
from test_app import auth_headers, demo_login, image_bytes, make_test_app


@pytest.mark.parametrize(('route', 'expensive'), [
    ('recovery-code', 'check_password_hash'), ('password', 'check_password_hash'),
    ('delete', 'check_password_hash'), ('password', 'generate_password_hash'),
    ('recover', 'generate_password_hash'),
])
def test_account_password_work_does_not_hold_the_database_writer(tmp_path, monkeypatch, route, expensive):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    owner = app.test_client()
    token = owner.post('/api/auth/register', json={
        'username': 'crypto_writer', 'display_name': 'Crypto writer', 'password': 'original-password',
    }).json['csrf_token']
    code = owner.post('/api/account/recovery-code', headers=auth_headers(token),
                      json={'current_password': 'original-password'}).json['recovery_code']
    started, release = Event(), Event()
    original = getattr(module.takt_account, expensive)

    def delayed_crypto(*args, **kwargs):
        result = original(*args, **kwargs)
        started.set()
        assert release.wait(10)
        return result

    monkeypatch.setattr(module.takt_account, expensive, delayed_crypto)
    payload = {'current_password': 'original-password', 'new_password': 'replacement-password',
               'confirmation': 'crypto_writer', 'username': 'crypto_writer', 'recovery_code': code}
    path = '/api/auth/recover' if route == 'recover' else '/api/account' if route == 'delete' else '/api/account/' + route
    method = owner.delete if route == 'delete' else owner.post
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(method, path, headers=auth_headers(token), json=payload)
        try:
            assert started.wait(10)
            # A real second writer models message publication while scrypt runs.
            # The small busy timeout turns a held writer lock into a clear failure.
            with sqlite3.connect(app.config['DATABASE'], timeout=0.1) as independent:
                independent.execute("UPDATE users SET bio='Concurrent message writer' WHERE username='crypto_writer'")
        finally:
            release.set()
        assert pending.result(timeout=10).status_code == 200


@pytest.mark.parametrize('mutation', ['recover', 'password', 'delete'])
def test_inflight_login_cannot_restore_credentials_revoked_during_password_check(tmp_path, monkeypatch, mutation):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner, pending_login = application.test_client(), application.test_client()
    token = owner.post('/api/auth/register', json={
        'username': 'credential_race', 'display_name': 'Credential race', 'password': 'original-password',
    }).json['csrf_token']
    code = owner.post('/api/account/recovery-code', headers=auth_headers(token),
                      json={'current_password': 'original-password'}).json['recovery_code']
    verified, release = Event(), Event()
    check_password = module.check_password_hash

    def pause_verified_password(password_hash, supplied):
        matches = check_password(password_hash, supplied)
        if matches and not verified.is_set():
            verified.set()
            assert release.wait(10), 'Credential mutation must not wait on the login password check'
        return matches

    monkeypatch.setattr(module, 'check_password_hash', pause_verified_password)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(pending_login.post, '/api/auth/login',
                             json={'username': 'credential_race', 'password': 'original-password'})
        try:
            assert verified.wait(10), 'The old password must have passed verification before mutation'
            if mutation == 'recover':
                changed = application.test_client().post('/api/auth/recover', json={
                    'username': 'credential_race', 'recovery_code': code, 'new_password': 'replacement-password',
                })
            elif mutation == 'password':
                changed = owner.post('/api/account/password', headers=auth_headers(token), json={
                    'current_password': 'original-password', 'new_password': 'replacement-password',
                })
            else:
                changed = owner.delete('/api/account', headers=auth_headers(token), json={
                    'current_password': 'original-password', 'confirmation': 'credential_race',
                })
            assert changed.status_code == 200
            with application.app_context():
                active_bindings = module.get_db().execute(
                    'SELECT count(*) FROM app_session_bindings WHERE revoked_at IS NULL').fetchone()[0]
        finally:
            release.set()
        assert future.result(timeout=10).status_code == 401
    assert pending_login.get('/api/state').status_code == 401
    with application.app_context():
        assert module.get_db().execute(
            'SELECT count(*) FROM app_session_bindings WHERE revoked_at IS NULL').fetchone()[0] == active_bindings
    if mutation != 'delete':
        fresh = application.test_client()
        assert fresh.post('/api/auth/login', json={
            'username': 'credential_race', 'password': 'replacement-password',
        }).status_code == 200
        assert fresh.get('/api/state').status_code == 200


def test_user_search_filters_entire_directory_before_limit_and_keeps_casefold(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    demo_login(client)
    with application.app_context():
        db = module.get_db()
        db.executemany(
            "INSERT INTO users(username,display_name,avatar,created_at) VALUES(?,?,'A','now')",
            [(f"directory_{index:03}", f"A Person {index:03}") for index in range(300)],
        )
        db.execute("INSERT INTO users(username,display_name,avatar,created_at) VALUES('last_person','Яна Straße','Я','now')")
        db.commit()
    for query in ('last_person', '@LAST_PERSON', 'яна', 'STRASSE'):
        response = client.get('/api/users', query_string={'q': query})
        assert response.status_code == 200
        assert [user['username'] for user in response.json['users']] == ['last_person']
    assert len(client.get('/api/users?q=directory').json['users']) == 12
    assert client.get('/api/users?q=@').json['users'] == []


def test_private_reports_require_service_allowlist_and_reporter_can_follow_status(tmp_path):
    application = make_test_app(tmp_path)
    reporter, sender, outsider = [application.test_client() for _ in range(3)]
    reporter_token = demo_login(reporter)
    sender_token = sender.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).json['csrf_token']
    outsider.post('/api/auth/login', json={'username': 'mama', 'password': 'demo12345'})
    chat_id = reporter.post('/api/chats', headers=auth_headers(reporter_token), json={'kind': 'direct', 'usernames': ['anton']}).json['chat']['id']
    message_id = sender.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(sender_token), json={'body': 'reported private message'}).json['message']['id']
    report_id = reporter.post(f'/api/messages/{message_id}/reports', headers=auth_headers(reporter_token), json={'reason': 'spam'}).json['report_id']
    assert reporter.get('/api/moderation/reports').status_code == 403
    assert outsider.get('/api/reports').json['reports'] == []
    assert reporter.get('/api/reports').json['reports'][0]['status'] == 'open'
    assert reporter.patch(f'/api/reports/{report_id}', headers=auth_headers(reporter_token), json={'action': 'dismiss'}).status_code == 404
    moderator_id = outsider.get('/api/state').json['current_user']['id']
    application.config['SERVICE_MODERATOR_IDS'] = str(moderator_id)
    queue = outsider.get('/api/moderation/reports')
    assert queue.status_code == 200
    assert queue.json['reports'][0]['message_excerpt'] == 'reported private message'
    with outsider.session_transaction() as session:
        moderator_token = session['csrf_token']
    assert outsider.patch(f'/api/reports/{report_id}', headers=auth_headers(moderator_token), json={'action': 'remove_message'}).status_code == 200
    status = reporter.get('/api/reports').json['reports'][0]
    assert status['status'] == 'actioned' and status['resolution'] == 'message_removed'
    assert 'reporter_username' not in status
    assert outsider.patch(f'/api/reports/{report_id}', headers=auth_headers(moderator_token), json={'action': 'dismiss'}).status_code == 409
    with application.app_context():
        records = module.get_db().execute('SELECT actor_id, action FROM moderation_audit WHERE report_id = ? ORDER BY id', (report_id,)).fetchall()
        assert [(row['actor_id'], row['action']) for row in records] == [(1, 'submitted'), (moderator_id, 'remove_message')]


def test_password_change_reauthenticates_current_device_and_revokes_other_cookies(tmp_path):
    application = make_test_app(tmp_path)
    current, other = application.test_client(), application.test_client()
    token = demo_login(current, 'current-account-device01')
    demo_login(other, 'other-account-device-02')
    current_session = next(item['id'] for item in current.get('/api/sessions').json['sessions'] if item['current'])
    recovery = current.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'demo12345'}).json['recovery_code']
    assert current.post('/api/account/password', json={'current_password': 'demo12345', 'new_password': 'changed-pass'}).status_code == 403
    assert current.post('/api/account/password', headers=auth_headers(token), json={'current_password': 'wrong', 'new_password': 'changed-pass'}).status_code == 403
    assert other.get('/api/state').status_code == 200
    changed = current.post('/api/account/password', headers=auth_headers(token), json={'current_password': 'demo12345', 'new_password': 'changed-pass'})
    assert changed.status_code == 200 and changed.json['csrf_token'] != token
    assert current.get('/api/state').status_code == 200
    assert next(item['id'] for item in current.get('/api/sessions').json['sessions'] if item['current']) == current_session
    assert other.get('/api/state').status_code == 401
    assert current.get('/api/account/security').json['recovery_ready'] is False
    assert application.test_client().post('/api/auth/recover', json={'username': 'alexey', 'recovery_code': recovery, 'new_password': 'stolen-recovery-pass'}).status_code == 401
    assert application.test_client().post('/api/auth/login', json={'username': 'alexey', 'password': 'demo12345'}).status_code == 401
    assert application.test_client().post('/api/auth/login', json={'username': 'alexey', 'password': 'changed-pass'}).status_code == 200


def test_recovery_code_is_private_rotatable_single_use_and_revokes_sessions(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    token = demo_login(client)
    assert client.get('/api/account/security').json['recovery_ready'] is False
    assert client.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'wrong'}).status_code == 403
    first = client.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'demo12345'}).json['recovery_code']
    issued = client.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'demo12345'})
    code = issued.json['recovery_code']
    assert first != code and issued.headers['Cache-Control'] == 'no-store'
    assert client.get('/api/account/security').json['recovery_ready'] is True
    with application.app_context():
        raw = dict(module.get_db().execute('SELECT * FROM account_security WHERE user_id = 1').fetchone())
        assert code not in str(raw) and first not in str(raw)
    reset = application.test_client()
    data = {'username': 'alexey', 'recovery_code': first, 'new_password': 'recovered-pass'}
    assert reset.post('/api/auth/recover', json=data).status_code == 401
    data['recovery_code'] = code
    assert reset.post('/api/auth/recover', json=data).status_code == 200
    assert client.get('/api/state').status_code == 401
    assert application.test_client().post('/api/auth/recover', json=data).status_code == 401
    assert reset.get('/api/account/security').json['recovery_ready'] is False
    assert application.test_client().post('/api/auth/login', json={'username': 'alexey', 'password': 'recovered-pass'}).status_code == 200


def test_recovery_code_cannot_be_consumed_concurrently_twice(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    token = demo_login(client)
    code = client.post('/api/account/recovery-code', headers=auth_headers(token), json={'current_password': 'demo12345'}).json['recovery_code']
    def recover(index):
        return application.test_client().post('/api/auth/recover', json={'username': 'alexey', 'recovery_code': code, 'new_password': f'recovered-{index}-pass'}).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(recover, range(2))) == [200, 401]


def test_account_deletion_preserves_shared_history_but_removes_private_access(tmp_path):
    application = make_test_app(tmp_path)
    client, peer = application.test_client(), application.test_client()
    token = demo_login(client)
    peer.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'})
    state = client.get('/api/state').json
    direct_id = next(chat['id'] for chat in state['chats'] if chat['kind'] == 'direct' and chat.get('peer', {}).get('username') == 'anton') if any(chat.get('peer', {}).get('username') == 'anton' for chat in state['chats']) else client.post('/api/chats', headers=auth_headers(token), json={'kind': 'direct', 'usernames': ['anton']}).json['chat']['id']
    message = client.post(f'/api/chats/{direct_id}/messages', headers=auth_headers(token), json={'body': 'shared history survives'}).json['message']['id']
    with application.app_context():
        db = module.get_db()
        db.execute("INSERT OR REPLACE INTO drafts(user_id,chat_id,body,updated_at) VALUES(1,?,'private draft','now')", (direct_id,))
        db.execute("INSERT INTO emoji_favorites(user_id,emoji,created_at) VALUES(1,'😀','now')")
        db.commit()
    assert client.delete('/api/account', headers=auth_headers(token), json={'current_password': 'wrong', 'confirmation': 'alexey'}).status_code == 403
    assert client.delete('/api/account', headers=auth_headers(token), json={'current_password': 'demo12345', 'confirmation': 'no'}).status_code == 400
    deleted = client.delete('/api/account', headers=auth_headers(token), json={'current_password': 'demo12345', 'confirmation': 'alexey'})
    assert deleted.status_code == 409 and deleted.json['code'] == 'GROUP_ADMIN_REQUIRED'
    for group in deleted.json['chats']:
        members = client.get(f"/api/chats/{group['id']}/members").json['members']
        replacement = next(member['id'] for member in members if member['id'] != 1)
        assert client.patch(f"/api/chats/{group['id']}/members/{replacement}", headers=auth_headers(token), json={'role': 'admin'}).status_code == 200
    deleted = client.delete('/api/account', headers=auth_headers(token), json={'current_password': 'demo12345', 'confirmation': 'alexey'})
    assert deleted.status_code == 200
    assert client.get('/api/state').status_code == 401
    assert application.test_client().post('/api/auth/login', json={'username': 'alexey', 'password': 'demo12345'}).status_code == 401
    assert any(item['id'] == message for item in peer.get(f'/api/chats/{direct_id}/messages').json['messages'])
    peer_chat = next(chat for chat in peer.get('/api/state').json['chats'] if chat['id'] == direct_id)
    assert peer_chat['peer_deleted'] is True and peer_chat['read_only'] is True
    with peer.session_transaction() as peer_session:
        peer_token = peer_session['csrf_token']
    assert peer.post(f'/api/chats/{direct_id}/messages', headers=auth_headers(peer_token), json={'body': 'nobody can receive'}).json['code'] == 'ACCOUNT_DELETED'
    assert peer.get('/api/users?q=alexey').json['users'] == []
    with application.app_context():
        db = module.get_db()
        user = db.execute('SELECT * FROM users WHERE id=1').fetchone()
        assert user['password_hash'] is None and user['display_name'] == 'Удалённый аккаунт'
        assert db.execute('SELECT count(*) FROM drafts WHERE user_id=1').fetchone()[0] == 0
        assert db.execute('SELECT count(*) FROM emoji_favorites WHERE user_id=1').fetchone()[0] == 0
        assert not db.execute('PRAGMA foreign_key_check').fetchall()
        deleted_username = user['username']
    assert peer.get('/api/users', query_string={'q': deleted_username}).json['users'] == []


def test_delete_saved_media_preserves_forwarded_file_but_removes_private_original(tmp_path):
    application = make_test_app(tmp_path, DEMO_MODE=False)
    owner, peer = application.test_client(), application.test_client()
    owner_token = owner.post('/api/auth/register', json={'username': 'media_owner', 'display_name': 'Media owner', 'password': 'strong-pass'}).json['csrf_token']
    peer.post('/api/auth/register', json={'username': 'media_peer', 'display_name': 'Media peer', 'password': 'strong-pass'})
    saved = next(chat['id'] for chat in owner.get('/api/state').json['chats'] if chat['saved'])
    direct = owner.post('/api/chats', headers=auth_headers(owner_token), json={'kind': 'direct', 'usernames': ['media_peer']}).json['chat']['id']
    messages = []
    for name in ('shared.png', 'private.png'):
        uploaded = owner.post(f'/api/chats/{saved}/attachments', headers=auth_headers(owner_token), data={'file': (BytesIO(image_bytes()), name)}, content_type='multipart/form-data')
        assert uploaded.status_code == 201
        messages.append(uploaded.json['message'])
    forwarded = owner.post(f"/api/messages/{messages[0]['id']}/forward", headers=auth_headers(owner_token), json={'chat_id': direct})
    assert forwarded.status_code == 201
    with application.app_context():
        db = module.get_db()
        attachments = [dict(row) for row in db.execute('SELECT id,storage_key FROM attachments ORDER BY id')]
    deleted = owner.delete('/api/account', headers=auth_headers(owner_token), json={'current_password': 'strong-pass', 'confirmation': 'media_owner'})
    assert deleted.status_code == 200
    assert peer.get(f"/api/attachments/{attachments[0]['id']}").status_code == 200
    assert peer.get(f"/api/attachments/{attachments[1]['id']}").status_code == 404
    assert not (Path(application.config['UPLOAD_FOLDER']) / attachments[1]['storage_key']).exists()
    with application.app_context():
        db = module.get_db()
        assert db.execute('SELECT body FROM messages WHERE chat_id=? AND deleted_at IS NULL', (saved,)).fetchall() == []
        assert not db.execute('PRAGMA foreign_key_check').fetchall()


def test_recovery_invalid_responses_hide_account_existence_and_have_limits(tmp_path):
    application = make_test_app(tmp_path)
    anonymous = application.test_client()
    invalid = {'recovery_code': '0' * 64, 'new_password': 'strong-pass'}
    for username in ('alexey', 'does_not_exist'):
        response = anonymous.post('/api/auth/recover', json={**invalid, 'username': username})
        assert response.status_code == 401 and response.json['code'] == 'RECOVERY_INVALID'
    for _ in range(9):
        assert anonymous.post('/api/auth/recover', json={**invalid, 'username': 'alexey'}).status_code == 401
    assert anonymous.post('/api/auth/recover', json={**invalid, 'username': 'alexey'}).status_code == 429


def test_reporter_history_paginates_without_exposing_other_accounts(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client(); demo_login(client)
    with application.app_context():
        db = module.get_db()
        db.executemany("INSERT INTO abuse_reports(reporter_id,chat_id,reason,created_at) VALUES(1,1,'spam','now')", [()] * 110)
        db.execute("INSERT INTO abuse_reports(reporter_id,chat_id,reason,created_at) VALUES(2,1,'spam','now')")
        db.commit()
    first = client.get('/api/reports').json
    assert len(first['reports']) == 100 and first['next_before']
    second = client.get('/api/reports', query_string={'before': first['next_before']}).json
    assert len(second['reports']) == 10 and second['next_before'] is None
    assert len({row['id'] for row in first['reports'] + second['reports']}) == 110


def test_revoking_a_foreign_session_cannot_delete_its_mls_packages(tmp_path):
    application = make_test_app(tmp_path)
    outsider, owner = application.test_client(), application.test_client()
    outsider_token = demo_login(outsider)
    device = 'peer-device-mls-00001'
    owner_token = owner.post('/api/auth/login', headers={'X-Takt-Device-Id': device},
                            json={'username': 'anton', 'password': 'demo12345'}).json['csrf_token']
    with application.app_context():
        db = module.get_db()
        db.execute("""INSERT INTO e2ee_devices(device_id,user_id,identity_key,credential,cipher_suite,status,approval_challenge,created_at)
                      VALUES(?,2,'identity','credential','suite','active','challenge','now')""", (device,))
        db.executemany("""INSERT INTO mls_key_packages(reference,user_id,device_id,cipher_suite,key_package,created_at,expires_at,claimed_at)
                           VALUES(?,2,?,'suite','package','now','2099-01-01',?)""",
                       [('available', device, None), ('claimed', device, 'now')])
        db.commit()
    assert outsider.delete(f'/api/sessions/{device}', headers=auth_headers(outsider_token)).status_code == 404
    with application.app_context():
        db = module.get_db()
        assert db.execute('SELECT count(*) FROM mls_key_packages WHERE device_id=?', (device,)).fetchone()[0] == 2
        assert db.execute('SELECT status FROM e2ee_devices WHERE device_id=?', (device,)).fetchone()[0] == 'active'
    assert owner.get('/api/state').status_code == 200
    assert owner.delete(f'/api/sessions/{device}', headers=auth_headers(owner_token)).status_code == 200
    with application.app_context():
        db = module.get_db()
        assert [row[0] for row in db.execute('SELECT reference FROM mls_key_packages WHERE device_id=?', (device,))] == ['claimed']
        assert db.execute('SELECT status FROM e2ee_devices WHERE device_id=?', (device,)).fetchone()[0] == 'revoked'
    assert owner.get('/api/state').status_code == 401


def test_end_other_sessions_preserves_bound_device_and_other_users(tmp_path):
    application = make_test_app(tmp_path)
    owner, phone, browser, outsider = [application.test_client() for _ in range(4)]
    current = 'takt-current-device-01'
    other = 'takt-android-device-02'
    token = demo_login(owner, current)
    phone_token = demo_login(phone, other)
    demo_login(browser)
    outsider.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'})
    with application.app_context():
        db = module.get_db()
        for device in (current, other):
            db.execute("""INSERT INTO push_subscriptions
                (user_id,device_id,endpoint,p256dh,auth,created_at,last_used_at)
                VALUES(1,?,?,'key','auth','now','now')""", (device, device))
            db.execute("""INSERT INTO native_push_subscriptions
                (user_id,device_id,platform,token,refresh_secret_hash,created_at,last_used_at)
                VALUES(1,?,'android',?,'hash','now','now')""", (device, device))
        db.commit()
    path = '/api/sessions/others'
    assert owner.delete(path).status_code == 403
    # Only the authenticated binding may choose which device stays signed in.
    headers = auth_headers(token) | {'X-Takt-Device-Id': other}
    response = owner.delete(path, headers=headers, json={'keep': other})
    assert response.status_code == 200 and response.json['revoked'] == 2
    assert phone.get('/api/state').status_code == 401
    assert phone.post('/api/sessions/renew', headers=auth_headers(phone_token)).status_code == 401
    assert browser.get('/api/state').status_code == 401
    assert outsider.get('/api/state').status_code == 200
    assert owner.post('/api/sessions/renew', headers=auth_headers(token)).json['session_id'] == current
    assert owner.delete(path, headers=headers).json['revoked'] == 0
    rows = owner.get('/api/sessions').json['sessions']
    assert [item['id'] for item in rows if not item['revoked_at']] == [current]
    with application.app_context():
        for table in ('push_subscriptions', 'native_push_subscriptions'):
            assert [r[0] for r in module.get_db().execute(f'SELECT device_id FROM {table} WHERE user_id=1')] == [current]
