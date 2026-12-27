from hashlib import sha1
from types import SimpleNamespace

import requests
import app
import takt_identity
from test_app import make_test_app, auth_headers

USER = dict(username='monitor_test', display_name='Test', password='synthetic-password-only')
SECURITY = '/api/account/security'
DEFAULT_SOURCES = {'common': [], 'xon': {'checked_at': None, 'enabled': False, 'possible': False, 'unavailable': False}}


def provider(monkeypatch):
    calls = []
    result = SimpleNamespace(leaked=False, fail=False)

    def get(url, **options):
        calls.append(url)
        assert options['headers']['Add-Padding'] == 'true' and not options['allow_redirects']
        if result.fail:
            raise requests.Timeout()
        digest = sha1(USER['password'].encode()).hexdigest().upper()
        assert url == 'https://api.pwnedpasswords.com/range/' + digest[:5]
        return SimpleNamespace(status_code=200, text=digest[5:] + (':3' if result.leaked else ':0'))
    monkeypatch.setattr(requests, 'get', get)
    return result, calls


def test_continuous_monitor_works_across_restarts_and_outages(tmp_path, monkeypatch):
    result, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    assert client.post('/api/auth/register', json=USER).status_code == 201
    state = client.get(SECURITY).json
    watch = state['password_monitor']
    assert watch['status'] == 'active' and not state['password_leaked']
    due = watch['checked_at'] + 6 * 3600
    assert len(calls) == 1
    restarted = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    with restarted.app_context():
        db = app.get_db()
        ticket = db.execute('SELECT token FROM password_monitor').fetchone()[0]
        digest = sha1(USER['password'].encode()).hexdigest().upper()
        assert USER['password'] not in ticket and digest not in ticket and ticket not in str(state)
        assert not app.takt_breach.run_one(db, due - 1)
        result.fail = True
        assert app.takt_breach.run_one(db, due)
        assert not app.takt_breach.run_one(db, due + 899)
    retry = client.get(SECURITY).json
    assert not retry['protected'] and retry['password_monitor']['status'] == 'retry'
    assert retry['password_monitor']['checked_at'] == watch['checked_at']
    result.fail, result.leaked = False, True
    with restarted.app_context():
        assert app.takt_breach.run_one(app.get_db(), due + 900)
    assert client.get(SECURITY).json['password_leaked']
    result.fail = True
    with restarted.app_context():
        assert app.takt_breach.run_one(app.get_db(), due + 900 + 6 * 3600)
    assert client.get(SECURITY).json['password_leaked']
    assert len(calls) == 4


def test_existing_session_can_enable_monitor_and_old_results_cannot_win(tmp_path, monkeypatch):
    result, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=False)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    assert client.get(SECURITY).json['password_monitor']['status'] == 'disabled'
    service.config['BREACH_CHECK'] = True
    app.takt_breach.init_monitor(service)
    assert client.get(SECURITY).json['password_monitor']['status'] == 'needs_password'

    def post(password):
        return client.post('/api/account/identity', headers=headers,
                           json=dict(action='check-password', current_password=password))

    assert post('not-the-password').status_code == 403
    assert not calls
    assert post(USER['password']).status_code == 200
    assert len(calls) == 1
    watch = client.get(SECURITY).json['password_monitor']
    assert watch['status'] == 'active'

    def race(*args, **kwargs):
        # A password change on another connection must not block on the provider.
        with service.app_context():
            other = app.get_db()
            other.execute('UPDATE users SET password_hash=? WHERE username=?', ('rotated', USER['username']))
            uid = other.execute('SELECT id FROM users WHERE username=?', (USER['username'],)).fetchone()[0]
            takt_identity.remember(other, uid, False, password='replacement', changed=True)
            other.commit()
        return SimpleNamespace(status_code=200, text=sha1(USER['password'].encode()).hexdigest().upper()[5:] + ':1')
    monkeypatch.setattr(requests, 'get', race)
    with service.app_context():
        assert app.takt_breach.run_one(app.get_db(), watch['checked_at'] + 21600)
    assert not client.get(SECURITY).json['password_leaked']


