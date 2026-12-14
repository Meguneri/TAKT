import json
from pathlib import Path
from xml.etree import ElementTree

import app as app_module
from test_app import demo_login, make_test_app


def test_takt_packs_are_bundled_and_cacheable(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    root = Path(app.root_path) / 'static/packs/takt'
    catalog = json.loads((root / 'catalog.json').read_text(encoding='utf-8'))
    assert [pack['id'] for pack in catalog] == ['nox', 'spark', 'pixel', 'panda', 'ghost', 'gems']
    for pack in catalog:
        filename = f"{pack['id']}-v1.svg"
        response = client.get('/static/packs/takt/' + filename)
        assert response.status_code == 200 and response.mimetype == 'image/svg+xml'
        assert response.cache_control.immutable and response.cache_control.max_age == 31536000
        assert response.data == (root / filename).read_bytes()


def test_takt_atlas_views_match_catalog():
    root = Path(__file__).resolve().parents[1] / 'static/packs/takt'
    for pack in json.loads((root / 'catalog.json').read_text(encoding='utf-8')):
        filename = f"{pack['id']}-v1.svg"
        svg = ElementTree.parse(root / filename).getroot()
        ids = [node.attrib['id'] for node in svg.iter() if 'id' in node.attrib]
        assert len(ids) == len(set(ids)), f'Duplicate SVG id in {filename}'
        views = {view.attrib['id'] for view in svg.iter('{http://www.w3.org/2000/svg}view')}
        names = [item[0] for item in pack['items']]
        assert len(names) == len(views) == 12, filename
        assert views == set(names), filename


def test_takt_favorites_and_push_text_use_only_known_codes(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = {'X-CSRF-Token': demo_login(client)}
    catalog = json.loads((Path(app.root_path) / 'static/packs/takt/catalog.json').read_text(encoding='utf-8'))
    saved = set()
    for pack in catalog:
        for item, label, _, _, fallback in pack['items']:
            token = f":takt_{pack['id']}_{item}:"
            assert app_module.plain_message_summary(f'Привет {token} ||{token}||') == f'Привет {fallback} Скрытый текст'
            assert app_module.plain_message_summary(token + token) == fallback + fallback
            assert app_module.plain_message_summary(f'`{token}` https://example.test/{token}') == f'`{token}` https://example.test/{token}'
            assert app_module.visible_message_text(f'**{token}**') == token
        item, label = pack['items'][0][:2]
        token = f":takt_{pack['id']}_{item}:"
        favorite = client.put('/api/emoji/favorites', json={'emoji': token, 'title': 'untrusted'}, headers=headers)
        assert favorite.status_code == 200
        assert favorite.get_json()['favorite']['title'] == f"{pack['ru']} · {label}"
        saved.add(token)
    favorites = client.get('/api/media/favorites?emoji=1').get_json()['favorites']
    assert {item['provider_id'] for item in favorites} == saved
    for token in (':takt_panda_unknown:', ':takt_missing_wave:', ':takt_../wave:', ':takt_gems_heart:extra'):
        assert client.put('/api/emoji/favorites', json={'emoji': token}, headers=headers).status_code == 400
    assert app_module.plain_message_summary(':takt_panda_unknown:') == ':takt_panda_unknown:'


def test_emoji_favorites_validate_persist_and_remain_private(tmp_path):
    app = make_test_app(tmp_path)
    owner = app.test_client()
    headers = {'X-CSRF-Token': demo_login(owner)}
    endpoint = '/api/emoji/favorites'
    assert app.test_client().put(endpoint, json={'emoji': '❤️'}).status_code == 401
    assert owner.put(endpoint, json={'emoji': '❤️'}).status_code == 403
    for value in ('❤️', ':hots_fenix_happy:'):
        for _ in range(2):
            response = owner.put(endpoint, json={'emoji': value, 'title': '<script>', 'url': 'https://evil.example'}, headers=headers)
            assert response.status_code == 200
            assert response.get_json()['favorite']['provider_id'] == value
            assert response.get_json()['favorite']['kind'] == 'emoji'
            assert response.get_json()['favorite']['title'] != '<script>'
    assert owner.get('/api/media/favorites?include=takt').get_json()['favorites'] == []
    assert owner.get('/api/media/favorites?include=takt&emoji=1&kind=gif').get_json()['favorites'] == []
    assert {item['provider_id'] for item in owner.get('/api/media/favorites?include=takt&emoji=1').get_json()['favorites']} == {'❤️', ':hots_fenix_happy:'}
    assert {item['emoji'] for item in owner.get('/api/export').get_json()['emoji_favorites']} == {'❤️', ':hots_fenix_happy:'}
    assert owner.post('/api/auth/logout', headers=headers).status_code == 200
    headers = {'X-CSRF-Token': demo_login(owner)}
    assert len(owner.get('/api/media/favorites?emoji=1').get_json()['favorites']) == 2
    other = app.test_client()
    assert other.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).status_code == 200
    other_headers = {'X-CSRF-Token': other.get('/api/session').get_json()['csrf_token']}
    assert other.get('/api/media/favorites?emoji=1').get_json()['favorites'] == []
    assert other.delete(endpoint, json={'emoji': '❤️'}, headers=other_headers).get_json()['deleted'] is False
    for value in ('text', ':hots_unknown_happy:', ':hots_fenix_unknown:', '<script>', '❤️ other', None, {}, []):
        assert owner.put(endpoint, json={'emoji': value}, headers=headers).status_code == 400
    for _ in range(2):
        assert owner.delete(endpoint, json={'emoji': '❤️'}, headers=headers).status_code == 200
    with app.app_context():
        assert app_module.get_db().execute('SELECT COUNT(*) FROM emoji_favorites').fetchone()[0] == 1


def test_expanded_packs_are_allowlisted_and_legacy_bytes_remain_available(tmp_path):
    import takt_hero_packs as packs
    app = make_test_app(tmp_path)
    client = app.test_client()
    assert len(packs.HEROES) == 90
    for filename in packs.PACK_FILES:
        response = client.get('/api/packs/hots/' + filename)
        assert response.status_code == 200
        assert response.data == (Path(app.root_path) / 'static/packs/hots' / filename).read_bytes()
    for value in ('catalog.json', 'missing.svg', 'ATTRIBUTION.txt'):
        assert client.get('/api/packs/hots/' + value).status_code == 404


def test_v33_upgrade_keeps_media_favorites_and_takes_a_recoverable_snapshot(tmp_path):
    import sqlite3
    app = make_test_app(tmp_path, BACKUP_FOLDER=str(tmp_path / 'backups'))
    client = app.test_client()
    headers = {'X-CSRF-Token': demo_login(client)}
    assert client.put('/api/media/favorites/takt/hots-arthas', json={'kind': 'sticker'}, headers=headers).status_code == 200
    with app.app_context():
        connection = app_module.get_db()
        connection.execute('DROP TABLE emoji_favorites')
        connection.execute('PRAGMA user_version=33')
        connection.commit()
    updated = make_test_app(tmp_path, BACKUP_FOLDER=str(tmp_path / 'backups'))
    client = updated.test_client()
    headers = {'X-CSRF-Token': demo_login(client)}
    assert client.get('/api/media/favorites?include=takt').get_json()['favorites'][0]['provider_id'] == 'hots-arthas'
    assert client.put('/api/emoji/favorites', json={'emoji': '❤️'}, headers=headers).status_code == 200
    snapshots = list((tmp_path / 'backups').glob(f'pre-migration-v33-to-v{app_module.DATABASE_SCHEMA_VERSION}-*.sqlite3'))
    assert len(snapshots) == 1
    with sqlite3.connect(f'file:{snapshots[0].as_posix()}?mode=ro', uri=True) as backup:
        assert backup.execute('PRAGMA user_version').fetchone()[0] == 33
        assert backup.execute('SELECT provider_id FROM media_favorites').fetchone()[0] == 'hots-arthas'


def test_sticker_delivery_encoding_preserves_every_rgba_pixel():
    from PIL import Image
    root = Path(__file__).resolve().parents[1] / 'docs/concepts/takt-hots-emotes'
    manifest = json.loads((root / 'custom-heroes-manifest.json').read_text(encoding='utf-8'))
    for atlas in manifest['atlases']:
        with Image.open(root / atlas['image']) as original, Image.open(root / atlas['packedImage']) as packed:
            assert packed.size == original.size
            assert packed.convert('RGBA').tobytes() == original.convert('RGBA').tobytes()
