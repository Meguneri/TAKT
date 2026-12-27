"""Delivery is confirmed after an opt-in client receives a page, even after a gap."""
import sqlite3
from contextlib import closing
import pytest


from test_app import auth_headers, demo_login, make_test_app


def pair(tmp_path):
    server = make_test_app(tmp_path)
    sender, device = server.test_client(), server.test_client()
    sender_csrf = demo_login(sender)
    device_csrf = device.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).json['csrf_token']
    state = device.get('/api/state').json
    start = sender.get('/api/state').json['event_cursor']
    sent = sender.post('/api/chats/1/messages', headers=auth_headers(sender_csrf), json={'body': 'offline'})
    return server, sender, device, device_csrf, state, start, sent.json['message']['id']


def test_opt_in_receipt_after_response_loss_or_replay(tmp_path):
    server, sender, device, csrf, state, start, message_id = pair(tmp_path)
    assert state['receipt'] == 'client-v1'
    url = f"/api/events?receipt=client-v1&after={state['event_cursor']}&wait=0"
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        def seen():
            return db.execute('SELECT delivered_at, read_at FROM messages WHERE id=?', (message_id,)).fetchone()
        for _ in range(2):
            page = device.get(url).json
            assert page['receipt'] == 'client-v1' and not page['resync_required']
            assert any(e['kind'] == 'message' and e['payload']['message_id'] == message_id for e in page['events'])
            assert seen() == (None, None)
        ids = {'message_ids': [message_id, message_id]}
        assert device.post('/api/delivery', json=ids).status_code == 403
        assert seen() == (None, None)
        for _ in range(2):
            assert device.post('/api/delivery', headers=auth_headers(csrf), json=ids).json == {'ok': True}
        delivered, read = seen()
        assert delivered and not read
    events = sender.get(f'/api/events?after={start}&wait=0').json['events']
    assert [e['payload']['message_id'] for e in events if e['kind'] == 'delivery'] == [message_id]


def test_stale_cursor_does_not_acknowledge_a_buried_message(tmp_path):
    server, sender, device, csrf, state, _, message_id = pair(tmp_path)
    user_id = state['current_user']['id']
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        db.executemany("INSERT INTO realtime_events(user_id,kind,created_at) VALUES (?,'presence','2026-01-01')",
                       [(user_id,)] * 2400)
        db.commit()
        count, latest = db.execute('SELECT COUNT(*),MAX(id) FROM realtime_events WHERE user_id=?', (user_id,)).fetchone()
        assert 2048 <= count < 2176
        floor = db.execute('SELECT deleted_through FROM realtime_offsets WHERE user_id=?', (user_id,)).fetchone()[0]
        assert floor > state['event_cursor']
        stale = device.get(f'/api/events?receipt=client-v1&after={floor - 1}&wait=0').json
        assert stale['resync_required'] and stale['events'] == []
        assert stale['latest_cursor'] == latest
        assert device.get('/api/state').json['event_cursor'] == latest
        page = device.get(f'/api/events?receipt=client-v1&after={floor}&wait=0').json
        assert not page['resync_required'] and len(page['events']) == 100
        assert db.execute('SELECT delivered_at FROM messages WHERE id=?', (message_id,)).fetchone() == (None,)


