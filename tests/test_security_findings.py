import io
import pytest
from test_app import make_test_app, demo_login, auth_headers
import app as module

@pytest.mark.parametrize('flag', ['removed_at', 'trashed_at'])
def test_export_and_calls_require_active_membership(tmp_path, flag):
    application = make_test_app(tmp_path)
    client = application.test_client()
    token = demo_login(client)
    call = client.post('/api/chats/1/calls', headers=auth_headers(token), json={}).get_json()['call']['id']
    assert client.get('/api/calls/' + call).status_code == 200
    assert any(m['chat_id'] == 1 for m in client.get('/api/export').get_json()['messages'])
    with application.app_context():
        db = module.get_db()
        db.execute(f'UPDATE chat_members SET {flag} = ? WHERE chat_id = 1 AND user_id = 1', ('2026-10-03',))
        db.commit()
    data = client.get('/api/export').get_json()
    assert all(m['chat_id'] != 1 for m in data['messages'])
    assert all(c['id'] != 1 for c in data['chats'])
    assert client.get('/api/calls/' + call).status_code == 404
    assert client.get('/api/calls/' + call + '/signals').status_code == 404
    assert client.patch('/api/calls/' + call, headers=auth_headers(token), json={'status': 'active'}).status_code == 404

@pytest.mark.parametrize('mime,name,inline', [('text/html','attack.html',False), ('image/svg+xml','attack.svg',False), ('audio/webm','voice.webm',True)])
def test_voice_label_cannot_make_active_content_inline(tmp_path, mime, name, inline):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    response = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={'kind':'voice', 'file':(io.BytesIO(b'<script>alert(1)</script>'),name,mime)})
    assert response.status_code == 201
    attachment = response.get_json()['message']['attachment']
    download = client.get(attachment['url'])
    assert download.status_code == 200
    assert download.headers['Content-Disposition'].startswith('inline' if inline else 'attachment')
    assert download.headers['X-Content-Type-Options'] == 'nosniff'

def test_device_header_rotation_does_not_reset_mutation_budget(tmp_path):
    client = make_test_app(tmp_path, RATE_LIMIT_MUTATIONS=2).test_client()
    token = demo_login(client)
    for n in range(3):
        response = client.patch('/api/profile', json={'display_name':'Test User'}, headers={**auth_headers(token), 'X-Takt-Device-Id':f'rotating-device-{n:04}'})
    assert response.status_code == 429


