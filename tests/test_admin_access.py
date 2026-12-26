"""Browser navigation to /admin can explain a denial without exposing the console."""
from test_app import make_test_app


BROWSER = {
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
}


def test_access_page_preserves_authorization_and_retry(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False, ADMIN_IDS='')
    client = service.test_client()
    anonymous = client.get('/admin', headers=BROWSER)
    assert anonymous.status_code == 401
    assert anonymous.mimetype == 'text/html'
    assert 'Войдите в Такт' in anonymous.text

    result = client.post('/api/auth/register', json={
        'username': 'test_member', 'display_name': 'Test member', 'password': 'test-local-browser-only',
    })
    assert result.status_code == 201
    uid = client.get('/api/session').json['user']['id']
    service.config['SERVICE_MODERATOR_IDS'] = str(uid)
    member = client.get('/admin', headers={'Accept': 'text/html'})
    assert member.status_code == 403
    assert member.mimetype == 'text/html'
    assert 'Нужны права администратора' in member.text
    for denied in (anonymous, member):
        assert denied.cache_control.no_store
        assert "frame-ancestors 'none'" in denied.headers['Content-Security-Policy']
        assert 'src="/static/icons/favicon.svg"' in denied.text
        assert 'href="/" target="_blank" rel="noopener noreferrer"' in denied.text
        assert 'href="/admin"' in denied.text and 'Открыть админ-консоль' in denied.text
        assert '<script' not in denied.text and '<form' not in denied.text
        assert 'test_member' not in denied.text and result.json['csrf_token'] not in denied.text

    service.config['ADMIN_IDS'] = str(uid)
    allowed = client.get('/admin', headers=BROWSER)
    assert allowed.status_code == 200 and '/static/js/admin.js' in allowed.text
    assert allowed.cache_control.no_store
    assert allowed.headers['Content-Security-Policy'] == anonymous.headers['Content-Security-Policy']


def test_admin_json_and_api_errors_stay_json(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False, ADMIN_IDS='')
    client = service.test_client()
    for code in (401, 403):
        baseline = client.get('/admin')
        assert baseline.is_json and baseline.status_code == code
        for headers in (
            {'Accept': '*/*'}, {'Accept': 'text/*'}, {'Accept': 'application/json'},
            {'Accept': 'text/html;q=0,*/*'}, {'Accept': 'application/json,text/html;q=0.5'},
            {'Accept': 'text/html', 'Sec-Fetch-Mode': 'cors'},
            {'Accept': 'text/html', 'X-Requested-With': 'XMLHttpRequest'},
        ):
            response = client.get('/admin', headers=headers)
            assert response.status_code == code and response.json == baseline.json
        for path in ('/api/admin/queue', '/api/admin/log', '/api/admin/registrations', '/api/admin/screenshots/1'):
            response = client.get(path, headers=BROWSER)
            assert response.status_code == code and response.is_json
        if code == 401:
            assert client.post('/api/auth/register', json={
                'username': 'test_client', 'display_name': 'Test client', 'password': 'test-local-client-only',
            }).status_code == 201
