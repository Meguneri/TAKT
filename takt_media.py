"""Private, disposable image/video previews. Originals are never rewritten."""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor, TimeoutError
from io import BytesIO
from pathlib import Path
import hashlib
import json
from functools import lru_cache
import os
import shutil
import subprocess
import threading
import time
import uuid

from PIL import Image, ImageOps, ImageStat
from pillow_heif import register_heif_opener

register_heif_opener()

# Raster formats only. Opening a header never invokes external renderers for
# documents (SVG/EPS/PDF) and never rewrites the original attachment.
RASTER_IMAGE_TYPES = {
    'JPEG': 'image/jpeg', 'MPO': 'image/jpeg', 'PNG': 'image/png',
    'GIF': 'image/gif', 'WEBP': 'image/webp', 'AVIF': 'image/avif',
    'HEIF': 'image/heic', 'BMP': 'image/bmp', 'DIB': 'image/bmp',
    'TIFF': 'image/tiff', 'ICO': 'image/vnd.microsoft.icon', 'CUR': 'image/vnd.microsoft.icon',
    'JPEG2000': 'image/jp2', 'PCX': 'image/x-pcx', 'TGA': 'image/x-tga',
    'PPM': 'image/x-portable-pixmap', 'QOI': 'image/qoi',
    'DDS': 'image/vnd-ms.dds', 'PSD': 'image/vnd.adobe.photoshop',
}


def detected_image_metadata(source: Path) -> dict | None:
    """Read actual raster headers, independent of filename and supplied MIME."""
    try:
        with Image.open(source) as image:
            content_type = RASTER_IMAGE_TYPES.get(image.format)
            width, height = image.size
            if not content_type or min(width, height) <= 0 or width * height > 40_000_000:
                return None
            try:
                orientation = image.getexif().get(274)
            except (OSError, ValueError, SyntaxError, TypeError):
                orientation = None
            if orientation in (5, 6, 7, 8):
                width, height = height, width
            return {'content_type': content_type, 'width': width, 'height': height}
    except (OSError, ValueError, SyntaxError, TypeError, NotImplementedError, Image.DecompressionBombError):
        return None

_lock = threading.Lock()
_jobs: dict[str, object] = {}
_playback_jobs: dict[str, object] = {}
_pool = None
_playback_pool = None
_subprocess_hub = None
_failures: dict[str, float] = {}
_last_prune = 0.0
MAX_PREVIEW_BYTES = 512 * 1024
MAX_PREVIEW_PIXELS = 1600 * 1600
MAX_CACHED_PREVIEW_FILES = 4096


def preview_directory(source: Path) -> Path:
    stat = source.stat()
    identity = hashlib.sha256(f'{source.name}:{stat.st_size}:{stat.st_mtime_ns}'.encode()).hexdigest()
    return source.parent.parent / 'media-previews' / identity


def _write_previews(image: Image.Image, directory: Path, *, display_bytes: bytes | None = None) -> None:
    # Decode JPEGs near the target size and release large pixel buffers before
    # copying, rotating or encoding the two small variants.
    image.draft('RGB', (1280, 1280))
    image.thumbnail((1280, 1280), Image.Resampling.LANCZOS, reducing_gap=3.0)
    image = ImageOps.exif_transpose(image)
    image = image.convert('RGBA' if 'A' in image.getbands() or image.mode == 'P' else 'RGB')
    directory.mkdir(parents=True, exist_ok=True)
    for name, size, quality in [('display', 1280, 88), ('thumb', 160, 76)]:
        target = directory / f'{name}.webp'
        copy = image.copy()
        copy.thumbnail((size, size), Image.Resampling.LANCZOS, reducing_gap=3.0)
        temporary = target.with_suffix(f'.{uuid.uuid4().hex}.next')
        if name == 'display' and display_bytes is not None:
            temporary.write_bytes(display_bytes)
        else:
            copy.save(temporary, format='WEBP', quality=quality, method=3)
        os.replace(temporary, target)
    _prune(directory.parent)


