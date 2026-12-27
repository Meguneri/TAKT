"""Exercise real HTTP state, event, history, send and receipt routes on loopback only."""
from gevent import monkey
monkey.patch_all()

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from http.client import HTTPConnection
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time

from flask import Response, session
import gevent
from gevent.event import Event
from gevent.pool import Pool
from gevent.pywsgi import WSGIServer


@dataclass
class Pair:
    chat: int
    sender: dict
    reader: dict
    expected: set = field(default_factory=set)
    received: set = field(default_factory=set)
    cursor: int = 0


def isolated_app(directory):
    # Never inherit a production database, credentials, feeds or external notifications.
    for key in tuple(os.environ):
        if key.startswith('TAKT_'):
            os.environ.pop(key)
    os.environ.update(TAKT_HOST='127.0.0.1', TAKT_DATABASE=str(directory / 'fixture.sqlite3'),
                      TAKT_UPLOAD_FOLDER=str(directory / 'uploads'), TAKT_BACKUP_FOLDER=str(directory / 'backups'),
                      TAKT_PRODUCTION='0', TAKT_FEEDS_ENABLED='0', TAKT_FEEDS_POLLING_ENABLED='0',
                      TAKT_DEMO_MODE='0', TAKT_BREACH_CHECK='0', TAKT_COOKIE_SECURE='0')
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import app
    assert Path(app.app.config['DATABASE']).parent == directory
    return app


def prepare(module, clients):
    server = module.app

    def headers(user_id):
        # Issue a real, distinct device binding, excluding registration and
        # password hashing from a test of already signed-in clients.
        with server.test_request_context('/api/session'):
            device = f'reconnect-fixture-{user_id}'
            csrf = module.establish_session(user_id, device)
            response = Response()
            server.session_interface.save_session(server, session, response)
            return {'Cookie': response.headers['Set-Cookie'].split(';', 1)[0], 'X-CSRF-Token': csrf,
                    'X-Takt-Features': 'feeds-v1', 'X-Takt-Device-Id': device, 'Content-Type': 'application/json'}

    past = (datetime.now(UTC) - timedelta(days=21)).isoformat(timespec='milliseconds')
    pending = []
    with server.app_context():
        db = module.get_db()
        for i in range(clients):
            author, reader, chat = i * 2 + 1, i * 2 + 2, i + 1
            db.executemany("INSERT INTO users(id,username,display_name,avatar,created_at) VALUES (?,?,?,'A',?)",
                           [(uid, f'fixture{uid}', f'Fixture {uid}', past) for uid in (author, reader)])
            db.execute("INSERT INTO chats(id,title,kind,avatar,created_at) VALUES (?,'Reconnect','direct','R',?)", (chat, past))
            db.executemany('INSERT INTO chat_members(chat_id,user_id,joined_at) VALUES (?,?,?)',
                           [(chat, uid, past) for uid in (author, reader)])
            expired = i % 25 == 0
            backlog = 173 if expired else 205 if i % 25 == 1 else 2
            expected = set()
            for index in range(backlog):
                body = f'learned offline {index}'
                mid = db.execute('INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES (?,?,?,?)',
                                 (chat, author, body, past)).lastrowid
                expected.add(mid)
                payload = json.dumps({'message_id': mid, 'sender_id': author, 'body': body})
                db.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES (?,?,'message',?,?)",
                           (reader, chat, payload, past))
            if expired:
                db.executemany("INSERT INTO realtime_events(user_id,kind,created_at) VALUES (?,'presence',?)",
                               [(reader, past)] * 2200)
            pending.append((chat, author, reader, expected))
        db.commit()
    return [Pair(chat, headers(author), headers(reader), expected) for chat, author, reader, expected in pending]


