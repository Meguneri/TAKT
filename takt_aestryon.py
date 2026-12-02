"""Wallpaper catalog for the experimental Aestryon theme."""
from base64 import b64encode
from functools import lru_cache
from io import BytesIO
import json
from random import Random
import time
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from flask import jsonify, request
from PIL import Image, ImageOps

from takt_spotify import NoRedirects

FEED = "https://aestryon.com/api/discovery-feed?nsfw=false&limit=48"
SOURCES = {
    "konachan": ("s", "konachan.net"),
    "yandere": ("s", "files.yande.re"),
    "safebooru": ("general", "safebooru.org"),
    "wallhaven": ("g", "w.wallhaven.cc"),
}
IMAGE_LIMIT = 4 * 1024 * 1024


def allowed_image(value, host):
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) <= 32 or c == "\\" for c in value):
        return False
    try:
        url = urlsplit(value)
        return (url.scheme == "https" and url.netloc == host and not url.query
                and not url.fragment and url.path.lower().endswith((".jpg", ".jpeg", ".png", ".webp")))
    except ValueError:
        return False


def candidates(payload, layout):
    if not isinstance(payload, dict) or payload.get("nsfw") is not False or not isinstance(payload.get("items"), list):
        return
    for item in payload["items"][:48]:
        if not isinstance(item, dict) or not isinstance(item.get("source"), str):
            continue
        rating, host = SOURCES.get(item["source"], (None, None))
        width, height = item.get("width"), item.get("height")
        if (not host or item.get("rating") != rating or item.get("nsfw", False) is not False
                or type(width) is not int or type(height) is not int
                or not 0 < width <= 8192 or not 0 < height <= 8192 or width * height > 24_000_000
                or (width * 9 < height * 16 if layout == "desktop" else width * 4 > height * 3)
                or not allowed_image(item.get("image"), host)):
            continue
        original = item.get("original")
        if allowed_image(original, host):
            yield item["image"], original


def download(url, limit):
    with build_opener(NoRedirects()).open(Request(url, headers={"User-Agent": "Takt-Wallpaper/1.0"}), timeout=4) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Aestryon response exceeds limit")
        return data, response.headers.get_content_type()


def raster_matches(data, mime):
    return ((mime == "image/jpeg" and data.startswith(b"\xff\xd8\xff"))
            or (mime == "image/png" and data.startswith(b"\x89PNG\r\n\x1a\n"))
            or (mime == "image/webp" and data[:4] == b"RIFF" and data[8:12] == b"WEBP"))


def prepare_image(data, layout):
    with Image.open(BytesIO(data)) as original:
        if original.width * original.height > 24_000_000 or getattr(original, "is_animated", False):
            raise ValueError("Unsupported wallpaper dimensions")
        image = ImageOps.exif_transpose(original)
        w, h = image.size
        if (w * 9 + 16 < h * 16 if layout == "desktop" else w * 4 > h * 3 + 4):
            raise ValueError("Unexpected wallpaper aspect ratio")
        edge = 2880 if layout == "desktop" else 1920
        image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        output = BytesIO()
        image.save(output, format="WEBP", quality=90, method=2, icc_profile=image.info.get("icc_profile"))
        if output.tell() > IMAGE_LIMIT:
            raise ValueError("Wallpaper exceeds delivery limit")
        return output.getvalue()


@lru_cache(maxsize=4)
def wallpaper(layout, period):
    try:
        data, mime = download(FEED, 256 * 1024)
        if mime != "application/json":
            return None
        artworks = list(candidates(json.loads(data), layout))
        Random(period).shuffle(artworks)
        for image_url, original in artworks[:2]:
            for url in dict.fromkeys((original, image_url)):
                try:
                    data, mime = download(url, 12 * 1024 * 1024 if url == original else IMAGE_LIMIT)
                    if raster_matches(data, mime):
                        image = prepare_image(data, layout)
                        return {"image": b64encode(image).decode("ascii"), "type": "image/webp", "original": original}
                except (OSError, ValueError, Image.DecompressionBombError):
                    continue
    except (OSError, ValueError):
        pass
    return None


def install(app):
    @app.get("/api/appearance/aestryon")
    def aestryon_wallpaper():
        layout = request.args.get("layout")
        if layout not in {"desktop", "mobile"}:
            return jsonify({"error": "Unknown wallpaper layout"}), 400
        art = wallpaper(layout, int(time.time() // 300))
        if art is None:
            return jsonify({"error": "Aestryon temporarily unavailable"}), 503, {"Cache-Control": "no-store"}
        return jsonify(art), 200, {"Cache-Control": "public, max-age=120"}