def test_idle_worker_starts_once_and_updates_without_login(tmp_path, monkeypatch):
    import threading
    result, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    assert client.post('/api/auth/register', json=USER).status_code == 201
    with service.app_context():
        db = app.get_db()
        db.execute('UPDATE password_monitor SET due_at=0')
        db.commit()
    result.leaked = True
    completed = threading.Event()
    run = app.takt_breach.run_one

    def check(db, now):
        done = run(db, now)
        completed.set()
        return done

    monkeypatch.setattr(app.takt_breach, 'run_one', check)
    service.testing = False
    client.get('/internal/ready')
    thread = service.extensions['breach_thread']
    try:
        assert completed.wait(5)
        assert client.get(SECURITY).json['password_leaked']
        assert len(calls) == 2 and service.extensions['breach_thread'] is thread
    finally:
        service.extensions['breach_stop'].set()
        thread.join(5)


def test_recovery_replaces_monitor_and_deletion_removes_it(tmp_path, monkeypatch):
    result, _ = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    with service.app_context():
        original = app.get_db().execute('SELECT token FROM password_monitor').fetchone()[0]
    auth = {'current_password':USER['password']}
    code = client.post('/api/account/recovery-code', headers=headers, json=auth).json['recovery_code']
    monkeypatch.setattr(takt_identity, 'check_password', lambda password: None)
    reset = client.post('/api/auth/recover', json=dict(username=USER['username'],
                        new_password='replacement-only', recovery_code=code))
    assert reset.status_code == 200
    assert client.get(SECURITY).json['password_monitor'] == {'status':'retry', 'checked_at':None, **DEFAULT_SOURCES}
    with service.app_context():
        assert app.get_db().execute('SELECT token FROM password_monitor').fetchone()[0] != original
    deleted = client.delete('/api/account', headers=auth_headers(reset.json['csrf_token']),
                            json=dict(current_password='replacement-only', confirmation=USER['username']))
    assert deleted.status_code == 200
    with service.app_context():
        assert not app.get_db().execute('SELECT 1 FROM password_monitor').fetchone()


def test_lost_key_requires_confirmation_and_preserves_alert(tmp_path, monkeypatch):
    result, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    result.leaked = True
    client = service.test_client()
    assert client.post('/api/auth/register', json={**USER, 'accept_risk':True}).status_code == 201
    with service.app_context():
        db = app.get_db()
        db.execute("UPDATE password_monitor SET token='invalid',due_at=0")
        db.commit()
        assert app.takt_breach.run_one(db, 1)
    assert len(calls) == 1
    state = client.get(SECURITY).json
    assert state['password_leaked'] and state['password_monitor']['status'] == 'needs_password'


def test_upgrade_preserves_existing_warning_and_next_password_login_activates(tmp_path, monkeypatch):
    import sqlite3
    _, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=False, BACKUP_FOLDER=str(tmp_path/'backups'))
    client = service.test_client()
    assert client.post('/api/auth/register', json=USER).status_code == 201
    with sqlite3.connect(service.config['DATABASE']) as db:
        db.execute('DROP TABLE password_monitor')
        db.execute('UPDATE login_protection SET leaked=1')
        db.execute('PRAGMA user_version=45')
        db.execute('DELETE FROM schema_migrations WHERE version>=46')
    upgraded = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True, BACKUP_FOLDER=str(tmp_path/'backups'))
    assert list((tmp_path/'backups').glob('pre-migration-v45-to-v48-*.sqlite3'))
    with upgraded.app_context():
        db = app.get_db()
        uid = db.execute('SELECT id FROM users WHERE username=?', (USER['username'],)).fetchone()[0]
        state = takt_identity.info(db, uid)
        assert state['password_leaked'] and state['password_monitor']['status'] == 'needs_password'
    new = upgraded.test_client()
    assert new.post('/api/auth/login', json=USER).status_code == 200
    state = new.get(SECURITY).json
    assert state['password_leaked'] and state['password_monitor']['status'] == 'active'
    assert len(calls) == 1


