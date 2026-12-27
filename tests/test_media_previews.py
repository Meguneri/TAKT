import io
import importlib.util
import os
import shutil
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import pytest
from PIL import Image
import takt_attachment_routes
from test_app import make_test_app, demo_login, auth_headers


@pytest.mark.parametrize('gevent_mode', [False, True], ids=['bounded-native-pool', 'gevent-pool'])
def test_cold_preview_burst_never_submits_while_holding_prune_lock(gevent_mode):
    if gevent_mode and importlib.util.find_spec('gevent') is None:
        pytest.skip('gevent is not installed on this platform')
    import sys
    script = r'''
import sys, time
mode = sys.argv[1]
if mode == 'gevent':
    from gevent import monkey
    monkey.patch_all()
    native_sleep = monkey.get_original('time', 'sleep')
    native_lock = monkey.get_original('_thread', 'allocate_lock')
    native_thread = monkey.get_original('_thread', 'start_new_thread')
else:
    native_sleep = time.sleep
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
from PIL import Image
import takt_media

class BoundedExecutor:
    def __init__(self):
        self.pool = ThreadPoolExecutor(max_workers=2)
        self.slots = threading.BoundedSemaphore(3)
    def submit(self, operation, *args):
        assert takt_media._lock.acquire(blocking=False), 'submit held the lock needed by worker pruning'
        takt_media._lock.release()
        assert self.slots.acquire(timeout=3), 'bounded submit deadlocked against worker completion'
        future = self.pool.submit(operation, *args)
        future.add_done_callback(lambda done: self.slots.release())
        return future

original = takt_media._generate
if mode == 'gevent':
    # A native latch keeps both real workers occupied until prewarming returns.
    # The watchdog releases a broken synchronous-submit path so it fails with a
    # useful assertion rather than hanging the subprocess. Cold imports, disk
    # metadata and Windows thread startup do not stand in for queue backpressure.
    generation_release = native_lock()
    generation_release.acquire()
    release_state = native_lock()
    released = False
    prewarm_blocked = False
    def release_generation(watchdog=False):
        global released, prewarm_blocked
        with release_state:
            if not released:
                released = True
                prewarm_blocked = watchdog
                generation_release.release()
            return not prewarm_blocked
    def release_watchdog():
        if generation_release.acquire(timeout=2):
            generation_release.release()
        else:
            release_generation(watchdog=True)
def delayed(*args):
    if mode == 'gevent':
        with generation_release:
            pass
    else:
        native_sleep(.2)
    return original(*args)
takt_media._generate = delayed
if mode != 'gevent':
    takt_media._pool = BoundedExecutor()
with TemporaryDirectory(prefix='takt-preview-regression-') as directory:
    uploads = Path(directory) / 'uploads'
    uploads.mkdir()
    sources = [uploads / (str(index) + '.jpg') for index in range(4)]
    for source in sources:
        Image.new('RGB', (64, 48), 'blue').save(source, 'JPEG')
    if mode == 'gevent':
        import gevent
        native_thread(release_watchdog, ())
        for source in sources:
            takt_media.warm_attachment_previews(source, 'image/jpeg')
        nonblocking = release_generation()
        jobs = [gevent.spawn(takt_media.attachment_preview, source, 'image/jpeg', 'display') for source in sources]
        gevent.joinall(jobs, timeout=3, raise_error=True)
        assert all(job.ready() and job.value for job in jobs), 'cold previews failed to finish'
        assert nonblocking, 'prewarming waited for the bounded pool before releasing preview generation'
    else:
        futures = [takt_media._preview_future(source, 'image/jpeg')[1] for source in sources]
        for future in futures:
            future.result(timeout=3)
    assert not takt_media._jobs, 'completed reservations were retained'
    for source in sources:
        for variant in ('thumb', 'display'):
            target = takt_media.preview_directory(source) / (variant + '.webp')
            with Image.open(target) as preview:
                assert preview.format == 'WEBP'
    assert not takt_media._lock.locked()
    if mode == 'gevent':
        # A gevent Future callback runs on the Hub. Forwarding must move to an
        # ordinary greenlet before completion cleanup can acquire this lock.
        completion = takt_media._schedule_job('contended-completion', native_sleep, .05)
        with takt_media._lock:
            gevent.sleep(.2)
        completion.result(timeout=1)
        gevent.sleep(.05)
        assert 'contended-completion' not in takt_media._jobs, 'Hub callback could not clean a contended reservation'
if mode != 'gevent':
    takt_media._pool.pool.shutdown()
print('cold preview burst passed')
'''
    result = subprocess.run([sys.executable, '-c', script, 'gevent' if gevent_mode else 'native'],
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, timeout=8,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == 'cold preview burst passed'


def test_pending_preview_reservations_deduplicate_and_keep_eight_job_limit(tmp_path, monkeypatch):
    import takt_media
    release = threading.Event()
    monkeypatch.setattr(takt_media, '_jobs', {})
    monkeypatch.setattr(takt_media, '_failures', {})
    with ThreadPoolExecutor(max_workers=2) as pool:
        monkeypatch.setattr(takt_media, '_pool', pool)
        def blocked(*args):
            assert release.wait(3)
        monkeypatch.setattr(takt_media, '_generate', blocked)
        sources = []
        for index in range(9):
            source = tmp_path / f'{index}.jpg'
            source.write_bytes(b'generated fixture')
            sources.append(source)
        try:
            futures = [takt_media._preview_future(source, 'image/jpeg')[1] for source in sources[:8]]
            assert takt_media._preview_future(sources[0], 'image/jpeg')[1] is futures[0]
            assert takt_media._preview_future(sources[8], 'image/jpeg')[1] is None
            assert len(takt_media._jobs) == 8
        finally:
            release.set()
        for future in futures:
            future.result(timeout=3)
    assert not takt_media._jobs


def test_uploaded_poster_replaces_completed_generation_before_late_cleanup(tmp_path, monkeypatch):
    from concurrent.futures import Future
    import takt_media
    source = tmp_path / 'uploads' / 'source.jpg'
    source.parent.mkdir()
    Image.new('RGB', (64, 48), 'blue').save(source, 'JPEG')
    directory = takt_media.preview_directory(source)
    takt_media._generate(source, 'image/jpeg', directory)
    key = str(directory)
    previous = Future()
    previous.set_result(None)
    monkeypatch.setattr(takt_media, '_jobs', {key: previous})
    monkeypatch.setattr(takt_media, '_failures', {})
    entered, release = threading.Event(), threading.Event()
    normalize = takt_media._normalize_uploaded_preview
    def blocked(*args):
        entered.set()
        assert release.wait(3)
        return normalize(*args)
    monkeypatch.setattr(takt_media, '_normalize_uploaded_preview', blocked)
    poster = io.BytesIO()
    Image.new('RGB', (64, 48), 'red').save(poster, 'PNG')
    with ThreadPoolExecutor(max_workers=2) as pool, ThreadPoolExecutor(max_workers=1) as callers:
        monkeypatch.setattr(takt_media, '_pool', pool)
        result = callers.submit(takt_media.store_uploaded_preview, source, poster.getvalue())
        try:
            assert entered.wait(2)
            reserved = takt_media._jobs[key]
            assert reserved is not previous
            takt_media._completed(key, previous)
            assert takt_media._jobs[key] is reserved
        finally:
            release.set()
        assert result.result(timeout=3) is True
    with Image.open(directory / 'display.webp') as preview:
        red, green, blue = preview.convert('RGB').getpixel((0, 0))
        assert red > 200 and green < 30 and blue < 30
    assert not takt_media._jobs


def test_decoder_on_http_hub_uses_cooperative_subprocess_without_waiting_on_its_own_queue(monkeypatch):
    import sys
    from types import SimpleNamespace
    import takt_media
    hub = object()
    monkeypatch.setattr(takt_media, '_subprocess_hub', hub)
    monkeypatch.setitem(sys.modules, 'gevent', SimpleNamespace(get_hub=lambda: hub, spawn=lambda *_: pytest.fail('HTTP hub must not enqueue its own decoder')))
    completed = subprocess.CompletedProcess(['ffprobe'], 0, stdout=b'{}')
    monkeypatch.setattr(takt_media.subprocess, 'run', lambda *_args, **_kwargs: completed)
    assert takt_media._run_video_decoder(['ffprobe'], timeout=3) is completed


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


def test_cache_pruning_preserves_active_conversion_and_its_poster(tmp_path, monkeypatch):
    import takt_media
    active = tmp_path / 'media-previews' / 'active'
    idle = tmp_path / 'media-previews' / 'idle'
    active.mkdir(parents=True)
    idle.mkdir()
    partial = active / 'playback.random.next.mp4'
    poster = active / 'display.webp'
    stale = idle / 'display.webp'
    for path in [partial, poster, stale]:
        path.write_bytes(b'cached')
        os.utime(path, (10 if path.parent == active else 20,) * 2)
    monkeypatch.setattr(takt_media, '_jobs', {})
    monkeypatch.setattr(takt_media, '_playback_jobs', {str(active / 'playback.mp4'): object()})
    monkeypatch.setattr(takt_media, 'MAX_CACHED_PREVIEW_FILES', 1)
    takt_media._prune(active.parent, force=True)
    assert partial.read_bytes() == poster.read_bytes() == b'cached'
    assert not stale.exists()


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
    for variant, limit in [('display', 1280), ('thumb', 160)]:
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


def test_queued_video_conversions_do_not_block_new_image_or_video_posters(tmp_path, monkeypatch):
    import takt_media
    release = threading.Event()
    started = [threading.Event(), threading.Event()]
    source = tmp_path / 'uploads' / 'photo.png'
    source.parent.mkdir()
    Image.new('RGB', (64, 48), 'blue').save(source)
    original_image = source.read_bytes()
    videos = []
    for index in range(9):
        video = source.with_name(f'video-{index}.mp4')
        video.write_bytes(b'original video')
        videos.append(video)

    def encode(video, content_type, directory, compat=False):
        index = videos.index(video)
        if index < 2:
            started[index].set()
        assert release.wait(10), 'Test did not release playback workers'
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'playback.mp4').write_bytes(b'converted video')

    def preview(video, content_type, directory):
        # Both real image decoding and the poster output must remain available
        # while all playback slots and all playback queue entries are occupied.
        with Image.open(source) as image:
            takt_media._write_previews(image, directory)

    monkeypatch.setattr(takt_media, '_generate_video_playback', encode)
    monkeypatch.setattr(takt_media, '_generate', preview)
    monkeypatch.setattr(takt_media, '_jobs', {})
    monkeypatch.setattr(takt_media, '_playback_jobs', {}, raising=False)
    with ThreadPoolExecutor(max_workers=2) as preview_pool, ThreadPoolExecutor(max_workers=2) as playback_pool:
        monkeypatch.setattr(takt_media, '_pool', preview_pool)
        monkeypatch.setattr(takt_media, '_playback_pool', playback_pool, raising=False)
        try:
            jobs = [takt_media._video_playback_future(video, 'video/mp4')[1] for video in videos[:8]]
            assert all(job is not None for job in jobs)
            assert all(event.wait(1) for event in started)
            assert takt_media._video_playback_future(videos[-1], 'video/mp4')[1] is None
            for visual, content_type in [(source, 'image/png'), (videos[0], 'video/mp4')]:
                directory, future = takt_media._preview_future(visual, content_type)
                assert future is not None, 'Playback queue must not consume poster admission slots'
                future.result(timeout=2)
                assert (directory / 'thumb.webp').is_file()
                assert (directory / 'display.webp').is_file()
            assert source.read_bytes() == original_image
            assert all(video.read_bytes() == b'original video' for video in videos)
        finally:
            release.set()
            for job in jobs:
                job.result(timeout=5)


