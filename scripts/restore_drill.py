#!/usr/bin/env python3
"""Rehearse legacy and current migrations with synthetic users and an in-process HTTP client."""
from __future__ import annotations

from contextlib import closing
import argparse
import copy
from datetime import datetime, timezone
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import tarfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
sys.path.insert(0, str(SCRIPTS))
import takt_backup as backup

ORIGINAL = "f3cdfc7b72c893d2934e736195afd2d929ffa3d3"  # 0.8.202
UPGRADE = "49407c645006245c7b3ceb31fcf30853af61e7ce"   # 0.8.206
LAST_RELEASE = "3aa492c28e3960afb727b275f66914e53c187627"  # 0.8.209
PAYLOADS = (b"immutable parent, initial upload", b"new upload in delta")


def check(value, stage):
    if not value:
        raise RuntimeError("Failed at " + stage)


def fixture_zip(folder, snapshot, uploads, *, parent=None):
    """Reproduce 206's offsets and central-directory reuse, with small synthetic inputs."""
    db_name = backup.tm.DATABASE_ARCHIVE_PATH
    def entry(path, data):
        return dict(path=path, sha256=sha256(data).hexdigest(), size=len(data))

    db = snapshot.read_bytes()
    manifest = dict(format=1, created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    database=dict(**entry(db_name, db), user_version=45),
                    uploads=[entry(name, data) for name, data in uploads.items()])
    prefix = parent.read_bytes() if parent else b""
    buffer = io.BytesIO(prefix)
    buffer.seek(len(prefix))
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(db_name, db)
        for name, data in uploads.items():
            if parent:
                with ZipFile(parent) as old:
                    if name in old.namelist() and old.read(name) == data:
                        info = copy.copy(old.getinfo(name))
                        archive.filelist.append(info)
                        archive.NameToInfo[name] = info
                        continue
            archive.writestr(name, data, compress_type=ZIP_STORED)
        archive.writestr("manifest.json", json.dumps(manifest, separators=(",", ":")))
    combined = buffer.getvalue()
    if not parent:
        with backup.private_file(folder) as output:
            output.write(combined)
    else:
        folder.mkdir(mode=0o700)
        os.link(parent, folder / "parent.zip")
        delta = combined[len(prefix):]
        (folder / "delta.bin").write_bytes(delta)
        (folder / "SHA256SUMS").write_text(
            f"{sha256(prefix).hexdigest()}  parent.zip\n{sha256(delta).hexdigest()}  delta.bin\n", encoding="ascii")
        (folder / "RESTORE.txt").write_text(
            f"echo '{sha256(combined).hexdigest()}  combined.takt-backup.zip' | (cd \"$d\" && sha256sum -c -)\n",
            encoding="ascii")
    return sha256(combined).hexdigest()


def seed(service, directory, password, current=False):
    users, cookies = [], []
    cookie_name = service.config["SESSION_COOKIE_NAME"]
    for name in ("drill_one", "drill_two"):
        client = service.test_client()
        response = client.post("/api/auth/register", json=dict(username=name, display_name=name,
                                                               password=password, source="web"))
        check(response.status_code == 201, "registration")
        session = client.get("/api/session").json
        check(session["session_id"], "device session")
        users.append((client, {"X-CSRF-Token": response.json["csrf_token"]}))
        cookies.append((client.get_cookie(cookie_name).value, session["session_id"], name))
    client, headers = users[0]
    chat = client.post("/api/chats", headers=headers, json=dict(usernames=["drill_two"])).json["chat"]["id"]
    api = f"/api/chats/{chat}"
    sent = client.post(api + "/messages", headers=headers, json=dict(body="recovery test"))
    check(sent.status_code == 201, "send")
    parent = directory / "old.takt-backup.zip"
    for index, data in enumerate(PAYLOADS):
        client, headers = users[index]
        response = client.post(api + "/attachments", headers=headers, data={"file": (io.BytesIO(data), "test.txt")})
        check(response.status_code == 201, "upload")
        if current:
            if not index:
                # Exercise the actual .209 writer with one attachment. The
                # second one must come from the new split snapshot.
                import takt_maintenance as previous
                previous.create_backup(directory / "takt.sqlite3", directory / "uploads", parent)
                digest = previous.sha256_file(parent)
            continue
        snapshot = directory / f"snapshot-{index}.sqlite3"
        with closing(sqlite3.connect(directory / "takt.sqlite3")) as source:
            backup.tm.create_sqlite_snapshot(source, snapshot)
        uploads = {str(f.relative_to(directory)): f.read_bytes() for f in (directory / "uploads").iterdir()
                   if f.is_file()}
        check(len(uploads) == index + 1, "upload inventory")
        if not index:
            uploads["uploads/retired"] = b"must never return"
            fixture_zip(parent, snapshot, uploads)
        else:
            digest = fixture_zip(directory / "pre-deploy.takt-backup.parts", snapshot, uploads, parent=parent)
    return dict(cookies=cookies, chat=chat, expected=digest)


