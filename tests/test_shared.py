import sqlite3

from test_app import demo_login, make_test_app


def seed_history(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    user_id = client.get('/api/state').get_json()['current_user']['id']
    db = sqlite3.connect(app.config['DATABASE'])
    stamp = '2026-09-05T12:00:00+00:00'
    ids = []
    for index in range(620):
        ids.append(db.execute(
            'INSERT INTO messages (chat_id, sender_id, body, created_at) VALUES (1, ?, ?, ?)',
            (user_id, f'History {index} https://example.com/{index}', stamp),
        ).lastrowid)
    db.commit()
    return app, client, db, user_id, ids, stamp


def test_shared_pagination_excludes_deleted_and_enforces_membership(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    db.execute('UPDATE messages SET deleted_at = ? WHERE id = ?', (stamp, ids[-2]))
    db.commit()
    first = client.get('/api/chats/1/shared?kind=links&limit=2').get_json()
    assert [item['id'] for item in first['messages']] == [ids[-1], ids[-3]]
    second = client.get(f"/api/chats/1/shared?kind=links&limit=2&before={first['next_before']}").get_json()
    assert [item['id'] for item in second['messages']] == [ids[-4], ids[-5]]
    for query in ('kind=invalid', 'limit=0', 'limit=51', 'before=-1', 'before=no'):
        assert client.get(f'/api/chats/1/shared?{query}').status_code == 400
    assert app.test_client().get('/api/chats/1/shared').status_code == 401
    assert client.get('/api/chats/999999/shared').status_code == 404
    for field in ('trashed_at', 'removed_at'):
        db.execute(f'UPDATE chat_members SET {field} = ? WHERE chat_id = 1 AND user_id = ?', (stamp, user_id))
        db.commit()
        assert client.get('/api/chats/1/shared?kind=links').status_code == 404
        assert client.get(f'/api/chats/1/messages?focus={ids[0]}').status_code == 404
        db.execute(f'UPDATE chat_members SET {field} = NULL WHERE chat_id = 1 AND user_id = ?', (user_id,))
        db.commit()
    db.close()


def test_shared_links_only_hydrate_matching_messages(tmp_path):
    from app import get_db

    app, client, db, _, ids, _ = seed_history(tmp_path)
    try:
        db.execute("UPDATE messages SET body = 'Version 2.0' WHERE chat_id = 1 AND id > ?", (ids[-4],))
        db.commit()
        statements = []
        with app.app_context():
            connection = get_db()
            connection.set_trace_callback(statements.append)
            first = client.get("/api/chats/1/shared?kind=links&limit=2").get_json()
            connection.set_trace_callback(None)
        assert [message["id"] for message in first["messages"]] == [ids[-4], ids[-5]]
        scan = next(query for query in statements if "LIMIT 501" in query)
        assert "SELECT m.id, m.body" in scan and "attachments_json" not in scan
        hydration = [query for query in statements if "attachments_json" in query]
        assert len(hydration) == 1
        assert f"m.id IN ({ids[-4]}, {ids[-5]})" in hydration[0]
    finally:
        db.close()


def test_shared_classifies_mixed_albums_legacy_files_and_provider_media(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    attachments = []
    for name, mime in [('document.txt', 'text/plain'), ('photo.png', 'image/png'), ('clip.mp4', 'video/mp4'), ('voice.ogg', 'audio/ogg')]:
        attachments.append(db.execute(
            'INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) VALUES (1, ?, ?, ?, ?, 100, ?, ?)',
            (user_id, name, name, mime, 'file', stamp),
        ).lastrowid)
    db.execute('UPDATE messages SET attachment_id = ? WHERE id = ?', (attachments[0], ids[-1]))
    for position, attachment in enumerate(attachments[:3]):
        db.execute('INSERT INTO message_attachments (message_id, attachment_id, position) VALUES (?, ?, ?)', (ids[-1], attachment, position))
    db.execute('UPDATE messages SET attachment_id = ? WHERE id = ?', (attachments[-1], ids[-2]))
    db.execute('UPDATE messages SET body = ? WHERE id = ?', (
        '__TAKT_GIPHY__:2:{"kind":"gif","id":"abc","url":"https://media.giphy.com/media/abc/giphy.gif"}', ids[-3]))
    db.commit()
    media = client.get('/api/chats/1/shared?kind=media').get_json()['messages']
    files = client.get('/api/chats/1/shared?kind=files').get_json()['messages']
    links = client.get('/api/chats/1/shared?kind=links').get_json()['messages']
    assert {item['id'] for item in media} == {ids[-1], ids[-3]}
    assert {item['id'] for item in files} == {ids[-1], ids[-2]}
    assert ids[-3] not in {item['id'] for item in links}
    assert len(media[0]['attachments']) == 3
    assert next(item for item in files if item['id'] == ids[-2])['attachment']['content_type'] == 'audio/ogg'
    assert {item['id'] for item in client.get('/api/chats/1/shared?kind=photos').get_json()['messages']} == {ids[-1]}
    assert {item['id'] for item in client.get('/api/chats/1/shared?kind=videos').get_json()['messages']} == {ids[-1]}
    assert {item['id'] for item in client.get('/api/chats/1/shared?kind=gifs').get_json()['messages']} == {ids[-3]}
    assert client.get('/api/chats/1/shared?kind=stickers').get_json()['messages'] == []
    db.execute('UPDATE messages SET body = ? WHERE id = ?', ('__TAKT_GIPHY__:1:sticker:abc:https://media.giphy.com/media/abc/giphy.gif', ids[-4]))
    db.execute('UPDATE messages SET body = ? WHERE id = ?', ('__TAKT_GIPHY__:1:gif:abc:https://media.giphy.com/media/abc/giphy.gif', ids[-5]))
    db.execute('UPDATE messages SET body = ? WHERE id = ?', ('__TAKT_GIPHY__:2:{invalid-json', ids[-6]))
    db.commit()
    assert {item['id'] for item in client.get('/api/chats/1/shared?kind=stickers').get_json()['messages']} == {ids[-4]}
    assert {item['id'] for item in client.get('/api/chats/1/shared?kind=gifs').get_json()['messages']} == {ids[-3], ids[-5]}
    db.close()


def test_source_context_beyond_loaded_history_does_not_mark_chat_read(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    latest = client.get('/api/chats/1/messages?peek=1').get_json()
    assert len(latest['messages']) == 500
    assert latest['messages'][-1]['id'] == ids[-1]
    assert ids[50] not in {item['id'] for item in latest['messages']}
    before = db.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone()
    context = client.get(f'/api/chats/1/messages?focus={ids[50]}&read=1').get_json()
    assert context['focus_message_id'] == ids[50]
    assert [item['id'] for item in context['messages']] == ids[20:81]
    assert context['next_after'] == ids[80]
    following = client.get(f"/api/chats/1/messages?peek=1&after={context['next_after']}&limit=80").get_json()
    assert [item['id'] for item in following['messages']] == ids[81:161]
    assert following['next_after'] == ids[160]
    assert db.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone() == before
    assert client.get('/api/chats/1/messages?focus=invalid').status_code == 400
    assert client.get('/api/chats/1/messages?focus=999999').status_code == 404
    db.execute('UPDATE messages SET deleted_at = ? WHERE id = ?', (stamp, ids[50]))
    db.commit()
    assert client.get(f'/api/chats/1/messages?focus={ids[50]}').status_code == 404
    db.execute('UPDATE messages SET chat_id = 2 WHERE id = ?', (ids[51],))
    db.commit()
    assert client.get(f'/api/chats/1/messages?focus={ids[51]}').status_code == 404
    db.close()


def test_sparse_bare_links_remain_reachable_in_shared_and_search(tmp_path):
    app, client, db, user_id, ids, stamp = seed_history(tmp_path)
    try:
        db.execute("UPDATE messages SET body = 'user@example.com report.pdf version 0.8.6' WHERE chat_id = 1")
        db.execute('UPDATE messages SET body = ? WHERE id = ?', ('пример.рф/страница', ids[0]))
        db.execute('UPDATE messages SET body = ? WHERE id = ?', ('example.com/path', ids[1]))
        db.execute('UPDATE messages SET body = ?, deleted_at = ? WHERE id = ?', ('deleted.example.com', stamp, ids[-1]))
        db.execute('UPDATE messages SET body = ? WHERE id = ?', ('__TAKT_GIPHY__:{"url":"https://example.com/gif"}', ids[-2]))
        db.commit()
        for endpoint, field in (('/api/chats/1/shared?kind=links', 'messages'), ('/api/search?chat_id=1&kind=links', 'results')):
            first = client.get(endpoint).get_json()
            assert first[field] == []
            assert first['next_before']
            second = client.get(f"{endpoint}&before={first['next_before']}").get_json()
            assert [item['id'] for item in second[field]] == [ids[1], ids[0]]
            assert second['next_before'] is None
    finally:
        db.close()


def test_search_requires_every_term_without_sender_or_fuzzy_prefix_matches(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    user_id = client.get('/api/state').get_json()['current_user']['id']
    db = sqlite3.connect(app.config['DATABASE'])
    bodies = ['Отчёт за май 2026', 'Отчёт за март 2026', 'Отчётливый звук', 'Май без документа', 'Сборка 42 готова', 'Ошибка ??']
    ids = [db.execute("INSERT INTO messages (chat_id, sender_id, body, created_at) VALUES (1, ?, ?, '2026-09-27')", (user_id, body)).lastrowid for body in bodies]
    db.execute("UPDATE users SET display_name = 'Уникальноеимя' WHERE id = ?", (user_id,))
    db.commit()
    def found(query):
        return [row['id'] for row in client.get('/api/search', query_string={'q': query, 'chat_id': 1}).get_json()['results']]
    assert found('ОТЧЕТ май') == [ids[0]]
    assert found('отчет за март') == [ids[1]]
    assert found('отчет май 2027') == []
    assert found('отчетность') == []
    assert found('уникальноеимя') == []
    assert found('42 готова') == [ids[4]]
    assert found('??') == [ids[5]]
    db.close()


def test_search_single_character_is_not_ignored_in_global_or_chat_scope(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    headers = {"X-CSRF-Token": token}
    sent = client.post('/api/chats/1/messages', headers=headers, json={"body": "Редкий знак 7"}).get_json()['message']
    for params in ({'q': '7'}, {'q': '7', 'chat_id': 1}):
        found = client.get('/api/search', query_string=params).get_json()['results']
        assert sent['id'] in [item['id'] for item in found]
        assert all('7' in item['body'] for item in found)
