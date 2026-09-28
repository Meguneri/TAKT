"""Reproducible isolated 100k-message cold/warm search benchmark (no production data)."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import time

root = Path(__file__).resolve().parent.parent
output = root / 'output' / 'ui-audit' / f'search-benchmark-{time.time_ns()}'
output.mkdir(parents=True)
os.environ.update(TAKT_DATABASE=str(output / 'audit.sqlite3'), TAKT_UPLOAD_FOLDER=str(output / 'uploads'),
                  TAKT_BACKUP_FOLDER=str(output / 'backups'), TAKT_DEMO_MODE='1', TAKT_PRODUCTION='0', TAKT_COOKIE_SECURE='0')
sys.path.insert(0, str(root))
from app import app
import takt_search

client = app.test_client()
assert client.post('/api/auth/demo').status_code == 200
user = client.get('/api/state').get_json()['current_user']['id']
with sqlite3.connect(output / 'audit.sqlite3') as db:
    db.executemany("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,?,?,'2026-09-28')",
                   ((user, 'редчайшиймаяк' if i == 0 else f'Рабочая запись {i}: договор и встреча') for i in range(100000)))
report = {'messages': 100000, 'environment': 'local Flask test client; excludes network latency', 'queries': []}
for phase in ['cold', 'warm']:
    if phase == 'warm':
        started = time.perf_counter()
        with sqlite3.connect(output / 'audit.sqlite3') as db:
            db.execute('BEGIN IMMEDIATE')
            while takt_search.refresh(db, 1000):
                pass
        report['backfill_seconds'] = round(time.perf_counter() - started, 4)
    for query, expected in [('редчайшиймаяк', 1), ('несуществующиймаркер', 0), ('я', 30)]:
        started = time.perf_counter()
        response = client.get('/api/search', query_string={'q': query, 'chat_id': 1})
        assert response.status_code == 200
        data = response.get_json()
        assert len(data['results']) == expected
        if expected < 30:
            assert data['next_before'] is None
        report['queries'].append({'phase': phase, 'query': query, 'requests': 1, 'results': expected,
                                  'elapsed_seconds': round(time.perf_counter() - started, 4), 'complete': data['next_before'] is None})
(output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
print(json.dumps(report, ensure_ascii=False))
print(output)
