#!/usr/bin/env python3
"""Read-only Takt inventory and pre-SCP capacity check. May run via python3 -I -."""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import time
from urllib.parse import urlsplit

MIB, GIB, DAY = 2**20, 2**30, 86400
CONTAINER = "takt-messenger"
FAILURES = ("backup_failed", "restore_failed", "deploy_failed", "external_copy_failed")
CATEGORIES = ("uploads", "media-previews", "backups", "downloads")
RISK = ("missing_uploads", "size_mismatch", "broken_attachment_links", "unsafe_upload_key",
        "unsafe_entries", "deleted_account_sessions", "deleted_account_avatars", "deleted_account_screenshots")


class Blocked(ValueError):
    pass


def check(condition, reason):
    if not condition:
        raise Blocked(reason)


def safe_dir(path):
    path = Path(path).absolute()
    check(path.is_dir() and path == path.resolve(strict=True), "invalid_directory")
    return path


def docker(*args):
    return subprocess.check_output(["docker", *args], timeout=15, text=True, stdin=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL).strip()


def docker_paths():
    def inspect(fmt):
        return docker("inspect", "-f", fmt, CONTAINER)

    check(inspect("{{.State.Health.Status}}") == "healthy", "container_unhealthy")
    mounts = inspect("{{range .Mounts}}{{println .Destination}}{{end}}").splitlines()
    check(not any(path.startswith("/data/") for path in mounts), "nested_mount_requires_review")
    data = inspect('{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}')
    current = inspect('{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
    engine = docker("info", "--format", "{{.DockerRootDir}}")
    check(all(Path(item).is_absolute() for item in (data, current, engine)), "unknown_layout")
    return safe_dir(data), safe_dir(current), safe_dir(engine)


def scan(folder, counters):
    if not os.path.lexists(folder):
        return
    if folder.is_symlink() or not folder.is_dir():
        counters["unsafe_entries"] += 1
        return
    with os.scandir(folder) as entries:
        for entry in entries:
            try:
                info = entry.stat(follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    yield from scan(Path(entry.path), counters)
                elif stat.S_ISREG(info.st_mode):
                    yield Path(entry.path), info
                else:
                    counters["unsafe_entries"] += 1
            except FileNotFoundError:
                counters["changed_during_scan"] += 1


def database_refs(path, now, *, roles=None):
    check(not path.is_symlink() and path.is_file(), "unsafe_database")
    counters, expected, reserved = Counter(), {}, set()
    # A root-side probe must never create root-owned WAL sidecars.
    for suffix in ("-wal", "-shm", "-journal"):
        item = Path(str(path) + suffix)
        check(not item.is_symlink() and (not item.exists() or item.is_file()), "unsafe_sidecar")
    with path.open("rb") as stream:
        header = stream.read(20)
    check(header.startswith(b"SQLite format 3\x00") and len(header) == 20, "invalid_database")
    wal_files = [Path(str(path) + suffix) for suffix in ("-wal", "-shm")]
    idle_wal = header[18] == 2 and not any(sidecar.exists() for sidecar in wal_files)
    if header[18] == 2 and not idle_wal:
        check(all(sidecar.is_file() for sidecar in wal_files), "wal_not_ready")
    before = path.stat()
    # An offline review rejects all journal sidecars, including an idle WAL.
    if roles is not None:
        check(not any(os.path.lexists(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal")), "database_busy")
    uri = path.as_uri() + ("?mode=ro&immutable=1" if idle_wal or roles is not None else "?mode=ro")
    with closing(sqlite3.connect(uri, uri=True, timeout=5)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        schema = db.execute("PRAGMA user_version").fetchone()[0]
        check(schema >= 45, "unsupported_schema")
        if roles is not None:
            counters["reusable_database_bytes"] = (db.execute("PRAGMA freelist_count").fetchone()[0]
                                                    * db.execute("PRAGMA page_size").fetchone()[0])
        deleted = {row[0] for row in db.execute("SELECT user_id FROM account_security WHERE deleted_at IS NOT NULL")}
        counters["deleted_accounts"] = len(deleted)
        if roles is not None and deleted:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
            # Only count rows the account retirement path promises to remove.
            # Never include other recipients' messages, revoked device records
            # or the deletion markers themselves.
            for table in ("drafts", "push_subscriptions", "native_push_subscriptions", "login_protection",
                          "user_presence_sessions", "mls_key_packages", "registration_events"):
                if table in tables:
                    count = db.execute(f"""SELECT COUNT(*) FROM {table}
                        WHERE user_id IN (SELECT user_id FROM account_security WHERE deleted_at IS NOT NULL)""").fetchone()[0]
                    counters["deleted_account_" + table] = count
                    counters["deleted_account_private_rows"] += count
        counters["deleted_account_sessions"] = db.execute("""
            SELECT count(*) FROM app_sessions s JOIN account_security a USING(user_id)
            WHERE s.revoked_at IS NULL AND a.deleted_at IS NOT NULL""").fetchone()[0]
        # A forwarded message can keep a file alive after its original uploader is gone.
        live, forwarded = set(), set()
        for attachment, forward in db.execute("""
            SELECT attachment_id,forwarded_from_id IS NOT NULL FROM messages
            WHERE deleted_at IS NULL AND attachment_id IS NOT NULL
            UNION ALL
            SELECT l.attachment_id,m.forwarded_from_id IS NOT NULL FROM message_attachments l
            JOIN messages m ON m.id=l.message_id WHERE m.deleted_at IS NULL"""):
            live.add(attachment)
            if forward:
                forwarded.add(attachment)
        counters["forwarded_files"] = len(forwarded)
        parts = set()
        if db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='media_group_parts'").fetchone():
            parts = {row[0] for row in db.execute("SELECT attachment_id FROM media_group_parts")}
        seen = set()
        for aid, owner, key, size, created in db.execute("""
            SELECT id,uploader_id,storage_key,size,strftime('%s',created_at) FROM attachments"""):
            seen.add(aid)
            if aid in live:
                role = "forwarded" if aid in forwarded else "linked"
                counters["linked_files"] += 1
                if owner in deleted:
                    role = "shared_after_deletion"
                    counters["retained_shared_files"] += 1
            elif aid in parts:
                role = "album_part"
                counters["unlinked_album_parts"] += 1
                counters["unlinked_album_part_bytes"] += size
            elif created and int(created) <= now - DAY:
                role = "unlinked_row"
                counters["unlinked_attachment_rows"] += 1
                counters["unlinked_attachment_bytes"] += size
                if owner in deleted:
                    role = "unlinked_deleted_owner"
                    counters["unlinked_deleted_owner"] += 1
            else:
                role = "pending"
                counters["pending_attachments"] += 1
            if not safe_key(key):
                counters["unsafe_upload_key"] += 1
            else:
                if roles is not None:
                    roles[key] = role
                expected[key] = size
        counters["broken_attachment_links"] = len((live | parts) - seen)
        for uid, key, size in db.execute("SELECT user_id,storage_key,size FROM profile_avatars"):
            if uid in deleted:
                counters["deleted_account_avatars"] += 1
            if not safe_key(key):
                counters["unsafe_upload_key"] += 1
            else:
                expected["profile-avatars/" + key] = size
                if roles is not None:
                    roles["profile-avatars/" + key] = "avatar"
        if schema >= 47 or db.execute("SELECT 1 FROM sqlite_schema WHERE name='attachment_storage_reservations'").fetchone():
            for key, created, uid, size in db.execute("""
                    SELECT storage_key,strftime('%s',created_at),user_id,size FROM attachment_storage_reservations"""):
                if not safe_key(key):
                    counters["unsafe_upload_key"] += 1
                elif key not in expected:
                    reserved.add(key)
                    if roles is not None:
                        roles[key] = "deleted_owner_reservation" if uid in deleted else "reserved"
                        counters["unlinked_reserved_bytes"] += size
                        if uid in deleted:
                            counters["deleted_owner_reservations"] += 1
                            counters["deleted_owner_reserved_bytes"] += size
                    if created and int(created) <= now - DAY:
                        counters["stale_reservations"] += 1
        if schema >= 47 or db.execute("SELECT 1 FROM sqlite_schema WHERE name='support_requests'").fetchone():
            if roles is not None:
                counters["deleted_account_requests"] = db.execute("""
                    SELECT COUNT(*) FROM support_requests r JOIN account_security a ON a.user_id=r.reporter_id
                    WHERE a.deleted_at IS NOT NULL""").fetchone()[0]
            for uid, size, created in db.execute("""
                SELECT reporter_id,length(screenshot),strftime('%s',created_at)
                FROM support_requests WHERE screenshot IS NOT NULL"""):
                counters["screenshots"] += 1
                counters["screenshot_bytes"] += size
                if uid in deleted:
                    counters["deleted_account_screenshots"] += 1
                if not created:
                    counters["undated_screenshots"] += 1
                elif int(created) < int(now) - 30 * DAY:
                    counters["expired_screenshots"] += 1
                    counters["expired_screenshot_bytes"] += size
    if idle_wal:
        after = path.stat()
        check(not any(sidecar.exists() for sidecar in wal_files)
              and (before.st_ino, before.st_size, before.st_ctime_ns) ==
              (after.st_ino, after.st_size, after.st_ctime_ns), "database_changed")
    return schema, expected, reserved, counters


def safe_key(key):
    return isinstance(key, str) and key not in ("", ".", "..") and not re.search(r"[\\/:\x00-\x1f]", key)


def inventory(data, now, releases=None):
    database = data / "takt.sqlite3"
    schema, expected, reserved, counters = database_refs(database, now)
    db_size = database.stat().st_size
    wal = Path(str(database) + "-wal")
    db_extra = wal.stat().st_size if wal.is_file() else 0
    categories = {name: data / name for name in CATEGORIES}
    if releases:
        categories["releases"] = releases
    totals, inodes, previews = {}, set(), set()
    for name, folder in categories.items():
        size = Counter(files=0, logical_bytes=0, allocated_bytes=0)
        for item, info in scan(folder, counters):
            rel = item.relative_to(folder).as_posix()
            size["files"] += 1
            size["logical_bytes"] += info.st_size
            # A split parent and an older full ZIP can be the same inode.
            identity = info.st_dev, info.st_ino
            if identity not in inodes:
                size["allocated_bytes"] += getattr(info, "st_blocks", (info.st_size + 511) // 512) * 512
                inodes.add(identity)
            else:
                counters["duplicate_hardlinks"] += 1
            if name == "uploads":
                if rel in expected:
                    if info.st_size != expected.pop(rel):
                        counters["size_mismatch"] += 1
                elif rel in reserved:
                    counters["reserved_uploads"] += 1
                elif rel.startswith(".") and rel.endswith(".upload"):
                    counters["temporary_uploads"] += 1
                elif info.st_mtime > now - DAY:
                    counters["recent_uploads"] += 1
                else:
                    counters["unreferenced_uploads"] += 1
                    counters["unreferenced_upload_bytes"] += info.st_size
                # Even unreferenced source files are retained pending a separate review.
                if "/" not in rel:
                    token = f"{item.name}:{info.st_size}:{info.st_mtime_ns}".encode()
                    previews.add(sha256(token).hexdigest())
            elif name == "media-previews":
                kind = "transcodes" if item.suffix == ".mp4" else "previews"
                if item.name.endswith((".next.mp4", ".next")) or info.st_mtime > now - DAY:
                    counters["recent_or_in_progress_media"] += 1
                elif rel.split("/", 1)[0] in previews:
                    counters["retained_" + kind] += 1
                else:
                    counters["unmatched_" + kind] += 1
                    counters["unmatched_media_bytes"] += info.st_size
        totals[name] = dict(size)
    counters["missing_uploads"] = len(expected)
    key = database.with_suffix(".breach-key")
    if not os.path.lexists(key):
        key_state = "absent"
    else:
        key_stat = key.lstat()
        valid = (stat.S_ISREG(key_stat.st_mode) and key_stat.st_size == 32 and not key_stat.st_mode & 0o077
                 and key_stat.st_uid == database.stat().st_uid)
        key_state = "protected" if valid else "unsafe"
    return dict(schema=schema, database_bytes=db_size, wal_bytes=db_extra, monitor_key=key_state,
                folders=totals, audit=dict(counters))


def capacity(inventory, args, roots):
    data, staging, releases, engine = roots
    volumes = {}

    def allocate(label, root, needed, floor):
        stats = os.statvfs(root)
        device = root.stat().st_dev
        free = stats.f_bavail * stats.f_frsize
        volume = volumes.setdefault(device, dict(available=free, reserve=0, components={}))
        volume["available"] = min(free, volume["available"])
        volume["reserve"] = max(volume["reserve"], floor)
        volume["components"][label] = needed

    db = inventory["database_bytes"] + inventory["wal_bytes"]
    uploads = inventory["folders"]["uploads"]
    payload = uploads["logical_bytes"]
    # ZIP + snapshot + verification DB, headers, incompressible data and WAL headroom.
    snapshot = 3 * db + payload + (payload + db) // 100 + uploads["files"] * 4096 + 64 * MIB
    profile = args.profile
    floor = max(2 * GIB, args.reserve_bytes)
    allocate("data", data, args.package_bytes, floor)
    if profile in ("server", "apps"):
        check(args.transfer_bytes > 0, "missing_transfer_size")
        allocate("incoming", staging, args.transfer_bytes, 64 * MIB)
    if profile in ("apps", "macos"):
        check(args.package_bytes > 0, "missing_package_size")
    if profile == "server":
        check(args.source_bytes > 0, "missing_source_size")
        # Keep the 512 MiB deployment allowance in addition to the full
        # verified snapshot. Use the same budget as the in-container gate.
        allocate("backup", data, snapshot + 512 * MIB, 4 * GIB)
        allocate("release", releases, args.source_bytes + 64 * MIB, floor)
        # In the container, /tmp lives on Docker's filesystem. Two verification
        # databases can coexist there even if the data volume has its own device.
        allocate("image", engine, max(args.image_bytes, args.source_bytes * 2, 384 * MIB, 2 * db + 64 * MIB), floor)
    for volume in volumes.values():
        volume["required"] = volume["reserve"] + sum(volume["components"].values())
        volume["ok"] = volume["available"] > volume["required"]
    return dict(full_snapshot_bytes=snapshot, volumes=list(volumes.values()))


def notify(codes):
    # No file names, user data, environment values or exception bodies in events.
    connection = None
    try:
        target = urlsplit(os.environ["TAKT_ALERT_WEBHOOK_URL"])
        if target.scheme != "https" or not target.hostname or target.fragment or target.username is not None:
            return False
        headers = {"Content-Type": "application/json", "User-Agent": "Takt-Storage/1"}
        token = os.environ.get("TAKT_ALERT_WEBHOOK_TOKEN", "")
        if token:
            headers["Authorization"] = "Bearer " + token
        event = {"service": "takt", "event": "storage_alert", "codes": sorted(codes)}
        connection = http.client.HTTPSConnection(target.hostname, target.port or 443, timeout=4)
        path = (target.path or "/") + (("?" + target.query) if target.query else "")
        connection.request("POST", path, json.dumps(event).encode("ascii"), headers)
        return 200 <= connection.getresponse().status < 300
    except Exception:
        return False
    finally:
        if connection is not None:
            try:
                connection.close()
            except Exception:
                # Transport errors can include the endpoint or authorization data.
                pass


def measure(args):
    if args.docker:
        data, current, engine = docker_paths()
        releases = current.parent
    else:
        data = safe_dir(args.data)
        releases = safe_dir(args.releases) if args.releases else None
        engine = safe_dir(args.engine) if args.engine else None
    if args.profile == "server":
        check(releases and engine, "missing_release_layout")
    for name in CATEGORIES:
        subdir = data / name
        if subdir.exists() and not subdir.is_symlink():
            check(subdir.stat().st_dev == data.stat().st_dev, "nested_mount_requires_review")
    now = time.time()
    report = inventory(data, now, releases)
    report["capacity"] = capacity(report, args, (data, safe_dir(args.staging), releases, engine))
    report["profile"] = args.profile
    report["time_utc"] = datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="seconds")
    problems = [name for name in RISK if report["audit"].get(name)]
    if args.expected_schema and report["schema"] != args.expected_schema:
        problems.append("unexpected_schema")
    if args.target_schema and report["schema"] > args.target_schema:
        problems.append("schema_downgrade")
    if report["monitor_key"] == "unsafe" or (args.require_monitor_key and report["monitor_key"] != "protected"):
        problems.append("monitor_key")
    if any(not volume["ok"] for volume in report["capacity"]["volumes"]):
        problems.append("low_space")
    report["alerts"] = problems
    return report


def nonnegative(value):
    amount = int(value)
    if not 0 <= amount < 2**63:
        raise argparse.ArgumentTypeError("expected a nonnegative byte count")
    return amount


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=("audit", "server", "apps", "macos"), default="audit")
    choice = parser.add_mutually_exclusive_group()
    choice.add_argument("--data", type=Path, default=Path("/data"))
    choice.add_argument("--docker", action="store_true", help="detect the active Takt mounts on a Docker host")
    parser.add_argument("--releases", type=Path)
    parser.add_argument("--engine", type=Path)
    parser.add_argument("--staging", type=Path, default=Path("/tmp"))
    parser.add_argument("--expected-schema", type=nonnegative)
    parser.add_argument("--target-schema", type=nonnegative)
    parser.add_argument("--require-monitor-key", action="store_true")
    for field in ("transfer", "source", "image", "package", "reserve"):
        parser.add_argument("--" + field + "-bytes", type=nonnegative, default=0)
    parser.add_argument("--failure", choices=FAILURES)
    parser.add_argument("--notify", action="store_true", help="opt in to a single HTTPS event on failure")
    args = parser.parse_args(argv)
    try:
        report = measure(args)
    except Exception as error:
        report = {"alerts": [str(error) if isinstance(error, Blocked) else "probe_failed"]}
    if args.failure:
        report["alerts"].append(args.failure)
    if report["alerts"] and args.notify:
        report["notified"] = notify(report["alerts"])
    report["ok"] = not report["alerts"]
    print(json.dumps(report, sort_keys=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
