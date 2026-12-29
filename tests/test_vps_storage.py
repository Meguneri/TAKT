"""Standalone read-only host probe. Never use real Docker, SSH or webhooks here."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from scripts import vps_storage as storage

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Linux VPS probes")

ROOT = Path(__file__).resolve().parents[1]
MIB, GIB = storage.MIB, storage.GIB


def build(data):
    stamp = time.time() - 32 * storage.DAY
    old = datetime.fromtimestamp(stamp, timezone.utc).isoformat()
    uploads = data / "uploads"
    uploads.mkdir()
    (uploads / "profile-avatars").mkdir()
    with sqlite3.connect(data / "takt.sqlite3") as db:
        db.executescript("""
            PRAGMA user_version=47;
            CREATE TABLE account_security(user_id,deleted_at);
            CREATE TABLE app_sessions(user_id,revoked_at);
            CREATE TABLE messages(id,attachment_id,deleted_at,forwarded_from_id);
            CREATE TABLE message_attachments(message_id,attachment_id);
            CREATE TABLE attachments(id,uploader_id,storage_key,size,created_at);
            CREATE TABLE profile_avatars(user_id,storage_key,size);
            CREATE TABLE attachment_storage_reservations(storage_key,created_at,user_id,size);
            CREATE TABLE support_requests(reporter_id,screenshot,created_at);
            INSERT INTO account_security VALUES(1,'deleted');
            INSERT INTO app_sessions VALUES(1,'revoked'), (2,NULL);
            INSERT INTO messages VALUES(1,1,'removed',NULL), (2,NULL,NULL,1), (3,2,NULL,NULL),
                (4,3,'removed',NULL), (5,NULL,NULL,NULL);
            INSERT INTO message_attachments VALUES(1,1), (2,1), (4,3), (5,4);
            INSERT INTO profile_avatars VALUES(2,'avatar',1);
        """)
        db.executemany("INSERT INTO attachments VALUES(?,?,?,?,?)",
                       [(1, 1, "retained", 1, old), (2, 2, "legacy", 1, old),
                        (3, 1, "unshared", 1, old), (4, 2, "album", 1, old)])
        db.execute("INSERT INTO attachment_storage_reservations VALUES('in-progress',?,2,1)", (old,))
        db.execute("INSERT INTO support_requests VALUES(2,X'FADE',?)", (old,))
    for name in ("legacy", "retained", "album", "unshared", "profile-avatars/avatar", "in-progress",
                 "stale-private-name", "recent"):
        path = uploads / name
        path.write_bytes(b"x")
        if name != "recent":
            os.utime(path, (stamp, stamp))
    active = uploads / "retained"
    key = sha256(f"retained:1:{active.stat().st_mtime_ns}".encode()).hexdigest()
    for code in (key, "f" * 64):
        directory = data / "media-previews" / code
        directory.mkdir(parents=True)
        for name in ("display.webp", "voice-aac.mp4", "video.next.mp4", "compat.mp4"):
            path = directory / name
            path.write_bytes(b"path")
            os.utime(path, (stamp, stamp))
    (data / "backups/test.takt-backup.parts").mkdir(parents=True)
    parent = data / "backups/earlier.takt-backup.zip"
    parent.write_bytes(b"archive")
    os.link(parent, data / "backups/test.takt-backup.parts/parent.zip")
    return data


def test_forward_and_reservations_protect_files_and_redact_output(tmp_path):
    data = build(tmp_path)
    staging = data / "uploads/.temporary.upload"
    staging.write_bytes(b"pending")
    image_staging = data / "media-previews" / ("f"*64) / "display.demo.next"
    image_staging.write_bytes(b"pending")
    stamp = time.time() - 2 * storage.DAY
    for file in (staging, image_staging):
        os.utime(file, (stamp, stamp))
    before = {str(p): p.read_bytes() for p in data.rglob("*") if p.is_file()}
    inventory = storage.inventory(data, time.time())
    counters = inventory["audit"]
    assert counters["forwarded_files"] == counters["retained_shared_files"] == 1
    assert counters["linked_files"] == 3
    assert counters["unlinked_deleted_owner"] == counters["unlinked_attachment_rows"] == 1
    assert counters["unreferenced_uploads"] == counters["recent_uploads"] == counters["reserved_uploads"] == 1
    assert counters["stale_reservations"] == 1
    assert counters["temporary_uploads"] == 1
    assert counters["missing_uploads"] == counters["deleted_account_sessions"] == 0
    assert counters["screenshots"] == counters["expired_screenshots"] == 1
    assert counters["expired_screenshot_bytes"] == 2
    assert counters["retained_previews"] == counters["unmatched_previews"] == 1
    assert counters["retained_transcodes"] == counters["unmatched_transcodes"] == 2
    assert counters["recent_or_in_progress_media"] == 3 and counters["unmatched_media_bytes"] == 12
    assert counters["duplicate_hardlinks"] == 1
    assert inventory["folders"]["backups"]["allocated_bytes"] == (data / "backups/earlier.takt-backup.zip").stat().st_blocks * 512
    assert "stale-private-name" not in json.dumps(inventory)
    assert before == {str(p): p.read_bytes() for p in data.rglob("*") if p.is_file()}


def audit_args(data):
    # macOS links /tmp to /private/tmp. The VPS probe intentionally rejects
    # symlinked directories, so keep both paths inside the real test directory.
    return ["--data", str(data), "--staging", str(data)]


def test_probe_rejects_symlinked_staging(tmp_path, capsys):
    data = build(tmp_path)
    alias = tmp_path / "incoming"
    alias.symlink_to(tmp_path, target_is_directory=True)
    assert storage.main(["--data", str(data), "--staging", str(alias)]) == 1
    assert json.loads(capsys.readouterr().out)["alerts"] == ["invalid_directory"]


def test_broken_references_retained_deleted_data_and_unsafe_key_block_preflight(tmp_path, capsys):
    data = build(tmp_path)
    with sqlite3.connect(data / "takt.sqlite3") as db:
        db.executescript("""
             INSERT INTO messages VALUES(6,99,NULL,NULL);
             INSERT INTO attachments VALUES(5,2,'missing',100,'now'), (6,2,'../operator-secret',100,'now');
             INSERT INTO app_sessions VALUES(1,NULL);
             INSERT INTO support_requests VALUES(1,X'FFFF','now');
             UPDATE profile_avatars SET user_id=1, size=42;
        """)
    (data / "uploads/symlink").symlink_to(tmp_path)
    (data / "takt.breach-key").write_bytes(b"unsafe")
    assert storage.main([*audit_args(data), "--expected-schema", "48", "--target-schema", "45"]) == 1
    output = capsys.readouterr().out
    expected = set(storage.RISK) | {"unexpected_schema", "schema_downgrade", "monitor_key"}
    result = json.loads(output)
    assert expected <= set(result["alerts"])
    assert "operator-secret" not in output and str(tmp_path) not in output
    assert result["audit"]["missing_uploads"] == 1 and "notified" not in result


def test_probe_via_stdin_works_on_live_schema_and_retains_ascii_transport(tmp_path):
    data = build(tmp_path)
    key = data / "takt.breach-key"
    key.write_bytes(b"z" * 32)
    key.chmod(0o600)
    source = (ROOT / "scripts/vps_storage.py").read_text(encoding="ascii")
    result = subprocess.run([sys.executable, "-I", "-", *audit_args(data), "--expected-schema", "47",
                             "--require-monitor-key"], text=True, input=source.replace("\n", "\r\n"),
                            capture_output=True, cwd=data, check=False, timeout=10)
    report = json.loads(result.stdout)
    assert report["schema"] == 47 and report["monitor_key"] == "protected"
    assert set(report["alerts"]) <= {"low_space"} and not result.stderr
    assert result.returncode == int(not report["ok"])


def test_ro_probe_refuses_unexpected_wal_sidecars(tmp_path):
    data = build(tmp_path)
    db = sqlite3.connect(data / "takt.sqlite3")
    try:
        assert db.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        db.execute("INSERT INTO app_sessions VALUES(1,NULL)")
        db.commit()
        assert storage.inventory(data, time.time())["audit"]["deleted_account_sessions"] == 1
    finally:
        db.close()
    assert storage.inventory(data, time.time())["audit"]["deleted_account_sessions"] == 1
    assert not (data / "takt.sqlite3-wal").exists()
    (data / "takt.sqlite3-wal").write_bytes(b"incomplete")
    with pytest.raises(storage.Blocked, match="wal_not_ready"):
        storage.inventory(data, time.time())
    assert not (data / "takt.sqlite3-shm").exists()


def test_capacity_shared_and_independent_devices_use_f_bavail_and_aggregate_peak(monkeypatch):
    class Volume:
        def __init__(self, device, free):
            self.device, self.free = device, free

        def stat(self):
            return SimpleNamespace(st_dev=self.device)

    monkeypatch.setattr(storage.os, "statvfs", lambda p: SimpleNamespace(f_bavail=p.free // 4096,
                                                                        f_frsize=4096, f_bfree=100 * GIB))
    common, small = Volume(1, 11 * GIB), Volume(2, 160 * MIB)
    inventory = dict(database_bytes=256 * MIB, wal_bytes=32 * MIB,
                     folders={"uploads": {"logical_bytes": 6 * GIB, "files": 10000}})
    opts = argparse.Namespace(profile="server", reserve_bytes=0, transfer_bytes=218 * MIB,
                              source_bytes=124 * MIB, image_bytes=0, package_bytes=190 * MIB)
    report = storage.capacity(inventory, opts, (common, common, common, common))
    assert report["full_snapshot_bytes"] > 6 * GIB
    assert len(report["volumes"]) == 1
    volume = report["volumes"][0]
    assert volume["components"]["backup"] == report["full_snapshot_bytes"] + 512 * MIB
    assert volume["available"] == 11 * GIB and not volume["ok"] and volume["reserve"] == 4 * GIB
    assert volume["required"] == 4 * GIB + sum(volume["components"].values())
    common.free = 20 * GIB
    report = storage.capacity(inventory, opts, (common, small, common, common))
    assert [v["ok"] for v in report["volumes"]] == [True, False]
    opts.profile = "apps"
    assert not storage.capacity(inventory, opts, (common, small, None, None))["volumes"][1]["ok"]
    opts.profile = "macos"
    report = storage.capacity(inventory, opts, (common, small, None, None))
    assert len(report["volumes"]) == 1 and report["volumes"][0]["required"] == 2 * GIB + 190 * MIB


def test_alerts_never_send_by_default_and_never_include_credentials_or_paths(tmp_path, capsys, monkeypatch):
    data = build(tmp_path)
    calls = []
    monkeypatch.setenv("TAKT_ALERT_WEBHOOK_URL", "https://example.invalid/PRIVATE_URL")
    monkeypatch.setenv("TAKT_ALERT_WEBHOOK_TOKEN", "PRIVATE_TOKEN")
    args = [*audit_args(data), "--failure", "restore_failed", "--reserve-bytes", str(1 << 60)]

    class MockHTTPS:
        status = 200

        def __init__(self, host, port, timeout):
            assert host == "example.invalid" and port == 443 and timeout <= 5

        def request(self, method, path, body, headers):
            assert headers["Authorization"] == "Bearer PRIVATE_TOKEN"
            calls.append((method, body.decode()))

        def getresponse(self):
            return self

        def close(self):
            pass

    monkeypatch.setattr(storage.http.client, "HTTPSConnection", MockHTTPS)
    assert storage.main(args) == 1 and not calls
    capsys.readouterr()
    assert storage.main([*args, "--notify"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["notified"] and len(calls) == 1 and calls[0][0] == "POST"
    event = json.loads(calls[0][1])
    assert event == dict(service="takt", event="storage_alert", codes=["low_space", "restore_failed"])
    MockHTTPS.status = 302
    assert storage.main([*args, "--notify"]) == 1 and len(calls) == 2
    redirected = capsys.readouterr().out
    assert not json.loads(redirected)["notified"]
    monkeypatch.setenv("TAKT_ALERT_WEBHOOK_URL", "http://example.invalid/PRIVATE_URL")
    assert storage.main([*args, "--notify"]) == 1 and len(calls) == 2
    for payload in (redirected, capsys.readouterr().out, json.dumps(report), calls[0][1]):
        assert "PRIVATE" not in payload and str(tmp_path) not in payload


def test_powershell_preflight_precedes_scp_and_checks_the_exit_code():
    source = (ROOT / "scripts/deploy-vps.ps1").read_text()
    apps = (ROOT / "scripts/publish-app-updates.ps1").read_text()
    command = (ROOT / "scripts/measure-vps-storage.ps1").read_text()
    assert source.index("ls-tree -r -l") < source.index("measure-vps-storage.ps1") < source.index("& $scpPath")
    assert apps.index("measure-vps-storage.ps1") < apps.index("& $scp")
    assert "$transferBytes += $record.Size" in apps
    assert "StrictHostKeyChecking=yes" in command and "python3 -I - --docker" in command
    assert "$status -ne 0" in command and "$report.ok -ne $true" in command and "throw" in command


def test_host_probe_uses_running_mounts_and_blocks_undeclared_nested_storage(tmp_path, monkeypatch, capsys):
    data = tmp_path / "data"
    active = tmp_path / "releases" / "active"
    engine = tmp_path / "engine"
    for folder in (data, active, engine):
        folder.mkdir(parents=True)
    build(data)
    mounts = ["/data"]

    def docker(*arguments):
        values = {"{{.State.Health.Status}}": "healthy",
                  "{{range .Mounts}}{{println .Destination}}{{end}}": "\n".join(mounts),
                  '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}': str(data),
                  '{{index .Config.Labels "com.docker.compose.project.working_dir"}}': str(active),
                  "{{.DockerRootDir}}": str(engine)}
        return values[arguments[-1] if arguments[0] == "info" else arguments[-2]]

    monkeypatch.setattr(storage, "docker", docker)
    monkeypatch.setattr(storage.os, "statvfs", lambda p: SimpleNamespace(f_bavail=20 * GIB // 4096, f_frsize=4096))
    args = ["--docker", "--profile", "server", "--transfer-bytes", str(40 * MIB), "--source-bytes",
            str(128 * MIB), "--target-schema", "48", "--staging", str(tmp_path)]
    assert storage.main(args) == 0 and json.loads(capsys.readouterr().out)["ok"]
    mounts.append("/data/uploads")
    assert storage.main(args) == 1
    assert json.loads(capsys.readouterr().out)["alerts"] == ["nested_mount_requires_review"]


def test_alert_connection_failures_and_close_errors_cannot_leak_secret_text(tmp_path, capsys, monkeypatch):
    data = build(tmp_path)
    monkeypatch.setenv('TAKT_ALERT_WEBHOOK_URL', 'https://example.invalid/private-url-marker')
    monkeypatch.setenv('TAKT_ALERT_WEBHOOK_TOKEN', 'private-token-marker')

    class Unavailable:
        def __init__(self, *args, **kwargs):
            pass

        def request(self, *args, **kwargs):
            raise OSError('private-token-marker upstream failure')

        def close(self):
            raise OSError('private-url-marker close failure')

    monkeypatch.setattr(storage.http.client, 'HTTPSConnection', Unavailable)
    assert storage.main([*audit_args(data), '--reserve-bytes', str(1 << 60), '--notify']) == 1
    captured = capsys.readouterr()
    report = json.loads(captured.out)
    assert report['alerts'] == ['low_space'] and not report['notified']
    assert not captured.err and 'private-' not in captured.out and str(tmp_path) not in captured.out
