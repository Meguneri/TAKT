import json

import app as app_module
import takt_hero_packs as packs
from test_app import demo_login, make_test_app


def test_hero_stickers_send_retry_forward_reply_gallery_and_history(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    headers = {'X-CSRF-Token': token}
    messages = []
    for provider_id in packs.HEROES:
        payload = dict(provider='takt', kind='sticker', provider_id=provider_id, client_id=provider_id,
                       url='https://evil.example/x.svg', title='<script>', width=99999)
        sent = client.post('/api/chats/1/media', json=payload, headers=headers)
        assert sent.status_code == 201
        message = sent.get_json()['message']
        assert message['body'] == 'Стикер'
        assert message['media'] == packs.sticker_media(provider_id)
        duplicate = client.post('/api/chats/1/media', json=payload, headers=headers).get_json()
        assert duplicate['duplicate'] and duplicate['message']['id'] == message['id']
        messages.append(message)
    ids = {message['id'] for message in messages}
    for kind in ('media', 'stickers'):
        shared = client.get(f'/api/chats/1/shared?kind={kind}').get_json()['messages']
        assert ids <= {message['id'] for message in shared}
    for kind in ('photos', 'gifs', 'videos', 'files', 'links'):
        shared = client.get(f'/api/chats/1/shared?kind={kind}').get_json()['messages']
        assert not ids.intersection(message['id'] for message in shared)
    history = client.get('/api/chats/1/messages?peek=1').get_json()['messages']
    assert all(next(item for item in history if item['id'] == message['id'])['media'] == message['media'] for message in messages)
    reply = client.post('/api/chats/1/messages', json={'body': 'Ответ', 'reply_to_id': messages[0]['id']}, headers=headers)
    assert reply.status_code == 201
    assert reply.get_json()['message']['reply']['media'] == messages[0]['media']
    assert client.patch(f"/api/messages/{messages[0]['id']}", json={'body': 'text'}, headers=headers).status_code == 409
    forwarded = client.post(f"/api/messages/{messages[0]['id']}/forward", json={'chat_id': 1}, headers=headers)
    assert forwarded.status_code == 201
    assert forwarded.get_json()['message']['media'] == messages[0]['media']
    body = packs.STICKER_PREFIX + 'hots-murky'
    assert app_module.provider_media_from_body(body) == packs.sticker_media('hots-murky')
    assert client.get('/static/packs/hots/stickers-v1.svg').status_code == 200
    assert client.get('/static/packs/hots/emojis-v1.svg').status_code == 200
    public_asset = app.test_client().get('/api/packs/hots/stickers-v1.svg', headers={'Accept-Encoding': 'gzip'})
    assert public_asset.status_code == 200
    assert public_asset.mimetype == 'image/svg+xml'
    assert public_asset.headers['Content-Encoding'] == 'gzip'
    assert public_asset.cache_control.immutable and public_asset.cache_control.max_age == 31536000


def test_hero_catalog_rejects_unknown_ids_and_preserves_giphy_validation(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = {'X-CSRF-Token': demo_login(client)}
    for provider_id in ('hots-unknown', '../murky', 'hots-murky#diablo', 'hots-murky:evil'):
        assert packs.sticker_media(provider_id) is None
        assert app_module.provider_media_from_body(packs.STICKER_PREFIX + provider_id) is None
        assert client.post('/api/chats/1/media', json=dict(provider='takt', kind='sticker', provider_id=provider_id), headers=headers).status_code == 400
    assert client.post('/api/chats/1/media', json=dict(provider='takt', kind='gif', provider_id='hots-murky'), headers=headers).status_code == 400
    assert client.post('/api/chats/1/media', json=dict(provider='giphy', kind='sticker', provider_id='hots-murky', url='https://evil.example/x.svg'), headers=headers).status_code == 400
    for version, body in [(1, '__TAKT_GIPHY__:1:gif:abc:https://media.giphy.com/abc.gif'),
                          (2, '__TAKT_GIPHY__:2:' + json.dumps(dict(kind='sticker', provider_id='abc', url='https://media.giphy.com/abc.gif')))]:
        assert app_module.provider_media_from_body(body)['provider'] == 'giphy', version
