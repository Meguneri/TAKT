"""SQLite outbox for push delivery; provider I/O never holds a database lock.

The message transaction records device-bound jobs. Workers claim short leases,
renew them while provider calls run, and resume expired leases after restart.
Delivery is at least once: a process can die after the provider accepts a push
but before its acknowledgement is stored. Consumers must deduplicate message IDs.
"""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
import json
import logging
import os
import random
import sqlite3
import threading
import time
import uuid


TTL_SECONDS = 24 * 60 * 60
LEASE_SECONDS = 120
CALL_LEASE_SECONDS = 15
MAX_ATTEMPTS = 12
SCHEMA = (
    '''CREATE TABLE IF NOT EXISTS push_deliveries (
        id INTEGER PRIMARY KEY,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        channel TEXT NOT NULL CHECK(channel IN ('native', 'web')),
        subscription_id INTEGER NOT NULL,
        device_id TEXT NOT NULL,
        subscription_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'leased', 'sent', 'skipped', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at REAL NOT NULL,
        available_at REAL NOT NULL,
        expires_at REAL NOT NULL,
        lease_until REAL NOT NULL DEFAULT 0,
        lease_token TEXT,
        last_error TEXT NOT NULL DEFAULT '',
        UNIQUE(message_id, channel, subscription_id, subscription_key)
    )''',
    'CREATE INDEX IF NOT EXISTS idx_push_deliveries_due ON push_deliveries(status, available_at, lease_until)',
    'CREATE INDEX IF NOT EXISTS idx_push_deliveries_expiry ON push_deliveries(expires_at)',
)


def ensure_schema(connection):
    for statement in SCHEMA:
        connection.execute(statement)
    if 'event_id' not in {row[1] for row in connection.execute('PRAGMA table_info(push_deliveries)')}:
        connection.execute('ALTER TABLE push_deliveries ADD COLUMN event_id INTEGER NOT NULL DEFAULT 0')


def connect(database):
    connection = sqlite3.connect(str(database), timeout=5)
    connection.row_factory = sqlite3.Row
    connection.execute('PRAGMA foreign_keys=ON')
    return connection


def subscription_key(channel, subscription):
    fields = ('token',) if channel == 'native' else ('endpoint', 'p256dh', 'auth')
    material = json.dumps([str(subscription[field]) for field in fields], separators=(',', ':'))
    return hashlib.sha256(material.encode()).hexdigest()


def delivery_key(channel, subscription, event_id=0):
    # Preserve existing message identities; reaction events have their own ledger.
    key = subscription_key(channel, subscription)
    return f'{key}:reaction:{event_id}' if event_id else key


