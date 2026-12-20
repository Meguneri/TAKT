import sqlite3
import zipfile
from pathlib import Path

import pytest

import app as app_module
import takt_maintenance as maintenance
from app import DATABASE_SCHEMA_VERSION, create_app
from takt_maintenance import MaintenanceError, create_backup, restore_backup, verify_backup, verify_sqlite_file


def test_backup_stores_compressed_media_losslessly_and_compresses_database(tmp_path):
    make_app(tmp_path)
    database, uploads = tmp_path / 'takt.sqlite3', tmp_path / 'uploads'
    uploads.mkdir(exist_ok=True)
    original = bytes(range(256)) * 100
    (uploads / 'photo.jpg').write_bytes(original)
    (uploads / 'notes.txt').write_text('message\n' * 1000)
    destination = tmp_path / 'backup.zip'
    create_backup(database, uploads, destination)
    assert verify_backup(destination)['upload_count'] == 2
    with zipfile.ZipFile(destination) as archive:
        assert archive.getinfo('uploads/photo.jpg').compress_type == zipfile.ZIP_STORED
        assert archive.read('uploads/photo.jpg') == original
        assert archive.getinfo('uploads/notes.txt').compress_type == zipfile.ZIP_DEFLATED
        assert archive.getinfo(maintenance.DATABASE_ARCHIVE_PATH).compress_type == zipfile.ZIP_DEFLATED


def test_failed_snapshot_removes_only_its_incomplete_file(tmp_path):
    class BrokenConnection:
        def backup(self, _snapshot):
            raise sqlite3.OperationalError('disk full')
    destination = tmp_path / 'backup.sqlite3'
    destination.write_bytes(b'previous verified snapshot')
    with pytest.raises(sqlite3.OperationalError, match='disk full'):
        maintenance.create_sqlite_snapshot(BrokenConnection(), destination)
    assert destination.read_bytes() == b'previous verified snapshot'
    assert list(tmp_path.iterdir()) == [destination]


def test_backup_with_large_manifest_preserves_integrity(tmp_path, monkeypatch):
    make_app(tmp_path)
    empty = tmp_path / 'empty-fixture'
    empty.write_bytes(b'')
    monkeypatch.setattr(maintenance, '_upload_files', lambda _root: (
        (empty, Path(f'{index:032x}.bin')) for index in range(10000)))
    archive = tmp_path / 'many-files.zip'
    result = create_backup(tmp_path / 'takt.sqlite3', tmp_path / 'uploads', archive)
    assert result['upload_count'] == 10000
    assert verify_backup(archive)['upload_count'] == 10000
    with zipfile.ZipFile(archive) as source:
        assert source.getinfo('manifest.json').file_size > 1024 * 1024


def test_manifest_budget_is_not_unbounded(tmp_path):
    archive = tmp_path / 'oversized.zip'
    with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED) as output:
        output.writestr('manifest.json', b' ' * (2 * 1024 * 1024))
    with pytest.raises(MaintenanceError, match='too large'):
        verify_backup(archive)


def make_app(tmp_path: Path, database_name: str = "takt.sqlite3"):
    return create_app({
        "TESTING": True,
        "DEMO_MODE": False,
        "DATABASE": str(tmp_path / database_name),
        "UPLOAD_FOLDER": str(tmp_path / "uploads"),
        "BACKUP_FOLDER": str(tmp_path / "backups"),
        "SECRET_KEY": "maintenance-test-secret",
    })


def create_legacy_database(path: Path) -> None:
    connection = sqlite3.connect(path)
    connection.execute(
        """CREATE TABLE users (
          id INTEGER PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          avatar TEXT NOT NULL,
          created_at TEXT NOT NULL
        )"""
    )
    connection.execute(
        "INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (1, 'legacy', 'До миграции', 'ДМ', '2026-01-01T00:00:00+00:00')"
    )
    connection.commit()
    connection.close()


def seed_blob_references(database: Path, uploads: Path) -> None:
    attachment = b"takt attachment\n"
    avatar = b"avatar bytes\n"
    uploads.mkdir(parents=True, exist_ok=True)
    (uploads / "attachment.bin").write_bytes(attachment)
    avatar_dir = uploads / "profile-avatars"
    avatar_dir.mkdir()
    (avatar_dir / "avatar.png").write_bytes(avatar)
    connection = sqlite3.connect(database)
    connection.execute(
        "INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (1, 'backup_user', 'До копии', 'ДК', '2026-01-01T00:00:00+00:00')"
    )
    connection.execute(
        "INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Backup chat', 'direct', 'B', '2026-01-01T00:00:00+00:00')"
    )
    connection.execute(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (1, 1, 'member', '2026-01-01T00:00:00+00:00')"
    )
    connection.execute(
        """INSERT INTO attachments
           (id, chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at)
           VALUES (1, 1, 1, 'attachment.bin', 'attachment.bin', 'application/octet-stream', ?, 'file', '2026-01-01T00:00:00+00:00')""",
        (len(attachment),),
    )
    connection.execute(
        """INSERT INTO profile_avatars (user_id, storage_key, content_type, size, updated_at)
           VALUES (1, 'avatar.png', 'image/png', ?, '2026-01-01T00:00:00+00:00')""",
        (len(avatar),),
    )
    connection.commit()
    connection.close()


