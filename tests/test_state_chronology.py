"""Timeline cursors follow committed IDs even when older timestamps arrive last."""

import sqlite3

from test_app import demo_login, make_test_app


def test_summary_tracks_the_visible_history_and_bounds_read_ack_by_id(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = {'X-CSRF-Token': demo_login(client)}

    def summary():
        return next(c for c in client.get('/api/state').get_json()['chats'] if c['id'] == 1)

    with sqlite3.connect(application.config['DATABASE']) as db:
        db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,1,'first','2099-01-01')")
        sent = db.execute("""INSERT INTO messages(chat_id,sender_id,body,created_at,read_at)
            VALUES(1,1,'second','2098-01-01','2099-01-02')""").lastrowid
        visible = db.execute("""INSERT INTO messages(chat_id,sender_id,body,created_at)
            VALUES(1,2,'received','2097-01-01')""").lastrowid
    page = client.get('/api/chats/1/messages?peek=1&limit=1').get_json()['messages']
    chat = summary()
    assert chat['last_message_id'] == page[-1]['id'] == visible
    assert chat['last_message'] == 'received' and chat['last_sender_id'] == 2
    assert chat['last_sent_message_id'] == sent and chat['last_sent_read_at'] == '2099-01-02'
    with sqlite3.connect(application.config['DATABASE']) as db:
        later = db.execute("""INSERT INTO messages(chat_id,sender_id,body,created_at)
            VALUES(1,2,'after the snapshot','2096-01-01')""").lastrowid
    ack = client.get(f'/api/chats/1/messages?read=1&through={visible}&limit=1&ack=1', headers=headers)
    assert ack.get_json() == {'ok': True}
    with sqlite3.connect(application.config['DATABASE']) as db:
        assert db.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id=1 AND chat_id=1').fetchone()[0] == visible
        assert db.execute('SELECT read_at FROM messages WHERE id=?', (visible,)).fetchone()[0]
        assert db.execute('SELECT read_at FROM messages WHERE id=?', (later,)).fetchone()[0] is None
    chat = summary()
    assert chat['last_message_id'] == later and chat['unread_count'] == 1


def test_out_of_order_group_history_keeps_deletion_and_admission_limits_in_trash(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    demo_login(client)
    with sqlite3.connect(application.config['DATABASE']) as db:
        floor = db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(2,1,'old','2099')").lastrowid
        db.execute('UPDATE chat_members SET history_after=? WHERE chat_id=2 AND user_id=1', (floor,))
        db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(2,3,'one','2098')")
        latest = db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(2,3,'two','2097')").lastrowid
        db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at,deleted_at) VALUES(2,1,'gone','2100','2101')")
    active = next(c for c in client.get('/api/state').get_json()['chats'] if c['id'] == 2)
    assert active['last_sent_message_id'] is None
    with sqlite3.connect(application.config['DATABASE']) as db:
        db.execute("UPDATE chat_members SET trashed_at='now' WHERE chat_id=2 AND user_id=1")
    trash = next(c for c in client.get('/api/chats/trash').get_json()['chats'] if c['id'] == 2)
    assert trash['last_message_id'] == active['last_message_id'] == latest
    assert trash['last_message'] == active['last_message'] == 'two'
    with sqlite3.connect(application.config['DATABASE']) as db:
        db.execute("UPDATE messages SET deleted_at='now' WHERE chat_id=2 AND id>?", (floor,))
    empty = next(c for c in client.get('/api/chats/trash').get_json()['chats'] if c['id'] == 2)
    assert empty['last_message_id'] is None
