"""Repair image MIME/dimensions without touching originals. Dry-run by default."""
import argparse
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from takt_media import RASTER_IMAGE_TYPES, detected_image_metadata

EXTENSIONS = {'.jpg', '.jpeg', '.jfif', '.png', '.apng', '.gif', '.webp', '.avif',
              '.heic', '.heif', '.bmp', '.dib', '.tif', '.tiff', '.ico', '.cur',
              '.jp2', '.j2k', '.jpx', '.jpc', '.jpf', '.pcx', '.tga', '.ppm',
              '.pgm', '.pbm', '.pnm', '.qoi', '.dds', '.psd'}


def repair_plan(connection, uploads):
    uploads = Path(uploads).resolve()
    result = []
    for row in connection.execute('SELECT id,storage_key,original_name,content_type,width,height FROM attachments ORDER BY id'):
        identity, key, name, content_type, width, height = row
        if content_type in RASTER_IMAGE_TYPES.values() and width and height:
            continue
        if (content_type or '').lower() not in {'', 'application/octet-stream', 'binary/octet-stream', 'application/unknown'} and Path(name).suffix.lower() not in EXTENSIONS:
            continue
        path = uploads / key
        if Path(key).name != key or path.is_symlink() or path.resolve().parent != uploads or not path.is_file():
            continue
        metadata = detected_image_metadata(path)
        if not metadata or (content_type, width, height) == (metadata['content_type'], metadata['width'], metadata['height']):
            continue
        stat = path.stat()
        result.append({'id': identity, 'storage_key': key, 'before': [content_type, width, height],
                       **metadata, 'bytes': stat.st_size, 'mtime_ns': stat.st_mtime_ns})
    return result


def digest(records):
    return hashlib.sha256(json.dumps(records, sort_keys=True).encode()).hexdigest()


def apply_plan(connection, uploads, records):
    connection.execute('BEGIN IMMEDIATE')
    try:
        # Revalidate exact targets under the write lock, not the whole archive.
        # Decoding headers across every old attachment must not block sending.
        root = Path(uploads).resolve()
        for item in records:
            key = item['storage_key']
            path = root / key
            current = connection.execute('SELECT storage_key,content_type,width,height FROM attachments WHERE id=?', (item['id'],)).fetchone()
            if (not current or list(current) != [key, *item['before']] or Path(key).name != key
                    or path.is_symlink() or path.resolve().parent != root):
                raise ValueError('Image metadata changed; review a new plan')
            stat = path.stat()
            if (stat.st_size, stat.st_mtime_ns) != (item['bytes'], item['mtime_ns']):
                raise ValueError('Original changed; review a new plan')
        for item in records:
            connection.execute('UPDATE attachments SET content_type=?,width=?,height=? WHERE id=?',
                               (item['content_type'], item['width'], item['height'], item['id']))
        connection.commit()
    except Exception:
        connection.rollback()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, required=True)
    parser.add_argument('--uploads', type=Path, required=True)
    parser.add_argument('--apply-plan', help='SHA-256 of the reviewed dry-run plan')
    args = parser.parse_args()
    database = args.database.resolve(strict=True)
    connection = sqlite3.connect(database.as_uri() + ('?mode=rw' if args.apply_plan else '?mode=ro'), uri=True, timeout=15)
    try:
        records = repair_plan(connection, args.uploads)
        token = digest(records)
        if args.apply_plan:
            if args.apply_plan != token:
                raise SystemExit('Image repair plan changed; review the new dry-run first')
            apply_plan(connection, args.uploads, records)
        print(json.dumps({'applied': bool(args.apply_plan), 'sha256': token, 'count': len(records), 'items': records}))
    finally:
        connection.close()


if __name__ == '__main__':
    main()
