"""Only synthetic packages, ephemeral keys, a disposable Git checkout and local Flask routes."""

from base64 import b64encode
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tarfile
import zipfile

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts' / (name + '.py'))
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    return script


mac = load('takt-mac')
vps = load('macos-vps')
kit = load('package-macos')


@pytest.mark.skipif(shutil.which('git') is None, reason='needs git')
def test_kit_carries_one_complete_revision_and_preserves_user_changes(tmp_path, monkeypatch):
    repo = tmp_path / 'input'
    repo.mkdir()
    for key in list(os.environ):
        if key.startswith('GIT_'):
            monkeypatch.delenv(key)

    def git(*args):
        return kit.git(repo, *args)

    git('init', '-q', '--template=')
    git('config', 'user.name', 'Unit test')
    git('config', 'user.email', 'fixture@example.invalid')
    git('config', 'commit.gpgsign', 'false')
    (repo / 'scripts').mkdir()
    shutil.copyfile(ROOT / 'scripts/package-macos.py', repo / 'scripts/package-macos.py')
    (repo / 'package.json').write_text('{"version": "0.8.100"}')
    (repo / '.gitignore').write_text('secret.local\n')
    (repo / 'secret.local').write_text('must stay local')
    git('add', '.')
    git('commit', '-qm', 'base')
    (repo / 'package.json').write_text('{"version": "0.8.101"}')
    git('commit', '-qam', 'next')
    out = tmp_path / 'Takt.pyz'
    kit.package(repo, out)
    assert '0.8.101' in subprocess.check_output([sys.executable, '-I', str(out), '--inspect']).decode('utf8')
    with zipfile.ZipFile(out) as src:
        meta = kit.inspect(src)
        copy = kit.checkout(src, meta, tmp_path)
        assert kit.git(copy, 'rev-parse', 'HEAD') == git('rev-parse', 'HEAD')
        assert kit.git(copy, 'rev-list', '--count', 'HEAD') == '1'
        assert kit.checkout(src, meta, tmp_path) == copy
        assert not (copy / 'secret.local').exists()
        (copy / 'package.json').write_text('edited')
        with pytest.raises(RuntimeError):
            kit.checkout(src, meta, tmp_path)
        assert (copy / 'package.json').read_text() == 'edited'


@pytest.fixture
def signed(tmp_path, monkeypatch):
    key = Ed25519PrivateKey.generate()
    kid = b'fake_key'
    monkeypatch.setattr(
        vps, 'PUBLIC', b64encode(b'fixture\n' + b64encode(b'Ed' + kid + key.public_key().public_bytes_raw()))
    )
    monkeypatch.setattr(vps, 'mac_key', lambda: (key, kid))
    # Execute the same probe against the repository's actual desktop update handler.
    original = subprocess.run
    checks = []

    def probe(args, *, input, **kwargs):
        assert args[:4] == ['docker', 'exec', '-i', 'takt-messenger']
        return original(
            [sys.executable, '-', *args[-3:]],
            cwd=ROOT,
            input=input.replace("'/data/downloads'", repr(str(tmp_path))),
            **kwargs
        )

    monkeypatch.setattr(vps.subprocess, 'run', probe)
    monkeypatch.setattr(vps, 'public_downloads', lambda folder, name: checks.append(name))
    dmg, archive = synthetic(tmp_path, '0.8.194')
    vps.sign_mac(tmp_path, archive, '0.8.194')
    vps.verify_distribution(tmp_path, '0.8.194')
    return checks


def synthetic(root, version, *, cpu='cffaedfe0c000001'):
    dmg, archive = vps.names(version)
    (root / dmg).write_bytes(b'fixture dmg')
    meta = plistlib.dumps(
        {
            'CFBundleShortVersionString': version,
            'CFBundleIdentifier': 'chat.meguneri.takt',
            'CFBundleExecutable': 'takt',
        }
    )
    with tarfile.open(root / archive, 'w:gz') as tar:
        for part, data in [('Info.plist', meta), ('MacOS/takt', bytes.fromhex(cpu))]:
            entry = tarfile.TarInfo('Такт.app/Contents/' + part)
            entry.size = len(data)
            tar.addfile(entry, io.BytesIO(data))
    return dmg, archive


