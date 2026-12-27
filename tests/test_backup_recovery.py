"""All files are fresh synthetic inputs. No mounted store or operator keys."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import sys
from zipfile import ZipFile, ZipInfo

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import backup_rotation as rotation
import restore_drill
import takt_backup as backup

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX recovery hosts")


def seed(folder, files=None):
    db = folder / "source.sqlite3"
    with closing(sqlite3.connect(db)) as connection:
        connection.executescript("""
            PRAGMA user_version=45;
            CREATE TABLE attachments(storage_key TEXT, size INTEGER);
            INSERT INTO attachments VALUES ('old', 3), ('new', 3);
            CREATE TABLE messages(id INTEGER);
            CREATE TABLE users(id INTEGER);
            CREATE TABLE app_sessions(id INTEGER);
            CREATE TABLE profile_avatars(storage_key TEXT);
            INSERT INTO profile_avatars VALUES ('ava');
        """)
    parent = folder / "older.takt-backup.zip"
    previous = {"uploads/old": b"old", "uploads/new": b"was", "uploads/retired": b"removed",
                "uploads/profile-avatars/ava": b"avatar"}
    restore_drill.fixture_zip(parent, db, previous)
    current = {"uploads/old": b"old", "uploads/new": b"new", "uploads/profile-avatars/ava": b"avatar"}
    if files is not None:
        files(current)
    target = folder / "synthetic.takt-backup.parts"
    pin = restore_drill.fixture_zip(target, db, current, parent=parent)
    return target, pin


def test_stream_recovery_uses_last_directory_and_preserves_all_inputs(tmp_path):
    path, pin = seed(tmp_path)
    with (path / "RESTORE.txt").open("a") as instructions:
        instructions.write(f"touch '{tmp_path / 'must-not-run'}'\n")
    original = {item.name: item.read_bytes() for item in path.iterdir()}
    with backup.source_archive(path) as (stream, digest):
        stream.seek(len(original["parent.zip"]) - 8)
        assert stream.read(16) == original["parent.zip"][-8:] + original["delta.bin"][:8]
        assert stream.seek(-8, 2) == stream.size - 8 and stream.read() == original["delta.bin"][-8:]
        with ZipFile(stream) as archive:
            assert archive.getinfo("uploads/old").header_offset < stream.lengths[0]
            assert archive.getinfo("uploads/new").header_offset >= stream.lengths[0]
            assert "uploads/retired" not in archive.namelist()
    assert digest == pin
    (tmp_path / "takt.sqlite3").write_bytes(b"existing")
    report = backup.inspect_backup(path, scratch=tmp_path, expected=pin, restore=True)
    recovered = Path(report.pop("recovered"))
    assert report["database_user_version"] == 45 and report["upload_count"] == 3
    assert report == json.loads((recovered / "verified.json").read_text())
    assert (tmp_path / "takt.sqlite3").read_bytes() == b"existing"
    assert (recovered / "uploads/new").read_bytes() == b"new"
    assert (recovered / "uploads/profile-avatars/ava").read_bytes() == b"avatar"
    assert not (recovered / "uploads/retired").exists()
    assert not (tmp_path / "must-not-run").exists()
    assert not recovered.stat().st_mode & 0o077
    assert all(not f.stat().st_mode & 0o077 for f in recovered.rglob("*") if f.is_file())
    assert original == {item.name: item.read_bytes() for item in path.iterdir()}
    assert backup.inspect_backup(path, scratch=tmp_path) == report
    assert backup.inspect_backup(tmp_path / "older.takt-backup.zip", scratch=tmp_path)["upload_count"] == 4


@pytest.mark.parametrize("part", (*backup.PARTS, "SHA256SUMS", "RESTORE.txt"))
def test_changed_backup_or_metadata_is_rejected(tmp_path, part):
    path, _ = seed(tmp_path)
    target = path / part
    target.write_bytes(b"?" + target.read_bytes()[1:])
    with pytest.raises(backup.InvalidBackup):
        backup.inspect_backup(path, scratch=tmp_path, restore=True)
    assert not list(tmp_path.glob("takt-recovered-*"))


@pytest.mark.parametrize("modify", [
    lambda files: files.pop("uploads/new"),
    lambda files: files.pop("uploads/profile-avatars/ava"),
    lambda files: files.update({"uploads/old": b"wrong size"}),
    lambda files: files.update({"uploads/x/../../outside": b"outside"}),
    lambda files: files.update({"uploads/a\\..\\outside": b"outside"}),
    lambda files: files.update({"uploads/A:/escape": b"outside"}),
    lambda files: files.update({"uploads/a//b": b"collision"}),
    lambda files: files.update({"uploads/old/x": b"collision"}),
])
def test_invalid_references_and_unsafe_upload_names_do_not_recover(tmp_path, modify):
    path, _ = seed(tmp_path, modify)
    with pytest.raises((backup.InvalidBackup, backup.tm.MaintenanceError)):
        backup.inspect_backup(path, scratch=tmp_path, restore=True)
    assert not (tmp_path / "outside").exists()
    assert not list(tmp_path.glob("takt-recovered-*/verified.json"))


def test_rejects_pinned_mismatch_resource_overrun_and_symlinks(tmp_path):
    path, _ = seed(tmp_path)
    for opts in (dict(limit=1), dict(reserve=1 << 62), dict(expected="0" * 64)):
        with pytest.raises(backup.InvalidBackup):
            backup.inspect_backup(path, scratch=tmp_path, restore=True, **opts)
    with pytest.raises(backup.InvalidBackup):
        backup.inspect_backup(path, scratch=path)
    link = tmp_path / "link"
    link.symlink_to(path)
    with pytest.raises(backup.InvalidBackup):
        backup.inspect_backup(link, scratch=tmp_path)
    assert not list(tmp_path.glob("takt-recovered-*"))


def test_unsafe_zip_metadata_and_broken_sqlite_are_blocked(tmp_path):
    database = tmp_path / "source"
    with closing(sqlite3.connect(database)) as connection:
        connection.executescript("""
            PRAGMA user_version=45;
            CREATE TABLE parent(id INTEGER PRIMARY KEY);
            CREATE TABLE child(id INTEGER REFERENCES parent);
            INSERT INTO child VALUES(1);
        """)
    path = tmp_path / "invalid.takt-backup.zip"
    restore_drill.fixture_zip(path, database, {})
    with pytest.raises(backup.InvalidBackup, match="sqlite_foreign_keys_failed"):
        backup.inspect_backup(path, scratch=tmp_path)
    unsafe = tmp_path / "unsafe.takt-backup.zip"
    with ZipFile(path) as src, ZipFile(unsafe, "w") as dst:
        for member in src.infolist():
            info = ZipInfo(member.filename)
            info.external_attr = 0o120777 << 16
            dst.writestr(info, src.read(member))
    with pytest.raises(backup.InvalidBackup, match="unsafe_member"):
        backup.inspect_backup(unsafe, scratch=tmp_path)


def test_external_copy_needs_pinned_separate_protected_store_and_never_replaces(tmp_path, monkeypatch):
    source, pin = seed(tmp_path)
    store = tmp_path / "protected"
    store.mkdir(mode=0o700)
    with pytest.raises(backup.InvalidBackup, match="protected_storage"):
        rotation.stage(source, store, tmp_path, pin)
    with pytest.raises(backup.InvalidBackup, match="same_volume"):
        rotation.stage(source, store, tmp_path, pin, protected=True)
    monkeypatch.setattr(rotation, "separate_volume", lambda *args: None)
    with pytest.raises(backup.InvalidBackup, match="pinned_checksum"):
        rotation.stage(source, store, tmp_path, "1" * 64, protected=True)
    assert not list(store.iterdir())
    report = rotation.stage(source, store, tmp_path, pin, protected=True)
    assert report["verified"] and report["sha256"] == pin
    copied = next(store.iterdir())
    assert {f.name: f.read_bytes() for f in copied.iterdir()} == {f.name: f.read_bytes() for f in source.iterdir()}
    with pytest.raises(FileExistsError):
        rotation.stage(source, store, tmp_path, pin, protected=True)


def test_external_rotation_stays_blocked_without_recent_recovery_and_keys(tmp_path):
    source, pin = seed(tmp_path)
    store = tmp_path / "private"
    store.mkdir(mode=0o700)
    now = datetime.now(timezone.utc) + timedelta(hours=1)
    original = tmp_path / "older.takt-backup.zip"
    files = []
    for age in (0, 1, 2, 3, 9, 10, 11, 12, 42, 50, 70, 400):
        path = tmp_path / f"generated-{age}"
        with ZipFile(original) as src, ZipFile(path, "w") as dest:
            for name in src.namelist():
                content = src.read(name)
                if name == "manifest.json":
                    record = json.loads(content)
                    record["created_at"] = (now - timedelta(days=age)).isoformat()
                    content = json.dumps(record)
                dest.writestr(name, content)
        digest = sha256(path.read_bytes()).hexdigest()
        with backup.private_file(store / (digest + ".takt-backup.zip")) as copy:
            copy.write(path.read_bytes())
        files.append(digest)
    state = rotation.plan(store, tmp_path, now=now)
    assert not state["review"] and set(state["blocked"]) == {"missing_recent_recovery", "key_copies_unconfirmed"}
    recovered = backup.inspect_backup(store / (files[0] + ".takt-backup.zip"), scratch=tmp_path, restore=True)
    receipt = Path(recovered["recovered"]) / "verified.json"
    plan = rotation.plan(store, tmp_path, now=now, receipt=receipt, key_copies=True)
    assert not plan["blocked"] and files[-1] in plan["review"] and plan["review_bytes"] > 0
    assert not set(files[:4]) & set(plan["review"])
    assert len(list(store.iterdir())) == len(files)
    os.link(store / (files[-1] + ".takt-backup.zip"), tmp_path / "pinned")
    assert files[-1] not in rotation.plan(store, tmp_path, now=now, receipt=receipt, key_copies=True)["review"]
    (store / "incomplete.takt-backup.zip").write_bytes(b"damaged")
    plan = rotation.plan(store, tmp_path, now=now, receipt=receipt, key_copies=True)
    assert "unverified_backup" in plan["blocked"] and not plan["review"]
    assert len(list(store.iterdir())) == len(files) + 1


@pytest.mark.parametrize("suffix", ["-wal", "-shm", "-journal"])
def test_existing_restore_refuses_sidecars_before_touching_files(tmp_path, suffix):
    db = tmp_path / "takt.sqlite3"
    sidecar = Path(str(db) + suffix)
    sidecar.write_bytes(b"do not overwrite")
    with pytest.raises(backup.tm.MaintenanceError, match="sidecars"):
        backup.tm.restore_backup(tmp_path / "unused.zip", db, tmp_path / "uploads", confirm_app_stopped=True)
    assert list(tmp_path.iterdir()) == [sidecar] and sidecar.read_bytes() == b"do not overwrite"


def test_legacy_restore_refuses_symlink_before_resolving_target(tmp_path):
    path = tmp_path / "alias"
    path.symlink_to(tmp_path / "live.sqlite3")
    with pytest.raises(backup.tm.MaintenanceError, match="symbolic links"):
        backup.tm.restore_backup(tmp_path / "unused.zip", path, tmp_path / "uploads", confirm_app_stopped=True)
    assert path.is_symlink() and not path.exists()


def test_wal_snapshot_includes_committed_writes_without_leaking_temp_sidecars(tmp_path):
    source = tmp_path / "source #?.sqlite3"
    snapshot = tmp_path / "snapshot.sqlite3"
    with closing(sqlite3.connect(source)) as db:
        assert db.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        db.executescript("CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES(42);")
        assert Path(str(source) + "-wal").stat().st_size > 0
        backup.tm.create_sqlite_snapshot(db, snapshot)
    with closing(sqlite3.connect(snapshot.as_uri()+"?mode=ro&immutable=1", uri=True)) as check_db:
        assert check_db.execute("SELECT * FROM fixture").fetchone() == (42,)
    assert backup.tm.verify_sqlite_file(snapshot, standalone=True)["integrity"] == "ok"
    assert set(tmp_path.iterdir()) == {source, snapshot}
