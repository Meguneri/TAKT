#!/usr/bin/env python3
"""Run the Swift contract only against a fresh local Flask database."""
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

root = Path(__file__).resolve().parents[1]
os.chdir(root)
checks = Path(os.environ.get('TAKT_TEST_OUTPUT', root / '.test-tmp')).resolve()
checks.mkdir(exist_ok=True)
binary = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / 'macOS/.build/debug/TaktContract'
if not binary.is_file():
    raise SystemExit('Build the debug TaktContract product first')
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    port = listener.getsockname()[1]
target = Path(tempfile.mkdtemp(prefix='swift-api-', dir=checks))
env = {key: val for key, val in os.environ.items() if not key.startswith(('TAKT_', 'GOOGLE_', 'OPENAI_'))}
env.update(TAKT_AUDIT_FIXTURE=str(target), TAKT_DATABASE=str(target / 'audit.sqlite3'),
           TAKT_UPLOAD_FOLDER=str(target / 'uploads'), TAKT_BACKUP_FOLDER=str(target / 'backups'),
           TAKT_ADMIN_IDS='1', TAKT_DEMO_MODE='1', TAKT_PRODUCTION='0', TAKT_COOKIE_SECURE='0', TAKT_BREACH_CHECK='0',
           TAKT_FEEDS_ENABLED='0', TAKT_FEEDS_POLLING_ENABLED='0', TAKT_HOST='127.0.0.1', PORT=str(port))
print('Swift API fixture', target, flush=True)
with (target / 'server.log').open('wb') as log, subprocess.Popen(
        [sys.executable, 'scripts/run-audit-server.py'], env=env, stdin=subprocess.PIPE, stdout=log, stderr=log) as server:
    try:
        for attempt in range(150):
            if server.poll() is not None:
                raise RuntimeError('Fixture failed to start')
            try:
                with urlopen(f'http://127.0.0.1:{port}/api/version',timeout=2) as ready:
                    if ready.status == 200:
                        break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError('Fixture server')
        result = subprocess.run([str(binary), str(port)], timeout=160, env=env)
        raise SystemExit(result.returncode)
    finally:
        server.stdin.close()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.terminate()
