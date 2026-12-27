#!/usr/bin/env python3
"""Stage verified backups on a protected mounted volume or plan retention. Never deletes."""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import takt_backup as backup

METADATA = ("SHA256SUMS", "RESTORE.txt")
SUFFIXES = (".takt-backup.zip", ".takt-backup.parts")


def private_path(path, *, directory=False):
    path = backup.real_path(path, directory=directory)
    info = path.stat()
    backup.require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, "private_storage_required")
    return path


def members(path):
    if path.is_file():
        return [backup.real_path(path)]
    return [backup.real_path(path / part) for part in (*backup.PARTS, *METADATA)]


def separate_volume(source, destination):
    backup.require(all(item.stat().st_dev != destination.stat().st_dev for item in members(source)),
                   "same_volume")


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def stage(source, storage, scratch, expected, *, protected=False):
    """Explicit operator action. Filesystem encryption and key custody are external."""
    backup.require(protected and backup.CHECKSUM.fullmatch(expected), "protected_storage_and_pin_required")
    storage = private_path(storage, directory=True)
    source = backup.real_path(source, directory=source.is_dir())
    backup.require(not storage.is_relative_to(source), "nested_destination")
    separate_volume(source, storage)
    files = members(source)
    before = backup.inspect_backup(source, scratch=scratch, expected=expected)
    size = sum(item.stat().st_size for item in files)
    backup.require(shutil.disk_usage(storage).free > size + 64 * backup.CHUNK, "insufficient_space")
    destination = storage / (expected + SUFFIXES[int(source.is_dir())])
    if source.is_dir():
        destination.mkdir(mode=0o700)
    for item in files:
        target = destination / item.name if source.is_dir() else destination
        with item.open("rb") as reader, backup.private_file(target) as writer:
            shutil.copyfileobj(reader, writer, length=backup.CHUNK)
            writer.flush()
            os.fsync(writer.fileno())
    if source.is_dir():
        sync_directory(destination)
    sync_directory(storage)
    after = backup.inspect_backup(destination, scratch=scratch, expected=expected)
    backup.require(before == after, "external_verification_failed")
    return dict(verified=True, bytes=size, **after)


def keep_set(ordered, now, recovered):
    """Indices into a newest-first list. UTC week and month buckets cross year boundaries."""
    keep = set(range(min(3, len(ordered))))
    weeks, months = set(), set()
    for i, item in enumerate(ordered):
        day = item["date"]
        week = day.isocalendar()[:2]
        month = (day.year, day.month)
        age = now - day
        if item["kind"] == "split" or item["sha256"] == recovered or age < timedelta(days=7):
            keep.add(i)
        if age < timedelta(weeks=5) and week not in weeks:
            keep.add(i)
            weeks.add(week)
        if (now.year - day.year) * 12 + now.month - day.month < 12 and month not in months:
            keep.add(i)
            months.add(month)
    return keep


def recovery_proof(receipt, storage):
    if receipt is None:
        return {}
    path = private_path(receipt)
    backup.require(not path.is_relative_to(storage) and path.stat().st_size <= 4096, "invalid_receipt")
    result = json.loads(path.read_text(encoding="ascii"))
    backup.require(isinstance(result, dict) and backup.CHECKSUM.fullmatch(result.get("sha256", "")),
                   "invalid_receipt")
    return result


def plan(storage, scratch, *, receipt=None, key_copies=False, now=None):
    storage = private_path(storage, directory=True)
    scratch = backup.real_path(scratch, directory=True)
    backup.require(not scratch.is_relative_to(storage), "scratch_inside_storage")
    proof = recovery_proof(receipt, storage)
    now = now or datetime.now(timezone.utc)
    records, blocked = [], set()
    for path in sorted(storage.iterdir()):
        if not path.name.endswith(SUFFIXES):
            continue
        try:
            private_path(path, directory=path.name.endswith(SUFFIXES[1]))
            expected = path.name.split(".", 1)[0]
            # The stage operation uses the independent pin as the file name.
            backup.require(backup.CHECKSUM.fullmatch(expected), "untrusted_entry")
            for item in members(path):
                private_path(item)
            report = backup.inspect_backup(path, scratch=scratch, expected=expected)
            date = datetime.fromisoformat(report["created_at"])
            backup.require(date <= now, "future_archive")
            records.append(dict(**report, date=date, recovered=(report == proof),
                                exclusive=(path.is_file() and path.stat().st_nlink == 1),
                                size=sum(file.stat().st_size for file in members(path))))
        except Exception:
            blocked.add("unverified_backup")
    records.sort(key=lambda r: r["date"], reverse=True)
    if not records or records[0]["date"] < now - timedelta(days=2):
        blocked.add("backup_stale")
    if len({r["sha256"] for r in records if r["kind"] == "full"}) < 3:
        blocked.add("too_few_full_snapshots")
    if not any(item["recovered"] and now - item["date"] <= timedelta(days=30) for item in records):
        blocked.add("missing_recent_recovery")
    if not key_copies:
        blocked.add("key_copies_unconfirmed")
    keep = keep_set(records, now, proof.get("sha256"))
    keep.update(i for i, item in enumerate(records) if not item["exclusive"])
    # Guard against a cluster of recent split snapshots displacing the last full ZIPs.
    keep.update([i for i, item in enumerate(records) if item["kind"] == "full"][:3])
    review = [item for i, item in enumerate(records) if i not in keep and not blocked]
    return dict(mode="plan", blocked=sorted(blocked), verified=len(records), keep=len(records)-len(review),
                review=[item["sha256"] for item in review], review_bytes=sum(item["size"] for item in review))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--storage", type=Path, required=True, help="private encrypted external directory")
    parser.add_argument("--scratch", type=Path, required=True, help="private local SQLite verification scratch")
    modes = parser.add_subparsers(dest="action", required=True)
    copy = modes.add_parser("copy", help="explicitly copy to an independently protected volume")
    copy.add_argument("source", type=Path)
    copy.add_argument("--expected-sha256", required=True)
    copy.add_argument("--confirm-protected-storage", action="store_true")
    review = modes.add_parser("plan", help="dry run only")
    review.add_argument("--recovery-receipt", type=Path)
    review.add_argument("--confirm-separate-key-copies", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.action == "copy":
            report = stage(args.source, args.storage, args.scratch, args.expected_sha256,
                           protected=args.confirm_protected_storage)
        else:
            report = plan(args.storage, args.scratch, receipt=args.recovery_receipt,
                          key_copies=args.confirm_separate_key_copies)
    except Exception as error:
        code = str(error) if isinstance(error, backup.InvalidBackup) else "external_backup_check_failed"
        print(json.dumps({"error": code}))
        return 1
    print(json.dumps(report, sort_keys=True))
    return 1 if report.get("blocked") else 0


if __name__ == "__main__":
    sys.exit(main())
