import io
from PIL import Image
import takt_media


def test_valid_bounded_webp_poster_is_not_lossily_encoded_twice(tmp_path):
    source = tmp_path / 'uploads' / 'original.png'
    source.parent.mkdir()
    source.write_bytes(b'original bytes are not rewritten')
    buffer = io.BytesIO()
    Image.effect_noise((1280, 720), 30).convert('RGB').save(buffer, 'WEBP', quality=88)
    uploaded = buffer.getvalue()
    assert len(uploaded) < takt_media.MAX_PREVIEW_BYTES
    assert takt_media._normalize_uploaded_preview(source, uploaded)
    directory = takt_media.preview_directory(source)
    assert (directory / 'display.webp').read_bytes() == uploaded
    with Image.open(directory / 'thumb.webp') as thumb:
        assert max(thumb.size) == 160
    assert source.read_bytes() == b'original bytes are not rewritten'


def test_server_generated_preview_keeps_more_detail_but_remains_bounded(tmp_path):
    image = Image.new('RGB', (2560, 1600), '#af70b0')
    takt_media._write_previews(image, tmp_path / 'preview')
    with Image.open(tmp_path / 'preview' / 'display.webp') as display:
        assert display.size == (1280, 800)
