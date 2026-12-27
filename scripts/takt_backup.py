#!/usr/bin/env python3
"""Verify or stage a Takt full/split snapshot on an isolated recovery host."""
from __future__ import annotations

import argparse
from contextlib import ExitStack, closing, contextmanager, nullcontext
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import stat
import sys
import tempfile
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import takt_maintenance as tm

CHUNK = 1024**2
MAX_EXPANDED = 128 * 1024**3
PARTS = ("parent.zip", "delta.bin")
CHECKSUM = re.compile(r"[0-9a-f]{64}")
_WINDOWS = os.name == "nt"
_DEVICE = re.compile(r"CON(?:IN\$|OUT\$)?|PRN|AUX|NUL|CLOCK\$|(?:COM|LPT)[0-9¹²³]")


class InvalidBackup(ValueError):
    pass


def require(condition, code):
    if not condition:
        raise InvalidBackup(code)


def windows_component(part):
    # Win32 also resolves reserved device names with a suffix, e.g. "NUL.jpg".
    return (bool(part) and not part.endswith((" ", ".")) and not re.search(r'[<>:"/\\|?*\x00-\x1f]', part)
            and not _DEVICE.fullmatch(part.partition(".")[0].rstrip(" ").upper())
            and len(part.encode("utf-16-le")) <= 255 * 2)


def real_path(path: Path, *, directory=False):
    if _WINDOWS:
        require(all(windows_component(part) for part in path.absolute().parts[1:]), "unsafe_path")
    resolved = path.resolve(strict=True)
    require(path.absolute() == resolved and (resolved.is_dir() if directory else resolved.is_file()), "unsafe_path")
    return resolved


