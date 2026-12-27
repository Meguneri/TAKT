"""Conservative VPS retention; dry-run by default, exact plan required to delete."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

DAY = 86400


def retained_backups(files, now):
    ordered = sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)
    keep = set(ordered[:3])
    for age in (7 * DAY, 30 * DAY):
        older = next((p for p in ordered if p.stat().st_mtime <= now - age), None)
        if older:
            keep.add(older)
    return keep


def contained(path, parent):
    return not path.is_symlink() and path.resolve().parent == parent.resolve()


def plan(data, releases, current, protected=(), now=None):
    now = time.time() if now is None else now
    candidates = []
    backups = data / 'backups'
    files = [p for p in backups.glob('*.takt-backup.zip') if contained(p, backups) and p.is_file()]
    keep = retained_backups(files, now)
    # Without three complete archives, never prune recovery points.
    if len(keep) >= 3:
        candidates += [(p, 'old-backup') for p in files if p not in keep and p.stat().st_nlink == 1]
    packages = {}
    downloads = data / 'downloads'
    for p in downloads.iterdir():
        m = re.fullmatch(r'Takt-(\d+)\.(\d+)\.(\d+)-(android-universal-release\.apk|windows-x64-setup\.exe(?:\.sig)?|macos-(?:x64|arm64)\.(?:dmg|app\.tar\.gz(?:\.sig)?))', p.name)
        if m and contained(p, downloads) and p.is_file():
            family = m[4].removesuffix('.sig')
            packages.setdefault(family, []).append((tuple(map(int, m.group(1, 2, 3))), p))
    for group in packages.values():
        versions = sorted({v for v, _ in group}, reverse=True)[:2]
        candidates += [(p, 'old-installer') for v, p in group if v not in versions and now - p.stat().st_mtime > DAY]
    dirs = [p for p in releases.iterdir() if contained(p, releases) and p.is_dir()
            and re.fullmatch(r'[0-9a-f]{7,40}(?:-[A-Za-z0-9_-]+)?', p.name)
            and (p / 'docker-compose.vps.yml').is_file()]
    preserved = {current.resolve(), *[p.resolve() for p in sorted(dirs, key=lambda p: p.stat().st_mtime, reverse=True)[:3]]}
    protected = [Path(p).resolve() for p in protected]
    for p in dirs:
        if p.resolve() in preserved or now - p.stat().st_mtime < DAY:
            continue
        if any(p.resolve() == q or p.resolve() in q.parents or q in p.resolve().parents for q in protected):
            continue
        # Unknown state, keys, repos or caches are never presumed disposable.
        unsafe = {'instance', 'uploads', 'node_modules', 'target', '.git', '.ssh', '.cargo', '.gradle', '.env.local'}
        entries = list(p.rglob('*'))
        if any(x.is_symlink() or x.name in unsafe or x.suffix in {'.key', '.p12', '.pem', '.sqlite3'} for x in entries):
            continue
        candidates.append((p, 'old-source-release'))
    result = []
    for p, reason in candidates:
        s = p.stat()
        result.append({'path': str(p), 'reason': reason, 'size': s.st_size, 'mtime_ns': s.st_mtime_ns,
                       'inode': s.st_ino, 'device': s.st_dev})
    return sorted(result, key=lambda x: x['path'])


def digest(records):
    return hashlib.sha256(json.dumps(records, sort_keys=True).encode()).hexdigest()


def apply_plan(records, data, releases):
    # Revalidate every target before the first deletion.
    for item in records:
        p = Path(item['path'])
        parent = releases if item['reason'] == 'old-source-release' else data / ('backups' if item['reason'] == 'old-backup' else 'downloads')
        if not contained(p, parent):
            raise RuntimeError('Target escaped retention root')
        s = p.stat()
        if (s.st_size, s.st_mtime_ns, s.st_ino, s.st_dev) != (item['size'], item['mtime_ns'], item['inode'], item['device']):
            raise RuntimeError('Target changed since inventory')
    for item in records:
        p = Path(item['path'])
        if item['reason'] == 'old-source-release':
            # Preserve unique historic configuration without exposing secrets.
            env = p / '.env'
            if env.is_file():
                blob = env.read_bytes()
                archive = releases.parent / 'release-configs'
                archive.mkdir(mode=0o700, exist_ok=True)
                saved = archive / (hashlib.sha256(blob).hexdigest() + '.env')
                if not saved.exists():
                    fd = os.open(saved, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    with os.fdopen(fd, 'wb') as output:
                        output.write(blob)
            shutil.rmtree(p)
        else:
            p.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=Path, required=True)
    parser.add_argument('--release-root', type=Path, required=True)
    parser.add_argument('--current-release', type=Path, required=True)
    parser.add_argument('--previous-release', type=Path, help='Confirmed working predecessor to keep regardless of mtime')
    parser.add_argument('--apply-plan', help='SHA-256 of the reviewed dry-run plan')
    args = parser.parse_args()
    ids = subprocess.check_output(['docker', 'ps', '-aq'], text=True).split()
    containers = json.loads(subprocess.check_output(['docker', 'inspect', *ids], text=True)) if ids else []
    protected = []
    if args.previous_release:
        if not contained(args.previous_release, args.release_root) or not args.previous_release.is_dir():
            raise SystemExit('Previous working directory changed; retention refused')
        protected.append(args.previous_release)
    for c in containers:
        protected += [m['Source'] for m in c.get('Mounts', [])]
        working = (c.get('Config', {}).get('Labels') or {}).get('com.docker.compose.project.working_dir')
        if working:
            protected.append(working)
    records = plan(args.data_root, args.release_root, args.current_release, protected)
    token = digest(records)
    if args.apply_plan:
        if args.apply_plan != token:
            raise SystemExit('Retention plan changed; review the new dry-run before applying')
        apply_plan(records, args.data_root, args.release_root)
    print(json.dumps({'applied': bool(args.apply_plan), 'sha256': token, 'count': len(records), 'items': records}))


if __name__ == '__main__':
    main()
