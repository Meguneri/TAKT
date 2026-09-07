import sqlite3
import importlib.util
import subprocess
import sys
from pathlib import Path
import pytest
from takt_realtime import EventWakeups, RealtimeConnection


def test_event_waiters_wake_only_recipients_after_commit_and_release_connections(tmp_path):
    wakeups = EventWakeups()
    connection = sqlite3.connect(tmp_path / 'events.db', factory=RealtimeConnection)
    connection.execute('CREATE TABLE realtime_events(user_id INTEGER)')
    connection.watch_events(wakeups)
    with wakeups.subscribe(1) as first, wakeups.subscribe(2) as second:
        connection.execute('INSERT INTO realtime_events VALUES(1)')
        assert not first.is_set()
        connection.commit()
        assert first.is_set()
        assert not second.is_set()
        connection.execute('INSERT INTO realtime_events VALUES(2)')
        connection.rollback()
        connection.commit()
        assert not second.is_set()
    assert not wakeups.waiters
    connection.close()


def test_gevent_long_polls_do_not_starve_interactive_requests_or_previews(tmp_path):
    if importlib.util.find_spec('gevent') is None:
        pytest.skip('gevent is required by the Linux server image')
    result = subprocess.run([sys.executable, str(Path(__file__).with_name('runtime_gevent_probe.py')), str(tmp_path)],
                            capture_output=True, text=True, timeout=25)
    assert result.returncode == 0, result.stdout + result.stderr