@pytest.mark.parametrize('case', ['ok', 'bad-cpu', 'downgrade', 'failed-web'])
def test_publish_mac_only(tmp_path, monkeypatch, signed, case):
    stage = tmp_path / '.private'
    stage.mkdir()
    (tmp_path / 'Takt-0.8.209-windows-x64-setup.exe').write_bytes(b'old')
    (tmp_path / 'Takt-0.8.209-android-universal-release.apk').write_bytes(b'other')
    before = {path: path.read_bytes() for path in tmp_path.iterdir() if path.is_file()}
    version = '0.8.191' if case == 'downgrade' else '0.8.210'
    dmg, archive = synthetic(
        stage, version, cpu='cffaedfe07000001' if case == 'bad-cpu' else 'cffaedfe0c000001'
    )
    if case == 'failed-web':

        def fail(folder, name):
            if name == dmg:
                raise RuntimeError('public route failed')

        monkeypatch.setattr(vps, 'public_downloads', fail)
    if case == 'ok':
        vps.promote(tmp_path, stage, version)
        assert signed[-1] == dmg
        assert vps.latest(tmp_path) == version and (tmp_path / dmg).stat().st_nlink == 1
        old_sig = (tmp_path / (archive + '.sig')).read_bytes()
        for name in (dmg, archive):
            shutil.copyfile(tmp_path / name, stage / name)
        vps.promote(tmp_path, stage, version)
        (stage / dmg).write_bytes(b'changed')
        with pytest.raises(RuntimeError):
            vps.promote(tmp_path, stage, version)
        assert (tmp_path / (archive + '.sig')).read_bytes() == old_sig
    else:
        with pytest.raises(RuntimeError):
            vps.promote(tmp_path, stage, version)
        assert vps.latest(tmp_path) == '0.8.194'
    assert all(path.read_bytes() == data for path, data in before.items())


@pytest.mark.skipif(sys.version_info < (3, 11), reason='Mac tool requires Python 3.11')
def test_release_resume_rechecks_before_ssh(tmp_path, monkeypatch):
    version, commit = '0.8.210', 'a' * 40
    monkeypatch.setattr(mac, '__file__', str(tmp_path / 'scripts/takt-mac.py'))
    monkeypatch.setattr(mac, 'CACHE', tmp_path)
    monkeypatch.setattr(mac.platform, 'system', lambda: 'Darwin')
    monkeypatch.setattr(mac.platform, 'machine', lambda: 'arm64')
    monkeypatch.setattr(mac, 'git', lambda *args: commit if args[0] == 'rev-parse' else '')
    monkeypatch.setattr(mac, 'preflight', lambda env: pytest.fail('unnecessary rebuild'))
    monkeypatch.setattr(mac.subprocess, 'Popen', lambda *a, **kw: pytest.fail('unexpected SSH'))
    monkeypatch.setattr(sys, 'argv', ['takt-mac.py', '--release'])
    monkeypatch.chdir(tmp_path)
    Path('package.json').write_text(json.dumps(dict(version=version)))
    mac.GATE.parent.mkdir()
    mac.OUT.mkdir(parents=True)
    synthetic(mac.OUT, version)
    mac.GATE.write_text(json.dumps(dict(commit=commit, version=version, nativeTests=True)))
    mac.RECEIPT.write_text(json.dumps(mac.output_manifest(version, commit)))
    (mac.OUT / vps.names(version)[0]).write_bytes(b'changed')
    with pytest.raises(RuntimeError, match='изменилось'):
        mac.run()


def test_no_ssh_for_incomplete_build_or_changed_package(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(mac.subprocess, 'Popen', lambda *a, **kw: pytest.fail('unexpected SSH'))
    version = '0.8.210'
    commit = 'b' * 40
    with pytest.raises(RuntimeError):
        mac.publish(version, commit)
    mac.GATE.parent.mkdir()
    mac.OUT.mkdir(parents=True)
    synthetic(mac.OUT, version)
    mac.GATE.write_text(json.dumps(dict(commit=commit, version=version, nativeTests=False)))
    with pytest.raises(RuntimeError):
        mac.output_manifest(version, commit)
    if sys.version_info < (3, 11):
        return
    mac.GATE.write_text(json.dumps(dict(commit=commit, version=version, nativeTests=True)))
    meta = mac.output_manifest(version, commit)
    mac.RECEIPT.write_text(json.dumps(meta))
    (mac.OUT / vps.names(version)[0]).write_bytes(b'changed')
    with pytest.raises(RuntimeError):
        mac.publish(version, commit)


@pytest.mark.parametrize('case', ['ok', 'bad-name', 'short', 'extra', 'hash'])
def test_mac_transport_checks_both_files(tmp_path, case):
    version = '0.8.210'
    records = [
        [name, len(block), hashlib.sha256(block).hexdigest()]
        for name, block in zip(vps.names(version), (b'dmg', b'tar'))
    ]
    stream = io.BytesIO({'short': b'dmgta', 'extra': b'dmgtar!', 'hash': b'dmgbad'}.get(case, b'dmgtar'))
    if case == 'bad-name':
        records[0][0] = '../unsafe'
    if case == 'ok':
        vps.receive_files(tmp_path, version, records, stream)
        assert (tmp_path / records[1][0]).read_bytes() == b'tar'
    else:
        with pytest.raises(RuntimeError):
            vps.receive_files(tmp_path, version, records, stream)
