"""Small synthetic backups for Windows and POSIX recovery hosts."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import restore_drill
import takt_backup as backup


MEDIA = "7" * 64 + ".mp4"
AVATAR = "123-" + "f" * 32 + ".webp"
BINARY = b"\x00\x1a\r\n\n\xff\x80"


def snapshot(tmp_path, extra=(), *, split=False):
    db = tmp_path / "source.sqlite3"
    with closing(sqlite3.connect(db)) as connection, connection:
        connection.executescript("""
            PRAGMA user_version=45;
            CREATE TABLE attachments(storage_key TEXT, size INTEGER);
            CREATE TABLE profile_avatars(storage_key TEXT);
            CREATE TABLE messages(id INTEGER);
            CREATE TABLE users(id INTEGER);
            CREATE TABLE app_sessions(id INTEGER);
        """)
        connection.execute("INSERT INTO attachments VALUES (?,?)", (MEDIA, len(BINARY)))
        connection.execute("INSERT INTO profile_avatars VALUES (?)", (AVATAR,))
    files = {"uploads/" + MEDIA: BINARY, "uploads/profile-avatars/" + AVATAR: b"avatar"}
    files.update({"uploads/" + name: b"extra" for name in extra})
    archive = tmp_path / "full.zip"
    pin = restore_drill.fixture_zip(archive, db, files)
    if split:
        parts = tmp_path / "split.parts"
        pin = restore_drill.fixture_zip(parts, db, files, parent=archive)
        archive = parts
    scratch = tmp_path / "тест #1"
    scratch.mkdir()
    return archive, pin, scratch


@pytest.mark.parametrize("split", [False, True])
def test_close_snapshot_before_sqlite_and_preserve_existing_copies(tmp_path, monkeypatch, split):
    archive, pin, scratch = snapshot(tmp_path, ["images/Медиа.2.JPG"], split=split)
    monkeypatch.setattr(backup, "_WINDOWS", True)
    stream, check = backup.stream_member, backup.check_database
    writers = []

    def capture(archive, record, output=None):
        if record[0] == backup.tm.DATABASE_ARCHIVE_PATH:
            writers.append(output)
        stream(archive, record, output)

    def reopen(*args):
        assert writers[-1].closed
        check(*args)

    monkeypatch.setattr(backup, "stream_member", capture)
    monkeypatch.setattr(backup, "check_database", reopen)
    original = (tmp_path / "full.zip").read_bytes()
    backup.inspect_backup(archive, scratch=scratch, expected=pin)
    assert not list(scratch.iterdir())
    targets = []
    for _ in range(2):
        result = backup.inspect_backup(archive, scratch=scratch, restore=True, expected=pin)
        target = Path(result["recovered"])
        assert target.parent == scratch and target not in targets
        targets.append(target)
        assert (target / "uploads" / MEDIA).read_bytes() == BINARY
        assert (target / "uploads/profile-avatars" / AVATAR).read_bytes() == b"avatar"
        assert (target / "uploads/images/Медиа.2.JPG").read_bytes() == b"extra"
    assert (targets[0] / "verified.json").is_file()
    assert (tmp_path / "full.zip").read_bytes() == original


@pytest.mark.parametrize("names", [
    ["NUL.mov"], ["cOn .txt"], ["COM¹.log"], ["LPT9/x"], ["CONOUT$"], ["odd./item"],
    ["bad "], ["stream:other"], ["x?y"], ["a" * 256], ["A.JPG", "a.jpg"],
    ["dir/photo", "DIR"], ["folder", "Folder/x"], ["Album/a", "album/b"],
])
def test_windows_refuses_aliases_before_staging(tmp_path, monkeypatch, names):
    archive, pin, scratch = snapshot(tmp_path, names)
    monkeypatch.setattr(backup, "_WINDOWS", True)
    with pytest.raises(backup.InvalidBackup):
        backup.inspect_backup(archive, scratch=scratch, restore=True, expected=pin)
    assert not list(scratch.iterdir())


@pytest.mark.skipif(os.name != "posix", reason="case-sensitive POSIX paths")
def test_posix_archive_keeps_distinct_names(tmp_path):
    archive, pin, scratch = snapshot(tmp_path, ["A.JPG", "a.jpg", "con.txt"])
    assert backup.inspect_backup(archive, scratch=scratch, expected=pin)["upload_count"] == 5


def test_private_binary_create_never_overwrites(tmp_path, monkeypatch):
    path = tmp_path / "prior.zip"
    original_open = os.open
    flag = getattr(os, "O_BINARY", 1 << 29)

    def binary_open(path, flags, mode):
        assert flags & flag
        return original_open(path, flags if os.name == "nt" else flags & ~flag, mode)

    with monkeypatch.context() as patch:
        patch.setattr(os, "O_BINARY", flag, raising=False)
        patch.setattr(os, "open", binary_open)
        with backup.private_file(path) as output:
            output.write(BINARY)
        with pytest.raises(FileExistsError):
            backup.private_file(path)
    assert path.read_bytes() == BINARY


@pytest.mark.parametrize("operation", ["stream_member", "check_database"])
def test_verify_cleans_own_temporary_file_only(tmp_path, monkeypatch, operation):
    archive, pin, scratch = snapshot(tmp_path)
    prior = scratch / "takt-check-existing"
    prior.write_bytes(BINARY)

    def fail(*args):
        raise backup.InvalidBackup("sqlite_error")

    monkeypatch.setattr(backup, operation, fail)
    with pytest.raises(backup.InvalidBackup, match="sqlite_error"):
        backup.inspect_backup(archive, scratch=scratch, expected=pin)
    assert list(scratch.iterdir()) == [prior]
    assert prior.read_bytes() == BINARY


def test_replaced_snapshot_is_not_removed_or_accepted(tmp_path, monkeypatch):
    archive, pin, scratch = snapshot(tmp_path)
    saved = []

    def replace(database, *args):
        database.rename(scratch / "original")
        database.write_bytes(BINARY)
        saved.append(database)

    monkeypatch.setattr(backup, "check_database", replace)
    with pytest.raises(backup.InvalidBackup, match="snapshot_changed"):
        backup.inspect_backup(archive, scratch=scratch, expected=pin)
    assert saved[0].read_bytes() == BINARY


def test_windows_rejects_reserved_output_and_non_directory(tmp_path, monkeypatch):
    archive, pin, scratch = snapshot(tmp_path)
    monkeypatch.setattr(backup, "_WINDOWS", True)
    for directory in (archive, scratch / "Lpt2.txt", scratch / "bad."):
        with pytest.raises(backup.InvalidBackup, match="unsafe_path"):
            backup.inspect_backup(archive, scratch=directory, expected=pin)
    assert not list(scratch.iterdir())
