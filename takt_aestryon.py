"""Wallpaper catalog for the experimental Aestryon theme."""
from base64 import b64encode
from functools import lru_cache
from io import BytesIO
import json
from random import Random
import re
import time
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from flask import jsonify, request, send_file
from itsdangerous import BadSignature, URLSafeTimedSerializer
from PIL import Image, ImageOps

from takt_spotify import NoRedirects

FEED = "https://aestryon.com/api/discovery-feed?nsfw=false&limit=48"
SOURCES = {
    "konachan": ("s", "konachan.net", r"https://konachan\.net/post/show/[0-9]+"),
    "yandere": ("s", "files.yande.re", r"https://yande\.re/post/show/[0-9]+"),
    "safebooru": ("general", "safebooru.org", r"https://safebooru\.org/index\.php\?page=post&s=view&id=[0-9]+"),
    "wallhaven": ("g", "w.wallhaven.cc", r"https://wallhaven\.cc/w/[a-z0-9]+"),
}
IMAGE_LIMIT = 4 * 1024 * 1024
ORIGINAL_LIMIT = 24 * 1024 * 1024
MAX_PIXELS = 24_000_000
MIN_SIZE = {"desktop": (2560, 1440), "mobile": (1080, 1440)}
MAX_EDGE = {"desktop": 3840, "mobile": 2560}


def allowed_image(value, host):
    if not isinstance(value, str) or len(value) > 2048 or any(ord(c) <= 32 or c == "\\" for c in value):
        return False
    try:
        url = urlsplit(value)
        return (url.scheme == "https" and url.netloc == host and not url.query
                and not url.fragment and url.path.lower().endswith((".jpg", ".jpeg", ".png", ".webp")))
    except ValueError:
        return False


def enough_pixels(width, height, layout):
    min_width, min_height = MIN_SIZE[layout]
    return width >= min_width and height >= min_height


def candidates(payload, layout):
    if not isinstance(payload, dict) or payload.get("nsfw") is not False or not isinstance(payload.get("items"), list):
        return
    for item in payload["items"][:48]:
        if not isinstance(item, dict) or not isinstance(item.get("source"), str):
            continue
        rating, host, post_pattern = SOURCES.get(item["source"], (None, None, None))
        width, height = item.get("width"), item.get("height")
        if (not host or item.get("rating") != rating or item.get("nsfw", False) is not False
                or type(width) is not int or type(height) is not int
                or not enough_pixels(width, height, layout)
                or width > 8192 or height > 8192 or width * height > MAX_PIXELS
                or (width * 9 < height * 16 if layout == "desktop" else width * 4 > height * 3)
                or not allowed_image(item.get("image"), host)):
            continue
        original = item.get("original")
        if allowed_image(original, host):
            page = item.get("source_post_url")
            if not isinstance(page, str) or len(page) > 2048 or not re.fullmatch(post_pattern, page):
                page = original
            yield item["image"], original, page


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
        if (max(original.size) > 8192 or original.width * original.height > MAX_PIXELS
                or getattr(original, "is_animated", False)):
            raise ValueError("Unsupported wallpaper dimensions")
        image = ImageOps.exif_transpose(original)
        w, h = image.size
        if (w * 9 + 16 < h * 16 if layout == "desktop" else w * 4 > h * 3 + 4):
            raise ValueError("Unexpected wallpaper aspect ratio")
        edge = MAX_EDGE[layout]
        image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        if not enough_pixels(*image.size, layout):
            raise ValueError("Wallpaper resolution is too low")
        for quality in (92, 88):
            output = BytesIO()
            image.save(output, format="WEBP", quality=quality, method=2, icc_profile=image.info.get("icc_profile"))
            if output.tell() <= IMAGE_LIMIT:
                return output.getvalue()
        raise ValueError("Wallpaper exceeds delivery limit")


@lru_cache(maxsize=4)
def artwork_order(layout, period):
    data, mime = download(FEED, 256 * 1024)
    if mime != "application/json":
        return ()
    artworks = list({item[1]: item for item in candidates(json.loads(data), layout)}.values())
    Random(period).shuffle(artworks)
    return tuple(artworks[:8])


@lru_cache(maxsize=12)
def wallpaper(layout, period, slot=0):
    try:
        order = artwork_order(layout, period)
        if not order:
            return None
        step = -1 if slot < 0 else 1
        artworks = [order[(slot + step * i) % len(order)] for i in range(min(3, len(order)))]
        # Try originals from different posts before requesting any samples.
        # A sample is usable only if the decoded raster still meets MIN_SIZE.
        originals = [(original, original, page) for _, original, page in artworks]
        samples = [(sample, original, page) for sample, original, page in artworks if sample != original]
        for url, original, page in (originals + samples)[:4]:
            try:
                data, mime = download(url, ORIGINAL_LIMIT if url == original else IMAGE_LIMIT)
                if raster_matches(data, mime):
                    image = prepare_image(data, layout)
                    index = next(i for i, item in enumerate(order) if item[1] == original)
                    return {"image": b64encode(image).decode("ascii"), "type": "image/webp",
                            "original": original, "source_page": page, "slot": index, "slots": len(order)}
            except (OSError, ValueError, Image.DecompressionBombError):
                continue
    except (OSError, ValueError):
        pass
    return None


def install(app):
    # Keep a download bound to the displayed original even when another worker
    # has rotated its feed. Never accept a client-provided URL or redirect.
    def tickets():
        return URLSafeTimedSerializer(app.secret_key, salt="takt-aestryon-original-v1")

    @app.get("/api/appearance/aestryon/original/<ticket>")
    def aestryon_original(ticket):
        if len(ticket) > 3072:
            return "", 404
        try:
            url = tickets().loads(ticket, max_age=7 * 86400)
        except BadSignature:
            return "", 404
        if not any(allowed_image(url, host) for _, host, _ in SOURCES.values()):
            return "", 404
        try:
            data, mime = download(url, ORIGINAL_LIMIT)
            if not raster_matches(data, mime):
                raise ValueError("Invalid image")
            with Image.open(BytesIO(data)) as image:
                if max(image.size) > 8192 or image.width * image.height > MAX_PIXELS:
                    raise ValueError("Unsupported wallpaper dimensions")
                image.verify()
        except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
            return "", 503, {"Cache-Control": "no-store"}
        ext = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[mime]
        response = send_file(BytesIO(data), mimetype=mime, as_attachment=True,
                             download_name=f"Aestryon.{ext}", conditional=False)
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/api/appearance/aestryon")
    def aestryon_wallpaper():
        layout = request.args.get("layout")
        if layout not in {"desktop", "mobile"}:
            return jsonify({"error": "Unknown wallpaper layout"}), 400
        slot = request.args.get("slot", "0")
        if not re.fullmatch(r"0|-?[1-7]", slot):
            return jsonify({"error": "Unknown wallpaper slot"}), 400
        art = wallpaper(layout, int(time.time() // 300), int(slot))
        if art is None:
            return jsonify({"error": "Aestryon temporarily unavailable"}), 503, {"Cache-Control": "no-store"}
        ticket = tickets().dumps(art["original"])
        return jsonify({**art, "download": f"/api/appearance/aestryon/original/{ticket}"}), 200, {"Cache-Control": "public, max-age=120"}
