from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import stat
import tempfile
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import BinaryIO, Iterable


BACKUP_FORMAT_VERSION = 1
DATABASE_ARCHIVE_PATH = "database.sqlite3"
MANIFEST_ARCHIVE_PATH = "manifest.json"
UPLOADS_ARCHIVE_PREFIX = "uploads/"


class MaintenanceError(RuntimeError):
    pass


def utc_timestamp() -> str:
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")


def _sha256_stream(stream: BinaryIO) -> str:
    digest = hashlib.sha256()
    while chunk := stream.read(1024 * 1024):
        digest.update(chunk)
    return digest.hexdigest()


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return _sha256_stream(stream)


def _require_standalone(database: Path) -> None:
    # Never attach a prior database's journal or WAL to a newly restored file.
    # Do not remove sidecars, even empty ones. They may belong to another writer.
    if any(os.path.lexists(str(database) + suffix) for suffix in ("-wal", "-shm", "-journal")):
        raise MaintenanceError("SQLite sidecars are present. Stop all writers and check the database before recovery.")


def _readonly_database(path: Path, *, standalone: bool) -> sqlite3.Connection:
    uri = path.resolve().as_uri() + "?mode=ro"
    if standalone:
        _require_standalone(path)
        # Only a private snapshot or a confirmed offline restore target can use
        # immutable mode. It prevents opening an idle WAL database from creating SHM.
        uri += "&immutable=1"
    return sqlite3.connect(uri, uri=True, timeout=30)


def verify_sqlite_file(path: Path, *, standalone: bool = False) -> dict[str, int | str]:
    if not path.is_file():
        raise MaintenanceError(f"SQLite database is missing: {path}")
    connection = _readonly_database(path, standalone=standalone)
    try:
        integrity = str(connection.execute("PRAGMA integrity_check").fetchone()[0])
        if integrity != "ok":
            raise MaintenanceError(f"SQLite integrity check failed: {integrity}")
        foreign_keys = connection.execute("PRAGMA foreign_key_check").fetchall()
        if foreign_keys:
            raise MaintenanceError(f"SQLite foreign key check found {len(foreign_keys)} violation(s)")
        user_version = int(connection.execute("PRAGMA user_version").fetchone()[0])
    finally:
        connection.close()
    return {"integrity": integrity, "user_version": user_version, "size": path.stat().st_size}


def create_sqlite_snapshot(connection: sqlite3.Connection, destination: Path) -> dict[str, int | str]:
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{destination.name}.{uuid.uuid4().hex}.tmp")
    try:
        snapshot = sqlite3.connect(temporary)
        try:
            connection.backup(snapshot)
            snapshot.commit()
        finally:
            snapshot.close()
        result = verify_sqlite_file(temporary, standalone=True)
        os.chmod(temporary, 0o600)
        os.replace(temporary, destination)
        return result
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def _safe_upload_path(relative: Path | PurePosixPath | str) -> PurePosixPath:
    candidate = PurePosixPath(str(relative).replace("\\", "/"))
    if candidate.is_absolute() or not candidate.parts or any(part in {"", ".", ".."} for part in candidate.parts):
        raise MaintenanceError(f"Unsafe upload path: {relative}")
    return candidate


def _upload_files(upload_folder: Path) -> Iterable[tuple[Path, PurePosixPath]]:
    if not upload_folder.exists():
        return
    if upload_folder.is_symlink() or not upload_folder.is_dir():
        raise MaintenanceError(f"Upload folder must be a real directory: {upload_folder}")
    for path in sorted(upload_folder.rglob("*")):
        if path.is_symlink():
            raise MaintenanceError(f"Symlinks are not allowed in uploads: {path}")
        if path.is_file():
            yield path, _safe_upload_path(path.relative_to(upload_folder))


def _database_blob_references(database: Path) -> set[str]:
    connection = _readonly_database(database, standalone=True)
    try:
        tables = {str(row[0]) for row in connection.execute(
            "SELECT name FROM sqlite_schema WHERE type = 'table'"
        )}
        references: set[str] = set()
        if "attachments" in tables:
            for row in connection.execute("SELECT storage_key FROM attachments"):
                references.add(f"{UPLOADS_ARCHIVE_PREFIX}{_safe_upload_path(str(row[0]))}")
        if "profile_avatars" in tables:
            for row in connection.execute("SELECT storage_key FROM profile_avatars"):
                references.add(f"{UPLOADS_ARCHIVE_PREFIX}profile-avatars/{_safe_upload_path(str(row[0]))}")
        return references
    finally:
        connection.close()


