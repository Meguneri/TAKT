"""Isolated VPS console, without real accounts, credentials or images."""
import io
from PIL import Image
from test_app import make_test_app, auth_headers


def register(service, username):
    client = service.test_client()
    res = client.post('/api/auth/register', json={'username':username, 'display_name':username,
                      'password':'sample-only-password', 'source':'web'})
    assert res.status_code == 201
    return client, auth_headers(res.json['csrf_token']), client.get('/api/session').json['user']['id']


def test_console_access_and_registration_privacy(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False, ADMIN_COUNTRIES='127.0.0.0/8=DE')
    admin, headers, uid = register(service, 'admin_test')
    service.config['ADMIN_IDS'] = str(uid)
    other, _, outsider = register(service,'outside')
    service.config['SERVICE_MODERATOR_IDS'] = str(outsider)
    for path in ('/admin','/api/admin/queue','/api/admin/registrations','/api/admin/log','/api/admin/screenshots/1'):
        assert service.test_client().get(path).status_code == 401
        assert other.get(path).status_code == 403
    assert admin.get('/admin').status_code == 200
    assert admin.get('/api/account/security').json['admin'] is True
    res = admin.get('/api/admin/registrations')
    assert res.status_code == 200 and res.cache_control.no_store
    assert res.json['items'][0]['country'] == 'DE'
    assert res.json['items'][0]['method'] == 'password'
    assert res.json['items'][0]['source'] == 'web'
    assert '127.0.0.1' not in res.text and 'password_hash' not in res.text
    assert admin.get('/api/admin/registrations', headers=headers).status_code == 200
    assert admin.post('/api/auth/login', json={'username':'admin_test','password':'sample-only-password'}).status_code == 200
    for path in ('/api/admin/registrations','/api/admin/queue','/api/admin/log'):
        stale = admin.get(path, headers=headers)
        assert stale.status_code == 403 and 'items' not in stale.json
    assert len(admin.get('/api/admin/registrations').json['items']) == 2


def test_feedback_lifecycle(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False)
    admin, owner, uid = register(service,'admin_test')
    service.config['ADMIN_IDS'] = str(uid)
    client, headers, _ = register(service,'beta_user')
    body = {'kind':'bug','details':'Cannot send image', 'platform':'android', 'version':'0.8.204'}
    assert client.post('/api/support',data=body).status_code == 403
    assert client.post('/api/support',headers=headers,data={**body,'screenshot':(io.BytesIO(b'bad'),'img.jpg')}).status_code == 400
    buf = io.BytesIO()
    Image.new('RGB',(11,11),'red').save(buf,'JPEG',comment=b'sensitive')
    # Multipart has overhead above the 4 MiB limit for an individual upload.
    too_large = buf.getvalue().ljust(4 * 1024 * 1024 + 1, b' ')
    assert client.post('/api/support', headers=headers, data={
        **body, 'screenshot': (io.BytesIO(too_large), 'screen.jpg'),
    }).status_code == 400
    buf.seek(0)
    sent = client.post('/api/support',headers=headers,data={**body,'screenshot':(buf,'personal.jpg')})
    assert sent.status_code == 201
    rid = sent.json['id']
    img = admin.get(f'/api/admin/screenshots/{rid}')
    assert img.status_code == 200 and img.mimetype == 'image/jpeg' and b'sensitive' not in img.data
    assert client.get(f'/api/admin/screenshots/{rid}').status_code == 403
    assert client.post('/api/support',headers=headers,data={**body,'kind':'account','subject':'@admin_test'}).status_code == 201
    assert client.post('/api/support',headers=headers,data={**body,'kind':'complaint'}).status_code == 201
    assert len(admin.get('/api/admin/queue').json['items']) == 3
    assert admin.get('/api/admin/queue?kind=account').json['items'][0]['subject'] == 'admin_test'
    path = f'/api/admin/queue/support/{rid}'
    edit = {'status':'in_progress','note':'Internal note'}
    assert client.patch(path,headers=headers,json=edit).status_code == 403
    assert admin.patch(path,json=edit).status_code == 403
    assert admin.patch(path,headers=owner,json=edit).status_code == 200
    assert admin.get('/api/admin/queue?status=open&kind=bug').json['items'] == []
    assert admin.get('/api/admin/log').json['items'][0]['note'] == 'Internal note'
    assert admin.patch(path,headers=owner,json={'status':'done'}).status_code == 200
    assert len(admin.get('/api/admin/queue?status=done').json['items']) == 1
    assert admin.patch(path,headers=owner,json={'status':'invalid'}).status_code == 400
    assert client.delete('/api/account',headers=headers,json={'confirmation':'beta_user','current_password':'sample-only-password'}).status_code == 200
    assert admin.get(f'/api/admin/screenshots/{rid}').status_code == 404


def test_message_cases_keep_moderation_actions(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False)
    admin, headers, uid = register(service,'service_admin')
    service.config['ADMIN_IDS'] = str(uid)
    sender, sh, _ = register(service,'member_one')
    actor, ah, _ = register(service,'member_two')
    chat = sender.post('/api/chats', headers=sh,json={'kind':'group','title':'Group','usernames':['member_two']}).json['chat']['id']
    sent = sender.post(f'/api/chats/{chat}/messages', headers=sh, json={'body':'Sample message','client_id':'admin-test-message'})
    mid = sent.json['message']['id']
    rid = actor.post(f'/api/messages/{mid}/reports', headers=ah, json={'reason':'spam'}).json['report_id']
    row = admin.get('/api/admin/queue?kind=message').json['items'][0]
    assert row['excerpt']=='Sample message' and row['id']==rid
    path = f'/api/admin/queue/message/{rid}'
    assert admin.patch(path,headers=headers,json={'status':'done'}).status_code == 400
    assert admin.patch(path,headers=headers,json={'status':'in_progress','note':'Verify'}).status_code == 200
    assert admin.patch(f'/api/reports/{rid}',headers=headers,json={'action':'dismiss'}).status_code == 200
    assert admin.get('/api/admin/queue?status=done').json['items'][0]['resolution']=='no_violation'
    assert actor.get('/api/reports').json['reports'][0]['status']=='dismissed'
    assert 'Verify' not in actor.get('/api/reports').text
    assert 'dismiss' in admin.get('/api/admin/log').text