def test_database_and_app_secret_alone_do_not_unlock_the_monitor(tmp_path, monkeypatch):
    import sqlite3
    _, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    assert client.post('/api/auth/register', json=USER).status_code == 201
    isolated = tmp_path / 'restored'
    isolated.mkdir()
    with sqlite3.connect(service.config['DATABASE']) as source, sqlite3.connect(isolated/'takt-test.sqlite3') as restored:
        source.backup(restored)
    clone = make_test_app(isolated, DEMO_MODE=False, BREACH_CHECK=True)
    with clone.app_context():
        db = app.get_db()
        db.execute('UPDATE password_monitor SET due_at=0')
        db.commit()
        assert app.takt_breach.run_one(db, 1)
        assert not db.execute('SELECT 1 FROM password_monitor').fetchone()
    assert len(calls) == 1


def test_manual_password_check_uses_only_signed_in_monitor_and_limits_requests(tmp_path, monkeypatch):
    result, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    endpoint = '/api/account/identity'
    payload = {'action': 'check-password-now'}
    assert client.post(endpoint, json=payload).status_code == 403
    assert len(calls) == 1
    result.leaked = True
    response = client.post(endpoint, headers=headers, json=payload)
    assert response.status_code == 200
    assert response.json['password_monitor']['status'] == 'active'
    assert response.json['password_leaked'] and not response.json['protected']
    assert set(response.json) == {'password_monitor','password_leaked','protected'}
    assert len(calls) == 2
    assert client.get(SECURITY).json['password_leaked']
    assert client.post(endpoint, headers=headers, json=payload).status_code == 429
    assert len(calls) == 2
    # A different account cannot use our ticket even when supplying our user ID.
    result.leaked = False
    other = service.test_client()
    other_headers = auth_headers(other.post('/api/auth/register', json={**USER, 'username':'monitor_user2'}).json['csrf_token'])
    with service.app_context():
        db = app.get_db()
        db.execute('DELETE FROM password_monitor WHERE user_id=(SELECT id FROM users WHERE username=?)', ('monitor_user2',))
        db.commit()
    request = other.post(endpoint, headers=other_headers, json={**payload, 'user_id':1})
    assert request.status_code == 409
    assert request.json['code'] == 'PASSWORD_MONITOR_REQUIRED'
    assert len(calls) == 3


def test_manual_password_check_does_not_duplicate_a_claim_or_hide_an_outage(tmp_path, monkeypatch):
    result, calls = provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    result.leaked = True
    headers = auth_headers(client.post('/api/auth/register', json={**USER, 'accept_risk':True}).json['csrf_token'])
    previous = client.get(SECURITY).json['password_monitor']['checked_at']
    result.fail = True
    with service.app_context():
        db = app.get_db()
        uid = db.execute('SELECT user_id FROM password_monitor').fetchone()[0]
        now = previous + 1
        db.execute("UPDATE password_monitor SET state='pending', due_at=?", (now + 300,))
        db.commit()
        assert not app.takt_breach.run_one(db, now, manual_user=uid)
        assert len(calls) == 1
        db.execute("UPDATE password_monitor SET state='active'")
        db.commit()
    response = client.post('/api/account/identity', headers=headers, json={'action':'check-password-now'})
    assert response.status_code == 200
    assert response.json['password_monitor'] == {'status':'retry','checked_at':previous, **DEFAULT_SOURCES}
    assert response.json['password_leaked'] and not response.json['protected']
    assert len(calls) == 2


