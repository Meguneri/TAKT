"""Review an offline Takt data copy. The CLI never deletes files or updates SQLite."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import time

if __package__:
    from . import vps_storage as storage
else:
    import vps_storage as storage


ORIGINAL = re.compile(r"(?:[a-f0-9]{32}|[a-f0-9]{64})(?:\.[a-z0-9_-]{1,11})?")
AVATAR = re.compile(r"profile-avatars/[0-9]+-[a-f0-9]{32}\.(?:png|jpg|jpeg|gif|webp|avif)")
PREVIEWS = {"thumb.webp", "display.webp", "full.webp", "timeline-v1.webp"}
TRANSCODES = {"playback.mp4", "playback-compat.mp4", "playback-full.mp4", "voice-aac.mp4"}


def _signature(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_nlink, info.st_mtime_ns, info.st_ctime_ns)


def _database(data, report):
    for suffix, name in (("", "database"), ("-wal", "wal"), ("-shm", "shm"), ("-journal", "journal")):
        path = data / ("takt.sqlite3" + suffix)
        if suffix and not os.path.lexists(path):
            report[name + "_bytes"] = 0
            report[name + "_allocated_bytes"] = 0
            continue
        info = path.lstat()
        storage.check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "unsafe_database")
        report[name + "_bytes"] = info.st_size
        report[name + "_allocated_bytes"] = info.st_blocks * 512
        if not suffix:
            signature = _signature(info)
    # No checkpoints or journal recovery. Even a zero-length sidecar means
    # this copy has not been confirmed idle.
    storage.check(not any(os.path.lexists(data / ("takt.sqlite3" + suffix))
                          for suffix in ("-wal", "-shm", "-journal")), "database_busy")
    return signature


def _files(data):
    counters = Counter()
    for name in ("uploads", "media-previews"):
        root = data / name
        for item, info in storage.scan(root, counters):
            yield (name, item.relative_to(root).as_posix()), info
    storage.check(not counters["unsafe_entries"], "unsafe_entries")
    storage.check(not counters["changed_during_scan"], "files_changed")


def _inspect(data, report, now):
    database = _database(data, report)
    roles = {}
    schema, expected, reserved, audit = storage.database_refs(data / "takt.sqlite3", now, roles=roles)
    report["schema"] = schema
    report["audit"] = audit
    files = dict(_files(data))
    cutoff = now - storage.DAY
    tokens, busy, seen = set(), set(), set()
    held, candidates = defaultdict(Counter), defaultdict(Counter)

    def classify(info, reason, *, candidate=False):
        target = candidates if candidate else held
        if info.st_nlink != 1:
            target, reason = held, "hardlink"
        target[reason]["files"] += 1
        target[reason]["logical_bytes"] += info.st_size
        inode = info.st_dev, info.st_ino
        if inode not in seen:
            target[reason]["allocated_bytes"] += info.st_blocks * 512
            seen.add(inode)

    for (folder, rel), info in files.items():
        if folder != "media-previews":
            continue
        token, _, name = rel.partition("/")
        if info.st_mtime > cutoff or info.st_nlink != 1 or name not in PREVIEWS | TRANSCODES:
            busy.add(token)
        if name.endswith((".next", ".next.mp4")) and info.st_mtime > cutoff:
            audit["active_file_writes"] += 1

    for (folder, rel), info in files.items():
        if folder != "uploads":
            continue
        token = None
        if "/" not in rel:
            # Match takt_media.preview_directory for every source, even if
            # the original itself has no database reference.
            token = sha256(f"{rel}:{info.st_size}:{info.st_mtime_ns}".encode()).hexdigest()
            tokens.add(token)
        if rel in expected:
            if info.st_size != expected.pop(rel):
                audit["size_mismatch"] += 1
            classify(info, roles[rel])
        elif rel in reserved:
            reserved.remove(rel)
            classify(info, roles[rel])
        elif rel.startswith(".") and rel.endswith(".upload"):
            if info.st_mtime > cutoff:
                audit["active_file_writes"] += 1
            classify(info, "temporary_upload")
        elif info.st_mtime > cutoff:
            classify(info, "recent_upload")
        elif token in busy:
            classify(info, "source_with_recent_or_busy_media")
        elif ORIGINAL.fullmatch(rel) or AVATAR.fullmatch(rel):
            classify(info, "orphan_avatar" if "/" in rel else "orphan_original", candidate=True)
        else:
            classify(info, "unknown_upload")
    audit["missing_uploads"] = len(expected)
    audit["reservations_without_file"] = len(reserved)

    for (folder, rel), info in files.items():
        if folder != "media-previews":
            continue
        token, _, name = rel.partition("/")
        kind = "transcode" if name in TRANSCODES else "preview"
        if name.endswith((".next", ".next.mp4")):
            classify(info, "temporary_media")
        elif name not in PREVIEWS | TRANSCODES or not re.fullmatch("[a-f0-9]{64}", token):
            classify(info, "unknown_media")
        elif token in tokens:
            classify(info, "with_source_" + kind)
        elif token in busy:
            classify(info, "recent_or_busy_media")
        else:
            classify(info, "orphan_" + kind, candidate=True)
    report["held"] = held
    report["candidates"] = candidates
    report["held_allocated_bytes"] = sum(row["allocated_bytes"] for row in held.values())
    report["held_logical_bytes"] = sum(row["logical_bytes"] for row in held.values())
    report["candidate_allocated_bytes"] = sum(row["allocated_bytes"] for row in candidates.values())
    report["candidate_logical_bytes"] = sum(row["logical_bytes"] for row in candidates.values())

    # Repeat the file inventory before publishing a review. Include all
    # retained files and database identity in the seal without exposing names.
    count = 0
    for key, info in _files(data):
        storage.check(key in files and _signature(files[key]) == _signature(info), "files_changed")
        count += 1
    storage.check(count == len(files), "files_changed")
    storage.check(_database(data, report) == database, "database_changed")
    blockers = (*storage.RISK, "deleted_account_requests", "deleted_account_private_rows",
                "undated_screenshots", "active_file_writes")
    report["alerts"] = [name for name in blockers if audit[name]]
    if not report["alerts"]:
        digest = sha256(json.dumps([database, report], sort_keys=True).encode())
        for key in sorted(files):
            digest.update(json.dumps([key, _signature(files[key])]).encode())
        report["review_sha256"] = digest.hexdigest()


def review(data, *, confirm=None, now=None):
    report = {"read_only": True}
    try:
        _inspect(storage.safe_dir(data), report, int(time.time()) if now is None else int(now))
        if confirm is not None and not report["alerts"]:
            storage.check(confirm == report["review_sha256"], "review_changed")
            report["confirmed"] = True
    except Exception as error:
        report.pop("review_sha256", None)
        report["alerts"] = [str(error) if isinstance(error, storage.Blocked) else "review_failed"]
    report["ok"] = not report["alerts"]
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path, help="offline data copy containing takt.sqlite3")
    parser.add_argument("--confirm", help="recompute and compare the review digest, still read-only")
    args = parser.parse_args(argv)
    result = review(args.data, confirm=args.confirm)
    print(json.dumps(result, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
