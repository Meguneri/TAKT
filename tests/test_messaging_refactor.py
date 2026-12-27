"""Cross-route guarantees for the Flask message pipeline."""

from contextlib import contextmanager

import pytest

from app import get_db
from test_app import auth_headers, demo_login, make_test_app


@pytest.fixture
def chat_client(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    with app.app_context():
        yield client, get_db(), auth_headers(token)


@contextmanager
def selects(db):
    statements = []
    db.set_trace_callback(lambda sql: statements.append(sql) if sql.lstrip().upper().startswith("SELECT") else None)
    try:
        yield statements
    finally:
        db.set_trace_callback(None)


def add_groups(db, count):
    ids = []
    for index in range(count):
        chat_id = db.execute(
            "INSERT INTO chats(title,kind,avatar,created_at) VALUES(?,'group','G','now')", (f'Group {index}',)
        ).lastrowid
        db.execute("INSERT INTO chat_members(chat_id,user_id) VALUES(?,1)", (chat_id,))
        db.execute(
            "INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(?,1,?,'now')",
            (chat_id, f'catalogueentry {index}'),
        )
        ids.append(chat_id)
    db.commit()
    return ids


@pytest.mark.parametrize('features', [None, 'feeds-v1', 'feeds-v1,group-policy-v1'])
def test_search_and_trash_keep_order_visibility_and_personal_titles(chat_client, features):
    client, db, _ = chat_client
    headers = {'X-Takt-Features': features} if features else {}
    ids = add_groups(db, 35)
    db.execute("UPDATE chat_members SET removed_at='now' WHERE chat_id=?", (ids[-1],))
    db.execute("UPDATE chat_members SET role='restricted' WHERE chat_id=? AND user_id=1", (ids[-2],))
    db.commit()
    with selects(db) as search_reads:
        first = client.get('/api/search?q=catalogueentry', headers=headers).get_json()
    assert [item['chat_title'] for item in first['results']] == [f'Group {i}' for i in range(33, 3, -1)]
    assert first['next_before'] == first['results'][-1]['id']
    second = client.get(f"/api/search?q=catalogueentry&before={first['next_before']}", headers=headers).get_json()
    assert [item['chat_id'] for item in second['results']] == ids[3::-1]
    assert second['next_before'] is None
    db.execute("UPDATE chat_members SET trashed_at='now' WHERE user_id=1 AND (chat_id=1 OR chat_id>=?)", (ids[0],))
    db.commit()
    with selects(db) as trash_reads:
        trash = client.get('/api/chats/trash', headers=headers).get_json()['chats']
    assert [chat['id'] for chat in trash] == ids[-2::-1] + [1]
    assert trash[-1]['title'] == 'Антон' and trash[-1]['avatar'] == 'А'
    assert trash[0]['last_message'] == 'catalogueentry 33'
    assert client.get('/api/search?q=catalogueentry', headers=headers).get_json()['results'] == []
    # Includes authentication, request accounting and FTS maintenance.
    # Per-chat queries regressed these pages to 100 and 112 SELECTs.
    assert len(search_reads) < 25
    assert len(trash_reads) < 20


def test_sender_search_filters_before_the_scan_limit_and_accepts_legacy_cursor(chat_client):
    client, db, _ = chat_client
    # SQL filters the sender before taking a window, even without a text query.
    target = db.execute(
        "INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,2,'Needle','now')"
    ).lastrowid
    db.executemany(
        "INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,1,?,'now')",
        [(f'Filler {i}',) for i in range(500)],
    )
    db.commit()
    expected = [row[0] for row in db.execute(
        "SELECT id FROM messages WHERE chat_id=1 AND sender_id=2 AND deleted_at IS NULL ORDER BY id DESC"
    )]
    assert expected[0] == target
    # A client may still hold the cursor returned by an older server that
    # applied this filter after scanning the first 500 messages.
    for suffix in ('', f'&before={target + 1}'):
        page = client.get('/api/search?chat_id=1&sender=anton' + suffix).json
        assert [row['id'] for row in page['results']] == expected
        assert all(row['chat_title'] == 'Антон' for row in page['results'])
        assert page['next_before'] is None


@pytest.mark.parametrize('query', ['', 'zz', 'cursorlink'])
def test_filtered_search_skips_no_rows_at_the_scan_limit(chat_client, query):
    client, db, _ = chat_client
    # Punctuation passes the SQL candidate filter but is not a URL. Exercise
    # the plain scan, a short substring and the FTS/dirty merge respectively.
    insert = "INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,2,?,'now')"
    target = db.execute(insert, ('cursorlink zz https://example.org/needle',)).lastrowid
    db.executemany(insert, [(f'cursorlink zz {i}.',) for i in range(500)])
    db.commit()
    filters = {'chat_id': 1, 'sender': 'anton', 'kind': 'links', 'q': query}
    first = client.get('/api/search', query_string=filters).json
    assert first['results'] == [] and first['next_before'] == target + 1
    second = client.get('/api/search', query_string={**filters, 'before': first['next_before']}).json
    assert second['results'][0]['id'] == target
    assert second['results'][0]['chat_title'] == 'Антон'
    assert second['next_before'] is None
    # Skip the newest row so the link becomes the 500th candidate. Only the
    # text queries exclude older demo rows from the SQL lookahead entirely.
    boundary = client.get('/api/search', query_string={**filters, 'before': target + 500}).json
    assert [row['id'] for row in boundary['results']] == [target]
    if query:
        assert boundary['next_before'] is None


def test_summary_keeps_latest_four_in_order_and_counts_overlaps_once(chat_client):
    client, db, _ = chat_client
    db.executemany(
        "INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,1,?,'now')",
        [(f'Итог {i}?',) for i in range(121)],
    )
    db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at,deleted_at) VALUES(1,1,'Итог?','now','now')")
    db.commit()
    result = client.get('/api/chats/1/summary').json
    assert result['source_count'] == 120 and result['other_count'] == 116
    assert result['decisions'] == result['actions']
    assert [entry['text'] for entry in result['actions']] == [f'Итог {i}?' for i in range(117, 121)]
    assert result['files'] == [] and result['method'] == 'extractive'


