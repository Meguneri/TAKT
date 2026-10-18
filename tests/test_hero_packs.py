import json

import app as app_module
import takt_hero_packs as packs
from test_app import demo_login, make_test_app


def test_hero_stickers_send_retry_forward_reply_gallery_and_history(tmp_path):
    app = make_test_app(tmp_path, RATE_LIMIT_MUTATIONS=1000)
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
        shared, before = [], 0
        while True:
            page = client.get(f'/api/chats/1/shared?kind={kind}&before={before}').get_json()
            shared.extend(page['messages'])
            if not page['next_before']:
                break
            assert page['next_before'] != before
            before = page['next_before']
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


def test_hero_favorites_persist_resend_and_are_scoped_without_changing_giphy(tmp_path):
    app = make_test_app(tmp_path)
    owner = app.test_client()
    headers = {'X-CSRF-Token': demo_login(owner)}
    path = '/api/media/favorites/takt/hots-arthas'
    assert app.test_client().put(path, json={'kind': 'sticker'}).status_code == 401
    assert owner.put(path, json={'kind': 'sticker'}).status_code == 403
    untrusted = dict(kind='sticker', url='https://evil.example/fake.svg', preview_url='bad',
                     title='wrong', width=99999, height=-1)
    for _ in range(2):
        response = owner.put(path, json=untrusted, headers=headers)
        assert response.status_code == 200
        favorite = response.get_json()['favorite']
        assert {key: favorite[key] for key in packs.sticker_media('hots-arthas')} == packs.sticker_media('hots-arthas')
    # The same provider_id can legitimately exist in GIPHY. Providers must not
    # overwrite or delete each other's entries in the existing favorites table.
    giphy_path = '/api/media/favorites/giphy/hots-arthas'
    giphy = dict(kind='sticker', url='https://media.giphy.com/media/hots-arthas/giphy.gif')
    assert owner.put(giphy_path, json=giphy, headers=headers).status_code == 200
    favorites = owner.get('/api/media/favorites?kind=sticker&include=takt').get_json()['favorites']
    assert {(item['provider'], item['provider_id']) for item in favorites} == {('takt', 'hots-arthas'), ('giphy', 'hots-arthas')}
    assert [item['provider'] for item in owner.get('/api/media/favorites').get_json()['favorites']] == ['giphy']
    hero = next(item for item in favorites if item['provider'] == 'takt')
    assert owner.post('/api/chats/1/media', json=hero, headers=headers).get_json()['message']['media'] == packs.sticker_media('hots-arthas')
    exported = owner.get('/api/export').get_json()['media_favorites']
    assert len(exported) == 2
    with app.app_context():
        assert app_module.get_db().execute('SELECT COUNT(*) FROM media_favorites').fetchone()[0] == 2
    assert owner.post('/api/auth/logout', headers=headers).status_code == 200
    headers = {'X-CSRF-Token': demo_login(owner)}
    assert len(owner.get('/api/media/favorites?include=takt').get_json()['favorites']) == 2
    other = app.test_client()
    assert other.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).status_code == 200
    other_headers = {'X-CSRF-Token': other.get('/api/session').get_json()['csrf_token']}
    assert other.get('/api/media/favorites?include=takt').get_json()['favorites'] == []
    assert other.delete(path, headers=other_headers).get_json() == {'ok': True, 'deleted': False}
    assert owner.delete(path, headers=headers).get_json() == {'ok': True, 'deleted': True}
    assert owner.delete(path, headers=headers).get_json() == {'ok': True, 'deleted': False}
    assert [item['provider'] for item in owner.get('/api/media/favorites').get_json()['favorites']] == ['giphy']
    for provider_id in ('hots-unknown', 'hots-arthas:other'):
        assert owner.put('/api/media/favorites/takt/' + provider_id, json={'kind': 'sticker'}, headers=headers).status_code == 400
    assert owner.put(path, json={'kind': 'gif'}, headers=headers).status_code == 400
    assert owner.put(path, json=['sticker'], headers=headers).status_code == 400
    assert owner.put(giphy_path, json=untrusted, headers=headers).status_code == 400
