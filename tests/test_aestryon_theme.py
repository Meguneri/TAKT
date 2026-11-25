import base64
import json

import takt_aestryon as theme


def art(width, height, *, source="safebooru", host="safebooru.org", rating="general"):
    return {
        "source": source, "rating": rating, "width": width, "height": height,
        "image": f"https://{host}/sample.jpg", "original": f"https://{host}/original.png",
    }


def test_only_explicitly_safe_approved_raster_art_matches_the_layout():
    wide, portrait = art(1920, 1080), art(750, 1000, source="wallhaven", host="w.wallhaven.cc", rating="g")
    catalog = {"nsfw": False, "items": [
        art(1920, 1080, rating="questionable"),
        {**portrait, "nsfw": True},
        art(1920, 1080, host="other.example"),
        {**wide, "image": "https://safebooru.org/sample.svg"},
        {**wide, "original": ""},
        art(900, 1000), wide, portrait,
    ]}
    assert list(theme.candidates(catalog, "desktop")) == [(wide["image"], wide["original"])]
    assert list(theme.candidates(catalog, "mobile")) == [(portrait["image"], portrait["original"])]
    assert not list(theme.candidates({**catalog, "nsfw": True}, "desktop"))
    assert not list(theme.candidates({"items": [wide]}, "desktop"))


def test_wallpaper_skips_bad_bytes_and_returns_the_image_with_its_original(monkeypatch):
    width, height = 1920, 1080
    rejected = {**art(width, height), "image": "https://safebooru.org/unavailable.jpg"}
    valid = art(width, height)
    feed = json.dumps({"nsfw": False, "items": [rejected, valid]}).encode()
    jpeg = b"\xff\xd8\xfffixture"
    downloads = []

    def download(url, limit):
        downloads.append(url)
        if url == theme.FEED:
            return feed, "application/json"
        return (jpeg if url == valid["image"] else b"<svg/>"), "image/jpeg"

    theme.wallpaper.cache_clear()
    monkeypatch.setattr(theme, "download", download)
    try:
        result = theme.wallpaper("desktop", 1)
        assert base64.b64decode(result["image"]) == jpeg
        assert result["original"] == valid["original"]
        assert theme.wallpaper("desktop", 1) == result
        assert downloads == [theme.FEED, rejected["image"], valid["image"]]
    finally:
        theme.wallpaper.cache_clear()
