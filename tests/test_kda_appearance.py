import sqlite3
from pathlib import Path

import app as app_module
from test_app import make_test_app, demo_login, auth_headers


def test_kda_preserves_existing_preferences_during_v38_migration_and_syncs(tmp_path):
    app = make_test_app(tmp_path)
    desktop, phone = app.test_client(), app.test_client()
    headers = auth_headers(demo_login(desktop))
    demo_login(phone)
    saved = desktop.patch('/api/preferences/appearance', headers=headers,
                          json={'theme': 'cosmos', 'message_color': 'rose'}).get_json()['appearance']
    with sqlite3.connect(app.config['DATABASE']) as db:
        db.execute('ALTER TABLE user_appearance_settings RENAME TO previous_preferences')
        db.execute("""CREATE TABLE user_appearance_settings (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            theme TEXT CHECK(theme IN ('dark','graphite','cosmos','light')),
            message_color TEXT NOT NULL, updated_at TEXT NOT NULL)""")
        db.execute('INSERT INTO user_appearance_settings SELECT * FROM previous_preferences')
        db.execute('DROP TABLE previous_preferences')
        db.execute('DELETE FROM schema_migrations WHERE version >= 39')
        db.execute('PRAGMA user_version=38')
    app_module.init_database(app)
    assert phone.get('/api/state').get_json()['appearance'] == saved
    response = desktop.patch('/api/preferences/appearance', headers=headers,
                             json={'theme': 'kda-firestar', 'message_color': 'plum'})
    assert response.status_code == 200
    appearance = response.get_json()['appearance']
    assert phone.get('/api/state').get_json()['appearance'] == appearance
    assert appearance['theme'] == 'kda-firestar'
    assert appearance['message_color'] == 'plum'
    with sqlite3.connect(app.config['DATABASE']) as db:
        assert db.execute('PRAGMA user_version').fetchone()[0] == app_module.DATABASE_SCHEMA_VERSION
        assert not db.execute('PRAGMA foreign_key_check').fetchall()


def test_worker_kda_migration_preserves_every_saved_palette():
    root = Path(__file__).resolve().parents[1]
    with sqlite3.connect(':memory:') as db:
        db.executescript("""CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT);
            CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1);
            CREATE TABLE user_appearance_settings(user_id INTEGER PRIMARY KEY,theme TEXT,message_color TEXT,updated_at TEXT);
            INSERT INTO user_appearance_settings VALUES(1,'cosmos','rose','original-date');""")
        db.executescript((root/'drizzle/0039_kda_firestar_theme.sql').read_text(encoding='utf-8'))
        assert db.execute('SELECT theme,message_color,updated_at FROM user_appearance_settings').fetchone() == ('cosmos','rose','original-date')
        db.execute("UPDATE user_appearance_settings SET theme='kda-firestar'")
        assert db.execute('PRAGMA user_version').fetchone()[0] == app_module.DATABASE_SCHEMA_VERSION


def test_delayed_appearance_retry_cannot_replace_a_newer_choice(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = auth_headers(demo_login(client))
    old = client.patch('/api/preferences/appearance', headers=headers,
                       json={'theme': 'cosmos', 'message_color': 'violet'}).get_json()['appearance']
    latest = client.patch('/api/preferences/appearance', headers=headers,
                          json={'theme': 'kda-firestar', 'message_color': 'raspberry'}).get_json()['appearance']
    response = client.patch('/api/preferences/appearance', headers=headers,
                            json={**old, 'expected_updated_at': old['updated_at']})
    assert response.status_code == 409
    assert response.get_json()['code'] == 'APPEARANCE_CONFLICT'
    assert response.get_json()['appearance'] == latest
    assert client.get('/api/state').get_json()['appearance'] == latest


def test_color_only_update_keeps_the_saved_theme_and_old_clients_still_work(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = auth_headers(demo_login(client))
    latest = client.patch('/api/preferences/appearance', headers=headers,
                          json={'theme': 'kda-firestar', 'message_color': 'raspberry'}).get_json()['appearance']
    response = client.patch('/api/preferences/appearance', headers=headers,
                            json={'theme': 'cosmos', 'message_color': 'rose', 'fields': ['message_color'],
                                  'expected_updated_at': latest['updated_at']})
    assert response.status_code == 200
    saved = response.get_json()['appearance']
    assert saved['theme'] == 'kda-firestar' and saved['message_color'] == 'rose'
    legacy = client.patch('/api/preferences/appearance', headers=headers,
                          json={'theme': 'light', 'message_color': 'blue'})
    assert legacy.status_code == 200
    assert client.get('/api/state').get_json()['appearance']['theme'] == 'light'