def fingerprint(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class JoinedArchive:
    """Read one ZIP. Its last central directory uses absolute offsets into both parts."""

    def __init__(self, files):
        self.files = files
        self.lengths = [os.fstat(f.fileno()).st_size for f in files]
        self.size = sum(self.lengths)
        self.position = 0

    def tell(self):
        return self.position

    def seekable(self):
        return True

    def seek(self, offset, whence=os.SEEK_SET):
        position = {os.SEEK_SET: 0, os.SEEK_CUR: self.position, os.SEEK_END: self.size}[whence] + offset
        if position < 0:
            raise OSError("negative offset")
        self.position = position
        return position

    def read(self, size=-1):
        start = 0
        result = bytearray()
        remaining = self.size - self.position if size < 0 else size
        # ZIP readers fetch the entire central directory at once.
        require(remaining <= 128 * CHUNK, "archive_directory_too_large")
        for stream, length in zip(self.files, self.lengths):
            offset = self.position - start
            start += length
            if 0 <= offset < length and remaining > 0:
                stream.seek(offset)
                n = min(remaining, length - offset)
                chunk = stream.read(n)
                require(len(chunk) == n, "short_read")
                result.extend(chunk)
                remaining -= n
                self.position += n
        return bytes(result)


def split_metadata(folder):
    def metadata(name):
        path = real_path(folder / name)
        require(path.stat().st_size <= 16 * 1024, "oversize_metadata")
        return path.read_text(encoding="ascii")

    lines = metadata("SHA256SUMS").splitlines()
    require(len(lines) == 2, "invalid_parts_list")
    hashes = {}
    for name, line in zip(PARTS, lines):
        digest, _, entry = line.partition("  ")
        require(entry == name and CHECKSUM.fullmatch(digest), "invalid_parts_list")
        hashes[name] = digest
    # RESTORE.txt is untrusted text, never a command source.
    expected = re.findall(r"^echo '([0-9a-f]{64})  combined\.takt-backup\.zip' \|", metadata("RESTORE.txt"), re.M)
    require(len(expected) == 1, "missing_combined_checksum")
    return hashes, expected[0]


@contextmanager
def source_archive(path, expected=None):
    split = path.is_dir()
    path = real_path(path, directory=split)
    checks, combined = split_metadata(path) if split else ({}, None)
    if expected is not None:
        require(CHECKSUM.fullmatch(expected), "invalid_pinned_checksum")
    with ExitStack() as stack:
        files, known = [], []
        whole = sha256()
        for item in ([path / name for name in PARTS] if split else [path]):
            stream = stack.enter_context(real_path(item).open("rb"))
            files.append(stream)
            known.append((item, fingerprint(os.fstat(stream.fileno()))))
            part = sha256()
            while chunk := stream.read(CHUNK):
                whole.update(chunk)
                if split:
                    part.update(chunk)
            if split:
                require(part.hexdigest() == checks[item.name], "part_checksum_mismatch")
        digest = whole.hexdigest()
        if combined:
            require(digest == combined, "combined_checksum_mismatch")
        if expected:
            require(digest == expected, "pinned_checksum_mismatch")
        source = JoinedArchive(files)
        yield source, digest
        for item, before in known:
            require(fingerprint(item.lstat()) == before, "backup_changed")
        if split:
            require(split_metadata(path) == (checks, combined), "metadata_changed")


def validated_manifest(archive, limit):
    manifest, infos = tm._load_manifest(archive)
    database = manifest.get("database")
    files = [tm._manifest_file(database)]
    require(isinstance(manifest.get("uploads"), list), "invalid_upload_list")
    files.extend(tm._manifest_file(entry, tm.UPLOADS_ARCHIVE_PREFIX) for entry in manifest["uploads"])
    names = {name for name, _, _ in files}
    require(len(names) == len(files) and names | {tm.MANIFEST_ARCHIVE_PATH} == infos.keys(), "file_list_mismatch")
    require(type(database.get("user_version")) is int and database["user_version"] >= 0, "invalid_version")
    require(sum(size for _, size, _ in files) <= limit, "expansion_limit")
    spelling = {}
    for name, info in infos.items():
        mode = stat.S_IFMT(info.external_attr >> 16)
        require(info.orig_filename == name and mode in (0, stat.S_IFREG) and not info.flag_bits & 1,
                "unsafe_member")
        normalized = PurePosixPath(name)
        require(str(normalized) == name and not normalized.is_absolute() and ".." not in normalized.parts
                and not re.search(r"[\\:\x00-\x1f]", name), "unsafe_member")
        require(not any(str(parent) in names for parent in normalized.parents), "file_directory_collision")
        if _WINDOWS:
            # Check directories too, so "Album/a" and "album/b" cannot silently merge.
            siblings = spelling
            for part in normalized.parts:
                require(windows_component(part), "unsafe_member")
                canonical, siblings = siblings.setdefault(part.upper(), (part, {}))
                require(canonical == part, "windows_path_collision")
    for name, size, _ in files:
        require(infos[name].file_size == size, "size_mismatch")
    stamp = datetime.fromisoformat(manifest["created_at"].replace("Z", "+00:00"))
    require(stamp.tzinfo is not None, "missing_timezone")
    return files, database.get("user_version"), stamp.astimezone(timezone.utc).isoformat()


def check_database(path, version, uploads):
    # Immutable is correct only for this private, freshly extracted backup snapshot.
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        require(db.execute("PRAGMA integrity_check").fetchone() == ("ok",), "sqlite_integrity_failed")
        require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "sqlite_foreign_keys_failed")
        require(db.execute("PRAGMA user_version").fetchone() == (version,), "sqlite_version_mismatch")
        if version >= 45:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
            require({"attachments", "profile_avatars", "messages", "users", "app_sessions"} <= tables,
                    "missing_application_tables")
        for table, prefix in (("attachments", "uploads/"), ("profile_avatars", "uploads/profile-avatars/")):
            fields = {row[1] for row in db.execute("PRAGMA table_info(" + table + ")")}
            if not fields:
                continue
            columns = "storage_key,size" if "size" in fields else "storage_key,NULL"
            for key, size in db.execute(f"SELECT {columns} FROM {table}"):
                require(isinstance(key, str) and key and "/" not in key and prefix + key in uploads,
                        "referenced_upload_missing")
                require(size is None or size == uploads[prefix + key], "referenced_upload_wrong_size")


def stream_member(archive, record, output=None):
    name, size, expected = record
    digest = sha256()
    read = 0
    with archive.open(name) as source:
        while chunk := source.read(CHUNK):
            read += len(chunk)
            require(read <= size, "size_mismatch")
            digest.update(chunk)
            if output:
                output.write(chunk)
    require(read == size and digest.hexdigest() == expected, "member_checksum_mismatch")
    if output:
        output.flush()
        os.fsync(output.fileno())


