import sqlite3
import gzip
from pathlib import Path
import time

import app as app_module
from takt_conversation_reads import conversation_response
from test_app import demo_login, make_test_app


def test_conversation_responses_preserve_unicode_without_expanding_it(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    text = 'Привет, мир 🌍!\n' * 100
    with sqlite3.connect(app.config['DATABASE']) as db:
        message = db.execute(
            "INSERT INTO messages(chat_id, sender_id, body, created_at) VALUES(1, 1, ?, '2099-01-01')",
            (text,),
        ).lastrowid
        db.execute("INSERT INTO chat_pinned_messages VALUES(1, ?, 1, 'now')", (message,))
    state = client.get('/api/state')
    history = client.get('/api/chats/1/messages?peek=1&limit=1')
    pins = client.get('/api/chats/1/pinned')
    for response in (state, history, pins):
        assert response.status_code == 200 and response.is_json
        assert 'Привет, мир 🌍!'.encode() in response.data
        assert response.cache_control.no_store and response.cache_control.private
    assert next(item for item in state.get_json()['chats'] if item['id'] == 1)['last_message'] == text
    assert history.get_json()['messages'][0]['body'] == text
    assert pins.get_json()['pinned_messages'][0]['body'] == text
    with app.app_context():
        legacy = conversation_response({'text': 'Такт\ud800'})
        assert legacy.get_json() == {'text': 'Такт\ud800'}
        assert b'\\ud800' in legacy.data


def test_legacy_delivery_timestamps_do_not_break_valid_samples(tmp_path):
    app = make_test_app(tmp_path)
    with app.app_context():
        db = app_module.get_db()
        samples = ['2026-09-10 00:00:00', '2026-09-10T00:00:01Z']
        assert app_module.record_delivery_latency_batch(db, samples, '2026-09-10T00:00:02Z') == 1
        metric = db.execute("SELECT sample_count, value_total FROM operational_metrics WHERE metric='delivery_latency_ms'").fetchone()
        assert tuple(metric) == (1, 1000)


def test_state_and_history_cost_is_bounded_by_the_current_chat(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = {'X-CSRF-Token': demo_login(client), 'X-Takt-Features': 'feeds-v1'}
    feed = client.post('/api/feeds/news/subscribe', headers=headers, json={}).get_json()['chat']['id']
    with app.app_context():
        db = app_module.get_db()
        bot = db.execute("SELECT user_id FROM chat_members WHERE chat_id=? AND role='admin'", (feed,)).fetchone()[0]
        db.executemany("INSERT INTO messages(chat_id, sender_id, body, created_at) VALUES(?, ?, 'News', 'now')",
                       [(feed, bot)] * 6000)
        db.execute("UPDATE chat_read_state SET last_read_message_id=(SELECT MAX(id)-2 FROM messages) WHERE user_id=1 AND chat_id=?", (feed,))
        latest = db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,1,'Latest','2099')").lastrowid
        db.commit()
        for path in ('/api/state', f'/api/chats/1/messages?read=1&through={latest}&ack=1',
                     f'/api/chats/1/messages?peek=1&before={latest}'):
            ticks = []
            db.set_progress_handler(lambda: ticks.append(1), 1000)
            try:
                response = client.get(path, headers=headers)
            finally:
                db.set_progress_handler(None, 0)
            assert response.status_code == 200
            if path == '/api/state':
                chats = {item['id']: item for item in response.get_json()['chats']}
                assert chats[feed]['unread_count'] == 2 and chats[feed]['last_sent_message_id'] is None
                assert chats[1]['last_sent_message_id'] == latest
            assert len(ticks) < 20, (path, len(ticks) * 1000)


def test_read_ack_skips_history_and_pins_without_marking_later_messages(tmp_path, monkeypatch):
    statements = []
    get_db = app_module.get_db

    def trace():
        db = get_db()
        db.set_trace_callback(statements.append)
        return db

    monkeypatch.setattr(app_module, 'get_db', trace)
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    headers = {'X-CSRF-Token': token}
    with sqlite3.connect(app.config['DATABASE']) as db:
        visible, latest = [
            db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,2,?,'2026-09-10')",
                       (body,)).lastrowid for body in ('Visible', 'Later')
        ]
        db.execute("INSERT INTO chat_pinned_messages VALUES(1, ?, 2, 'now')", (visible,))
    url = f'/api/chats/1/messages?read=1&through={visible}&limit=1'
    assert client.get(url + '&ack=1').status_code == 403
    statements.clear()
    response = client.get(url + '&ack=1', headers=headers)
    assert response.status_code == 200 and response.get_json() == {'ok': True}
    assert not any('chat_pinned_messages' in sql or 'reactions_json' in sql for sql in statements)
    with sqlite3.connect(app.config['DATABASE']) as db:
        assert db.execute('SELECT read_at FROM messages WHERE id=?', (visible,)).fetchone()[0]
        assert db.execute('SELECT read_at FROM messages WHERE id=?', (latest,)).fetchone()[0] is None
    legacy = client.get(url, headers=headers).get_json()
    assert [row['id'] for row in legacy['messages']] == [latest]
    assert [row['id'] for row in legacy['pinned_messages']] == [visible]
    assert 'messages' in client.get('/api/chats/1/messages?peek=1&ack=1').get_json()


