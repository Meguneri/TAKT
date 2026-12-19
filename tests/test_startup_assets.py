import gzip
import re
from pathlib import Path

from app import create_app


ROOT = Path(__file__).resolve().parents[1]


def test_deferred_client_retains_every_script_in_template_order(tmp_path):
    client = create_app({
        'TESTING': True, 'DATABASE': str(tmp_path / 'test.sqlite3'),
        'UPLOAD_FOLDER': str(tmp_path / 'uploads'),
    }).test_client()
    template = (ROOT / 'templates/messenger.html').read_text('utf-8')
    names = re.findall(r"""<script defer src="\{\{ url_for\('static', filename='(js/[^']+)'\)""", template)
    expected = b'\n;\n'.join((ROOT / 'static' / name).read_bytes() for name in names)
    page = client.get('/').get_data(as_text=True)
    urls = re.findall(r'<script defer src="([^"]+)"', page)
    assert urls[0].startswith('/static/js/spelling.js?v=')
    assert urls[-1].startswith('/static/js/messenger.js?v=')
    assert 'data-spelling-worker="/static/js/spelling-worker.js?v=' in page
    assert 'data-account-security-script="/static/js/account-security.js?v=' in page
    scene = re.search(r'data-aurora-scene="([^"]+)"', page)[1]
    assert scene.startswith('/static/js/aurora-scene.js?v=') and scene not in urls
    assert client.get(scene).data == (ROOT / 'static/js/aurora-scene.js').read_bytes()
    scripts = []
    for url in urls:
        assert '?v=' in url
        response = client.get(url, headers={'Accept-Encoding': 'gzip'})
        assert response.status_code == 200 and 'javascript' in response.mimetype
        assert response.cache_control.immutable
        data = gzip.decompress(response.data) if response.headers.get('Content-Encoding') else response.data
        scripts.append(data)
        if '/bundle-' in url:
            stale = client.get(url.split('?')[0] + '?v=stale')
            assert stale.status_code == 404 and stale.cache_control.no_store
            assert response.headers['Content-Encoding'] == 'gzip'
            assert client.get(url, headers={'If-None-Match': response.headers['ETag']}).status_code == 304
            partial = client.get(url, headers={'Range': 'bytes=0-31', 'Accept-Encoding': 'gzip'})
            assert partial.status_code == 206 and partial.data == data[:32]
    assert b'\n;\n'.join(scripts) == expected
    assert len(urls) <= 16, 'Keep the whole startup within the bounded static cache'
