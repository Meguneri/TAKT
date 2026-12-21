import importlib.util
from pathlib import Path
import tempfile

spec=importlib.util.spec_from_file_location('downloads',Path(__file__).with_name('downloads.py'))
site=importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)
with tempfile.TemporaryDirectory() as tmp:
    site.folder=Path(tmp)
    c=site.app.test_client()
    for name in ['Takt-0.8.99-windows-x64-setup.exe','Takt-0.8.204-windows-x64-setup.exe','Takt-0.8.204-android-universal-release.apk','Takt-0.8.196-macos-arm64.dmg','Takt-0.8.196-macos-x64.dmg','secret','Takt-0.8.205-android-universal-unsigned.apk']:
        (site.folder/name).write_bytes(b'123456')
    (site.folder/'Takt-0.8.205-windows-x64-setup.exe').symlink_to(site.folder/'secret')
    html=c.get('/downloads').text
    assert html.count('href="/downloads/files/')==4 and '0.8.99' not in html and '0.8.205' not in html
    for url in ['/downloads/files/secret','/downloads/files/Takt-0.8.205-windows-x64-setup.exe','/downloads/files/Takt-0.8.99-windows-x64-setup.exe','/api/session','/downloads/files/../secret','/downloads/access','/static/downloads.py']:
        assert c.get(url).status_code==404
    r=c.get('/downloads/files/Takt-0.8.204-android-universal-release.apk',headers={'Range':'bytes=2-'})
    assert r.status_code==206 and r.data==b'3456' and 'Set-Cookie' not in r.headers
    print('PASS')
