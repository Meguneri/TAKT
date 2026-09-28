import io
import shutil
import subprocess
import threading
from pathlib import Path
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
    def wait_ready(variant):
        import time
        for _ in range(200):
            status = client.get(attachment['url'] + '?playback=' + variant + '&playback_status=1')
            assert status.status_code == 200
            if status.get_json()['state'] == 'ready':
                return
            time.sleep(.05)
        pytest.fail('Test video did not become ready')
    wait_ready('1')
    playback = client.get(attachment['url'] + '?playback=1')
    assert playback.status_code == 200 and playback.mimetype == 'video/mp4'
    assert playback.data != original and client.get(attachment['url'] + '?download=1').data == original
    converted = tmp_path / 'converted.mp4'
    converted.write_bytes(playback.data)
    probe = subprocess.run([ffmpeg, '-hide_banner', '-i', str(converted), '-f', 'null', '-'],
                           capture_output=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    details = probe.stderr.decode(errors='replace')
    assert probe.returncode == 0 and 'Video: h264' in details and 'yuv420p' in details
    wait_ready('compat')
    compatible = client.get(attachment['url'] + '?playback=compat')
    assert compatible.status_code == 200 and compatible.mimetype == 'video/mp4'
    assert compatible.data != original and compatible.data != playback.data
    converted.write_bytes(compatible.data)
    compat_probe = subprocess.run([ffmpeg, '-hide_banner', '-i', str(converted), '-f', 'null', '-'],
                                  capture_output=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    compat_details = compat_probe.stderr.decode(errors='replace')
    assert compat_probe.returncode == 0 and 'Video: h264' in compat_details and 'Baseline' in compat_details
    assert client.get(attachment['url'] + '?playback=compat', headers={'If-None-Match': compatible.headers['ETag']}).status_code == 304
    assert client.get(attachment['url'] + '?playback=1', headers={'If-None-Match': playback.headers['ETag']}).status_code == 304


def test_old_android_playback_caps_profile_size_and_frame_rate_without_changing_hd(tmp_path, monkeypatch):
    import takt_media
    source = tmp_path / 'uploads' / 'high-frame-rate.mov'
    source.parent.mkdir()
    source.write_bytes(b'original video')
    commands = []
    monkeypatch.setattr(takt_media.shutil, 'which', lambda name: '/usr/bin/ffmpeg' if name == 'ffmpeg' else None)

    def fake_encoder(command, timeout):
        commands.append(command)
        Path(command[-1]).write_bytes(b'encoded video')

    monkeypatch.setattr(takt_media, '_run_video_decoder', fake_encoder)
    directory = takt_media.preview_directory(source)
    takt_media._generate_video_playback(source, 'video/quicktime', directory)
    takt_media._generate_video_playback(source, 'video/quicktime', directory, compat=True)
    normal, compatible = commands
    assert '-profile:v' not in normal and '1280' in normal[normal.index('-vf') + 1]
    assert compatible[compatible.index('-profile:v') + 1] == 'baseline'
    assert compatible[compatible.index('-level:v') + 1] == '3.0'
    assert compatible[compatible.index('-fpsmax') + 1] == '30'
    assert '720' in compatible[compatible.index('-vf') + 1]
    assert compatible[compatible.index('-profile:a') + 1] == 'aac_low'
    assert (directory / 'playback.mp4').read_bytes() == (directory / 'playback-compat.mp4').read_bytes()
    assert source.read_bytes() == b'original video'


def test_playback_status_never_waits_for_conversion_and_preserves_original(tmp_path, monkeypatch):
    import takt_media
    class Pending:
        def result(self, **kwargs):
            pytest.fail('HTTP request waited for encoding')
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    monkeypatch.setattr(app_module, 'warm_video_playback', lambda *_: None)
    monkeypatch.setattr(app_module, 'warm_attachment_previews', lambda *_: None)
    raw = b'isolated-video-fixture'
    sent = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={'file': (io.BytesIO(raw), 'fixture.mp4', 'video/mp4')})
    assert sent.status_code == 201
    url = sent.get_json()['message']['attachment']['url']
    options = client.get(url + '?playback_options=1')
    assert options.status_code == 200 and options.get_json()['qualities'][0]['id'] == 'original'
    assert options.headers['Cache-Control'] == 'no-store'
    assert app.test_client().get(url + '?playback_options=1').status_code == 401
    target = tmp_path / 'ready.mp4'
    monkeypatch.setattr(takt_media, '_video_playback_future', lambda *_: (target, Pending()))
    status = client.get(url + '?playback=compat&playback_status=1')
    assert status.get_json()['state'] == 'preparing'
    assert status.headers['Cache-Control'] == 'no-store'
    assert client.get(url + '?playback=compat&playback_ready=1').status_code == 503
    assert client.get(url + '?download=1&playback=compat').data == raw
    anonymous = app.test_client()
    assert anonymous.get(url + '?playback=compat&playback_status=1').status_code == 401
    target.write_bytes(b'ready-video')
    assert client.get(url + '?playback=compat&playback_status=1').get_json()['state'] == 'ready'
    response = client.get(url + '?playback=compat', headers={'Range': 'bytes=0-4'})
    assert response.status_code == 206 and response.data == b'ready'


def test_playback_failure_and_full_queue_are_distinct(tmp_path, monkeypatch):
    import takt_media
    target = tmp_path / 'pending.mp4'
    monkeypatch.setattr(takt_media, '_video_playback_future', lambda *_: (target, None))
    assert takt_media.video_playback_status(target, 'video/mp4') == 'queued'
    monkeypatch.setitem(takt_media._failures, str(target), takt_media.time.monotonic() + 60)
    assert takt_media.video_playback_status(target, 'video/mp4') == 'failed'


def test_legacy_installed_clients_keep_the_waiting_contract(tmp_path, monkeypatch):
    import takt_media
    target = tmp_path / 'legacy-ready.mp4'
    waits = []
    class LegacyJob:
        def result(self, timeout):
            waits.append(timeout)
            target.write_bytes(b'legacy-playback')
    monkeypatch.setattr(takt_media, '_video_playback_future', lambda *_: (target, LegacyJob()))
    assert takt_media.attachment_playback(target, 'video/mp4') is None
    assert waits == []
    assert takt_media.attachment_playback(target, 'video/mp4', wait=True) == target
    assert waits == [106]


def test_quality_capabilities_keep_cached_renditions_without_a_converter(tmp_path, monkeypatch):
    import takt_media
    source = tmp_path / 'uploads' / 'video.mp4'
    source.parent.mkdir(); source.write_bytes(b'original')
    monkeypatch.setattr(takt_media.shutil, 'which', lambda _: None)
    assert [option['id'] for option in takt_media.video_playback_options(source)] == ['original']
    directory = takt_media.preview_directory(source);directory.mkdir(parents=True)
    (directory / 'playback-compat.mp4').write_bytes(b'cached')
    options = takt_media.video_playback_options(source)
    assert [option['id'] for option in options] == ['original', 'low']
    assert options[1]['state'] == 'ready'
    monkeypatch.setattr(takt_media.shutil, 'which', lambda _: '/ffmpeg')
    options = takt_media.video_playback_options(source)
    assert [option['id'] for option in options] == ['original', 'hd', 'low']
    assert options[1]['state'] == 'preparable'
