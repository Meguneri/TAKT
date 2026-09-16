import io
import shutil
import subprocess
import threading
import pytest
from PIL import Image
import app as app_module
from test_app import make_test_app, demo_login, auth_headers


def test_failed_gevent_future_is_removed_and_negatively_cached():
    import takt_media
    class FailedFuture:
        def result(self):
            raise ValueError('invalid media')
        def exception(self):
            raise ValueError('gevent re-raises errors here')
    key = 'failed-gevent-preview-regression'
    future = FailedFuture()
    takt_media._jobs[key] = future
    try:
        takt_media._completed(key, future)
        assert key not in takt_media._jobs
        assert takt_media._failures[key] > takt_media.time.monotonic()
    finally:
        takt_media._jobs.pop(key, None)
        takt_media._failures.pop(key, None)


def test_private_previews_keep_original_and_download_bytes(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    original = io.BytesIO()
    Image.effect_noise((1920, 1080), 80).convert('RGB').save(original, format='PNG')
    raw = original.getvalue()
    sent = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={
        'file': (io.BytesIO(raw), 'original.png'), 'client_id': 'preview-regression', 'width': '1920', 'height': '1080',
    })
    assert sent.status_code == 201
    url = sent.get_json()['message']['attachment']['url']
    for variant, limit in [('display', 960), ('thumb', 96)]:
        response = client.get(url + '?preview=' + variant)
        assert response.status_code == 200
        assert response.mimetype == 'image/webp'
        assert len(response.data) < len(raw) / 4
        with Image.open(io.BytesIO(response.data)) as image:
            assert max(image.size) <= limit
        assert response.headers['Vary'] == 'Cookie'
        assert response.headers['Cache-Control'] == 'private, max-age=86400'
        assert client.get(url + '?preview=' + variant, headers={'If-None-Match': response.headers['ETag']}).status_code == 304
    assert client.get(url).data == raw
    assert client.get(url + '?preview=thumb&download=1').data == raw
    assert client.get(url, headers={'Range': 'bytes=0-31'}).data == raw[:32]
    assert app.test_client().get(url + '?preview=thumb').status_code == 401
    assert client.get(url + '?preview=huge').status_code == 400


def test_upload_prepares_previews_without_waiting_or_repeating_decode(tmp_path, monkeypatch):
    import takt_media
    started, release = threading.Event(), threading.Event()
    calls = []
    generate = takt_media._generate
    def blocked(source, kind, directory):
        calls.append(source)
        started.set()
        assert release.wait(5), 'Upload waited for preview generation'
        generate(source, kind, directory)
    monkeypatch.setattr(takt_media, '_generate', blocked)
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    raw = io.BytesIO()
    Image.new('RGB', (800, 600), 'blue').save(raw, format='PNG')
    try:
        sent = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={
            'file': (io.BytesIO(raw.getvalue()), 'photo.png'), 'client_id': 'prewarm-image',
        })
        assert sent.status_code == 201
        assert started.wait(1), 'Upload did not start preview preparation'
    finally:
        release.set()
    url = sent.get_json()['message']['attachment']['url']
    assert client.get(url + '?preview=thumb').status_code == 200
    assert client.get(url + '?preview=display').status_code == 200
    assert len(calls) == 1
    assert client.get(url).data == raw.getvalue()


def test_uploaded_video_poster_is_used_without_decoding_original(tmp_path, monkeypatch):
    monkeypatch.setattr(app_module, 'warm_video_playback', lambda *_: None)
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    poster = io.BytesIO()
    Image.new('RGB', (640, 360), 'red').save(poster, format='PNG')
    sent = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={
        'file': (io.BytesIO(b'original-video'), 'movie.mp4', 'video/mp4'),
        'preview': (io.BytesIO(poster.getvalue()), 'poster.png', 'image/png'),
    })
    assert sent.status_code == 201
    url = sent.get_json()['message']['attachment']['url']
    response = client.get(url + '?preview=display')
    assert response.status_code == 200
    assert client.get(url).data == b'original-video'
    assert client.get(url + '?preview=thumb').status_code == 200


def test_legacy_video_poster_is_generated_once_and_original_is_preserved(tmp_path, monkeypatch):
    import takt_media
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        ffmpeg = pytest.importorskip('imageio_ffmpeg').get_ffmpeg_exe()
        monkeypatch.setattr(takt_media.shutil, 'which', lambda name: ffmpeg if name == 'ffmpeg' else None)
    source = tmp_path / 'uploads' / 'movie.mp4'
    source.parent.mkdir()
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10',
                    '-t', '1', '-c:v', 'mpeg4', str(source)], check=True, capture_output=True,
                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    original = source.read_bytes()
    display = takt_media.attachment_preview(source, 'video/mp4', 'display')
    assert display is not None
    assert display.stat().st_size < len(original)
    timestamp = display.stat().st_mtime_ns
    assert takt_media.attachment_preview(source, 'video/mp4', 'thumb') is not None
    assert display.stat().st_mtime_ns == timestamp
    assert source.read_bytes() == original


def test_every_video_is_served_as_browser_compatible_mp4_without_rewriting_original(tmp_path, monkeypatch):
    import takt_media
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        ffmpeg = pytest.importorskip('imageio_ffmpeg').get_ffmpeg_exe()
    monkeypatch.setattr(takt_media.shutil, 'which', lambda name: ffmpeg if name == 'ffmpeg' else None)
    source = tmp_path / 'source.avi'
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=321x181:rate=12',
                    '-t', '1', '-c:v', 'mpeg4', str(source)], check=True, capture_output=True,
                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    original = source.read_bytes()
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    sent = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={
        'file': (io.BytesIO(original), 'camera-export.avi', 'application/octet-stream'),
    })
    assert sent.status_code == 201
    attachment = sent.get_json()['message']['attachment']
    assert attachment['content_type'] == 'video/x-msvideo'
    playback = client.get(attachment['url'] + '?playback=1')
    assert playback.status_code == 200 and playback.mimetype == 'video/mp4'
    assert playback.data != original and client.get(attachment['url'] + '?download=1').data == original
    converted = tmp_path / 'converted.mp4'
    converted.write_bytes(playback.data)
    probe = subprocess.run([ffmpeg, '-hide_banner', '-i', str(converted), '-f', 'null', '-'],
                           capture_output=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    details = probe.stderr.decode(errors='replace')
    assert probe.returncode == 0 and 'Video: h264' in details and 'yuv420p' in details
    assert client.get(attachment['url'] + '?playback=1', headers={'If-None-Match': playback.headers['ETag']}).status_code == 304
