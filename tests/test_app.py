import base64
import hashlib
import io
import json
import sqlite3
import threading
import time
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path

import pytest

import app as app_module
from app import create_app


ROOT = Path(__file__).resolve().parents[1]


def make_test_app(tmp_path: Path, database_name: str = "takt-test.sqlite3", **overrides):
    config = {
        "TESTING": True,
        "DATABASE": str(tmp_path / database_name),
        "UPLOAD_FOLDER": str(tmp_path / "uploads"),
        "SECRET_KEY": "test-secret",
    }
    config.update(overrides)
    return create_app(config)


def demo_login(client, device_id=None) -> str:
    response = client.post("/api/auth/demo", headers={"X-Takt-Device-Id": device_id} if device_id else {})
    assert response.status_code == 200
    return response.get_json()["csrf_token"]


def test_removed_group_member_cannot_read_queued_or_late_events(tmp_path):
    application = make_test_app(tmp_path)
    owner, former = application.test_client(), application.test_client()
    headers = auth_headers(demo_login(owner))
    assert former.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).status_code == 200
    member_id = former.get('/api/state').get_json()['current_user']['id']
    group = owner.post('/api/chats', headers=headers, json={'kind': 'group', 'title': 'Revocation', 'usernames': ['anton']}).get_json()['chat']['id']
    before = former.get('/api/state').get_json()['event_cursor']
    sent = owner.post(f'/api/chats/{group}/messages', headers=headers, json={'body': 'queued secret'}).get_json()['message']['id']
    assert owner.delete(f'/api/chats/{group}/members/{member_id}', headers=headers).status_code == 200
    # A writer that raced revocation must also be stopped at the read boundary.
    with application.app_context():
        db = app_module.get_db()
        db.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,?,'message',?,'now')",
                   (member_id, group, json.dumps({'message_id': sent, 'body': 'late secret'})))
        db.commit()
    response = former.get(f'/api/events?after={before}&wait=0').get_json()
    assert response['cursor'] > before
    assert all(event['kind'] != 'message' for event in response['events'] if event['chat_id'] == group)
    assert 'secret' not in json.dumps(response)
    assert former.get(f'/api/chats/{group}/messages?peek=1').status_code == 404
    assert former.get(f"/api/events?after={response['cursor']}&wait=0").get_json()['events'] == []


def read_headers(client):
    with client.session_transaction() as session:
        return {"X-CSRF-Token": session["csrf_token"]}


def auth_headers(token: str) -> dict[str, str]:
    return {"X-CSRF-Token": token}


def b64url(payload: bytes) -> str:
    return base64.urlsafe_b64encode(payload).decode().rstrip("=")


def image_bytes(image_format: str = "PNG", size: tuple[int, int] = (4, 3)) -> bytes:
    output = io.BytesIO()
    app_module.Image.new("RGB", size, (46, 112, 170)).save(output, format=image_format)
    return output.getvalue()


def animated_crop_test_bytes() -> bytes:
    first = app_module.Image.new("RGB", (8, 4), (220, 30, 40))
    first.paste((20, 70, 220), (4, 0, 8, 4))
    second = app_module.Image.new("RGB", (8, 4), (230, 190, 20))
    second.paste((30, 190, 80), (4, 0, 8, 4))
    output = io.BytesIO()
    first.save(output, format="GIF", save_all=True, append_images=[second],
               duration=[120, 240], loop=3, disposal=2, optimize=False)
    return output.getvalue()


def test_reading_large_backlog_aggregates_delivery_metrics_once(tmp_path, monkeypatch):
    application = make_test_app(tmp_path)
    sender = application.test_client()
    token = demo_login(sender)
    created = sender.post('/api/chats', headers=auth_headers(token), json={'kind': 'direct', 'usernames': ['anton']})
    assert created.status_code == 200
    chat_id = created.get_json()['chat']['id']
    sender_id = sender.get('/api/state').get_json()['current_user']['id']
    reader = application.test_client()
    assert reader.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).status_code == 200
    with application.app_context():
        connection = app_module.get_db()
        connection.executemany(
            "INSERT INTO messages (chat_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)",
            [(chat_id, sender_id, f'backlog {index}', '2026-09-17T00:00:00+00:00') for index in range(240)],
        )
        expected_count = connection.execute(
            'SELECT COUNT(*) FROM messages WHERE chat_id = ? AND sender_id = ? AND delivered_at IS NULL',
            (chat_id, sender_id),
        ).fetchone()[0]
        connection.commit()

    def per_message_metric_must_not_run(*_args):
        raise AssertionError('opening a chat must not write one metric per backlogged message')
    monkeypatch.setattr(app_module, 'record_delivery_latency', per_message_metric_must_not_run)
    response = reader.get(f'/api/chats/{chat_id}/messages?read=1&limit=80', headers=read_headers(reader))
    assert response.status_code == 200
    assert len(response.get_json()['messages']) == 80
    with application.app_context():
        connection = app_module.get_db()
        metric = connection.execute(
            "SELECT sample_count, value_total, value_max FROM operational_metrics WHERE metric = 'delivery_latency_ms' AND dimension = 'realtime'"
        ).fetchone()
        assert metric['sample_count'] == expected_count
        assert metric['value_total'] >= metric['value_max'] > 0
        assert connection.execute('SELECT COUNT(*) FROM messages WHERE chat_id = ? AND read_at IS NOT NULL', (chat_id,)).fetchone()[0] == expected_count


def test_takt_is_available_on_root_and_legacy_path(tmp_path):
    client = make_test_app(tmp_path).test_client()
    for path in ("/", "/messenger"):
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'id="messenger-app"' in html
        assert "<title>Такт</title>" in html
        assert 'data-auth-dialog' in html
        assert 'data-new-chat-dialog' in html
        assert '/static/js/bundle-commands.js?v=' in html
        assert (ROOT / 'static/js/message-link-interactions.js').read_bytes() in client.get('/static/js/bundle-commands.js').data
        assert "frame-src https://www.youtube.com;" in response.headers['Content-Security-Policy']
        assert response.headers['Referrer-Policy'] == 'strict-origin-when-cross-origin'
    version = client.get('/api/version')
    assert version.status_code == 200
    release = version.get_json()['release']
    assert release
    assert version.headers['Cache-Control'] == 'no-store'
    assert f'data-release="{release}"' in html
    assert f'/static/css/messenger.css?v={release}' in html
    assert f'/static/js/messenger.js?v={release}' in html
    assert '__RELEASE_VERSION__' not in html


def test_deployment_readiness_checks_database_uploads_and_space(tmp_path, monkeypatch):
    application = make_test_app(tmp_path)
    client = application.test_client()
    assert '/internal/ready' in (ROOT / 'docker-compose.vps.yml').read_text(encoding='utf-8')
    assert client.get('/').status_code == 200
    response = client.get('/internal/ready')
    assert response.status_code == 200
    assert response.get_json() == {'ready': True}
    assert response.headers['Cache-Control'] == 'no-store'

    database = Path(application.config['DATABASE'])
    database.rename(database.with_suffix('.offline'))
    assert client.get('/').status_code == 200
    assert client.get('/internal/ready').status_code == 503


    database.with_suffix('.offline').rename(database)

    with monkeypatch.context() as patch:
        patch.setitem(application.config, 'DATABASE', str(tmp_path / 'empty.sqlite3'))
        sqlite3.connect(application.config['DATABASE']).close()
        assert client.get('/internal/ready').status_code == 503

    with monkeypatch.context() as patch:
        patch.setattr(app_module.shutil, 'disk_usage', lambda _path: SimpleNamespace(free=127 * 1024 * 1024))
        assert client.get('/internal/ready').status_code == 503

    def unwritable_probe(*_args, **_kwargs):
        raise PermissionError('read-only uploads')
    monkeypatch.setattr(app_module.tempfile, 'TemporaryFile', unwritable_probe)
    assert client.get('/internal/ready').status_code == 503


