"""Wake local long polls after commit; periodic reads cover other processes."""
from contextlib import contextmanager
import sqlite3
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
