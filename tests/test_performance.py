import sqlite3
import gzip
from pathlib import Path
import time

import app as app_module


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
