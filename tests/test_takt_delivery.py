import hashlib
import importlib.util
import io
import json
from pathlib import Path
import zipfile
from types import SimpleNamespace

import pytest

spec = importlib.util.spec_from_file_location('delivery', Path(__file__).parents[1]/'scripts/takt-delivery.py')
delivery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(delivery)
sha = 'd'*40


def archive(extra=False):
    data = io.BytesIO()
    with zipfile.ZipFile(data,'w') as z:
        for ext in ('dmg', 'app.tar.gz', 'app.zip'):
            z.writestr('Takt-0.8.194-macos-arm64.' + ext, b'fixture')
        if extra:
            z.writestr('../outside',b'unsafe')
    return data.getvalue()


@pytest.mark.parametrize('case',['good','failed','commit','digest','extra','host','low_disk'])
def test_stage(tmp_path,monkeypatch,case):
    free = (2 if case == 'low_disk' else 3) * 1024**3
    monkeypatch.setattr(delivery.shutil, 'disk_usage', lambda path: SimpleNamespace(free=free))
    body = archive(case=='extra')
    run = dict(repository={'full_name':delivery.REPO}, id=123, head_branch='development',
               head_sha=sha, path='.github/workflows/build-macos.yml', event='workflow_dispatch',
               status='completed', conclusion='failure' if case=='failed' else 'success')
    item = dict(name='takt-macos-'+sha, id=22, expired=False, size_in_bytes=len(body),
                digest='sha256:'+hashlib.sha256(body if case!='digest' else b'other').hexdigest())
    host = 'bad.example' if case=='host' else 'test.blob.core.windows.net'
    def api(path,token,redirect=False):
        assert token=='local'
        if redirect:
            return 'https://'+host+'/download?temporary'
        return dict(total_count=1,artifacts=[item]) if 'artifacts?' in path else run
    class Connection:
        def __init__(self,host,timeout):
            assert host=='test.blob.core.windows.net'
        def request(self,method,path,headers):
            assert 'Authorization' not in headers
        def getresponse(self):
            stream = io.BytesIO(body)
            stream.status=200
            return stream
        def close(self):
            pass
    monkeypatch.setattr(delivery,'api',api)
    monkeypatch.setattr(delivery.http.client,'HTTPSConnection',Connection)
    monkeypatch.setattr(delivery,'STAGING',tmp_path/'stage')
    monkeypatch.setattr(delivery.os,'umask',lambda mask:None)
    def stage():
        delivery.remote(delivery.ticket('123','a'*40 if case=='commit' else sha,'0.8.194','local'))
    target = delivery.STAGING/'macos-123'
    if case!='good':
        with pytest.raises(ValueError, match='Low disk space' if case == 'low_disk' else None):
            stage()
        assert not target.exists() and not list(delivery.STAGING.glob('*'))
    else:
        stage()
        manifest=json.loads((target/'review.json').read_text())
        assert len(manifest['files'])==3 and manifest['commit']==sha
        assert 'temporary' not in str(manifest)
        with pytest.raises(ValueError,match='already exists'):
            stage()


def test_remote_source(monkeypatch):
    def ssh(args,input,check):
        assert args[-1]=='python3 -I -'
        assert b'gh\',\'auth' not in input and b'remote(None)' in input
        compile(input,'<ssh>','exec')
    monkeypatch.setattr(delivery.subprocess,'run',ssh)
    monkeypatch.setattr(delivery.sys,'argv',['takt-delivery.py'])
    delivery.main()


@pytest.mark.parametrize('case', ['ok', 'wrong_content', 'unexpected_file', 'expired'])
def test_probe(monkeypatch, tmp_path, case):
    monkeypatch.setattr(delivery, 'STAGING', tmp_path / 'unused')
    monkeypatch.setattr(delivery.os, 'umask', lambda mask: None)
    def api(path, token, redirect=False):
        assert token == 'local'
        if redirect:
            return 'https://test.blob.core.windows.net/download'
        return dict(expired=case == 'expired', digest=delivery.PROBE_DIGEST,
                    size_in_bytes=195, name='takt-delivery-probe-' + delivery.PROBE_SHA)
    def download(info, archive):
        assert 'local' not in str(info)
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr('probe.txt', 'Takt delivery probe ' +
                       (sha if case == 'wrong_content' else delivery.PROBE_SHA) + '\n')
            if case == 'unexpected_file':
                z.writestr('extra', 'no')
        paths.append(archive)
    paths = []
    monkeypatch.setattr(delivery, 'api', api)
    monkeypatch.setattr(delivery, 'download', download)
    if case == 'ok':
        delivery.remote(delivery.probe_ticket('local'))
        assert paths
    else:
        with pytest.raises(ValueError):
            delivery.remote(delivery.probe_ticket('local'))
    assert not any(p.exists() for p in paths)
    assert not delivery.STAGING.exists()


@pytest.mark.parametrize('case', ['ok', 'wrong_branch', 'mac_run', 'missing_abi', 'extra_file', 'low_disk'])
def test_android_staging(tmp_path, monkeypatch, case):
    free = (2 if case == 'low_disk' else 3) * 1024**3
    monkeypatch.setattr(delivery.shutil, 'disk_usage', lambda path: SimpleNamespace(free=free))
    apk = io.BytesIO()
    with zipfile.ZipFile(apk, 'w') as package:
        package.writestr('AndroidManifest.xml', b'manifest')
        for abi in ('arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'):
            if case != 'missing_abi' or abi != 'x86':
                package.writestr(f'lib/{abi}/libtakt_lib.so', b'library')
    name = 'Takt-0.8.194-android-universal-unsigned.apk'
    path = tmp_path / 'input.zip'
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr(name, apk.getvalue())
        if case == 'extra_file':
            archive.writestr('unexpected', b'other')
    run = dict(repository={'full_name': delivery.REPO}, id=123,
               head_branch='other' if case == 'wrong_branch' else 'ci/android-194',
               path='.github/workflows/build-android.yml', head_sha=sha,
               event='push', status='completed', conclusion='success')
    item = dict(name='takt-android-' + sha, id=22, expired=False, size_in_bytes=path.stat().st_size,
                digest='sha256:' + hashlib.sha256(path.read_bytes()).hexdigest())
    def api(endpoint, token, redirect=False):
        if redirect:
            return 'https://test.blob.core.windows.net/download'
        return dict(total_count=1, artifacts=[item]) if 'artifacts?' in endpoint else run
    monkeypatch.setattr(delivery, 'api', api)
    monkeypatch.setattr(delivery, 'download', lambda info, dest: dest.write_bytes(path.read_bytes()))
    monkeypatch.setattr(delivery, 'STAGING', tmp_path / 'stage')
    monkeypatch.setattr(delivery.os, 'umask', lambda mask: None)
    def stage():
        delivery.remote(delivery.ticket('123', sha, '0.8.194', 'local',
                                        'macos' if case == 'mac_run' else 'android'))
    dest = delivery.STAGING / 'android-123'
    if case != 'ok':
        with pytest.raises(ValueError, match='Low disk space' if case == 'low_disk' else None):
            stage()
        assert not dest.exists()
    else:
        stage()
        assert (dest / name).read_bytes() == apk.getvalue()
        assert json.loads((dest / 'review.json').read_text())['platform'] == 'android'