def exercise(service, directory, state, password, current=False):
    endpoint = f"/api/chats/{state['chat']}/messages?peek=1"
    def denied(value):
        retired = service.test_client()
        retired.set_cookie(service.config["SESSION_COOKIE_NAME"], value)
        check(retired.get(endpoint).status_code == 401, "revocation persisted")
    if current and state.get("revoked"):
        denied(state["revoked"])
    for cookie, sid, name in state["cookies"]:
        client = service.test_client()
        client.set_cookie(service.config["SESSION_COOKIE_NAME"], cookie)
        session = client.get("/api/session").json
        check(session.get("authenticated") and session.get("session_id") == sid
              and session["user"]["username"] == name, "restored session")
        if name == "drill_one":
            owner, csrf = client, session["csrf_token"]
        history = client.get(endpoint).json["messages"]
        check(len(history) == 3 and history[0]["body"] == "recovery test", "history")
        for message, expected in zip(history[1:], PAYLOADS):
            response = client.get(f"/api/attachments/{message['attachment']['id']}?download=1")
            with response:
                check(response.status_code == 200 and sha256(response.data).digest() == sha256(expected).digest(),
                      "attachment delivery")
    fresh = service.test_client()
    login = fresh.post("/api/auth/login", json=dict(username="drill_one", password=password))
    check(login.status_code == 200, "new login")
    checks = {}
    if current:
        device = fresh.get("/api/session").json["session_id"]
        check(device and device != state["cookies"][0][1], "distinct session")
        value = fresh.get_cookie(service.config["SESSION_COOKIE_NAME"]).value
        check(fresh.get(endpoint).status_code == 200, "active new login")
        response = owner.delete(f"/api/sessions/{device}", headers={"X-CSRF-Token": csrf})
        check(response.status_code == 200 and response.json["ok"], "revoke session")
        denied(value)
        check(owner.get(endpoint).status_code == 200, "preserve original session")
        checks = dict(revoked=True, denied_after_restart=bool(state.get("revoked")), _cookie=value)
    with closing(sqlite3.connect(directory / "takt.sqlite3")) as db:
        check(db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
              and db.execute("PRAGMA foreign_key_check").fetchone() is None, "database")
        check(not (directory / "uploads/retired").exists(), "removed upload")
        return dict(schema=db.execute("PRAGMA user_version").fetchone()[0], restored_sessions=2,
                    history=len(history), verified_attachments=2, login=True, **checks)


def worker():
    def network_guard(event, args):
        if event in ("socket.connect", "socket.bind", "socket.sendto", "socket.getaddrinfo"):
            raise RuntimeError("network disabled during recovery drill")

    sys.addaudithook(network_guard)
    inputs = json.load(sys.stdin)
    directory = Path.cwd()
    source = Path(inputs["source"])
    # The fixture writer already imported today's maintenance module. A historical
    # app must use its own migration helpers, even when their import names match.
    sys.modules.pop("takt_maintenance", None)
    sys.path.remove(str(ROOT))
    sys.path.insert(0, str(source))
    os.environ.update(TAKT_DEMO_MODE="0", TAKT_FEEDS_POLLING_ENABLED="0", TAKT_SECRET_KEY=inputs["secret"],
                      TAKT_DATABASE=str(directory / "takt.sqlite3"), TAKT_UPLOAD_FOLDER=str(directory / "uploads"),
                      TAKT_BACKUP_FOLDER=str(directory / "backups"))
    import app

    check(Path(app.__file__).resolve() == source / "app.py", "source isolation")
    for name, module in sys.modules.items():
        if name.startswith("takt_") and name != "takt_backup":
            check(Path(module.__file__).resolve().parent == source, "mixed server modules")
    app.app.config.update(TESTING=True, FEEDS_POLLING_ENABLED=False, BREACH_MONITOR=False)
    current = inputs.get("current", False)
    result = (exercise(app.app, directory, inputs["state"], inputs["password"], current) if inputs["state"] else
              seed(app.app, directory, inputs["password"], current))
    print(json.dumps(result))


def code_at(folder, commit):
    # Only pinned Python sources and the asset groups required at import time.
    def git(*arguments):
        return subprocess.check_output(["git", "-C", str(ROOT), *arguments])

    folder.mkdir(mode=0o700)
    names = [name for name in git("ls-tree", "--name-only", commit).decode().splitlines()
             if name == "app.py" or (name.startswith("takt_") and name.endswith(".py"))]
    names.extend(["requirements.txt", "templates/messenger.html", "static/js", "static/packs/hots/catalog.json",
                  "static/packs/takt/catalog.json", "static/packs/emoji.json", "static/data/message-idn-zones.json"])
    source = git("archive", "--format=tar", commit, "--", *names)
    with tarfile.open(fileobj=io.BytesIO(source)) as bundle:
        for item in bundle:
            if item.isdir():
                continue
            path = folder / item.name
            check(item.isfile() and path.resolve().is_relative_to(folder), "pinned source path")
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with backup.private_file(path) as dest:
                dest.write(bundle.extractfile(item).read())
    return folder