def test_backup_is_verified_and_restore_is_recoverable(tmp_path):
    make_app(tmp_path)
    database, uploads = tmp_path / "takt.sqlite3", tmp_path / "uploads"
    seed_blob_references(database, uploads)
    archive = tmp_path / "backups" / "takt-backup.zip"

    created = create_backup(database, uploads, archive)
    verified = verify_backup(archive)
    assert created["upload_count"] == verified["upload_count"] == 2
    assert verified["database_user_version"] == DATABASE_SCHEMA_VERSION

    connection = sqlite3.connect(database)
    connection.execute("UPDATE users SET display_name = 'После копии' WHERE id = 1")
    connection.commit()
    connection.close()
    (uploads / "attachment.bin").write_bytes(b"changed")

    restored = restore_backup(archive, database, uploads, confirm_app_stopped=True)
    assert Path(str(restored["pre_restore_backup"])).is_file()
    verify_backup(Path(str(restored["pre_restore_backup"])))
    connection = sqlite3.connect(database)
    assert connection.execute("SELECT display_name FROM users WHERE id = 1").fetchone()[0] == "До копии"
    connection.close()
    assert (uploads / "attachment.bin").read_bytes() == b"takt attachment\n"
    assert (uploads / "profile-avatars" / "avatar.png").read_bytes() == b"avatar bytes\n"


def test_backup_rejects_tampering_and_missing_referenced_uploads(tmp_path):
    make_app(tmp_path)
    database, uploads = tmp_path / "takt.sqlite3", tmp_path / "uploads"
    seed_blob_references(database, uploads)
    archive = tmp_path / "backup.zip"
    create_backup(database, uploads, archive)

    corrupted = tmp_path / "corrupted.zip"
    with zipfile.ZipFile(archive, "r") as source, zipfile.ZipFile(corrupted, "w") as target:
        for info in source.infolist():
            data = source.read(info)
            if info.filename == "uploads/attachment.bin":
                data += b"tampered"
            target.writestr(info, data)
    with pytest.raises(MaintenanceError, match="checksum mismatch"):
        verify_backup(corrupted)

    (uploads / "attachment.bin").unlink()
    with pytest.raises(MaintenanceError, match="referenced upload"):
        create_backup(database, uploads, tmp_path / "incomplete.zip")

    with pytest.raises(MaintenanceError, match="outside"):
        create_backup(database, uploads, uploads / "unsafe-backup.zip")


def test_existing_sqlite_is_snapshotted_and_migrated_transactionally(tmp_path):
    database = tmp_path / "legacy.sqlite3"
    create_legacy_database(database)
    make_app(tmp_path, database.name)

    assert verify_sqlite_file(database)["user_version"] == DATABASE_SCHEMA_VERSION
    backups = list((tmp_path / "backups").glob(f"pre-migration-v0-to-v{DATABASE_SCHEMA_VERSION}-*.sqlite3"))
    assert len(backups) == 1
    assert verify_sqlite_file(backups[0])["user_version"] == 0
    connection = sqlite3.connect(database)
    assert connection.execute(
        "SELECT name FROM schema_migrations WHERE version = ?", (DATABASE_SCHEMA_VERSION,)
    ).fetchone()[0] == "0045_account_identity"
    connection.close()


def test_vps_appearance_and_album_migrations_survive_upgrade_and_restart(tmp_path):
    make_app(tmp_path)
    path = tmp_path / "takt.sqlite3"
    with sqlite3.connect(path) as db:
        db.execute("INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'migration','Migration','M','now')")
        db.execute("DROP TABLE user_appearance_settings")
        db.execute("""CREATE TABLE user_appearance_settings (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            theme TEXT NOT NULL CHECK (theme IN ('dark','graphite','cosmos','kda-firestar','light')),
            message_color TEXT NOT NULL, updated_at TEXT NOT NULL)""")
        db.execute("INSERT INTO user_appearance_settings VALUES (1,'kda-firestar','rose','before')")
        db.execute("DELETE FROM schema_migrations WHERE version >= 42")
        db.execute("INSERT OR REPLACE INTO schema_migrations VALUES(41,'0041_media_group_parts','before')")
        db.execute("PRAGMA user_version=41")
    make_app(tmp_path)
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == DATABASE_SCHEMA_VERSION
        assert db.execute("SELECT * FROM user_appearance_settings").fetchone() == (1, "kda-firestar", "rose", "before")
        db.execute("UPDATE user_appearance_settings SET theme='aestryon'")
    application = make_app(tmp_path)
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT * FROM user_appearance_settings").fetchone() == (1, "aestryon", "rose", "before")
        assert db.execute("SELECT name FROM schema_migrations WHERE version=41").fetchone()[0] == "0041_media_group_parts"
        assert db.execute("SELECT count(*) FROM media_group_parts").fetchone()[0] == 0
    assert application.test_client().get("/api/appearance/aestryon?layout=invalid").status_code == 400