def _prune(root: Path, force: bool = False) -> None:
    global _last_prune
    with _lock:
        if not force and time.monotonic() - _last_prune < 60:
            return
        _last_prune = time.monotonic()
        # A conversion also owns its temporary output and existing posters.
        active = set(_jobs) | {str(Path(key).parent) for key in (*_jobs, *_playback_jobs)}
    files = []
    for path in root.glob('*/*'):
        if path.suffix.lower() not in {'.webp', '.mp4'} or not path.is_file():
            continue
        try:
            stat = path.stat()
            files.append((stat.st_mtime, stat.st_size, path))
        except OSError:
            continue
    total = sum(item[1] for item in files)
    remaining = len(files)
    for _, size, path in sorted(files):
        if total <= 512 * 1024 * 1024 and remaining <= MAX_CACHED_PREVIEW_FILES:
            break
        if str(path.parent) in active or str(path) in active:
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


def _run_video_decoder(command, timeout: float = 8):
    def run():
        return subprocess.run(command, capture_output=True, timeout=timeout, check=True,
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if _subprocess_hub is None:
        return run()
    # ffmpeg's cooperative subprocess belongs to the main gevent loop. Only
    # decoding/encoding stays in the real worker thread. The native queue blocks
    # that worker, never the HTTP loop; no global monkey patches are reverted.
    from _queue import SimpleQueue, Empty
    from gevent import spawn, get_hub
    # Metadata requests also call this helper from the HTTP greenlet. Waiting
    # on a native queue there blocks the very loop that must run the callback.
    if get_hub() is _subprocess_hub:
        return run()
    result = SimpleQueue()
    def complete():
        try:
            result.put((True, run()))
        except Exception as error:
            result.put((False, error))
    _subprocess_hub.loop.run_callback_threadsafe(lambda: spawn(complete))
    try:
        success, value = result.get(timeout=timeout + 1)
    except Empty:
        raise subprocess.TimeoutExpired(command, timeout + 1) from None
    if not success:
        raise value
    return value


def _nearly_black_poster(image: Image.Image) -> bool:
    with image.convert('L') as sample:
        sample.thumbnail((32, 32))
        statistics = ImageStat.Stat(sample)
        return statistics.mean[0] < 12 and statistics.stddev[0] < 4


def _generate(source: Path, content_type: str, directory: Path) -> None:
    if content_type.startswith('image/'):
        with Image.open(source) as image:
            if image.format not in RASTER_IMAGE_TYPES or image.width * image.height > 40_000_000:
                raise ValueError('Image is too large or unsupported')
            image.seek(0)
            _write_previews(image, directory)
    elif content_type.startswith('video/'):
        ffmpeg = shutil.which('ffmpeg')
        if not ffmpeg:
            raise ValueError('Video preview decoder is unavailable')
        deadline = time.monotonic() + 8
        def frame_at(position, limit=8):
            budget = min(limit, deadline - time.monotonic())
            if budget <= .05:
                return b''
            command = [ffmpeg, '-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1',
                       '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm,avi,ogg',
                       '-ss', str(position), '-i', str(source.resolve()), '-frames:v', '1',
                       '-vf', 'scale=960:960:force_original_aspect_ratio=decrease',
                       '-f', 'image2pipe', '-vcodec', 'png', '-threads:v', '1', 'pipe:1']
            return _run_video_decoder(command, timeout=budget).stdout
        first = frame_at(.08)
        retried = not first
        if retried:
            # A one-frame clip can end before 80 ms. Its actual first frame is
            # still a useful poster and must not be treated as a broken video.
            first = frame_at(0, limit=2)
        with Image.open(BytesIO(first)) as image:
            if not retried and _nearly_black_poster(image):
                # Skip a short fade-in, at most once and inside the same decoder
                # deadline. Intentionally black clips retain their first frame.
                try:
                    later = frame_at(.75, limit=2)
                    if later:
                        with Image.open(BytesIO(later)) as candidate:
                            if not _nearly_black_poster(candidate):
                                _write_previews(candidate, directory)
                                return
                except (OSError, ValueError, subprocess.SubprocessError):
                    pass
            _write_previews(image, directory)

    else:
        raise ValueError('This file does not have a visual preview')


def _generate_full_image(source: Path, directory: Path) -> None:
    with Image.open(source) as image:
        if image.format not in RASTER_IMAGE_TYPES or image.width * image.height > 40_000_000:
            raise ValueError('Image is too large or unsupported')
        image.seek(0)
        image = ImageOps.exif_transpose(image)
        image = image.convert('RGBA' if 'A' in image.getbands() or image.mode == 'P' else 'RGB')
        # WebP has a 16383px side limit. Keep full detail for normal photos;
        # extremely long strips still have a bounded compatible view.
        image.thumbnail((8192, 8192), Image.Resampling.LANCZOS, reducing_gap=3.0)
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / 'full.webp'
        temporary = target.with_suffix(f'.{uuid.uuid4().hex}.next')
        try:
            image.save(temporary, format='WEBP', quality=94, method=3)
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
        _prune(directory.parent)


@lru_cache(maxsize=256)
def _video_metadata_cached(path: str, size: int, modified: int) -> dict:
    probe = shutil.which('ffprobe')
    if not probe:
        return {}
    try:
        result = _run_video_decoder([probe, '-v', 'error', '-protocol_whitelist', 'file,pipe',
            '-show_entries', 'stream=codec_type,codec_name,width,height,pix_fmt,duration:stream_side_data=rotation:format=duration',
            '-of', 'json', path], timeout=3)
        if len(result.stdout) > 65536:
            return {}
        data = json.loads(result.stdout)
        streams = data.get('streams', [])
        video = next((stream for stream in streams if stream.get('codec_type') == 'video'), {})
        width, height = int(video.get('width', 0)), int(video.get('height', 0))
        if not 0 < width <= 16384 or not 0 < height <= 16384:
            return {}
        rotation = next((side.get('rotation', 0) for side in video.get('side_data_list', []) if 'rotation' in side), 0)
        if abs(int(rotation)) % 180 == 90:
            width, height = height, width
        # Duration is optional for e.g. fragmented containers. Unknown
        # duration must not discard valid dimensions or remux eligibility.
        try:
            duration = float(video.get('duration') or data.get('format', {}).get('duration') or 0)
        except (ValueError, TypeError):
            duration = 0
        return {'width': width, 'height': height, 'duration': duration, 'remux': video.get('codec_name') == 'h264'
            and video.get('pix_fmt') == 'yuv420p'
            and all(stream.get('codec_name') == 'aac' for stream in streams if stream.get('codec_type') == 'audio')}
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return {}


def video_metadata(source: Path) -> dict:
    stat = source.stat()
    return _video_metadata_cached(str(source.resolve()), stat.st_size, stat.st_mtime_ns)


def _generate_video_playback(source: Path, content_type: str, directory: Path, compat: bool = False, full: bool = False) -> None:
    if not content_type.startswith('video/'):
        raise ValueError('This file is not a video')
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        raise ValueError('Video converter is unavailable')
    directory.mkdir(parents=True, exist_ok=True)
    variant = 'playback-full' if full else 'playback-compat' if compat else 'playback'
    target = directory / f'{variant}.mp4'
    temporary = directory / f'{variant}.{uuid.uuid4().hex}.next.mp4'
    size = r'scale=w=min(720\,iw):h=min(480\,ih):force_original_aspect_ratio=decrease' if compat \
        else r'scale=w=min(1280\,iw):h=min(720\,ih):force_original_aspect_ratio=decrease'
    command = [ffmpeg, '-v', 'error', '-nostdin', '-y', '-threads', '2', '-filter_threads', '1',
               '-protocol_whitelist', 'file,pipe', '-i', str(source.resolve()),
               '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
               '-vf', size + ',scale=trunc(iw/2)*2:trunc(ih/2)*2',
               '-c:v', 'libx264', '-threads:v', '2', '-preset', 'veryfast', '-crf', '25', '-pix_fmt', 'yuv420p',
               '-c:a', 'aac', '-b:a', '128k']
    if full:
        if video_metadata(source).get('remux'):
            # Move MP4 metadata to the beginning without recompressing supported streams.
            command = [ffmpeg, '-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe',
                       '-i', str(source.resolve()), '-map', '0:v:0', '-map', '0:a:0?',
                       '-sn', '-dn', '-c', 'copy']
        else:
            command[command.index('-vf') + 1] = 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
            command[command.index('-crf') + 1] = '20'
    if compat:
        # Baseline Level 3.0 / SD / AAC-LC is the conservative Android path;
        # the existing HD rendition and original download remain unchanged.
        command.extend(['-fpsmax', '30', '-profile:v', 'baseline', '-level:v', '3.0',
                        '-maxrate', '1800k', '-bufsize', '3600k', '-profile:a', 'aac_low', '-ac', '2'])
    command.extend(['-movflags', '+faststart', str(temporary)])
    try:
        _run_video_decoder(command, timeout=105)
        if not temporary.is_file() or not 0 < temporary.stat().st_size <= 150 * 1024 * 1024:
            raise ValueError('Converted video has an invalid size')
        os.replace(temporary, target)
        _prune(directory.parent, force=True)
    finally:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass


def _normalize_uploaded_preview(source: Path, data: bytes) -> bool:
    """Normalize the sender's bounded poster, never trust its supplied MIME."""
    if not data or len(data) > MAX_PREVIEW_BYTES:
        return False
    try:
        with Image.open(BytesIO(data)) as image:
            if image.format not in {'PNG', 'JPEG', 'WEBP'} or image.width * image.height > MAX_PREVIEW_PIXELS:
                return False
            # Canvas already produced a bounded WebP poster. Decode/validate it,
            # but avoid a second lossy encode. Untrusted metadata, animations or
            # larger images still take the normal sanitizing conversion path.
            clean_webp = (image.format == 'WEBP' and max(image.size) <= 1280
                          and getattr(image, 'n_frames', 1) == 1
                          and not any(image.info.get(key) for key in ('exif', 'xmp', 'icc_profile')))
            image.load()
            _write_previews(image, preview_directory(source), display_bytes=data if clean_webp else None)
        return True
    except (OSError, ValueError, Image.DecompressionBombError):
        return False


def _executor(playback: bool = False):
    global _pool, _playback_pool, _subprocess_hub
    pool = _playback_pool if playback else _pool
    if pool is None:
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
        pool = executor(max_workers=2)
        if playback:
            _playback_pool = pool
        else:
            _pool = pool
    return pool


def _completed(key, done, playback: bool = False):
    # gevent's Future.exception() re-raises the job error; Future.result() has
    # consistent behaviour with both executor implementations.
    try:
        done.result()
        failed = False
    except Exception:
        failed = True
    with _lock:
        jobs = _playback_jobs if playback else _jobs
        if jobs.get(key) is not done:
            return
        jobs.pop(key, None)
        if failed:
            _failures[key] = time.monotonic() + 60
            while len(_failures) > 512:
                _failures.pop(next(iter(_failures)))
        else:
            _failures.pop(key, None)


def _schedule_job(key, operation, *arguments, playback: bool = False, respect_failures: bool = True, retire=None, limit=8):
    jobs = _playback_jobs if playback else _jobs
    with _lock:
        if respect_failures and _failures.get(key, 0) > time.monotonic():
            return None
        if retire is not None and jobs.get(key) is retire:
            jobs.pop(key, None)
        existing = jobs.get(key)
        if existing is not None:
            return existing
        if len(jobs) >= limit:
            return None
        # Initialize once, but never submit under this lock: gevent's bounded
        # threadpool can wait for a worker that needs the same lock in _prune.
        pool = _executor(playback)
        future = Future()
        jobs[key] = future
    future.add_done_callback(lambda done: _completed(key, done, playback))
    cooperative = type(pool).__module__ == 'gevent.threadpool'

    def copy_result(done):
        try:
            value = done.result()
        except Exception as error:
            future.set_exception(error)
        else:
            future.set_result(value)

    def submit():
        try:
            actual = pool.submit(operation, *arguments)
            # gevent invokes Future callbacks on the Hub, where acquiring a
            # contended lock is forbidden. Forward in an ordinary greenlet.
            actual.add_done_callback((lambda done: spawn(copy_result, done)) if cooperative else copy_result)
        except Exception as error:
            if not future.done():
                future.set_exception(error)
            if not cooperative:
                raise

    if cooperative:
        # Backpressure must not turn prewarming or playback status into a wait.
        # The reserved Future still deduplicates requests before dispatch starts.
        try:
            from gevent import spawn
            spawn(submit)
        except Exception as error:
            future.set_exception(error)
            raise
    else:
        submit()
    return future


def store_uploaded_preview(source: Path, data: bytes) -> bool:
    if not data or len(data) > MAX_PREVIEW_BYTES:
        return False
    key = str(preview_directory(source))
    deadline = time.monotonic() + 9
    with _lock:
        if len(_jobs) >= 8:
            return False
        previous = _jobs.get(key)
    # An uploaded poster must win over an in-flight automatic poster. Finish
    # that job before normalization so two writers never race over the cache.
    if previous is not None:
        try:
            previous.result(timeout=max(0, deadline - time.monotonic()))
        except TimeoutError:
            return False
        except Exception:
            pass
    # Future.result() can wake before cleanup. Retire the completed identity
    # atomically with the next reservation, so late cleanup cannot own the next.
    future = _schedule_job(key, _normalize_uploaded_preview, source, data, respect_failures=False, retire=previous)
    if future is None:
        return False
    try:
        return bool(future.result(timeout=max(0, deadline - time.monotonic())))
    except (TimeoutError, OSError, ValueError):
        return False


def _preview_future(source: Path, content_type: str):
    directory = preview_directory(source)
    if all((directory / f'{variant}.webp').is_file() for variant in ('thumb', 'display')):
        return directory, None
    key = str(directory)
    future = _schedule_job(key, _generate, source, content_type, directory)
    return directory, future


def warm_attachment_previews(source: Path, content_type: str) -> None:
    """Prepare small images before recipients ask, without delaying delivery."""
    if content_type.startswith(('image/', 'video/')):
        try:
            _preview_future(source, content_type)
        except (OSError, RuntimeError):
            # Prewarming is best effort; the upload has already been committed.
            pass


# A compact contact sheet lets short videos show a timeline even when a
# WebView cannot run two decoders. Only use a previously normalized stream,
# and never transcode an original or delay its playback to obtain a preview.
_TIMELINE = 'timeline-v1.webp'


def _timeline_input(directory: Path) -> Path | None:
    for name in ('playback-compat.mp4', 'playback.mp4'):
        small = directory / name
        if small.is_file():
            return small
    return None


def _generate_timeline(small: Path, target: Path) -> None:
    metadata = video_metadata(small)
    duration = metadata.get('duration', 0)
    if not 1 <= duration <= 60:
        raise ValueError('No compact timeline for this duration')
    scale = min(1, 192 / max(metadata['width'], metadata['height']))
    w, h = (max(2, round(metadata[key] * scale)) for key in ('width', 'height'))
    # Exactly 12 bin centres, laid out in four columns and three rows.
    # One bounded decoder, at most 1.3 MiB of pixels, no temporary frames.
    command = [shutil.which('ffmpeg') or 'ffmpeg', '-v', 'error', '-nostdin', '-threads', '1',
               '-filter_threads', '1', '-protocol_whitelist', 'file,pipe', '-i', str(small.resolve()),
               '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', f'fps={12 / duration:.8f},scale={w}:{h}',
               '-frames:v', '12', '-threads:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']
    pixels = _run_video_decoder(command, timeout=6).stdout
    stride = w * h * 3
    if len(pixels) != stride * 12:
        raise ValueError('Incomplete video timeline')
    sheet = Image.new('RGB', (w * 4, h * 3))
    for index in range(12):
        frame = Image.frombytes('RGB', (w, h), pixels[index*stride:(index+1)*stride])
        sheet.paste(frame, (w * (index % 4), h * (index // 4)))
    temporary = target.with_suffix(f'.{uuid.uuid4().hex}.next')
    try:
        sheet.save(temporary, format='WEBP', quality=76, method=3)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    _prune(target.parent.parent)


def _video_timeline(source: Path) -> Path | None:
    directory = preview_directory(source)
    target = directory / _TIMELINE
    if target.is_file():
        return target
    small = _timeline_input(directory)
    if not small or not shutil.which('ffmpeg') or not 1 <= video_metadata(source).get('duration', 0) <= 60:
        return None
    # Join a duplicate, but do not queue this optional work behind playback
    # jobs. Keep the other decoder slot free for foreground conversions.
    future = _schedule_job(str(target), _generate_timeline, small, target, playback=True, limit=1)
    if future is not None:
        try:
            future.result(timeout=7)
        except (TimeoutError, OSError, ValueError, subprocess.SubprocessError):
            return None
    return target if target.is_file() else None


def attachment_preview(source: Path, content_type: str, variant: str) -> Path | None:
    if variant == 'timeline':
        return _video_timeline(source) if content_type.startswith('video/') else None
    if variant not in {'thumb', 'display', 'full'}:
        return None
    target = preview_directory(source) / f'{variant}.webp'
    if target.is_file():
        return target
    if variant == 'full':
        future = _schedule_job(str(target), _generate_full_image, source, target.parent)
    else:
        # Legacy uploads may have arrived with no MIME. Detect by content only
        # when an authorized recipient requests a preview, without a hot-path
        # filesystem scan while every chat/state response is serialized.
        if not content_type.startswith(('image/', 'video/')):
            metadata = detected_image_metadata(source)
            if not metadata:
                return None
            content_type = metadata['content_type']
        _, future = _preview_future(source, content_type)
    if future is None:
        return target if target.is_file() else None
    try:
        future.result(timeout=9)
        return target if target.is_file() else None
    except (TimeoutError, OSError, ValueError, subprocess.SubprocessError, Image.DecompressionBombError):
        return None


_VOICE_DEMUXERS = {
    'audio/webm': (b'\x1a\x45\xdf\xa3', 'matroska'),
    'audio/ogg': (b'OggS', 'ogg'),
}


def _convert_voice(source: Path, target: Path, demuxer: str) -> None:
    """Produce one local audio-only AAC rendition in the existing bounded cache."""
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        raise ValueError('Audio converter unavailable')
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = target.with_name(f'voice-{uuid.uuid4().hex}.next.mp4')
    maximum = 32 * 1024 * 1024
    command = [ffmpeg, '-v', 'error', '-nostdin', '-xerror', '-threads', '1', '-filter_threads', '1',
               '-protocol_whitelist', 'file', '-f', demuxer, '-i', str(source.resolve()),
               '-vn', '-dn', '-sn', '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
               '-c:a', 'aac', '-profile:a', 'aac_low', '-ar', '48000', '-ac', '1', '-b:a', '80k',
               '-threads', '1', '-fs', str(maximum + 65536), '-movflags', '+faststart', str(staging)]
    try:
        _run_video_decoder(command, timeout=45)
        if not staging.is_file() or not 0 < staging.stat().st_size <= maximum:
            raise ValueError('Invalid audio output')
        os.replace(staging, target)
        _prune(target.parent.parent, force=True)
    finally:
        staging.unlink(missing_ok=True)


def voice_playback(source: Path, content_type: str) -> tuple[str, Path | None]:
    # Check the actual container before reserving any conversion capacity.
    entry = _VOICE_DEMUXERS.get(content_type.split(';')[0].strip().lower())
    if not entry:
        return 'unsupported', None
    signature, demuxer = entry
    try:
        with source.open('rb') as stream:
            if stream.read(len(signature)) != signature:
                return 'unsupported', None
        target = preview_directory(source) / 'voice-aac.mp4'
    except OSError:
        return 'failed', None
    if target.is_file():
        return 'ready', target
    if not shutil.which('ffmpeg'):
        return 'failed', None
    key = str(target)
    job = _schedule_job(key, _convert_voice, source, target, demuxer, playback=True, limit=4)
    if job is not None:
        return 'preparing', None
    with _lock:
        return ('failed' if _failures.get(key, 0) > time.monotonic() else 'queued'), None


def _video_playback_future(source: Path, content_type: str, compat: bool = False, full: bool = False):
    directory = preview_directory(source)
    target = directory / ('playback-full.mp4' if full else 'playback-compat.mp4' if compat else 'playback.mp4')
    if target.is_file():
        return target, None
    key = str(target)
    # Full conversions can take minutes. Keep their bounded queue and workers
    # separate so opening another chat still gets its posters.
    arguments = (source, content_type, directory, compat, True) if full else (source, content_type, directory, compat)
    future = _schedule_job(key, _generate_video_playback, *arguments, playback=True)
    return target, future


def warm_video_playback(source: Path, content_type: str) -> None:
    """Start a bounded conversion without delaying message delivery."""
    if content_type.startswith('video/'):
        _video_playback_future(source, content_type)
        _video_playback_future(source, content_type, full=True)


def video_playback_status(source: Path, content_type: str, compat: bool = False, full: bool = False) -> str:
    """Schedule once and inspect readiness; never wait for encoding in HTTP."""
    target, future = _video_playback_future(source, content_type, compat, full)
    if target.is_file():
        return 'ready'
    if future is not None:
        return 'preparing'
    with _lock:
        return 'failed' if _failures.get(str(target), 0) > time.monotonic() else 'queued'


def attachment_playback(source: Path, content_type: str, compat: bool = False, wait: bool = False, full: bool = False) -> Path | None:
    """New clients never wait; legacy installed clients retain their old contract."""
    target, future = _video_playback_future(source, content_type, compat, full)
    if wait and not target.is_file() and future is not None:
        try:
            future.result(timeout=106)
        except (TimeoutError, OSError, ValueError, subprocess.SubprocessError):
            return None
    return target if target.is_file() else None


def video_playback_options(source: Path) -> list[dict]:
    """Report existing renditions or ones this server can prepare; never encode here."""
    directory = preview_directory(source)
    converter = bool(shutil.which('ffmpeg'))
    metadata = video_metadata(source)
    options = [{"id": "original", "state": "ready", 'width': metadata.get('width'), 'height': metadata.get('height'),
                'compatible_playback': 'full' if converter or (directory / 'playback-full.mp4').is_file() else None}]
    if (directory / _TIMELINE).is_file() or (
            converter and 1 <= metadata.get('duration', 0) <= 60 and _timeline_input(directory)):
        options[0]['timeline'] = '4x3'
    for quality, filename, height in [('hd', 'playback.mp4', 720), ('low', 'playback-compat.mp4', 480)]:
        ready = (directory / filename).is_file()
        if ready or converter:
            width, source_height = metadata.get('width', 0), metadata.get('height', 0)
            scale = min(1, (1280 if quality == 'hd' else 720) / width, height / source_height) if width and source_height else 0
            options.append({"id": quality, "max_height": height, "height": int(source_height * scale) // 2 * 2 or None,
                            "state": "ready" if ready else "preparable"})
    return options
