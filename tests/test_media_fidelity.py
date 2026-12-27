import io
import shutil
import subprocess

import pytest
from PIL import Image
import takt_media
from test_app import auth_headers, demo_login, make_test_app


def test_valid_bounded_webp_poster_is_not_lossily_encoded_twice(tmp_path):
    source = tmp_path / 'uploads' / 'original.png'
    source.parent.mkdir()
    source.write_bytes(b'original bytes are not rewritten')
    buffer = io.BytesIO()
    Image.effect_noise((1280, 720), 30).convert('RGB').save(buffer, 'WEBP', quality=88)
    uploaded = buffer.getvalue()
    assert len(uploaded) < takt_media.MAX_PREVIEW_BYTES
    assert takt_media._normalize_uploaded_preview(source, uploaded)
    directory = takt_media.preview_directory(source)
    assert (directory / 'display.webp').read_bytes() == uploaded
    with Image.open(directory / 'thumb.webp') as thumb:
        assert max(thumb.size) == 160
    assert source.read_bytes() == b'original bytes are not rewritten'


def test_server_generated_preview_keeps_more_detail_but_remains_bounded(tmp_path):
    image = Image.new('RGB', (2560, 1600), '#af70b0')
    takt_media._write_previews(image, tmp_path / 'preview')
    with Image.open(tmp_path / 'preview' / 'display.webp') as display:
        assert display.size == (1280, 800)


@pytest.mark.parametrize("kind", ["album", "voice"])
def test_forward_preserves_media_until_the_last_visible_copy_is_removed(tmp_path, kind):
    if kind == "voice":
        if not shutil.which("ffmpeg"):
            pytest.skip("Requires ffmpeg with Opus support")
        silent = subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
            "-t", "0.35", "-c:a", "libopus", "-f", "webm", "pipe:1"
        ], capture_output=True, check=True, timeout=8).stdout
        files = [("memo.webm", "audio/webm", silent)]
    else:
        still, animation = io.BytesIO(), io.BytesIO()
        photo = Image.new("RGB", (640, 420), "#e42e32")
        photo.save(still, "WEBP", quality=95)
        photo.save(animation, "GIF", save_all=True, loop=0, duration=120,
                   append_images=[Image.new("RGB", photo.size, "#048fee")])
        files = [("photo.webp", "image/webp", still.getvalue()), ("loop.gif", "image/gif", animation.getvalue())]
    application = make_test_app(tmp_path)
    sender, recipient = application.test_client(), application.test_client()
    headers = auth_headers(demo_login(sender))
    registered = recipient.post("/api/auth/register", json={
        "username": "mediaqa", "display_name": "Медиа", "password": "local-test-password",
    })
    assert registered.status_code == 201
    target = sender.post("/api/chats", headers=headers, json={"kind": "direct", "usernames": ["mediaqa"]})
    assert target.status_code == 201
    for index, (name, mime, raw) in enumerate(files):
        form = {"file": (io.BytesIO(raw), name, mime), "client_id": f"media-{index}"}
        if kind == "album":
            form.update(message_client_id="media-album", position=str(index), total="2", spoiler=str(index))
        else:
            form.update(kind="voice", transcript="Тестовая запись")
        sent = sender.post("/api/chats/1/attachments", data=form, headers=headers)
        assert sent.status_code == 201
    original = sent.get_json()["message"]
    urls = [item["url"] for item in original["attachments"]]
    assert len(urls) == len(files)
    assert all(recipient.get(url).status_code == 404 for url in urls)
    path = f"/api/messages/{original['id']}/forward"
    body = {"chat_id": target.get_json()["chat"]["id"], "client_id": "media-forward"}
    result = sender.post(path, headers=headers, json=body)
    assert result.status_code == 201
    forwarded = result.get_json()["message"]
    assert forwarded["attachments"] == original["attachments"]
    assert forwarded.get("transcript") == original.get("transcript")
    assert sender.post(path, headers=headers, json=body).get_json()["message"]["id"] == forwarded["id"]
    assert sender.delete(f"/api/messages/{original['id']}", headers=headers).status_code == 200
    for url, (_, _, raw) in zip(urls, files):
        assert recipient.get(url + "?download=1").data == raw
    if kind == "album":
        with Image.open(io.BytesIO(recipient.get(urls[1]).data)) as gif:
            assert gif.n_frames == 2
    assert sender.delete(f"/api/messages/{forwarded['id']}", headers=headers).status_code == 200
    assert all(recipient.get(url + "?download=1").status_code == 404 for url in urls)