def test_reliability_migration_preserves_v34_messages_and_favorites(tmp_path):
    application = make_app(tmp_path)
    path = tmp_path / 'takt.sqlite3'
    tables = ('account_security', 'moderation_audit', 'push_deliveries', 'operational_latency_histograms')
    with sqlite3.connect(path) as db:
        for table in tables:
            db.execute(f'DROP TABLE {table}')
        db.execute("INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'migration','Миграция','M','now')")
        db.execute("INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(1,'direct','История','H','now')")
        db.execute("INSERT INTO messages(id,chat_id,sender_id,body,kind,created_at) VALUES(1,1,1,':hots_brightwing_happy:','text','now')")
        db.execute("INSERT INTO emoji_favorites(user_id,emoji,created_at) VALUES(1,'❤️','now')")
        db.execute('DELETE FROM schema_migrations WHERE version>=35')
        db.execute('PRAGMA user_version=34')
    app_module.init_database(application)
    with sqlite3.connect(path) as db:
        assert db.execute('SELECT body FROM messages WHERE id=1').fetchone() == (':hots_brightwing_happy:',)
        assert db.execute('SELECT emoji FROM emoji_favorites WHERE user_id=1').fetchone() == ('❤️',)
        assert db.execute('PRAGMA user_version').fetchone()[0] == DATABASE_SCHEMA_VERSION
        with sqlite3.connect(':memory:') as migration:
            migration.execute('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT)')
            migration.executescript((Path(__file__).resolve().parents[1] / 'drizzle/0035_reliability_account_safety.sql').read_text(encoding='utf-8'))
            migration.executescript((Path(__file__).resolve().parents[1] / 'drizzle/0040_reaction_notifications.sql').read_text(encoding='utf-8'))
            for table in tables:
                assert migration.execute(f'PRAGMA table_info({table})').fetchall() == db.execute(f'PRAGMA table_info({table})').fetchall()
    assert len(list((tmp_path / 'backups').glob(f'pre-migration-v34-to-v{DATABASE_SCHEMA_VERSION}-*.sqlite3'))) == 1


def test_push_refresh_migration_preserves_v35_registration_and_defaults_sequence(tmp_path):
    application = make_app(tmp_path)
    path = tmp_path / 'takt.sqlite3'
    with sqlite3.connect(path) as db:
        db.execute('ALTER TABLE native_push_subscriptions DROP COLUMN refresh_version')
        db.execute("INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'refresh','Refresh','R','now')")
        db.execute("INSERT INTO native_push_subscriptions(user_id,device_id,platform,token,refresh_secret_hash,created_at,last_used_at) VALUES(1,'device','android','token','hash','now','now')")
        db.execute('DELETE FROM schema_migrations WHERE version>=36')
        db.execute('PRAGMA user_version=35')
    app_module.init_database(application)
    with sqlite3.connect(path) as db:
        assert db.execute('SELECT token,refresh_secret_hash,refresh_version FROM native_push_subscriptions').fetchone() == ('token', 'hash', 0)
        assert db.execute('PRAGMA user_version').fetchone()[0] == DATABASE_SCHEMA_VERSION
        with sqlite3.connect(':memory:') as migration:
            migration.execute('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT)')
            migration.execute('CREATE TABLE native_push_subscriptions(id INTEGER PRIMARY KEY)')
            migration.executescript((Path(__file__).resolve().parents[1] / 'drizzle/0036_native_push_refresh_ordering.sql').read_text(encoding='utf-8'))
            migrated = migration.execute('PRAGMA table_info(native_push_subscriptions)').fetchall()[-1]
            current = db.execute('PRAGMA table_info(native_push_subscriptions)').fetchall()[-1]
            assert migrated[1:] == current[1:]
    assert len(list((tmp_path / 'backups').glob(f'pre-migration-v35-to-v{DATABASE_SCHEMA_VERSION}-*.sqlite3'))) == 1


def test_failed_sqlite_migration_rolls_back_without_touching_legacy_data(tmp_path, monkeypatch):
    database = tmp_path / "legacy.sqlite3"
    create_legacy_database(database)

    def fail_migration(_connection):
        raise RuntimeError("migration failed")

    monkeypatch.setattr(app_module, "migrate_database", fail_migration)
    with pytest.raises(RuntimeError, match="migration failed"):
        make_app(tmp_path, database.name)

    connection = sqlite3.connect(database)
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 0
    assert connection.execute("SELECT display_name FROM users WHERE id = 1").fetchone()[0] == "До миграции"
    assert connection.execute(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chats'"
    ).fetchone() is None
    connection.close()
    backups = list((tmp_path / "backups").glob(f"pre-migration-v0-to-v{DATABASE_SCHEMA_VERSION}-*.sqlite3"))
    assert len(backups) == 1
    assert verify_sqlite_file(backups[0])["integrity"] == "ok"