def test_search_enriches_repeated_chat_once_without_changing_results(tmp_path, monkeypatch):
    app = app_module.create_app({"TESTING": True, "SECRET_KEY": "search-performance",
        "DATABASE": str(tmp_path / "search.sqlite3"), "UPLOAD_FOLDER": str(tmp_path / "uploads")})
    client = app.test_client()
    client.post('/api/auth/demo')
    with sqlite3.connect(app.config['DATABASE']) as connection:
        for i in range(35):
            connection.execute("INSERT INTO messages(chat_id,sender_id,body,kind,created_at) VALUES(1,1,?,'text','2026-11-08T00:00:00+00:00')", (f'audituniquesearch {i}',))
    enriched = []
    original = app_module.chat_for_user
    def traced(connection, row, user_id, summaries=None):
        enriched.append(row['id'])
        return original(connection, row, user_id, summaries)
    monkeypatch.setattr(app_module, 'chat_for_user', traced)
    response = client.get('/api/search?q=audituniquesearch')
    assert response.status_code == 200
    result = response.get_json()
    assert len(result['results']) == 30
    assert all(item['chat_title'] == result['results'][0]['chat_title'] for item in result['results'])
    assert enriched == [1]
    assert result['next_before']


def test_static_compression_preserves_cache_validation_and_byte_ranges(tmp_path):
    app = app_module.create_app({'TESTING': True, 'DATABASE': str(tmp_path / 'static.sqlite3'), 'UPLOAD_FOLDER': str(tmp_path / 'uploads')})
    client = app.test_client()
    url = '/static/js/media-previews.js?v=test'
    raw = client.get(url)
    compressed = client.get(url, headers={'Accept-Encoding': 'gzip'})
    assert compressed.headers.get('Content-Encoding') == 'gzip'
    assert gzip.decompress(compressed.data) == raw.data
    assert len(compressed.data) < len(raw.data) / 3
    assert 'Accept-Encoding' in compressed.headers['Vary']
    cached = client.get(url, headers={'Accept-Encoding': 'gzip', 'If-None-Match': compressed.headers['ETag']})
    assert cached.status_code == 304
    ranged = client.get(url, headers={'Accept-Encoding': 'gzip', 'Range': 'bytes=0-31'})
    assert ranged.status_code == 206
    assert ranged.data == raw.data[:32]