def test_long_message_and_draft_share_12000_character_limit(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    headers = auth_headers(token)
    long_body = '🙂' * 5560
    sent = client.post('/api/chats/1/messages', headers=headers, json={'body': long_body, 'client_id': 'long-text-5560'})
    assert sent.status_code == 201
    message_id = sent.get_json()['message']['id']
    assert sent.get_json()['message']['body'] == long_body
    assert client.put('/api/chats/1/draft', headers=headers, json={'body': long_body}).status_code == 200
    assert next(item for item in client.get('/api/state').get_json()['drafts'] if item['chat_id'] == 1)['body'] == long_body
    assert client.patch(f'/api/messages/{message_id}', headers=headers, json={'body': 'я' * 12000}).status_code == 200
    boundary = client.post('/api/chats/1/messages', headers=headers, json={'body': 'я' * 12000, 'client_id': 'long-text-12000'})
    assert boundary.status_code == 201
    boundary_id = boundary.get_json()['message']['id']
    assert boundary.get_json()['message']['body'] == 'я' * 12000
    event = json.loads(app_module.event_payload_json({'message_id': boundary_id, 'body': 'я' * 12000}))
    assert event['message_id'] == boundary_id and event['requires_history'] is True
    history = client.get('/api/chats/1/messages?peek=1&limit=80').get_json()['messages']
    assert next(message for message in history if message['id'] == boundary_id)['body'] == 'я' * 12000
    assert client.post('/api/chats/1/messages', headers=headers, json={'body': 'я' * 12001}).status_code == 400
    assert client.put('/api/chats/1/draft', headers=headers, json={'body': 'я' * 12001}).status_code == 400


def test_large_realtime_draft_is_a_refresh_hint_never_a_truncated_draft(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    cursor = client.get('/api/state').get_json()['event_cursor']
    body = '🙂"\\' * 3000
    assert client.put('/api/chats/1/draft', headers=auth_headers(token), json={'body': body}).status_code == 200
    event = next(event for event in client.get(f'/api/events?after={cursor}&wait=0').get_json()['events']
                 if event['payload'].get('action') == 'draft-changed')
    payload = event['payload']
    assert payload['requires_history'] is True
    assert 'body' not in payload
    assert payload['updated_at']
    assert next(draft for draft in client.get('/api/state').get_json()['drafts'] if draft['chat_id'] == 1)['body'] == body


def test_concurrent_attachment_retries_never_overwrite_published_bytes(tmp_path):
    target = tmp_path / 'attachment.bin'
    barrier = threading.Barrier(2)

    class Upload:
        def __init__(self, data):
            self.data = data

        def save(self, stream):
            stream.write(self.data)
            barrier.wait(timeout=5)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(app_module.save_uploaded_file_once, Upload(b'first payload'), target, 100)
        second = pool.submit(app_module.save_uploaded_file_once, Upload(b'other payload'), target, 100)
        results = []
        for future in (first, second):
            try:
                results.append(future.result(timeout=10))
            except FileExistsError:
                results.append('conflict')
    assert sum(isinstance(result, int) for result in results) == 1
    assert results.count('conflict') == 1
    assert target.read_bytes() in {b'first payload', b'other payload'}
    assert not list(tmp_path.glob('*.upload'))
    assert not list(tmp_path.glob('.*.upload'))


def test_authenticated_youtube_preview_uses_bounded_trusted_proxy(tmp_path, monkeypatch):
    requested = {}

    class FakeUpstream:
        headers = {"Content-Type": "image/jpeg; charset=binary"}

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def read(self, size):
            requested["read_size"] = size
            return b"\xff\xd8\xffyoutube-preview"

    def fake_urlopen(request, timeout):
        requested["url"] = request.full_url
        requested["timeout"] = timeout
        return FakeUpstream()

    monkeypatch.setattr(app_module, "urlopen", fake_urlopen)
    client = make_test_app(tmp_path).test_client()
    demo_login(client)

    response = client.get("/api/link-preview/youtube/pf7N4R87lvM")

    assert response.status_code == 200
    assert response.content_type == "image/jpeg"
    assert response.data == b"\xff\xd8\xffyoutube-preview"
    assert response.headers["Cache-Control"] == "private, max-age=86400"
    assert requested == {
        "url": "https://i.ytimg.com/vi/pf7N4R87lvM/hqdefault.jpg",
        "timeout": 4,
        "read_size": app_module.LINK_PREVIEW_MAX_BYTES + 1,
    }
    assert client.get("/api/link-preview/youtube/abcde").status_code == 404


def test_authenticated_youtube_metadata_returns_a_bounded_normalized_title(tmp_path, monkeypatch):
    requested = {}

    class FakeUpstream:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def read(self, size):
            requested["read_size"] = size
            return json.dumps({"title": "  Настоящее   название ролика  "}).encode()

    def fake_urlopen(request, timeout):
        requested["url"] = request.full_url
        requested["timeout"] = timeout
        return FakeUpstream()

    monkeypatch.setattr(app_module, "urlopen", fake_urlopen)
    client = make_test_app(tmp_path).test_client()
    demo_login(client)

    response = client.get("/api/link-preview/youtube/pf7N4R87lvM/metadata")

    assert response.status_code == 200
    assert response.get_json() == {"title": "Настоящее название ролика"}
    assert response.headers["Cache-Control"] == "private, max-age=86400"
    assert requested["timeout"] == 4
    assert requested["read_size"] == app_module.LINK_PREVIEW_METADATA_MAX_BYTES + 1
    assert requested["url"].startswith("https://www.youtube.com/oembed?")
    assert "pf7N4R87lvM" in requested["url"]
    assert client.get("/api/link-preview/youtube/abcde/metadata").status_code == 404


def test_native_youtube_embed_document_identifies_takt_without_exposing_app_access(tmp_path):
    client = make_test_app(tmp_path).test_client()

    response = client.get("/embed/youtube/M7lc1UVf-VE?start=90", base_url="https://151.243.181.177")
    html = response.get_data(as_text=True)

    assert response.status_code == 200
    assert response.content_type == "text/html; charset=utf-8"
    assert response.headers["Cache-Control"] == "public, max-age=3600"
    assert response.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert "frame-src https://www.youtube.com" in response.headers["Content-Security-Policy"]
    assert 'referrerpolicy="strict-origin-when-cross-origin"' in html
    assert "frame-ancestors http://tauri.localhost https://tauri.localhost tauri:" in response.headers["Content-Security-Policy"]
    assert "https://www.youtube.com/embed/M7lc1UVf-VE?" in html
    assert "start=90" in html
    assert "origin=https%3A%2F%2F151.243.181.177" in html
    assert "widget_referrer=https%3A%2F%2Fchat.meguneri.takt" in html
    assert "__takt_native_token" not in html
    assert client.get("/embed/youtube/abcde").status_code == 404
    assert "start=" not in client.get("/embed/youtube/M7lc1UVf-VE?start=invalid").get_data(as_text=True)
    for value in ("²", "１２", "0", "2147483648"):
        invalid = client.get("/embed/youtube/M7lc1UVf-VE", query_string={"start": value})
        assert invalid.status_code == 200
        assert "start=" not in invalid.get_data(as_text=True)
    assert "start=" not in client.get(f"/embed/youtube/M7lc1UVf-VE?start={'9' * 5000}").get_data(as_text=True)


def test_native_shell_is_marked_before_mobile_layout_is_painted(tmp_path):
    client = make_test_app(tmp_path).test_client()
    browser_page = client.get("/").get_data(as_text=True)
    native_page = client.get("/?source=native").get_data(as_text=True)
    assert 'data-app-shell="native"' not in browser_page
    assert '<html lang="ru" data-theme="dark" data-shell-version="' in native_page
    assert 'data-app-shell="native">' in native_page
    assert "__APP_SHELL_ATTRIBUTE__" not in browser_page
    assert "__APP_SHELL_ATTRIBUTE__" not in native_page


def test_security_headers_keep_the_app_restricted(tmp_path):
    response = make_test_app(tmp_path).test_client().get("/")
    assert response.headers["Cache-Control"] == "no-store"
    assert "microphone=(self)" in response.headers["Permissions-Policy"]
    assert "camera=(self)" in response.headers["Permissions-Policy"]
    assert "script-src 'self'" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    production = make_test_app(tmp_path, "takt-production.sqlite3", PRODUCTION_MODE=True).test_client().get("/")
    assert production.headers["Strict-Transport-Security"] == "max-age=31536000"


def test_versioned_static_assets_use_long_lived_cache_without_caching_the_service_worker(tmp_path):
    client = make_test_app(tmp_path).test_client()
    versioned = client.get("/static/js/messenger.js?v=release-test")
    unversioned = client.get("/static/fonts/onest/onest-latin.woff2")
    service_worker = client.get("/service-worker.js")
    assert versioned.headers["Cache-Control"] == "public, max-age=31536000, immutable"
    assert unversioned.headers["Cache-Control"] == "public, max-age=86400"
    assert service_worker.headers["Cache-Control"] == "no-cache"


def test_private_download_link_keeps_its_bearer_out_of_server_urls(tmp_path):
    download_folder = tmp_path / "downloads"
    download_folder.mkdir()
    apk = download_folder / "Takt-0.8.0-android-universal-release.apk"
    exe = download_folder / "Takt-0.8.0-windows-x64-setup.exe"
    apk.write_bytes(b"signed-apk")
    exe.write_bytes(b"windows-setup")
    (download_folder / "private-source.zip").write_bytes(b"must-not-be-listed")
    token = "private-download-token-with-enough-entropy"
    app = make_test_app(
        tmp_path,
        PRIVATE_DOWNLOAD_FOLDER=str(download_folder),
        PRIVATE_DOWNLOAD_TOKEN_HASH=hashlib.sha256(token.encode()).hexdigest(),
    )
    client = app.test_client()

    page = client.get("/downloads")
    assert page.status_code == 200
    assert page.headers["Cache-Control"] == "no-store"
    assert page.headers["X-Robots-Tag"] == "noindex, nofollow, noarchive"
    assert "script-src 'self'" in page.headers["Content-Security-Policy"]
    assert token not in page.get_data(as_text=True)
    assert client.get("/api/downloads").status_code == 401
    assert client.post("/api/downloads/session", json={"token": "wrong-token-that-is-long-enough"}).status_code == 403

    csrf = demo_login(client)
    assert client.get("/api/downloads").status_code == 401
    browser_grant = client.get("/downloads/access")
    assert browser_grant.status_code == 303 and browser_grant.headers["Location"] == "/downloads"
    assert client.get("/api/downloads").status_code == 200
    temporary = client.post("/api/downloads/link", headers=auth_headers(csrf), json={})
    assert temporary.status_code == 200
    assert temporary.headers["Cache-Control"] == "no-store"
    temporary_token = temporary.get_json()["token"]
    external = app.test_client()
    assert external.post("/api/downloads/session", json={"token": temporary_token}).status_code == 204
    assert external.get("/api/downloads").status_code == 200
    client.post("/api/auth/logout", headers=auth_headers(csrf))

    granted = client.post("/api/downloads/session", json={"token": token})
    assert granted.status_code == 204
    downloads = client.get("/api/downloads")
    assert downloads.status_code == 200
    items = downloads.get_json()["downloads"]
    assert [item["platform"] for item in items] == ["android", "windows"]
    assert all(len(item["sha256"]) == 64 for item in items)
    assert "private-source.zip" not in downloads.get_data(as_text=True)

    # Keep direct downloads and access control while showing only the newest
    # version of each platform. Compare numeric versions, not filenames.
    (download_folder / "Takt-0.8.9-android-universal-release.apk").write_bytes(b"older")
    (download_folder / "Takt-0.8.10-android-universal-release.apk").write_bytes(b"latest")
    (download_folder / "Takt-0.8.2-windows-x64-setup.exe").write_bytes(b"latest-windows")
    items = client.get("/api/downloads").get_json()["downloads"]
    assert [(item["platform"], item["version"]) for item in items] == [
        ("android", "0.8.10"), ("windows", "0.8.2")
    ]
    assert items[0]["sha256"] == hashlib.sha256(b"latest").hexdigest().upper()

    package = client.get(f"/downloads/files/{apk.name}")
    assert package.status_code == 200
    assert package.data == b"signed-apk"
    assert package.headers["Cache-Control"] == "private, no-store, max-age=0"
    assert "attachment" in package.headers["Content-Disposition"]
    assert client.get("/downloads/files/private-source.zip").status_code == 404

    disabled = make_test_app(tmp_path, "disabled-downloads.sqlite3").test_client()
    assert disabled.get("/downloads").status_code == 404


def test_android_updates_require_login_and_keep_private_download_access_separate(tmp_path):
    folder = tmp_path / "downloads"
    folder.mkdir()
    filename = "Takt-0.8.5-android-universal-release.apk"
    (folder / filename).write_bytes(b"signed-apk")
    client = make_test_app(tmp_path, PRIVATE_DOWNLOAD_FOLDER=str(folder)).test_client()
    endpoint = "/api/app-updates/android"
    assert client.get(endpoint).status_code == 401
    assert client.get(f"{endpoint}/{filename}").status_code == 401
    demo_login(client)
    response = client.get(endpoint)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    update = response.get_json()["update"]
    assert update == {"version": "0.8.5", "version_code": 8005, "size": 10,
                      "sha256": hashlib.sha256(b"signed-apk").hexdigest(), "url": f"{endpoint}/{filename}"}
    download = client.get(update["url"])
    assert download.data == b"signed-apk"
    assert download.mimetype == "application/vnd.android.package-archive"
    assert "no-store" in download.headers["Cache-Control"]
    assert client.get(f"/downloads/files/{filename}").status_code == 401
    ranged = client.get(update["url"], headers={"Range": "bytes=0-5"})
    assert ranged.status_code == 206 and ranged.data == b"signed"
    resumed = client.get(update["url"], headers={"Range": "bytes=6-"})
    assert resumed.status_code == 206 and resumed.data == b"-apk"
    assert resumed.headers["Content-Range"] == "bytes 6-9/10"
    assert resumed.content_length == 4


def test_android_update_selection_is_numeric_and_excludes_unpublished_files(tmp_path):
    folder = tmp_path / "downloads"
    folder.mkdir()
    for version in ["0.9.0", "0.10.0", "0.8.9"]:
        (folder / f"Takt-{version}-android-universal-release.apk").write_bytes(version.encode())
    for name in [".update.part", "Takt-9.0.0-windows-x64-setup.exe", "Takt-0.11.0-android-universal-release.aab", "secret.txt"]:
        (folder / name).write_bytes(b"not-an-android-update")
    (folder / "Takt-0.12.0-android-universal-release.apk").write_bytes(b"")
    client = make_test_app(tmp_path, PRIVATE_DOWNLOAD_FOLDER=str(folder)).test_client()
    demo_login(client)
    update = client.get("/api/app-updates/android").get_json()["update"]
    assert update["version"] == "0.10.0" and update["version_code"] == 10000
    for filename in ["secret.txt", "Takt-9.0.0-windows-x64-setup.exe", "../secret.txt", "%2e%2e/secret.txt"]:
        assert client.get(f"/api/app-updates/android/{filename}").status_code == 404


def test_android_update_metadata_handles_empty_catalog_and_refreshes_hash(tmp_path):
    folder = tmp_path / "downloads"
    client = make_test_app(tmp_path, PRIVATE_DOWNLOAD_FOLDER=str(folder)).test_client()
    demo_login(client)
    assert client.get("/api/app-updates/android").get_json() == {"update": None}
    folder.mkdir()
    apk = folder / "Takt-0.8.5-android-universal-release.apk"
    apk.write_bytes(b"first")
    first = client.get("/api/app-updates/android").get_json()["update"]
    apk.write_bytes(b"replacement")
    second = client.get("/api/app-updates/android").get_json()["update"]
    assert first["sha256"] != second["sha256"]
    assert second["sha256"] == hashlib.sha256(b"replacement").hexdigest()
    apk.unlink()
    assert client.get(second["url"]).status_code == 404


def test_windows_update_metadata_shows_only_the_latest_installer(tmp_path):
    folder = tmp_path / "downloads"
    folder.mkdir()
    for version in ["0.8.9", "0.8.30", "0.9.0"]:
        (folder / f"Takt-{version}-windows-x64-setup.exe").write_bytes(version.encode())
    (folder / "Takt-9.0.0-android-universal-release.apk").write_bytes(b"android")
    client = make_test_app(tmp_path, PRIVATE_DOWNLOAD_FOLDER=str(folder)).test_client()
    assert client.get("/api/app-updates/windows").status_code == 401
    demo_login(client)
    response = client.get("/api/app-updates/windows")
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    assert response.get_json()["update"]["version"] == "0.9.0"


def test_desktop_updater_serves_only_newer_signed_platform_artifacts_to_the_app(tmp_path):
    folder = tmp_path / "downloads"
    folder.mkdir()
    decoded_signature = (
        "untrusted comment: signature from minisign secret key\n"
        + "A" * 64
        + "\ntrusted comment: timestamp:1789074000 file:Такт.exe\n"
        + "B" * 64
    )
    signature = base64.b64encode(decoded_signature.encode()).decode()
    packages = {
        "Takt-0.8.40-windows-x64-setup.exe": b"windows-update",
        "Takt-0.8.40-macos-x64.app.tar.gz": b"macos-x64-update",
        "Takt-0.8.41-macos-arm64.app.tar.gz": b"macos-arm64-update",
    }
    for name, content in packages.items():
        (folder / name).write_bytes(content)
        (folder / f"{name}.sig").write_text(signature, encoding="ascii")
    # A package without its detached updater signature is never publishable.
    (folder / "Takt-0.9.0-windows-x64-setup.exe").write_bytes(b"unsigned")

    client = make_test_app(tmp_path, PRIVATE_DOWNLOAD_FOLDER=str(folder)).test_client()
    endpoint = "/api/app-updates/desktop/windows/x86_64/0.8.39"
    assert client.get(endpoint).status_code == 401
    demo_login(client)

    response = client.get(endpoint)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    update = response.get_json()
    assert update["version"] == "0.8.40"
    assert update["signature"] == signature
    assert update["url"] == "https://151.243.181.177/api/app-updates/desktop/files/Takt-0.8.40-windows-x64-setup.exe"
    package = client.get("/api/app-updates/desktop/files/Takt-0.8.40-windows-x64-setup.exe")
    assert package.data == packages["Takt-0.8.40-windows-x64-setup.exe"]
    assert package.headers["Cache-Control"] == "private, no-store, max-age=0"
    ranged = client.get(update["url"].removeprefix("https://151.243.181.177"), headers={"Range": "bytes=0-6"})
    assert ranged.status_code == 206 and ranged.data == b"windows"

    assert client.get("/api/app-updates/desktop/windows/x86_64/0.8.40").status_code == 204
    assert client.get("/api/app-updates/desktop/windows/x86_64/9.0.0").status_code == 204
    arm = client.get("/api/app-updates/desktop/darwin/aarch64/0.8.40").get_json()
    assert arm["version"] == "0.8.41" and "macos-arm64" in arm["url"]
    intel = client.get("/api/app-updates/desktop/darwin/x86_64/0.8.39").get_json()
    assert intel["version"] == "0.8.40" and "macos-x64" in intel["url"]

    for path in [
        "/api/app-updates/desktop/linux/x86_64/0.8.39",
        "/api/app-updates/desktop/windows/armv7/0.8.39",
        "/api/app-updates/desktop/windows/x86_64/not-a-version",
        "/api/app-updates/desktop/files/Takt-0.8.40-windows-x64-setup.exe.sig",
        "/api/app-updates/desktop/files/../secret.txt",
    ]:
        assert client.get(path).status_code == 404


def test_desktop_updater_rejects_invalid_or_oversized_signature_files(tmp_path):
    folder = tmp_path / "downloads"
    folder.mkdir()
    package = folder / "Takt-0.8.40-windows-x64-setup.exe"
    package.write_bytes(b"windows-update")
    client = make_test_app(tmp_path, PRIVATE_DOWNLOAD_FOLDER=str(folder)).test_client()
    demo_login(client)
    endpoint = "/api/app-updates/desktop/windows/x86_64/0.8.39"
    for invalid in [
        "not a base64 minisign signature!",
        base64.b64encode(("untrusted comment: signature from key\n" + "A" * 13000).encode()).decode(),
        base64.b64encode(b"unexpected decoded payload").decode(),
    ]:
        package.with_name(package.name + ".sig").write_text(invalid, encoding="ascii")
        assert client.get(endpoint).status_code == 204


def test_api_errors_are_traceable_without_logging_private_content(tmp_path, caplog):
    app = make_test_app(tmp_path)

    @app.get("/api/test-failure")
    def fail_safely():
        raise RuntimeError("private conversation and bearer-secret-must-not-leak")

    with caplog.at_level("ERROR"):
        response = app.test_client().get("/api/test-failure", headers={"X-Request-ID": "0123456789abcdef"})

    payload = response.get_json()
    assert response.status_code == 500
    assert response.headers["X-Request-ID"] == "0123456789abcdef"
    assert payload["code"] == "INTERNAL_ERROR"
    assert payload["request_id"] == "0123456789abcdef"
    structured_log = next(record.message for record in caplog.records if "takt_server_event=" in record.message)
    assert '"route":"/api/test-failure"' in structured_log
    assert '"error_type":"RuntimeError"' in structured_log
    assert "private conversation" not in structured_log
    assert "bearer-secret" not in structured_log

    expected = app.test_client().get("/api/state", headers={"X-Request-ID": "1123456789abcdef"})
    assert expected.status_code == 401
    assert expected.get_json()["code"] == "AUTH_REQUIRED"
    assert expected.get_json()["request_id"] == "1123456789abcdef"

    missing = app.test_client().get("/api/no-such-route", headers={"X-Request-ID": "2123456789abcdef"})
    assert missing.status_code == 404
    assert missing.is_json
    assert missing.get_json()["code"] == "NOT_FOUND"
    assert missing.get_json()["request_id"] == "2123456789abcdef"


def test_api_requires_login_and_demo_session_returns_state(tmp_path):
    client = make_test_app(tmp_path).test_client()
    assert client.get("/api/state").status_code == 401
    demo_login(client)
    data = client.get("/api/state").get_json()
    assert data["current_user"]["username"] == "alexey"
    assert any(chat["title"] == "Антон" for chat in data["chats"])
    assert any(chat["title"] == "Мира · тест" and chat["test_companion"] for chat in data["chats"])
    assert len(data["inbox"]) == 5


def test_notification_preferences_are_server_backed_and_scoped_to_chat(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    state = client.get("/api/state").get_json()
    chat_id = state["chats"][0]["id"]

    defaults = client.get(f"/api/notifications/settings?chat_id={chat_id}")
    assert defaults.status_code == 200
    assert defaults.get_json()["settings"] == {
        "quiet_enabled": False, "quiet_start": "22:00", "quiet_end": "08:00", "timezone": "UTC",
    }
    assert defaults.get_json()["chat"]["mode"] == "all"

    invalid = client.patch(
        "/api/notifications/settings", headers=auth_headers(token),
        json={"quiet_enabled": True, "quiet_start": "25:00", "quiet_end": "08:00", "timezone": "Europe/Moscow"},
    )
    assert invalid.status_code == 400

    saved = client.patch(
        "/api/notifications/settings", headers=auth_headers(token),
        json={
            "quiet_enabled": True, "quiet_start": "23:00", "quiet_end": "07:30",
            "timezone": "Europe/Moscow", "chat_id": chat_id, "chat_mode": "mentions",
        },
    )
    assert saved.status_code == 200
    current = client.get(f"/api/notifications/settings?chat_id={chat_id}").get_json()
    assert current["settings"]["quiet_enabled"] is True
    assert current["settings"]["timezone"] == "Europe/Moscow"
    assert current["chat"]["mode"] == "mentions"


def test_appearance_preferences_sync_between_sessions_and_emit_realtime_event(tmp_path):
    application = make_test_app(tmp_path)
    desktop, phone = application.test_client(), application.test_client()
    desktop_token = demo_login(desktop)
    demo_login(phone)
    initial = phone.get("/api/state").get_json()
    assert initial["appearance"] == {"theme": None, "message_color": None, "updated_at": None}
    cursor = initial["event_cursor"]

    invalid = desktop.patch(
        "/api/preferences/appearance", headers=auth_headers(desktop_token),
        json={"theme": "unknown", "message_color": "blue"},
    )
    assert invalid.status_code == 400

    saved = desktop.patch(
        "/api/preferences/appearance", headers=auth_headers(desktop_token),
        json={"theme": "graphite", "message_color": "teal"},
    )
    assert saved.status_code == 200
    appearance = saved.get_json()["appearance"]
    assert appearance["theme"] == "graphite"
    assert appearance["message_color"] == "teal"
    assert appearance["updated_at"]

    phone_state = phone.get("/api/state").get_json()
    assert phone_state["appearance"] == appearance
    events = phone.get(f"/api/events?after={cursor}&wait=0").get_json()["events"]
    appearance_event = next(event for event in events if event["payload"].get("appearance"))
    assert appearance_event["kind"] == "presence"
    assert appearance_event["chat_id"] is None
    assert appearance_event["payload"]["appearance"] == appearance


def test_flask_web_push_can_save_delete_and_test_a_subscription(tmp_path, monkeypatch):
    sent = []

    def fake_webpush(**kwargs):
        sent.append(kwargs)

    monkeypatch.setattr(app_module, "webpush_send", fake_webpush)
    application = make_test_app(
        tmp_path,
        VAPID_PUBLIC_KEY="B" * 87,
        VAPID_PRIVATE_KEY="private-vapid-material",
        VAPID_SUBJECT="mailto:test@example.test",
    )
    client = application.test_client()
    token = demo_login(client)
    endpoint = "https://fcm.googleapis.com/fcm/send/test-device"
    subscription = {
        "endpoint": endpoint,
        "keys": {"p256dh": "A" * 87, "auth": "C" * 22},
    }

    config = client.get("/api/push/config")
    assert config.status_code == 200
    assert config.get_json() == {
        "enabled": True, "native_android_enabled": False,
        "public_key": "B" * 87, "reason": "",
    }

    invalid = client.put(
        "/api/push/subscription", headers=auth_headers(token),
        json={"subscription": {**subscription, "endpoint": "https://example.test/private"}},
    )
    assert invalid.status_code == 400

    saved = client.put(
        "/api/push/subscription", headers=auth_headers(token),
        json={"subscription": subscription},
    )
    assert saved.status_code == 200
    with application.app_context():
        row = app_module.get_db().execute(
            "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?", (endpoint,),
        ).fetchone()
        assert dict(row) == {"endpoint": endpoint, "p256dh": "A" * 87, "auth": "C" * 22}

    tested = client.post("/api/push/test", headers=auth_headers(token), json={"endpoint": endpoint})
    assert tested.status_code == 200
    assert sent[-1]["subscription_info"]["endpoint"] == endpoint
    assert sent[-1]["vapid_claims"] == {"sub": "mailto:test@example.test"}
    assert sent[-1]["headers"] == {"Urgency": "high"}
    assert '\"force_show\":true' in sent[-1]["data"]

    deleted = client.delete("/api/push/subscription", headers=auth_headers(token), json={"endpoint": endpoint})
    assert deleted.status_code == 200
    assert client.post("/api/push/test", headers=auth_headers(token), json={"endpoint": endpoint}).status_code == 404


def test_message_push_never_holds_sqlite_write_lock_during_provider_io(tmp_path, monkeypatch):
    application = make_test_app(
        tmp_path,
        VAPID_PUBLIC_KEY="B" * 87,
        VAPID_PRIVATE_KEY="private-vapid-material",
        VAPID_SUBJECT="mailto:test@example.test",
    )
    monkeypatch.setattr(app_module, "fcm_configured", lambda _config: False)
    database = application.config["DATABASE"]
    with application.app_context():
        db = app_module.get_db()
        message = db.execute(
            """
            SELECT messages.id, messages.chat_id, messages.sender_id, recipient.user_id AS recipient_id
            FROM messages
            JOIN chat_members recipient ON recipient.chat_id = messages.chat_id
              AND recipient.user_id != messages.sender_id
            ORDER BY messages.id LIMIT 1
            """
        ).fetchone()
        assert message is not None
        # Seeded demo history is marked read; exercise an eligible unread push.
        db.execute("UPDATE chat_read_state SET last_read_message_id=0 WHERE user_id=? AND chat_id=?",
                   (message["recipient_id"], message["chat_id"]))
        for index in range(2):
            db.execute(
                """
                INSERT INTO push_subscriptions
                  (user_id, device_id, endpoint, p256dh, auth, created_at, last_used_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (int(message["recipient_id"]), f"device-{index}", f"https://push.example/{index}",
                 "A" * 87, "C" * 22, app_module.utc_now(), "2000-01-01T00:00:00+00:00"),
            )
        db.commit()

    second_provider_call = threading.Event()
    release_provider = threading.Event()
    calls = []
    errors = []

    def stalled_web_push(_config, subscription, _payload):
        calls.append(int(subscription["id"]))
        if len(calls) == 1:
            assert release_provider.wait(5)
        else:
            second_provider_call.set()

    def deliver():
        try:
            app_module.deliver_push_for_message(
                application.config, int(message["chat_id"]), int(message["id"]), int(message["sender_id"]),
            )
        except Exception as error:
            errors.append(error)

    monkeypatch.setattr(app_module, "send_web_push", stalled_web_push)
    worker = threading.Thread(target=deliver)
    worker.start()
    try:
        assert second_provider_call.wait(2)
        with sqlite3.connect(database, timeout=0.25) as concurrent:
            concurrent.execute(
                "UPDATE users SET last_seen = ? WHERE id = ?",
                (app_module.utc_now(), int(message["sender_id"])),
            )
    finally:
        release_provider.set()
        worker.join(5)
    assert not worker.is_alive()
    assert errors == []
    with sqlite3.connect(database) as db:
        assert db.execute(
            "SELECT COUNT(*) FROM push_subscriptions WHERE last_used_at != '2000-01-01T00:00:00+00:00'"
        ).fetchone()[0] == 2


def test_native_fcm_registration_rotation_test_and_removal(tmp_path, monkeypatch):
    sent = []
    monkeypatch.setattr(app_module, "fcm_configured", lambda _config: True)
    monkeypatch.setattr(app_module, "send_fcm_push", lambda _config, token, payload: sent.append((token, payload)))
    application = make_test_app(tmp_path)
    client = application.test_client()
    csrf = demo_login(client, "androiddevice0123456789abcdef")
    device_id = "androiddevice0123456789abcdef"
    headers = auth_headers(csrf) | {"X-Takt-Device-Id": device_id}
    first_token = "fcm:first-token_" + "A" * 64
    second_token = "fcm:rotated-token_" + "B" * 64

    assert client.get("/api/push/config").get_json()["native_android_enabled"] is True
    assert client.put("/api/push/native", headers=headers, json={"token": "short", "platform": "android"}).status_code == 400
    saved = client.put("/api/push/native", headers=headers, json={"token": first_token, "platform": "android"})
    assert saved.status_code == 200
    registration_key = saved.get_json()["registration_key"]
    assert len(registration_key) >= 32

    with application.app_context():
        row = app_module.get_db().execute(
            "SELECT device_id, token, refresh_secret_hash FROM native_push_subscriptions WHERE device_id = ?",
            (device_id,),
        ).fetchone()
        assert row["token"] == first_token
        assert row["refresh_secret_hash"] == hashlib.sha256(registration_key.encode()).hexdigest()
        assert row["refresh_secret_hash"] != registration_key

    rejected = client.post("/api/push/native/refresh", json={
        "device_id": device_id, "token": second_token, "registration_key": "wrong-key",
    })
    assert rejected.status_code == 404
    refreshed = client.post("/api/push/native/refresh", json={
        "device_id": device_id, "token": second_token, "registration_key": registration_key,
    })
    assert refreshed.status_code == 200

    tested = client.post("/api/push/native/test", headers=headers, json={})
    assert tested.status_code == 200
    assert sent == [(second_token, {
        "title": "Такт", "body": "Тестовое фоновое уведомление работает",
        "url": "/", "badge_count": 1, "force_show": "true",
        "user_id": client.get('/api/state').get_json()['current_user']['id'],
    })]
    assert client.delete("/api/push/native", headers=headers, json={}).status_code == 200
    assert client.post("/api/push/native/test", headers=headers, json={}).status_code == 404

    saved_again = client.put("/api/push/native", headers=headers, json={"token": first_token, "platform": "android"})
    assert saved_again.status_code == 200
    with application.app_context():
        app_module.get_db().execute(
            """INSERT INTO push_subscriptions
               (user_id, device_id, endpoint, p256dh, auth, created_at, last_used_at)
               VALUES (1, ?, ?, ?, ?, ?, ?)""",
            (device_id, "https://push.example/logout", "A" * 44, "B" * 24,
             app_module.utc_now(), app_module.utc_now()),
        )
        app_module.get_db().commit()
    assert client.post("/api/auth/logout", headers=headers, json={}).status_code == 200
    with application.app_context():
        assert app_module.get_db().execute(
            "SELECT 1 FROM native_push_subscriptions WHERE device_id = ?", (device_id,),
        ).fetchone() is None
        assert app_module.get_db().execute(
            "SELECT 1 FROM push_subscriptions WHERE device_id = ?", (device_id,),
        ).fetchone() is None


def test_native_fcm_uses_high_priority_data_delivery_with_offline_ttl(monkeypatch):
    sent = []

    class FakeAndroidConfig:
        def __init__(self, **values):
            self.__dict__.update(values)

    class FakeMessage:
        def __init__(self, **values):
            self.__dict__.update(values)

    class FakeMessaging:
        AndroidConfig = FakeAndroidConfig
        Message = FakeMessage

        @staticmethod
        def send(message, app):
            sent.append((message, app))

    firebase_app = object()
    monkeypatch.setattr(app_module, "firebase_messaging", FakeMessaging)
    monkeypatch.setattr(app_module, "firebase_app_for_config", lambda _config: firebase_app)
    app_module.send_fcm_push(
        {"FCM_SERVICE_ACCOUNT_B64": "configured"},
        "fcm:test-token_" + "A" * 64,
        {"chat_id": 7, "message_id": 12, "badge_count": 3},
    )

    message, application = sent[0]
    assert application is firebase_app
    assert message.data == {"chat_id": "7", "message_id": "12", "badge_count": "3"}
    assert message.android.priority == "high"
    assert message.android.ttl == timedelta(hours=24)
    assert message.android.collapse_key == "chat-7"
    app_module.send_fcm_push({'FCM_SERVICE_ACCOUNT_B64': 'configured'},
        'fcm:test-token_' + 'A' * 64, {'type': 'reaction', 'chat_id': 7, 'notification_id': 12})
    assert sent[-1][0].android.collapse_key == 'reaction-7'
    assert sent[-1][0].data['notification_id'] == '12'


def test_registration_login_and_user_search(tmp_path):
    app = make_test_app(tmp_path)
    newcomer = app.test_client()
    registered = newcomer.post("/api/auth/register", json={
        "display_name": "Ирина Смирнова", "username": "irina", "password": "strong-pass",
    })
    assert registered.status_code == 201
    newcomer_chats = newcomer.get("/api/state").get_json()["chats"]
    assert len(newcomer_chats) == 2
    assert newcomer_chats[0]["title"] == "Избранное"
    assert newcomer_chats[0]["saved"] is True
    assert newcomer_chats[1]["title"] == "Мира · тест"
    assert newcomer_chats[1]["test_companion"] is True

    alexey = app.test_client()
    demo_login(alexey)
    users = alexey.get("/api/users?q=ирин").get_json()["users"]
    assert users[0]["username"] == "irina"

    wrong = app.test_client().post("/api/auth/login", json={"username": "irina", "password": "wrong-pass"})
    assert wrong.status_code == 401


def test_saved_chat_is_unique_always_first_realtime_and_protected(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    alice, bob = app.test_client(), app.test_client()
    alice_token = alice.post("/api/auth/register", json={
        "display_name": "Алиса", "username": "alice_saved", "password": "strong-pass",
    }).get_json()["csrf_token"]
    bob_token = bob.post("/api/auth/register", json={
        "display_name": "Боб", "username": "bob_saved", "password": "strong-pass",
    }).get_json()["csrf_token"]

    first_state = alice.get("/api/state").get_json()
    saved = first_state["chats"][0]
    assert saved["saved"] is True
    assert saved["title"] == "Избранное"
    assert saved["kind"] == "direct"
    assert saved["member_count"] == 1
    assert "peer_user_id" not in saved
    assert saved["unread_count"] == 0

    sent = alice.post(
        f"/api/chats/{saved['id']}/messages",
        headers=auth_headers(alice_token),
        json={"body": "Заметка для себя", "client_id": "saved-note-1"},
    )
    assert sent.status_code == 201
    message_id = sent.get_json()["message"]["id"]
    events = alice.get(f"/api/events?after={first_state['event_cursor']}&wait=0").get_json()["events"]
    assert any(event["kind"] == "message" and event["payload"]["message_id"] == message_id for event in events)
    history = alice.get(f"/api/chats/{saved['id']}/messages").get_json()["messages"]
    assert [message["body"] for message in history] == ["Заметка для себя"]
    assert alice.get("/api/state").get_json()["inbox"] == []

    direct = alice.post("/api/chats", headers=auth_headers(alice_token), json={
        "kind": "direct", "usernames": ["bob_saved"],
    })
    assert direct.status_code == 201
    direct_id = direct.get_json()["chat"]["id"]
    newer = bob.post(
        f"/api/chats/{direct_id}/messages",
        headers=auth_headers(bob_token),
        json={"body": "Более новое сообщение", "client_id": "newer-than-saved-1"},
    )
    assert newer.status_code == 201

    repeated_state = alice.get("/api/state").get_json()
    assert repeated_state["chats"][0]["id"] == saved["id"]
    assert sum(chat.get("saved") is True for chat in repeated_state["chats"]) == 1
    assert alice.post(f"/api/chats/{saved['id']}/trash", headers=auth_headers(alice_token)).status_code == 409
    assert alice.post(f"/api/chats/{saved['id']}/calls", headers=auth_headers(alice_token)).status_code == 409

    connection = sqlite3.connect(app.config["DATABASE"])
    saved_count = connection.execute(
        "SELECT COUNT(*) FROM chats WHERE saved_owner_id = ?", (first_state["current_user"]["id"],)
    ).fetchone()[0]
    connection.close()
    assert saved_count == 1


def test_deleted_message_disappears_and_chat_summary_falls_back(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    alice, bob = app.test_client(), app.test_client()
    alice_token = alice.post("/api/auth/register", json={
        "display_name": "Алиса", "username": "alice_silent_delete", "password": "strong-pass",
    }).get_json()["csrf_token"]
    bob_token = bob.post("/api/auth/register", json={
        "display_name": "Боб", "username": "bob_silent_delete", "password": "strong-pass",
    }).get_json()["csrf_token"]
    chat_id = alice.post("/api/chats", headers=auth_headers(alice_token), json={
        "kind": "direct", "usernames": ["bob_silent_delete"],
    }).get_json()["chat"]["id"]
    first = alice.post(f"/api/chats/{chat_id}/messages", headers=auth_headers(alice_token), json={
        "body": "Предыдущее сообщение", "client_id": "silent-delete-first",
    }).get_json()["message"]
    removed = alice.post(f"/api/chats/{chat_id}/messages", headers=auth_headers(alice_token), json={
        "body": "Это сообщение исчезнет", "client_id": "silent-delete-second",
    }).get_json()["message"]
    before = next(chat for chat in bob.get("/api/state").get_json()["chats"] if chat["id"] == chat_id)
    assert before["last_message"] == "Это сообщение исчезнет"
    assert before["unread_count"] == 2

    assert alice.delete(f"/api/messages/{removed['id']}", headers=auth_headers(alice_token)).status_code == 200
    after = next(chat for chat in bob.get("/api/state").get_json()["chats"] if chat["id"] == chat_id)
    assert after["last_message_id"] == first["id"]
    assert after["last_message"] == "Предыдущее сообщение"
    assert after["unread_count"] == 1
    assert [message["id"] for message in bob.get(f"/api/chats/{chat_id}/messages?peek=1").get_json()["messages"]] == [first["id"]]


def test_chat_trash_is_private_restorable_and_permanent_only_for_current_user(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    alice = app.test_client()
    bob = app.test_client()
    alice_token = alice.post("/api/auth/register", json={
        "display_name": "Алиса", "username": "alice", "password": "strong-pass",
    }).get_json()["csrf_token"]
    bob_token = bob.post("/api/auth/register", json={
        "display_name": "Боб", "username": "bob", "password": "strong-pass",
    }).get_json()["csrf_token"]

    created = alice.post(
        "/api/chats", headers=auth_headers(alice_token),
        json={"kind": "direct", "usernames": ["bob"]},
    )
    assert created.status_code == 201
    chat_id = created.get_json()["chat"]["id"]
    assert any(chat["id"] == chat_id for chat in bob.get("/api/state").get_json()["chats"])
    sent = bob.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(bob_token), json={"body": "Привет"},
    )
    assert sent.status_code == 201
    assert alice.post(f"/api/chats/{chat_id}/unread", headers=auth_headers(alice_token)).status_code == 200
    assert next(chat for chat in alice.get("/api/state").get_json()["chats"] if chat["id"] == chat_id)["unread_count"] == 1

    moved = alice.post(f"/api/chats/{chat_id}/trash", headers=auth_headers(alice_token))
    assert moved.status_code == 200
    assert all(chat["id"] != chat_id for chat in alice.get("/api/state").get_json()["chats"])
    assert alice.get(f"/api/chats/{chat_id}/messages").status_code == 404
    trash = alice.get("/api/chats/trash").get_json()["chats"]
    assert [chat["id"] for chat in trash] == [chat_id]
    assert bob.get("/api/chats/trash").get_json()["chats"] == []
    assert bob.get(f"/api/chats/{chat_id}/messages").status_code == 200

    restored = alice.post(f"/api/chats/{chat_id}/restore", headers=auth_headers(alice_token))
    assert restored.status_code == 200
    assert any(chat["id"] == chat_id for chat in alice.get("/api/state").get_json()["chats"])

    alice.post(f"/api/chats/{chat_id}/trash", headers=auth_headers(alice_token))
    removed = alice.delete(f"/api/chats/{chat_id}", headers=auth_headers(alice_token))
    assert removed.status_code == 200
    assert alice.get("/api/chats/trash").get_json()["chats"] == []
    assert alice.get(f"/api/chats/{chat_id}/messages").status_code == 404
    bob_state = bob.get("/api/state").get_json()
    assert any(chat["id"] == chat_id and chat["title"] == "Алиса" for chat in bob_state["chats"])
    assert bob.get(f"/api/chats/{chat_id}/messages").status_code == 200

    replacement = alice.post(
        "/api/chats", headers=auth_headers(alice_token),
        json={"kind": "direct", "usernames": ["bob"]},
    )
    assert replacement.status_code == 201
    assert replacement.get_json()["chat"]["id"] != chat_id


def test_profile_settings_and_avatar_are_persistent(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    headers = auth_headers(token)

    updated = client.patch(
        "/api/profile", headers=headers,
        json={"display_name": "Алексей Тактов", "bio": "Люблю спокойные переписки"},
    )
    assert updated.status_code == 200
    assert updated.get_json()["user"]["bio"] == "Люблю спокойные переписки"
    assert client.get("/api/state").get_json()["current_user"]["display_name"] == "Алексей Тактов"

    png = image_bytes()
    uploaded = client.put(
        "/api/profile/avatar", headers=headers,
        data={"file": (io.BytesIO(png), "avatar.png")}, content_type="multipart/form-data",
    )
    assert uploaded.status_code == 200
    avatar_url = uploaded.get_json()["user"]["avatar"]
    assert avatar_url.startswith("/api/users/1/avatar?v=")
    avatar = client.get(avatar_url)
    assert avatar.status_code == 200
    assert avatar.mimetype == "image/png"
    assert avatar.headers["Cache-Control"] == "private, max-age=86400, stale-while-revalidate=300"
    assert avatar.data == png
    avatar.close()

    connection = sqlite3.connect(app.config["DATABASE"])
    assert connection.execute(
        "SELECT action, content_type, size FROM profile_avatar_events WHERE user_id = 1 ORDER BY id"
    ).fetchall() == [("uploaded", "image/png", len(png))]
    connection.close()

    removed = client.delete("/api/profile/avatar", headers=headers)
    assert removed.status_code == 200
    assert removed.get_json()["user"]["avatar"] == "АТ"
    assert client.get(avatar_url).status_code == 404
    connection = sqlite3.connect(app.config["DATABASE"])
    assert connection.execute(
        "SELECT action, content_type, size FROM profile_avatar_events WHERE user_id = 1 ORDER BY id"
    ).fetchall() == [("uploaded", "image/png", len(png)), ("deleted", None, None)]
    connection.close()


@pytest.mark.parametrize(("image_format", "filename", "content_type"), [
    ("PNG", "avatar.png", "image/png"),
    ("JPEG", "avatar.jpg", "image/jpeg"),
    ("WEBP", "avatar.webp", "image/webp"),
    ("GIF", "avatar.gif", "image/gif"),
])
def test_profile_avatar_accepts_real_supported_images_without_reencoding(tmp_path, image_format, filename, content_type):
    app = make_test_app(tmp_path)
    client = app.test_client()
    headers = auth_headers(demo_login(client))
    original = image_bytes(image_format)

    uploaded = client.put(
        "/api/profile/avatar", headers=headers,
        data={"file": (io.BytesIO(original), filename, content_type)}, content_type="multipart/form-data",
    )

    assert uploaded.status_code == 200
    stored = client.get(uploaded.get_json()["user"]["avatar"])
    assert stored.status_code == 200
    assert stored.mimetype == content_type
    assert stored.data == original


def test_profile_avatar_rejects_corrupt_and_mime_disguised_images_without_changing_fallback(tmp_path):
    client = make_test_app(tmp_path).test_client()
    headers = auth_headers(demo_login(client))
    fallback = client.get("/api/state").get_json()["current_user"]["avatar"]
    cases = [
        (b"\x89PNG\r\n\x1a\nnot-an-image", "broken.png", "image/png"),
        (image_bytes("JPEG"), "disguised.png", "image/png"),
    ]

    for payload, filename, content_type in cases:
        response = client.put(
            "/api/profile/avatar", headers=headers,
            data={"file": (io.BytesIO(payload), filename, content_type)}, content_type="multipart/form-data",
        )
        assert response.status_code == 415
        assert response.get_json()["code"] == "UNSUPPORTED_MEDIA_TYPE"
        assert client.get("/api/state").get_json()["current_user"]["avatar"] == fallback


def test_animated_profile_avatar_preserves_frames_and_rejects_truncated_replacement(tmp_path):
    client = make_test_app(tmp_path).test_client()
    headers = auth_headers(demo_login(client))
    original = (ROOT / "tests/fixtures/avatar-animated.gif").read_bytes()
    response = client.put("/api/profile/avatar", headers=headers,
        data={"file": (io.BytesIO(original), "avatar.gif", "image/gif")})
    assert response.status_code == 200
    avatar_url = response.get_json()["user"]["avatar"]
    stored = client.get(avatar_url)
    assert stored.mimetype == "image/gif"
    assert stored.data == original
    with app_module.Image.open(io.BytesIO(stored.data)) as image:
        assert image.n_frames == 2
        assert image.info["loop"] == 0
        assert image.info["duration"] == 120
        image.seek(1)
        assert image.info["duration"] == 240
    stored.close()
    for invalid in (original[:-8], original[:6], image_bytes("PNG")):
        rejected = client.put("/api/profile/avatar", headers=headers,
            data={"file": (io.BytesIO(invalid), "broken.gif", "image/gif")})
        assert rejected.status_code == 415
        assert client.get("/api/state").get_json()["current_user"]["avatar"] == avatar_url
    assert client.delete("/api/profile/avatar", headers=headers).status_code == 200
    assert client.get(avatar_url).status_code == 404


def test_animated_profile_avatar_crop_applies_to_every_frame_and_preserves_timing(tmp_path):
    client = make_test_app(tmp_path).test_client()
    headers = auth_headers(demo_login(client))
    original = animated_crop_test_bytes()
    response = client.put(
        "/api/profile/avatar", headers=headers,
        data={
            "file": (io.BytesIO(original), "avatar.gif", "image/gif"),
            "crop_x": "4", "crop_y": "0", "crop_size": "4",
        }, content_type="multipart/form-data",
    )
    assert response.status_code == 200
    stored = client.get(response.get_json()["user"]["avatar"])
    assert stored.mimetype == "image/gif"
    assert stored.data != original
    with app_module.Image.open(io.BytesIO(stored.data)) as image:
        assert image.size == (384, 384)
        assert image.n_frames == 2
        assert image.info["loop"] == 3
        assert image.info["duration"] == 120
        first_pixel = image.convert("RGB").getpixel((192, 192))
        image.seek(1)
        assert image.info["duration"] == 240
        second_pixel = image.convert("RGB").getpixel((192, 192))
    assert first_pixel[2] > first_pixel[0]
    assert second_pixel[1] > second_pixel[0]


def test_invalid_gif_crop_does_not_replace_existing_avatar(tmp_path):
    client = make_test_app(tmp_path).test_client()
    headers = auth_headers(demo_login(client))
    original = (ROOT / "tests/fixtures/avatar-animated.gif").read_bytes()
    uploaded = client.put("/api/profile/avatar", headers=headers,
        data={"file": (io.BytesIO(original), "avatar.gif", "image/gif")})
    avatar_url = uploaded.get_json()["user"]["avatar"]
    rejected = client.put(
        "/api/profile/avatar", headers=headers,
        data={
            "file": (io.BytesIO(animated_crop_test_bytes()), "replacement.gif", "image/gif"),
            "crop_x": "7", "crop_y": "0", "crop_size": "4",
        }, content_type="multipart/form-data",
    )
    assert rejected.status_code == 400
    assert client.get("/api/state").get_json()["current_user"]["avatar"] == avatar_url
    assert client.get(avatar_url).data == original


def test_animated_profile_avatar_limits_total_decoded_work(monkeypatch):
    original = (ROOT / "tests/fixtures/avatar-animated.gif").read_bytes()
    monkeypatch.setattr(app_module, "PROFILE_AVATAR_MAX_GIF_FRAMES", 1)
    assert app_module.validate_profile_avatar(original, "image/gif") is None
    monkeypatch.setattr(app_module, "PROFILE_AVATAR_MAX_GIF_FRAMES", 512)
    monkeypatch.setattr(app_module, "PROFILE_AVATAR_MAX_GIF_PIXELS", 1000)
    assert app_module.validate_profile_avatar(original, "image/gif") is None


def test_p0_peer_avatar_and_message_delivery_cross_two_sessions(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    sender = app.test_client()
    receiver = app.test_client()

    sender_registration = sender.post("/api/auth/register", json={
        "username": "p0_sender", "display_name": "Отправитель P0", "password": "test-password",
    })
    receiver_registration = receiver.post("/api/auth/register", json={
        "username": "p0_receiver", "display_name": "Получатель P0", "password": "test-password",
    })
    assert sender_registration.status_code == 201
    assert receiver_registration.status_code == 201
    sender_headers = auth_headers(sender_registration.get_json()["csrf_token"])
    receiver_headers = auth_headers(receiver_registration.get_json()["csrf_token"])

    avatar_bytes = image_bytes()
    avatar_upload = receiver.put(
        "/api/profile/avatar", headers=receiver_headers,
        data={"file": (io.BytesIO(avatar_bytes), "peer.png")}, content_type="multipart/form-data",
    )
    assert avatar_upload.status_code == 200
    receiver_id = int(avatar_upload.get_json()["user"]["id"])
    avatar_url = avatar_upload.get_json()["user"]["avatar"]
    assert avatar_url.startswith(f"/api/users/{receiver_id}/avatar?v=")

    chat_response = sender.post(
        "/api/chats", headers=sender_headers,
        json={"kind": "direct", "usernames": ["p0_receiver"]},
    )
    assert chat_response.status_code == 201
    chat_id = int(chat_response.get_json()["chat"]["id"])
    receiver_state = receiver.get("/api/state").get_json()
    receiver_cursor = int(receiver_state["event_cursor"])
    sender_chat = next(chat for chat in sender.get("/api/state").get_json()["chats"] if int(chat["id"]) == chat_id)
    assert int(sender_chat["peer_user_id"]) == receiver_id
    assert sender_chat["avatar"] == avatar_url

    peer_avatar = sender.get(avatar_url)
    assert peer_avatar.status_code == 200
    assert peer_avatar.mimetype == "image/png"
    assert peer_avatar.data == avatar_bytes

    text_payload = {"body": "Сквозная доставка P0", "client_id": "p0-text-stable-client-id"}
    sent = sender.post(f"/api/chats/{chat_id}/messages", headers=sender_headers, json=text_payload)
    duplicate = sender.post(f"/api/chats/{chat_id}/messages", headers=sender_headers, json=text_payload)
    assert sent.status_code == 201
    assert duplicate.status_code == 200
    message_id = int(sent.get_json()["message"]["id"])
    assert duplicate.get_json()["message"]["id"] == message_id

    receiver_events = receiver.get(f"/api/events?after={receiver_cursor}&wait=0").get_json()["events"]
    assert any(event["kind"] == "message" and int(event["payload"]["message_id"]) == message_id for event in receiver_events)
    receiver_thread = receiver.get(f"/api/chats/{chat_id}/messages").get_json()["messages"]
    delivered = [message for message in receiver_thread if message.get("client_id") == text_payload["client_id"]]
    assert len(delivered) == 1
    assert delivered[0]["id"] == message_id
    assert delivered[0]["body"] == text_payload["body"]

    reply = receiver.post(f"/api/chats/{chat_id}/messages", headers=receiver_headers, json={
        "body": "Ответ получателя P0", "reply_to_id": message_id, "client_id": "p0-reply-stable-client-id",
    })
    assert reply.status_code == 201
    assert reply.get_json()["message"]["reply"]["id"] == message_id

    attachment = sender.post(
        f"/api/chats/{chat_id}/attachments", headers=sender_headers,
        data={
            "client_id": "p0-attachment-stable-client-id",
            "message_client_id": "p0-attachment-message-stable-client-id",
            "file": (io.BytesIO(b"p0 attachment bytes"), "p0.txt"),
        },
        content_type="multipart/form-data",
    )
    assert attachment.status_code == 201
    attachment_message_id = int(attachment.get_json()["message"]["id"])
    received_attachment = next(
        message for message in receiver.get(f"/api/chats/{chat_id}/messages").get_json()["messages"]
        if int(message["id"]) == attachment_message_id
    )
    assert received_attachment["client_id"] == "p0-attachment-message-stable-client-id"
    assert received_attachment["attachment"]["name"] == "p0.txt"


def test_test_companion_is_removed_when_demo_database_becomes_production(tmp_path):
    database_name = "demo-to-production.sqlite3"
    demo_client = make_test_app(tmp_path, database_name).test_client()
    demo_login(demo_client)
    demo_state = demo_client.get("/api/state").get_json()
    assert any(chat["test_companion"] for chat in demo_state["chats"])

    production_app = make_test_app(
        tmp_path,
        database_name,
        PRODUCTION_MODE=True,
        DEMO_MODE=False,
        SESSION_COOKIE_SECURE=True,
    )
    production_client = production_app.test_client()
    registered = production_client.post("/api/auth/register", json={
        "display_name": "Новый пользователь", "username": "production_user", "password": "strong-pass",
    })
    assert registered.status_code == 201
    production_state = production_client.get("/api/state").get_json()
    assert len(production_state["chats"]) == 1
    assert production_state["chats"][0]["saved"] is True
    assert production_client.get("/api/users?q=takt_test_companion").get_json()["users"] == []


def test_login_and_authenticated_mutations_are_rate_limited(tmp_path, monkeypatch):
    # Keep the requests in a single rate-limit window even if the wall
    # clock crosses a minute boundary while the test hashes passwords.
    limiter = app_module.consume_rate_limit
    now = int(time.time())
    monkeypatch.setattr(app_module, "consume_rate_limit", partial(limiter, now_seconds=now))
    app = make_test_app(tmp_path, RATE_LIMIT_MUTATIONS=2, RATE_LIMIT_MUTATION_WINDOW=60)
    account = app.test_client()
    registered = account.post("/api/auth/register", json={
        "display_name": "Лимит Тест", "username": "limit_test", "password": "strong-pass",
    })
    assert registered.status_code == 201

    attacker = app.test_client()
    for _ in range(10):
        assert attacker.post(
            "/api/auth/login", json={"username": "limit_test", "password": "wrong-pass"},
        ).status_code == 401
    blocked_login = attacker.post(
        "/api/auth/login", json={"username": "limit_test", "password": "wrong-pass"},
    )
    assert blocked_login.status_code == 429
    assert blocked_login.get_json()["code"] == "RATE_LIMITED"
    assert int(blocked_login.headers["Retry-After"]) >= 1

    client = app.test_client()
    token = demo_login(client)
    for _ in range(2):
        assert client.post("/api/presence", headers=auth_headers(token), json={}).status_code == 200
    blocked_mutation = client.post("/api/presence", headers=auth_headers(token), json={})
    assert blocked_mutation.status_code == 429
    assert blocked_mutation.headers["RateLimit-Limit"] == "2"
    assert blocked_mutation.get_json()["retry_after"] >= 1
    monkeypatch.setattr(app_module, "consume_rate_limit", partial(limiter, now_seconds=now + 60))
    assert client.post("/api/presence", headers=auth_headers(token), json={}).status_code == 200


def test_upload_rate_limit_allows_mobile_album_retry_budget(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    for _ in range(60):
        # Invalid uploads still count against the same route budget, without
        # creating files or messages in this rate-limit regression test.
        assert client.put("/api/profile/avatar", headers=auth_headers(token)).status_code == 400
    limited = client.put("/api/profile/avatar", headers=auth_headers(token))
    assert limited.status_code == 429
    assert limited.headers["RateLimit-Limit"] == "60"
    assert int(limited.headers["Retry-After"]) > 0


def test_create_direct_chat_and_exchange_messages_between_users(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    created = alexey.post("/api/chats", headers=auth_headers(alexey_token), json={"kind": "direct", "usernames": ["anton"]})
    assert created.status_code == 200
    chat_id = created.get_json()["chat"]["id"]

    sent = alexey.post(
        f"/api/chats/{chat_id}/messages",
        headers=auth_headers(alexey_token),
        json={"body": "Сообщение между двумя аккаунтами"},
    )
    assert sent.status_code == 201
    assert sent.get_json()["message"]["delivered_at"] is None
    assert sent.get_json()["message"]["read_at"] is None

    anton = app.test_client()
    logged_in = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"})
    assert logged_in.status_code == 200
    anton_state = anton.get("/api/state").get_json()
    direct = next(chat for chat in anton_state["chats"] if chat["id"] == chat_id)
    assert direct["title"] == "Алексей Соколов"
    assert direct["last_sender"] == "Алексей Соколов"
    assert direct["last_sender_id"] != anton_state["current_user"]["id"]
    assert direct["unread_count"] == 1
    assert any(item["body"] == "Сообщение между двумя аккаунтами" for item in anton_state["inbox"])
    peeked = anton.get(f"/api/chats/{chat_id}/messages?peek=1")
    assert peeked.status_code == 200
    assert any(message["body"] == "Сообщение между двумя аккаунтами" for message in peeked.get_json()["messages"])
    peek_state = anton.get("/api/state").get_json()
    assert next(chat for chat in peek_state["chats"] if chat["id"] == chat_id)["unread_count"] == 1
    assert any(item["chat_id"] == chat_id for item in peek_state["inbox"])
    anton.get(f"/api/chats/{chat_id}/messages")
    passive_state = anton.get("/api/state").get_json()
    assert next(chat for chat in passive_state["chats"] if chat["id"] == chat_id)["unread_count"] == 1
    anton.get(f"/api/chats/{chat_id}/messages?read=1", headers=read_headers(anton))
    read_state = anton.get("/api/state").get_json()
    assert next(chat for chat in read_state["chats"] if chat["id"] == chat_id)["unread_count"] == 0
    assert not any(item["chat_id"] == chat_id for item in read_state["inbox"])
    alexey_thread = alexey.get(f"/api/chats/{chat_id}/messages").get_json()["messages"]
    delivered = next(message for message in alexey_thread if message["body"] == "Сообщение между двумя аккаунтами")
    assert delivered["read_at"] is not None


def test_read_receipt_stops_at_last_message_known_to_reader(tmp_path):
    app = make_test_app(tmp_path)
    sender = app.test_client()
    token = demo_login(sender)
    reader = app.test_client()
    assert reader.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).status_code == 200
    chat_id = 1
    first = sender.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(token),
                        json={'body': 'Already visible', 'client_id': 'bounded-read-first'}).get_json()['message']['id']
    cursor = sender.get('/api/state').get_json()['event_cursor']
    second = sender.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(token),
                         json={'body': 'Arrived during read', 'client_id': 'bounded-read-second'}).get_json()['message']['id']
    assert second > first

    response = reader.get(f'/api/chats/{chat_id}/messages?read=1&through={first}', headers=read_headers(reader))
    assert response.status_code == 200
    rows = {message['id']: message for message in sender.get(f'/api/chats/{chat_id}/messages').get_json()['messages']}
    assert rows[first]['read_at'] is not None
    assert rows[second]['read_at'] is None
    state = reader.get('/api/state').get_json()
    assert next(chat for chat in state['chats'] if chat['id'] == chat_id)['unread_count'] == 1
    assert any(item['message_id'] == second for item in state['inbox'])
    events = sender.get(f'/api/events?after={cursor}&wait=0').get_json()['events']
    assert [event['payload']['last_read_message_id'] for event in events if event['kind'] == 'read'] == [first]

    reader.get(f'/api/chats/{chat_id}/messages?read=1&through={second}', headers=read_headers(reader))
    rows = {message['id']: message for message in sender.get(f'/api/chats/{chat_id}/messages').get_json()['messages']}
    assert rows[second]['read_at'] is not None
    assert next(chat for chat in reader.get('/api/state').get_json()['chats'] if chat['id'] == chat_id)['unread_count'] == 0


def test_recent_chat_page_is_bounded_and_older_messages_remain_reachable(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    user_id = client.get('/api/state').get_json()['current_user']['id']
    with sqlite3.connect(app.config['DATABASE']) as connection:
        connection.executemany(
            "INSERT INTO messages (chat_id, sender_id, body, kind, created_at) VALUES (1, ?, ?, 'text', ?)",
            [(user_id, f'Page {index}', '2026-09-17T00:00:00Z') for index in range(125)],
        )
        expected = [row[0] for row in connection.execute('SELECT id FROM messages WHERE chat_id = 1 ORDER BY id')]
    seen = []
    before = 0
    while True:
        query = f'/api/chats/1/messages?peek=1&limit=40' + (f'&before={before}' if before else '')
        response = client.get(query)
        assert response.status_code == 200
        page = response.get_json()
        assert 0 < len(page['messages']) <= 40
        seen.extend(message['id'] for message in page['messages'])
        before = page['next_before']
        if not before:
            break
    assert sorted(seen) == expected
    assert len(seen) == len(set(seen))
    assert client.get('/api/chats/1/messages?limit=0').status_code == 400
    assert client.get('/api/chats/1/messages?limit=501').status_code == 400


def test_new_messages_after_cached_page_are_complete_and_keep_read_semantics(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    user_id = client.get('/api/state').get_json()['current_user']['id']
    with sqlite3.connect(app.config['DATABASE']) as connection:
        connection.executemany(
            "INSERT INTO messages (chat_id, sender_id, body, kind, created_at) VALUES (1, ?, ?, 'text', ?)",
            [(user_id, f'New {index}', '2026-09-17T00:00:00Z') for index in range(105)],
        )
        expected = [row[0] for row in connection.execute('SELECT id FROM messages WHERE chat_id = 1 ORDER BY id')]
    cursor = expected[5]
    with sqlite3.connect(app.config['DATABASE']) as connection:
        read_before = connection.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone()
    seen = []
    while True:
        response = client.get(f'/api/chats/1/messages?peek=1&after={cursor}&limit=40')
        assert response.status_code == 200
        page = response.get_json()
        assert 0 < len(page['messages']) <= 40
        seen.extend(message['id'] for message in page['messages'])
        cursor = page['next_after']
        if not cursor:
            break
    assert seen == expected[6:]
    too_large = client.get(f'/api/chats/1/messages?peek=1&after={expected[5]}&limit=40&complete=1').get_json()
    assert too_large['messages'] == [] and too_large['next_after']
    complete = client.get(f'/api/chats/1/messages?peek=1&after={expected[-41]}&limit=40&complete=1').get_json()
    assert [message['id'] for message in complete['messages']] == expected[-40:]
    assert complete['next_after'] is None
    assert client.get(f'/api/chats/1/messages?peek=1&after={expected[-1]}&limit=40').get_json()['messages'] == []
    with sqlite3.connect(app.config['DATABASE']) as connection:
        assert connection.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone() == read_before
    read_page = client.get(f'/api/chats/1/messages?read=1&after={expected[5]}&limit=40&through={expected[-1]}', headers=read_headers(client))
    assert read_page.status_code == 200
    with sqlite3.connect(app.config['DATABASE']) as connection:
        assert connection.execute('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = 1', (user_id,)).fetchone()[0] == expected[-1]
    for query in ('after=-1', 'after=no', 'after=999999999999999999999', 'after=5&before=10', 'after=5&focus=10'):
        assert client.get(f'/api/chats/1/messages?{query}').status_code == 400


def test_realtime_events_typing_presence_and_read_receipts(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    anton = app.test_client()
    anton_token = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"}).get_json()["csrf_token"]
    chat_id = 1

    anton_state = anton.get("/api/state").get_json()
    anton_user_id = anton_state["current_user"]["id"]
    anton_cursor = anton_state["event_cursor"]
    alexey_cursor = alexey.get("/api/state").get_json()["event_cursor"]
    sent = alexey.post(
        f"/api/chats/{chat_id}/messages",
        headers=auth_headers(alexey_token),
        json={"body": "Событие приходит без секундного опроса", "client_id": "realtime-message-1"},
    )
    message_id = sent.get_json()["message"]["id"]
    incoming_response = anton.get(f"/api/events?after={anton_cursor}&wait=0")
    assert incoming_response.headers["Cache-Control"] == "private, no-store, max-age=0"
    incoming = incoming_response.get_json()
    assert incoming["latest_cursor"] >= incoming["cursor"]
    message_event = next(event for event in incoming["events"] if event["kind"] == "message")
    assert message_event["chat_id"] == chat_id
    assert message_event["payload"]["message_id"] == message_id
    # Replaying a response with the same cursor must not create another delivery receipt.
    anton.get(f"/api/events?after={anton_cursor}&wait=0")
    delivered = next(message for message in alexey.get(f"/api/chats/{chat_id}/messages").get_json()["messages"] if message["id"] == message_id)
    assert delivered["delivered_at"] is not None
    assert delivered["read_at"] is None
    anton.get(f"/api/chats/{chat_id}/messages?peek=1")
    still_unread = next(message for message in alexey.get(f"/api/chats/{chat_id}/messages").get_json()["messages"] if message["id"] == message_id)
    assert still_unread["read_at"] is None
    connection = sqlite3.connect(app.config["DATABASE"])
    delivery_metric = connection.execute(
        "SELECT sample_count, value_total, value_max FROM operational_metrics WHERE metric = 'delivery_latency_ms' AND dimension = 'realtime'"
    ).fetchone()
    connection.close()
    assert delivery_metric and delivery_metric[0] >= 1
    assert 0 <= delivery_metric[2] <= 24 * 60 * 60 * 1000

    typing = anton.post(
        f"/api/chats/{chat_id}/typing", headers=auth_headers(anton_token), json={"typing": True},
    )
    assert typing.status_code == 200
    alexey_events = alexey.get(f"/api/events?after={alexey_cursor}&wait=0").get_json()
    assert any(event["kind"] == "typing" and event["payload"]["typing"] for event in alexey_events["events"])
    delivery_events = [event for event in alexey_events["events"] if event["kind"] == "delivery" and event["payload"]["message_id"] == message_id]
    assert len(delivery_events) == 1
    assert delivery_events[0]["payload"].get("delivered_at")
    alexey_cursor = alexey_events["cursor"]

    anton.get(f"/api/chats/{chat_id}/messages?read=1", headers=read_headers(anton))
    read_events = alexey.get(f"/api/events?after={alexey_cursor}&wait=0").get_json()["events"]
    assert any(
        event["kind"] == "read" and event["payload"]["last_read_message_id"] >= message_id
        for event in read_events
    )
    own_events = anton.get(f"/api/events?after={incoming['cursor']}&wait=0").get_json()["events"]
    assert any(event["kind"] == "read" and event["payload"].get("user_id") == anton_user_id for event in own_events)

    presence = anton.post("/api/presence", headers=auth_headers(anton_token), json={"presence_id": "anton-tab-1", "active": True})
    assert presence.status_code == 200
    assert presence.get_json()["online"] is True
    assert next(chat for chat in alexey.get("/api/state").get_json()["chats"] if chat["id"] == chat_id)["online"] is True
    second_presence = anton.post("/api/presence", headers=auth_headers(anton_token), json={"presence_id": "anton-tab-2", "active": True})
    assert second_presence.get_json()["online"] is True
    first_hidden = anton.post("/api/presence", headers=auth_headers(anton_token), json={"presence_id": "anton-tab-1", "active": False})
    assert first_hidden.get_json()["online"] is True
    last_hidden = anton.post("/api/presence", headers=auth_headers(anton_token), json={"presence_id": "anton-tab-2", "active": False})
    assert last_hidden.get_json()["online"] is False
    assert next(chat for chat in alexey.get("/api/state").get_json()["chats"] if chat["id"] == chat_id)["online"] is False


def test_reply_quote_is_present_in_realtime_and_chat_summary(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    anton = app.test_client()
    anton_token = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"}).get_json()["csrf_token"]
    original = alexey.post(
        "/api/chats/1/messages", headers=auth_headers(alexey_token),
        json={"body": "Исходное сообщение", "client_id": "realtime-quote-original"},
    ).get_json()["message"]
    cursor = alexey.get("/api/state").get_json()["event_cursor"]
    reply = anton.post(
        "/api/chats/1/messages", headers=auth_headers(anton_token),
        json={"body": "Ответ", "reply_to_id": original["id"], "client_id": "realtime-quote-reply"},
    )
    assert reply.status_code == 201
    event = next(event for event in alexey.get(f"/api/events?after={cursor}&wait=0").get_json()["events"] if event["kind"] == "message")
    assert event["payload"]["reply_to_id"] == original["id"]
    assert event["payload"]["reply"]["body"] == "Исходное сообщение"
    summary = next(chat for chat in alexey.get("/api/state").get_json()["chats"] if chat["id"] == 1)
    assert summary["last_reply"]["body"] == "Исходное сообщение"
    assert summary["last_reply_to_id"] == original["id"]

    long_body = ("Длинная цитата с подробностями. " * 35).strip()
    long_original = alexey.post(
        "/api/chats/1/messages", headers=auth_headers(alexey_token),
        json={"body": long_body, "client_id": "long-quote-original"},
    ).get_json()["message"]
    long_reply = anton.post(
        "/api/chats/1/messages", headers=auth_headers(anton_token),
        json={"body": "Ответ на длинное", "reply_to_id": long_original["id"], "client_id": "long-quote-reply"},
    ).get_json()["message"]
    history = alexey.get("/api/chats/1/messages?peek=1").get_json()["messages"]
    assert next(message for message in history if message["id"] == long_reply["id"])["reply"]["body"] == long_body

    anton_cursor = anton.get("/api/state").get_json()["event_cursor"]
    photo = alexey.post(
        "/api/chats/1/attachments", headers=auth_headers(alexey_token),
        data={"kind": "image", "client_id": "realtime-quote-photo",
              "file": (io.BytesIO(image_bytes()), "photo.png")},
        content_type="multipart/form-data",
    )
    assert photo.status_code == 201
    photo_message = photo.get_json()["message"]
    incoming_photo = next(event for event in anton.get(f"/api/events?after={anton_cursor}&wait=0").get_json()["events"] if event["kind"] == "message")
    assert incoming_photo["payload"]["attachment"]["id"] == photo_message["attachment"]["id"]
    assert incoming_photo["payload"]["attachments"][0]["id"] == photo_message["attachment"]["id"]
    photo_cursor = alexey.get("/api/state").get_json()["event_cursor"]
    photo_reply = anton.post(
        "/api/chats/1/messages", headers=auth_headers(anton_token),
        json={"body": "Это фото", "reply_to_id": photo_message["id"], "client_id": "realtime-quote-photo-reply"},
    )
    assert photo_reply.status_code == 201
    photo_event = next(event for event in alexey.get(f"/api/events?after={photo_cursor}&wait=0").get_json()["events"] if event["kind"] == "message")
    assert photo_event["payload"]["reply"]["attachment"]["id"] == photo_message["attachment"]["id"]
    photo_summary = next(chat for chat in alexey.get("/api/state").get_json()["chats"] if chat["id"] == 1)
    assert photo_summary["last_reply"]["attachment"]["id"] == photo_message["attachment"]["id"]


def test_every_chat_member_can_pin_and_unpin_messages_for_everyone(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    anton = app.test_client()
    anton_token = anton.post(
        "/api/auth/login", json={"username": "anton", "password": "demo12345"}
    ).get_json()["csrf_token"]
    chat_id = 1
    alexey_cursor = alexey.get("/api/state").get_json()["event_cursor"]
    anton_cursor = anton.get("/api/state").get_json()["event_cursor"]
    first = alexey.post(
        f"/api/chats/{chat_id}/messages",
        headers=auth_headers(alexey_token),
        json={"body": "Первое важное сообщение", "client_id": "pin-message-first"},
    ).get_json()["message"]
    second = alexey.post(
        f"/api/chats/{chat_id}/messages",
        headers=auth_headers(alexey_token),
        json={"body": "Самое новое закрепление", "client_id": "pin-message-second"},
    ).get_json()["message"]

    assert anton.put(f"/api/messages/{first['id']}/pin").status_code == 403
    pinned_first = anton.put(
        f"/api/messages/{first['id']}/pin", headers=auth_headers(anton_token)
    )
    assert pinned_first.status_code == 200
    pinned_second = alexey.put(
        f"/api/messages/{second['id']}/pin", headers=auth_headers(alexey_token)
    )
    assert pinned_second.status_code == 200
    assert [item["id"] for item in pinned_second.get_json()["pinned_messages"]] == [second["id"], first["id"]]

    visible_to_anton = anton.get(f"/api/chats/{chat_id}/messages?peek=1").get_json()
    assert [item["id"] for item in visible_to_anton["pinned_messages"]] == [second["id"], first["id"]]
    assert visible_to_anton["pinned_messages"][0]["sender"] == "Алексей Соколов"
    fast_pins = anton.get(f"/api/chats/{chat_id}/pinned")
    assert fast_pins.status_code == 200
    assert [item["id"] for item in fast_pins.get_json()["pinned_messages"]] == [second["id"], first["id"]]
    assert anton.get("/api/chats/999999/pinned").status_code == 404
    alexey_events = alexey.get(f"/api/events?after={alexey_cursor}&wait=0").get_json()["events"]
    assert any(
        event["kind"] == "chat" and event["payload"] == {"action": "message-pinned", "message_id": first["id"]}
        for event in alexey_events
    )

    unpinned = anton.delete(
        f"/api/messages/{second['id']}/pin", headers=auth_headers(anton_token)
    )
    assert unpinned.status_code == 200
    assert [item["id"] for item in unpinned.get_json()["pinned_messages"]] == [first["id"]]
    anton_events = anton.get(f"/api/events?after={anton_cursor}&wait=0").get_json()["events"]
    assert any(
        event["kind"] == "chat" and event["payload"] == {"action": "message-unpinned", "message_id": second["id"]}
        for event in anton_events
    )

    assert alexey.delete(f"/api/messages/{first['id']}", headers=auth_headers(alexey_token)).status_code == 200
    assert anton.get(f"/api/chats/{chat_id}/messages?peek=1").get_json()["pinned_messages"] == []
    assert anton.get(f"/api/chats/{chat_id}/pinned").get_json()["pinned_messages"] == []


def test_operational_metrics_are_aggregated_without_personal_identifiers(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)

    accepted = client.post("/api/metrics", headers=auth_headers(token), json={"samples": [
        {"metric": "realtime_reconnect", "dimension": "events", "value": 1},
        {"metric": "upload_error", "dimension": "network", "value": 1},
        {"metric": "upload_error", "dimension": "network", "value": 1},
        {"metric": "chat_open_ms", "dimension": "history", "value": 2300},
    ]})
    assert accepted.status_code == 200
    assert accepted.get_json() == {"accepted": 4}
    assert client.post("/api/metrics", headers=auth_headers(token), json={"samples": [
        {"metric": "delivery_latency_ms", "dimension": "realtime", "value": 25},
    ]}).status_code == 400
    assert client.post("/api/metrics", headers=auth_headers(token), json={"samples": [
        {"metric": "upload_error", "dimension": "private-message-body", "value": 1},
    ]}).status_code == 400

    connection = sqlite3.connect(app.config["DATABASE"])
    columns = {row[1] for row in connection.execute("PRAGMA table_info(operational_metrics)")}
    rows = connection.execute(
        "SELECT metric, dimension, sample_count, value_total, value_max FROM operational_metrics ORDER BY metric, dimension"
    ).fetchall()
    connection.close()
    assert columns == {"bucket_start", "metric", "dimension", "sample_count", "value_total", "value_max"}
    assert rows == [
        ("chat_open_ms", "history", 1, 2300, 2300),
        ("realtime_reconnect", "events", 1, 1, 1),
        ("upload_error", "network", 2, 2, 1),
    ]


def test_bad_network_delay_replay_and_cursor_recovery(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    anton = app.test_client()
    anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"})
    chat_id = 1
    cursor = anton.get("/api/state").get_json()["event_cursor"]

    def wait_for_message():
        started = time.monotonic()
        response = anton.get(f"/api/events?after={cursor}&wait=2000")
        return time.monotonic() - started, response

    with ThreadPoolExecutor(max_workers=1) as pool:
        waiting = pool.submit(wait_for_message)
        time.sleep(0.3)
        delayed = alexey.post(
            f"/api/chats/{chat_id}/messages", headers=auth_headers(alexey_token),
            json={"body": "Сообщение после задержки", "client_id": "network-delay-1"},
        )
        elapsed, response = waiting.result(timeout=3)

    assert delayed.status_code == 201
    assert 0.25 <= elapsed < 2.5
    first_batch = response.get_json()
    first_event = next(event for event in first_batch["events"] if event["kind"] == "message")
    assert first_event["payload"]["message_id"] == delayed.get_json()["message"]["id"]

    # The first HTTP response is treated as lost: retrying the same durable
    # client id must return the stored message instead of creating a duplicate.
    alexey.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(alexey_token),
        json={"body": "Ответ потерян в сети", "client_id": "network-response-lost-1"},
    )
    replayed = alexey.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(alexey_token),
        json={"body": "Ответ потерян в сети", "client_id": "network-response-lost-1"},
    )
    assert replayed.status_code == 200

    for number in range(2):
        sent = alexey.post(
            f"/api/chats/{chat_id}/messages", headers=auth_headers(alexey_token),
            json={"body": f"Восстановление {number + 1}", "client_id": f"network-cursor-{number + 1}"},
        )
        assert sent.status_code == 201

    recovered = anton.get(f"/api/events?after={first_batch['cursor']}&wait=0").get_json()
    recovered_ids = [event["id"] for event in recovered["events"] if event["kind"] == "message"]
    assert recovered_ids == sorted(recovered_ids)
    assert len(recovered_ids) == 3

    duplicate_response = anton.get(f"/api/events?after={first_batch['cursor']}&wait=0").get_json()
    assert [event["id"] for event in duplicate_response["events"] if event["kind"] == "message"] == recovered_ids
    caught_up = anton.get(f"/api/events?after={recovered['cursor']}&wait=0").get_json()
    assert caught_up["events"] == []


@pytest.mark.parametrize('kind', ['saved', 'direct', 'group'])
def test_message_wakes_another_session_of_same_account_before_poll_timeout(tmp_path, kind):
    app = make_test_app(tmp_path)
    desktop = app.test_client()
    desktop_token = demo_login(desktop)
    phone = app.test_client()
    demo_login(phone)
    phone_state = phone.get('/api/state').get_json()
    if kind == 'saved':
        chat_id = next(chat['id'] for chat in phone_state['chats'] if chat['saved'])
    else:
        created = desktop.post('/api/chats', headers=auth_headers(desktop_token),
                               json={'kind': kind, 'title': 'Cross-device test', 'usernames': ['anton']})
        assert created.status_code in {200, 201}
        chat_id = created.get_json()['chat']['id']
    cursor = phone_state['event_cursor']

    with ThreadPoolExecutor(max_workers=1) as pool:
        waiting = pool.submit(phone.get, f'/api/events?after={cursor}&wait=2000')
        time.sleep(0.1)
        sent_at = time.monotonic()
        sent = desktop.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(desktop_token),
                            json={'body': 'С другого устройства', 'client_id': 'cross-device-instant-1'})
        received = waiting.result(timeout=3)
        latency = time.monotonic() - sent_at

    assert sent.status_code == 201
    assert received.status_code == 200
    assert latency < 1.8, f'other session woke only after {latency:.2f} seconds'
    assert any(event['kind'] == 'message' and event['payload']['message_id'] == sent.get_json()['message']['id']
               for event in received.get_json()['events'])
    own_event = next(event for event in received.get_json()['events'] if event['kind'] == 'message')
    assert own_event['payload']['client_id'] == 'cross-device-instant-1'
    # A silent sync to another sender session is not a recipient delivery/read.
    message = next(message for message in phone.get(f'/api/chats/{chat_id}/messages?peek=1').get_json()['messages']
                   if message['id'] == sent.get_json()['message']['id'])
    assert message['mine'] is True
    assert message['delivered_at'] is None and message['read_at'] is None
    with sqlite3.connect(app.config['DATABASE']) as connection:
        assert connection.execute('SELECT COUNT(*) FROM inbox_items WHERE user_id = ? AND message_id = ?',
                                  (phone_state['current_user']['id'], message['id'])).fetchone()[0] == 0


def test_message_changes_reach_other_sessions_of_the_author(tmp_path):
    application = make_test_app(tmp_path)
    desktop, phone = application.test_client(), application.test_client()
    token = demo_login(desktop)
    demo_login(phone)
    cursor = phone.get('/api/state').get_json()['event_cursor']
    for position in range(2):
        queries = []
        with application.app_context():
            connection = app_module.get_db()
            connection.set_trace_callback(queries.append)
            response = desktop.post('/api/chats/1/attachments', headers=auth_headers(token), data={
                'file': (io.BytesIO(b'attachment'), f'file-{position}.txt'),
                'client_id': f'cross-device-file-{position}', 'message_client_id': 'cross-device-album',
                'position': str(position), 'total': '2', 'body': 'Album',
            }, content_type='multipart/form-data')
            connection.set_trace_callback(None)
        assert response.status_code == 201
        if position == 0:
            assert all('attachments_json' not in query for query in queries)
            assert response.get_json() == {'message': None, 'staged': True, 'duplicate': False}
            assert not any(event['type'] == 'message' for event in phone.get(f'/api/events?after={cursor}&wait=0').get_json()['events'])
    message_id = response.get_json()['message']['id']
    assert desktop.patch(f'/api/messages/{message_id}', headers=auth_headers(token), json={'body': 'Updated'}).status_code == 200
    assert desktop.put(f'/api/messages/{message_id}/reactions', headers=auth_headers(token), json={'emoji': '👍'}).status_code == 200
    assert desktop.delete(f'/api/messages/{message_id}', headers=auth_headers(token)).status_code == 200
    events = phone.get(f'/api/events?after={cursor}&wait=0').get_json()['events']
    changes = [event['payload'] for event in events if event['payload'].get('message_id') == message_id]
    assert len(changes) == 4
    assert not any(payload.get('attachments_updated') for payload in changes)
    assert {payload['action'] for payload in changes if 'action' in payload} == {'message-edited', 'reaction', 'message-deleted'}


def test_cross_device_author_events_do_not_send_self_push(tmp_path, monkeypatch):
    application = make_test_app(tmp_path)
    sender = application.test_client()
    token = demo_login(sender)
    monkeypatch.setattr(app_module, 'schedule_push_for_message', lambda *_args: None)
    monkeypatch.setattr(app_module, 'fcm_configured', lambda _config: True)
    monkeypatch.setattr(app_module, 'push_configured', lambda _config: True)
    pushes = []
    monkeypatch.setattr(app_module, 'send_web_push', lambda _config, _subscription, payload: pushes.append(('web', payload['user_id'])))
    monkeypatch.setattr(app_module, 'send_fcm_push', lambda _config, _token, payload: pushes.append(('android', payload['user_id'])))
    with application.app_context():
        connection = app_module.get_db()
        for user_id in (1, 2):
            connection.execute(
                'INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, created_at, last_used_at) '
                'VALUES (?, ?, ?, ?, ?, ?, ?)',
                (user_id, f'web-{user_id}', f'https://push.example/{user_id}', 'A' * 87, 'C' * 22, app_module.utc_now(), app_module.utc_now()),
            )
            connection.execute(
                'INSERT INTO native_push_subscriptions (user_id, device_id, platform, token, refresh_secret_hash, created_at, last_used_at) '
                "VALUES (?, ?, 'android', ?, 'test-hash', ?, ?)",
                (user_id, f'android-{user_id}', f'test-token-{user_id}', app_module.utc_now(), app_module.utc_now()),
            )
        connection.commit()
    sent = sender.post('/api/chats/1/messages', headers=auth_headers(token), json={'body': 'Silent sync on my phone'})
    assert sent.status_code == 201
    app_module.deliver_push_for_message(application.config, 1, sent.get_json()['message']['id'], 1)
    assert sorted(pushes) == [('android', 2), ('web', 2)]


def test_large_album_event_stays_valid_and_does_not_block_later_messages(tmp_path):
    application = make_test_app(tmp_path)
    reader = application.test_client()
    reader.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'})
    cursor = reader.get('/api/state').get_json()['event_cursor']
    with application.app_context():
        connection = app_module.get_db()
        original_id = None
        for album in range(2):
            message_id = connection.execute(
                "INSERT INTO messages (chat_id, sender_id, body, reply_to_id, created_at, client_id) VALUES (1, 1, ?, ?, ?, ?)",
                ('"' * 240, original_id, app_module.utc_now(), f'album-{album}-' + 'a' * 72),
            ).lastrowid
            for position in range(8):
                attachment_id = connection.execute(
                    "INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) "
                    "VALUES (1, 1, ?, ?, 'application/octet-stream', 1, 'file', ?)",
                    (f'album-{album}-{position}', '"' * 236 + '.txt', app_module.utc_now()),
                ).lastrowid
                connection.execute('INSERT INTO message_attachments VALUES (?, ?, ?)', (message_id, attachment_id, position))
            original_id = original_id or message_id
        app_module.notify_chat_members(connection, 1, message_id, 1, app_module.utc_now())
        connection.commit()
        encoded = connection.execute("SELECT payload FROM realtime_events WHERE kind = 'message' AND user_id = 2 ORDER BY id DESC LIMIT 1").fetchone()[0]
        assert len(encoded) <= 12000
        event_payload = json.loads(encoded)
        assert event_payload['message_id'] == message_id
        assert event_payload['requires_history'] is True
        assert event_payload['client_id'] == 'album-1-' + 'a' * 72
    response = reader.get(f'/api/events?after={cursor}&wait=0')
    assert response.status_code == 200
    assert any(event['payload'].get('message_id') == message_id for event in response.get_json()['events'])
    history = reader.get('/api/chats/1/messages?peek=1').get_json()['messages']
    full = next(message for message in history if message['id'] == message_id)
    assert len(full['attachments']) == len(full['reply']['attachments']) == 8


@pytest.mark.parametrize('broken', ['{"message_id":1,"body":', '[]', 'null'])
def test_legacy_broken_event_does_not_pin_the_realtime_cursor(tmp_path, broken):
    application = make_test_app(tmp_path)
    reader = application.test_client()
    demo_login(reader)
    state = reader.get('/api/state').get_json()
    with application.app_context():
        connection = app_module.get_db()
        broken_id = connection.execute(
            "INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, 1, 'message', ?, ?)",
            (state['current_user']['id'], broken, app_module.utc_now()),
        ).lastrowid
        message_id = connection.execute(
            "INSERT INTO messages (chat_id, sender_id, body, created_at) VALUES (1, 2, 'After broken event', ?)",
            (app_module.utc_now(),),
        ).lastrowid
        app_module.notify_chat_members(connection, 1, message_id, 2, app_module.utc_now())
        connection.commit()
    response = reader.get(f"/api/events?after={state['event_cursor']}&wait=0")
    assert response.status_code == 200
    payload = response.get_json()
    recovery = next(event for event in payload['events'] if event['id'] == broken_id)
    assert recovery['chat_id'] == 1 and recovery['kind'] == 'chat'
    assert recovery['payload']['requires_history'] is True
    assert any(event['kind'] == 'message' and event['payload'].get('message_id') == message_id for event in payload['events'])
    assert payload['cursor'] > broken_id
    assert reader.get(f"/api/events?after={payload['cursor']}&wait=0").get_json()['events'] == []


def test_e2ee_device_approval_key_package_claim_and_revocation(tmp_path):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    signer = Ed25519PrivateKey.generate()
    app = make_test_app(tmp_path)
    first = app.test_client()
    first_token = demo_login(first, "trusted-device-0001")
    first_headers = auth_headers(first_token) | {
        "X-Takt-Device-Id": "trusted-device-0001", "X-Takt-Device-Label": "Safari · macOS",
    }
    first_registration = first.put("/api/e2ee/devices/current", headers=first_headers, json={
        "identity_key": b64url(signer.public_key().public_bytes_raw()), "credential": b64url(b"c" * 64),
        "key_packages": [{"data": b64url(b"p" * 96)}],
    })
    assert first_registration.status_code == 201
    assert first_registration.get_json()["device"]["status"] == "active"
    assert first_registration.get_json()["approval_required"] is False

    second = app.test_client()
    second_token = demo_login(second, "pending-device-0002")
    second_headers = auth_headers(second_token) | {
        "X-Takt-Device-Id": "pending-device-0002", "X-Takt-Device-Label": "Firefox · Linux",
    }
    second_registration = second.put("/api/e2ee/devices/current", headers=second_headers, json={
        "identity_key": b64url(b"j" * 32), "credential": b64url(b"d" * 64),
        "key_packages": [{"data": b64url(b"q" * 96)}],
    })
    assert second_registration.status_code == 201
    pending = second_registration.get_json()
    assert pending["device"]["status"] == "pending"
    assert pending["approval_required"] is True
    assert pending["approval_challenge"]

    pending_claim = second.post(
        "/api/e2ee/key-packages/claim", headers=second_headers,
        json={"username": "anton", "claim_id": "pending-claim-0001"},
    )
    assert pending_claim.status_code == 403
    wrong_approval = first.patch(
        "/api/e2ee/devices/pending-device-0002/approve", headers=first_headers, json={"challenge": "wrong"},
    )
    assert wrong_approval.status_code == 403
    approved = first.patch(
        "/api/e2ee/devices/pending-device-0002/approve", headers=first_headers,
        json={"challenge": pending["approval_challenge"], "approval_signature": b64url(signer.sign(f"takt-e2ee-approve-v1\n1\ntrusted-device-0001\npending-device-0002\n{b64url(b'j' * 32)}\n{pending['approval_challenge']}".encode()))},
    )
    assert approved.status_code == 200
    devices = first.get("/api/e2ee/devices", headers=first_headers).get_json()["devices"]
    assert [device["status"] for device in devices] == ["active", "active"]
    assert "approval_challenge" not in devices[1]

    anton = app.test_client()
    anton_login = anton.post("/api/auth/login", headers={"X-Takt-Device-Id": "anton-device-00001"}, json={"username": "anton", "password": "demo12345"}).get_json()
    anton_headers = auth_headers(anton_login["csrf_token"]) | {
        "X-Takt-Device-Id": "anton-device-00001", "X-Takt-Device-Label": "Chrome · Android",
    }
    anton_registration = anton.put("/api/e2ee/devices/current", headers=anton_headers, json={
        "identity_key": b64url(b"a" * 32), "credential": b64url(b"b" * 64),
        "key_packages": [{"data": b64url(b"k" * 96)}],
    })
    assert anton_registration.status_code == 201
    claim_payload = {"username": "anton", "claim_id": "stable-key-claim-001"}
    claimed = first.post("/api/e2ee/key-packages/claim", headers=first_headers, json=claim_payload)
    assert claimed.status_code == 200
    assert claimed.get_json()["key_packages"][0]["device_id"] == "anton-device-00001"
    repeated_claim = first.post("/api/e2ee/key-packages/claim", headers=first_headers, json=claim_payload)
    assert repeated_claim.status_code == 200
    assert repeated_claim.get_json()["key_packages"][0]["reference"] == claimed.get_json()["key_packages"][0]["reference"]
    exhausted = first.post(
        "/api/e2ee/key-packages/claim", headers=first_headers,
        json={"username": "anton", "claim_id": "stable-key-claim-002"},
    )
    assert exhausted.status_code == 409
    assert exhausted.get_json()["code"] == "KEY_PACKAGES_EXHAUSTED"

    changed_identity = first.put("/api/e2ee/devices/current", headers=first_headers, json={
        "identity_key": b64url(b"x" * 32), "credential": b64url(b"c" * 64),
        "key_packages": [{"data": b64url(b"r" * 96)}],
    })
    assert changed_identity.status_code == 409
    revoked = first.delete("/api/e2ee/devices/pending-device-0002", headers=first_headers)
    assert revoked.status_code == 200
    assert revoked.get_json()["status"] == "revoked"


def test_messages_persist_and_csrf_is_required(tmp_path):
    database = "persistent.sqlite3"
    first_app = make_test_app(tmp_path, database)
    first_client = first_app.test_client()
    token = demo_login(first_client)
    assert first_client.post("/api/chats/1/messages", json={"body": "Без токена"}).status_code == 403
    sent = first_client.post(
        "/api/chats/1/messages",
        headers=auth_headers(token),
        json={"body": "Сообщение переживёт перезапуск"},
    )
    assert sent.status_code == 201

    second_client = make_test_app(tmp_path, database).test_client()
    demo_login(second_client)
    messages = second_client.get("/api/chats/1/messages").get_json()["messages"]
    assert messages[-1]["body"] == "Сообщение переживёт перезапуск"
    assert messages[-1]["mine"] is True
    assert messages[-1]["sender_id"] > 0

    wrong_chat_reply = second_client.post(
        "/api/chats/1/messages",
        headers=auth_headers(demo_login(second_client)),
        json={"body": "Некорректная ссылка", "reply_to_id": 4},
    )
    assert wrong_chat_reply.status_code == 400


def test_group_important_filter_and_message_replies(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    created = alexey.post(
        "/api/chats", headers=auth_headers(alexey_token),
        json={"kind": "group", "title": "Тестовая группа", "usernames": ["anton"]},
    )
    assert created.status_code == 201
    chat_id = created.get_json()["chat"]["id"]

    ordinary = alexey.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(alexey_token),
        json={"body": "Обычное сообщение для всей группы"},
    ).get_json()["message"]

    anton = app.test_client()
    anton_login = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"}).get_json()
    anton_token = anton_login["csrf_token"]
    anton_state = anton.get("/api/state").get_json()
    assert next(chat for chat in anton_state["chats"] if chat["id"] == chat_id)["unread_count"] == 1
    assert not any(item["chat_id"] == chat_id for item in anton_state["inbox"])
    anton.get(f"/api/chats/{chat_id}/messages?read=1", headers=read_headers(anton))

    anton.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(anton_token),
        json={"body": "Обновление без обращения"},
    )
    alexey_state = alexey.get("/api/state").get_json()
    assert next(chat for chat in alexey_state["chats"] if chat["id"] == chat_id)["unread_count"] == 1
    assert not any(item["chat_id"] == chat_id for item in alexey_state["inbox"])

    mentioned = anton.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(anton_token),
        json={"body": "@alexey, посмотри, пожалуйста"},
    )
    assert mentioned.status_code == 201
    important = next(item for item in alexey.get("/api/state").get_json()["inbox"] if item["chat_id"] == chat_id)
    assert important["body"] == "@alexey, посмотри, пожалуйста"
    assert important["chat_kind"] == "group"
    assert important["sender"] == anton_state["current_user"]["display_name"]
    alexey.patch(f"/api/inbox/{important['id']}", headers=auth_headers(alexey_token), json={"status": "done"})

    replied = anton.post(
        f"/api/chats/{chat_id}/messages", headers=auth_headers(anton_token),
        json={"body": "Отвечаю на конкретное сообщение", "reply_to_id": ordinary["id"]},
    )
    assert replied.status_code == 201
    assert replied.get_json()["message"]["reply"] == {
        "id": ordinary["id"], "body": ordinary["body"], "sender": "Алексей Соколов",
        "attachment": None, "attachments": [], "media": None,
    }
    important_reply = next(item for item in alexey.get("/api/state").get_json()["inbox"] if item["chat_id"] == chat_id)
    assert important_reply["body"] == "Отвечаю на конкретное сообщение"


def test_test_companion_reads_and_replies(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    state = client.get("/api/state").get_json()
    companion_chat = next(chat for chat in state["chats"] if chat["test_companion"])

    sent = client.post(
        f"/api/chats/{companion_chat['id']}/messages",
        headers=auth_headers(token),
        json={"body": "Мира, ты видишь это сообщение?"},
    )
    assert sent.status_code == 201
    outgoing = sent.get_json()["message"]
    immediate_reply = sent.get_json()["reply"]
    assert outgoing["mine"] is True
    assert outgoing["read_at"] is not None
    assert immediate_reply["sender"] == "Мира · тест"
    assert immediate_reply["reply_to_id"] == outgoing["id"]

    second = client.post(
        f"/api/chats/{companion_chat['id']}/messages",
        headers=auth_headers(token),
        json={"body": "И ещё одно сообщение"},
    )
    assert second.status_code == 201
    active_companion_items = [
        item for item in client.get("/api/state").get_json()["inbox"]
        if item["chat_id"] == companion_chat["id"] and item["status"] == "active"
    ]
    assert len(active_companion_items) == 1
    assert active_companion_items[0]["body"] == second.get_json()["reply"]["body"]

    thread = client.get(f"/api/chats/{companion_chat['id']}/messages").get_json()
    assert thread["chat"]["test_companion"] is True
    assert thread["messages"][-1]["sender"] == "Мира · тест"
    first_reply = next(message for message in thread["messages"] if message["id"] == immediate_reply["id"])
    assert first_reply["reply_to_id"] == outgoing["id"]
    assert "Прочитала вопрос" in first_reply["body"]


def test_inbox_status_is_private_to_current_user(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    remind_at = (datetime.now(UTC) + timedelta(minutes=30)).isoformat()
    updated = client.patch(
        "/api/inbox/1", headers=auth_headers(token),
        json={"status": "later", "note": "Проверить расходы", "remind_at": remind_at},
    )
    assert updated.status_code == 200
    postponed = next(item for item in client.get("/api/state").get_json()["inbox"] if item["id"] == 1)
    assert postponed["status"] == "later"
    assert postponed["note"] == "Проверить расходы"

    anton = app.test_client()
    anton_token = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"}).get_json()["csrf_token"]
    assert all(item["id"] != 1 for item in anton.get("/api/state").get_json()["inbox"])

    incoming = anton.post(
        "/api/chats/1/messages",
        headers=auth_headers(anton_token),
        json={"body": "Новое сообщение, пока старое отложено"},
    )
    assert incoming.status_code == 201
    before_restore = client.get("/api/state").get_json()["inbox"]
    assert len([item for item in before_restore if item["chat_id"] == 1 and item["status"] == "active"]) == 1
    assert len([item for item in before_restore if item["chat_id"] == 1 and item["status"] == "later"]) == 1

    client.get("/api/chats/1/messages?read=1", headers=read_headers(client))
    after_read = client.get("/api/state").get_json()["inbox"]
    assert not any(item["chat_id"] == 1 and item["status"] == "active" for item in after_read)
    assert any(item["id"] == 1 and item["status"] == "later" for item in after_read)

    restored = client.patch("/api/inbox/1", headers=auth_headers(token), json={"status": "active"})
    assert restored.status_code == 200
    after_restore = client.get("/api/state").get_json()["inbox"]
    assert len([item for item in after_restore if item["chat_id"] == 1 and item["status"] == "active"]) == 1


def test_upgrade_retains_overdue_reminders_and_one_ordinary_card_per_chat(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    demo_login(client)
    with sqlite3.connect(app.config["DATABASE"]) as db:
        db.executescript("""
            DROP INDEX idx_inbox_one_active_chat;
            CREATE UNIQUE INDEX idx_inbox_one_active_chat ON inbox_items(user_id,chat_id) WHERE status='active';
            INSERT INTO inbox_items(user_id,chat_id,message_id,kind,status,note,remind_at,created_at)
            SELECT 1,1,id,'reply','later','memo ' || id,'2025-01-01','2025-01-01'
            FROM messages WHERE chat_id=1 ORDER BY id LIMIT 2;
            DELETE FROM schema_migrations WHERE version >= 43;
            PRAGMA user_version=42;
        """)
    app_module.init_database(app)

    def check_cards():
        rows = [item for item in client.get('/api/state').get_json()['inbox']
                if item['chat_id'] == 1 and item['status'] == 'active']
        assert len(rows) == 3
        assert sum(item['kind'] == 'reply' for item in rows) == 1
        notes = [item['note'] for item in rows if item['kind'] == 'reminder']
        assert len(set(notes)) == 2 and all(note.startswith('memo ') for note in notes)

    check_cards()
    app_module.init_database(app)
    other = app.test_client()
    token = other.post('/api/auth/login', json={'username':'anton','password':'demo12345'}).get_json()['csrf_token']
    for body in ('Первое сообщение', 'Новое сообщение'):
        sent = other.post('/api/chats/1/messages', headers=auth_headers(token), json={'body': body})
        assert sent.status_code == 201
        check_cards()
    with sqlite3.connect(app.config['DATABASE']) as db:
        assert not db.execute('PRAGMA foreign_key_check').fetchall()
        assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'


@pytest.mark.parametrize("trigger", ["clock", "next-session", "manual"])
def test_two_reminders_in_one_chat_keep_their_own_message_and_note(tmp_path, trigger):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    headers = auth_headers(token)
    now = datetime.now(UTC)
    when = {
        "clock": (now - timedelta(minutes=1)).isoformat(),
        "next-session": "next-session:" + now.isoformat(),
        "manual": (now + timedelta(minutes=30)).isoformat(),
    }[trigger]
    # The same two reminders can be overdue while the phone was offline.
    data = client.get("/api/chats/1/messages?read=1", headers=read_headers(client)).get_json()
    messages = [m["id"] for m in data["messages"] if not m.get("deleted")][-2:]
    assert len(messages) == 2
    ids = []
    for i, message_id in enumerate(messages):
        response = client.post(f"/api/messages/{message_id}/later", headers=headers,
                               json={"remind_at": when, "note": f"Пометка {i}"})
        assert response.status_code in (200, 201)
        ids.append(response.get_json()["id"])
    assert ids[0] != ids[1]
    if trigger == "next-session":
        assert client.get("/api/session").status_code == 200
    elif trigger == "manual":
        for item_id in ids:
            result = client.patch(f"/api/inbox/{item_id}", headers=headers, json={"status": "active"})
            assert result.get_json()["id"] == item_id

    def reminders():
        state = client.get("/api/state")
        assert state.status_code == 200
        return {item["id"]: (item["message_id"], item["note"], item["status"], item["remind_at"])
                for item in state.get_json()["inbox"] if item["id"] in ids}

    expected = {item_id: (messages[i], f"Пометка {i}", "active", None) for i, item_id in enumerate(ids)}
    assert reminders() == expected
    # Reading unrelated chat traffic may consume the normal chat alert, but
    # must not dismiss the other reminder or silently drop either private note.
    client.get("/api/chats/1/messages?read=1", headers=read_headers(client))
    assert reminders() == expected
    client.patch(f"/api/inbox/{ids[0]}", headers=headers, json={"status": "done"})
    assert reminders() == {ids[1]: expected[ids[1]]}


def test_due_and_next_session_reminders_return_to_active_inbox(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)

    past = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    due = client.patch(
        "/api/inbox/2", headers=auth_headers(token),
        json={"status": "later", "remind_at": past},
    )
    assert due.status_code == 200
    due_item = next(item for item in client.get("/api/state").get_json()["inbox"] if item["id"] == 2)
    assert due_item["status"] == "active"
    assert due_item["remind_at"] is None

    next_session = client.patch(
        "/api/inbox/3", headers=auth_headers(token),
        json={"status": "later", "remind_at": f"next-session:{datetime.now(UTC).isoformat()}"},
    )
    assert next_session.status_code == 200
    waiting = next(item for item in client.get("/api/state").get_json()["inbox"] if item["id"] == 3)
    assert waiting["status"] == "later"

    assert client.get("/api/session").status_code == 200
    returned = next(item for item in client.get("/api/state").get_json()["inbox"] if item["id"] == 3)
    assert returned["status"] == "active"


def test_invalid_reminder_and_unsafe_production_defaults_are_rejected(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    invalid = client.patch(
        "/api/inbox/1", headers=auth_headers(token),
        json={"status": "later", "remind_at": "Сегодня вечером"},
    )
    assert invalid.status_code == 400

    with pytest.raises(RuntimeError, match="TAKT_SECRET_KEY"):
        create_app({
            "TESTING": True,
            "PRODUCTION_MODE": True,
            "SECRET_KEY": "takt-local-development-secret-change-me",
            "DATABASE": str(tmp_path / "unsafe.sqlite3"),
            "UPLOAD_FOLDER": str(tmp_path / "unsafe-uploads"),
        })

    with pytest.raises(RuntimeError, match="TAKT_SECRET_KEY"):
        create_app({
            "TESTING": True,
            "BIND_HOST": "0.0.0.0",
            "SECRET_KEY": "takt-local-development-secret-change-me",
            "DATABASE": str(tmp_path / "lan-unsafe.sqlite3"),
            "UPLOAD_FOLDER": str(tmp_path / "lan-unsafe-uploads"),
        })

    production = make_test_app(
        tmp_path, "production.sqlite3", PRODUCTION_MODE=True,
        DEMO_MODE=False, SESSION_COOKIE_SECURE=True,
    )
    production_client = production.test_client()
    assert production_client.post("/api/auth/demo").status_code == 404
    assert production_client.get("/api/session").get_json()["demo_available"] is False
    assert production.config["SESSION_COOKIE_SECURE"] is True
    registered = production_client.post("/api/auth/register", json={
        "display_name": "Новый пользователь", "username": "new_user", "password": "strong-pass",
    })
    assert registered.status_code == 201
    assert "Secure" in registered.headers["Set-Cookie"]
    production_state = production_client.get("/api/state").get_json()
    assert len(production_state["chats"]) == 1
    assert production_state["chats"][0]["saved"] is True
    assert all(not chat["test_companion"] for chat in production_state["chats"])


@pytest.mark.parametrize("final_newline", [b"", b"\r\n"])
def test_webkit_upload_preserves_original_bytes(tmp_path, final_newline):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    boundary = b"----WebKitFormBoundaryF4pz9Et92rB71jAv"
    original = b"sample\r\n\x00\xff" * 8000
    body = (
        b"--" + boundary + b'\r\nContent-Disposition: form-data; name="kind"\r\n\r\nfile\r\n'
        b"--" + boundary + b'\r\nContent-Disposition: form-data; name="file"; filename="sample.bin"\r\n'
        b"Content-Type: application/octet-stream\r\n\r\n" + original + b"\r\n--" + boundary + b"--" + final_newline
    )
    upload = client.post(
        "/api/chats/1/attachments", data=body,
        content_type="multipart/form-data; boundary=" + boundary.decode(),
        headers=auth_headers(token) | {"User-Agent": "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15"},
    )
    assert upload.status_code == 201, upload.get_json()
    attachment = upload.get_json()["message"]["attachment"]
    assert client.get(attachment["url"]).data == original


def test_file_upload_is_stored_and_access_controlled(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    uploaded = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={"kind": "file", "client_id": "stable-attachment-1", "file": (io.BytesIO(b"hello takt"), "brief.txt")},
        content_type="multipart/form-data",
    )
    assert uploaded.status_code == 201
    attachment = uploaded.get_json()["message"]["attachment"]
    assert attachment["name"] == "brief.txt"
    assert uploaded.get_json()["message"]["attachments"] == [attachment]
    assert client.get(attachment["url"]).data == b"hello takt"
    assert app.test_client().get(attachment["url"]).status_code == 401
    duplicate = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={"kind": "file", "client_id": "stable-attachment-1", "file": (io.BytesIO(b"hello takt"), "brief.txt")},
        content_type="multipart/form-data",
    )
    assert duplicate.status_code == 200
    assert duplicate.get_json()["duplicate"] is True
    assert duplicate.get_json()["message"]["id"] == uploaded.get_json()["message"]["id"]

    album_first = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file", "client_id": "album-file-1", "message_client_id": "album-message-1",
            "position": "0", "total": "2", "width": "120", "height": "80",
            "body": "Фото с прогулки", "reply_to_id": str(uploaded.get_json()["message"]["id"]),
            "file": (io.BytesIO(b"first-image"), "first.png", "image/png"),
        },
        content_type="multipart/form-data",
    )
    album_second = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file", "client_id": "album-file-2", "message_client_id": "album-message-1",
            "position": "1", "total": "2", "width": "640", "height": "360",
            "file": (io.BytesIO(b"second-image"), "second.png", "image/png"),
        },
        content_type="multipart/form-data",
    )
    assert album_first.status_code == album_second.status_code == 201
    assert album_first.get_json() == {"message": None, "staged": True, "duplicate": False}
    album_message = album_second.get_json()["message"]
    assert album_message["body"] == "Фото с прогулки"
    assert album_message["reply_to_id"] == uploaded.get_json()["message"]["id"]
    assert album_message["reply"]["body"] == "brief.txt"
    assert album_message["reply"]["attachment"]["name"] == "brief.txt"
    assert album_message["reply"]["attachments"] == [album_message["reply"]["attachment"]]
    assert [item["name"] for item in album_message["attachments"]] == ["first.png", "second.png"]
    assert album_message["attachment"] == album_message["attachments"][0]
    assert client.get(album_message["attachments"][0]["url"]).data == b"first-image"
    edited_album = client.patch(
        f"/api/messages/{album_message['id']}",
        headers=auth_headers(token),
        json={"body": "Исправленная подпись к фото"},
    )
    assert edited_album.status_code == 200
    assert edited_album.get_json()["message"]["body"] == "Исправленная подпись к фото"
    assert [item["id"] for item in edited_album.get_json()["message"]["attachments"]] == [
        item["id"] for item in album_message["attachments"]
    ]
    chat_preview = next(chat for chat in client.get("/api/state").get_json()["chats"] if chat["id"] == 1)
    assert chat_preview["last_attachment"]["name"] == "first.png"
    assert chat_preview["last_attachment_count"] == 2
    album_duplicate = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file", "client_id": "album-file-2", "message_client_id": "album-message-1",
            "position": "1", "total": "2",
            "file": (io.BytesIO(b"second-image"), "second.png", "image/png"),
        },
        content_type="multipart/form-data",
    )
    assert album_duplicate.status_code == 200
    assert album_duplicate.get_json()["duplicate"] is True
    assert len(album_duplicate.get_json()["message"]["attachments"]) == 2
    stored_album = next(
        message for message in client.get("/api/chats/1/messages").get_json()["messages"]
        if message["id"] == album_message["id"]
    )
    assert [item["id"] for item in stored_album["attachments"]] == [item["id"] for item in album_message["attachments"]]
    assert client.delete(
        f"/api/messages/{uploaded.get_json()['message']['id']}", headers=auth_headers(token)
    ).status_code == 200
    assert client.get(attachment["url"]).status_code == 404
    refreshed_album = next(
        message for message in client.get("/api/chats/1/messages").get_json()["messages"]
        if message["id"] == album_message["id"]
    )
    assert refreshed_album["reply"] is None

    bad_reply = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file", "body": "Не должно отправиться", "reply_to_id": "not-a-number",
            "file": (io.BytesIO(b"bad-reply"), "bad.txt"),
        },
        content_type="multipart/form-data",
    )
    assert bad_reply.status_code == 400

    large_video = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "video", "client_id": "large-video-1",
            "file": (io.BytesIO(b"0" * (16 * 1024 * 1024 + 1)), "clip.mp4", "video/mp4"),
        },
        content_type="multipart/form-data",
    )
    assert large_video.status_code == 201
    assert large_video.get_json()["message"]["attachment"]["content_type"] == "video/mp4"

    large_document = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file", "client_id": "large-document-1",
            "file": (io.BytesIO(b"0" * (16 * 1024 * 1024 + 1)), "archive.bin", "application/octet-stream"),
        },
        content_type="multipart/form-data",
    )
    assert large_document.status_code == 201

    client.application.config["ATTACHMENT_MAX_BYTES"] = 1024
    oversized_document = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file", "client_id": "oversized-document-1",
            "file": (io.BytesIO(b"0" * 1025), "oversized.bin", "application/octet-stream"),
        },
        content_type="multipart/form-data",
    )
    assert oversized_document.status_code == 413
    client.application.config["ATTACHMENT_MAX_BYTES"] = app_module.ATTACHMENT_MAX_BYTES

    image = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={"kind": "file", "width": "320", "height": "180", "file": (io.BytesIO(b"gif89a"), "preview.gif")},
        content_type="multipart/form-data",
    ).get_json()["message"]["attachment"]
    assert (image["width"], image["height"]) == (320, 180)
    cached_image = client.get(image["url"])
    assert cached_image.headers["Content-Disposition"].startswith("inline")
    forced_image_download = client.get(f"{image['url']}?download=1")
    assert forced_image_download.data == b"gif89a"
    assert forced_image_download.headers["Content-Disposition"].startswith("attachment")
    assert cached_image.headers["Cache-Control"] == "private, max-age=3600, stale-while-revalidate=60"
    assert cached_image.headers["Vary"] == "Cookie"

    video = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={"kind": "file", "file": (io.BytesIO(b"video"), "preview.mp4")},
        content_type="multipart/form-data",
    ).get_json()["message"]["attachment"]
    assert client.get(video["url"]).headers["Content-Disposition"].startswith("inline")
    assert client.get(f"{video['url']}?download=1").headers["Content-Disposition"].startswith("attachment")
    learned = client.patch(
        f"/api/attachments/{video['id']}/dimensions",
        headers=auth_headers(token),
        json={"width": 640, "height": 360},
    )
    assert learned.status_code == 200
    assert (learned.get_json()["width"], learned.get_json()["height"]) == (640, 360)
    updated_video = next(
        message["attachment"] for message in client.get("/api/chats/1/messages").get_json()["messages"]
        if (message.get("attachment") or {}).get("id") == video["id"]
    )
    assert (updated_video["width"], updated_video["height"]) == (640, 360)
    assert client.patch(
        f"/api/attachments/{video['id']}/dimensions",
        headers=auth_headers(token),
        json={"width": 0, "height": 360},
    ).status_code == 400

    torrent_response = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={
            "kind": "file",
            "file": (io.BytesIO(b"d4:infod4:name4:teste"), "sample.torrent", "application/x-bittorrent"),
        },
        content_type="multipart/form-data",
    )
    assert torrent_response.status_code == 201
    torrent = torrent_response.get_json()["message"]["attachment"]
    assert torrent["content_type"] == "application/x-bittorrent"
    torrent_download = client.get(torrent["url"])
    assert torrent_download.data == b"d4:infod4:name4:teste"
    assert torrent_download.headers["Content-Disposition"].startswith("attachment")


def test_giphy_catalog_config_and_provider_messages(tmp_path, monkeypatch):
    app = make_test_app(tmp_path, GIPHY_API_KEY="public-test-key")
    client = app.test_client()
    token = demo_login(client)
    config = client.get("/api/media/config").get_json()
    assert config == {"provider": "giphy", "enabled": True, "rating": "g", "limit": 18}

    class GiphyResponse:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self, _limit):
            return b'{"data":[{"id":"gif-1"}]}'

    requested = []
    monkeypatch.setattr(app_module, "urlopen", lambda request, timeout: requested.append((request.full_url, timeout)) or GiphyResponse())
    catalog = client.get("/api/media/giphy?kind=sticker&q=hello&lang=ru")
    assert catalog.status_code == 200
    assert catalog.get_json() == {"data": [{"id": "gif-1"}]}
    assert "api_key=public-test-key" in requested[0][0]
    assert "stickers/search" in requested[0][0]
    assert "q=hello" in requested[0][0]
    assert client.get("/api/media/giphy?kind=unknown").status_code == 400

    avatar_url = app_module.notification_avatar_url("test-secret", 1)
    avatar = app.test_client().get(avatar_url)
    assert avatar.status_code == 200
    assert avatar.content_type == "image/png"
    assert avatar.data.startswith(b"\x89PNG")
    assert "max-age=86400" in avatar.headers["Cache-Control"]
    assert app.test_client().get(avatar_url.replace("/1?", "/2?")).status_code == 403

    media_payload = {
        "provider": "giphy",
        "provider_id": "xT9IgG50Fb7Mi0prBC",
        "kind": "gif",
        "url": "https://media3.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.gif?cid=test",
        "preview_url": "https://media3.giphy.com/media/xT9IgG50Fb7Mi0prBC/200w.gif?cid=test",
        "title": "Smooth test GIF",
        "width": 320,
        "height": 180,
        "client_id": "stable-giphy-send-1",
    }
    sent = client.post("/api/chats/1/media", headers=auth_headers(token), json=media_payload)
    assert sent.status_code == 201
    message = sent.get_json()["message"]
    assert message["body"] == "GIF"
    assert message["media"]["provider"] == "giphy"
    assert message["media"]["url"].startswith("https://media3.giphy.com/")
    assert message["media"]["preview_url"].endswith("200w.gif?cid=test")
    assert message["media"]["title"] == "Smooth test GIF"
    assert (message["media"]["width"], message["media"]["height"]) == (320, 180)
    assert message["client_id"] == "stable-giphy-send-1"
    duplicate = client.post("/api/chats/1/media", headers=auth_headers(token), json=media_payload)
    assert duplicate.status_code == 200
    assert duplicate.get_json()["message"]["id"] == message["id"]
    assert client.patch(
        f"/api/messages/{message['id']}",
        headers=auth_headers(token),
        json={"body": "GIF нельзя превращать в текст редактированием"},
    ).status_code == 409
    history = client.get("/api/chats/1/messages").get_json()["messages"]
    assert any((item.get("media") or {}).get("provider_id") == "xT9IgG50Fb7Mi0prBC" for item in history)
    assert next(chat for chat in client.get("/api/state").get_json()["chats"] if chat["id"] == 1)["last_message"] == "GIF"

    rejected = client.post(
        "/api/chats/1/media",
        headers=auth_headers(token),
        json={"provider": "giphy", "provider_id": "bad", "kind": "gif", "url": "https://example.com/not-giphy.gif"},
    )
    assert rejected.status_code == 400


def test_media_favorites_are_persistent_idempotent_scoped_and_exported(tmp_path):
    app = make_test_app(tmp_path)
    anonymous = app.test_client()
    assert anonymous.get("/api/media/favorites").status_code == 401

    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    alexey_headers = auth_headers(alexey_token)
    gif_id = "xT9IgG50Fb7Mi0prBC"
    gif_path = f"/api/media/favorites/giphy/{gif_id}"
    gif_payload = {
        "kind": "gif",
        "url": f"https://media3.giphy.com/media/{gif_id}/giphy.gif?cid=test",
        "preview_url": f"https://media3.giphy.com/media/{gif_id}/200w.gif?cid=test",
        "title": "Takt favorite GIF",
        "width": 320,
        "height": 180,
    }

    assert alexey.put(gif_path, json=gif_payload).status_code == 403
    created = alexey.put(gif_path, headers=alexey_headers, json=gif_payload)
    assert created.status_code == 200
    assert created.get_json()["favorite"] | {"created_at": None} == {
        "provider": "giphy",
        "provider_id": gif_id,
        "kind": "gif",
        "url": gif_payload["url"],
        "preview_url": gif_payload["preview_url"],
        "title": gif_payload["title"],
        "width": 320,
        "height": 180,
        "created_at": None,
    }

    # PUT is an upsert: saving the same provider item twice must not duplicate it.
    updated_payload = gif_payload | {"title": "Updated favorite", "width": 360}
    updated = alexey.put(gif_path, headers=alexey_headers, json=updated_payload)
    assert updated.status_code == 200
    assert updated.get_json()["favorite"]["title"] == "Updated favorite"
    assert updated.get_json()["favorite"]["width"] == 360
    assert [item["provider_id"] for item in alexey.get("/api/media/favorites").get_json()["favorites"]] == [gif_id]

    sticker_id = "sticker_favorite_01"
    sticker_payload = {
        "kind": "sticker",
        "url": f"https://media.giphy.com/media/{sticker_id}/giphy.gif",
        "preview_url": f"https://media.giphy.com/media/{sticker_id}/200w.gif",
        "title": "Sticker",
    }
    assert alexey.put(
        f"/api/media/favorites/giphy/{sticker_id}",
        headers=alexey_headers,
        json=sticker_payload,
    ).status_code == 200
    assert [item["provider_id"] for item in alexey.get("/api/media/favorites?kind=gif").get_json()["favorites"]] == [gif_id]
    assert [item["provider_id"] for item in alexey.get("/api/media/favorites?kind=sticker").get_json()["favorites"]] == [sticker_id]
    assert alexey.get("/api/media/favorites?kind=video").status_code == 400

    assert alexey.put(
        "/api/media/favorites/giphy/bad.id",
        headers=alexey_headers,
        json=gif_payload,
    ).status_code == 400
    assert alexey.put(
        "/api/media/favorites/giphy/bad_url",
        headers=alexey_headers,
        json=gif_payload | {"url": "https://example.com/not-giphy.gif"},
    ).status_code == 400
    assert alexey.put(
        "/api/media/favorites/giphy/bad_preview",
        headers=alexey_headers,
        json=gif_payload | {"preview_url": "https://example.com/not-giphy.gif"},
    ).status_code == 400

    anton = app.test_client()
    anton_token = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"}).get_json()["csrf_token"]
    assert anton.get("/api/media/favorites").get_json()["favorites"] == []
    other_user_delete = anton.delete(gif_path, headers=auth_headers(anton_token))
    assert other_user_delete.status_code == 200
    assert other_user_delete.get_json()["deleted"] is False
    assert len(alexey.get("/api/media/favorites").get_json()["favorites"]) == 2

    exported = alexey.get("/api/export").get_json()
    assert {item["provider_id"] for item in exported["media_favorites"]} == {gif_id, sticker_id}

    # A new app process using the same SQLite database must see the saved items.
    restarted = make_test_app(tmp_path).test_client()
    restarted_token = demo_login(restarted)
    assert {item["provider_id"] for item in restarted.get("/api/media/favorites").get_json()["favorites"]} == {gif_id, sticker_id}

    deleted = restarted.delete(gif_path, headers=auth_headers(restarted_token))
    assert deleted.status_code == 200
    assert deleted.get_json() == {"ok": True, "deleted": True}
    deleted_again = restarted.delete(gif_path, headers=auth_headers(restarted_token))
    assert deleted_again.get_json() == {"ok": True, "deleted": False}
    assert [item["provider_id"] for item in restarted.get("/api/media/favorites").get_json()["favorites"]] == [sticker_id]


def test_search_validation_and_frontend_capabilities(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    page = client.get("/")
    assert b'rel="icon" type="image/svg+xml"' in page.data
    assert page.data.count(b"icons/favicon.svg") == 2
    assert page.data.count(b'data-takt-icon="meeting"') == 4
    assert b'connection-brand' not in page.data
    assert b'rel="manifest"' in page.data
    assert b'rel="apple-touch-icon" sizes="180x180"' in page.data
    assert b'<html lang="ru" data-theme="dark" data-shell-version="' in page.data
    assert b'<meta name="theme-color" content="#0d1525">' in page.data
    assert b'data-theme-toggle' in page.data
    assert b'data-theme-label' in page.data
    assert b'data-theme-picker' in page.data
    assert b'data-theme-choice="graphite"' in page.data
    assert b'data-theme-choice="cosmos"' in page.data
    assert b'data-message-color-choice="auto"' in page.data
    assert b'data-message-color-choice="graphite"' in page.data
    assert b'data-cosmos-parallax' in page.data
    assert b'data-cosmos-panorama' in page.data
    assert b'images/cosmos-real-sky-fast.jpg' in page.data
    assert b'data-cosmos-src=' in page.data
    assert b'fetchpriority="high"' in page.data
    assert b'data-cosmos-image=' in page.data
    assert b'cosmos-real-sky-preview.jpg' not in page.data
    assert b'data-cosmos-starfield' in page.data
    assert b'data-cosmos-catalog-url' in page.data
    assert 'ESO/S. Brunier' in page.get_data(as_text=True)
    assert b'data-action="theme" data-theme-toggle' in page.data
    assert b'role="menuitemradio"' in page.data
    assert 'Оформление' in page.get_data(as_text=True)
    assert b'class="messenger-app is-booting"' in page.data
    assert b'data-boot-screen' in page.data
    assert b'data-inbox-list aria-busy="true"></div>' in page.data
    assert b'class="message-area" aria-live="polite" aria-busy="true"></section>' in page.data
    assert b'data-attention-badge hidden>0</b>' in page.data
    assert "Рабочая группа" not in page.get_data(as_text=True)
    assert "Сможешь сегодня прислать итоговую таблицу" not in page.get_data(as_text=True)
    assert "Переписка, важные входящие и файлы" not in page.get_data(as_text=True)
    assert b">\xd0\x93\xd1\x80\xd1\x83\xd0\xbf\xd0\xbf\xd1\x8b<" in page.data
    assert "Пространств" not in page.get_data(as_text=True)
    manifest = client.get("/static/manifest.webmanifest")
    assert manifest.status_code == 200
    assert b'"src": "favicon.svg?v=20260905meeting"' in manifest.data
    assert b"icons/app-icon-192.png" in manifest.data
    assert client.get("/static/icons/app-icon-180.png").data.startswith(b"\x89PNG")
    results = client.get("/api/search?q=расходами").get_json()["results"]
    assert results[0]["chat_title"] == "Антон"
    assert client.post("/api/chats/1/messages", headers=auth_headers(token), json={"body": "  "}).status_code == 400
    assert client.post("/api/chats/999/messages", headers=auth_headers(token), json={"body": "Нет доступа"}).status_code == 404

    css = (ROOT / "static" / "css" / "messenger.css").read_text(encoding="utf-8")
    def client_script(name):
        response = client.get(f"/static/js/{name}.js")
        assert response.status_code == 200
        return response.get_data(as_text=True)

    entry = client_script("messenger")
    assert "runtime.bindings.start()" in entry
    assembly_modules = (
        "messenger-context", "messenger-shell", "messenger-data", "messenger-conversations",
        "messenger-dialogs", "messenger-account", "messenger-bindings",
    )
    script = "\n".join(client_script(name) for name in assembly_modules) + entry

    transport_script = client.get("/static/js/outbox-transport.js").get_data(as_text=True)
    voice_script = client.get('/static/js/voice-recording.js').get_data(as_text=True)
    assert "MediaRecorder" in voice_script
    assert "/attachments`" in transport_script
    assert "schedulePoll" in script
    assert "revokeObjectURL(url), 1000" in client_script("account-actions")
    assert "10000" in client_script("client-refresh")
    assert "visibilitychange" in client_script("client-lifecycle")
    assert "scheduleRealtimeRefresh(refreshConversation, refreshState)" in client_script("realtime-event-router")
    assert "activeChatIsVisible" in client_script("client-state")
    assert "visibleChat.unread_count = 0" in client_script("client-state")
    assert "completeInitialBoot" in script
    boot_script = client.get('/static/js/boot-ui.js').get_data(as_text=True)
    assert "app.classList.remove('is-booting')" in boot_script
    inbox_script = client.get('/static/js/inbox-list.js').get_data(as_text=True)
    assert "list.removeAttribute('aria-busy')" in inbox_script
    assert "messageArea.removeAttribute('aria-busy')" in client_script("conversation-lifecycle")
    assert ".messenger-app.is-booting .app-boot-screen" in css
    assert "matchMedia('(max-width: 820px)')" in client_script("conversation-lifecycle")
    assert "Number(item.chat_id) === selectedChatId" in inbox_script
    assert "inSelectedChat(item) && Number(item.message_id) === source.messageId" in inbox_script
    assert "focused || items.find(inSelectedChat)" in inbox_script
    assert "item === selected ? ' is-active'" in inbox_script
    assert "last_message_id" in client_script("client-state")
    assert "next-session:" in client_script("inbox-actions")
    assert "message.queued ? 'queued'" in client_script("message-rows")
    assert "iconMarkup('mail-open')" in client_script("message-rows")
    assert ".message-menu-trigger { position: absolute" in css
    assert "isCompactMessage" in client_script("message-rows")
    assert ".message-row.is-compact .message-bubble" in css
    assert '@font-face' in css and 'font-family: "Onest"' in css
    assert ".message-quote-copy" in css
    assert 'id="icon-reply"' in page.get_data(as_text=True)
    assert '.message-receipt[data-status="sent"],\n.message-receipt[data-status="delivered"] { color: var(--message-receipt-sent); }' in css
    assert '.message-receipt[data-status="read"] { color: var(--message-receipt-read); }' in css
    assert "pendingSendsByChat" in script
    assert "failedSendsByChat" in script
    assert "retry-message" in client_script("conversation-commands")
    assert "reply_to_id: item.reply?.id" in transport_script
    assert "reply-message" in client_script("conversation-commands")
    assert "jump-reply" in client_script("conversation-commands")
    assert "message-quote-icon" in client_script("message-rows")
    assert "Прочитано" in client_script("message-rows")
    assert "takt.locale" in client.get("/static/js/localization.js").get_data(as_text=True)
    assert "Messages, important items, and files" not in script
    assert "data-media-picker" in page.get_data(as_text=True)
    assert 'data-media-tab="favorite"' in page.get_data(as_text=True)
    assert "data-media-viewer" in page.get_data(as_text=True)
    assert "data-media-viewer-video" in page.get_data(as_text=True)
    assert "data-media-viewer-video-controls" in page.get_data(as_text=True)
    picker_script = client.get("/static/js/media-picker.js").get_data(as_text=True)
    catalog_script = client.get("/static/js/media-catalog.js").get_data(as_text=True)
    assert "/api/media/giphy?" in catalog_script
    assert "/api/media/favorites" in picker_script
    assert "openMediaViewer" in script
    viewer_script = client.get("/static/js/media-viewer.js").get_data(as_text=True)
    assert "syncViewerVideoControls" in viewer_script
    assert "closeMediaViewer" in script
    assert "favoriteMedia" in picker_script
    assert "takt.emoji.recent" in picker_script
    assert "type: 'media'" in picker_script
    assert "preview_url: item.previewUrl" in picker_script
    assert "image.loading = 'lazy'" in picker_script
    assert "optimisticMessagesByChat" in script
    assert "syncMessageRowState" in script
    assert "downloadViewerMedia" in script
    viewer_gestures = client.get("/static/js/media-viewer-gestures.js").get_data(as_text=True)
    assert "event.target === mediaViewerImage" in viewer_gestures
    assert "const shell = mediaViewer.querySelector('.media-viewer-shell')" in viewer_script
    fullscreen_script = client.get('/static/js/viewer-fullscreen.js').get_data(as_text=True)
    assert "shell.requestFullscreen || shell.webkitRequestFullscreen" in fullscreen_script
    assert "mediaViewerVideo.requestFullscreen" not in fullscreen_script
    media_script = client.get("/static/js/message-media.js").get_data(as_text=True)
    assert "attachment-video" in media_script
    assert "data-media-viewer-error" in page.get_data(as_text=True)
    assert "Отправляем GIF" not in script
    assert "openClientDatabase('takt-outbox'" in client.get("/static/js/outbox-storage.js").get_data(as_text=True)
    assert "new BroadcastChannel('takt-outbox-v1')" in client_script("message-delivery")
    assert "navigator.locks.request('takt-outbox-flush'" in client_script("outbox-queue")
    assert "window.addEventListener('online'" in client_script("client-lifecycle")
    assert "window.addEventListener('offline'" in client_script("client-lifecycle")
    assert "request.upload.addEventListener('progress'" in transport_script
    upload_script = client.get('/static/js/attachment-upload.js').get_data(as_text=True)
    assert "compressImageForUpload" in upload_script
    assert "data-attachment-drop-zone" in page.get_data(as_text=True)
    assert "data-composer-attachments" in page.get_data(as_text=True)
    intake_script = client.get("/static/js/attachment-intake.js").get_data(as_text=True)
    assert "const fileDropSurface = document" in intake_script
    assert "fileDropSurface.addEventListener('drop'" in intake_script
    assert '"dragDropEnabled": false' in (ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8")
    assert "stageComposerFiles" in script
    assert "composerAttachmentDrafts" in script
    assert "upload_progress: message.upload_progress" not in script
    assert "cancel-outbox" in client_script("conversation-commands")
    assert "discard-failed-message" in client_script("conversation-commands")
    assert "compareMessagesChronologically" in script
    assert "previewableAttachmentKind" in script
    assert "applyAdaptiveMediaSize" in media_script
    storage_script = client.get('/static/js/conversation-storage.js').get_data(as_text=True)
    viewport_script = client.get('/static/js/conversation-viewport.js').get_data(as_text=True)
    assert "openClientDatabase('takt-conversations'" in storage_script
    assert "hydrateConversationCache" in script
    pagination_script = client.get('/static/js/conversation-pagination.js').get_data(as_text=True)
    assert "messages?peek=1&before=" in pagination_script
    assert "renderConversationPlaceholder" in client_script("conversation-lifecycle")
    assert "discoverAdaptiveMedia" in media_script
    assert "conversationRenderChunkSize = 18" in client_script("conversation-timeline")
    cache_script = client.get('/static/js/conversation-cache.js').get_data(as_text=True)
    assert "conversationViewCache" in cache_script
    assert "cacheConversationView(navigation.renderedChatId)" in client_script("conversation-lifecycle")
    assert "restoreConversationView(chatId)" in client_script("conversation-lifecycle")
    assert "image.loading = 'lazy'" in media_script
    assert "row.classList.toggle('has-reactions'" in client_script("message-rows")
    assert "footer.prepend(nextReactions)" in client_script("message-rows")
    assert "footer.append(reactions)" in client_script("message-rows")
    assert "conversationRenderStart" in script
    assert "conversationViewportStorageKey" in viewport_script
    assert "restoreStoredConversationViewport" in script
    assert "messageArea.scrollTop = messageArea.scrollHeight" in viewport_script
    assert "sessionStorage.setItem(conversationViewportStorageKey" in viewport_script
    assert "has-message-content" in client_script("conversation-render")
    assert "syncEarlierMessagesControl" in client_script("conversation-timeline")
    assert "revealEarlierMessages" in script
    render_script = client.get('/static/js/conversation-render.js').get_data(as_text=True)
    assert "windowState.visibleIndexes.map((index) => combinedMessages[index])" in render_script
    assert "video.preload = 'metadata'" in client.get('/static/js/media-previews.js').get_data(as_text=True)
    assert "Math.min(1, maxPreviewWidth / width, maxPreviewHeight / height)" in media_script
    assert "mediaPreviewLayoutCache" in client_script("messenger-media")
    assert "applyAdaptiveMediaSize(figure, rawWidth, rawHeight, options)" not in media_script
    assert "if (figure.dataset.mediaSized === 'true') return" in media_script
    assert "object-fit: contain;" in css
    assert "openStandaloneMedia" in script
    assert 'data-action="open-card-profile"' in page.get_data(as_text=True)
    assert 'data-action="view-peer-avatar"' in page.get_data(as_text=True)
    assert 'data-action="view-profile-avatar"' in page.get_data(as_text=True)
    assert 'data-file-input>' in page.get_data(as_text=True)
    assert "enqueueOutboxOperation" in script
    assert "operation: 'draft'" in client.get('/static/js/composer-drafts.js').get_data(as_text=True)
    assert "operation: 'reaction'" in client_script("message-actions")
    editor_script = client.get('/static/js/inline-message-edit.js').get_data(as_text=True)
    assert "operation: 'edit'" in editor_script
    assert "operation: 'delete'" in client_script("message-actions")
    assert "applyOutboxOperations" in script
    assert '.message-receipt[data-status="queued"]' in css
    assert '.message-receipt[data-status="sent"]' in css
    assert ".message-upload-progress" in css
    assert "Powered by" in page.get_data(as_text=True)
    assert ".giphy-grid" in css
    assert ".message-media" in css
    assert ".provider-media.is-loading" in css
    assert ".message-row.has-reactions .message-bubble" in css
    assert ".message-footer" in css
    assert ".earlier-messages" in css
    assert "inline-size: 100%" in css
    assert "object-fit: cover" in css
    assert ".media-viewer" in css
    assert "--viewer-backdrop" in css
    assert "background: var(--viewer-shell)" in css
    assert ".theme-control > .quiet-mode:hover" in css
    assert "transform: translateX(-4px)" in css
    assert "translateX(-5px) scale(.98)" not in css
    assert ".attachment-video" in css
    assert "var(--motion-panel)" in css
    appearance_script = client.get('/static/js/appearance-controls.js').get_data(as_text=True)
    assert "theme-gradient-transition" in appearance_script
    assert "document.startViewTransition" in appearance_script
    assert "root.classList.add('theme-transitioning')" in appearance_script
    assert "const themeSequence = ['dark', 'graphite', 'cosmos', 'kda-firestar', 'aurora', 'aestryon', 'light']" in appearance_script
    assert "setThemePickerOpen" in script
    assert "'set-theme': (target) =>" in client_script("settings-commands")
    assert "'set-message-color': (target) =>" in client_script("settings-commands")
    assert "theme enabled" not in script
    assert "Включена тема" not in script
    assert "TaktCosmosBackground" in script
    cosmos = (ROOT / "static" / "js" / "cosmos-background.js").read_text(encoding="utf-8")
    assert b"/static/js/bundle-contacts.js?v=" in page.data
    contacts = client.get('/static/js/bundle-contacts.js').data
    for name in ['cosmos-background', 'shared-materials', 'appearance-sync']:
        assert (ROOT / 'static/js' / f'{name}.js').read_bytes() in contacts
    assert "scheduleCosmosParallax" in cosmos
    assert "buildCosmosStars" in cosmos
    assert "drawCosmosStarfield" in cosmos
    assert "buildCosmosLuminaries" in cosmos
    assert "drawCosmosLuminaries" in cosmos
    assert "globalCompositeOperation = 'screen'" in cosmos
    assert "companionDistance" in cosmos
    assert "syncCosmosAnimation" in script
    assert "twinkleSpeed" in cosmos
    assert "twinkleDepth" in cosmos
    assert "flareStrength" in cosmos
    assert "flarePeriod" in cosmos
    assert "Math.pow(flareWave, 7)" in cosmos
    assert "loadCosmosCatalog" in script
    assert "passiveX * 31 + cosmosPointerX * 34" in cosmos
    assert "wanderRadius" in cosmos
    assert "fadeDepth" in cosmos
    assert "Math.pow(flareWave, 12)" in cosmos
    assert "prefers-reduced-motion: reduce" in css
    assert "star.parallax" in cosmos
    assert "cosmosWidth * cosmosHeight / 1500" in cosmos
    assert "clusterCenters" in cosmos
    assert "createRadialGradient" in cosmos
    assert "timestamp - cosmosLastDrawTime >= 32" in cosmos
    assert "document.addEventListener('visibilitychange', syncCosmosAnimation)" in cosmos
    assert "getContext('2d', { alpha: true })" in cosmos
    assert "Math.min(1.5, Math.max(1, window.devicePixelRatio || 1), Math.sqrt(2000000" in cosmos
    assert "window.addEventListener('pointermove', updateCosmosParallax" in cosmos
    assert "action === 'theme-menu'" not in script
    assert "dataset.themeVariant === 'cosmos'" in cosmos
    assert "applyThemeAttributes(initialTheme)" in appearance_script
    assert "cosmos: tr('Космос', 'Cosmos')" in appearance_script
    assert "theme-diagonal-reveal" in css
    assert "animation: theme-diagonal-reveal 460ms cubic-bezier(.22, .7, .18, 1)" in css
    assert "object-fit: fill" not in css
    assert "view-transition-name: takt-theme-icon" not in css
    assert "theme-control-fade-in" not in css
    assert "body *::before, body *::after" in css
    assert "display: grid; place-items: center; flex: 0 0 auto" in css
    assert 'html[data-theme="dark"] .profile-popover header .user-avatar' in css
    assert 'html[data-theme="dark"][data-theme-variant="cosmos"]' in css
    assert "cosmos-stars-v3.png" not in css
    assert "cosmos-sky-v2.png" not in css
    assert ".theme-control.is-open .theme-picker" in css
    assert ".theme-control:hover .theme-picker" not in css
    assert "themeControl?.addEventListener('mouseenter', () => setThemePickerOpen(true))" in client_script("appearance-controls")
    assert ".theme-swatch-cosmos" in css
    assert ".cosmos-starfield" in css
    assert ".cosmos-panorama" in css
    assert "object-fit: cover" in css
    assert ".cosmos-credit" in css
    assert 'html[data-theme="dark"][data-theme-variant="cosmos"] .messenger-app { padding-bottom: max(16px, 1.4vh, env(safe-area-inset-bottom)); }' not in css
    assert 'html[data-theme="dark"][data-theme-variant="cosmos"] .cosmos-credit { display: none; }' in css
    assert "backdrop-filter: saturate(112%)" not in css
    assert "background: rgba(9, 7, 20, .18)" in css
    assert "filter: brightness(.78) contrast(.92)" in css
    assert ".cosmos-panorama" in css and ".cosmos-panorama-preview" not in css
    assert ".cosmos-starfield" in css and "opacity: .42" in css
    assert "--message-author: #e2d8f3" in css
    assert '.message-author strong { font: inherit; }' in css
    assert '"Segoe UI Variable Text"' in css
    assert "radial-gradient(circle at 50% 0, rgba(117,151,242,.14), transparent 26%)" in css
    assert 'html[data-theme="dark"] .nav-rail { color: #dbe5ff' in css
    assert 'html[data-theme="dark"] .rail-button' in css
    assert 'class="brand-name">Такт</span>' in page.get_data(as_text=True)
    assert ".brand-mark .takt-brand { display: block; width: 100%; height: 100%; }" in css
    assert ".brand-name { font-size: 10.5px; font-weight: 800" in css
    assert ".brand-name { font-size: 13.5px; }" in css
    assert ".view-card .avatar { width: 35px; height: 35px; border-radius: 50%; }" in css
    assert ".view-card .avatar.is-group { border-radius: 11px; }" in css
    assert ".chat-header .avatar.is-group { border-radius: 11px; }" in css
    conversation_cards = client.get('/static/js/conversation-cards.js').get_data(as_text=True)
    assert "chat.kind === 'group' ? 'is-group' : 'is-person'" in conversation_cards
    presence_script = client.get("/static/js/conversation-presence.js").get_data(as_text=True)
    assert "chat.kind === 'group' ? 'is-group' : 'is-person'" in presence_script
    assert "grid-template-columns: 68px var(--takt-chat-list-width, minmax(276px, 304px)) minmax(500px, 1fr)" in css
    assert "width: min(2360px, 92.2vw)" in css
    assert "grid-template-columns: clamp(84px, 3.8vw, 96px) var(--takt-chat-list-width, clamp(340px, 16.5vw, 420px))" in css
    assert ".message-area { padding: 24px clamp(24px, 1.8vw, 36px); }" in css
    assert ".message-bubble p { font-size: 16px" in css
    assert "@media (max-width: 820px)" in css
    assert ".app-shell { grid-template-columns: 1fr; }" in css
    assert "right: max(18px, calc((100vw - 1680px) / 2 + 18px)); bottom: 78px" in css
    assert "bottom: calc(var(--takt-navigation-height, calc(76px + env(safe-area-inset-bottom))) + 14px)" in css
    assert "font-size: 10.5px; font-weight: 800; letter-spacing: .01em; line-height: 1.1; text-transform: none" in css
    assert 'html[data-theme="dark"] .brand-icon { background: transparent; }' in css
    assert ".rail-nav, html[data-theme=\"dark\"] .rail-bottom" in css
    assert "rotate(12deg) scale(1.08)" not in css
    assert "const profileAvatar" in client_script("profile-settings")
    assert "pendingProfileAvatarFile" in client_script("profile-settings")
    assert "applyAvatarCrop" in script
    assert "canvas.toBlob" in client.get("/static/js/avatar-crop.js").get_data(as_text=True)
    assert 'data-avatar-crop-dialog' in page.get_data(as_text=True)
    assert 'data-avatar-crop-zoom' in page.get_data(as_text=True)
    assert ".avatar-crop-viewport" in css
    assert "width: min(100%, 760px)" in css
    assert "margin-inline: 0 auto" in css
    assert ".message-author-avatar" in css
    assert "grid-template-columns: 36px minmax(0, 1fr)" in css
    assert "isMessageGroupStart" in script
    assert "messageAuthorKey" in script
    assert "divider.append(make('span', '', tr('Переписка'" not in script
    assert "syncHeaderPresence" in presence_script
    assert "dot.hidden = !isOnline" in presence_script
    assert "node.classList.add('has-avatar-image')" in client.get('/static/js/avatars.js').get_data(as_text=True)
    assert 'class="online-dot" aria-hidden="true" hidden' in page.get_data(as_text=True)
    assert ".chat-header .avatar { width: 36px; height: 36px; border-radius: 50%; font-size: 16px; }" in css
    assert "backdropDismissibleDialogs" in client_script("app-dialogs")
    assert "backdropPointer !== null && event.target === dialog && dialog.open" in client_script("app-dialogs")
    assert "dialog:not([data-auth-dialog]):not([data-call-dialog]):not([data-media-viewer])" in client_script("app-dialogs")
    assert "Тёмная тема включена" not in script
    assert "Светлая тема включена" not in script
    assert "English interface enabled" in client.get("/static/js/localization.js").get_data(as_text=True)
    assert 'data-language-toggle' in page.get_data(as_text=True)
    assert 'data-view="inbox" aria-label="Входящие"' in page.get_data(as_text=True)
    assert "closeReadInboxItems(Number(chat.id), readThrough)" in presence_script
    assert 'aria-disabled="true" disabled' in page.get_data(as_text=True)
    assert "syncComposerState" in script
    assert "syncTabNotification" in script
    sounds = (ROOT / "static" / "js" / "chat-sounds.js").read_text(encoding="utf-8")
    assert "if (kind !== 'incoming' && kind !== 'call') return;" in sounds
    assert "packagedMac ? [.42, .30] : packagedDesktop ? [.22, .16] : [.105, .075]" in sounds
    assert "[[523.25, 0, .32, incomingVolumes[0]], [659.25, .085, .38, incomingVolumes[1]]]" in sounds
    assert "toneFilter.type = 'lowpass'" in sounds
    assert "markRead ? '?read=1' : '?peek=1'" in client_script("conversation-lifecycle")
    assert 'request.args.get("read") == "1"' in (ROOT / "takt_conversation_reads.py").read_text(encoding="utf-8")
    assert "audioContext.createBiquadFilter?.()" in sounds
    assert "uploadAttachmentAlbum" in upload_script
    assert "messageAttachmentAlbum" in script
    assert "form.append('message_client_id', item.clientId)" in transport_script
    assert "form.append('body', item.body)" in transport_script
    assert "form.append('reply_to_id', String(item.reply.id))" in transport_script
    assert "body: messageContext.body ||" in upload_script
    assert ".message-media-album" in css
    assert "--scrollbar-thumb-hover" in css
    assert "*::-webkit-scrollbar-thumb:hover" in css
    assert "--font-ui: clamp(.9375rem" in css
    assert "--font-micro: clamp(.75rem" in css
    assert "text-size-adjust: 100%" in css
    assert "button, textarea, input, select { font: inherit; }" in css
    assert ".chat-card-menu button { min-height: 40px; font-size: var(--font-supporting)" in css
    assert ".profile-popover > button { min-height: 44px; }" in css
    assert "focusComposer" in script
    assert "message-bubble-line" in client_script("message-rows")
    assert "actions.append(menuButton)" in client_script("message-rows")
    assert "bubble.append(actions)" in client_script("message-rows")
    assert "syncMessageQuickActions(bubble, message)" in client_script("message-rows")
    # Desktop shares a left edge. Phone actions stay inside the screen on either side.
    assert ".message-quick-actions { position: absolute; z-index: 4; left: calc(100% + 6px);" in css
    assert ".message-row.outgoing .message-quick-actions { left: auto; right: calc(100% + 6px);" in css
    assert "dataset.action = 'quick-reply'" not in script
    assert "dataset.action = 'quick-forward'" not in script
    assert "openMessageMenu(message, { x: event.clientX, y: event.clientY })" in client_script("messenger-interactions")
    assert "content: attr(data-tooltip)" in css
    assert "flex-direction: column" in css
    assert "html[data-theme=\"dark\"] .message-quick-actions" in css
    assert ".update-banner { position: static; flex: 0 0 auto" in css
    assert "data-update-banner" in page.get_data(as_text=True)
    assert "data-update-indicator" not in page.get_data(as_text=True)
    assert "width: 34px; min-width: 34px; height: 34px" in css
    assert 'class="chat-panel has-no-chat" aria-label="Переписка"' in page.get_data(as_text=True)
    assert ".chat-panel.has-no-chat .chat-header, .chat-panel.has-no-chat .composer { display: none; }" in css
    assert "const renderNoActiveChat" in client_script("conversation-lifecycle")
    assert "chatPanel.classList.remove('has-no-chat')" in client_script("conversation-lifecycle")
    assert "requestToken !== navigation.chatRequestToken" in client_script("conversation-lifecycle")
    assert "prefers-reduced-motion: reduce" in css
    assert 'grid-template-areas: "eyebrow actions" "title title"' in css
    assert '.list-header[data-list-view="spaces"] h1' not in css
    worker = (ROOT / "worker" / "index.mjs").read_text(encoding="utf-8")
    assert "reactivateDueInbox" in worker
    assert "ensureTestCompanion" in worker
    assert "respondAsTestCompanion" in worker
    assert "last_message_id" in worker
    state_route = (ROOT / "worker" / "state-route.mjs").read_text(encoding="utf-8")
    assert "last_sent_read_at" in state_route
    assert "CREATE TABLE IF NOT EXISTS users" not in worker
    migration = (ROOT / "drizzle" / "0003_active_inbox_per_chat.sql").read_text(encoding="utf-8")
    assert "idx_inbox_one_active_chat" in migration
    read_state_migration = (ROOT / "drizzle" / "0004_chat_read_state.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS chat_read_state" in read_state_migration
    assert "idx_messages_chat_id" in read_state_migration
    assert "PRAGMA optimize" in read_state_migration
    assert '.ui-icon' in css
    assert "font-size: 15px" in css
    assert "height: 100dvh" in css
    assert "min-height: 690px" not in css
    assert "width: 44px; height: 44px" in css
    assert '@media (max-width: 520px)' in css
    assert 'html[data-theme="dark"]' in css
    assert 'html[data-theme="dark"] .app-shell { border-color: #34435c' in css
    assert 'html[data-theme="dark"] .composer-row' in css
    assert 'html[data-theme="dark"] .context-card' in css
    assert '.detail-panel' not in css
    assert '.privacy-note' not in css
    assert "TaktCallController" in script
    assert "RTCPeerConnection" in (ROOT / "static/js/call-controller.js").read_text(encoding="utf-8")
    assert "prepareDeviceKey" in script
    assert "toggleReaction" in script
    assert "persistDraft" in script
    assert "Boolean(message.media)" in (ROOT / "static/js/inline-message-edit.js").read_text(encoding="utf-8")
    assert "menuMessage.media" in client_script("conversation-commands")
    complete_migration = (ROOT / "drizzle" / "0005_complete_messaging.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS message_reactions" in complete_migration
    assert "CREATE TABLE IF NOT EXISTS calls" in complete_migration
    favorites_migration = (ROOT / "drizzle" / "0006_media_favorites.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS media_favorites" in favorites_migration
    assert "PRIMARY KEY (user_id, provider, provider_id)" in favorites_migration
    assert "idx_media_favorites_user_created" in favorites_migration
    realtime_migration = (ROOT / "drizzle" / "0007_realtime_presence_push.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS realtime_events" in realtime_migration
    assert "CREATE TABLE IF NOT EXISTS chat_typing_state" in realtime_migration
    assert "CREATE TABLE IF NOT EXISTS push_subscriptions" in realtime_migration
    assert "idx_realtime_events_user_cursor" in realtime_migration
    notification_migration = (ROOT / "drizzle" / "0008_notification_preferences.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS notification_settings" in notification_migration
    assert "CREATE TABLE IF NOT EXISTS chat_notification_settings" in notification_migration
    assert "idx_chat_notification_settings_chat" in notification_migration
    assert "PRAGMA optimize" in notification_migration
    outbox_migration = (ROOT / "drizzle" / "0009_offline_outbox.sql").read_text(encoding="utf-8")
    assert "ALTER TABLE attachments ADD COLUMN client_id TEXT" in outbox_migration
    assert "ALTER TABLE messages ADD COLUMN delivered_at TEXT" in outbox_migration
    assert "idx_attachments_uploader_client" in outbox_migration
    assert "PRAGMA optimize" in outbox_migration
    e2ee_migration = (ROOT / "drizzle" / "0010_e2ee_device_registry.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS e2ee_devices" in e2ee_migration
    assert "CREATE TABLE IF NOT EXISTS mls_key_packages" in e2ee_migration
    assert "idx_mls_key_packages_available" in e2ee_migration
    assert "idx_mls_key_package_claim" in e2ee_migration
    assert "PRAGMA optimize" in e2ee_migration
    backup_migration = (ROOT / "drizzle" / "0016_backup_baseline.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS schema_migrations" in backup_migration
    assert "0016_backup_baseline" in backup_migration
    assert "PRAGMA optimize" in backup_migration
    dimensions_migration = (ROOT / "drizzle" / "0017_attachment_dimensions.sql").read_text(encoding="utf-8")
    assert "ALTER TABLE attachments ADD COLUMN width INTEGER" in dimensions_migration
    assert "ALTER TABLE attachments ADD COLUMN height INTEGER" in dimensions_migration
    assert "0017_attachment_dimensions" in dimensions_migration
    album_migration = (ROOT / "drizzle" / "0018_message_attachments.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS message_attachments" in album_migration
    assert "SELECT id, attachment_id, 0 FROM messages" in album_migration
    assert "idx_message_attachments_attachment" in album_migration
    assert "0018_message_attachments" in album_migration
    metrics_migration = (ROOT / "drizzle" / "0019_operational_metrics.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS operational_metrics" in metrics_migration
    assert "idx_operational_metrics_metric_bucket" in metrics_migration
    assert "0019_operational_metrics" in metrics_migration
    abuse_migration = (ROOT / "drizzle" / "0020_abuse_reports.sql").read_text(encoding="utf-8")
    assert "ALTER TABLE chat_invites ADD COLUMN revoked_at TEXT" in abuse_migration
    assert "ALTER TABLE chat_invites ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0" in abuse_migration
    assert "CREATE TABLE IF NOT EXISTS abuse_reports" in abuse_migration
    assert "idx_abuse_reports_open_message" in abuse_migration
    assert "0020_abuse_reports" in abuse_migration
    presence_migration = (ROOT / "drizzle" / "0021_presence_sessions.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS user_presence_sessions" in presence_migration
    assert "idx_presence_sessions_expiry" in presence_migration
    assert "0021_presence_sessions" in presence_migration
    delivery_migration = (ROOT / "drizzle" / "0022_delivery_events.sql").read_text(encoding="utf-8")
    assert "'delivery'" in delivery_migration
    assert "ALTER TABLE realtime_events RENAME TO realtime_events_v21" in delivery_migration
    assert "0022_delivery_events" in delivery_migration
    native_push_migration = (ROOT / "drizzle" / "0023_native_fcm_push.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS native_push_subscriptions" in native_push_migration
    assert "refresh_secret_hash" in native_push_migration
    assert "0023_native_fcm_push" in native_push_migration
    read_sync_migration = (ROOT / "drizzle" / "0027_notification_read_sync.sql").read_text(encoding="utf-8")
    assert "ADD COLUMN read_sync INTEGER NOT NULL DEFAULT 0" in read_sync_migration
    assert "0027_notification_read_sync" in read_sync_migration
    avatar_events_migration = (ROOT / "drizzle" / "0028_profile_avatar_events.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS profile_avatar_events" in avatar_events_migration
    assert "0028_profile_avatar_events" in avatar_events_migration
    appearance_migration = (ROOT / "drizzle" / "0024_appearance_preferences.sql").read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS user_appearance_settings" in appearance_migration
    assert "message_color" in appearance_migration
    assert "0024_appearance_preferences" in appearance_migration


def test_message_actions_drafts_and_idempotent_delivery(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    headers = auth_headers(token)

    first = client.post("/api/chats/1/messages", headers=headers, json={"body": "Отправить один раз", "client_id": "stable-client-message-1"})
    duplicate = client.post("/api/chats/1/messages", headers=headers, json={"body": "Отправить один раз", "client_id": "stable-client-message-1"})
    assert first.status_code == 201
    assert duplicate.status_code == 200
    assert duplicate.get_json()["message"]["id"] == first.get_json()["message"]["id"]

    message_id = first.get_json()["message"]["id"]
    edited = client.patch(f"/api/messages/{message_id}", headers=headers, json={"body": "Исправленный текст"})
    assert edited.status_code == 200
    assert edited.get_json()["message"]["edited_at"]

    reacted = client.put(f"/api/messages/{message_id}/reactions", headers=headers, json={"emoji": "👍", "active": True})
    assert [{k: v for k, v in r.items() if k != "users"} for r in reacted.get_json()["message"]["reactions"]] == [{"emoji": "👍", "count": 1, "mine": True}]
    assert reacted.get_json()["message"]["reactions"][0]["users"][0]["display_name"]
    repeated_reaction = client.put(f"/api/messages/{message_id}/reactions", headers=headers, json={"emoji": "👍", "active": True})
    assert repeated_reaction.get_json()["message"]["reactions"] == reacted.get_json()["message"]["reactions"]
    removed_reaction = client.put(f"/api/messages/{message_id}/reactions", headers=headers, json={"emoji": "👍", "active": False})
    assert removed_reaction.get_json()["message"]["reactions"] == []

    draft_cursor = client.get("/api/state").get_json()["event_cursor"]
    draft = client.put("/api/chats/1/draft", headers=headers, json={"body": "Синхронизируемый черновик", "reply_to_id": 1})
    assert draft.status_code == 200
    draft_events = client.get(f"/api/events?after={draft_cursor}&wait=0").get_json()["events"]
    assert any(event["kind"] == "chat" and event["payload"].get("action") == "draft-changed"
               and event["payload"].get("body") == "Синхронизируемый черновик" for event in draft_events)
    stored = next(item for item in client.get("/api/state").get_json()["drafts"] if item["chat_id"] == 1)
    assert stored["body"] == "Синхронизируемый черновик"
    assert stored["reply"]["id"] == 1
    oversized = client.put("/api/chats/1/draft", headers=headers, json={"body": "🙂" * 12001})
    assert oversized.status_code == 400
    preserved = next(item for item in client.get("/api/state").get_json()["drafts"] if item["chat_id"] == 1)
    assert preserved["body"] == "Синхронизируемый черновик"

    reply = client.post("/api/chats/1/messages", headers=headers, json={
        "body": "Ответ останется без удалённой цитаты", "reply_to_id": message_id,
        "client_id": "stable-reply-to-deleted-message-1",
    })
    assert reply.status_code == 201
    reply_id = reply.get_json()["message"]["id"]

    deleted = client.delete(f"/api/messages/{message_id}", headers=headers)
    assert deleted.status_code == 200
    thread = client.get("/api/chats/1/messages").get_json()["messages"]
    assert all(item["id"] != message_id for item in thread)
    assert next(item for item in thread if item["id"] == reply_id)["reply"] is None
    assert all(item["id"] != message_id for item in client.get("/api/export").get_json()["messages"])


def test_draft_changes_reach_another_session_of_the_same_account(tmp_path):
    app = make_test_app(tmp_path)
    desktop, phone = app.test_client(), app.test_client()
    token = demo_login(desktop)
    demo_login(phone)
    cursor = phone.get("/api/state").get_json()["event_cursor"]

    saved = desktop.put("/api/chats/1/draft", headers=auth_headers(token), json={"body": "С ПК на телефон"})
    assert saved.status_code == 200
    event_page = phone.get(f"/api/events?after={cursor}&wait=0").get_json()
    assert any(event["chat_id"] == 1 and event["payload"].get("action") == "draft-changed"
               and event["payload"].get("body") == "С ПК на телефон" for event in event_page["events"])
    assert saved.get_json()["event_cursor"] == next(event["id"] for event in event_page["events"] if event["payload"].get("body") == "С ПК на телефон")
    assert next(item for item in phone.get("/api/state").get_json()["drafts"] if item["chat_id"] == 1)["body"] == "С ПК на телефон"

    deleted = desktop.delete("/api/chats/1/draft", headers=auth_headers(token))
    assert deleted.status_code == 200
    cleared = phone.get(f"/api/events?after={event_page['cursor']}&wait=0").get_json()["events"]
    assert any(event["payload"].get("action") == "draft-changed" and event["payload"].get("body") == "" for event in cleared)
    assert deleted.get_json()["event_cursor"] == next(event["id"] for event in cleared if event["payload"].get("action") == "draft-changed")
    assert deleted.get_json()["event_cursor"] > saved.get_json()["event_cursor"]
    assert all(item["chat_id"] != 1 for item in phone.get("/api/state").get_json()["drafts"])


def test_group_management_sessions_invites_and_export(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client, "device-session-number-one")
    headers = auth_headers(token)

    created = client.post("/api/chats", headers=headers, json={"kind": "group", "title": "Новый проект", "usernames": ["anton"]})
    chat_id = created.get_json()["chat"]["id"]
    added = client.post(f"/api/chats/{chat_id}/members", headers=headers, json={"username": "sergey"})
    sergey = next(member for member in added.get_json()["members"] if member["username"] == "sergey")
    promoted = client.patch(f"/api/chats/{chat_id}/members/{sergey['id']}", headers=headers, json={"role": "admin"})
    assert next(member for member in promoted.get_json()["members"] if member["id"] == sergey["id"])["role"] == "admin"

    invite = client.post(f"/api/chats/{chat_id}/invites", headers=headers).get_json()
    mama = app.test_client()
    mama_token = mama.post("/api/auth/login", json={"username": "mama", "password": "demo12345"}).get_json()["csrf_token"]
    joined = mama.post(f"/api/invites/{invite['token']}/join", headers=auth_headers(mama_token))
    assert joined.status_code == 200
    assert joined.get_json()["chat"]["id"] == chat_id

    device_one = headers | {"X-Takt-Device-Id": "device-session-number-one", "X-Takt-Device-Label": "Chrome · Windows"}
    device_two = headers | {"X-Takt-Device-Id": "device-session-number-two", "X-Takt-Device-Label": "Safari · macOS"}
    client.get("/api/session", headers=device_one)
    second_client = app.test_client()
    demo_login(second_client, "device-session-number-two")
    second_client.get("/api/session", headers=device_two)
    sessions = client.get("/api/sessions", headers=device_one).get_json()["sessions"]
    assert len(sessions) == 2
    second = next(item for item in sessions if item["id"] == "device-session-number-two")
    with app.app_context():
        app_module.get_db().execute(
            """
            INSERT INTO native_push_subscriptions
              (user_id, device_id, platform, token, refresh_secret_hash, created_at, last_used_at)
            VALUES (1, ?, 'android', ?, 'hash', datetime('now'), datetime('now'))
            """,
            (second["id"], "fcm:session-test-" + "A" * 64),
        )
        app_module.get_db().commit()
    assert client.delete(f"/api/sessions/{second['id']}", headers=device_one).status_code == 200
    with app.app_context():
        assert app_module.get_db().execute(
            "SELECT 1 FROM native_push_subscriptions WHERE device_id = ?", (second["id"],),
        ).fetchone() is None

    exported = client.get("/api/export", headers=device_one).get_json()
    assert exported["user"]["username"] == "alexey"
    assert any(chat["id"] == chat_id for chat in exported["chats"])


def test_message_reports_group_moderation_and_invite_revocation(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    alice, bob, carol, dave = (app.test_client() for _ in range(4))

    def register(client, display_name, username):
        response = client.post("/api/auth/register", json={
            "display_name": display_name, "username": username, "password": "strong-pass",
        })
        assert response.status_code == 201
        return response.get_json()["csrf_token"]

    alice_token = register(alice, "Алиса", "alice_mod")
    bob_token = register(bob, "Боб", "bob_mod")
    carol_token = register(carol, "Каролина", "carol_mod")
    dave_token = register(dave, "Давид", "dave_mod")
    created = alice.post("/api/chats", headers=auth_headers(alice_token), json={
        "kind": "group", "title": "Безопасная группа", "usernames": ["bob_mod", "carol_mod"],
    })
    assert created.status_code == 201
    chat_id = created.get_json()["chat"]["id"]

    sent = bob.post(f"/api/chats/{chat_id}/messages", headers=auth_headers(bob_token), json={
        "body": "  подозрительная   ссылка  ", "client_id": "reported-message-1",
    })
    assert sent.status_code == 201
    message_id = sent.get_json()["message"]["id"]
    assert bob.post(f"/api/messages/{message_id}/reports", headers=auth_headers(bob_token), json={
        "reason": "spam",
    }).status_code == 409

    reported = carol.post(f"/api/messages/{message_id}/reports", headers=auth_headers(carol_token), json={
        "reason": "scam", "details": "Просит перейти на неизвестный сайт",
    })
    assert reported.status_code == 201
    report_id = reported.get_json()["report_id"]
    duplicate = carol.post(f"/api/messages/{message_id}/reports", headers=auth_headers(carol_token), json={
        "reason": "spam",
    })
    assert duplicate.status_code == 200
    assert duplicate.get_json() == {
        "ok": True, "report_id": report_id, "status": "open", "duplicate": True,
    }
    assert bob.get(f"/api/chats/{chat_id}/moderation").status_code == 403

    moderation = alice.get(f"/api/chats/{chat_id}/moderation")
    assert moderation.status_code == 200
    report = moderation.get_json()["reports"][0]
    assert report["id"] == report_id
    assert report["reason"] == "scam"
    assert report["message_excerpt"] == "подозрительная ссылка"
    assert report["reporter_username"] == "carol_mod"

    reviewed = alice.patch(f"/api/reports/{report_id}", headers=auth_headers(alice_token), json={
        "action": "remove_message",
    })
    assert reviewed.status_code == 200
    assert reviewed.get_json()["resolution"] == "message_removed"
    assert alice.get(f"/api/chats/{chat_id}/moderation").get_json()["reports"] == []
    assert all(item["id"] != message_id for item in bob.get(f"/api/chats/{chat_id}/messages").get_json()["messages"])

    invite = alice.post(f"/api/chats/{chat_id}/invites", headers=auth_headers(alice_token))
    assert invite.status_code == 201
    token = invite.get_json()["token"]
    assert dave.post(f"/api/invites/{token}/join", headers=auth_headers(dave_token)).status_code == 200
    invite_row = next(item for item in alice.get(f"/api/chats/{chat_id}/moderation").get_json()["invites"] if item["token"] == token)
    assert invite_row["use_count"] == 1
    assert invite_row["revoked_at"] is None
    assert alice.delete(f"/api/chats/{chat_id}/invites/{token}", headers=auth_headers(alice_token)).status_code == 200

    erin = app.test_client()
    erin_token = register(erin, "Эрина", "erin_mod")
    assert erin.post(f"/api/invites/{token}/join", headers=auth_headers(erin_token)).status_code == 404
    revoked = next(item for item in alice.get(f"/api/chats/{chat_id}/moderation").get_json()["invites"] if item["token"] == token)
    assert revoked["revoked_at"]


def test_forward_missed_call_and_mutually_visible_user_block(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    alice = app.test_client()
    bob = app.test_client()
    alice_token = alice.post('/api/auth/register', json={
        'display_name': 'Алиса', 'username': 'alice_block', 'password': 'strong-pass',
    }).get_json()['csrf_token']
    bob_token = bob.post('/api/auth/register', json={
        'display_name': 'Боб', 'username': 'bob_block', 'password': 'strong-pass',
    }).get_json()['csrf_token']
    created = alice.post('/api/chats', headers=auth_headers(alice_token), json={
        'kind': 'direct', 'usernames': ['bob_block'],
    })
    chat_id = created.get_json()['chat']['id']
    bob_id = created.get_json()['chat']['peer_user_id']

    source = alice.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(alice_token), json={
        'body': 'Перешли меня', 'client_id': 'forward-source',
    }).get_json()['message']
    forwarded = alice.post(f'/api/messages/{source["id"]}/forward', headers=auth_headers(alice_token), json={
        'chat_id': chat_id, 'client_id': 'forward-copy',
    })
    assert forwarded.status_code == 201
    assert forwarded.get_json()['message']['forward']['sender'] == 'Алиса'

    ringing = alice.post(f'/api/chats/{chat_id}/calls', headers=auth_headers(alice_token), json={'mode': 'audio'})
    call_id = ringing.get_json()['call']['id']
    declined = bob.patch(f'/api/calls/{call_id}', headers=auth_headers(bob_token), json={'status': 'declined'})
    assert declined.status_code == 200
    thread = bob.get(f'/api/chats/{chat_id}/messages').get_json()['messages']
    assert any(message['kind'] == 'system' and message['body'].startswith('__TAKT_CALL__:missed:') for message in thread)

    blocked = alice.put(f'/api/users/{bob_id}/block', headers=auth_headers(alice_token))
    assert blocked.status_code == 200
    assert blocked.get_json()['blocked_by_me'] is True
    alice_chat = next(chat for chat in alice.get('/api/state').get_json()['chats'] if chat['id'] == chat_id)
    bob_chat = next(chat for chat in bob.get('/api/state').get_json()['chats'] if chat['id'] == chat_id)
    assert alice_chat['blocked_by_me'] is True and alice_chat['blocked_me'] is False
    assert bob_chat['blocked_me'] is True and bob_chat['blocked_by_me'] is False
    assert alice_chat['last_message'] == 'Вы заблокировали пользователя'
    assert bob_chat['last_message'] == 'Пользователь заблокировал вас'
    assert alice.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(alice_token), json={'body': 'Нельзя'}).status_code == 409
    assert bob.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(bob_token), json={'body': 'Тоже нельзя'}).status_code == 409
    assert alice.post(f'/api/chats/{chat_id}/calls', headers=auth_headers(alice_token), json={'mode': 'audio'}).status_code == 409
    assert any(message['body'].startswith('__TAKT_BLOCK__:') for message in bob.get(f'/api/chats/{chat_id}/messages').get_json()['messages'])

    unblocked = alice.delete(f'/api/users/{bob_id}/block', headers=auth_headers(alice_token))
    assert unblocked.status_code == 200
    assert unblocked.get_json()['blocked_by_me'] is False
    assert bob.post(f'/api/chats/{chat_id}/messages', headers=auth_headers(bob_token), json={'body': 'Снова можно'}).status_code == 201


def test_transcripts_summaries_semantic_search_and_call_signaling(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    token = demo_login(alexey)
    headers = auth_headers(token)

    voice = alexey.post(
        "/api/chats/1/attachments",
        headers=headers,
        data={"kind": "voice", "transcript": "Нужно подтвердить встречу в четверг", "file": (io.BytesIO(b"voice"), "voice.webm")},
        content_type="multipart/form-data",
    )
    assert voice.status_code == 201
    assert voice.get_json()["message"]["transcript"] == "Нужно подтвердить встречу в четверг"

    summary = alexey.get("/api/chats/1/summary").get_json()
    assert summary["method"] == "extractive"
    assert any(item["message_id"] == voice.get_json()["message"]["id"] for item in summary["actions"])
    assert alexey.get("/api/search?q=расход").get_json()["results"][0]["chat_title"] == "Антон"

    call = alexey.post("/api/chats/1/calls", headers=headers, json={"mode": "video"})
    assert call.status_code == 201
    call_id = call.get_json()["call"]["id"]
    sent_signal = alexey.post(f"/api/calls/{call_id}/signals", headers=headers, json={"type": "offer", "description": {"type": "offer", "sdp": "test"}})
    assert sent_signal.status_code == 201

    anton = app.test_client()
    anton_token = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"}).get_json()["csrf_token"]
    signals = anton.get(f"/api/calls/{call_id}/signals?after=0").get_json()["signals"]
    assert signals[0]["payload"]["type"] == "offer"
    assert anton.patch(f"/api/calls/{call_id}", headers=auth_headers(anton_token), json={"status": "active"}).status_code == 200


@pytest.mark.parametrize("terminal", ["ended", "declined"])
def test_terminal_call_cannot_be_reactivated_or_signaled(tmp_path, terminal):
    app = make_test_app(tmp_path)
    caller, receiver = app.test_client(), app.test_client()
    caller_headers = auth_headers(demo_login(caller))
    token = receiver.post('/api/auth/login', json={'username': 'anton', 'password': 'demo12345'}).get_json()['csrf_token']
    receiver_headers = auth_headers(token)
    call_id = caller.post('/api/chats/1/calls', headers=caller_headers, json={'mode': 'audio'}).get_json()['call']['id']
    assert receiver.patch(f'/api/calls/{call_id}', headers=receiver_headers, json={'status': terminal}).status_code == 200
    original = caller.get(f'/api/calls/{call_id}').get_json()['call']
    late = receiver.patch(f'/api/calls/{call_id}', headers=receiver_headers, json={'status': 'active'})
    assert late.status_code == 409
    assert caller.post(f'/api/calls/{call_id}/signals', headers=caller_headers, json={'type': 'offer'}).status_code == 409
    repeated = caller.patch(f'/api/calls/{call_id}', headers=caller_headers, json={'status': 'ended'})
    assert repeated.status_code == 200
    assert repeated.get_json()['status'] == terminal
    after = caller.get(f'/api/calls/{call_id}').get_json()['call']
    assert (after['status'], after['ended_at']) == (terminal, original['ended_at'])
    with sqlite3.connect(app.config['DATABASE']) as db:
        assert db.execute('SELECT COUNT(*) FROM messages WHERE client_id = ?', (f'call-{call_id}',)).fetchone()[0] == 1

def test_read_sync_only_reaches_capable_devices_of_the_reader(tmp_path, monkeypatch):
    sent, scheduled = [], []
    monkeypatch.setattr(app_module, 'fcm_configured', lambda config: True)
    class UnregisteredError(Exception):
        pass
    def send(config, token, payload):
        sent.append((token, payload))
        if token.startswith('fcm:stale'):
            raise UnregisteredError()
    monkeypatch.setattr(app_module, 'send_fcm_push', send)
    monkeypatch.setattr(app_module, 'schedule_notification_read_sync', lambda config, *args: scheduled.append(args))
    application = make_test_app(tmp_path)
    client = application.test_client()
    csrf = demo_login(client)
    state = client.get('/api/state').get_json()
    user_id = state['current_user']['id']
    chat_id = next(chat['id'] for chat in state['chats'] if not chat.get('saved'))
    for label, capable in [('legacy', False), ('modern', True), ('stale', True)]:
        device_client = application.test_client()
        device_csrf = demo_login(device_client, label + "0"*24)
        result = device_client.put('/api/push/native', headers=auth_headers(device_csrf) | {'X-Takt-Device-Id': label + '0'*24},
                            json={'token': 'fcm:' + label + 'A'*64, 'read_sync': capable})
        assert result.status_code == 200
    with application.app_context():
        db = app_module.get_db()
        other_id = db.execute('SELECT id FROM users WHERE id != ? LIMIT 1', (user_id,)).fetchone()[0]
        db.execute("INSERT INTO native_push_subscriptions (user_id,device_id,platform,token,refresh_secret_hash,read_sync,created_at,last_used_at) VALUES (?,?,'android',?,?,1,?,?)",
                   (other_id, 'otherdevice'+'0'*20, 'fcm:other'+'B'*64, 'fixture', app_module.utc_now(), app_module.utc_now()))
        db.execute('DELETE FROM chat_read_state WHERE user_id = ? AND chat_id = ?', (user_id,chat_id))
        count = db.execute('SELECT COUNT(*) FROM messages WHERE chat_id=?',(chat_id,)).fetchone()[0]
        db.commit()
    response = client.get(f'/api/chats/{chat_id}/messages?read=1', headers=read_headers(client))
    assert response.status_code == 200
    assert len(scheduled) == 1
    client.get(f'/api/chats/{chat_id}/messages?read=1', headers=read_headers(client))
    assert len(scheduled) == 1
    app_module.deliver_notification_read_sync(application.config, *scheduled[0])
    assert {item[0] for item in sent} == {'fcm:modern'+'A'*64, 'fcm:stale'+'A'*64}
    assert all(payload['type'] == 'read_sync' and payload['user_id'] == user_id for _, payload in sent)
    assert all('badge_count' not in payload for _, payload in sent)
    with application.app_context():
        assert app_module.get_db().execute('SELECT COUNT(*) FROM messages WHERE chat_id=?',(chat_id,)).fetchone()[0] == count
        assert app_module.get_db().execute("SELECT COUNT(*) FROM native_push_subscriptions WHERE token LIKE 'fcm:stale%'").fetchone()[0] == 0


def test_read_sync_never_holds_sqlite_write_lock_during_fcm_io(tmp_path, monkeypatch):
    application = make_test_app(tmp_path)
    database = application.config["DATABASE"]
    with application.app_context():
        db = app_module.get_db()
        user_id = int(db.execute("SELECT id FROM users ORDER BY id LIMIT 1").fetchone()[0])
        chat_id = int(db.execute("SELECT chat_id FROM chat_members WHERE user_id = ? LIMIT 1", (user_id,)).fetchone()[0])
        for index in range(2):
            db.execute(
                """
                INSERT INTO native_push_subscriptions
                  (user_id, device_id, platform, token, refresh_secret_hash, read_sync, created_at, last_used_at)
                VALUES (?, ?, 'android', ?, 'fixture', 1, ?, ?)
                """,
                (user_id, f"read-device-{index}", f"fcm:read-{index}-" + "A" * 64,
                 app_module.utc_now(), app_module.utc_now()),
            )
        db.commit()

    second_provider_call = threading.Event()
    release_provider = threading.Event()
    calls = []
    errors = []

    def stalled_fcm(_config, _token, _payload):
        calls.append(_token)
        if len(calls) == 1:
            raise RuntimeError("provider unavailable")
        second_provider_call.set()
        assert release_provider.wait(5)

    def deliver():
        try:
            app_module.deliver_notification_read_sync(application.config, user_id, chat_id, 1)
        except Exception as error:
            errors.append(error)

    monkeypatch.setattr(app_module, "send_fcm_push", stalled_fcm)
    worker = threading.Thread(target=deliver)
    worker.start()
    try:
        assert second_provider_call.wait(2)
        with sqlite3.connect(database, timeout=0.25) as concurrent:
            concurrent.execute("UPDATE users SET last_seen = ? WHERE id = ?", (app_module.utc_now(), user_id))
    finally:
        release_provider.set()
        worker.join(5)
    assert not worker.is_alive()
    assert errors == []


def test_quick_reactions_are_reversible_including_the_bin_emoji(tmp_path):
    client = make_test_app(tmp_path).test_client()
    headers = auth_headers(demo_login(client))
    path = "/api/messages/1/reactions"
    for emoji in ["❤️", "👎", "👍", "🌚", "🔥", "🥰", "👏", "😂", "😮", "😢", "🙏", "🎯", "🙌", "🤝", "🗑️"]:
        added = client.put(path, headers=headers, json={"emoji": emoji, "active": True})
        assert added.status_code == 200, emoji
        assert added.json["message"]["reactions"][0]["emoji"] == emoji
        assert added.json["message"]["reactions"][0]["mine"]
        removed = client.put(path, headers=headers, json={"emoji": emoji, "active": False})
        assert removed.json["message"]["reactions"] == []
        assert not removed.json["message"]["deleted"]
    assert client.put(path, headers=headers, json={"emoji": "not-a-reaction"}).status_code == 400
    assert client.put(path, headers=headers, json={"emoji": "👎👎"}).status_code == 400
