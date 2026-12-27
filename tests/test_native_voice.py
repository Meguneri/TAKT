"""Ordinary chat compatibility only. Encrypted blobs never go to this converter."""
import io
import json
import shutil
import subprocess
import time

import pytest

import app
import takt_media
from test_app import make_test_app, demo_login, auth_headers


def post_voice(client, token, data, mime):
    response = client.post('/api/chats/1/attachments', headers=auth_headers(token), data={
        'kind': 'voice', 'file': (io.BytesIO(data), 'memo.' + mime.split('/')[1], mime),
    })
    assert response.status_code == 201
    return response.get_json()['message']['attachment']['url']


@pytest.mark.parametrize('container', ['webm', 'ogg'])
def test_apple_audio_on_request_only_preserves_original_and_access(tmp_path, container, monkeypatch):
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        pytest.skip("Requires ffmpeg with Opus support")
    silent = subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
                             'anullsrc=sample_rate=48000:channel_layout=mono', '-t', '0.35',
                             '-c:a', 'libopus', '-f', container, 'pipe:1'], capture_output=True, timeout=8, check=True).stdout
    application = make_test_app(tmp_path)
    client = application.test_client()
    runs = []
    original = takt_media._run_video_decoder

    def track(command, timeout):
        if 'aac' in command:
            runs.append(command)
        return original(command, timeout=timeout)

    monkeypatch.setattr(takt_media, '_run_video_decoder', track)
    url = post_voice(client, demo_login(client), silent, 'audio/' + container)
    assert client.get(url).data == silent and not runs
    status = url + '?playback=audio&playback_status=1'
    play = url + '?playback=audio&playback_ready=1'
    assert application.test_client().get(status).status_code == 401
    assert not runs
    for _ in range(60):
        result = client.get(status)
        assert result.status_code == 200 and result.is_json
        if result.json['state'] == 'ready':
            break
        assert result.json['state'] in ('queued', 'preparing')
        time.sleep(.08)
    output = client.get(play)
    assert output.status_code == 200 and output.mimetype == 'audio/mp4'
    assert output.headers['X-Content-Type-Options'] == 'nosniff'
    assert 'private' in output.headers['Cache-Control']
    streams = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-print_format', 'json', '-show_streams', 'pipe:0'],
                                       input=output.data, capture_output=True, timeout=8, check=True).stdout)['streams']
    assert [track['codec_name'] for track in streams] == ['aac']
    assert .30 < float(streams[0]['duration']) < .43
    assert client.get(play).data == output.data
    assert client.get(play + '&download=1').data == silent
    assert len(runs) == 1
    with application.app_context():
        db = app.get_db()
        db.execute("UPDATE chat_members SET trashed_at='2026-12-20' WHERE chat_id=1 AND user_id=1")
        db.commit()
    for route in (status, play, url):
        assert client.get(route).status_code == 404


@pytest.mark.parametrize('mime', ['audio/ogg', 'audio/webm', 'text/plain', 'audio/mp4'])
def test_audio_unsupported_or_mislabelled_never_queued(tmp_path, mime, monkeypatch):
    client = make_test_app(tmp_path).test_client()
    data = b"This is a text document"
    url = post_voice(client, demo_login(client), data, mime)
    monkeypatch.setattr(takt_media, '_schedule_job', lambda *_a, **_kw: pytest.fail("unsafe conversion attempted"))
    assert client.get(url + '?playback=audio&playback_status=1').status_code == 415
    assert client.get(url + '?playback=audio').status_code == 415
    assert client.get(url + '?playback=audio&download=1').data == data

