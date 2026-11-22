"""Public Spotify track cards. No accounts, playback scripts or arbitrary URLs."""
from functools import lru_cache
from html.parser import HTMLParser
import re
import time
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener
from flask import jsonify, Response

TRACK = re.compile(r"[A-Za-z0-9]{22}")
COVER = re.compile(r"/image/[a-f0-9]{40}")
HOSTS = frozenset({"i.scdn.co", "image-cdn-fa.spotifycdn.com"})

class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def fetch(url, limit):
    with build_opener(NoRedirects()).open(Request(url, headers={"User-Agent": "Takt-Link-Preview/1.0"}), timeout=4) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Spotify response exceeds limit")
        return data, response.headers.get_content_type()

class Metadata(HTMLParser):
    def __init__(self):
        super().__init__(); self.values = {}
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta" and attrs.get("property") in {"og:title", "og:description", "og:image"}:
            self.values.setdefault(attrs["property"], attrs.get("content", ""))

def cover_url(value):
    try:
        url = urlsplit(value)
        return value if (not any(ord(c) < 33 for c in value) and url.scheme == "https" and url.hostname in HOSTS and not url.username
                         and not url.password and url.port is None and not url.query
                         and not url.fragment and COVER.fullmatch(url.path)) else ""
    except ValueError:
        return ""

@lru_cache(maxsize=128)
def metadata(track, hour):
    if not TRACK.fullmatch(track):
        raise ValueError("Invalid track")
    raw, mime = fetch(f"https://open.spotify.com/track/{track}", 512 * 1024)
    if mime != "text/html":
        raise ValueError("Invalid page")
    parser = Metadata(); parser.feed(raw.decode("utf-8"))
    title = " ".join(parser.values.get("og:title", "").split())[:300]
    artist = " ".join(parser.values.get("og:description", "").split(" · ", 1)[0].split())[:300]
    if not title:
        raise ValueError("Missing title")
    return {"title": title, "artist": artist, "cover": cover_url(parser.values.get("og:image", ""))}

def install(app, login_required):
    @app.get("/api/link-preview/spotify/track/<track>")
    @login_required
    def spotify_track(track):
        if not TRACK.fullmatch(track):
            return jsonify({"error": "Трек не найден"}), 404
        try:
            data = metadata(track, int(time.time() // 3600))
        except (OSError, ValueError, UnicodeError):
            return jsonify({"error": "Spotify временно недоступен"}), 502
        response = jsonify({"title": data["title"], "artist": data["artist"],
                            "cover_url": f"/api/link-preview/spotify/track/{track}/cover" if data["cover"] else ""})
        response.headers["Cache-Control"] = "private, max-age=3600"
        return response

    @app.get("/api/link-preview/spotify/track/<track>/cover")
    @login_required
    def spotify_cover(track):
        if not TRACK.fullmatch(track):
            return Response(status=404)
        try:
            url = metadata(track, int(time.time() // 3600))["cover"]
            if not url:
                return Response(status=404)
            data, mime = fetch(url, 2 * 1024 * 1024)
            if mime not in {"image/jpeg", "image/png", "image/webp"}:
                return Response(status=502)
        except (OSError, ValueError, UnicodeError):
            return Response(status=502)
        return Response(data, content_type=mime, headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})
