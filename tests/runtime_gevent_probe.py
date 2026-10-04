"""Subprocess probe: patch before importing Flask, as Gunicorn's gevent worker does."""
from gevent import monkey
monkey.patch_all()

import json
import os
import sys
import time
import io
import shutil
import subprocess
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen
import gevent
from gevent.pywsgi import WSGIServer

directory = Path(sys.argv[1])
os.environ.update(TAKT_DATABASE=str(directory / 'probe.sqlite3'), TAKT_UPLOAD_FOLDER=str(directory / 'uploads'),
                  TAKT_DEMO_MODE='1', TAKT_PRODUCTION='0', TAKT_COOKIE_SECURE='0')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import app
from PIL import Image
import takt_media

server = WSGIServer(('127.0.0.1', 0), app, log=None)
server.start()
base = f'http://127.0.0.1:{server.server_port}'
# A busy Windows release gate can briefly reset new loopback connections after
# hundreds of browser/server checks. Readiness is bounded but must not hammer
# the freshly started gevent socket and mistake host pressure for starvation.
gevent.sleep(.2)
for startup_attempt in range(80):
    try:
        with urlopen(base + '/api/session', timeout=5) as response:
            assert json.load(response)['authenticated'] is False
        break
    except (ConnectionResetError, URLError):
        if startup_attempt == 79:
            raise
        gevent.sleep(.2)

def request(path):
    with urlopen(Request(base + path, headers={'Cookie': cookie}), timeout=10) as response:
        return json.load(response)

with urlopen(Request(base + '/api/auth/demo', data=b'', method='POST'), timeout=5) as response:
    cookie = response.headers['Set-Cookie'].split(';', 1)[0]
cursor = request('/api/state')['event_cursor']
polls = [gevent.spawn(request, f'/api/events?after={cursor}&wait=1200') for _ in range(40)]
gevent.sleep(.15)
started = time.monotonic()
assert request('/api/state')['current_user']['id'] == 1
elapsed = time.monotonic() - started
assert elapsed < .5, elapsed

source = directory / 'uploads' / 'probe.png'
Image.new('RGB', (1920, 1080), 'blue').save(source)
previews = [gevent.spawn(takt_media.attachment_preview, source, 'image/png', 'display') for _ in range(8)]
gevent.joinall(previews + polls, timeout=6, raise_error=True)
assert all(job.ready() and job.value for job in previews)
assert all(job.ready() and job.value['connected'] for job in polls)
assert not app.extensions['event_wakeups'].waiters
poster = io.BytesIO()
Image.new('RGB', (960, 540), 'red').save(poster, format='PNG')
assert takt_media.store_uploaded_preview(source, poster.getvalue())
ffmpeg = shutil.which('ffmpeg')
ffprobe = shutil.which('ffprobe')
if not ffmpeg:
    try:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        pass
video_state_ms = None
metadata_ms = None
full_playback_verified = False
if ffmpeg:
    video = directory / 'uploads' / 'movie.mp4'
    subprocess.run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10',
                    '-t', '1', '-c:v', 'mpeg4', str(video)], check=True, capture_output=True,
                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    takt_media.shutil.which = lambda name: ffmpeg if name == 'ffmpeg' else ffprobe if name == 'ffprobe' else None
    original = video.read_bytes()
    video_jobs = [gevent.spawn(takt_media.attachment_preview, video, 'video/mp4', 'display') for _ in range(4)]
    gevent.sleep(.01)
    started_video = time.monotonic()
    assert request('/api/state')['current_user']['id'] == 1
    video_state_ms = (time.monotonic() - started_video) * 1000
    assert video_state_ms < 500
    gevent.joinall(video_jobs, timeout=10, raise_error=True)
    assert all(job.ready() and job.value for job in video_jobs)
    assert video.read_bytes() == original
    if ffprobe:
        # Preview workers have set _subprocess_hub. The HTTP greenlet must not
        # wait on a native queue owned by that same loop when probing sizes.
        started_metadata = time.monotonic()
        options = takt_media.video_playback_options(video)
        assert options[0]['width'] == 320 and options[0]['height'] == 180, options
        metadata_ms = (time.monotonic() - started_metadata) * 1000
        assert metadata_ms < 1000
        takt_media._video_playback_future(video, 'video/mp4', full=True)
        deadline = time.monotonic() + 10
        while takt_media.video_playback_status(video, 'video/mp4', full=True) != 'ready':
            assert time.monotonic() < deadline, 'Full playback worker stalled'
            gevent.sleep(.05)
        assert takt_media.video_metadata(takt_media.attachment_playback(video, 'video/mp4', full=True))['height'] == 180
        full_playback_verified = True
from takt_push_delivery import push_delivery_pool
from gevent.event import Event
provider_started = Event()
provider_release = Event()
def slow_provider():
    provider_started.set()
    provider_release.wait(timeout=3)
slow_push = push_delivery_pool.submit(slow_provider)
assert provider_started.wait(timeout=1)
try:
    fast_push = push_delivery_pool.submit(lambda: request('/api/state'))
    assert fast_push.result(timeout=1)['current_user']['id'] == 1
    assert not slow_push.done()
finally:
    provider_release.set()
    slow_push.result(timeout=1)
server.stop()
print(json.dumps({'long_polls': 40, 'state_ms': round(elapsed * 1000, 2), 'coalesced_previews': 8,
                  'video_previews': 4 if ffmpeg else 0, 'video_state_ms': video_state_ms,
                  'metadata_ms': metadata_ms, 'full_playback_verified': full_playback_verified}))