def private_file(path):
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0)
    return os.fdopen(os.open(path, flags, 0o600), "wb")


def inspect_database(archive, record, version, uploads, scratch, target):
    # SQLite needs a fresh handle. Windows cannot reopen a delete-on-close file.
    if target:
        database = target / "takt.sqlite3"
        output = private_file(database)
    else:
        output = tempfile.NamedTemporaryFile(dir=scratch, prefix="takt-check-", delete=False)
        database = Path(output.name)
    created = closed = None
    try:
        with output:
            created = os.fstat(output.fileno())
            stream_member(archive, record, output)
        closed = database.lstat()
        require(os.path.samestat(created, closed), "snapshot_changed")
        check_database(database, version, uploads)
    finally:
        current = database.lstat()
        require(created is not None and os.path.samestat(created, current)
                and (closed is None or fingerprint(current) == fingerprint(closed)), "snapshot_changed")
        if not target:
            database.unlink()


def inspect_backup(path, *, scratch, restore=False, expected=None, limit=MAX_EXPANDED, reserve=64 * CHUNK):
    """Never write into an existing database or uploads directory."""
    scratch = real_path(scratch, directory=True)
    require(not scratch.is_relative_to(path.resolve()), "scratch_inside_backup")
    result, target = {}, None
    with source_archive(path, expected) as (source, digest), ZipFile(source) as archive:
        files, version, created = validated_manifest(archive, limit)
        if path.is_dir():
            # The older full ZIP remains a separately readable rollback point.
            with ZipFile(JoinedArchive(source.files[:1])) as parent:
                old, _, _ = validated_manifest(parent, limit)
                previous = {record[0]: record for record in old[1:]}
                for record in files[1:]:
                    info = archive.getinfo(record[0])
                    if info.header_offset < source.lengths[0]:
                        require(previous.get(record[0]) == record and
                                info.header_offset == parent.getinfo(record[0]).header_offset,
                                "inherited_entry_mismatch")
            require(version in (45, 47) and all(archive.getinfo(name).header_offset >= source.lengths[0]
                                         for name in (tm.DATABASE_ARCHIVE_PATH, tm.MANIFEST_ARCHIVE_PATH)),
                    "wrong_delta_snapshot")
        uploads = {name: size for name, size, _ in files[1:]}
        required = files[0][1] + (sum(uploads.values()) + len(uploads) * 8192 if restore else 0)
        require(shutil.disk_usage(scratch).free > required + max(0, reserve), "insufficient_space")
        if restore:
            target = Path(tempfile.mkdtemp(dir=scratch, prefix="takt-recovered-"))
            (target / "uploads").mkdir(mode=0o700)
        inspect_database(archive, files[0], version, uploads, scratch, target)
        for record in files[1:]:
            if target:
                destination = target / record[0]
                destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with (private_file(destination) if target else nullcontext()) as stream:
                stream_member(archive, record, stream)
        result = dict(sha256=digest, database_user_version=version, database_bytes=files[0][1],
                      upload_count=len(uploads), upload_bytes=sum(uploads.values()),
                      created_at=created, kind="split" if path.is_dir() else "full")
    if target:
        # The receipt appears only after all checks, including input stability.
        with private_file(target / "verified.json") as receipt:
            receipt.write(json.dumps(result, sort_keys=True).encode("ascii"))
            receipt.flush()
            os.fsync(receipt.fileno())
        result["recovered"] = str(target)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("verify", "recover"))
    parser.add_argument("archive", type=Path, help="full ZIP or directory with both 0.8.206 parts")
    parser.add_argument("--output-parent", required=True, type=Path, help="existing isolated scratch directory")
    parser.add_argument("--expected-sha256", help="independently saved SHA256 of the complete ZIP")
    parser.add_argument("--max-expanded-bytes", type=int, default=MAX_EXPANDED)
    args = parser.parse_args(argv)
    try:
        result = inspect_backup(args.archive, scratch=args.output_parent, restore=args.mode == "recover",
                                expected=args.expected_sha256, limit=args.max_expanded_bytes)
    except Exception as error:
        print(json.dumps({"error": str(error) if isinstance(error, InvalidBackup) else "verification_failed"}))
        return 1
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
