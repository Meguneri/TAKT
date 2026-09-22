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
    if sys.platform != 'linux' or importlib.util.find_spec('gevent') is None:
        pytest.skip('gevent is required by the Linux server image')
    result = subprocess.run([sys.executable, str(Path(__file__).with_name('runtime_gevent_probe.py')), str(tmp_path)],
                            capture_output=True, text=True, timeout=25)
    assert result.returncode == 0, result.stdout + result.stderr


def test_gevent_probe_bounds_only_its_initial_server_readiness_retry():
    source = Path(__file__).with_name('runtime_gevent_probe.py').read_text(encoding='utf-8')
    assert 'for startup_attempt in range(80):' in source
    assert 'except (ConnectionResetError, URLError):' in source
    assert 'if startup_attempt == 79:' in source
    assert source.count('gevent.sleep(.2)') == 2
    retry_body, remainder = source.split('def request(path):', 1)
    assert "urlopen(base + '/api/session'" in retry_body
    assert "urlopen(Request(base + '/api/auth/demo'" not in retry_body
    assert "urlopen(Request(base + '/api/auth/demo'" in remainder
    assert "def request(path):" in source
    request_body = remainder.split("cursor = request", 1)[0]
    assert 'startup_attempt' not in request_body
