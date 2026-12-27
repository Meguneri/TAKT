"""Stage a POSIX split snapshot from an already verified full Takt backup.

The caller must verify the completed pair with inspect_backup before use.
No rotation, migration, or changes to the live service are performed here.
"""
from __future__ import annotations

from contextlib import ExitStack, closing, contextmanager, suppress
from copy import copy
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
from time import monotonic
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))
import takt_backup as backup

tm = backup.tm
require = backup.require
SQLITE_SECONDS = 60
MAX_DELTA = 2 * 1024**3
MARGIN = 256 * 1024
SNAPSHOT = "snapshot.tmp"


def _free(fd):
    info = os.statvfs(fd)
    return info.f_bavail * info.f_frsize


def _same(fd, directory, name):
    try:
        return os.path.samestat(os.fstat(fd), os.stat(name, dir_fd=directory, follow_symlinks=False))
    except FileNotFoundError:
        return False


class _Stage:
    """Pin every created inode until cleanup, including the original hard link."""

    def __init__(self, directory):
        self.directory = directory
        self.files = {}
        self.finished = {}

    def create(self, name):
        fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=self.directory)
        self.files[name] = fd
        return fd

    def check(self, name):
        fd = self.files[name]
        require(_same(fd, self.directory, name), "stage_changed")
        stamp = backup.fingerprint(os.fstat(fd))
        require(self.finished.get(name, stamp) == stamp, "stage_changed")
        return stamp

    def finish(self, name):
        os.fsync(self.files[name])
        self.finished[name] = self.check(name)

    def remove(self, name):
        self.check(name)
        os.unlink(name, dir_fd=self.directory)
        os.close(self.files.pop(name))


@contextmanager
def _new_stage(parent, dest):
    with ExitStack() as stack:
        def directory(path, base=None):
            fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=base)
            stack.callback(os.close, fd)
            return fd

        root = directory(parent.parent)
        source = os.open(parent.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=root)
        stack.callback(os.close, source)
        before = os.fstat(source)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid()
                and not before.st_mode & 0o077, "private_parent_required")
        os.mkdir(dest.name, mode=0o700, dir_fd=root)
        folder = directory(dest.name, root)
        stage = _Stage(folder)
        try:
            require(_same(folder, None, dest) and not os.fstat(folder).st_mode & 0o077, "stage_changed")
            os.link(parent.name, "parent.zip", src_dir_fd=root, dst_dir_fd=folder, follow_symlinks=False)
            stage.files["parent.zip"] = os.dup(source)
            # Creating the hard link changes ctime. Pin the new value for all subsequent checks.
            pinned = stage.check("parent.zip")
            require(pinned[:-1] == backup.fingerprint(before)[:-1], "parent_changed")
            stage.finished["parent.zip"] = pinned
            yield stage
            require(_same(root, None, parent.parent) and _same(folder, root, dest.name)
                    and _same(source, root, parent.name) and not os.fstat(folder).st_mode & 0o077
                    and set(os.listdir(folder)) == set(stage.files), "stage_changed")
            for name in stage.files:
                stage.check(name)
            os.fsync(folder)
            os.fsync(root)
        except BaseException:
            # No recursive deletion. Never clean a replacement or an unknown file.
            for name, fd in reversed(stage.files.items()):
                # Another writer may have removed the original name. Keep its last copy.
                if name == "parent.zip" and os.fstat(fd).st_nlink == 1:
                    continue
                if _same(fd, folder, name):
                    os.unlink(name, dir_fd=folder)
            if _same(folder, root, dest.name):
                with suppress(OSError):
                    os.rmdir(dest.name, dir_fd=root)
            raise
        finally:
            for fd in stage.files.values():
                os.close(fd)


def _snapshot(database, dest, stage, floor, schema):
    before = database.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, "unsafe_database")
    for suffix in ("-wal", "-shm", "-journal"):
        with suppress(FileNotFoundError):
            side = Path(str(database) + suffix).lstat()
            require(stat.S_ISREG(side.st_mode) and side.st_nlink == 1, "unsafe_sidecar")
    fd = stage.create(SNAPSHOT)
    snapshot = dest / SNAPSHOT
    tm._require_standalone(snapshot)
    deadline = monotonic() + SQLITE_SECONDS
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)) as source, \
            closing(sqlite3.connect(snapshot.as_uri() + "?mode=rw", uri=True, timeout=1)) as target:
        require(_same(fd, None, snapshot) and os.path.samestat(before, database.lstat()), "stage_changed")
        source.execute("PRAGMA query_only=ON")
        require(source.execute("PRAGMA user_version").fetchone() == (schema,), "unexpected_schema")
        page_size = source.execute("PRAGMA page_size").fetchone()[0]

        def progress(_status, _remaining, total):
            require(monotonic() < deadline, "sqlite_timeout")
            # Account for pages SQLite has copied into cache but has not allocated on disk yet.
            allocated = os.fstat(fd).st_blocks * 512
            needed = max(0, total * page_size - allocated)
            require(_free(stage.directory) > floor + needed, "insufficient_space")

        pages = source.execute("PRAGMA page_count").fetchone()[0]
        progress(None, pages, pages)
        # This disposable, exclusive destination is discarded on any failure.
        target.execute("PRAGMA journal_mode=OFF")
        source.backup(target, pages=128, progress=progress, sleep=0.05)
    require(os.path.samestat(before, database.lstat()), "database_changed")
    stage.finish(SNAPSHOT)
    tm._require_standalone(snapshot)
    return os.fstat(stage.files[SNAPSHOT]).st_size


