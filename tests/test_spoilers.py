import io
from PIL import Image
from test_app import make_test_app, demo_login, auth_headers

def test_spoiler_survives_upload_history_reply_and_chat_preview(tmp_path):
    app=make_test_app(tmp_path); client=app.test_client(); token=demo_login(client)
    data=io.BytesIO(); Image.new('RGB',(64,96),'red').save(data,format='PNG'); raw=data.getvalue()
    response=client.post('/api/chats/1/attachments',headers=auth_headers(token),data={'file':(io.BytesIO(raw),'secret.png'),'spoiler':'1'})
    assert response.status_code==201
    message=response.get_json()['message']; assert message['attachment']['spoiler'] is True
    state=client.get('/api/state').get_json()
    assert next(chat for chat in state['chats'] if chat['id']==1)['last_attachment']['spoiler'] is True
    reply=client.post('/api/chats/1/messages',headers=auth_headers(token),json={'body':'reply','reply_to_id':message['id']})
    assert reply.get_json()['message']['reply']['attachment']['spoiler'] is True
    assert client.get(message['attachment']['url']).data==raw
    plain=client.post('/api/chats/1/attachments',headers=auth_headers(token),data={'file':(io.BytesIO(raw),'plain.png')})
    assert plain.get_json()['message']['attachment']['spoiler'] is False

def test_cache_clear_keeps_session_and_requires_csrf(tmp_path):
    client=make_test_app(tmp_path).test_client(); token=demo_login(client)
    assert client.post('/api/cache/clear').status_code==403
    response=client.post('/api/cache/clear',headers=auth_headers(token))
    assert response.status_code==200
    assert response.headers['Clear-Site-Data']=='"cache"'
    assert client.get('/api/state').status_code==200
