from test_shared import seed_history


def test_history_pages_are_complete_disjoint_and_do_not_mark_read(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    first = client.get('/api/chats/1/messages?peek=1').get_json()
    read_before = db.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone()
    second = client.get(f"/api/chats/1/messages?before={first['next_before']}&read=1").get_json()
    assert not second['next_before']
    assert not {m['id'] for m in first['messages']} & {m['id'] for m in second['messages']}
    assert set(ids) <= {m['id'] for m in first['messages'] + second['messages']}
    assert second['messages'][-1]['id'] < first['messages'][0]['id']
    assert db.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone() == read_before
    for query in ('before=-1', 'before=no', 'before=999999999999999999999', 'before=10&focus=20'):
        assert client.get(f'/api/chats/1/messages?{query}').status_code == 400
    db.close()


def test_search_continues_beyond_scan_window_and_matches_cyrillic_sender(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    db.execute('UPDATE users SET display_name = ? WHERE id = ?', ('ИвАн Тест', user_id))
    db.execute('UPDATE messages SET body = ? WHERE id = ?', ('Уникальный протокол', ids[5]))
    db.commit()
    params = {'q': 'уникальный', 'sender': 'иван', 'chat_id': '1'}
    first = client.get('/api/search', query_string=params).get_json()
    assert first['results'] == [] and first['next_before']
    second = client.get('/api/search', query_string=params | {'before': first['next_before']}).get_json()
    assert [item['id'] for item in second['results']] == [ids[5]]
    assert second['next_before'] is None
    db.close()


def test_search_filters_dates_inclusive_ui_boundaries_and_paginates_without_text(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    db.execute('UPDATE messages SET created_at = ? WHERE id = ?', ('2026-08-31T21:00:00+00:00', ids[-1]))
    db.execute('UPDATE messages SET created_at = ? WHERE id = ?', ('2026-09-01T20:59:59+00:00', ids[-2]))
    db.execute('UPDATE messages SET created_at = ? WHERE id = ?', ('2026-09-01T21:00:00+00:00', ids[-3]))
    db.commit()
    data = client.get('/api/search', query_string={'chat_id': 1, 'from': '2026-08-31T21:00:00.000Z', 'until': '2026-09-01T21:00:00.000Z'}).get_json()
    assert [item['id'] for item in data['results']] == [ids[-1], ids[-2]]
    first = client.get('/api/search?chat_id=1').get_json()
    second = client.get(f"/api/search?chat_id=1&before={first['next_before']}").get_json()
    assert len(first['results']) == len(second['results']) == 30
    assert not {m['id'] for m in first['results']} & {m['id'] for m in second['results']}
    db.close()


def test_search_finds_secondary_album_filenames_and_classifies_types(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    for attachment_id, name, mime in [(101, 'first.png', 'image/png'), (102, 'Смета.txt', 'text/plain'), (103, 'voice.ogg', 'audio/ogg')]:
        db.execute('INSERT INTO attachments (id, chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) VALUES (?, 1, ?, ?, ?, ?, 10, ?, ?)',
                   (attachment_id, user_id, name, name, mime, 'file', stamp))
        db.execute('INSERT INTO message_attachments (message_id, attachment_id) VALUES (?, ?)', (ids[-1], attachment_id))
    db.execute('UPDATE messages SET attachment_id = 101 WHERE id = ?', (ids[-1],))
    db.commit()
    for kind in ('media', 'files', 'audio', 'links'):
        page = client.get('/api/search', query_string={'q': 'смета', 'chat_id': 1, 'kind': kind}).get_json()
        assert [item['id'] for item in page['results']] == [ids[-1]]
    db.close()


def test_search_never_returns_trashed_removed_or_deleted_messages(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    db.execute('UPDATE messages SET deleted_at = ? WHERE id = ?', (stamp, ids[-1]))
    db.commit()
    assert ids[-1] not in {item['id'] for item in client.get('/api/search?chat_id=1').get_json()['results']}
    for column in ('trashed_at', 'removed_at'):
        db.execute(f'UPDATE chat_members SET {column} = ? WHERE chat_id = 1 AND user_id = ?', (stamp, user_id))
        db.commit()
        assert client.get('/api/search?chat_id=1').status_code == 404
        assert all(item['chat_id'] != 1 for item in client.get('/api/search?q=History').get_json()['results'])
        assert client.get('/api/chats/1/messages?before=100').status_code == 404
        db.execute(f'UPDATE chat_members SET {column} = NULL WHERE chat_id = 1 AND user_id = ?', (user_id,))
        db.commit()
    for query in ('kind=bad', 'before=-1', 'chat_id=no', 'from=2026-02-30T00:00:00.000Z', 'from=2026-09-05T00:00:00.000Z&until=2026-09-04T00:00:00.000Z'):
        assert client.get(f'/api/search?{query}').status_code == 400
    db.close()
