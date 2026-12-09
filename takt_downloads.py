import base64
import hashlib
import hmac
import re
import time
from functools import lru_cache
from pathlib import Path
from stat import S_ISREG

from flask import Flask, Response, jsonify, make_response, redirect, render_template, request, send_file, session
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

PRIVATE_DOWNLOAD_SESSION_SECONDS = 24 * 60 * 60
MAX_MOBILE_OR_WINDOWS_PACKAGE_BYTES = 150 * 1024 * 1024
MAX_SIGNED_DESKTOP_PACKAGE_BYTES = 250 * 1024 * 1024
MAX_SIGNATURE_BYTES = 16384
ANDROID_PACKAGE = re.compile(r"Takt-([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})-android-universal-release\.apk")
WINDOWS_PACKAGE = re.compile(r"Takt-([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})-windows-x64-setup\.exe")
PRIVATE_DOWNLOAD_PATTERN = re.compile(
    r"^Takt-(?P<version>\d+\.\d+\.\d+)-(?P<platform>android-universal-release\.apk|windows-x64-setup\.exe|macos-(?:x64|arm64)\.dmg)$"
)
DESKTOP_UPDATE_PACKAGES = {
    ("windows", "x86_64"): re.compile(r"^Takt-(?P<version>\d+\.\d+\.\d+)-windows-x64-setup\.exe$"),
    ("darwin", "x86_64"): re.compile(r"^Takt-(?P<version>\d+\.\d+\.\d+)-macos-x64\.app\.tar\.gz$"),
    ("darwin", "aarch64"): re.compile(r"^Takt-(?P<version>\d+\.\d+\.\d+)-macos-arm64\.app\.tar\.gz$"),
}
DESKTOP_UPDATE_SIGNATURE_PREFIX = "untrusted comment: signature from"


