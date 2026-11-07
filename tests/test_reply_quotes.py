import io
import sqlite3
import pytest
from pathlib import Path
import app as app_module
from test_app import auth_headers, demo_login, image_bytes, make_test_app


@pytest.mark.parametrize('body,quote', [
    ('До **жирный** и *курсив* после', 'ный и кур'),
    ('До [название](https://example.com) после', 'название после'),
    ('> первая\n> **вторая**', 'первая\nвторая'),
    ('`**буквально**`', r'\*\*буквально\*\*'),
])
def test_visible_excerpt_crosses_formatting_without_dialog_or_source_markup(tmp_path, body, quote):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    source = client.post('/api/chats/1/messages', headers=headers, json={'body': body}).get_json()['message']
    payload = {'body': '', 'reply_to_id': source['id'], 'reply_quote': quote}
    reply = client.post('/api/chats/1/messages', headers=headers, json=payload)
    assert reply.status_code == 201
    assert reply.get_json()['message']['reply']['quote'] == quote
    assert client.put('/api/chats/1/draft', headers=headers, json=payload).status_code == 200
    assert client.post('/api/chats/1/messages', headers=headers, json={**payload, 'reply_quote': 'поддельная цитата'}).status_code == 400
    assert client.put('/api/chats/1/draft', headers=headers, json={**payload, 'reply_quote': '```\n\n```'}).status_code == 400


def test_quote_only_reply_roundtrip_validation_and_device_draft(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = auth_headers(demo_login(client))
    source = client.post('/api/chats/1/messages', headers=headers,
                         json={'body': 'Начало. Нужный отрывок ✨. Конец.'}).get_json()['message']
    payload = {'body': '', 'reply_to_id': source['id'], 'reply_quote': 'Нужный отрывок ✨', 'client_id': 'quote-only-1'}
    response = client.post('/api/chats/1/messages', headers=headers, json=payload)
    assert response.status_code == 201
    sent = response.get_json()['message']
    assert sent['body'] == ''
    assert sent['reply']['quote'] == payload['reply_quote']
    assert sent['reply']['body'] == source['body']
    duplicate = client.post('/api/chats/1/messages', headers=headers, json=payload).get_json()
    assert duplicate['duplicate'] and duplicate['message']['id'] == sent['id']
    history = client.get('/api/chats/1/messages?peek=1').get_json()['messages']
    assert next(item for item in history if item['id'] == sent['id'])['reply']['quote'] == payload['reply_quote']
    assert client.post('/api/chats/1/messages', headers=headers, json={'body': ''}).status_code == 400
    assert client.post('/api/chats/1/messages', headers=headers,
                       json={**payload, 'client_id': 'forged', 'reply_quote': 'Поддельный отрывок'}).status_code == 400
    assert client.post('/api/chats/1/messages', headers=headers,
                       json={**payload, 'client_id': 'missing', 'reply_to_id': 999999}).status_code == 400
    assert client.put('/api/chats/1/draft', headers=headers, json=payload).status_code == 200
    draft = next(item for item in client.get('/api/state').get_json()['drafts'] if item['chat_id'] == 1)
    assert draft['reply']['quote'] == payload['reply_quote']
    events = client.get('/api/events?after=0&wait=0').get_json()['events']
    assert any(item['payload'].get('reply_quote') == payload['reply_quote'] for item in events)


def test_quote_on_an_attachment_and_deleted_source(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = auth_headers(demo_login(client))
    source = client.post('/api/chats/1/messages', headers=headers, json={'body': 'Точный фрагмент'}).get_json()['message']
    response = client.post('/api/chats/1/attachments', headers=headers,
                           data={'file': (io.BytesIO(image_bytes()), 'photo.png'), 'kind': 'image',
                                 'reply_to_id': str(source['id']), 'reply_quote': 'фрагмент'})
    assert response.status_code == 201
    assert response.get_json()['message']['reply']['quote'] == 'фрагмент'
    assert client.delete(f"/api/messages/{source['id']}", headers=headers).status_code == 200
    response = client.post('/api/chats/1/messages', headers=headers,
                           json={'body': '', 'reply_to_id': source['id']})
    assert response.status_code == 400


def test_additional_presets_migrate_without_losing_saved_appearance(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = auth_headers(demo_login(client))
    assert client.patch('/api/preferences/appearance', headers=headers, json={'theme':'cosmos','message_color':'teal'}).status_code == 200
    with sqlite3.connect(app.config['DATABASE']) as db:
        db.execute('ALTER TABLE user_appearance_settings RENAME TO saved_preferences')
        db.execute("""CREATE TABLE user_appearance_settings(user_id INTEGER PRIMARY KEY REFERENCES users(id),
            theme TEXT NOT NULL, message_color TEXT CHECK(message_color IN ('auto','blue','violet','teal','green','coral','graphite')), updated_at TEXT NOT NULL)""")
        db.execute('INSERT INTO user_appearance_settings SELECT * FROM saved_preferences')
        db.execute('DROP TABLE saved_preferences')
        db.execute('DELETE FROM schema_migrations WHERE version>=38')
        db.execute('PRAGMA user_version=37')
    app_module.init_database(app)
    appearance = client.get('/api/state').get_json()['appearance']
    assert appearance['theme'] == 'cosmos' and appearance['message_color'] == 'teal'
    for color in ['rose','amber','cyan','indigo','mint','raspberry','plum']:
        response = client.patch('/api/preferences/appearance', headers=headers,
                                json={'theme':'cosmos','message_color':color,'expected_updated_at':appearance['updated_at']})
        assert response.status_code == 200
        appearance = client.get('/api/state').get_json()['appearance']
        assert appearance['message_color'] == color
    with sqlite3.connect(app.config['DATABASE']) as db:
        assert db.execute('PRAGMA user_version').fetchone()[0] == app_module.DATABASE_SCHEMA_VERSION
        assert not db.execute('PRAGMA foreign_key_check').fetchall()


def test_worker_quote_and_palette_migrations_preserve_legacy_rows():
    root = Path(__file__).resolve().parents[1]
    with sqlite3.connect(':memory:') as db:
        db.executescript("""CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT);
            CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1);
            CREATE TABLE messages(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO messages VALUES(1,'original');
            CREATE TABLE drafts(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO drafts VALUES(1,'draft');
            CREATE TABLE user_appearance_settings(user_id INTEGER PRIMARY KEY,theme TEXT,message_color TEXT,updated_at TEXT);
            INSERT INTO user_appearance_settings VALUES(1,'cosmos','violet','original-date');""")
        for migration in ['0037_reply_quotes.sql','0038_message_color_presets.sql']:
            db.executescript((root/'drizzle'/migration).read_text(encoding='utf-8'))
        assert db.execute('SELECT body,reply_quote FROM messages').fetchone() == ('original','')
        assert db.execute('SELECT body,reply_quote FROM drafts').fetchone() == ('draft','')
        assert db.execute('SELECT theme,message_color,updated_at FROM user_appearance_settings').fetchone() == ('cosmos','violet','original-date')
        db.execute("UPDATE user_appearance_settings SET message_color='plum'")
        assert db.execute('PRAGMA user_version').fetchone()[0] == 38