def test_common_is_a_separate_warning_even_if_online_lookup_is_unavailable(tmp_path, monkeypatch):
    import takt_password_sources as sources
    assert sources.common_password('password') == ['Django', 'zxcvbn']
    assert sources.common_password(USER['password']) == []
    # Use synthetic values only, and never make network requests in this test.
    ident = sha1(USER['password'].encode()).digest()
    monkeypatch.setattr(sources, '_screen', lambda: ident + b'\x01')
    monkeypatch.setattr(app.takt_breach, '_range', lambda prefix: None)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    response = client.post('/api/auth/register', json=USER)
    assert response.status_code == 409 and response.json['code'] == 'PASSWORD_COMMON'
    assert client.post('/api/auth/register', json={**USER, 'accept_risk': True}).status_code == 201
    report = client.get(SECURITY).json
    assert report['password_monitor']['common'] == ['Django']
    assert report['password_monitor']['status'] == 'retry'
    assert not report['protected'] and not report['password_leaked']
    # Check another edition without re-entering the password or storing its digest.
    monkeypatch.setattr(sources, '_screen', lambda: ident + b'\x02')
    assert client.get(SECURITY).json['password_monitor']['common'] == ['zxcvbn']


def test_extra_source_requires_consent_password_and_csrf_and_does_not_disclose_a_prefix(tmp_path, monkeypatch):
    import takt_password_sources as sources
    remote, primary = provider(monkeypatch)
    calls = []
    monkeypatch.setattr(sources, 'check_xon', lambda db, prefix: calls.append(prefix) or True)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    url = '/api/account/identity'
    enable = {'action': 'enable-xon', 'current_password': USER['password'], 'consent': True}
    assert client.post(url, json=enable).status_code == 403
    assert client.post(url, json={**enable, 'consent':False}, headers=headers).status_code == 400
    assert client.post(url, json={**enable, 'current_password':'not-the-password'}, headers=headers).status_code == 403
    assert calls == [] and len(primary) == 1
    assert client.post(url, json=enable, headers=headers).status_code == 200
    prefix = sources.xon_prefix(USER['password'])
    assert calls == [prefix] and len(prefix) == 10
    report = client.get(SECURITY).json
    xon = report['password_monitor']['xon']
    assert xon['enabled'] and xon['possible'] and xon['checked_at']
    assert not report['password_leaked'] and not report['protected']
    assert prefix not in str(report)
    with service.app_context():
        db = app.get_db()
        ticket = db.execute('SELECT token FROM password_monitor').fetchone()[0]
        assert prefix not in ticket
        monkeypatch.setattr(sources, 'check_xon', lambda db, prefix: None)
        assert app.takt_breach.run_one(db, xon['checked_at'] + 21600)
    watch = client.get(SECURITY).json['password_monitor']
    assert watch['status'] == 'active' and watch['xon'] == {**xon, 'unavailable':True}
    remote.fail = True
    monkeypatch.setattr(sources, 'check_xon', lambda db, prefix: False)
    data = client.post(url, json={'action':'check-password-now'}, headers=headers).json
    assert data['password_monitor']['status'] == 'retry'
    assert data['password_monitor']['xon']['possible']
    assert not data['password_monitor']['xon']['unavailable']
    remote.fail = False
    assert client.post(url, json={**enable,'action':'disable-xon'}, headers=headers).status_code == 200
    state = client.get(SECURITY).json['password_monitor']['xon']
    assert not state['enabled'] and state['possible']
    with service.app_context():
        db = app.get_db()
        uid = db.execute('SELECT user_id FROM password_monitor').fetchone()[0]
        monkeypatch.setattr(sources, 'check_xon', lambda *a: (_ for _ in ()).throw(AssertionError('opt-out ignored')))
        assert app.takt_breach.run_one(db, 1, manual_user=uid)
    monkeypatch.setattr(takt_identity, 'check_password', lambda password: False)
    updated = client.post('/api/account/password', headers=headers,
                          json={'current_password':USER['password'],'new_password':'replacement-only'})
    assert updated.status_code == 200
    assert client.get(SECURITY).json['password_monitor']['xon'] == DEFAULT_SOURCES['xon']