def register_download_routes(
    app: Flask, *, release: str, origin: str, login_required, csrf_required,
    current_user_id, enforce_request_limit, client_network_address,
) -> None:
    def private_downloads_enabled() -> bool:
        token_hash = str(app.config["PRIVATE_DOWNLOAD_TOKEN_HASH"])
        return bool(re.fullmatch(r"[0-9a-f]{64}", token_hash))

    def private_downloads_authorized() -> bool:
        access = session.get("private_download_access")
        if not isinstance(access, dict):
            return False
        expected_hash = str(app.config["PRIVATE_DOWNLOAD_TOKEN_HASH"])
        granted_hash = str(access.get("token_hash", ""))
        expires_at = float(access.get("expires_at", 0) or 0)
        return bool(
            private_downloads_enabled()
            and hmac.compare_digest(expected_hash, granted_hash)
            and expires_at > time.time()
        )

    def private_download_items() -> list[dict[str, object]]:
        folder = Path(str(app.config["PRIVATE_DOWNLOAD_FOLDER"]))
        if not folder.is_dir():
            return []
        items: list[dict[str, object]] = []
        latest = {}
        for path in sorted(folder.iterdir(), key=lambda item: item.name):
            match = PRIVATE_DOWNLOAD_PATTERN.fullmatch(path.name)
            if not path.is_file() or not match:
                continue
            platform = str(match.group("platform"))
            if platform.startswith("android"):
                platform_key, label = "android", "Android · APK"
            elif platform.startswith("windows"):
                platform_key, label = "windows", "Windows · установщик"
            elif "arm64" in platform:
                platform_key, label = "macos-arm64", "macOS · Apple Silicon"
            else:
                platform_key, label = "macos-x64", "macOS · Intel"
            version = tuple(int(part) for part in match.group("version").split("."))
            if platform_key not in latest or version > latest[platform_key][0]:
                latest[platform_key] = (version, path, match, label)
        for platform, (_, path, match, label) in sorted(latest.items()):
            stat = path.stat()
            digest = update_package_digest(str(path), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns).upper()
            items.append({
                "name": path.name,
                "version": match.group("version"),
                "platform": platform,
                "label": label,
                "size": stat.st_size,
                "sha256": digest,
            })
        return items

    @app.get("/downloads")
    def private_download_page() -> Response:
        if not private_downloads_enabled():
            return make_response("Not found", 404)
        response = make_response(render_template("downloads.html").replace("__RELEASE_VERSION__", release))
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; "
            "form-action 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'"
        )
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
        return response

    @app.post("/api/downloads/session")
    def authorize_private_downloads() -> Response | tuple[Response, int]:
        if not private_downloads_enabled():
            return jsonify({"error": "Ссылка недоступна"}), 404
        limited = enforce_request_limit("download-auth", f"ip:{client_network_address()}", 12, 600)
        if limited:
            return limited
        payload = request.get_json(silent=True) or {}
        token = str(payload.get("token", ""))
        if not (24 <= len(token) <= 256):
            return jsonify({"error": "Ссылка недействительна"}), 403
        expected_hash = str(app.config["PRIVATE_DOWNLOAD_TOKEN_HASH"])
        received_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        if not hmac.compare_digest(expected_hash, received_hash):
            try:
                grant = URLSafeTimedSerializer(app.secret_key, salt="takt-download-link").loads(token, max_age=300)
                if not isinstance(grant, dict) or not isinstance(grant.get("user_id"), int):
                    raise BadSignature("invalid download grant")
            except (BadSignature, SignatureExpired):
                return jsonify({"error": "Ссылка недействительна"}), 403
        session["private_download_access"] = {
            "token_hash": expected_hash,
            "expires_at": int(time.time()) + PRIVATE_DOWNLOAD_SESSION_SECONDS,
        }
        return make_response("", 204)

    @app.post("/api/downloads/link")
    @login_required
    @csrf_required
    def create_private_download_link() -> Response | tuple[Response, int]:
        if not private_downloads_enabled():
            return jsonify({"error": "Ссылка недоступна"}), 404
        token = URLSafeTimedSerializer(app.secret_key, salt="takt-download-link").dumps({"user_id": int(current_user_id())})
        response = jsonify({"token": token, "expires_in": 300})
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/downloads/access")
    @login_required
    def grant_private_download_access() -> Response:
        if not private_downloads_enabled():
            return make_response("Not found", 404)
        session["private_download_access"] = {
            "token_hash": str(app.config["PRIVATE_DOWNLOAD_TOKEN_HASH"]),
            "expires_at": int(time.time()) + PRIVATE_DOWNLOAD_SESSION_SECONDS,
        }
        return redirect("/downloads", code=303)

    @app.get("/api/downloads")
    def list_private_downloads() -> Response | tuple[Response, int]:
        if not private_downloads_authorized():
            return jsonify({"error": "Откройте персональную ссылку заново"}), 401
        response = jsonify({"downloads": private_download_items()})
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/downloads/files/<path:filename>")
    def download_private_package(filename: str) -> Response | tuple[Response, int]:
        if not private_downloads_authorized():
            return jsonify({"error": "Откройте персональную ссылку заново"}), 401
        if not PRIVATE_DOWNLOAD_PATTERN.fullmatch(filename):
            return jsonify({"error": "Файл не найден"}), 404
        folder = Path(str(app.config["PRIVATE_DOWNLOAD_FOLDER"])).resolve()
        path = (folder / filename).resolve()
        if path.parent != folder or not path.is_file():
            return jsonify({"error": "Файл не найден"}), 404
        response = make_response(send_file(path, as_attachment=True, download_name=path.name, conditional=True))
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        return response

    @lru_cache(maxsize=8)
    def update_package_digest(path: str, size: int, mtime_ns: int, ctime_ns: int) -> str:
        with open(path, "rb") as package:
            return hashlib.file_digest(package, "sha256").hexdigest()

    def package_stat(path: Path, limit: int):
        try:
            info = path.lstat()
        except OSError:
            return None
        return info if S_ISREG(info.st_mode) and 0 < info.st_size <= limit else None

    def latest_versioned_package(pattern):
        folder = Path(str(app.config["PRIVATE_DOWNLOAD_FOLDER"])).resolve()
        selected = None
        for entry in folder.iterdir() if folder.is_dir() else ():
            match = pattern.fullmatch(entry.name)
            if not match:
                continue
            version = match.group(1)
            parts = tuple(map(int, version.split(".")))
            if selected and parts <= selected[0]:
                continue
            info = package_stat(entry, MAX_MOBILE_OR_WINDOWS_PACKAGE_BYTES)
            if info is not None:
                selected = parts, version, entry, info
        return selected

    def update_response(update) -> Response:
        response = jsonify({"update": update})
        response.headers["Cache-Control"] = "private, no-store"
        return response

    def package_metadata(version, path, info):
        return {
            "version": version,
            "size": info.st_size,
            "sha256": update_package_digest(str(path), info.st_size, info.st_mtime_ns, info.st_ctime_ns),
        }

    @app.get("/api/app-updates/android")
    @login_required
    def android_app_update() -> Response:
        selected = latest_versioned_package(ANDROID_PACKAGE)
        if selected is None:
            return update_response(None)
        parts, version, path, info = selected
        update = package_metadata(version, path, info)
        update["version_code"] = parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2]
        update["url"] = f"/api/app-updates/android/{path.name}"
        return update_response(update)

    @app.get("/api/app-updates/android/<path:filename>")
    @login_required
    def download_android_update(filename: str) -> Response | tuple[Response, int]:
        folder = Path(str(app.config["PRIVATE_DOWNLOAD_FOLDER"])).resolve()
        path = folder / filename
        if not ANDROID_PACKAGE.fullmatch(filename) or path.is_symlink() or not path.is_file() or path.resolve().parent != folder:
            return jsonify({"error": "Обновление не найдено"}), 404
        response = make_response(send_file(path, mimetype="application/vnd.android.package-archive",
                                           as_attachment=True, download_name=path.name, conditional=True))
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        return response

    @app.get("/api/app-updates/windows")
    @login_required
    def windows_app_update() -> Response:
        selected = latest_versioned_package(WINDOWS_PACKAGE)
        return update_response(package_metadata(*selected[1:]) if selected else None)

    def desktop_update_path(target: str, arch: str, filename: str | None = None) -> tuple[Path, str, tuple[int, int, int]] | None:
        pattern = DESKTOP_UPDATE_PACKAGES.get((target, arch))
        if pattern is None:
            return None
        folder = Path(str(app.config["PRIVATE_DOWNLOAD_FOLDER"])).resolve()
        entries = (folder / filename,) if filename else folder.iterdir() if folder.is_dir() else ()
        selected = None
        for entry in entries:
            match = pattern.fullmatch(entry.name)
            if not match:
                continue
            parts = tuple(map(int, match.group("version").split(".")))
            if selected and parts <= selected[2]:
                continue
            if not package_stat(entry, MAX_SIGNED_DESKTOP_PACKAGE_BYTES):
                continue
            signature = folder / f"{entry.name}.sig"
            if not package_stat(signature, MAX_SIGNATURE_BYTES):
                continue
            try:
                with signature.open("rb") as stream:
                    raw_signature = stream.read(MAX_SIGNATURE_BYTES + 1)
                if not 64 <= len(raw_signature) <= MAX_SIGNATURE_BYTES:
                    continue
                signature_text = raw_signature.decode("ascii").strip()
                decoded = base64.b64decode(signature_text, validate=True).decode("utf-8")
            except (OSError, UnicodeDecodeError, ValueError):
                continue
            if not decoded.startswith(DESKTOP_UPDATE_SIGNATURE_PREFIX):
                continue
            if any(character not in "\r\n\t" and (ord(character) < 32 or ord(character) == 127)
                   for character in decoded):
                continue
            selected = entry, signature_text, parts
        return selected

    @app.get("/api/app-updates/desktop/<target>/<arch>/<current_version>")
    @login_required
    def desktop_app_update(target: str, arch: str, current_version: str) -> Response:
        if (target, arch) not in DESKTOP_UPDATE_PACKAGES:
            return jsonify({"error": "Обновление не найдено"}), 404
        if not re.fullmatch(r"[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}", current_version):
            return jsonify({"error": "Обновление не найдено"}), 404
        selected = desktop_update_path(target, arch)
        current = tuple(int(part) for part in current_version.split("."))
        if selected is None or selected[2] <= current:
            response = make_response("", 204)
        else:
            path, signature, parts = selected
            version = ".".join(str(part) for part in parts)
            response = jsonify({
                "version": version,
                "notes": "Стабильное обновление Такта",
                "url": f"{origin}/api/app-updates/desktop/files/{path.name}",
                "signature": signature,
            })
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.get("/api/app-updates/desktop/files/<path:filename>")
    @login_required
    def download_desktop_update(filename: str) -> Response | tuple[Response, int]:
        selected = next((desktop_update_path(target, arch, filename)
                         for target, arch in DESKTOP_UPDATE_PACKAGES
                         if DESKTOP_UPDATE_PACKAGES[(target, arch)].fullmatch(filename)), None)
        if selected is None:
            return jsonify({"error": "Обновление не найдено"}), 404
        path = selected[0]
        mimetype = "application/gzip" if path.name.endswith(".tar.gz") else "application/octet-stream"
        response = make_response(send_file(path, mimetype=mimetype, as_attachment=True,
                                           download_name=path.name, conditional=True))
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
        response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
        return response