def enqueue(connection, message_id, channel, subscription, *, now=None, event_id=0):
    now = time.time() if now is None else now
    connection.execute('''INSERT OR IGNORE INTO push_deliveries
        (message_id, user_id, channel, subscription_id, device_id, subscription_key,
         created_at, available_at, expires_at, event_id)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', (
        message_id, subscription['user_id'], channel, subscription['id'], subscription['device_id'],
        delivery_key(channel, subscription, event_id), now, now, now + TTL_SECONDS, event_id,
    ))


def claim(database, *, limit=8, now=None, lease_seconds=None, message_id=None, call_alerts=False):
    now = time.time() if now is None else now
    table = 'call_push_deliveries' if call_alerts else 'push_deliveries'
    if lease_seconds is None:
        lease_seconds = CALL_LEASE_SECONDS if call_alerts else LEASE_SECONDS
    scope = '' if message_id is None else 'AND message_id=?'
    params = (now, now, now) if message_id is None else (now, now, now, message_id)
    connection = connect(database)
    try:
        # Idle polling is read-only; do not compete with message commits for a
        # write lock when this process has no work to claim or expire.
        due = connection.execute(f'''SELECT 1 FROM {table}
            WHERE expires_at > ? AND available_at <= ?
              AND (status='pending' OR (status='leased' AND lease_until <= ?))
              {scope} LIMIT 1''', params).fetchone()
        expired = connection.execute(f'SELECT 1 FROM {table} WHERE expires_at <= ? LIMIT 1', (now,)).fetchone()
        if not due and not expired:
            return []
        connection.execute('BEGIN IMMEDIATE')
        # Bound maintenance work to avoid delaying message writes on large queues.
        connection.execute(f'''DELETE FROM {table} WHERE id IN
            (SELECT id FROM {table} WHERE expires_at <= ? LIMIT 256)''', (now,))
        rows = connection.execute(f'''SELECT * FROM {table}
            WHERE expires_at > ? AND available_at <= ?
              AND (status='pending' OR (status='leased' AND lease_until <= ?))
              {scope}
            ORDER BY available_at, id LIMIT ?''', (*params, limit)).fetchall()
        jobs = []
        for row in rows:
            token = uuid.uuid4().hex
            connection.execute(f'''UPDATE {table} SET status='leased', attempts=attempts+1,
                lease_until=?, lease_token=? WHERE id=?''', (now + lease_seconds, token, row['id']))
            jobs.append(dict(row) | {'lease_token': token, 'attempts': row['attempts'] + 1})
        connection.commit()
        return jobs
    finally:
        connection.close()


@dataclass(frozen=True)
class Outcome:
    status: str
    reason: str = ''
    retry_after: float = 0


def provider_failure(error, channel):
    response = getattr(error, 'response', None)
    if response is None:
        response = getattr(error, 'http_response', None)
    status = int(getattr(response, 'status_code', 0) or 0)
    name = type(error).__name__
    if status in {404, 410} or (channel == 'native' and name in {'UnregisteredError', 'NotFoundError'}):
        return Outcome('failed', 'expired')
    if status == 429 or status >= 500 or name in {
        'QuotaExceededError', 'UnavailableError', 'InternalError', 'DeadlineExceededError',
        'ResourceExhaustedError', 'UnknownError',
    }:
        retry_after = 60 if status == 429 or name in {'QuotaExceededError', 'ResourceExhaustedError'} else 0
        try:
            retry_after = max(retry_after, float(getattr(response, 'headers', {}).get('Retry-After', 0)))
        except (TypeError, ValueError):
            pass
        return Outcome('retry', 'provider', min(retry_after, 3600))
    if status in {400, 401, 403} or isinstance(error, ValueError) or name in {
        'InvalidArgumentError', 'SenderIdMismatchError', 'ThirdPartyAuthError',
        'UnauthenticatedError', 'PermissionDeniedError',
    }:
        return Outcome('failed', 'rejected')
    # Unknown transport errors are recoverable, but bounded by attempts and TTL.
    return Outcome('retry', 'network')


def finish(database, job, outcome, *, now=None):
    now = time.time() if now is None else now
    table = 'call_push_deliveries' if 'alert_id' in job else 'push_deliveries'
    status = outcome.status
    delay = 0
    if status == 'retry':
        status = 'pending' if job['attempts'] < MAX_ATTEMPTS and now < job['expires_at'] else 'failed'
        delay = max(outcome.retry_after, min(900, 2 ** min(job['attempts'], 10)) * random.uniform(.8, 1.2))
    connection = connect(database)
    try:
        connection.execute(f'''UPDATE {table} SET status=?, available_at=?, lease_until=0,
            lease_token=NULL, last_error=? WHERE id=? AND status='leased' AND lease_token=?''',
            (status, now + delay, outcome.reason, job['id'], job['lease_token']))
        connection.commit()
    finally:
        connection.close()


class DurablePushQueue:
    def __init__(self, database, deliver, *, workers=8, call_alerts=False):
        self.database = str(database)
        self.deliver = deliver
        self.workers = workers
        self.call_alerts = call_alerts
        self.wake = threading.Event()
        self.stopping = threading.Event()
        self.thread = None
        self.lock = threading.Lock()

    def start(self, *, wake=True):
        with self.lock:
            if self.thread is None or not self.thread.is_alive():
                self.thread = threading.Thread(target=self.run, name='takt-push-outbox', daemon=True)
                self.thread.start()
        if wake:
            self.wake.set()

    def run(self):
        active = {}
        renewed_at = 0
        table = 'call_push_deliveries' if self.call_alerts else 'push_deliveries'
        lease = CALL_LEASE_SECONDS if self.call_alerts else LEASE_SECONDS
        with ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix='takt-push') as pool:
            while not self.stopping.is_set():
                self.wake.clear()
                try:
                    for future, job in list(active.items()):
                        if not future.done():
                            continue
                        try:
                            outcome = future.result()
                        except Exception:
                            outcome = Outcome('retry', 'worker')
                        finish(self.database, job, outcome)
                        del active[future]
                    now = time.time()
                    if active and now - renewed_at >= min(10, lease / 3):
                        connection = connect(self.database)
                        try:
                            connection.executemany(f'''UPDATE {table} SET lease_until=?
                                WHERE id=? AND status='leased' AND lease_token=?''',
                                [(now + lease, job['id'], job['lease_token']) for job in active.values()])
                            connection.commit()
                        finally:
                            connection.close()
                        renewed_at = now
                    free = self.workers - len(active)
                    if free:
                        for job in claim(self.database, limit=free, call_alerts=self.call_alerts):
                            future = pool.submit(self.deliver, job)
                            active[future] = job
                            future.add_done_callback(lambda _: self.wake.set())
                except Exception as error:
                    # Never log message text, endpoint, token or provider response.
                    logging.getLogger(__name__).warning('Push outbox worker: %s', type(error).__name__)
                self.wake.wait(.5 if active else 1)

    def stop(self):
        self.stopping.set()
        self.wake.set()
        if self.thread:
            self.thread.join(10)


_queues = {}
_queues_lock = threading.Lock()


def start(database, deliver, *, wake=True, call_alerts=False):
    # Per-PID ownership avoids inheriting live executors from Gunicorn preload.
    key = (os.getpid(), str(database), call_alerts)
    with _queues_lock:
        worker = _queues.get(key)
        if worker is None:
            worker = _queues[key] = DurablePushQueue(database, deliver, call_alerts=call_alerts)
    worker.start(wake=wake)
    return worker
