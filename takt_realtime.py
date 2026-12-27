"""Wake local long polls after commit; periodic reads cover other processes."""
from contextlib import contextmanager
import os
import sqlite3
import sys
import threading


# The cursor space is shared across users. A gap in row ids is perfectly
# ordinary, so remember the actual replay boundary for each recipient.
# Trim only replay data, never canonical messages or pending reaction jobs.
# The extra rows in pre-upgrade databases drain in bounded transactions.
RETENTION_SCHEMA = """
CREATE TABLE IF NOT EXISTS realtime_offsets (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    deleted_through INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_push_deliveries_reaction_event ON push_deliveries(event_id)
    WHERE event_id > 0 AND status IN ('pending', 'leased');
CREATE TRIGGER IF NOT EXISTS realtime_count_events AFTER INSERT ON realtime_events
BEGIN
    INSERT INTO realtime_offsets(user_id, pending) VALUES(NEW.user_id, 1)
    ON CONFLICT(user_id) DO UPDATE SET pending = (pending + 1) % 128;
END;
CREATE TRIGGER IF NOT EXISTS realtime_trim_events AFTER UPDATE OF pending ON realtime_offsets
WHEN NEW.pending = 0
BEGIN
    UPDATE realtime_offsets SET deleted_through = MAX(deleted_through, COALESCE((
        SELECT id FROM realtime_events WHERE user_id = NEW.user_id
        ORDER BY id DESC LIMIT 1 OFFSET 2048
    ), 0)) WHERE user_id = NEW.user_id;
    DELETE FROM realtime_events WHERE id IN (
        SELECT e.id FROM realtime_events e
        WHERE e.user_id = NEW.user_id
          AND e.id <= (SELECT deleted_through FROM realtime_offsets WHERE user_id = NEW.user_id)
          AND NOT EXISTS (
              SELECT 1 FROM push_deliveries p WHERE p.event_id = e.id AND p.event_id > 0
              AND p.status IN ('pending', 'leased') AND p.expires_at > CAST(strftime('%s','now') AS INTEGER)
          )
        ORDER BY e.id LIMIT 512
    );
END;
"""


class RealtimeWorker:
    """A single gevent worker can reuse an idle connection between requests.

    There is never a shared *active* connection, and no pool for threaded
    servers, a different process, migrations or arbitrary API handlers.
    """
    routes = frozenset({'api_events', 'api_delivery', 'api_send_message', 'api_state', 'api_messages'})

    @classmethod
    def detect(cls):
        monkey = sys.modules.get('gevent.monkey')
        return cls() if monkey and monkey.is_module_patched('socket') else None

    def __init__(self):
        self.owner = (os.getpid(), threading.get_native_id())
        self.idle = None
        self.pending = {}

    def local(self):
        return self.owner == (os.getpid(), threading.get_native_id())

    def take(self, filename):
        # A replaced database must never serve a request from the previous file.
        info = os.stat(filename)
        key = (filename, info.st_dev, info.st_ino)
        idle, self.idle = self.idle, None
        if idle:
            old, connection = idle
            if old == key:
                return key, connection
            connection.close()
        return key, None

    def release(self, key, connection):
        if self.idle is not None:
            connection.close()
            return
        connection.rollback()  # also forget uncommitted event wakeups
        self.idle = (key, connection)

    def close(self):
        if self.idle:
            self.idle[1].close()
            self.idle = None

    def batch(self, operation, item, write, *, weight=1):
        """Coalesce independent counters or receipts, never message sends.

        All waiters receive their own result and only after the writer commits.
        A failed/aborted writer fails the entire group rather than admitting
        an uncounted request or reporting a receipt that did not persist.
        """
        import gevent
        from gevent.event import AsyncResult

        batch = self.pending.get(operation)
        if batch and batch[0] + weight <= 128:
            answer = AsyncResult()
            jobs = batch[1]
            jobs.append((item, answer))
            self.pending[operation] = (batch[0] + weight, jobs)
            return answer.get()
        jobs = [(item, None)]
        self.pending[operation] = (weight, jobs)
        try:
            # No transaction or SQLite writer lock is held during this yield.
            gevent.sleep(.002)
            if self.pending.get(operation, (0, None))[1] is jobs:
                del self.pending[operation]
            decisions = write([params for params, _ in jobs])
            if len(decisions) != len(jobs):
                raise RuntimeError('Incomplete realtime batch')
        except BaseException:
            if self.pending.get(operation, (0, None))[1] is jobs:
                del self.pending[operation]
            for _, answer in jobs[1:]:
                answer.set_exception(RuntimeError('Realtime batch failed'))
            raise
        for (_, answer), decision in zip(jobs[1:], decisions[1:]):
            answer.set(decision)
        return decisions[0]


class EventWakeups:
    def __init__(self):
        self.lock = threading.Lock()
        self.waiters: dict[int, set[threading.Event]] = {}

    @contextmanager
    def subscribe(self, user_id):
        event = threading.Event()
        with self.lock:
            self.waiters.setdefault(user_id, set()).add(event)
        try:
            yield event
        finally:
            with self.lock:
                self.waiters[user_id].discard(event)
                if not self.waiters[user_id]:
                    self.waiters.pop(user_id)

    def notify(self, users):
        with self.lock:
            for user_id in users:
                for event in self.waiters.get(user_id, ()):
                    event.set()


class RealtimeConnection(sqlite3.Connection):
    def watch_events(self, wakeups):
        self.wakeups = wakeups
        self.event_users = set()
        self.create_function('takt_event_user', 1, lambda user: self.event_users.add(int(user)))
        self.execute('''CREATE TEMP TRIGGER takt_realtime_wakeup AFTER INSERT ON realtime_events
            BEGIN SELECT takt_event_user(NEW.user_id); END''')

    def commit(self):
        super().commit()
        if getattr(self, 'event_users', None):
            users, self.event_users = self.event_users, set()
            self.wakeups.notify(users)

    def rollback(self):
        super().rollback()
        if hasattr(self, 'event_users'):
            self.event_users.clear()
