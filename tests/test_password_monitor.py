from hashlib import sha1
from types import SimpleNamespace

import requests
import app
import takt_identity
from test_app import make_test_app, auth_headers

USER = dict(username='monitor_test', display_name='Test', password='synthetic-password-only')
SECURITY = '/api/account/security'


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
    assert client.get(SECURITY).json['password_monitor'] == {'status':'retry', 'checked_at':None}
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
    assert list((tmp_path/'backups').glob('pre-migration-v45-to-v47-*.sqlite3'))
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
    assert response.json['password_monitor'] == {'status':'retry','checked_at':previous}
    assert response.json['password_leaked'] and not response.json['protected']
    assert len(calls) == 2