def test_new_ui_metrics_migrate_without_losing_previous_counters(tmp_path):
    database = tmp_path / 'metrics.sqlite3'
    bucket = int(time.time()) // 3600 * 3600
    with sqlite3.connect(database) as connection:
        connection.execute('''CREATE TABLE operational_metrics (
          bucket_start INTEGER NOT NULL, metric TEXT NOT NULL CHECK(metric IN ('delivery_latency_ms','realtime_reconnect','upload_error','push_failure')),
          dimension TEXT NOT NULL DEFAULT 'none', sample_count INTEGER NOT NULL DEFAULT 0,
          value_total INTEGER NOT NULL DEFAULT 0, value_max INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(bucket_start,metric,dimension))''')
        connection.execute("INSERT INTO operational_metrics VALUES(?,'upload_error','network',2,2,1)", (bucket,))
        connection.execute('PRAGMA user_version=24')
    app = app_module.create_app({'TESTING': True, 'DATABASE': str(database), 'UPLOAD_FOLDER': str(tmp_path/'uploads'), 'BACKUP_FOLDER': str(tmp_path/'backups')})
    client = app.test_client()
    token = client.post('/api/auth/demo').get_json()['csrf_token']
    response = client.post('/api/metrics', headers={'X-CSRF-Token':token}, json={'samples':[
        {'metric':'ui_render_ms','dimension':'mobile','value':125},
        {'metric':'chat_open_ms','dimension':'warm','value':200},
        {'metric':'media_preview_ms','dimension':'video','value':800},
    ]})
    assert response.status_code == 200
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT sample_count,value_total FROM operational_metrics WHERE metric='upload_error'").fetchone() == (2,2)
        assert connection.execute("SELECT value_total FROM operational_metrics WHERE metric='ui_render_ms'").fetchone() == (125,)
        assert connection.execute('PRAGMA user_version').fetchone()[0] == app_module.DATABASE_SCHEMA_VERSION


def test_chat_state_batches_enrichment_and_preserves_direct_chat_fields(tmp_path, monkeypatch):
    app = app_module.create_app({"TESTING": True, "SECRET_KEY": "performance-test", "DATABASE": str(tmp_path / "test.sqlite3"), "UPLOAD_FOLDER": str(tmp_path / "uploads")})
    client = app.test_client()
    assert client.post('/api/auth/demo').status_code == 200
    initial = client.get('/api/state').get_json()
    with sqlite3.connect(app.config['DATABASE']) as connection:
        for index in range(100):
            chat = connection.execute("INSERT INTO chats(kind,title,avatar,accent,created_at) VALUES('group',?,'G','blue','2026-09-07T00:00:00+00:00')", (f'Performance {index}',)).lastrowid
            connection.execute("INSERT INTO chat_members(chat_id,user_id,role,joined_at) VALUES(?,1,'admin','2026-09-07T00:00:00+00:00')", (chat,))
            connection.execute("INSERT INTO messages(chat_id,sender_id,body,kind,created_at) VALUES(?,1,'Test','text','2026-09-07T00:00:00+00:00')", (chat,))
        connection.executemany(
            "INSERT INTO inbox_items(user_id,chat_id,kind,status,created_at,note) VALUES(1,1,'later','later','now',?)",
            [(f'Reminder {i}',) for i in range(20)],
        )
        connection.executemany(
            "INSERT INTO calls(id,chat_id,initiator_id,mode,status,created_at) VALUES(?,1,1,'audio','ended','now')",
            [(f'performance-call-{i}',) for i in range(8)],
        )
    enriched = []
    serialize = app_module.chat_for_user

    def traced_chat(connection, row, user_id, summaries=None):
        enriched.append(int(row["id"]))
        return serialize(connection, row, user_id, summaries)

    monkeypatch.setattr(app_module, 'chat_for_user', traced_chat)
    statements = []
    original = app_module.get_db
    def traced():
        connection = original()
        connection.set_trace_callback(statements.append)
        return connection
    monkeypatch.setattr(app_module, 'get_db', traced)
    response = client.get('/api/state')
    assert response.status_code == 200
    result = response.get_json()
    assert len(result['chats']) == len(initial['chats']) + 100
    initial_direct = next(chat for chat in initial['chats'] if chat['id'] == 1)
    current_direct = next(chat for chat in result['chats'] if chat['id'] == 1)
    assert current_direct == initial_direct
    assert enriched.count(1) == 1
    assert len([item for item in result["inbox"] if item["chat_id"] == 1 and item["status"] == "later"]) == 20
    assert len([item for item in result["calls"] if item["id"].startswith("performance-call-")]) == 8
    assert all(
        item["title"] == current_direct["title"] and item["avatar"] == current_direct["avatar"]
        for item in result["inbox"] + result["calls"] if item["chat_id"] == 1
    )
    assert len([sql for sql in statements if sql.lstrip().upper().startswith('SELECT')]) < 60
