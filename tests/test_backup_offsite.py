"""Optional integration check on fake data. No network listeners, paid service, keys or account required."""
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import takt_backup as backup

pytestmark = pytest.mark.skipif(
    os.name != "posix" or not all(shutil.which(tool) for tool in ("age", "age-keygen", "sftp", "rclone")),
    reason="Optional offline transfer drill needs age, OpenSSH sftp and rclone",
)


def test_encrypted_offsite_recovery_via_local_sftp(tmp_path):
    # Keep both sides and the independent recovery key in separate, disposable directories.
    server, box, owner = (tmp_path / name for name in ("server", "box", "owner"))
    for directory in (server, box, owner):
        directory.mkdir(mode=0o700)
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path)}

    def run(*args, input=b""):
        return subprocess.run(args, cwd=tmp_path, env=env, check=True, input=input,
                              capture_output=True, timeout=45).stdout

    db = server / "takt.sqlite3"
    uploads = server / "uploads"
    (uploads / "profile-avatars").mkdir(parents=True)
    attachment = os.urandom(190_000)
    (uploads / "picture").write_bytes(attachment)
    (uploads / "profile-avatars" / "avatar").write_bytes(b"avatar")
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript("""
            PRAGMA user_version=47;
            CREATE TABLE attachments(storage_key TEXT, size INTEGER);
            INSERT INTO attachments VALUES ('picture',190000), ('picture',190000);
            CREATE TABLE profile_avatars(storage_key TEXT);
            INSERT INTO profile_avatars VALUES ('avatar');
            CREATE TABLE messages(body TEXT);
            INSERT INTO messages VALUES ('Проверка восстановления');
            CREATE TABLE users(id INTEGER);
            CREATE TABLE app_sessions(id INTEGER);
        """)
    point = server / "complete.takt-backup.zip"
    backup.tm.create_backup(db, uploads, point)
    pin = sha256(point.read_bytes()).hexdigest()
    assert backup.inspect_backup(point, scratch=server, expected=pin)["upload_count"] == 2
    run("age-keygen", "-o", "owner/key")
    recipient = run("age-keygen", "-y", "owner/key").decode().strip()
    run("age", "-r", recipient, "-o", "server/send.age", "server/complete.takt-backup.zip")

    # Direct SFTP subsystem over stdio. The remote receives only encrypted data.
    def transfer(commands):
        run("sftp", "-D", "rclone serve sftp --config /dev/null --stdio ./box",
            "-b", "-", "local.invalid", input=commands)

    transfer(b"put server/send.age partial\nrename partial snapshot.age\n")
    assert sorted(path.name for path in box.iterdir()) == ["snapshot.age"]
    assert (box / "snapshot.age").read_bytes().startswith(b"age-encryption.org/v1\n")
    transfer(b"get snapshot.age owner/received.age\n")
    run("age", "-d", "-i", "owner/key", "-o", "owner/recovered.zip", "owner/received.age")
    # A valid but older archive must not pass for the intended restore point.
    with pytest.raises(backup.InvalidBackup, match="pinned_checksum_mismatch"):
        backup.inspect_backup(owner / "recovered.zip", scratch=owner, expected="0" * 64, restore=True)
    assert not list(owner.rglob("verified.json"))
    report = backup.inspect_backup(owner / "recovered.zip", scratch=owner, expected=pin, restore=True)
    recovered = Path(report["recovered"])
    receipt = json.loads((recovered / "verified.json").read_text())
    assert receipt["sha256"] == pin and receipt["database_user_version"] == 47
    assert receipt["upload_count"] == 2
    assert (recovered / "uploads/picture").read_bytes() == attachment
    assert (recovered / "uploads/profile-avatars/avatar").read_bytes() == b"avatar"
    with closing(sqlite3.connect(recovered / "takt.sqlite3")) as restored:
        assert restored.execute("SELECT body FROM messages").fetchone() == ("Проверка восстановления",)
        assert restored.execute("SELECT count(*) FROM attachments").fetchone() == (2,)
    assert sha256(point.read_bytes()).hexdigest() == pin