def _zip_entry_digest(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> str:
    with archive.open(info, "r") as stream:
        return _sha256_stream(stream)


def create_backup(
    database: Path, uploads: Path, destination: Path, *, _offline_source: bool = False,
) -> dict[str, object]:
    database, uploads, destination = database.resolve(), uploads.resolve(), destination.resolve()
    if not database.is_file():
        raise MaintenanceError(f"SQLite database is missing: {database}")
    if destination == database or uploads == destination or uploads in destination.parents:
        raise MaintenanceError("Backup output must be outside the database and uploads folder")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="takt-backup-") as temporary_dir:
        snapshot_path = Path(temporary_dir) / DATABASE_ARCHIVE_PATH
        source = _readonly_database(database, standalone=_offline_source)
        try:
            database_info = create_sqlite_snapshot(source, snapshot_path)
        finally:
            source.close()

        upload_entries: list[dict[str, object]] = []
        upload_sources: list[tuple[Path, str]] = []
        for source_path, relative in _upload_files(uploads):
            archive_path = f"{UPLOADS_ARCHIVE_PREFIX}{relative.as_posix()}"
            upload_sources.append((source_path, archive_path))
            upload_entries.append({
                "path": archive_path,
                "size": source_path.stat().st_size,
                "sha256": sha256_file(source_path),
            })

        archived_uploads = {str(item["path"]) for item in upload_entries}
        missing = sorted(_database_blob_references(snapshot_path) - archived_uploads)
        if missing:
            raise MaintenanceError(f"Backup aborted: {len(missing)} referenced upload(s) are missing")

        manifest: dict[str, object] = {
            "format": BACKUP_FORMAT_VERSION,
            "created_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "database": {
                "path": DATABASE_ARCHIVE_PATH,
                "size": snapshot_path.stat().st_size,
                "sha256": sha256_file(snapshot_path),
                "user_version": database_info["user_version"],
            },
            "uploads": upload_entries,
        }
        temporary_archive = destination.with_name(f".{destination.name}.{uuid.uuid4().hex}.tmp")
        try:
            with zipfile.ZipFile(temporary_archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
                archive.writestr(
                    MANIFEST_ARCHIVE_PATH,
                    json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
                )
                archive.write(snapshot_path, DATABASE_ARCHIVE_PATH)
                for source_path, archive_path in upload_sources:
                    # These formats are already compressed. Preserve their exact
                    # bytes without spending CPU on another ineffective pass.
                    compressed = source_path.suffix.lower() in {
                        '.jpg', '.jpeg', '.png', '.webp', '.avif', '.heic', '.gif',
                        '.mp4', '.webm', '.mov', '.m4v', '.mp3', '.ogg', '.opus',
                        '.m4a', '.zip', '.gz', '.7z', '.rar', '.apk', '.aab',
                    }
                    archive.write(source_path, archive_path,
                                  compress_type=zipfile.ZIP_STORED if compressed else zipfile.ZIP_DEFLATED)
            verify_backup(temporary_archive)
            os.chmod(temporary_archive, 0o600)
            os.replace(temporary_archive, destination)
        except Exception:
            temporary_archive.unlink(missing_ok=True)
            raise
    return {
        "archive": str(destination),
        "database_bytes": int(manifest["database"]["size"]),  # type: ignore[index]
        "upload_count": len(upload_entries),
        "upload_bytes": sum(int(item["size"]) for item in upload_entries),
    }


def _load_manifest(archive: zipfile.ZipFile) -> tuple[dict[str, object], dict[str, zipfile.ZipInfo]]:
    infos = archive.infolist()
    names = [info.filename for info in infos]
    if len(names) != len(set(names)):
        raise MaintenanceError("Backup contains duplicate archive paths")
    info_by_name = {info.filename: info for info in infos}
    manifest_info = info_by_name.get(MANIFEST_ARCHIVE_PATH)
    # The manifest grows with the actual ZIP entries, not the uploaded bytes.
    # Retain both a per-entry budget and a hard cap against compressed JSON bombs.
    manifest_budget = min(64 * 1024 * 1024, max(1024 * 1024,
        1024 + sum(256 + 6 * len(info.filename.encode('utf-8')) for info in infos)))
    if manifest_info is None or manifest_info.file_size > manifest_budget:
        raise MaintenanceError("Backup manifest is missing or too large")
    try:
        manifest = json.loads(archive.read(manifest_info))
    except (json.JSONDecodeError, UnicodeDecodeError, zipfile.BadZipFile) as error:
        raise MaintenanceError("Backup manifest is invalid") from error
    if not isinstance(manifest, dict) or manifest.get("format") != BACKUP_FORMAT_VERSION:
        raise MaintenanceError("Unsupported backup format")
    return manifest, info_by_name


def _manifest_file(entry: object, expected_prefix: str = "") -> tuple[str, int, str]:
    if not isinstance(entry, dict):
        raise MaintenanceError("Backup manifest contains an invalid file entry")
    path, size, digest = entry.get("path"), entry.get("size"), entry.get("sha256")
    if not isinstance(path, str) or not isinstance(size, int) or size < 0:
        raise MaintenanceError("Backup manifest contains invalid file metadata")
    if not isinstance(digest, str) or len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        raise MaintenanceError("Backup manifest contains an invalid SHA-256 digest")
    if expected_prefix:
        if not path.startswith(expected_prefix):
            raise MaintenanceError("Backup upload path is outside its namespace")
        _safe_upload_path(path[len(expected_prefix):])
    elif path != DATABASE_ARCHIVE_PATH:
        raise MaintenanceError("Backup database path is invalid")
    return path, size, digest


def verify_backup(archive_path: Path, *, scratch: Path | None = None) -> dict[str, object]:
    archive_path = archive_path.resolve()
    if not archive_path.is_file():
        raise MaintenanceError(f"Backup archive is missing: {archive_path}")
    try:
        with zipfile.ZipFile(archive_path, "r") as archive, tempfile.TemporaryDirectory(
            prefix="takt-verify-", dir=scratch
        ) as temporary_dir:
            manifest, info_by_name = _load_manifest(archive)
            database_entry = manifest.get("database")
            database_path, database_size, database_digest = _manifest_file(database_entry)
            upload_entries = manifest.get("uploads")
            if not isinstance(upload_entries, list):
                raise MaintenanceError("Backup upload list is invalid")
            normalized_uploads = [_manifest_file(entry, UPLOADS_ARCHIVE_PREFIX) for entry in upload_entries]
            expected_names = {MANIFEST_ARCHIVE_PATH, database_path, *(path for path, _, _ in normalized_uploads)}
            if set(info_by_name) != expected_names:
                raise MaintenanceError("Backup contains unlisted or missing files")
            for path, expected_size, expected_digest in [(database_path, database_size, database_digest), *normalized_uploads]:
                info = info_by_name[path]
                mode = info.external_attr >> 16
                if mode and not stat.S_ISREG(mode):
                    raise MaintenanceError(f"Backup entry is not a regular file: {path}")
                if info.file_size != expected_size or _zip_entry_digest(archive, info) != expected_digest:
                    raise MaintenanceError(f"Backup checksum mismatch: {path}")
            database_copy = Path(temporary_dir) / DATABASE_ARCHIVE_PATH
            with archive.open(database_path, "r") as source, database_copy.open("wb") as destination:
                shutil.copyfileobj(source, destination, length=1024 * 1024)
            database_info = verify_sqlite_file(database_copy, standalone=True)
            archived_uploads = {path for path, _, _ in normalized_uploads}
            missing = sorted(_database_blob_references(database_copy) - archived_uploads)
            if missing:
                raise MaintenanceError(f"Backup is incomplete: {len(missing)} referenced upload(s) are missing")
            return {
                "archive": str(archive_path),
                "created_at": manifest.get("created_at"),
                "database_bytes": database_size,
                "database_user_version": database_info["user_version"],
                "upload_count": len(normalized_uploads),
                "upload_bytes": sum(size for _, size, _ in normalized_uploads),
            }
    except zipfile.BadZipFile as error:
        raise MaintenanceError("Backup archive is not a valid ZIP file") from error


def _extract_verified_backup(archive_path: Path, database_target: Path, uploads_target: Path) -> None:
    with zipfile.ZipFile(archive_path, "r") as archive:
        manifest, info_by_name = _load_manifest(archive)
        database_path, _, _ = _manifest_file(manifest.get("database"))
        upload_entries = manifest.get("uploads")
        if not isinstance(upload_entries, list):
            raise MaintenanceError("Backup upload list is invalid")
        with archive.open(info_by_name[database_path], "r") as source, database_target.open("wb") as destination:
            shutil.copyfileobj(source, destination, length=1024 * 1024)
        for entry in upload_entries:
            archive_path_value, _, _ = _manifest_file(entry, UPLOADS_ARCHIVE_PREFIX)
            relative = _safe_upload_path(archive_path_value[len(UPLOADS_ARCHIVE_PREFIX):])
            destination = uploads_target.joinpath(*relative.parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info_by_name[archive_path_value], "r") as source, destination.open("wb") as output:
                shutil.copyfileobj(source, output, length=1024 * 1024)


def restore_backup(
    archive: Path,
    database: Path,
    uploads: Path,
    *,
    confirm_app_stopped: bool,
) -> dict[str, object]:
    if not confirm_app_stopped:
        raise MaintenanceError("Restore requires confirmation that the application is stopped")
    # resolve() would otherwise erase evidence of a symlink at either target.
    if database.is_symlink() or uploads.is_symlink():
        raise MaintenanceError("Restore targets must not be symbolic links")
    archive, database, uploads = archive.resolve(), database.resolve(), uploads.resolve()
    if database == archive or uploads == archive or uploads in archive.parents:
        raise MaintenanceError("Restore archive must be outside the target database and uploads folder")
    if uploads.parent == uploads or database.parent == database or uploads in database.parents:
        raise MaintenanceError("Restore target paths are too broad or overlap")
    _require_standalone(database)
    if uploads.exists() and not uploads.is_dir():
        raise MaintenanceError("Restore uploads target must be a directory")
    verification = verify_backup(archive)
    database.parent.mkdir(parents=True, exist_ok=True)
    uploads.parent.mkdir(parents=True, exist_ok=True)
    lock_path = database.parent / ".takt-restore.lock"
    try:
        lock_descriptor = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError as error:
        raise MaintenanceError(f"Another restore may be running: {lock_path}") from error
    os.close(lock_descriptor)

    token = f"{utc_timestamp()}-{uuid.uuid4().hex[:8]}"
    staged_database = database.parent / f".{database.name}.restore-{token}"
    staged_uploads = Path(tempfile.mkdtemp(prefix=f".{uploads.name}.restore-{token}-", dir=uploads.parent))
    old_database = database.parent / f".{database.name}.previous-{token}"
    old_uploads = uploads.parent / f".{uploads.name}.previous-{token}"
    pre_restore_backup: Path | None = None
    database_moved = uploads_moved = database_installed = uploads_installed = False
    try:
        _extract_verified_backup(archive, staged_database, staged_uploads)
        verify_sqlite_file(staged_database, standalone=True)
        if database.exists():
            backup_dir = database.parent / "backups"
            backup_dir.mkdir(parents=True, exist_ok=True)
            pre_restore_backup = backup_dir / f"pre-restore-{token}.takt-backup.zip"
            create_backup(database, uploads, pre_restore_backup, _offline_source=True)
        _require_standalone(database)
        if database.exists():
            os.replace(database, old_database)
            database_moved = True
        if uploads.exists():
            os.replace(uploads, old_uploads)
            uploads_moved = True
        os.replace(staged_database, database)
        database_installed = True
        os.replace(staged_uploads, uploads)
        uploads_installed = True
        os.chmod(database, 0o600)
        verify_sqlite_file(database, standalone=True)
    except Exception:
        if database_installed:
            database.unlink(missing_ok=True)
        if database_moved:
            os.replace(old_database, database)
        if uploads_installed and uploads.exists():
            shutil.rmtree(uploads)
        if uploads_moved:
            os.replace(old_uploads, uploads)
        raise
    finally:
        staged_database.unlink(missing_ok=True)
        if staged_uploads.exists():
            shutil.rmtree(staged_uploads)
        lock_path.unlink(missing_ok=True)
    old_database.unlink(missing_ok=True)
    if old_uploads.exists():
        shutil.rmtree(old_uploads)
    return {
        **verification,
        "database": str(database),
        "uploads": str(uploads),
        "pre_restore_backup": str(pre_restore_backup) if pre_restore_backup else None,
    }


def _path(value: str) -> Path:
    return Path(value).expanduser()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Create, verify, and restore Takt data backups.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    backup = subparsers.add_parser("backup", help="Create a verified SQLite and uploads archive.")
    backup.add_argument("--database", type=_path, required=True)
    backup.add_argument("--uploads", type=_path, required=True)
    backup.add_argument("--output", type=_path, required=True)

    verify = subparsers.add_parser("verify", help="Verify checksums, SQLite integrity, and blob references.")
    verify.add_argument("--archive", type=_path, required=True)

    restore = subparsers.add_parser("restore", help="Restore a verified archive while the app is stopped.")
    restore.add_argument("--archive", type=_path, required=True)
    restore.add_argument("--database", type=_path, required=True)
    restore.add_argument("--uploads", type=_path, required=True)
    restore.add_argument("--confirm-app-stopped", action="store_true")
    restore.add_argument("--yes", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == "backup":
            result = create_backup(arguments.database, arguments.uploads, arguments.output)
        elif arguments.command == "verify":
            result = verify_backup(arguments.archive)
        else:
            if not arguments.yes:
                raise MaintenanceError("Restore is destructive; pass --yes after checking the target paths")
            result = restore_backup(
                arguments.archive,
                arguments.database,
                arguments.uploads,
                confirm_app_stopped=arguments.confirm_app_stopped,
            )
    except MaintenanceError as error:
        parser.exit(2, f"error: {error}\n")
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