def test_uploaded_video_poster_is_used_without_decoding_original(tmp_path, monkeypatch):
    monkeypatch.setattr(takt_attachment_routes, 'warm_video_playback', lambda *_: None)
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


@pytest.mark.parametrize('clip, expected', [('fade-in', 'orange'), ('black', 'black'), ('very-short', 'orange')])
def test_video_poster_skips_black_intro_without_losing_black_or_short_clips(tmp_path, monkeypatch, clip, expected):
    import takt_media
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        ffmpeg = pytest.importorskip('imageio_ffmpeg').get_ffmpeg_exe()
    monkeypatch.setattr(takt_media.shutil, 'which', lambda name: ffmpeg if name == 'ffmpeg' else None)
    source = tmp_path / 'uploads' / f'{clip}.mp4'
    source.parent.mkdir()
    command = [ffmpeg, '-v', 'error', '-f', 'lavfi']
    if clip == 'fade-in':
        command += ['-i', 'color=c=black:s=320x180:r=10:d=0.3', '-f', 'lavfi',
                    '-i', 'color=c=orange:s=320x180:r=10:d=0.8',
                    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0']
    else:
        command += ['-i', f'color=c={expected}:s=320x180:r=100:d={"0.01" if clip == "very-short" else "1"}']
    command += ['-c:v', 'mpeg4', str(source)]
    subprocess.run(command, check=True, capture_output=True,
                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    original = source.read_bytes()
    display = takt_media.attachment_preview(source, 'video/mp4', 'display')
    assert display is not None, 'Even a one-frame video must retain its poster'
    with Image.open(display) as poster:
        red, green, blue = poster.convert('RGB').getpixel((poster.width // 2, poster.height // 2))
        if expected == 'orange':
            assert red > 200 and green > 100 and blue < 30, 'The poster must show content after the black intro'
        else:
            assert max(red, green, blue) < 15
    assert source.read_bytes() == original


def test_failed_black_poster_retry_keeps_first_frame_and_deadline(tmp_path, monkeypatch):
    import takt_media
    source = tmp_path / 'uploads' / 'black-intro.mp4'
    source.parent.mkdir()
    source.write_bytes(b'original')
    black = io.BytesIO()
    Image.new('RGB', (320, 180), 'black').save(black, format='PNG')
    attempts = []
    monkeypatch.setattr(takt_media.shutil, 'which', lambda _: '/ffmpeg')

    def decode(command, timeout=8):
        attempts.append((command, timeout))
        if len(attempts) == 2:
            raise subprocess.TimeoutExpired(command, timeout)
        return subprocess.CompletedProcess(command, 0, stdout=black.getvalue())

    monkeypatch.setattr(takt_media, '_run_video_decoder', decode)
    display = takt_media.attachment_preview(source, 'video/mp4', 'display')
    assert display is not None
    assert len(attempts) == 2
    assert 0 < attempts[1][1] <= 2
    for command, timeout in attempts:
        assert 0 < timeout <= 8
        assert command[command.index('-filter_threads') + 1] == '1'
        assert command[command.index('-threads:v') + 1] == '1'
    with Image.open(display) as poster:
        assert max(poster.convert('RGB').getpixel((0, 0))) < 15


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
    for command in commands:
        # An input-side -threads does not constrain libx264's output workers.
        assert command.index('-threads:v') > command.index('-i')
        assert command[command.index('-threads:v') + 1] == '2'
        assert command[command.index('-filter_threads') + 1] == '1'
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
    monkeypatch.setattr(takt_attachment_routes, 'warm_video_playback', lambda *_: None)
    monkeypatch.setattr(takt_attachment_routes, 'warm_attachment_previews', lambda *_: None)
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
    assert status.get_json()['retry_after_ms'] == 250
    assert status.get_json()['retry_after'] == 3
    assert status.headers['Cache-Control'] == 'no-store'
    assert client.get(url + '?playback=compat&playback_ready=1').status_code == 503
    assert client.get(url + '?download=1&playback=compat').data == raw
    anonymous = app.test_client()
    assert anonymous.get(url + '?playback=compat&playback_status=1').status_code == 401
    target.write_bytes(b'ready-video')
    assert client.get(url + '?playback=compat&playback_status=1').get_json()['state'] == 'ready'
    response = client.get(url + '?playback=compat', headers={'Range': 'bytes=0-4'})
    assert response.status_code == 206 and response.data == b'ready'
    assert client.get(url + '?playback=full&playback_status=1').get_json()['state'] == 'ready'
    response = client.get(url + '?playback=full&playback_ready=1', headers={'Range': 'bytes=0-4'})
    assert response.status_code == 206 and response.data == b'ready'
    assert client.get(url + '?download=1&playback=full').data == raw
    assert anonymous.get(url + '?playback=full&playback_status=1').status_code == 401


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


@pytest.mark.parametrize('codec,extension', [('libx264', 'mp4'), ('mpeg4', 'avi')])
def test_full_resolution_android_playback_keeps_dimensions_and_faststart_without_touching_source(tmp_path, codec, extension):
    import takt_media
    ffmpeg, probe = shutil.which('ffmpeg'), shutil.which('ffprobe')
    if not ffmpeg or not probe:
        pytest.skip('real video toolchain unavailable')
    source = tmp_path / f'full-source.{extension}'
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=1280x800:rate=12',
                    '-t', '0.4', '-c:v', codec, '-pix_fmt', 'yuv420p', str(source)], check=True, capture_output=True)
    original = source.read_bytes()
    directory = takt_media.preview_directory(source)
    takt_media._generate_video_playback(source, 'video/mp4', directory, full=True)
    playback = directory / 'playback-full.mp4'
    metadata = takt_media.video_metadata(playback)
    assert (metadata['width'], metadata['height']) == (1280, 800)
    assert metadata['remux'] is True
    raw = playback.read_bytes()
    assert raw.index(b'moov') < raw.index(b'mdat'), 'metadata must precede streaming data'
    assert source.read_bytes() == original
    if codec == 'libx264':
        def stream_hash(path):
            return subprocess.run([ffmpeg, '-v', 'error', '-i', str(path), '-map', '0:v:0',
                                   '-c', 'copy', '-f', 'md5', '-'], check=True, capture_output=True).stdout
        assert stream_hash(source) == stream_hash(playback), 'supported source should be remuxed, not recompressed'
    assert [item['height'] for item in takt_media.video_playback_options(source)] == [800, 720, 450]


@pytest.mark.parametrize('width,height', [(320, 180), (180, 320)])
def test_authorized_video_timeline_reuses_real_frames_of_small_rendition(tmp_path, monkeypatch, width, height):
    import takt_media
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg or not shutil.which('ffprobe'):
        pytest.skip('real video toolchain unavailable')
    clip = tmp_path / 'sample.mp4'
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', f'testsrc2=size={width}x{height}:rate=12',
                    '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(clip)], check=True, capture_output=True)
    raw = clip.read_bytes()
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    monkeypatch.setattr(takt_attachment_routes, 'warm_video_playback', lambda *_: None)
    monkeypatch.setattr(takt_attachment_routes, 'warm_attachment_previews', lambda *_: None)
    sent = client.post('/api/chats/1/attachments', headers=auth_headers(token),
                       data={'file': (io.BytesIO(raw), 'clip.mp4', 'video/mp4')})
    assert sent.status_code == 201
    url = sent.get_json()['message']['attachment']['url']
    frames = url + '?preview=timeline'
    assert app.test_client().get(frames).status_code == 401
    assert not client.get(url + '?playback_options=1').get_json()['qualities'][0].get('timeline')
    assert client.get(frames).status_code == 503
    source = next(path for path in Path(app.config['UPLOAD_FOLDER']).iterdir() if path.is_file() and path.read_bytes() == raw)
    directory = takt_media.preview_directory(source)
    directory.mkdir(exist_ok=True, parents=True)
    (directory / 'playback.mp4').write_bytes(raw)
    assert client.get(url + '?playback_options=1').get_json()['qualities'][0]['timeline'] == '4x3'
    response = client.get(frames)
    assert response.status_code == 200 and response.content_type == 'image/webp'
    assert 'private' in response.headers['Cache-Control'] and 'Cookie' in response.headers['Vary']
    with Image.open(io.BytesIO(response.data)) as sheet:
        w, h = sheet.width // 4, sheet.height // 3
        assert max(w,h) <= 224 and abs(w/h - width/height) < .03
        tiles = [sheet.crop((x*w, y*h, (x+1)*w, (y+1)*h)) for y in range(3) for x in range(4)]
        assert all(tile.getbbox() for tile in tiles)
        assert len({tile.tobytes() for tile in tiles}) == 12
    monkeypatch.setattr(takt_media, '_run_video_decoder', lambda *a, **k: pytest.fail('cached frames decoded again'))
    assert client.get(frames).data == response.data
    assert client.get(frames, headers={'If-None-Match': response.headers['ETag']}).status_code == 304
    assert client.get(frames + '&download=1').data == raw
    assert app.test_client().get(frames).status_code == 401
    assert source.read_bytes() == raw
