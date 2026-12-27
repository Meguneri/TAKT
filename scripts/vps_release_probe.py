"""Takt 0.8.209 -> 0.8.210. Read-only estimate on the Linux Docker host."""
from collections import Counter
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
import json
import os
import sqlite3
import stat
import subprocess

MIB, GIB = 2**20, 2**30

# Generated from scripts/vps_storage.py. No deployment, notifications or data queries.
from vps_storage import Blocked, check, safe_dir, scan, capacity


def docker(*args):
    try:
        return subprocess.check_output(
            ["docker", "-H", "unix:///var/run/docker.sock", *args],
            env={"HOME": "/nonexistent", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"},
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True, timeout=15).strip()
    except (OSError, subprocess.SubprocessError):
        raise Blocked("docker_unknown")


def roots():
    fmt = """{{.State.Health.Status}}
{{index .Config.Labels "com.docker.compose.service"}}
{{json (index .Config.Labels "com.docker.compose.project.working_dir")}}
{{range .Config.Env}}{{if eq . "TAKT_DATABASE=/data/takt.sqlite3"}}D{{end}}{{if eq . "TAKT_UPLOAD_FOLDER=/data/uploads"}}U{{end}}{{if eq . "TAKT_BACKUP_FOLDER=/data/backups"}}B{{end}}{{end}}
{{range .Mounts}}[{{json .Destination}},{{.RW}},{{if eq .Destination "/data"}}{{json .Source}}{{else}}null{{end}}]
{{end}}"""
    lines = docker("inspect", "--type=container", "-f", fmt, "takt-messenger").splitlines()
    check(lines and lines[0] == "healthy", "unhealthy")
    check(len(lines) >= 5 and lines[1] == "takt" and sorted(lines[3]) == list("BDU"), "layout")
    release = safe_dir(json.loads(lines[2]))
    active = Path("/opt/takt/current")
    check(release.parent == Path("/opt/takt/releases") and active.is_symlink()
          and active.resolve(strict=True) == release, "layout")
    mounts = [json.loads(line) for line in lines[4:]]
    check(not any(d == "/tmp" or d.startswith("/data/") for d, _, _ in mounts), "mount")
    data, = [p for d, rw, p in mounts if d == "/data" and rw]
    engine = docker("info", "--format", "{{.DockerRootDir}}")
    check(Path(data).is_absolute() and Path(engine).is_absolute(), "layout")
    return safe_dir(data), safe_dir("/tmp"), release.parent, safe_dir(engine)


def schema(db):
    # Immutable ignores journals. Only trust a stable standalone database.
    def stamp():
        if any(os.path.lexists(str(db) + ext) for ext in ("-wal", "-shm", "-journal")):
            return None
        s = db.lstat()
        return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns) if stat.S_ISREG(s.st_mode) else None

    before = stamp()
    if before is None:
        return None
    try:
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro&immutable=1", uri=True)) as con:
            con.execute("PRAGMA query_only=ON")
            con.execute("PRAGMA trusted_schema=OFF")
            version = con.execute("PRAGMA user_version").fetchone()[0]
            tables = con.execute("SELECT count(*) FROM sqlite_master WHERE type='table' "
                                 "AND name IN ('messages','realtime_events','attachments')").fetchone()[0]
        return version if tables == 3 and stamp() == before else None
    except sqlite3.Error:
        return None


def report(paths):
    data = paths[0]
    device = data.stat().st_dev
    db, uploads, backups = data / "takt.sqlite3", data / "uploads", data / "backups"
    check(not db.is_symlink() and db.is_file() and db.stat().st_dev == device, "database")
    for folder in (uploads, backups):
        if folder == uploads or os.path.lexists(folder):
            check(safe_dir(folder).stat().st_dev == device, "mount")
    check(not any(os.statvfs(p).f_flag & os.ST_RDONLY for p in paths), "readonly")
    errors = []
    key = db.with_suffix(".breach-key")
    present = os.path.lexists(key)
    if present:
        s = key.lstat()
        if not (stat.S_ISREG(s.st_mode) and s.st_size == 32 and not s.st_mode & 0o077
                and s.st_uid == db.stat().st_uid):
            errors.append("key_unsafe")
    else:
        errors.append("key_missing")

    started = uploads.stat()
    issues, size, files = Counter(), 0, 0
    for _, entry in scan(uploads, issues):
        check(entry.st_dev == device, "mount")
        size += entry.st_size
        files += 1
    ended = uploads.lstat()
    check(not issues and os.path.samestat(started, ended) and started.st_mtime_ns == ended.st_mtime_ns,
          "uploads_changed_or_unsafe")
    version = schema(db)
    if version != 47:
        errors.append("schema_unknown" if version is None else "already_48" if version == 48 else "schema_other")
    wal = Path(str(db) + "-wal")
    if os.path.lexists(wal):
        check(not wal.is_symlink() and wal.is_file(), "database")
    inv = dict(database_bytes=db.stat().st_size, wal_bytes=wal.stat().st_size if wal.is_file() else 0,
               folders={"uploads": dict(logical_bytes=size, files=files)})
    opts = SimpleNamespace(profile="server", source_bytes=64*MIB, transfer_bytes=64*MIB,
                           package_bytes=0, image_bytes=0, reserve_bytes=0)
    plan = capacity(inv, opts, paths)
    volumes = []
    for vol in plan["volumes"]:
        items = vol["components"]
        need = vol["required"]
        if "backup" in items:
            # Archive plus migration snapshot and journal (3 DBs), plus 512 MiB.
            need += max(0, plan["full_snapshot_bytes"] + 512*MIB - items["backup"])
        free = vol["available"]
        volumes.append(dict(roles=list(items), free_mib=free//MIB, reserve_mib=vol["reserve"]//MIB,
                            need_mib=(need+MIB-1)//MIB, ok=free > need))
    space = all(v["ok"] for v in volumes)
    if not space:
        errors.append("space_low")
    return dict(schema=version, target=48, monitor_key=present, space_ok=space, volumes=volumes,
                full_snapshot_mib=(plan["full_snapshot_bytes"]+MIB-1)//MIB, codes=errors)


def main():
    try:
        result = report(roots())
    except Blocked as error:
        result = {"codes": [str(error)]}
    except (Exception, KeyboardInterrupt):
        result = {"codes": ["probe_unknown"]}
    print(json.dumps(result, separators=(",", ":")))
    return int(bool(result["codes"]))


if __name__ == "__main__":
    raise SystemExit(main())
