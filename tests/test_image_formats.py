"""Real encoded images must remain photos; download always preserves originals."""
import io
import importlib.util
from pathlib import Path

import pytest
from PIL import Image
from pillow_heif import register_heif_opener

from test_app import auth_headers, demo_login, make_test_app

register_heif_opener()


@pytest.mark.parametrize('format,extension,mime', [
    ('JPEG', 'jpg', 'image/jpeg'), ('PNG', 'png', 'image/png'),
    ('WEBP', 'webp', 'image/webp'), ('GIF', 'gif', 'image/gif'),
    ('AVIF', 'avif', 'image/avif'), ('HEIF', 'heic', 'image/heic'),
    ('BMP', 'bmp', 'image/bmp'), ('DIB', 'dib', 'image/bmp'),
    ('TIFF', 'tiff', 'image/tiff'), ('ICO', 'ico', 'image/vnd.microsoft.icon'),
    ('JPEG2000', 'jp2', 'image/jp2'), ('PCX', 'pcx', 'image/x-pcx'),
    ('TGA', 'tga', 'image/x-tga'), ('PPM', 'ppm', 'image/x-portable-pixmap'),
    ('QOI', 'qoi', 'image/qoi'),
])
def test_real_image_detected_without_mime_and_original_is_exact(tmp_path, format, extension, mime):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    source = io.BytesIO()
    Image.new('RGB', (32, 32), '#3868a0').save(source, format=format)
    original = source.getvalue()
    response = client.post('/api/chats/1/attachments', headers=headers, data={
        'file': (io.BytesIO(original), 'photo.' + extension, 'application/octet-stream'),
        'client_id': 'real-format-' + extension,
    })
    assert response.status_code == 201
    attachment = response.get_json()['message']['attachment']
    assert attachment['content_type'] == mime
    assert (attachment['width'], attachment['height']) == (32, 32)
    assert client.get(attachment['url'] + '?download=1').data == original
    preview = client.get(attachment['url'] + '?preview=display')
    assert preview.status_code == 200
    assert preview.mimetype == 'image/webp'
    with Image.open(io.BytesIO(preview.data)) as image:
        assert image.size == (32, 32)


def test_compatible_view_retains_dimensions_and_original_download(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    source = io.BytesIO()
    Image.new('RGB', (2048, 1536), '#3868a0').save(source, format='TIFF')
    raw = source.getvalue()
    sent = client.post('/api/chats/1/attachments', headers=headers, data={
        'file': (io.BytesIO(raw), 'photo.tif', 'image/x-tiff'), 'client_id': 'full-tiff',
    }).get_json()['message']['attachment']
    response = client.get(sent['url'] + '?preview=full')
    assert response.status_code == 200
    assert response.mimetype == 'image/webp'
    with Image.open(io.BytesIO(response.data)) as image:
        assert image.size == (2048, 1536)
    assert client.get(sent['url'] + '?preview=full&download=1').data == raw
    assert application.test_client().get(sent['url'] + '?preview=full').status_code == 401


def test_extension_does_not_turn_active_or_arbitrary_file_into_image(tmp_path):
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    raw = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    sent = client.post('/api/chats/1/attachments', headers=headers, data={
        'file': (io.BytesIO(raw), 'fake.avif', 'application/octet-stream'), 'client_id': 'fake-avif',
    }).get_json()['message']['attachment']
    assert sent['content_type'] == 'application/octet-stream'
    response = client.get(sent['url'])
    assert response.headers['Content-Disposition'].startswith('attachment;')
    assert response.data == raw
    assert client.get(sent['url'] + '?preview=display').status_code == 503


def repair_module():
    spec = importlib.util.spec_from_file_location('repair_image_attachments', Path(__file__).resolve().parents[1] / 'scripts/repair-image-attachments.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_legacy_image_metadata_repair_is_dry_by_default_and_preserves_original(tmp_path):
    import app as app_module
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    source = io.BytesIO(); Image.new('RGB', (32, 32), '#3868a0').save(source, format='AVIF')
    original = source.getvalue()
    sent = client.post('/api/chats/1/attachments', headers=headers, data={
        'file': (io.BytesIO(original), 'legacy.avif'), 'client_id': 'legacy-metadata',
    }).get_json()['message']['attachment']
    repair = repair_module()
    with application.app_context():
        db = app_module.get_db()
        db.execute("UPDATE attachments SET content_type='application/octet-stream',width=NULL,height=NULL WHERE id=?", (sent['id'],)); db.commit()
        records = repair.repair_plan(db, application.config['UPLOAD_FOLDER'])
        assert len(records) == 1 and records[0]['content_type'] == 'image/avif'
        assert db.execute('SELECT content_type FROM attachments WHERE id=?', (sent['id'],)).fetchone()[0] == 'application/octet-stream'
        repair.apply_plan(db, application.config['UPLOAD_FOLDER'], records)
        assert tuple(db.execute('SELECT content_type,width,height FROM attachments WHERE id=?', (sent['id'],)).fetchone()) == ('image/avif', 32, 32)
        assert repair.repair_plan(db, application.config['UPLOAD_FOLDER']) == []
    assert client.get(sent['url'] + '?download=1').data == original


def test_metadata_repair_refuses_a_changed_original_before_any_update(tmp_path):
    import app as app_module
    application = make_test_app(tmp_path)
    client = application.test_client()
    headers = auth_headers(demo_login(client))
    source = io.BytesIO(); Image.new('RGB', (32, 32)).save(source, format='PNG')
    sent = client.post('/api/chats/1/attachments', headers=headers, data={
        'file': (io.BytesIO(source.getvalue()), 'legacy.png'), 'client_id': 'changed-metadata',
    }).get_json()['message']['attachment']
    repair = repair_module()
    with application.app_context():
        db = app_module.get_db(); db.execute("UPDATE attachments SET content_type='application/octet-stream' WHERE id=?", (sent['id'],)); db.commit()
        records = repair.repair_plan(db, application.config['UPLOAD_FOLDER'])
        original = Path(application.config['UPLOAD_FOLDER']) / records[0]['storage_key']
        original.write_bytes(source.getvalue() + b'changed')
        with pytest.raises(ValueError, match='Original changed'):
            repair.apply_plan(db, application.config['UPLOAD_FOLDER'], records)
        assert db.execute('SELECT content_type FROM attachments WHERE id=?', (sent['id'],)).fetchone()[0] == 'application/octet-stream'