def test_acknowledgement_requires_current_membership_and_visible_history(tmp_path):
    server, _, device, csrf, state, _, message_id = pair(tmp_path)
    headers = auth_headers(csrf)
    user_id = state['current_user']['id']
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        for forbidden in ('history_after=?', 'events_after=?', "removed_at='gone'", "trashed_at='gone'"):
            db.execute("UPDATE chat_members SET history_after=0,events_after=0,trashed_at=NULL,removed_at=NULL "
                       "WHERE user_id=? AND chat_id=1", (user_id,))
            event = db.execute('SELECT MAX(id) FROM realtime_events WHERE user_id=?', (user_id,)).fetchone()[0]
            param = (event if forbidden.startswith('events') else message_id,) if '?' in forbidden else ()
            db.execute(f'UPDATE chat_members SET {forbidden} WHERE user_id=? AND chat_id=1', (*param, user_id))
            db.commit()
            page = device.get(f"/api/events?after={state['event_cursor']}&receipt=client-v1&wait=0").json
            assert page['cursor'] == event
            assert not any(e['kind'] == 'message' for e in page['events'])
            if forbidden.startswith('events'):
                continue  # The user may receive a separate, authorized history page.
            result = device.post('/api/delivery', headers=headers, json={'message_ids': [message_id, 2**53 - 1]})
            assert result.json == {'ok': True}
            assert db.execute('SELECT delivered_at FROM messages WHERE id=?', (message_id,)).fetchone()[0] is None

    for ids in ([], [True], [-1], ['1'], [1.0], [2**53], [1] * 101, None):
        assert device.post('/api/delivery', headers=headers, json={'message_ids': ids}).status_code == 400


def test_long_text_needs_history_and_ack_is_independent_of_send_rate_limit(tmp_path):
    server, sender, device, csrf, state, _, _ = pair(tmp_path)
    text = ('Длинный текст ' * 30).strip()
    send_token = sender.get('/api/session').json['csrf_token']
    sent = sender.post('/api/chats/1/messages', json={'body': text}, headers=auth_headers(send_token)).json['message']
    events = device.get(f"/api/events?receipt=client-v1&after={state['event_cursor']}&wait=0").json['events']
    short = next(e['payload'] for e in events if e['payload'].get('message_id') == sent['id'])
    assert short['requires_history'] and short['body'] != text
    latest = device.get('/api/chats/1/messages?peek=1&limit=80').json['messages'][-1]
    assert latest['body'] == text and not latest['delivered_at']
    server.config['RATE_LIMIT_MUTATIONS'] = 1
    assert device.post('/api/delivery', headers=auth_headers(csrf), json={'message_ids': [sent['id']]}).json['ok']
    assert device.post('/api/chats/1/messages', headers=auth_headers(csrf), json={'body': 'Ответ'}).status_code == 201


def test_protected_reaction_survives_trim_without_exposing_obsolete_events(tmp_path):
    server, _, device, _, state, _, message_id = pair(tmp_path)
    uid = state['current_user']['id']
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        protected = db.execute(
            "INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,1,'chat','{}','now')",
            (uid,)).lastrowid
        db.execute("""INSERT INTO push_deliveries(message_id,user_id,channel,subscription_id,device_id,subscription_key,
                       status,created_at,available_at,expires_at,event_id) VALUES(?,?,'native',1,'device','sample',
                       'leased',1,1,4000000000,?)""", (message_id, uid, protected))
        other = db.execute('SELECT MAX(id) FROM realtime_events WHERE user_id!=?', (uid,)).fetchone()[0]
        insert = "INSERT INTO realtime_events(user_id,kind,created_at) VALUES (?,'typing','now')"
        db.executemany(insert, [(uid,)] * 2300)
        db.commit()
        floor = device.get('/api/state').json['replay_floor']
        assert floor > protected
        assert db.execute('SELECT 1 FROM realtime_events WHERE id=?', (protected,)).fetchone()
        assert db.execute('SELECT 1 FROM realtime_events WHERE id=?', (other,)).fetchone()
        page = device.get('/api/events?receipt=client-v1&after=0&wait=0').json
        assert page['resync_required'] and not page['events']
        legacy = device.get('/api/events?after=0&wait=0').json
        assert legacy['cursor'] == floor and any(e['chat_id'] == 1 for e in legacy['events'])
        assert all(e['payload'].get('action') == 'resync' for e in legacy['events'])
        assert len(device.get(f'/api/events?after={floor}&wait=0').json['events']) == 100
        db.execute("UPDATE push_deliveries SET status='sent' WHERE event_id=?", (protected,))
        db.executemany(insert, [(uid,)] * 128)
        db.commit()
        assert not db.execute('SELECT 1 FROM realtime_events WHERE id=?', (protected,)).fetchone()


