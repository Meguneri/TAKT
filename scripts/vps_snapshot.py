"""One verified conversation snapshot on a constrained Takt volume.

Run inside the application container as its unprivileged user. The transition
through a split snapshot never rewrites a previous archive. Only generated,
individually identified files inside backups/ participate in rotation.
"""
from __future__ import annotations

from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import time
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

import takt_backup as backup
from takt_backup import require

MIB = 1024**2
RESERVE = 4096 * MIB
PREPARE_RESERVE = 512 * MIB
JOURNAL = '.takt-single-v1'
STAMP = r'[0-9]{8}T[0-9]{6}Z'
DEPLOY = rf'pre-deploy-[0-9a-f]{{7,40}}(?:-release-[a-zA-Z0-9_-]+)?-{STAMP}'
DAILY = rf'daily-{STAMP}-[a-f0-9]{{8}}'
FULL = re.compile(rf'(?:{DEPLOY}|{DAILY}|takt-single-{STAMP}-[a-f0-9]{{12}})\.takt-backup\.zip')
SPLIT = re.compile(rf'{DEPLOY}\.takt-backup\.parts')
BRIDGE = re.compile(rf'bridge-v47-{STAMP}-[a-f0-9]{{12}}\.takt-backup\.parts')
SNAP = re.compile(rf'pre-migration-v([0-9]+)-to-v([0-9]+)-{STAMP}-[a-f0-9]{{8}}\.sqlite3')
PARTS = ('delta.bin', 'SHA256SUMS', 'RESTORE.txt', 'parent.zip')


def status(step):
    """Overridden by the command-line wrapper. Only fixed stage names are logged."""


def available(path):
    fs = os.statvfs(path)
    return fs.f_bavail * fs.f_frsize


def synced(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def fingerprint(path, device, directory=False):
    info = path.lstat()
    expected_type = stat.S_ISDIR if directory else stat.S_ISREG
    require(expected_type(info.st_mode) and info.st_dev == device
            and info.st_uid == os.geteuid() and not info.st_mode & 0o022, 'unsafe_backup_entry')
    return (*backup.fingerprint(info), info.st_nlink, info.st_blocks, info.st_mode)


def active_schema(data):
    database = backup.real_path(data / 'takt.sqlite3')
    require(database.stat().st_dev == data.stat().st_dev and database.stat().st_nlink == 1, 'unsafe_database')
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=10)) as app:
        return app.execute('PRAGMA user_version').fetchone()[0]


def inspect_store(folder, schema):
    """Identify generated points and their hard links. Never infer age from mtime alone."""
    dev = folder.lstat().st_dev
    kinds, files, dates, links = {}, {}, {}, Counter()
    unknown = 0
    for path in sorted(folder.iterdir()):
        name = path.name
        if name == JOURNAL:
            fingerprint(path, dev, True)
            continue
        migration = SNAP.fullmatch(name)
        if FULL.fullmatch(name):
            kind = 'full'
        elif SPLIT.fullmatch(name):
            kind = 'split'
        elif BRIDGE.fullmatch(name):
            kind = 'bridge'
        elif migration and int(migration[1]) < int(migration[2]) <= schema:
            kind = 'database'
        else:
            require(not name.endswith(('.takt-backup.zip', '.takt-backup.parts')), 'unrecognized_archive')
            require(migration is None, 'unrecognized_schema_copy')
            unknown += 1
            continue
        kinds[name] = kind
        split = kind in ('split', 'bridge')
        if split:
            files[name] = fingerprint(path, dev, True)
            require({p.name for p in path.iterdir()} == set(PARTS), 'unexpected_split_files')
        for child in ([path / member for member in PARTS] if split else [path]):
            stamp = fingerprint(child, dev)
            files[child.relative_to(folder).as_posix()] = stamp
            links[stamp[:2]] += 1
            require(stamp[2] > 0, 'empty_backup_entry')
            if child.name != 'parent.zip' and kind != 'full':
                require(stamp[5] == 1, 'unsafe_link')
        if kind == 'full':
            with ZipFile(path) as archive:
                _, version, dates[name] = backup.validated_manifest(archive, backup.MAX_EXPANDED)
                require(0 < version <= schema, 'newer_archive')
        elif split:
            backup.split_metadata(path)
        else:
            require(not any(os.path.lexists(str(path) + ext) for ext in ('-wal', '-journal', '-shm')),
                    'database_sidecar')
            with closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
                require(db.execute('PRAGMA user_version').fetchone() == (int(migration[1]),)
                        and db.execute("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN "
                                       "('messages','users')").fetchone() == (2,), 'unrecognized_database')
    full_ids = {files[name][:2] for name in dates}
    require(len(full_ids) == len(dates), 'duplicate_full_archive')
    for name, stamp in files.items():
        if stat.S_ISDIR(stamp[-1]):
            continue
        require(stamp[5] == links[stamp[:2]], 'external_hardlink')
        if name.endswith('/parent.zip'):
            require(stamp[:2] in full_ids, 'unknown_parent')
    return dict(points=kinds, files=files, dates=dates, unknown=unknown)


