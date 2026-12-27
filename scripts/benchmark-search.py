"""Measure SQLite search on a fresh, synthetic history with the Flask test client."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import statistics
import sys
import tempfile
import time


def isolated_app(directory):
    for key in tuple(os.environ):
        if key.startswith('TAKT_'):
            os.environ.pop(key)
    os.environ.update(TAKT_HOST='127.0.0.1', TAKT_DATABASE=str(directory / 'fixture.sqlite3'),
                      TAKT_UPLOAD_FOLDER=str(directory / 'uploads'), TAKT_BACKUP_FOLDER=str(directory / 'backups'),
                      TAKT_PRODUCTION='0', TAKT_FEEDS_ENABLED='0', TAKT_FEEDS_POLLING_ENABLED='0',
                      TAKT_DEMO_MODE='1', TAKT_BREACH_CHECK='0', TAKT_COOKIE_SECURE='0')
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app import app
    assert Path(app.config['DATABASE']).parent == directory
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--messages', type=int, default=100_000)
    parser.add_argument('--samples', type=int, default=3)
    args = parser.parse_args()
    if args.messages < 1000 or args.samples < 1:
        parser.error('Use at least 1000 messages and one sample')
    directory = Path(tempfile.mkdtemp(prefix='takt-search-'))
    app = isolated_app(directory)
    import takt_search
    client = app.test_client()
    assert client.post('/api/auth/demo').status_code == 200
    user = client.get('/api/state').get_json()['current_user']['id']
    report = {'messages': args.messages, 'environment': 'local Flask test client, no network',
              'sqlite': sqlite3.sqlite_version, 'queries': []}
    db = sqlite3.connect(app.config['DATABASE'])
    with db:
        db.executemany("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,?,?,'2026-09-28')",
                       ((user, 'редчайшиймаяк' if i == 0 else f'Рабочая запись {i}: договор и встреча')
                        for i in range(args.messages)))
    last_id = db.execute('SELECT max(id) FROM messages').fetchone()[0]
    for phase in ['cold', 'warm']:
        if phase == 'warm':
            started = time.perf_counter()
            with db:
                db.execute('BEGIN IMMEDIATE')
                while takt_search.refresh(db, 1000):
                    pass
            report['backfill_seconds'] = round(time.perf_counter() - started, 4)
        report[phase + '_dirty'] = db.execute('SELECT count(*) FROM message_search_dirty').fetchone()[0]
        for query, expected, before in [('редчайшиймаяк', 1, 0), ('несуществующиймаркер', 0, 0),
                                        ('я', 30, 0), ('договор', 30, 0), ('договор', 30, last_id - 29)]:
            timings = []
            for _ in range(args.samples):
                started = time.perf_counter()
                response = client.get('/api/search', query_string={'q': query, 'chat_id': 1, 'before': before})
                timings.append(round(1000 * (time.perf_counter() - started), 2))
                assert response.status_code == 200
                data = response.get_json()
                ids = [item['id'] for item in data['results']]
                assert len(ids) == expected
                if expected < 30:
                    assert data['next_before'] is None
                    if expected == 1:
                        assert ids == [last_id - args.messages + 1]
                else:
                    end = before or last_id + 1
                    assert ids == list(range(end - 1, end - 31, -1))
                    assert data['next_before'] == ids[-1]
            report['queries'].append({'phase': phase, 'query': query, 'page': 2 if before else 1, 'results': expected,
                                      'milliseconds': timings, 'median_ms': statistics.median(timings)})
    assert db.execute('PRAGMA quick_check').fetchone()[0] == 'ok'
    assert not db.execute('PRAGMA foreign_key_check').fetchone()
    db.close()
    report['fixture'] = str(directory)
    (directory / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