def test_revocation_cannot_be_bypassed_by_header_or_renewal(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    device = "revoked-device-0001"
    token = client.post('/api/auth/demo', headers={'X-Takt-Device-Id':device}).get_json()['csrf_token']
    old_cookie = client.get_cookie('session').value
    assert client.delete('/api/sessions/' + device, headers=auth_headers(token)).status_code == 200
    for headers in [{}, {'X-Takt-Device-Id':'different-device-0001'}]:
        assert client.get('/api/state', headers=headers).status_code == 401
    assert client.post('/api/sessions/renew', headers=auth_headers(token)).status_code == 401
    assert client.post('/api/auth/login', headers={'X-Takt-Device-Id':device}, json={'username':'alexey','password':'demo12345'}).status_code == 200
    assert client.get('/api/state').status_code == 200
    client.set_cookie('session', old_cookie)
    assert client.get('/api/state').status_code == 401


def test_read_receipts_require_csrf_or_legacy_custom_header(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client, 'legacy-device-0001')
    url = '/api/chats/1/messages?read=1'
    assert client.get(url).status_code == 403
    assert client.get(url, headers={'Sec-Fetch-Site':'cross-site', 'Sec-Fetch-Mode':'navigate'}).status_code == 403
    assert client.get(url, headers=auth_headers(token)).status_code == 200
    assert client.get(url, headers={'X-Takt-Device-Id':'legacy-device-0001'}).status_code == 200

def test_proxy_client_ip_requires_explicit_trust(tmp_path):
    application = make_test_app(tmp_path, TRUSTED_PROXY_CIDRS='10.2.3.4/32')
    with application.test_request_context('/', headers={'X-Forwarded-For':'198.51.100.1, 203.0.113.9'}, environ_base={'REMOTE_ADDR':'10.2.3.4'}):
        assert module.client_network_address() == '203.0.113.9'
    with application.test_request_context('/', headers={'X-Forwarded-For':'198.51.100.1'}, environ_base={'REMOTE_ADDR':'203.0.113.9'}):
        assert module.client_network_address() == '203.0.113.9'
    with application.test_request_context('/', headers={'X-Forwarded-For':'broken'}, environ_base={'REMOTE_ADDR':'10.2.3.4'}):
        assert module.client_network_address() == '10.2.3.4'


def test_blocked_peer_cannot_type_pin_react_or_signal(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    token = demo_login(client)
    call = client.post('/api/chats/1/calls', headers=auth_headers(token), json={}).get_json()['call']['id']
    with application.app_context():
        db = module.get_db()
        db.execute("INSERT INTO user_blocks VALUES(2,1,'2026-10-03')")
        db.commit()
    assert client.post('/api/chats/1/typing', headers=auth_headers(token), json={'typing':True}).status_code == 409
    assert client.put('/api/messages/1/pin', headers=auth_headers(token)).status_code == 409
    assert client.put('/api/messages/1/reactions', headers=auth_headers(token), json={'emoji':'❤️'}).status_code == 409
    assert client.get('/api/calls/'+call+'/signals').status_code == 404
    with application.app_context():
        db = module.get_db()
        db.execute("DELETE FROM realtime_events WHERE kind='presence'")
        module.emit_presence_event(db, 1)
        assert not db.execute("SELECT 1 FROM realtime_events WHERE kind='presence' AND user_id=2").fetchone()


def test_upload_conflict_and_quota_do_not_write_files(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    token = demo_login(client)
    first = client.post('/api/chats/1/messages', headers=auth_headers(token), json={'body':'existing', 'client_id':'used-album-id'})
    assert first.status_code == 201
    conflict = client.post('/api/chats/2/attachments', headers=auth_headers(token), data={'client_id':'new-attachment','message_client_id':'used-album-id','file':(io.BytesIO(b'data'),'file.txt')})
    assert conflict.status_code == 409
    assert list((tmp_path/'uploads').glob('*')) == []
    with application.app_context():
        db = module.get_db()
        db.execute("INSERT INTO attachment_storage_reservations VALUES('existing-data',1,10737418240,'2026-10-03')")
        db.commit()
    response = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={'file':(io.BytesIO(b'data'),'file.txt')})
    assert response.status_code == 409
    assert response.get_json()['code'] == 'STORAGE_QUOTA'
    assert list((tmp_path/'uploads').glob('*')) == []


def test_approval_requires_private_key_and_claim_requires_current_membership(tmp_path):
    from test_app import b64url
    application = make_test_app(tmp_path)
    first, second = application.test_client(), application.test_client()
    first_headers = auth_headers(demo_login(first, 'first-device-0001')) | {'X-Takt-Device-Id':'first-device-0001'}
    second_headers = auth_headers(demo_login(second, 'second-device-0002')) | {'X-Takt-Device-Id':'second-device-0002'}
    def register(client, headers, char):
        return client.put('/api/e2ee/devices/current', headers=headers, json={'identity_key':b64url(char*32),'credential':b64url(b'c'*64),'key_packages':[{'data':b64url(char*96)}]})
    assert register(first, first_headers, b'a').status_code == 201
    pending = register(second, second_headers, b'b').get_json()
    # Even the trusted cookie cannot approve without the MLS private key.
    response = first.patch('/api/e2ee/devices/second-device-0002/approve', headers=first_headers, json={'challenge':pending['approval_challenge']})
    assert response.status_code == 403
    assert response.get_json()['code'] == 'DEVICE_PROOF_REQUIRED'
    with application.app_context():
        db=module.get_db()
        db.execute("UPDATE chat_members SET removed_at='2026-10-03' WHERE user_id=1")
        db.commit()
    response=first.post('/api/e2ee/key-packages/claim',headers=first_headers,json={'username':'anton','claim_id':'claim-removed-0001'})
    assert response.status_code == 403
    assert response.get_json()['code'] == 'SHARED_CHAT_REQUIRED'

    with application.app_context():
        db=module.get_db()
        db.execute("UPDATE e2ee_devices SET status='revoked' WHERE user_id=1")
        db.commit()
    third=application.test_client()
    third_headers=auth_headers(demo_login(third, 'third-device-0003')) | {'X-Takt-Device-Id':'third-device-0003'}
    assert register(third, third_headers, b'c').get_json()['device']['status'] == 'pending'


def test_legacy_cookie_cannot_bootstrap_a_new_device_binding(tmp_path):
    client=make_test_app(tmp_path).test_client()
    with client.session_transaction() as session:
        session['user_id']=1
        session['csrf_token']='old-cookie-before-session-binding'
    assert client.get('/api/state',headers={'X-Takt-Device-Id':'new-spoofed-device-0001'}).status_code == 401
    assert client.get('/api/session').get_json()['authenticated'] is False
    assert client.post('/api/sessions/renew').status_code == 401
    assert client.post('/api/auth/login',json={'username':'alexey','password':'demo12345'}).status_code == 200
    assert client.get('/api/state').status_code == 200


def test_login_without_device_header_is_visible_and_revocable(tmp_path):
    application = make_test_app(tmp_path)
    browser = application.test_client()
    demo_login(browser)
    sessions = browser.get('/api/sessions').get_json()['sessions']
    assert len(sessions) == 1 and sessions[0]['current']
    other = application.test_client()
    token = demo_login(other)
    assert other.delete('/api/sessions/' + sessions[0]['id'], headers=auth_headers(token)).status_code == 200
    assert browser.get('/api/state').status_code == 401
    assert browser.get('/api/state', headers={'X-Takt-Device-Id':'replacement-device-0001'}).status_code == 401
    assert other.get('/api/state').status_code == 200


def test_login_cannot_reuse_another_accounts_device_id(tmp_path):
    application = make_test_app(tmp_path)
    first, second = application.test_client(), application.test_client()
    shared = {'X-Takt-Device-Id':'shared-device-00001'}
    first.post('/api/auth/demo', headers=shared)
    response = second.post('/api/auth/login', headers=shared, json={'username':'anton','password':'demo12345'})
    assert response.status_code == 200
    rows = second.get('/api/sessions').get_json()['sessions']
    assert len(rows) == 1 and rows[0]['current'] and rows[0]['id'] != shared['X-Takt-Device-Id']
    own = first.get('/api/sessions').get_json()['sessions']
    assert own[0]['id'] == shared['X-Takt-Device-Id'] and own[0]['current']


def test_bound_session_parallel_reads_and_writes_do_not_lock_database(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    import traceback
    application = make_test_app(tmp_path)
    errors = []
    original = application.error_handler_spec[None][None][Exception]

    @application.errorhandler(Exception)
    def capture(error):
        errors.append(traceback.format_exc())
        return original(error)

    owner = application.test_client()
    token = demo_login(owner)
    cookie = owner.get_cookie('session').value
    with application.app_context():
        import app as module
        module.get_db().execute("UPDATE app_sessions SET last_seen = '2000-01-01T00:00:00+00:00'")
        module.get_db().commit()

    def requests(worker):
        client = application.test_client()
        client.set_cookie('session', cookie)
        for n in range(20):
            if worker % 3 == 0:
                response = client.post('/api/chats/1/messages', json={'body':f'parallel {worker}-{n}'}, headers=auth_headers(token))
            else:
                response = client.get('/api/state' if worker % 3 == 1 else '/api/chats/1/messages?read=1', headers=auth_headers(token))
            assert response.status_code < 500, '\n'.join(errors)
    with ThreadPoolExecutor(max_workers=9) as pool:
        list(pool.map(requests, range(9)))
    assert not errors


@pytest.mark.parametrize('expired_heartbeat', [False, True])
def test_state_read_stays_available_during_another_device_write(tmp_path, monkeypatch, expired_heartbeat):
    import sqlite3
    import traceback
    application = make_test_app(tmp_path)
    errors = []
    original_handler = application.error_handler_spec[None][None][Exception]

    @application.errorhandler(Exception)
    def capture(error):
        errors.append(traceback.format_exc())
        return original_handler(error)

    client = application.test_client()
    demo_login(client)
    assert client.get('/api/state').status_code == 200
    if expired_heartbeat:
        with application.app_context():
            db = module.get_db()
            db.execute("UPDATE app_sessions SET last_seen = '2000-01-01T00:00:00+00:00'")
            db.commit()
    original_get_db = module.get_db
    def short_wait_db():
        db = original_get_db()
        db.execute('PRAGMA busy_timeout = 50')
        return db
    monkeypatch.setattr(module, 'get_db', short_wait_db)
    writer = sqlite3.connect(application.config['DATABASE'])
    try:
        writer.execute('BEGIN IMMEDIATE')
        response = client.get('/api/state')
        assert response.status_code == 200, '\n'.join(errors)
        assert response.get_json()['chats']
        writer.rollback()
        assert client.get('/api/state').status_code == 200
        with application.app_context():
            db = module.get_db()
            assert db.execute('SELECT last_seen FROM app_sessions WHERE user_id = 1').fetchone()[0] > '2000-01-01'
            db.execute("UPDATE app_session_bindings SET revoked_at = '2026-10-03' WHERE user_id = 1")
            db.commit()
        writer.execute('BEGIN IMMEDIATE')
        revoked = client.get('/api/state')
        assert revoked.status_code == 401
        assert revoked.get_json()['code'] == 'SESSION_REVOKED'
    finally:
        writer.rollback()
        writer.close()


def test_background_api_cannot_reissue_an_old_cookie_after_password_rotation(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    token = demo_login(client)
    old_cookie = client.get_cookie('session').value
    for path in ('/', '/messenger?source=native', '/static/icons/favicon.svg', '/api/state'):
        response = client.get(path)
        assert response.status_code == 200
        assert not response.headers.getlist('Set-Cookie'), path
    assert client.get('/api/session').headers.getlist('Set-Cookie')

    rotated = client.post('/api/account/password', headers=auth_headers(token),
                          json={'current_password': 'demo12345', 'new_password': 'new-test-password'})
    assert rotated.status_code == 200
    assert rotated.headers.getlist('Set-Cookie')

    old_client = application.test_client()
    old_client.set_cookie('session', old_cookie)
    stale = old_client.get('/api/state')
    assert stale.status_code == 401
    assert not stale.headers.getlist('Set-Cookie')
    assert not old_client.get('/api/session').headers.getlist('Set-Cookie')
    assert not old_client.get('/').headers.getlist('Set-Cookie')
    assert client.get('/api/state').status_code == 200


def test_private_thumbnail_stays_bound_to_a_live_authorized_session(tmp_path):
    from PIL import Image

    application = make_test_app(tmp_path)
    browser = application.test_client()
    device = 'private-poster-device'
    token = demo_login(browser, device)
    picture = io.BytesIO()
    Image.new('RGB', (120, 80), 'teal').save(picture, 'PNG')
    picture.seek(0)
    sent = browser.post('/api/chats/1/attachments', headers=auth_headers(token),
                        data={'kind': 'file', 'file': (picture, 'poster.png')})
    assert sent.status_code == 201
    url = sent.get_json()['message']['attachment']['url'] + '?preview=thumb'
    response = browser.get(url)
    assert response.status_code == 200
    assert response.cache_control.private and 'Cookie' in response.vary
    assert not response.headers.getlist('Set-Cookie')
    assert browser.get('/api/session').headers.getlist('Set-Cookie')
    old_cookie = browser.get_cookie('session').value

    # A shared browser can still have the original ETag in its HTTP cache.
    # Check access before evaluating it for either a revoked or a new account.
    conditional = {'If-None-Match': response.headers['ETag']}
    assert browser.get(url, headers=conditional).status_code == 304
    assert browser.delete('/api/sessions/' + device, headers=auth_headers(token)).status_code == 200
    assert browser.get(url, headers=conditional).status_code == 401
    assert not browser.get('/api/session').headers.getlist('Set-Cookie')
    switched = browser.post('/api/auth/login', json={'username': 'mama', 'password': 'demo12345'})
    assert switched.status_code == 200
    assert browser.get_cookie('session').value != old_cookie
    assert browser.get(url, headers=conditional).status_code == 404

    # Every still-signed session is outside its configured lifetime.
    application.config['PERMANENT_SESSION_LIFETIME'] = -1
    assert browser.get(url, headers=conditional).status_code == 401
    assert not browser.get('/').headers.getlist('Set-Cookie')
    assert not browser.get('/api/session').headers.getlist('Set-Cookie')