def test_extra_check_dropped_if_consent_is_withdrawn_before_second_request(tmp_path, monkeypatch):
    import takt_password_sources as sources
    provider(monkeypatch)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    def withdraw(_):
        db = app.get_db()
        user = db.execute('SELECT id,password_hash FROM users WHERE username=?', (USER['username'],)).fetchone()
        with db:
            assert app.takt_breach.configure_extra(db, user, USER['password'], False)
        return []
    monkeypatch.setattr(app.takt_breach, '_range', withdraw)
    monkeypatch.setattr(sources, 'check_xon', lambda *a: (_ for _ in ()).throw(AssertionError('opt-out ignored')))
    response = client.post('/api/account/identity', json={'action':'enable-xon', 'consent':True,
                            'current_password':USER['password']}, headers=headers)
    assert response.status_code == 200
    assert client.get(SECURITY).json['password_monitor']['xon'] == DEFAULT_SOURCES['xon']


def test_xon_validates_responses_does_not_follow_redirects_and_shares_rate_limit(tmp_path, monkeypatch):
    import takt_password_sources as sources
    import json
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    # Published interoperability fixture from XposedOrNot-Python/tests/test_password.py.
    prefix = sources.xon_prefix('password123')
    assert prefix == 'aa77c1b9b7'
    calls = []
    class Reply:
        status_code = 200
        headers = {'Content-Type':'application/json; charset=utf-8'}
        body = {'SearchPassAnon':{'anon':prefix,'count':'3'}}
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def iter_content(self, size): yield json.dumps(self.body).encode()
    response = Reply()
    def get(url, **kwargs):
        calls.append(url)
        assert url == sources.XON_URL + prefix
        assert kwargs['allow_redirects'] is False and kwargs['stream']
        return response
    monkeypatch.setattr(requests, 'get', get)
    with service.app_context():
        db = app.get_db()
        assert sources.check_xon(db,prefix) is True and not db.in_transaction
        assert sources.check_xon(db,prefix) is None and len(calls) == 1
        monkeypatch.setattr(sources,'_claim',lambda db:True)
        for status,body,expected in [
            (200,{'SearchPassAnon':{'anon':'0000000000','count':'8'}},None),
            (200,{'SearchPassAnon':{'anon':prefix,'count':-1}},None),
            (200,{'SearchPassAnon':{'anon':prefix,'count':'0'}},False),
            (404,{'Error':'Not found'},False), (404,{},None),(429,{},None),
            (302,{},None), (200,'x'*20000,None)]:
            response.status_code, response.body = status,body
            assert sources.check_xon(db,prefix) is expected


def test_secondary_timer_independent_of_primary_retries_and_login(tmp_path, monkeypatch):
    import takt_password_sources as sources
    monitor = app.takt_breach
    provider_state, _ = provider(monkeypatch)
    calls = []
    monkeypatch.setattr(sources, 'check_xon', lambda db, prefix: calls.append(prefix) or False)
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    provider_state.fail = True
    enable = {'action':'enable-xon', 'consent':True, 'current_password':USER['password']}
    assert client.post('/api/account/identity', json=enable, headers=headers).status_code == 200
    assert client.post('/api/account/identity', json=enable, headers=headers).status_code == 429
    start = client.get(SECURITY).json['password_monitor']['xon']['checked_at']
    assert start and len(calls) == 1
    with service.app_context():
        db = app.get_db()
        assert monitor.run_one(db, start + monitor.RETRY)
        assert len(calls) == 1
        uid = db.execute('SELECT user_id FROM password_monitor').fetchone()[0]
        monkeypatch.setattr(monitor, 'time', SimpleNamespace(time=lambda: start + 3600))
        provider_state.fail = False
        with db:
            monitor.remember(db, uid, False, password=USER['password'])
        assert not monitor.run_one(db, start + monitor.INTERVAL - 1)
        assert monitor.run_one(db, start + monitor.INTERVAL)
        assert len(calls) == 2


def test_provider_smoke_check_uses_only_the_public_fixture(monkeypatch):
    import takt_password_sources as sources
    prefixes = []
    for response in [True, False, None]:
        monkeypatch.setattr(sources, '_fetch_xon', lambda prefix: prefixes.append(prefix) or response)
        assert sources.provider_self_test() is (response is True)
    assert prefixes == ['aa77c1b9b7'] * 3
    monkeypatch.setattr(sources, 'xon_prefix', lambda _: '1234567890')
    assert not sources.provider_self_test()
    assert len(prefixes) == 3
