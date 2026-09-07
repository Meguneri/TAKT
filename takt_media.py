"""Private, disposable image/video previews. Originals are never rewritten."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, TimeoutError
from io import BytesIO
from pathlib import Path
import hashlib
import os
import shutil
import subprocess
import threading
import time
import uuid

from PIL import Image, ImageOps

_lock = threading.Lock()
_jobs: dict[str, object] = {}
_pool = None
_subprocess_hub = None
_failures: dict[str, float] = {}
_last_prune = 0.0
MAX_PREVIEW_BYTES = 512 * 1024
MAX_PREVIEW_PIXELS = 1600 * 1600


def preview_directory(source: Path) -> Path:
    stat = source.stat()
    identity = hashlib.sha256(f'{source.name}:{stat.st_size}:{stat.st_mtime_ns}'.encode()).hexdigest()
    return source.parent.parent / 'media-previews' / identity


def _write_previews(image: Image.Image, directory: Path) -> None:
    # Decode JPEGs near the target size and release large pixel buffers before
    # copying, rotating or encoding the two small variants.
    image.draft('RGB', (960, 960))
    image.thumbnail((960, 960), Image.Resampling.LANCZOS, reducing_gap=3.0)
    image = ImageOps.exif_transpose(image)
    image = image.convert('RGBA' if 'A' in image.getbands() or image.mode == 'P' else 'RGB')
    directory.mkdir(parents=True, exist_ok=True)
    for name, size, quality in [('display', 960, 76), ('thumb', 96, 66)]:
        target = directory / f'{name}.webp'
        copy = image.copy()
        copy.thumbnail((size, size), Image.Resampling.LANCZOS, reducing_gap=3.0)
        temporary = target.with_suffix(f'.{uuid.uuid4().hex}.next')
        copy.save(temporary, format='WEBP', quality=quality, method=3)
        os.replace(temporary, target)
    _prune(directory.parent)


def _prune(root: Path) -> None:
    global _last_prune
    with _lock:
        if time.monotonic() - _last_prune < 60:
            return
        _last_prune = time.monotonic()
        active = set(_jobs)
    files = []
    for path in root.glob('*/*.webp'):
        try:
            stat = path.stat()
            files.append((stat.st_mtime, stat.st_size, path))
        except OSError:
            continue
    total = sum(item[1] for item in files)
    remaining = len(files)
    for _, size, path in sorted(files):
        if total <= 512 * 1024 * 1024 and remaining <= 4096:
            break
        if str(path.parent) in active:
            continue
        try:
            path.unlink()
            total -= size
            remaining -= 1
            try:
                path.parent.rmdir()
            except OSError:
                pass
        except OSError:
            continue


def _run_video_decoder(command):
    def run():
        return subprocess.run(command, capture_output=True, timeout=8, check=True,
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if _subprocess_hub is None:
        return run()
    # ffmpeg's cooperative subprocess belongs to the main gevent loop. Only
    # decoding/encoding stays in the real worker thread. The native queue blocks
    # that worker, never the HTTP loop; no global monkey patches are reverted.
    from _queue import SimpleQueue, Empty
    from gevent import spawn
    result = SimpleQueue()
    def complete():
        try:
            result.put((True, run()))
        except Exception as error:
            result.put((False, error))
    _subprocess_hub.loop.run_callback_threadsafe(lambda: spawn(complete))
    try:
        success, value = result.get(timeout=9)
    except Empty:
        raise subprocess.TimeoutExpired(command, 9) from None
    if not success:
        raise value
    return value


def _generate(source: Path, content_type: str, directory: Path) -> None:
    if content_type.startswith('image/'):
        with Image.open(source) as image:
            if image.width * image.height > 40_000_000:
                raise ValueError('Image is too large to preview')
            image.seek(0)
            _write_previews(image, directory)
    elif content_type.startswith('video/'):
        ffmpeg = shutil.which('ffmpeg')
        if not ffmpeg:
            raise ValueError('Video preview decoder is unavailable')
        command = [ffmpeg, '-v', 'error', '-nostdin', '-threads', '1',
                   '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm,avi,ogg',
                   '-ss', '0.08', '-i', str(source.resolve()), '-frames:v', '1',
                   '-vf', 'scale=960:960:force_original_aspect_ratio=decrease',
                   '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1']
        completed = _run_video_decoder(command)
        with Image.open(BytesIO(completed.stdout)) as image:
            _write_previews(image, directory)
    else:
        raise ValueError('This file does not have a visual preview')


def _normalize_uploaded_preview(source: Path, data: bytes) -> bool:
    """Normalize the sender's bounded poster, never trust its supplied MIME."""
    if not data or len(data) > MAX_PREVIEW_BYTES:
        return False
    try:
        with Image.open(BytesIO(data)) as image:
            if image.format not in {'PNG', 'JPEG', 'WEBP'} or image.width * image.height > MAX_PREVIEW_PIXELS:
                return False
            _write_previews(image, preview_directory(source))
        return True
    except (OSError, ValueError, Image.DecompressionBombError):
        return False


def _executor():
    global _pool, _subprocess_hub
    if _pool is None:
        executor = ThreadPoolExecutor
        try:
            from gevent import monkey
            if monkey.is_module_patched('threading'):
                from gevent.threadpool import ThreadPoolExecutor as executor
                if monkey.is_module_patched('subprocess'):
                    from gevent import get_hub
                    _subprocess_hub = get_hub()
        except ImportError:
            pass
        _pool = executor(max_workers=2)
    return _pool


def _completed(key, done):
    # gevent's Future.exception() re-raises the job error; Future.result() has
    # consistent behaviour with both executor implementations.
    try:
        done.result()
        failed = False
    except Exception:
        failed = True
    with _lock:
        if _jobs.get(key) is done:
            _jobs.pop(key, None)
        if failed:
            _failures[key] = time.monotonic() + 60
            while len(_failures) > 512:
                _failures.pop(next(iter(_failures)))


def store_uploaded_preview(source: Path, data: bytes) -> bool:
    if not data or len(data) > MAX_PREVIEW_BYTES:
        return False
    key = str(preview_directory(source))
    with _lock:
        if len(_jobs) >= 8:
            return False
        future = _executor().submit(_normalize_uploaded_preview, source, data)
        _jobs[key] = future
    future.add_done_callback(lambda done: _completed(key, done))
    try:
        return bool(future.result(timeout=9))
    except (TimeoutError, OSError, ValueError):
        return False


def attachment_preview(source: Path, content_type: str, variant: str) -> Path | None:
    if variant not in {'thumb', 'display'}:
        return None
    directory = preview_directory(source)
    target = directory / f'{variant}.webp'
    if target.is_file():
        return target
    key = str(directory)
    with _lock:
        if _failures.get(key, 0) > time.monotonic():
            return None
        future = _jobs.get(key)
        if future is None:
            if len(_jobs) >= 8:
                return None
            future = _executor().submit(_generate, source, content_type, directory)
            _jobs[key] = future
    future.add_done_callback(lambda done: _completed(key, done))
    try:
        future.result(timeout=9)
        return target if target.is_file() else None
    except (TimeoutError, OSError, ValueError, subprocess.SubprocessError, Image.DecompressionBombError):
        return None