def test_pin_limit_keeps_retries_idempotent_and_allows_replacement(chat_client):
    client, db, headers = chat_client
    ids = [db.execute(
        "INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,1,?,'now')", (str(i),)
    ).lastrowid for i in range(51)]
    db.executemany("INSERT INTO chat_pinned_messages VALUES(1,?,1,'now')", [(i,) for i in ids[:-1]])
    db.commit()
    original = f'/api/messages/{ids[0]}/pin'
    new = f'/api/messages/{ids[-1]}/pin'
    assert client.put(original, headers=headers).status_code == 200
    assert client.put(new, headers=headers).status_code == 409
    assert not db.in_transaction
    assert client.delete(original, headers=headers).status_code == 200
    replaced = client.put(new, headers=headers).json['pinned_messages']
    assert {row['id'] for row in replaced} == set(ids[1:])


def test_send_reply_and_retry_preserve_canonical_message_and_pin_order(chat_client):
    client, db, headers = chat_client
    url = '/api/chats/1/messages'
    payload = {'body': 'First **quote**', 'client_id': 'first'}
    with selects(db) as send_reads:
        sent = client.post(url, headers=headers, json=payload)
    assert sent.status_code == 201 and not sent.json['duplicate']
    first = sent.json['message']
    replay = client.post(url, headers=headers, json={**payload, 'body': 'Not a replacement'})
    assert replay.status_code == 200 and replay.json == {'message': first, 'duplicate': True, 'reply': None}
    second = client.post(url, headers=headers, json={
        'body': 'Reply', 'reply_to_id': first['id'], 'reply_quote': 'First quote', 'client_id': 'second',
    }).json['message']
    assert second['reply']['quote'] == 'First quote'
    for entry in (first, second):
        assert client.put(f"/api/messages/{entry['id']}/pin", headers=headers).status_code == 200
    with selects(db) as pin_reads:
        pinned = client.get('/api/chats/1/pinned').json['pinned_messages']
    assert [item['id'] for item in pinned] == [second['id'], first['id']]
    assert all(item['pinned_by'] == 1 and item['pinned_at'] for item in pinned)
    assert client.delete(f"/api/messages/{first['id']}", headers=headers).status_code == 200
    remaining = client.get('/api/chats/1/pinned').json['pinned_messages']
    assert len(remaining) == 1 and remaining[0]['reply'] is None
    assert len([sql for sql in send_reads if 'reactions_json' in sql]) == 2
    assert len([sql for sql in pin_reads if 'chat_pinned_messages' in sql]) == 1
