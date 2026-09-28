#!/usr/bin/env python3
"""Restore an existing backup into a new private directory; retain every artifact."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import uuid
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import takt_maintenance as maintenance

parser = argparse.ArgumentParser()
parser.add_argument('--archive', type=Path, required=True)
parser.add_argument('--output-parent', type=Path, required=True)
args = parser.parse_args()
args.output_parent.mkdir(parents=True, exist_ok=True, mode=0o700)
root = Path(tempfile.mkdtemp(prefix='restore-drill-', dir=args.output_parent))
(root / 'temporary').mkdir(mode=0o700)

# Maintenance normally cleans its temporary snapshots. This audit retains them
# too: no recursive deletion, and no operation against the running database.
class RetainedTemporaryDirectory:
    def __init__(self, *_, **kwargs):
        self.name = tempfile.mkdtemp(prefix=kwargs.get('prefix', 'audit-'), dir=root / 'temporary')
    def __enter__(self):
        return self.name
    def __exit__(self, *_):
        pass

def retain_directory(path, *_, **kwargs):
    path = Path(path).resolve()
    if root not in path.parents:
        raise RuntimeError('Refusing to touch a directory outside this drill')
    if path.exists():
        path.rename(path.with_name(path.name + '.retained-' + uuid.uuid4().hex[:8]))

maintenance.tempfile.TemporaryDirectory = RetainedTemporaryDirectory
maintenance.shutil.rmtree = retain_directory
started = time.perf_counter()
verification = maintenance.verify_backup(args.archive)
verified_at = time.perf_counter()
restored = maintenance.restore_backup(args.archive, root / 'takt.sqlite3', root / 'uploads', confirm_app_stopped=True)
restored_at = time.perf_counter()
with zipfile.ZipFile(args.archive) as archive:
    manifest = json.loads(archive.read(maintenance.MANIFEST_ARCHIVE_PATH))
assert maintenance.sha256_file(root / 'takt.sqlite3') == manifest['database']['sha256']
for entry in manifest['uploads']:
    relative = entry['path'].removeprefix(maintenance.UPLOADS_ARCHIVE_PREFIX)
    assert maintenance.sha256_file(root / 'uploads' / relative) == entry['sha256']
with sqlite3.connect(f'file:{root / "takt.sqlite3"}?mode=ro', uri=True) as db:
    counts = {table: db.execute(f'SELECT count(*) FROM {table}').fetchone()[0] for table in ['users', 'messages', 'attachments', 'chat_members']}
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert not db.execute('PRAGMA foreign_key_check').fetchall()
checked_at = time.perf_counter()
os.environ.update(TAKT_DATABASE=str(root / 'takt.sqlite3'), TAKT_UPLOAD_FOLDER=str(root / 'uploads'),
                  TAKT_BACKUP_FOLDER=str(root / 'backups'), TAKT_PRODUCTION='0', TAKT_DEMO_MODE='0')
import app
assert app.app.test_client().get('/api/version').status_code == 200
report = {'archive': str(args.archive), 'restored_to': str(root), 'database_sha256_matches': True,
          'all_upload_hashes_match': True, 'upload_count': verification['upload_count'], 'counts': counts,
          'integrity': 'ok', 'foreign_keys': 'ok', 'application_boot': 'ok',
          'verify_seconds': round(verified_at-started,3), 'restore_seconds': round(restored_at-verified_at,3),
          'comparison_seconds': round(checked_at-restored_at,3), 'total_seconds': round(time.perf_counter()-started,3)}
(root / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
print(json.dumps(report, ensure_ascii=False))