def test_gevent_quota_batch_charges_every_attempt_and_commits_before_admission(tmp_path):
    gevent = pytest.importorskip('gevent')
    import app
    from takt_realtime import RealtimeWorker

    server = make_test_app(tmp_path, RATE_LIMIT_MUTATIONS=2)
    owner = server.test_client()
    token = demo_login(owner)
    cookie = owner.get_cookie('session').value
    server.extensions['realtime_worker'] = RealtimeWorker()
    headers = auth_headers(token)

    def write(index):
        client = server.test_client()
        client.set_cookie('session', cookie)
        return client.post('/api/chats/1/messages', headers=headers, json={'body': f'concurrent {index}'}).status_code

    writes = [gevent.spawn(write, i) for i in range(9)]
    gevent.joinall(writes, timeout=8, raise_error=True)
    assert sorted(w.value for w in writes) == [201] * 2 + [429] * 7
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        assert db.execute("SELECT SUM(count) FROM api_rate_limits WHERE scope='mutation'").fetchone()[0] == 9
        assert db.execute("SELECT COUNT(*) FROM messages WHERE body LIKE 'concurrent %'").fetchone()[0] == 2
    # Releasing an unfinished transaction rolls it back, including wakeups.
    with server.test_request_context('/api/events'):
        first = app.get_db()
        first.execute("UPDATE users SET display_name='unfinished'")
        first.execute("INSERT INTO realtime_events(user_id,kind,created_at) VALUES (1,'typing','now')")
    with server.test_request_context('/api/events'):
        second = app.get_db()
        assert first is second and not second.in_transaction and not second.event_users
        assert not second.execute("SELECT 1 FROM users WHERE display_name='unfinished'").fetchone()
        assert second.execute("PRAGMA synchronous").fetchone()[0] >= 2
    server.extensions['realtime_worker'].close()


def test_database_pool_is_scoped_and_retires_a_replaced_database(tmp_path):
    pytest.importorskip('gevent')
    import app
    from takt_realtime import RealtimeWorker

    server = make_test_app(tmp_path)
    worker = RealtimeWorker()
    server.extensions['realtime_worker'] = worker
    with server.test_request_context('/api/events'):
        first = app.get_db()
    with server.test_request_context('/api/health'):
        assert app.get_db() is not first
    with server.test_request_context('/api/events'):
        assert app.get_db() is first
    server.config['DATABASE'] = make_test_app(tmp_path, 'replacement.sqlite3').config['DATABASE']
    with server.test_request_context('/api/events'):
        assert app.get_db() is not first
        with pytest.raises(sqlite3.ProgrammingError):
            first.execute('SELECT 1')
    worker.close()


def _receipt_group(tmp_path, monkeypatch, before_commit):
    """Two devices share a commit, while preserving each request's own binding."""
    gevent = pytest.importorskip('gevent')
    from takt_realtime import RealtimeWorker

    server, sender, reader, token, _, _, first = pair(tmp_path)
    other = server.test_client()
    other_token = other.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).json['csrf_token']
    sender_token = sender.get('/api/session').json['csrf_token']
    second = sender.post('/api/chats/1/messages', json={'body': 'second'}, headers=auth_headers(sender_token)).json['message']['id']
    worker = server.extensions['realtime_worker'] = RealtimeWorker()
    batch = worker.batch
    writes = []

    def intercept(operation, item, write, **kwargs):
        def guarded(items):
            if operation == 'delivery':
                writes.append(len(items))
                with closing(sqlite3.connect(server.config['DATABASE'])) as db:
                    before_commit(db, items, first, second)
                    db.commit()
            return write(items)
        return batch(operation, item, guarded, **kwargs)

    def submit(client, csrf, mid):
        return client.post('/api/delivery', json={'message_ids': [mid]}, headers=auth_headers(csrf)).status_code

    monkeypatch.setattr(worker, 'batch', intercept)
    jobs = [gevent.spawn(submit, reader, token, first), gevent.spawn(submit, other, other_token, second)]
    gevent.joinall(jobs, timeout=8, raise_error=True)
    assert all(job.ready() for job in jobs)
    assert writes == [2] and worker.pending == {}
    assert not worker.idle[1].in_transaction and not worker.idle[1].event_users
    worker.close()
    server.extensions['realtime_worker'] = None
    return server, other, other_token, first, second, [job.value for job in jobs]


