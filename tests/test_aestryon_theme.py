import base64
import json
from io import BytesIO
from PIL import Image
import pytest

import takt_aestryon as theme


def art(width, height, *, source="safebooru", host="safebooru.org", rating="general"):
    return {
        "source": source, "rating": rating, "width": width, "height": height,
        "image": f"https://{host}/sample.jpg", "original": f"https://{host}/original.png",
    }


def test_only_explicitly_safe_approved_raster_art_matches_the_layout():
    wide = {**art(3840, 2160), "source_post_url": "https://safebooru.org/index.php?page=post&s=view&id=123"}
    portrait = {**art(1440, 1920, source="wallhaven", host="w.wallhaven.cc", rating="g"),
                "source_post_url": "https://wallhaven.cc.evil.test/w/123456"}
    catalog = {"nsfw": False, "items": [
        art(3840, 2160, rating="questionable"),
        {**portrait, "nsfw": True},
        art(3840, 2160, host="other.example"),
        {**wide, "image": "https://safebooru.org/sample.svg"},
        {**wide, "original": ""},
        art(1920, 1080), art(750, 1000), wide, portrait,
    ]}
    assert list(theme.candidates(catalog, "desktop")) == [(wide["image"], wide["original"], wide["source_post_url"])]
    assert list(theme.candidates(catalog, "mobile")) == [(portrait["image"], portrait["original"], portrait["original"])]
    assert not list(theme.candidates({**catalog, "nsfw": True}, "desktop"))
    assert not list(theme.candidates({"items": [wide]}, "desktop"))


def test_manual_pages_share_the_rotation_and_ignore_untrusted_offsets(monkeypatch):
    from flask import Flask
    app = Flask(__name__)
    app.secret_key = "fixture"
    theme.install(app)
    client = app.test_client()
    items = [{**art(3840, 2160), "original": f"https://safebooru.org/{n}.png"} for n in range(3)]
    feed = json.dumps({"nsfw": False, "items": items}).encode()
    calls = []

    def download(url, limit):
        calls.append(url)
        if url == theme.FEED:
            return feed, "application/json"
        return b"\x89PNG\r\n\x1a\n", "image/png"

    monkeypatch.setattr(theme, "download", download)
    monkeypatch.setattr(theme, "prepare_image", lambda data, layout: data)
    theme.wallpaper.cache_clear()
    theme.artwork_order.cache_clear()
    endpoint = "/api/appearance/aestryon?layout=desktop"
    try:
        for value in ["url", "999", "-8", "1.5"]:
            assert client.get(endpoint + "&slot=" + value).status_code == 400
        assert not calls
        results = [client.get(endpoint + part).json for part in ["", "&slot=1", "&slot=-1", ""]]
        assert [artwork["slot"] for artwork in results] == [0, 1, 2, 0]
        assert all(artwork["slots"] == 3 for artwork in results)
        first, second, previous, again = [artwork["original"] for artwork in results]
        assert len({first, second, previous}) == 3 and first == again
        assert calls.count(theme.FEED) == 1
    finally:
        theme.wallpaper.cache_clear()
        theme.artwork_order.cache_clear()


def test_wallpaper_skips_bad_bytes_and_returns_the_image_with_its_original(monkeypatch):
    width, height = 4800, 2700
    rejected = {**art(width, height), "image": "https://safebooru.org/unavailable.jpg",
                "original": "https://safebooru.org/unavailable.png"}
    valid = {**art(width, height), "source_post_url": "https://safebooru.org/index.php?page=post&s=view&id=456"}
    feed = json.dumps({"nsfw": False, "items": [rejected, valid]}).encode()
    original_image = BytesIO()
    Image.new("RGB", (width, height), "#457ea2").save(original_image, "PNG")
    downloads = []

    def download(url, limit):
        downloads.append(url)
        if url == theme.FEED:
            return feed, "application/json"
        return (original_image.getvalue() if url == valid["original"] else b"<svg/>"), "image/png"

    theme.wallpaper.cache_clear()
    monkeypatch.setattr(theme, "download", download)
    try:
        result = theme.wallpaper("desktop", 0)
        assert result["type"] == "image/webp"
        assert Image.open(BytesIO(base64.b64decode(result["image"]))).size == (3840, 2160)
        assert result["original"] == valid["original"]
        assert result["source_page"] == valid["source_post_url"]
        assert theme.wallpaper("desktop", 0) == result
        assert downloads == [theme.FEED, rejected["original"], valid["original"]]
    finally:
        theme.wallpaper.cache_clear()


@pytest.mark.parametrize("size,layout", [((1500, 844), "desktop"), ((960, 1280), "mobile")])
def test_low_resolution_samples_are_not_enlarged(size, layout):
    sample = BytesIO()
    Image.new("RGB", size).save(sample, "JPEG")
    with pytest.raises(ValueError, match="resolution is too low"):
        theme.prepare_image(sample.getvalue(), layout)


def test_mobile_keeps_a_sharp_sample_when_the_original_is_unavailable(monkeypatch):
    portrait = art(1800, 3000)
    feed = json.dumps({"nsfw": False, "items": [portrait]}).encode()
    sample = BytesIO()
    Image.new("RGB", (1800, 3000), "#457ea2").save(sample, "JPEG")

    def download(url, limit):
        if url == theme.FEED:
            return feed, "application/json"
        if url == portrait["original"]:
            raise OSError("artwork temporarily unavailable")
        return sample.getvalue(), "image/jpeg"

    monkeypatch.setattr(theme, "download", download)
    try:
        result = theme.wallpaper("mobile", 0)
        assert Image.open(BytesIO(base64.b64decode(result["image"]))).size == (1536, 2560)
        assert result["source_page"] == portrait["original"]
    finally:
        theme.wallpaper.cache_clear()


def test_download_keeps_exact_original_after_rotation_and_rejects_forged_links(monkeypatch):
    from flask import Flask
    app = Flask(__name__)
    app.secret_key = "fixture"
    theme.install(app)
    client = app.test_client()
    raw = BytesIO()
    Image.new("RGB", (2700, 1500), "#789abc").save(raw, "PNG")
    original = "https://safebooru.org/files/first.png"
    item = {"original": original, "image": "display only", "type": "image/webp"}
    calls = []
    monkeypatch.setattr(theme, "wallpaper", lambda *_: item)
    monkeypatch.setattr(theme, "download", lambda url, limit: (
        calls.append((url, limit)) or raw.getvalue(), "image/png"))
    path = client.get("/api/appearance/aestryon?layout=desktop").json["download"]
    item["original"] = "https://safebooru.org/files/second.png"
    assert client.get(path+"no").status_code == 404
    assert calls == []
    response = client.get(path)
    assert response.status_code == 200 and response.data == raw.getvalue()
    assert response.content_type == "image/png"
    assert response.headers["Content-Disposition"].startswith("attachment;")
    assert calls == [(original, theme.ORIGINAL_LIMIT)]
    monkeypatch.setattr(theme, "download", lambda *_: (b"<html>Not a file</html>", "image/png"))
    assert client.get(path).status_code == 503
