import hashlib
import importlib.util
import io
import json
from pathlib import Path
import zipfile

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


@pytest.mark.parametrize('case',['good','failed','commit','digest','extra','host'])
def test_stage(tmp_path,monkeypatch,case):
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
        with pytest.raises(ValueError):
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