@pytest.mark.parametrize('revoked', [0, 1])
def test_batched_receipts_revalidate_every_device_including_the_writer(tmp_path, monkeypatch, revoked):
    def revoke(db, items, first, second):
        match = next(item for item in items if (first, second)[revoked] in item[2])
        assert db.execute("UPDATE app_session_bindings SET revoked_at='gone' WHERE token_hash=?", (match[1][0],)).rowcount == 1

    server, _, _, first, second, status = _receipt_group(tmp_path, monkeypatch, revoke)
    assert status[revoked] == 401 and status[1 - revoked] == 200
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        actual = db.execute('SELECT id FROM messages WHERE id IN (?,?) AND delivered_at IS NOT NULL', (first, second)).fetchall()
        assert actual == [((first, second)[1 - revoked],)]
        assert db.execute("SELECT COUNT(*) FROM realtime_events WHERE kind='delivery'").fetchone() == (1,)


def test_batched_receipts_roll_back_every_device_on_failure_and_retry_cleanly(tmp_path, monkeypatch):
    def abort(db, items, first, second):
        last = next(iter(items[-1][2]))
        db.execute(f"""CREATE TRIGGER fail_group BEFORE UPDATE OF delivered_at ON messages WHEN NEW.id={last}
                       BEGIN SELECT RAISE(ABORT, 'test failure'); END""")

    server, other, csrf, first, second, status = _receipt_group(tmp_path, monkeypatch, abort)
    assert status == [500, 500]
    with closing(sqlite3.connect(server.config['DATABASE'])) as db:
        assert db.execute('SELECT COUNT(*) FROM messages WHERE id IN (?,?) AND delivered_at IS NULL', (first, second)).fetchone() == (2,)
        assert db.execute("SELECT COUNT(*) FROM realtime_events WHERE kind='delivery'").fetchone() == (0,)
        db.execute('DROP TRIGGER fail_group')
        db.commit()
        assert other.post('/api/delivery', json={'message_ids': [first, second]}, headers=auth_headers(csrf)).json == {'ok': True}
        assert db.execute("SELECT COUNT(*) FROM realtime_events WHERE kind='delivery'").fetchone() == (2,)
        assert db.execute('PRAGMA quick_check').fetchone() == ('ok',)


@pytest.mark.parametrize('action', ['edited', 'deleted'])
def test_replay_hides_replaced_text_and_quotes_in_the_original_event(tmp_path, action):
    _, sender, device, _, state, _, source = pair(tmp_path)
    headers = auth_headers(sender.get('/api/session').json['csrf_token'])
    reply = sender.post('/api/chats/1/messages', headers=headers, json={
        'body': 'follow-up', 'reply_to_id': source, 'reply_quote': 'offline'
    }).json['message']['id']
    url = f'/api/messages/{source}'
    if action == 'edited':
        assert sender.patch(url, headers=headers, json={'body': 'current'}).status_code == 200
    else:
        assert sender.delete(url, headers=headers).status_code == 200
    for mode in ('&receipt=client-v1', ''):
        response = device.get(f"/api/events?after={state['event_cursor']}&wait=0{mode}")
        assert response.status_code == 200
        assert 'offline' not in response.get_data(as_text=True)
        source_event = next(e for e in response.json['events'] if e['payload'].get('message_id') == source)
        assert source_event['kind'] == 'chat' and source_event['payload']['requires_history']
        reply_event = next(e for e in response.json['events'] if e['payload'].get('message_id') == reply)
        assert reply_event['payload']['body'] == 'follow-up'
        assert not reply_event['payload'].get('reply')
        assert response.json['cursor'] == response.json['latest_cursor']
