"""Durable message notifications keep transaction, device and retry boundaries."""
import sqlite3
from concurrent.futures import ThreadPoolExecutor
import threading
import time
from types import SimpleNamespace

import pytest

import takt_push_queue as queue


def database(tmp_path):
    path = tmp_path / 'push.sqlite3'
    with sqlite3.connect(path) as connection:
        connection.executescript('''
            CREATE TABLE users(id INTEGER PRIMARY KEY);
            CREATE TABLE messages(id INTEGER PRIMARY KEY);
            INSERT INTO users VALUES(2);
            INSERT INTO messages VALUES(10);
        ''')
        queue.ensure_schema(connection)
    return path


def add(connection, message_id=10, token='original-token', now=100):
    queue.enqueue(connection, message_id, 'native', {
        'id': 4, 'user_id': 2, 'device_id': 'phone', 'token': token,
    }, now=now)


def test_enqueue_is_atomic_with_message_and_idempotent(tmp_path):
    path = database(tmp_path)
    with queue.connect(path) as connection:
        connection.execute('INSERT INTO messages VALUES(11)')
        add(connection, message_id=11)
        connection.rollback()
        assert connection.execute('SELECT COUNT(*) FROM push_deliveries').fetchone()[0] == 0
        add(connection)
        add(connection)
        connection.commit()
        assert connection.execute('SELECT COUNT(*) FROM push_deliveries').fetchone()[0] == 1
        connection.execute('DELETE FROM messages WHERE id=10')
        assert connection.execute('SELECT COUNT(*) FROM push_deliveries').fetchone()[0] == 0


def test_existing_database_upgrade_is_idempotent_and_preserves_data(tmp_path):
    path = tmp_path / 'existing.sqlite3'
    with sqlite3.connect(path) as connection:
        connection.executescript('''
            PRAGMA user_version=34;
            CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT);
            CREATE TABLE messages(id INTEGER PRIMARY KEY, body TEXT);
            INSERT INTO users VALUES(2, 'existing-account');
            INSERT INTO messages VALUES(10, 'existing-message');
        ''')
        queue.ensure_schema(connection)
        add(connection)
        queue.ensure_schema(connection)
        assert connection.execute('PRAGMA user_version').fetchone()[0] == 34
        assert connection.execute('SELECT username FROM users').fetchone()[0] == 'existing-account'
        assert connection.execute('SELECT body FROM messages').fetchone()[0] == 'existing-message'
        assert connection.execute('SELECT COUNT(*) FROM push_deliveries').fetchone()[0] == 1


def test_crashed_worker_lease_recovers_without_double_claim(tmp_path):
    path = database(tmp_path)
    with queue.connect(path) as connection:
        add(connection)
    first = queue.claim(path, now=101, lease_seconds=20)[0]
    assert queue.claim(path, now=102) == []
    second = queue.claim(path, now=122)[0]
    assert first['lease_token'] != second['lease_token']
    # An old process finishing late cannot overwrite its replacement's state.
    queue.finish(path, first, queue.Outcome('sent'), now=123)
    with queue.connect(path) as connection:
        assert connection.execute('SELECT status FROM push_deliveries').fetchone()[0] == 'leased'
    queue.finish(path, second, queue.Outcome('sent'), now=123)
    assert queue.claim(path, now=124) == []


def test_retry_only_failed_device_with_backoff_and_deadline(tmp_path):
    path = database(tmp_path)
    with queue.connect(path) as connection:
        add(connection)
        add(connection, token='other-device')
    jobs = queue.claim(path, limit=8, now=101)
    assert len(jobs) == 2
    queue.finish(path, jobs[0], queue.Outcome('sent'), now=102)
    queue.finish(path, jobs[1], queue.Outcome('retry', 'provider', retry_after=60), now=102)
    assert queue.claim(path, now=103) == []
    retry = queue.claim(path, now=163)
    assert len(retry) == 1 and retry[0]['id'] == jobs[1]['id']
    queue.finish(path, retry[0], queue.Outcome('retry', 'network'), now=164)
    assert queue.claim(path, now=100 + queue.TTL_SECONDS + 1) == []


def test_parallel_process_claims_are_disjoint(tmp_path):
    path = database(tmp_path)
    with queue.connect(path) as connection:
        for number in range(30):
            add(connection, token=str(number))
    with ThreadPoolExecutor(max_workers=4) as workers:
        groups = list(workers.map(lambda _: queue.claim(path, limit=8, now=101), range(4)))
    ids = [job['id'] for jobs in groups for job in jobs]
    assert len(ids) == len(set(ids)) == 30


@pytest.mark.parametrize(('error', 'expected'), [
    (TimeoutError(), 'retry'),
    (ValueError('bad credentials must not appear in the database'), 'failed'),
])
def test_error_classification_never_persists_exception_text(error, expected):
    outcome = queue.provider_failure(error, 'native')
    assert outcome.status == expected
    assert 'credentials' not in outcome.reason


@pytest.mark.parametrize(('status', 'result', 'reason'), [
    (429, 'retry', 'provider'), (503, 'retry', 'provider'),
    (400, 'failed', 'rejected'), (401, 'failed', 'rejected'),
    (404, 'failed', 'expired'), (410, 'failed', 'expired'),
])
def test_provider_http_status_including_falsey_error_responses(status, result, reason):
    class Response(SimpleNamespace):
        def __bool__(self):
            return False  # requests.Response is false for HTTP errors.
    error = RuntimeError('never store provider details')
    error.response = Response(status_code=status, headers={'Retry-After': '120'})
    outcome = queue.provider_failure(error, 'web')
    assert (outcome.status, outcome.reason) == (result, reason)
    if result == 'retry':
        assert outcome.retry_after == 120


def test_worker_bounds_inflight_jobs_and_keeps_backlog_on_disk(tmp_path):
    path = database(tmp_path)
    with queue.connect(path) as connection:
        for number in range(15):
            add(connection, token=str(number), now=time.time())
    release = threading.Event()
    both_started = threading.Event()
    started = []
    def stalled(job):
        started.append(job['id'])
        if len(started) == 2:
            both_started.set()
        assert release.wait(3)
        return queue.Outcome('sent')
    worker = queue.DurablePushQueue(path, stalled, workers=2)
    worker.start()
    try:
        assert both_started.wait(2)
        with queue.connect(path) as connection:
            assert connection.execute("SELECT COUNT(*) FROM push_deliveries WHERE status='leased'").fetchone()[0] == 2
            assert connection.execute("SELECT COUNT(*) FROM push_deliveries WHERE status='pending'").fetchone()[0] == 13
        assert len(started) == 2
    finally:
        release.set()
        worker.stop()
