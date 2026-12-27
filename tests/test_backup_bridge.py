"""Synthetic SQLite WAL and media. No live instance or production storage."""
from contextlib import closing
from hashlib import sha256
import os
from pathlib import Path
import sqlite3
import sys
import zipfile

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import backup_bridge as bridge
import restore_drill
import takt_backup as backup

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX backup host")


@pytest.fixture
def source(tmp_path):
    data = tmp_path / "data"
    store, uploads = data / "backups", data / "uploads"
    store.mkdir(mode=0o700, parents=True)
    (uploads / "profile-avatars").mkdir(parents=True)
    parent, dest = store / "full.zip", store / "fresh.takt-backup.parts"
    old = {"uploads/stay.mp4": b"stable" * 200, "uploads/change": b"was", "uploads/grow": b"a",
           "uploads/retired": b"past", "uploads/profile-avatars/a.webp": b"avatar"}
    with closing(sqlite3.connect(data / "takt.sqlite3")) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA user_version=45;
            CREATE TABLE attachments(storage_key TEXT,size INTEGER);
            CREATE TABLE profile_avatars(storage_key TEXT);
            CREATE TABLE messages(id INTEGER);
            CREATE TABLE users(id INTEGER);
            CREATE TABLE app_sessions(id INTEGER);
            INSERT INTO messages VALUES (1);
            INSERT INTO profile_avatars VALUES ('a.webp');
        """)
        snapshot = tmp_path / "old.sqlite3"
        backup.tm.create_sqlite_snapshot(db, snapshot)
        restore_drill.fixture_zip(parent, snapshot, old)
        files = {**old, "uploads/change": b"now", "uploads/grow": b"ab", "uploads/new": b"\x00\r\n\xff"}
        del files["uploads/retired"]
        for name, payload in files.items():
            (data / name).write_bytes(payload)
            if "profile-avatars" not in name:
                db.execute("INSERT INTO attachments VALUES(?,?)", (Path(name).name, len(payload)))
        db.execute("PRAGMA user_version=47")
        db.execute("INSERT INTO messages VALUES (2)")
        db.commit()
        original = parent.read_bytes()
        yield data, parent, dest, files
        assert parent.read_bytes() == original
        assert db.execute("SELECT id FROM messages").fetchall() == [(1,), (2,)]


@pytest.mark.parametrize("zip64", [False, True])
def test_bridge_preserves_prefix_and_recovers_live_wal_and_only_current_media(source, tmp_path, monkeypatch, zip64):
    data, parent, dest, files = source
    if zip64:
        # Exercise real ZIP64 offsets/central records at a tiny threshold.
        monkeypatch.setattr(zipfile, "ZIP64_LIMIT", 512)
    info = bridge.prepare(data, parent, dest, reserve=0)
    assert {p.name for p in dest.iterdir()} == {"parent.zip", "delta.bin", "SHA256SUMS", "RESTORE.txt"}
    assert (dest / "parent.zip").samefile(parent)
    assert all(not path.stat().st_mode & 0o077 for path in [dest, *dest.iterdir()])
    delta = (dest / "delta.bin").read_bytes()
    assert info["delta_bytes"] == len(delta)
    assert info["inherited_count"] == 2
    assert info["inherited_bytes"] == len(files["uploads/stay.mp4"]) + len(b"avatar")
    assert info["parent_sha256"] == sha256(parent.read_bytes()).hexdigest()
    assert info["delta_sha256"] == sha256(delta).hexdigest()
    assert info["sha256"] == sha256(parent.read_bytes() + delta).hexdigest()
    if zip64:
        assert b"PK\x06\x06" in delta
    with backup.source_archive(dest, info["sha256"]) as (combined, _), zipfile.ZipFile(combined) as current:
        inherited = {item.filename for item in current.infolist() if item.header_offset < parent.stat().st_size}
        assert inherited == {"uploads/stay.mp4", "uploads/profile-avatars/a.webp"}
        assert "uploads/retired" not in current.namelist()
    checked = backup.inspect_backup(dest, scratch=tmp_path, restore=True, expected=info["sha256"], reserve=0)
    assert checked["database_user_version"] == 47 and checked["upload_count"] == len(files)
    recovered = Path(checked["recovered"])
    assert all((recovered / name).read_bytes() == payload for name, payload in files.items())
    with closing(sqlite3.connect(recovered / "takt.sqlite3")) as db:
        assert db.execute("SELECT id FROM messages").fetchall() == [(1,), (2,)]
    assert backup.inspect_backup(parent, scratch=tmp_path, reserve=0)["database_user_version"] == 45


def test_multiblock_snapshot_reads_online_sqlite_through_ro_uri(source, tmp_path, monkeypatch):
    data, parent, dest, files = source
    path = data / "takt.sqlite3"
    payload = bytes(range(256)) * 8500
    (data / "uploads/new").write_bytes(payload)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE payload AS SELECT zeroblob(1300000) AS content")
        db.execute("UPDATE attachments SET size=? WHERE storage_key='new'", (len(payload),))
    calls = []
    connect = sqlite3.connect

    def observe(name, *args, **kwargs):
        if str(name).startswith(path.as_uri()) or name == path:
            calls.append((str(name), kwargs.get("uri")))
        return connect(name, *args, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", observe)
    result = bridge.prepare(data, parent, dest, reserve=0)
    assert calls == [(path.as_uri() + "?mode=ro", True)]
    assert result["delta_bytes"] >= len(payload)
    assert result["upload_bytes"] == sum(map(len, files.values())) - len(files["uploads/new"]) + len(payload)
    checked = backup.inspect_backup(dest, scratch=tmp_path, expected=result["sha256"], reserve=0)
    assert checked["database_bytes"] > 1_300_000


@pytest.mark.parametrize("fault", ["schema", "missing", "fifo", "file_link", "dir_link", "hardlink", "timeout",
                                   "delta", "no_space", "disk_drop", "media_changed", "public_parent"])
def test_bridge_aborts_without_touching_old_copy(source, tmp_path, monkeypatch, fault):
    data, parent, dest, _ = source
    uploads = data / "uploads"
    if fault == "schema":
        with closing(sqlite3.connect(data / "takt.sqlite3")) as db:
            db.execute("PRAGMA user_version=46")
    elif fault == "missing":
        (uploads / "change").rename(tmp_path / "missing")
    elif fault == "fifo":
        os.mkfifo(uploads / "pipe")
    elif fault == "file_link":
        (uploads / "link").symlink_to(parent)
    elif fault == "dir_link":
        (uploads / "link").symlink_to(parent.parent, target_is_directory=True)
    elif fault == "hardlink":
        os.link(parent, uploads / "copy")
    elif fault == "timeout":
        monkeypatch.setattr(bridge, "SQLITE_SECONDS", 0)
    elif fault == "delta":
        monkeypatch.setattr(bridge, "MAX_DELTA", 64)
    elif fault == "disk_drop":
        def space(_):
            return 0 if (dest / "delta.bin").exists() and not (dest / "snapshot.tmp").exists() else 1 << 30
        monkeypatch.setattr(bridge, "_free", space)
    elif fault == "media_changed":
        original = backup.check_database

        def change(*args):
            original(*args)
            (uploads / "change").write_bytes(b"bad")
        monkeypatch.setattr(backup, "check_database", change)
    elif fault == "public_parent":
        parent.chmod(0o644)
    links = parent.stat().st_nlink
    with pytest.raises(backup.InvalidBackup):
        bridge.prepare(data, parent, dest, reserve=(1 << 61) if fault == "no_space" else 0)
    assert not dest.exists()
    assert parent.stat().st_nlink == links


def test_existing_or_external_destinations_are_not_overwritten(source, tmp_path):
    data, parent, dest, _ = source
    dest.mkdir()
    prior = dest / "delta.bin"
    prior.write_bytes(b"existing")
    for invalid in (dest, tmp_path / "outside", dest / "nested"):
        with pytest.raises((backup.InvalidBackup, FileExistsError)):
            bridge.prepare(data, parent, invalid, reserve=0)
    assert prior.read_bytes() == b"existing"
    assert list(dest.iterdir()) == [prior]


def test_cleanup_does_not_unlink_a_substituted_file(source, tmp_path, monkeypatch):
    data, parent, dest, _ = source
    original = backup.check_database

    def swap(snapshot, *args):
        original(snapshot, *args)
        snapshot.rename(tmp_path / "moved")
        snapshot.write_bytes(b"existing")
    monkeypatch.setattr(backup, "check_database", swap)
    with pytest.raises(backup.InvalidBackup):
        bridge.prepare(data, parent, dest, reserve=0)
    assert (dest / "snapshot.tmp").read_bytes() == b"existing"
    assert not (dest / "parent.zip").exists()
    assert not (dest / "RESTORE.txt").exists()


@pytest.mark.parametrize("enough", [True, False])
def test_snapshot_space_becomes_inspection_headroom_only_after_unlink(source, monkeypatch, enough):
    data, parent, dest, _ = source
    reserve = 512 * 1024**2
    floor = reserve + bridge.MARGIN
    phases = set()
    size = None

    def space(_):
        nonlocal size
        if not (dest / "delta.bin").exists():
            return floor + 1024**2
        if (dest / "snapshot.tmp").exists():
            size = (dest / "snapshot.tmp").stat().st_size
            phases.add("writing_database")
            return floor + size // 2
        phases.add("writing_media")
        return floor + size + (8192 if enough else -1)

    monkeypatch.setattr(bridge, "_free", space)
    if enough:
        result = bridge.prepare(data, parent, dest, reserve=reserve)
        assert result["database_bytes"] == size
    else:
        with pytest.raises(backup.InvalidBackup, match="insufficient_space"):
            bridge.prepare(data, parent, dest, reserve=reserve)
        assert not dest.exists()
    assert phases == {"writing_database", "writing_media"}


def test_foreign_addition_prevents_publication_and_is_never_removed(source, monkeypatch):
    data, parent, dest, _ = source
    original = backup.check_database

    def inject(*args):
        original(*args)
        (dest / "other").write_bytes(b"foreign")
    monkeypatch.setattr(backup, "check_database", inject)
    with pytest.raises(backup.InvalidBackup, match="stage_changed"):
        bridge.prepare(data, parent, dest, reserve=0)
    assert [path.name for path in dest.iterdir()] == ["other"]
    assert (dest / "other").read_bytes() == b"foreign"


def test_bridge_never_drops_last_link_if_original_is_replaced(source, monkeypatch, tmp_path):
    data, parent, dest, _ = source
    original = backup.check_database
    before = parent.read_bytes()

    def rotate(*args):
        original(*args)
        replacement = tmp_path / "new"
        replacement.write_bytes(b"replacement")
        replacement.replace(parent)
    monkeypatch.setattr(backup, "check_database", rotate)
    with pytest.raises(backup.InvalidBackup, match="stage_changed"):
        bridge.prepare(data, parent, dest, reserve=0)
    assert parent.read_bytes() == b"replacement"
    assert [path.name for path in dest.iterdir()] == ["parent.zip"]
    assert (dest / "parent.zip").read_bytes() == before
    parent.rename(tmp_path / "replacement")
    (dest / "parent.zip").rename(parent)


def test_capture_live_chat_during_new_messages_and_in_progress_files(source, tmp_path, monkeypatch):
    data, parent, target, files = source
    pending = data / 'uploads' / 'in-progress'
    pending.write_bytes(b'pending')
    original = backup.check_database

    def after_database(*args):
        original(*args)
        # A later send cannot retroactively change the selected SQLite point.
        pending.write_bytes(b'still-pending')
        (data / 'uploads/next-message').write_bytes(b'next')
        with closing(sqlite3.connect(data/'takt.sqlite3')) as newer, newer:
            newer.execute("INSERT INTO attachments VALUES('next-message',4)")

    with monkeypatch.context() as patch:
        patch.setattr(backup, 'check_database', after_database)
        status = bridge.prepare(data, parent, target, reserve=0)
    result = backup.inspect_backup(target, scratch=tmp_path, expected=status['sha256'], restore=True, reserve=0)
    recovered = Path(result['recovered'])
    assert {p.relative_to(recovered).as_posix() for p in (recovered/'uploads').rglob('*') if p.is_file()} == set(files)
    assert (data/'uploads/next-message').read_bytes() == b'next'
    assert pending.read_bytes() == b'still-pending'
    with closing(sqlite3.connect(recovered/'takt.sqlite3')) as db:
        assert db.execute("SELECT count(*) FROM attachments WHERE storage_key='next-message'").fetchone()==(0,)