def _uploads(directory):
    def fail(error):
        raise error

    for root, dirs, files, fd in os.fwalk(".", dir_fd=directory, onerror=fail, follow_symlinks=False):
        for name in dirs:
            require(stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode), "unsafe_upload")
        dirs.sort()
        for name in sorted(files):
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                # A cancelled upload may disappear during enumeration. Every
                # committed file is independently required by the SQLite copy.
                continue
            relative = (Path(root) / name).as_posix()
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and not re.search(r"[\\:\x00-\x1f]", relative), "unsafe_upload")
            yield tm.UPLOADS_ARCHIVE_PREFIX + relative, backup.fingerprint(info), fd, name


class _Delta:
    """Forward-only ZIP output. tell() includes the immutable prefix for ZIP64."""

    def __init__(self, stage, whole, offset, limit, floor):
        self.directory = stage.directory
        self.fd = stage.create("delta.bin")
        self.whole, self.part = whole, sha256()
        self.offset, self.limit, self.floor, self.size = offset, limit, floor, 0

    def tell(self):
        return self.offset + self.size

    def ensure(self, length):
        require(self.size + length <= self.limit, "delta_limit")
        require(_free(self.directory) > self.floor + length, "insufficient_space")

    def write(self, payload):
        length = len(payload)
        self.ensure(length)
        require(os.write(self.fd, payload) == length, "short_write")
        self.whole.update(payload)
        self.part.update(payload)
        self.size += length
        return length

    def flush(self):
        os.fsync(self.fd)


def _stream(source, size, output=None):
    digest = sha256()
    while size:
        chunk = source.read(min(size, backup.CHUNK))
        require(chunk, "source_changed")
        size -= len(chunk)
        digest.update(chunk)
        if output is not None:
            output.write(chunk)
    require(not source.read(1), "source_changed")
    return digest


def _append(archive, name, size, source, compression):
    info = ZipInfo(name, datetime.now(timezone.utc).timetuple()[:6])
    info.file_size, info.compress_type = size, compression
    info.external_attr = (stat.S_IFREG | 0o600) << 16
    with archive.open(info, "w") as output:
        digest = _stream(source, size, output).hexdigest()
    return dict(path=name, size=size, sha256=digest)


def _media(archive, previous, records, inventory, uploads):
    entries, count, total = [], 0, 0
    for name, stamp, directory, file in _uploads(uploads):
        if name not in inventory:
            continue
        require(stamp == inventory[name], "upload_changed_before_read")
        size = stamp[2]
        fd = os.open(file, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory)
        with os.fdopen(fd, "rb") as source:
            require(backup.fingerprint(os.fstat(fd)) == stamp, "upload_changed_on_open")
            old = records.get(name)
            digest = _stream(source, size).hexdigest() if old and old[1] == size else None
            if digest is not None and digest == old[2]:
                # The old local header is still at exactly this absolute offset.
                info = copy(previous.getinfo(name))
                archive.filelist.append(info)
                archive.NameToInfo[name] = info
                entry = dict(path=name, size=size, sha256=digest)
                count += 1
                total += size
            else:
                archive.fp.ensure(size)  # Stored uploads need at least their full input size.
                source.seek(0)
                entry = _append(archive, name, size, source, ZIP_STORED)
                require(digest is None or entry["sha256"] == digest, "upload_digest_changed")
            require(backup.fingerprint(os.fstat(fd)) == stamp and _same(fd, directory, file), "upload_changed_during_read")
            entries.append(entry)
    require(len(entries) == len(inventory), "snapshot_file_disappeared")
    return entries, count, total


