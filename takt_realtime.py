"""Wake local long polls after commit; periodic reads cover other processes."""
from contextlib import contextmanager
import sqlite3
import threading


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
