import re
from hashlib import sha1
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pyotp
import requests

import app
import takt_identity as identity
from test_app import make_test_app, auth_headers

USER = dict(username='test_identity', display_name='Test user', password='original-test-password')


def test_breach_warning_and_opt_in(tmp_path, monkeypatch):
    service = make_test_app(tmp_path, DEMO_MODE=False, BREACH_CHECK=True)
    client = service.test_client()
    digest = sha1(USER['password'].encode()).hexdigest().upper()

    def query(url, headers, **kwargs):
        assert url == 'https://api.pwnedpasswords.com/range/' + digest[:5]
        assert headers['Add-Padding'] == 'true' and not kwargs['allow_redirects']
        return SimpleNamespace(status_code=200, text=digest[5:] + ':4\r\n' + 'A' * 35 + ':0')
    monkeypatch.setattr(identity.requests, 'get', query)
    response = client.post('/api/auth/register', json=USER)
    assert response.status_code == 409 and response.json['code'] == 'PASSWORD_LEAKED'
    assert client.post('/api/auth/register', json={**USER, 'accept_risk': 1}).status_code == 409
    assert client.post('/api/auth/register', json={**USER, 'accept_risk': True}).status_code == 201
    assert client.get('/api/account/security').json['password_leaked']
    def unavailable(*args, **kwargs):
        raise requests.Timeout
    monkeypatch.setattr(identity.requests, 'get', unavailable)
    auth = client.post('/api/auth/login', json=USER).json
    assert client.get('/api/account/security').json['password_leaked']
    headers = auth_headers(auth['csrf_token'])
    monkeypatch.setattr(identity, 'check_password', lambda password: True)
    change = dict(current_password=USER['password'], new_password='test-replacement')
    assert client.post('/api/account/password', json=change, headers=headers).json['code'] == 'PASSWORD_LEAKED'
    monkeypatch.setattr(identity, 'check_password', lambda password: None)
    assert client.post('/api/account/password', json=change, headers=headers).status_code == 200
    state = client.get('/api/account/security').json
    assert not state['password_leaked'] and not state['protected']


def test_second_factor_and_recovery(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False)
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    password = dict(current_password=USER['password'])
    def mutate(action, **data):
        return client.post('/api/account/identity', json=dict(action=action, **password, **data), headers=headers)
    code = client.post('/api/account/recovery-code', headers=headers, json=password).json['recovery_code']
    start = mutate('otp-start').json
    otp = pyotp.TOTP(start['secret'])
    first = otp.now()
    assert mutate('otp-confirm', ticket=start['ticket'], otp='bad').status_code == 400
    assert mutate('otp-confirm', ticket=start['ticket'], otp=first).status_code == 200
    assert client.get('/api/account/security').json['two_factor']
    assert mutate('otp-off').status_code == 403
    other = service.test_client()
    for payload in (USER, dict(USER, otp=first)):
        assert other.post('/api/auth/login', json=payload).json['code'] == 'OTP_REQUIRED'
    assert not other.get('/api/session').json['authenticated']
    assert other.post('/api/auth/login', json=dict(USER, otp=otp.at(identity.time.time()+30))).status_code == 200
    assert client.post('/api/presence', headers=headers, json={}).json['login_alert']
    assert not client.post('/api/presence', headers=headers, json={}).json['login_alert']
    recovery = dict(username=USER['username'], new_password='replacement-test', recovery_code=code)
    assert other.post('/api/auth/recover', json=recovery).status_code == 200
    assert not other.get('/api/account/security').json['two_factor']
    assert not client.get('/api/session').json['authenticated']


def test_google_requires_browser_and_app_and_unique_subject(tmp_path, monkeypatch):
    service = make_test_app(tmp_path, DEMO_MODE=False, AUTH_ORIGIN='https://chat.example.org',
                            GOOGLE_CLIENT_ID='client', GOOGLE_CLIENT_SECRET='test')
    client = service.test_client()
    monkeypatch.setattr(identity, 'exchange_google', lambda *args: 'verified-subject')
    def google(mode):
        start = client.post('/api/auth/google/start', json={'mode':mode}).json
        query = parse_qs(urlsplit(start['url']).query)
        assert query['code_challenge_method'] == ['S256'] and 'test' not in query
        endpoint = '/api/auth/google/callback?state=' + query['state'][0] + '&code=valid'
        assert query['redirect_uri'] == ['https://chat.example.org/api/auth/google/callback']
        assert service.test_client().get(endpoint, base_url='https://wrong.example.org').status_code == 400
        endpoint = 'https://chat.example.org' + endpoint
        reply = service.test_client().get(endpoint)
        assert reply.headers['Cache-Control'] == 'no-store'
        assert "frame-ancestors 'none'" in reply.headers['Content-Security-Policy']
        assert reply.status_code == 200
        assert service.test_client().get(endpoint).status_code == 400
        return dict(ticket=start['ticket'], proof=re.search(r'<input readonly value="([a-zA-Z0-9_-]{32})"', reply.text)[1], method='google')
    grant = google('register')
    assert client.post('/api/auth/register', json={**grant, **USER, 'username':''}).status_code == 400
    assert client.post('/api/auth/register', json={**grant, **USER}).status_code == 201
    other = service.test_client()
    assert other.post('/api/auth/register', json={**google('register'), **USER, 'username':'duplicate'}).status_code == 409
    assert other.post('/api/auth/login', json={'username':USER['username']}).status_code == 401
    login = google('login')
    assert other.post('/api/auth/identity', json={**login, 'ticket':'invalid'}).status_code == 400
    assert other.post('/api/auth/identity', json=login).status_code == 200
    assert other.post('/api/auth/identity', json=login).status_code == 400
    assert other.get('/api/account/security').json['google_linked']
    with service.app_context():
        assert app.get_db().execute('SELECT COUNT(*) FROM users').fetchone()[0] == 1