def _metadata(stage, parent_hash, delta_hash, combined, floor):
    for name, text in (
        ("SHA256SUMS", f"{parent_hash}  parent.zip\n{delta_hash}  delta.bin\n"),
        ("RESTORE.txt", "Private Takt split snapshot. Keep BOTH parts and SHA256SUMS together.\n"
         "Never restore parent.zip alone. Verify the pair on a separate protected system.\n"
         "Use scripts/takt_backup.py recover with a fresh output directory and the pinned combined SHA256.\n"
         "For an independently joined parent.zip + delta.bin, check the complete ZIP:\n"
         f"echo '{combined}  combined.takt-backup.zip' | sha256sum -c -\n"),
    ):
        raw = text.encode("ascii")
        require(_free(stage.directory) > floor + len(raw), "insufficient_space")
        require(os.write(stage.create(name), raw) == len(raw), "short_write")
        stage.finish(name)


def prepare(data: Path, parent: Path, dest: Path, *, schema=47, reserve=512 * 1024**2) -> dict:
    require(os.name == "posix" and schema in (45, 47) and type(reserve) is int and reserve >= 0, "invalid_options")
    data = backup.real_path(data, directory=True)
    store = backup.real_path(data / "backups", directory=True)
    parent = backup.real_path(parent)
    dest = dest.absolute()
    require(parent.parent == dest.parent == store and parent.suffix == ".zip", "invalid_backup_location")
    database = backup.real_path(data / "takt.sqlite3")
    directory = backup.real_path(data / "uploads", directory=True)
    floor = reserve + MARGIN
    require(_free(store) > floor, "insufficient_space")
    with _new_stage(parent, dest) as stage, os.fdopen(os.dup(stage.files["parent.zip"]), "rb") as prefix, \
            ZipFile(backup.JoinedArchive([prefix])) as previous, ExitStack() as stack:
        uploads = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, uploads)
        initial = _free(stage.directory)
        old, _, _ = backup.validated_manifest(previous, backup.MAX_EXPANDED)
        records = {entry[0]: entry for entry in old[1:]}
        parent_size = os.fstat(prefix.fileno()).st_size
        prefix.seek(0)
        whole = _stream(prefix, parent_size)
        parent_hash = whole.hexdigest()
        db_size = _snapshot(database, dest, stage, floor, schema)
        created = datetime.now(timezone.utc).isoformat(timespec="seconds")
        # The immutable database fixes the set of attachments and portraits.
        # Later sends and uncommitted files belong to a subsequent snapshot.
        references = tm._database_blob_references(dest / SNAPSHOT)
        inventory = {name: stamp for name, stamp, _, _ in _uploads(uploads) if name in references}
        require(inventory.keys() == references, "referenced_upload_missing")
        sizes = {name: stamp[2] for name, stamp in inventory.items()}
        backup.check_database(dest / SNAPSHOT, schema, sizes)
        limit = min(MAX_DELTA, initial - floor - db_size)
        require(limit > 0, "insufficient_space")
        sink = _Delta(stage, whole, parent_size, limit, floor)
        with ZipFile(sink, "w", compression=ZIP_DEFLATED, allowZip64=True) as archive:
            stage.check(SNAPSHOT)
            with os.fdopen(os.dup(stage.files[SNAPSHOT]), "rb") as snapshot:
                database_entry = _append(archive, tm.DATABASE_ARCHIVE_PATH, db_size, snapshot, ZIP_DEFLATED)
            stage.remove(SNAPSHOT)
            # Reuse the same space for the caller's independent SQLite verification.
            sink.floor += db_size
            entries, inherited_count, inherited_bytes = _media(archive, previous, records, inventory, uploads)
            manifest = dict(format=tm.BACKUP_FORMAT_VERSION, created_at=created,
                            database=dict(**database_entry, user_version=schema), uploads=entries)
            archive.writestr(tm.MANIFEST_ARCHIVE_PATH,
                             json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode())
        stage.finish("delta.bin")
        require(os.fstat(sink.fd).st_size == sink.size, "delta_changed")
        # The bytes already read are checked again from the completed ZIP.
        # Uploads created or removed after that read do not change this point.
        require(_same(uploads, None, directory), "upload_directory_changed")
        _metadata(stage, parent_hash, sink.part.hexdigest(), whole.hexdigest(), sink.floor)
        require(_free(stage.directory) > sink.floor, "insufficient_space")
        return dict(sha256=whole.hexdigest(), parent_sha256=parent_hash, delta_sha256=sink.part.hexdigest(),
                    parent_bytes=parent_size, delta_bytes=sink.size,
                    database_bytes=db_size, database_user_version=schema, created_at=created,
                    upload_count=len(entries), upload_bytes=sum(sizes.values()),
                    inherited_count=inherited_count, inherited_bytes=inherited_bytes)