def run(clients, waves, directory, baseline, connections=256):
    module = isolated_app(directory)
    worker = module.app.extensions['realtime_worker']
    if not worker:
        raise RuntimeError('Expected the local gevent worker')
    if baseline:
        module.app.extensions['realtime_worker'] = None
    pairs = prepare(module, clients)
    # Match the single gevent worker's connection cap from Dockerfile. Leaving
    # the pool unbounded would hide queueing behind simultaneous long polls.
    httpd = WSGIServer(('127.0.0.1', 0), module.app, log=None, spawn=Pool(connections), backlog=max(512, clients * 3))
    httpd.start()
    elapsed = defaultdict(list)
    counters = Counter()
    if not baseline:
        batch = worker.batch

        def observed_batch(operation, item, write, **kwargs):
            def commit(items):
                result = write(items)
                counters[f'{operation}_transactions'] += 1
                counters[f'{operation}_requests'] += len(items)
                counters[f'{operation}_largest_batch'] = max(counters[f'{operation}_largest_batch'], len(items))
                return result
            return batch(operation, item, commit, **kwargs)

        worker.batch = observed_batch
    start = time.monotonic()

    def request(headers, path, body=None):
        connection = HTTPConnection('127.0.0.1', httpd.server_port, timeout=max(30, clients // 10))
        try:
            connection.request('GET' if body is None else 'POST', path, None if body is None else json.dumps(body), headers)
            response = connection.getresponse()
            if response.status not in (200, 201):
                raise RuntimeError(f'{path.split("?")[0]} HTTP {response.status}')
            return json.load(response)
        finally:
            connection.close()

    def send(pair, wave, ready):
        ready.wait()
        sent = time.monotonic()
        path = f'/api/chats/{pair.chat}/messages'
        payload = {'body': f'wave {wave}', 'client_id': f'reconnect-{wave}-{pair.chat}'}
        message = request(pair.sender, path, payload)['message']
        elapsed['send_ms'].append(time.monotonic() - sent)
        pair.expected.add(message['id'])
        if (pair.chat + wave) % 23 == 1:
            assert request(pair.sender, path, payload)['message']['id'] == message['id']
            counters['send_retries'] += 1

    def receive(pair, wave, ready):
        ready.wait()
        connected = time.monotonic()
        current = False

        def apply(page):
            nonlocal current
            ids = []
            for mid, body in page:
                if mid in pair.received:
                    continue  # a live send can be visible in both history and the following events
                ids.append(mid)
                pair.received.add(mid)
                current |= body == f'wave {wave}'
            if ids:
                before = time.monotonic()
                data = {'message_ids': ids}
                assert request(pair.reader, '/api/delivery', data)['ok']
                elapsed['receipt_ms'].append(time.monotonic() - before)
                if (pair.chat + wave) % 23 == 1:
                    assert request(pair.reader, '/api/delivery', data)['ok']
                    counters['receipt_retries'] += 1

        for _ in range(10):
            payload = request(pair.reader, f'/api/events?receipt=client-v1&after={pair.cursor}&wait=20000')
            counters['event_pages'] += 1
            if payload['resync_required']:
                assert payload['events'] == []
                state = request(pair.reader, '/api/state')
                assert state['receipt'] == 'client-v1' and state['current_user']['id'] == pair.chat * 2
                assert state['event_cursor'] >= state['replay_floor'] >= payload['cursor']
                cursor = None
                while True:
                    query = f'&before={cursor}' if cursor else ''
                    page = request(pair.reader, f'/api/chats/{pair.chat}/messages?peek=1&limit=80{query}')
                    assert page['chat']['id'] == pair.chat
                    counters['history_pages'] += 1
                    apply((m['id'], m['body']) for m in page['messages'])
                    if not page['next_before']:
                        break
                    assert not cursor or cursor > page['next_before']
                    cursor = page['next_before']
                pair.cursor = state['event_cursor']
                elapsed['resync_ms'].append(time.monotonic() - connected)
            else:
                assert all(pair.cursor < e['id'] <= payload['cursor'] for e in payload['events'])
                apply((e['payload']['message_id'], e['payload']['body']) for e in payload['events'] if e['kind'] == 'message')
                pair.cursor = payload['cursor']
            if current:
                elapsed['reconnect_with_confirmation_ms'].append(time.monotonic() - connected)
                return
        raise RuntimeError('realtime stream did not catch up')

    try:
        for wave in range(waves):
            ready = Event()
            jobs = [gevent.spawn(operation, pair, wave, ready) for operation in (receive, send) for pair in pairs]
            ready.set()
            gevent.joinall(jobs, timeout=max(60, clients // 5), raise_error=True)
            assert all(job.ready() for job in jobs)
            assert all(pair.received == pair.expected for pair in pairs)
            assert not module.app.extensions['event_wakeups'].waiters
            assert not worker.pending
        duration = time.monotonic() - start
    finally:
        httpd.stop()
    with module.app.app_context():
        db = module.get_db()
        total = sum(len(pair.expected) for pair in pairs)
        assert db.execute('SELECT COUNT(*) FROM messages').fetchone()[0] == total
        assert db.execute('SELECT COUNT(*) FROM messages WHERE delivered_at IS NULL OR read_at IS NOT NULL').fetchone()[0] == 0
        confirmation = [(row['user_id'], json.loads(row['payload'])['message_id']) for row in
                        db.execute("SELECT user_id, payload FROM realtime_events WHERE kind='delivery'")]
        assert len(confirmation) == total
        assert set(confirmation) == {(2 * pair.chat - 1, mid) for pair in pairs for mid in pair.expected}
        assert db.execute('SELECT MAX(n) FROM (SELECT COUNT(*) n FROM realtime_events GROUP BY user_id)').fetchone()[0] < 2176
        journal = db.execute('PRAGMA journal_mode').fetchone()[0]
        synchronous = db.execute('PRAGMA synchronous').fetchone()[0]
        assert synchronous >= 2 and journal not in ('off', 'memory')
        assert db.execute('PRAGMA foreign_key_check').fetchone() is None
        assert db.execute('PRAGMA quick_check').fetchone()[0] == 'ok'

    worker.close()

    def stats(seconds):
        values = sorted(seconds)
        return {'n': len(values), **{label: round(1000 * values[math.ceil(len(values) * pct) - 1], 2)
                for label, pct in [('p50', .5), ('p95', .95), ('p99', .99), ('max', 1)]}}

    return {'baseline': baseline, 'clients': clients, 'waves': waves, 'seconds': round(duration, 2), 'confirmed_once': total,
            'connections': connections, 'journal_mode': journal, 'synchronous': synchronous,
            **counters, **{label: stats(samples) for label, samples in sorted(elapsed.items())}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', action='store_true', help='Disable connection reuse and grouped quota and receipt commits')
    parser.add_argument('--clients', type=int, default=50, help='Number of simultaneous sender/reader pairs')
    parser.add_argument('--connections', type=int, default=256, help='Maximum simultaneous WSGI connections')
    parser.add_argument('--waves', type=int, default=5)
    args = parser.parse_args()
    if not 1 <= args.clients <= 1000 or not 1 <= args.waves <= 120 or not 1 <= args.connections <= 4096:
        parser.error('Expected 1–1000 clients, 1–120 waves and 1–4096 connections')
    if not __debug__:
        parser.error('Use Python without -O to enable correctness checks')
    work = Path(tempfile.mkdtemp(prefix='takt-loopback-'))
    result = run(args.clients, args.waves, work, args.baseline, args.connections)
    # Only this run's synthetic SQLite files are disposable. Never recurse or
    # touch an existing directory, uploads, logs or a configured installation.
    for suffix in ('', '-wal', '-shm'):
        (work / ('fixture.sqlite3' + suffix)).unlink(missing_ok=True)
    for folder in ('uploads', 'backups'):
        if (work / folder).is_dir():
            (work / folder).rmdir()
    work.rmdir()
    print(json.dumps(result, indent=2))