def token_for(snapshot):
    return hashlib.sha256(json.dumps(snapshot, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def decision(folder, identity, store, pin, staged, singles):
    # Preserve the wire format of the existing prepare command.
    device, inode = folder.stat().st_dev, folder.stat().st_ino
    return token_for([device, inode, identity[0], store, pin, identity, staged, singles,
                      'one-conversation-backup-v1'])


def check_ticket(expected, report, store):
    require(report['database_user_version'] == expected['schema']
            and report['upload_count'] == expected['upload_count']
            and report['created_at'] == expected['created_at']
            and store['unknown'] == expected['unknown'], 'different_snapshot')


def check_witness(expected, folder, identity, current, original):
    # Recreate the exact original decision, even after an interrupted restore.
    # Before publication only a prefix of the approved independent archives
    # can be missing, after their space was released for the restore.
    saved, singles = original['store'], original['singles']
    require(decision(folder, identity, saved, expected['sha256'], {}, singles) == expected['plan'],
            'plan_changed')
    kinds = Counter(k for k in saved['points'].values() if k != 'bridge')
    require(dict(kinds) == expected['planned'] and len(singles) == expected['pending_full'],
            'different_selection')
    missing = set(saved['points']) - set(current['points'])
    require(missing == set(singles[:len(missing)]), 'unexpected_removal')
    # Embedded tuples become lists when the journal is read back.
    remaining = {key: {k:v for k,v in saved[key].items() if k not in missing}
                 for key in ('points','files','dates')}
    require(token_for(dict(remaining, unknown=saved['unknown'])) == token_for(current), 'store_changed')
    return singles[len(missing):]


@contextmanager
def locked(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as busy:
            raise backup.InvalidBackup('backup_busy') from busy
        yield
    finally:
        os.close(fd)


def remove_independent(folder, store, name):
    # Early reclaim can only touch one non-linked, standalone old archive.
    require(FULL.fullmatch(name) and store['points'][name] == 'full', 'not_independent')
    expected = store['files'][name]
    require(expected[5] == 1 and fingerprint(folder/name, folder.stat().st_dev) == expected,
            'changed_target')
    (folder/name).unlink()
    synced(folder)


def free_after(store, singles):
    return sum(store['files'][name][6] * 512 for name in singles)


def capacity(report, store, singles):
    # Repack the private trial restore in place, releasing each temporary file
    # once it has passed a second checksum. Keep the old split intact throughout.
    count = report['upload_count']
    larger = report['database_bytes'] + report['upload_bytes']
    spare = 128 * MIB + 16384 * count + larger // 100
    needed = RESERVE + larger + spare + max(report['database_bytes'], report['largest'])
    return needed, free_after(store, singles)


def stamp():
    return datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + secrets.token_hex(6)


def validate_age(report, schema):
    created = datetime.fromisoformat(report['created_at'])
    require(-60 <= time.time() - created.timestamp() <= 86400, 'snapshot_expired')
    require(report['database_user_version'] == schema, 'snapshot_schema')


def verify_point(path, folder, schema, pin=None, restore=False):
    report = backup.inspect_backup(path, scratch=folder, expected=pin, restore=restore,
                                   reserve=RESERVE if restore else PREPARE_RESERVE)
    validate_age(report, schema)
    with path_members(path) as (records, _):
        report['largest'] = max(size for _, size, _ in records)
    return report


@contextmanager
def path_members(path):
    # Called only for a source that has just passed the complete verification.
    if path.is_dir():
        with (path/'parent.zip').open('rb') as parent, (path/'delta.bin').open('rb') as delta:
            with ZipFile(backup.JoinedArchive([parent, delta])) as source:
                records, _, _ = backup.validated_manifest(source, backup.MAX_EXPANDED)
                yield records, source.read('manifest.json')
    else:
        with ZipFile(path) as source:
            records, _, _ = backup.validated_manifest(source, backup.MAX_EXPANDED)
            yield records, source.read('manifest.json')


def regular_member(name):
    # ZipFile.open(str, 'w') sets 0600 without S_IFREG. The standard restore
    # command correctly rejects such entries, even when their digests match.
    member = ZipInfo(name, datetime.now(timezone.utc).timetuple()[:6])
    member.create_system = 3
    member.external_attr = (stat.S_IFREG | 0o600) << 16
    return member


def write_restored(archive, trial, record):
    name, length, digest = record
    path = trial/('takt.sqlite3' if name == 'database.sqlite3' else name)
    info = fingerprint(path, trial.stat().st_dev)
    require(info[5] == 1 and info[2] == length and backup.real_path(path) == path, 'changed_recovery')
    require(available(trial) > RESERVE + length + 4*MIB, 'repack_space')
    h = hashlib.sha256()
    with path.open('rb') as source, archive.open(regular_member(name), 'w', force_zip64=True) as output:
        while chunk := source.read(MIB):
            h.update(chunk)
            output.write(chunk)
    require(h.hexdigest() == digest and fingerprint(path, trial.stat().st_dev) == info,
            'recovery_readback_mismatch')
    # This is only the new, disposable trial copy, never a live upload.
    path.unlink()


def compact(folder, point, verified):
    """Full trial restore, independent readback, then one ordinary portable ZIP."""
    schema = verified['database_user_version']
    stage = folder / JOURNAL / 'work'
    stage.mkdir(mode=0o700)
    restore = verify_point(point, stage, schema, verified['sha256'], restore=True)
    trial = backup.real_path(Path(restore['recovered']), directory=True)
    require(trial.parent == stage and trial.name.startswith('takt-recovered-'), 'unsafe_trial')
    pending = stage / 'archive.partial'
    with path_members(point) as (records, manifest):
        with backup.private_file(pending) as output:
            with ZipFile(output, 'w', compression=ZIP_STORED, allowZip64=True) as archive:
                archive.writestr(regular_member('manifest.json'), manifest, compress_type=ZIP_DEFLATED)
                for record in records:
                    write_restored(archive, trial, record)
            output.flush()
            os.fsync(output.fileno())
        status("verifying_standalone")
        check = verify_point(pending, stage, schema)
        with path_members(pending) as (final, new_manifest):
            require(records == final and manifest == new_manifest, 'different_archive')
        require(available(folder) > RESERVE, 'repack_space')
        # Only empty, known directories from this restore, deepest first.
        dirs = {trial/'uploads'}
        for name, _, _ in records[1:]:
            dirs.update(p for p in (trial/name).parents if trial in p.parents)
        for directory in sorted(dirs, key=lambda p: len(p.parts), reverse=True):
            directory.rmdir()
        (trial/'verified.json').unlink()
        trial.rmdir()
        synced(stage)
    return pending, check


def sequence(store, point):
    removable = [n for n in store['points'] if n != point.name]
    singles = [n for n in removable if store['points'][n] == 'full' and store['files'][n][5] == 1]
    kinds = Counter(store['points'][n] for n in removable)
    return removable, singles, kinds


def ensure_older(folder, store, report, point):
    # Reject a competing fresh deployment, including newer database-only points.
    as_of = datetime.fromisoformat(report['created_at']).timestamp()
    for name, kind in store['points'].items():
        if name == point.name:
            continue
        require(store['files'][name][3] / 1e9 <= as_of + 2, 'newer_point')
        if kind == 'full':
            require(datetime.fromisoformat(store['dates'][name]).timestamp() <= as_of, 'newer_archive')
        elif kind == 'database':
            day = re.search(STAMP, name)[0]
            dated = datetime.strptime(day, '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc)
            require(dated.timestamp() <= as_of + 2, 'newer_database')
        elif kind in ('bridge', 'split'):
            with path_members(folder/name) as (_, meta):
                details = json.loads(meta)
                require(0 < details['database']['user_version'] <= report['database_user_version'], 'newer_split')
                date = datetime.fromisoformat(details['created_at'].replace('Z', '+00:00'))
                require(date.timestamp() <= as_of, 'newer_point')


def make_bridge(data, folder, store):
    import backup_bridge
    require(bool(store['dates']), 'no_complete_parent')
    parent = max(store['dates'], key=lambda name: (store['dates'][name], store['files'][name][3]))
    linked = [folder/name for name, kind in store['points'].items()
              if kind == 'split' and store['files'][name + '/parent.zip'][:2] == store['files'][parent][:2]]
    if linked:
        pins = {backup.split_metadata(path)[0]['parent.zip'] for path in linked}
        require(len(pins) == 1, 'parent_checksums_disagree')
        expected = pins.pop()
    else:
        expected = backup.tm.sha256_file(folder/parent)
    path = folder/('bridge-v47-' + stamp() + '.takt-backup.parts')
    result = backup_bridge.prepare(data, folder/parent, path, reserve=PREPARE_RESERVE)
    synced(folder)
    require(result['parent_sha256'] == expected, 'parent_checksum_changed')
    return path, result['sha256']


def source_identity(data):
    # Live writes change size and timestamps. A replacement database, a new
    # volume, or a different uploads directory must invalidate the approval.
    entries = [data, data/'uploads', data/'backups', data/'takt.sqlite3']
    identity = []
    for path in entries:
        info = backup.real_path(path, directory=path != entries[-1]).stat()
        require(info.st_dev == data.stat().st_dev, 'volume_changed')
        identity.append([info.st_dev, info.st_ino])
    return [active_schema(data), identity]


def write_proof(path, record):
    # Exclusive private file. A torn proof cannot authorize a deletion.
    with backup.private_file(path) as output:
        output.write(json.dumps(record, sort_keys=True, separators=(',', ':')).encode('ascii'))
        output.flush()
        os.fsync(output.fileno())
    synced(path.parent)


def read_proof(path):
    stamp = fingerprint(path, path.parent.stat().st_dev)
    require(stamp[5] == 1 and 0 < stamp[2] <= 128 * 1024 and not stamp[-1] & 0o077, 'unsafe_journal')
    return json.loads(backup.real_path(path).read_bytes())


def inspect_stage(work, point):
    """Only enumerate the exact restore namespace created by this program."""
    device = point.stat().st_dev
    known = {'.': fingerprint(work, device, True)}
    with path_members(point) as (records, _):
        files = {'takt.sqlite3', 'verified.json'} | {name for name, _, _ in records[1:]}
    parents = {p.as_posix() for name in files for p in Path(name).parents} | {'uploads'}
    for item in work.iterdir():
        if item.name == 'archive.partial':
            known[item.name] = fingerprint(item, device)
        else:
            require(re.fullmatch(r'takt-recovered-[a-z0-9_]{8}', item.name), 'unknown_stage')
            known[item.name] = fingerprint(item, device, True)
            for p in item.rglob('*'):
                rel = p.relative_to(item).as_posix()
                require(rel in files or rel in parents, 'unknown_trial_file')
                known[p.relative_to(work).as_posix()] = fingerprint(p, device, rel in parents)
    require(all(s[5] == 1 or stat.S_ISDIR(s[-1]) for s in known.values()), 'linked_stage')
    return known


def discard_stage(work, stamps):
    for name in sorted(stamps, key=lambda s: len(Path(s).parts), reverse=True):
        expected = stamps[name]
        path = work/name
        if stat.S_ISDIR(expected[-1]):
            require(fingerprint(path, expected[0], True)[:2] == expected[:2], 'changed_stage')
            path.rmdir()
        else:
            require(fingerprint(path, expected[0]) == expected, 'changed_stage')
            path.unlink()


def retire(folder, store):
    # A restart may see only some of the already approved entries. Never add
    # candidates by globbing, and never follow paths supplied by the journal.
    dev = folder.stat().st_dev
    remaining = []
    for name, role in store['points'].items():
        rule = {'full': FULL, 'database': SNAP, 'split': SPLIT, 'bridge': BRIDGE}.get(role)
        require(rule and rule.fullmatch(name), 'invalid_journal_scope')
        path = folder/name
        if not os.path.lexists(path):
            continue
        if role in ('bridge', 'split'):
            require(list(fingerprint(path, dev, True)[:2]) == store['files'][name][:2], 'changed_split')
            require({p.name for p in path.iterdir()} <= set(PARTS), 'foreign_split_entry')
            entries = [path/part for part in PARTS if os.path.lexists(path/part)]
        else:
            entries = [path]
        for child in entries:
            before = store['files'][child.relative_to(folder).as_posix()]
            now = fingerprint(child, dev)
            require(list(now[:4]) == before[:4] and now[5] <= before[5], 'changed_approved_file')
            remaining.append((child, now))
    # Never unlink the last name of an unknown hard link set.
    multiplicity = Counter(info[:2] for _, info in remaining)
    require(all(info[5] == multiplicity[info[:2]] for _, info in remaining), 'linked_elsewhere')
    for path, expected in remaining:
        if path.parent != folder:
            before = store['files'][path.parent.name]
            require(fingerprint(path.parent, dev, True)[:2] == tuple(before[:2]), 'changed_parent')
        require(fingerprint(path, dev)[:4] == expected[:4], 'changed_approved_file')
        path.unlink()
    for name, role in store['points'].items():
        if role in ('bridge', 'split') and os.path.lexists(folder/name):
            require(fingerprint(folder/name, dev, True)[:2] == tuple(store['files'][name][:2]), 'changed_parent')
            (folder/name).rmdir()
    synced(folder)


def check_standard_restore(path, folder, proof):
    # Exercise the same verifier as takt-data restore before the last names of
    # the split copies can be retired. /tmp may be a small container tmpfs.
    require(available(folder) > RESERVE + proof['database_bytes'], 'standard_restore_space')
    try:
        result = backup.tm.verify_backup(path, scratch=folder)
    except backup.tm.MaintenanceError:
        raise backup.InvalidBackup('standard_restore_incompatible') from None
    fields = ('database_user_version', 'database_bytes', 'upload_count', 'upload_bytes')
    require(all(result[k] == proof[k] for k in fields), 'standard_restore_mismatch')


def finish(data, identity, ready, action, token, expected=None):
    folder = data/'backups'
    journal = folder/JOURNAL
    stage = journal/'work'
    pending = stage/'archive.partial'
    require(ready['identity'] == identity and FULL.fullmatch(ready['target'])
            and ready['target'].startswith('takt-single-')
            and ready['target'] not in ready['store']['points'], 'wrong_final_point')
    target = folder/ready['target']
    exists = os.path.lexists(target)
    if os.path.lexists(stage):
        fingerprint(stage, folder.stat().st_dev, True)
        require({p.name for p in stage.iterdir()} <= {pending.name}, 'unexpected_stage')
    linked = os.path.lexists(pending)
    require(exists or linked, 'missing_final')
    if exists and linked:
        require(target.samefile(pending), 'occupied_final_name')
    saved = target if exists else pending
    info = fingerprint(saved, folder.stat().st_dev)
    require(info[5] == int(exists) + int(linked), 'unknown_final_link')
    proof = ready['proof']
    if expected is not None:
        require(ready['plan'] == expected['plan'] and 'approved' in ready, 'plan_changed')
        if os.path.lexists(journal/'approved.json'):
            require(read_proof(journal/'approved.json') == ready['approved'], 'plan_changed')
        check_ticket(expected, proof, ready['store'])
        check_witness(expected, folder, identity, ready['store'], ready['approved'])
    else:
        require('approved' not in ready, 'pinned_run_required')
    verified = verify_point(saved, folder, ready['schema'], proof['sha256'])
    require(verified == proof, 'final_digest')
    if action == 'prepare':
        return dict(resume=True, restored=True, removed=0, plan=ready['plan'], sha256=proof['sha256'],
                    can_compact=True, free_mib=available(folder)//MIB)
    require(token == ready['plan'] and source_identity(data) == identity, 'changed_source')
    status('checking_standard_restore')
    check_standard_restore(saved, folder, proof)
    require(fingerprint(saved, folder.stat().st_dev) == info, 'final_changed')
    if not exists:
        os.link(pending, target, follow_symlinks=False)
        synced(folder)
    if linked:
        pending.unlink()
        synced(stage)
    require(fingerprint(target, folder.stat().st_dev)[:4] == info[:4], 'final_changed')
    status('standalone_verified')
    # A second writer may have created a new recovery point during the
    # readback. Interrupted retirement can leave a subset of approved names.
    known = set(ready['store']['points']) | {target.name, JOURNAL}
    extras = [p.name for p in folder.iterdir() if p.name not in known]
    require(len(extras) == ready['store']['unknown'] and not any(
        name.endswith(('.takt-backup.zip', '.takt-backup.parts')) or SNAP.fullmatch(name)
        for name in extras), 'store_changed')
    require(source_identity(data) == identity, 'changed_active_data')
    retire(folder, ready['store'])
    only = inspect_store(folder, ready['schema'])
    require(only['points'] == {target.name:'full'}, 'unexpected_inventory')
    if stage.exists():
        stage.rmdir()
    (journal/'prepared.json').unlink(missing_ok=True)
    if expected is not None and os.path.lexists(journal/'approved.json'):
        require(read_proof(journal/'approved.json') == ready['approved'], 'plan_changed')
        (journal/'approved.json').unlink()
    (journal/'ready.json').unlink()
    journal.rmdir()
    synced(folder)
    return dict(schema=ready['schema'], removed=ready['removed'], restored=True, sha256=proof['sha256'],
                created_at=proof['created_at'], upload_count=proof['upload_count'],
                database_mib=round(proof['database_bytes']/MIB, 1), upload_mib=round(proof['upload_bytes']/MIB, 1),
                free_mib=available(folder)//MIB, kept=1, unknown=only['unknown'])



def run(data, action, token=None, *, expected=None):
    require(action in ('prepare','apply'), 'unknown_action')
    require((token is None and action == 'prepare') or
            (action == 'apply' and token and backup.CHECKSUM.fullmatch(token)), 'invalid_plan')
    if expected is not None:
        require(expected['schema'] == 47 and expected['can_compact'] is True and not expected['resume']
                and not expected['removed'] and not expected['restored']
                and (action == 'prepare' or token == expected['plan']), 'invalid_approval')
    data = backup.real_path(data, directory=True)
    folder = backup.real_path(data/'backups', directory=True)
    require(folder.stat().st_mode & 0o077 == 0, 'backup_permissions')
    fingerprint(folder, data.stat().st_dev, True)
    with locked(folder):
        schema = active_schema(data)
        require(schema == 47, 'unexpected_schema')
        identity = source_identity(data)
        journal = folder/JOURNAL
        if os.path.lexists(journal):
            fingerprint(journal, folder.stat().st_dev, True)
            require(not journal.stat().st_mode & 0o077, 'unsafe_journal')
            if os.path.lexists(journal/'ready.json'):
                return finish(data, identity, read_proof(journal/'ready.json'), action, token, expected)
        store = inspect_store(folder, schema)
        bridges = [folder/name for name, kind in store['points'].items() if kind == 'bridge']
        require(len(bridges) <= 1, 'multiple_bridges')
        pin = None
        if not bridges:
            require(action == 'prepare' or expected is not None, 'no_bridge')
            require(not journal.exists(), 'incomplete_journal')
            if len(store['points']) == len(store['dates']) == 1:
                name, = store['dates']
                age = time.time() - datetime.fromisoformat(store['dates'][name]).timestamp()
                if name.startswith('takt-single-') and 0 <= age < 86400:
                    report = verify_point(folder/name, folder, schema)
                    if expected is not None:
                        check_ticket(expected, report, store)
                        check_standard_restore(folder/name, folder, report)
                    return dict(kept=1, removed=0, sha256=report['sha256'], schema=schema,
                                already_kept=True, created_at=report['created_at'],
                                upload_count=report['upload_count'], free_mib=available(folder)//MIB)
            require(expected is None, 'no_bridge')
            status("preparing")
            point, pin = make_bridge(data, folder, store)
            require(source_identity(data) == identity, 'changed_active_data')
            journal.mkdir(mode=0o700)
            write_proof(journal/'prepared.json', dict(name=point.name, identity=identity, pin=pin))
            synced(folder)
            store = inspect_store(folder, schema)
        else:
            point = bridges[0]
            require(journal.is_dir(), 'unconfirmed_bridge')
            proof = read_proof(journal/'prepared.json')
            require(proof['identity'] == identity and point.name == proof['name'], 'changed_active_data')
            pin = proof['pin']
        if expected is not None:
            require(pin == expected['sha256'], 'different_snapshot')
        status("verifying")
        report = verify_point(point, folder, schema, pin)
        ensure_older(folder, store, report, point)
        removable, singles, kinds = sequence(store, point)
        work = journal/'work'
        staged = inspect_stage(work, point) if os.path.lexists(work) else {}
        free = available(folder)
        need, _ = capacity(report, store, [])
        recoverable = sum(v[6]*512 for v in staged.values() if stat.S_ISREG(v[-1]))
        singles.sort(key=lambda n: (store['dates'][n], store['files'][n][3]))
        approved = []
        for name in singles:
            if free + recoverable + free_after(store, approved) > need:
                break
            approved.append(name)
        singles = approved
        plan = decision(folder, identity, store, report['sha256'], staged, singles)
        approval_file = journal/'approved.json'
        resuming = os.path.lexists(approval_file)
        require(not resuming or expected is not None, 'pinned_run_required')
        if expected is not None:
            check_ticket(expected, report, store)
            if resuming:
                witness = read_proof(approval_file)
                singles = check_witness(expected, folder, identity, store, witness)
                plan = expected['plan']
            else:
                require(not staged and plan == expected['plan'], 'plan_changed')
                witness = dict(store=store, singles=singles)
                check_witness(expected, folder, identity, store, witness)
        initial_reclaim = free_after(store, singles)
        delta = store['files'][point.name + '/delta.bin'][2]
        response = dict(schema=schema, planned=kinds, pending_full=len(singles),
                        delta_mib=round(delta/MIB, 1),
                        unknown=store['unknown'], free_mib=free//MIB,
                        first_reclaim_mib=initial_reclaim//MIB, trial_need_mib=(need+MIB-1)//MIB,
                        can_compact=free+recoverable+initial_reclaim > need, resume=bool(staged) or resuming,
                        upload_count=report['upload_count'],
                        sha256=report['sha256'], created_at=report['created_at'], removed=0,
                        restored=False, plan=plan)
        if action == 'prepare':
            return response
        require(token == plan, 'plan_changed')
        require(response['can_compact'], 'trial_restore_space')
        require(active_schema(data) == schema and inspect_store(folder, schema) == store, 'changed_source')
        if expected is not None and not resuming:
            require(time.time() - datetime.fromisoformat(report['created_at']).timestamp() < 23 * 3600,
                    'insufficient_time_for_restore')
            write_proof(approval_file, witness)
            check_witness(expected, folder, identity, store, read_proof(approval_file))
        # Keep the verified current split and its parent. No original, installer,
        # key or release directory can be a member of either selection.
        status("verified_releasing_independent_archives")
        if staged:
            require(inspect_stage(work, point) == staged, 'changed_stage')
            discard_stage(work, staged)
        for name in singles:
            if available(folder) > need:
                break
            require(source_identity(data) == identity, 'changed_active_data')
            remove_independent(folder, store, name)
        singles = [name for name in singles if not os.path.lexists(folder/name)]
        require(available(folder) > need, 'actual_trial_space')
        status("trial_restore")
        pending, proof = compact(folder, point, report)
        current = inspect_store(folder, schema)
        remaining = [n for n in removable if n not in singles] + [point.name]
        require(set(current['points']) == set(remaining) and source_identity(data) == identity, 'store_changed')
        require(all(store['files'].get(key) == value for key, value in current['files'].items()
                    ), 'changed_source')
        validate_age(proof, schema)
        ready = dict(target='takt-single-' + stamp() + '.takt-backup.zip', schema=schema, proof=proof,
                     identity=identity, store=current, removed=len(removable), plan=plan)
        if expected is not None:
            ready.update(approved=witness, removed=sum(expected['planned'].values()))
        write_proof(journal/'ready.json', ready)
        return finish(data, identity, read_proof(journal/'ready.json'), 'apply', token, expected)
