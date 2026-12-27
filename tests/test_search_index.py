"""Search must cover old history without changing literal substring semantics."""
import sqlite3
from test_app import make_test_app, demo_login


def test_old_match_is_returned_in_the_first_request(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    user_id = client.get('/api/state').get_json()['current_user']['id']
    with sqlite3.connect(app.config['DATABASE']) as db:
        old = db.execute("INSERT INTO messages (chat_id,sender_id,body,created_at) VALUES (1,?,'редчайшиймаяк','2026-09-28')", (user_id,)).lastrowid
        db.executemany("INSERT INTO messages (chat_id,sender_id,body,created_at) VALUES (1,?,?,'2026-09-28')", ((user_id,f'Рабочая запись {i}') for i in range(1200)))
    result = client.get('/api/search', query_string={'q':'редчайшиймаяк','chat_id':1}).get_json()
    assert [message['id'] for message in result['results']] == [old]
    assert result['next_before'] is None

import pytest
import takt_search
from app import init_database, DATABASE_SCHEMA_VERSION


@pytest.fixture
def search_db(tmp_path):
    app = make_test_app(tmp_path)
    app.config['BACKUP_FOLDER'] = str(tmp_path / 'migration-backups')
    client = app.test_client()
    demo_login(client)
    user = client.get('/api/state').get_json()['current_user']['id']
    db = sqlite3.connect(app.config['DATABASE'])
    db.execute('PRAGMA foreign_keys=ON')
    def add(body, **fields):
        values = dict(chat_id=1, sender_id=user, body=body, created_at='2026-09-28', **fields)
        message_id = db.execute(f"INSERT INTO messages ({','.join(values)}) VALUES ({','.join('?' for _ in values)})", list(values.values())).lastrowid
        db.commit()
        return message_id
    def search(query, **filters):
        response = client.get('/api/search', query_string={'q': query, 'chat_id': 1, **filters})
        assert response.status_code == 200
        return response.get_json()
    yield app, db, user, add, search
    db.close()


@pytest.mark.parametrize('dirty', [False, True])
def test_index_keeps_literal_unicode_semantics_and_live_mutations(search_db, monkeypatch, dirty):
    app, db, user, add, search = search_db
    message = add('ПодъЁМ ﬃ ＡＢＣ ИКСда я 7 !!! 🦊🦊🦊', transcript='Готова расшифровка')
    if dirty:
        monkeypatch.setattr(takt_search, 'refresh_batch', lambda connection: None)
    for query in ['подъем', 'ъем', 'ffi', 'abc', 'ксд', 'я', '7', '!!!', '🦊🦊🦊', 'подъем расшифровка']:
        assert message in [row['id'] for row in search(query)['results']], query
    assert search('подъезд')['results'] == []
    db.execute("UPDATE messages SET body='совсемдругое', transcript='' WHERE id=?", (message,)); db.commit()
    assert search('подъем')['results'] == []
    assert search('совсемдругое')['results'][0]['id'] == message
    db.execute("UPDATE messages SET deleted_at='2026-09-28' WHERE id=?", (message,)); db.commit()
    assert search('совсемдругое')['results'] == []
    db.execute('UPDATE messages SET deleted_at=NULL WHERE id=?', (message,)); db.commit()
    assert search('совсемдругое')['results'][0]['id'] == message
    db.execute('DELETE FROM messages WHERE id=?', (message,)); db.commit()
    assert search('совсемдругое')['results'] == []
    assert not db.execute('SELECT rowid FROM message_search WHERE rowid=?', (message,)).fetchone()


@pytest.mark.parametrize('dirty', [False, True])
def test_attachment_name_link_and_transcript_changes(search_db, monkeypatch, dirty):
    app, db, user, add, search = search_db
    message = add('контекстотчета')
    attachment = db.execute("INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,kind,created_at) VALUES(1,?,'index-fixture','сметаклен.pdf','application/pdf',10,'file','2026-09-28')", (user,)).lastrowid
    db.execute('INSERT INTO message_attachments VALUES (?,?,0)', (message, attachment)); db.commit()
    if dirty:
        monkeypatch.setattr(takt_search, 'refresh_batch', lambda connection: None)
    assert search('контекстотчета сметаклен', kind='files')['results'][0]['id'] == message
    db.execute("UPDATE attachments SET original_name='проектясень.pdf' WHERE id=?", (attachment,)); db.commit()
    assert not search('сметаклен')['results']
    assert search('проектясень')['results'][0]['id'] == message
    db.execute('DELETE FROM message_attachments WHERE message_id=?', (message,)); db.commit()
    assert not search('проектясень')['results']
    db.execute('UPDATE messages SET attachment_id=? WHERE id=?', (attachment, message)); db.commit()
    assert search('проектясень')['results'][0]['id'] == message
    db.execute("UPDATE messages SET transcript='аудиомаркер', attachment_id=NULL WHERE id=?", (message,)); db.commit()
    assert not search('проектясень')['results']
    assert search('контекстотчета аудиомаркер')['results'][0]['id'] == message


def test_index_pagination_and_visibility(search_db):
    app, db, user, add, search = search_db
    ids = [add('сериямаяков') for _ in range(65)]
    found, before = [], 0
    while True:
        page = search('сериямаяков', before=before)
        found.extend(row['id'] for row in page['results'])
        before = page['next_before']
        if before is None:
            break
    assert found == ids[::-1]
    db.execute("UPDATE chat_members SET trashed_at='2026-09-28' WHERE chat_id=1 AND user_id=?", (user,)); db.commit()
    assert search('сериямаяков', chat_id=0)['results'] == []
    db.execute('DELETE FROM chat_members WHERE chat_id=1 AND user_id=?', (user,)); db.commit()
    assert search('сериямаяков', chat_id=0)['results'] == []


def test_existing_history_backfills_and_uses_fts_plan(search_db):
    app, db, user, add, search = search_db
    message = add('старыймаяк')
    # Simulate a schema-30 database, without altering any original messages.
    for name, kind in db.execute("SELECT name,type FROM sqlite_schema WHERE name LIKE 'message_search%' AND type IN ('trigger','view')").fetchall():
        db.execute(f'DROP {kind} {name}')
    db.execute('DROP TABLE message_search'); db.execute('DROP TABLE message_search_dirty')
    db.execute('PRAGMA user_version=30'); db.commit()
    init_database(app)
    assert db.execute('PRAGMA user_version').fetchone()[0] == DATABASE_SCHEMA_VERSION
    assert not db.execute('SELECT 1 FROM message_search_dirty').fetchone()
    assert search('старыймаяк')['results'][0]['id'] == message
    assert list(__import__('pathlib').Path(app.config['BACKUP_FOLDER']).glob(f'pre-migration-v30-to-v{DATABASE_SCHEMA_VERSION}-*.sqlite3'))
    takt_search.register(db)
    query, args = takt_search.page_query('m.deleted_at IS NULL', [user], ['старыймаяк'])
    plan = ' '.join(str(row) for row in db.execute('EXPLAIN QUERY PLAN ' + query, args))
    assert 'MERGE (UNION ALL)' in plan
    assert 'VIRTUAL TABLE INDEX' in plan and __import__('re').search(r'INDEX[^\']*M[01]', plan)


def test_refresh_never_commits_callers_transaction_and_rollback_keeps_marker(search_db):
    app, db, user, add, search = search_db
    message = add('сохраненныймаяк')
    db.execute('BEGIN IMMEDIATE')
    takt_search.refresh_batch(db)
    assert db.in_transaction
    takt_search.refresh(db)
    db.rollback()
    assert db.execute('SELECT 1 FROM message_search_dirty WHERE message_id=?', (message,)).fetchone()
    assert search('сохраненныймаяк')['results'][0]['id'] == message


def test_derived_index_can_be_rebuilt_without_changing_history(search_db):
    app, db, user, add, search = search_db
    message = add('восстановленныймаяк')
    search('восстановленныймаяк')
    original = db.execute('SELECT * FROM messages ORDER BY id').fetchall()
    db.execute('DELETE FROM message_search')
    takt_search.rebuild(db)
    db.commit()
    assert db.execute('SELECT * FROM messages ORDER BY id').fetchall() == original
    assert search('восстановленныймаяк')['results'][0]['id'] == message


def test_search_skips_busy_index_writer_without_waiting_or_changing_timeout(search_db):
    app, db, user, add, search = search_db
    message = add('покаидетзапись')
    db.execute('PRAGMA busy_timeout=1730')
    with sqlite3.connect(app.config['DATABASE']) as writer:
        writer.execute('BEGIN IMMEDIATE')
        writer.execute("UPDATE messages SET body='незафиксированнаяправка' WHERE id=?", (message,))
        statements = []
        db.set_trace_callback(statements.append)
        takt_search.refresh_batch(db)
        db.set_trace_callback(None)
        assert any('busy_timeout=0' in sql.lower().replace(' ', '') for sql in statements)
        assert db.execute('PRAGMA busy_timeout').fetchone()[0] == 1730
        assert not db.in_transaction
        assert [row['id'] for row in search('покаидетзапись')['results']] == [message]
    assert not search('покаидетзапись')['results']
    assert [row['id'] for row in search('незафиксированнаяправка')['results']] == [message]


def test_search_merges_dirty_and_indexed_pages_after_group_readmission(search_db, monkeypatch):
    app, db, user, add, search = search_db
    ids = [add('сводкаархива') for _ in range(101)]
    assert search('сводкаархива')['results'][0]['id'] == ids[-1]
    # Interleave stale FTS hits, unindexed changes and a new admission. The
    # first page must be full even when the two streams alternate by row ID.
    db.executemany("UPDATE messages SET body='сводкаархива новая' WHERE id=?", ((i,) for i in ids[::2]))
    db.execute("UPDATE messages SET body='другая запись' WHERE id=?", (ids[-3],))
    db.execute('UPDATE chat_members SET history_after=?, events_after=300 WHERE user_id=? AND chat_id=1',
               (ids[31], user))
    db.commit()
    monkeypatch.setattr(takt_search, 'refresh_batch', lambda connection: None)
    for scope in [1, 0]:
        for term in ['сводкаархива', 'св']:
            found, before = [], 0
            for _ in range(3):
                page = search(term, before=before, chat_id=scope)
                found.extend(row['id'] for row in page['results'])
                before = page['next_before']
                if before is None:
                    break
                assert len(page['results']) == 30
            assert before is None
            assert found == [i for i in reversed(ids[32:]) if i != ids[-3]]
    db.execute("UPDATE chat_members SET removed_at='2026-09-28' WHERE user_id=? AND chat_id=1", (user,))
    db.commit()
    assert not search('сводкаархива', chat_id=0)['results']


def test_sender_filter_precedes_search_scan_limit(search_db):
    app, db, user, add, search = search_db
    target = add('общаяфраза')
    username = db.execute('SELECT username FROM users WHERE id=?', (user,)).fetchone()[0]
    other = db.execute('SELECT id FROM users WHERE id!=? LIMIT 1', (user,)).fetchone()[0]
    db.executemany("INSERT INTO messages(chat_id, sender_id, body, created_at) VALUES(1,?,'общаяфраза','2026-09-28')",
                   [(other,)] * 530)
    db.commit()
    page = search('общаяфраза', sender='@' + username.upper())
    assert [item['id'] for item in page['results']] == [target]
    assert page['next_before'] is None