def current_recovery(folder, source, seeded, state, start):
    import vps_snapshot
    points = seeded / "backups"
    points.mkdir(mode=0o700, exist_ok=True)
    points.chmod(0o700)
    parent = points / ("daily-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-abcdef12.takt-backup.zip")
    (seeded / "old.takt-backup.zip").rename(parent)
    check(backup.inspect_backup(parent, scratch=folder, expected=state["expected"])["upload_count"] == 1,
          "previous writer")
    planned = vps_snapshot.run(seeded, "prepare")
    check(planned["upload_count"] == 2 and planned["pending_full"] == 0, "rotation plan")
    finished = vps_snapshot.run(seeded, "apply", planned["plan"], expected=planned)
    check(finished["restored"] and finished["kept"] == 1 and finished["schema"] == 47, "single ZIP")
    archive, = points.glob("takt-single-*.takt-backup.zip")

    def restored(path):
        path.mkdir(mode=0o700)
        check(backup.tm.sha256_file(archive) == finished["sha256"], "independent archive checksum")
        proof = backup.tm.restore_backup(archive, path/"takt.sqlite3", path/"uploads", confirm_app_stopped=True)
        check(proof["database_user_version"] == 47 and proof["upload_count"] == 2, "ordinary restore")
        return path

    candidate = restored(folder/"candidate")
    sequence = [start(version, candidate, state) for version in (source, ROOT, ROOT)]
    check([s["schema"] for s in sequence] == [47,48,48], "current migration/restart")
    check(all(s["denied_after_restart"] for s in sequence[1:]), "revoked credentials")
    snapshots = list((candidate/"backups").glob("pre-migration-v47-to-v48-*.sqlite3"))
    check(len(snapshots) == 1 and backup.tm.verify_sqlite_file(snapshots[0],standalone=True)["user_version"] == 47,
          "pre-migration snapshot")
    # Rollback always gets its own compatible copy. Never open v48 with .209.
    previous = start(source, restored(folder/"rollback"), {k:v for k,v in state.items() if k!="revoked"})
    check(previous["schema"] == 47 and backup.tm.sha256_file(archive) == finished["sha256"], "rollback")
    return dict(synthetic=True, output=str(folder), sha256=finished["sha256"], starts=sequence,
                migration_snapshots=1, rollback=previous)


def drill(parent, current=False):
    folder = Path(tempfile.mkdtemp(prefix="restore-drill-", dir=backup.real_path(parent, directory=True)))
    old = code_at(folder / "original", LAST_RELEASE if current else ORIGINAL)
    seeded = folder / "seed"
    seeded.mkdir(mode=0o700)
    credentials = dict(secret=secrets.token_hex(32), password=secrets.token_urlsafe(24))

    def start(source, directory, state=None):
        # No inheritance of production credentials, environment overrides or cookie files.
        result = subprocess.run([sys.executable, "-B", "-I", "-c",
                                 "import sys; sys.path.insert(0, sys.argv[1]); import restore_drill; restore_drill.worker()",
                                 str(SCRIPTS)], cwd=directory, check=True, timeout=60, text=True, stdout=subprocess.PIPE,
                                env={"PATH": os.defpath, "HOME": str(folder), "TMPDIR": str(folder), "LANG": "C.UTF-8"},
                                input=json.dumps(dict(source=str(source), state=state, current=current, **credentials)))
        report = json.loads(result.stdout)
        if current and state:
            state["revoked"] = report.pop("_cookie")
        return report

    state = start(old, seeded)
    if current:
        return current_recovery(folder, old, seeded, state, start)
    new = code_at(folder / "upgrade", UPGRADE)
    backup.inspect_backup(seeded / "old.takt-backup.zip", scratch=folder)
    restored = backup.inspect_backup(seeded / "pre-deploy.takt-backup.parts", scratch=folder,
                                    restore=True, expected=state["expected"])
    check(restored["database_user_version"] == 45 and restored["upload_count"] == 2, "split restore")
    services = [start(source, Path(restored["recovered"]), state) for source in (old, new, new, ROOT, ROOT)]
    schemas = [test["schema"] for test in services]
    check(schemas[:3] == [45, 47, 47] and schemas[3] >= 47 and schemas[4] == schemas[3], "migration/restart")
    return dict(synthetic=True, output=str(folder), sha256=restored["sha256"], starts=services)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-parent", type=Path, required=True, help="directory for retained synthetic fixtures")
    parser.add_argument("--from-209", action="store_true", help="Rehearse schema 47 rotation, upgrade, revocation and rollback")
    options = parser.parse_args()
    print(json.dumps(drill(options.output_parent, current=options.from_209), indent=2))