def test_methods_disabled_without_https_and_bad_key_rejected(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False)
    client = service.test_client()
    assert not client.get('/api/session').json['google_available']
    assert client.post('/api/auth/google/start',json={'mode':'login'}).status_code == 400
    assert client.post('/api/auth/passkey/start',json={}).status_code == 400
    service.config['AUTH_ORIGIN'] = 'https://test.example.org'
    start = client.post('/api/auth/passkey/start',json={}).json
    assert start['options']['userVerification'] == 'required'
    assert client.post('/api/auth/identity',json={'ticket':start['ticket'],'credential':{}}).status_code == 400
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    options = dict(action='key-start',current_password=USER['password'])
    assert client.post('/api/account/identity', json=options).status_code in (400,403)
    data = client.post('/api/account/identity',headers=headers,json=options).json
    assert data['options']['rp']['id'] == 'test.example.org'


def test_oauth_origin_and_cancelled_flow(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False, GOOGLE_CLIENT_ID='example', GOOGLE_CLIENT_SECRET='test')
    client = service.test_client()
    for invalid in ['https://151.243.181.177', 'http://chat.example.org', 'https://foo.example.org/path',
                    'https://foo.example.org:99999', 'https://bad..example.org']:
        service.config['AUTH_ORIGIN'] = invalid
        assert not client.get('/api/session').json['google_available']
    service.config['AUTH_ORIGIN'] = origin = 'https://auth.aestryon.com'
    reply = client.post('/api/auth/google/start', json={'mode':'link'})
    query = parse_qs(urlsplit(reply.json['url']).query)
    assert query['redirect_uri'] == [origin+'/api/auth/google/callback']
    assert query['scope'] == ['openid']
    callback = query['redirect_uri'][0] + '?state=' + query['state'][0]
    denied = client.get(callback + '&error=access_denied')
    assert denied.status_code == 400
    assert 'отменён' in denied.text and '<input' not in denied.text
    assert 'ссылка уже использована' in client.get(callback + '&code=late').text


def test_google_link_requires_local_account_and_second_factor(tmp_path, monkeypatch):
    service = make_test_app(tmp_path, DEMO_MODE=False, AUTH_ORIGIN='https://auth.aestryon.com',
                            GOOGLE_CLIENT_ID='example', GOOGLE_CLIENT_SECRET='test')
    client = service.test_client()
    headers = auth_headers(client.post('/api/auth/register', json=USER).json['csrf_token'])
    monkeypatch.setattr(identity, 'exchange_google', lambda *args: 'test-sub')
    def grant(mode):
        start = client.post('/api/auth/google/start', json={'mode':mode}).json
        query = parse_qs(urlsplit(start['url']).query)
        resp = service.test_client().get(query['redirect_uri'][0]+'?state='+query['state'][0]+'&code=fake')
        return dict(ticket=start['ticket'], proof=re.search(r'<input readonly value="([a-zA-Z0-9_-]{32})"',resp.text)[1],method='google')
    other = service.test_client()
    link = grant('link')
    assert other.post('/api/auth/identity',json=link).status_code == 400
    post = lambda **params: client.post('/api/account/identity',json=params,headers=headers)
    assert post(action='google-link',**link).status_code == 403
    assert post(action='google-link',current_password=USER['password'],**link).status_code == 200
    start = post(action='otp-start',current_password=USER['password']).json
    otp = pyotp.TOTP(start['secret'])
    assert post(action='otp-confirm',current_password=USER['password'],ticket=start['ticket'],otp=otp.now()).status_code == 200
    login = grant('login')
    assert other.post('/api/auth/identity',json=login).json['code'] == 'OTP_REQUIRED'
    assert not other.get('/api/session').json['authenticated']
    login['otp'] = otp.at(identity.time.time()+30)
    assert other.post('/api/auth/identity',json=login).status_code == 200


def test_google_auto_return_is_local_and_never_displays_a_code(tmp_path, monkeypatch):
    origin = 'https://chat.example.org'
    service = make_test_app(tmp_path, DEMO_MODE=False, AUTH_ORIGIN=origin,
                            GOOGLE_CLIENT_ID='client', GOOGLE_CLIENT_SECRET='test')
    client = service.test_client()
    monkeypatch.setattr(identity, 'exchange_google', lambda *args: 'automatic-subject')
    def start(target):
        return client.post('/api/auth/google/start', json={'mode':'register', 'return_to':target})
    for bad in ('https://external.invalid', 'http://localhost:3000', 'http://127.0.0.1:9000/test'):
        assert start(bad).status_code == 400
    target = 'http://127.0.0.1:53212/takt/' + 'b' * 48
    result = start(target).json
    state = parse_qs(urlsplit(result['url']).query)['state'][0]
    url = origin+'/api/auth/google/callback?state='+state+'&code=test'
    response = client.get(url)
    assert response.status_code == 200 and target in response.text
    assert '<input' not in response.text and 'clipboard' not in response.text and result['ticket'] not in response.text
    proof = re.search(r'const proof = "([a-zA-Z0-9_-]{32})"', response.text)[1]
    assert client.post('/api/auth/register',json={**USER,'method':'google','ticket':result['ticket'],'proof':proof}).status_code == 201
    assert client.get(url).status_code == 400
