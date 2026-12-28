"""VPS end of the macOS-only publisher. No service restart or deletion of previous versions."""

from base64 import b64encode, b64decode
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

STAGING = Path("/var/lib/takt-release-review")
SIGNING = Path("/root/.config/takt/release-signing/desktop-updater.json")
CONTAINER = "takt-messenger"
PUBLIC = 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI3OEI3MkM1N0I1MENFOUEKUldTYXpsQjd4WEtMdHd3aE9TbER0N2ppWGc5bjNjaXY2N2NnUkpzVGhEZnRsUGRuS3M0a3g3L3oK'


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def package(folder, name, limit):
    path = folder / name
    check(
        not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= limit,
        'Проверьте наличие и размер ' + name,
    )
    return path


def verify_mac(folder, name):
    public = PUBLIC
    path = package(folder, name, 250 << 20)
    signature = package(folder, name + '.sig', 16384)
    pub = b64decode(b64decode(public).splitlines()[1])
    lines = b64decode(signature.read_bytes().strip(), validate=True).splitlines()
    check(len(lines) == 4 and lines[2].startswith(b'trusted comment: '), 'Формат подписи')
    sig = b64decode(lines[1], validate=True)
    check(len(sig) == 74 and sig[2:10] == pub[2:10] and sig[:2] in (b'ED', b'Ed'), 'Другой ключ или алгоритм')
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    key = Ed25519PublicKey.from_public_bytes(pub[10:])
    key.verify(b64decode(lines[3], validate=True), sig[10:] + lines[2][len(b'trusted comment: ') :])
    if sig[:2] == b'ED':
        h = hashlib.blake2b()
        with path.open('rb') as f:
            for part in iter(lambda: f.read(262144), b''):
                h.update(part)
        payload = h.digest()
    else:
        check(path.stat().st_size <= 48 << 20, 'Недостаточно памяти для старого формата')
        payload = path.read_bytes()
    key.verify(sig[10:], payload)


def protected(path, directory=False):
    info = path.lstat()
    valid = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    check(
        valid
        and info.st_uid == os.geteuid()
        and not info.st_mode & 0o077
        and path.is_absolute()
        and path.resolve() == path,
        "Проверьте владельца и права " + str(path),
    )


def unpack(value):
    return b64decode(b64decode(value).splitlines()[1], validate=True)


def mac_key():
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    protected(SIGNING)
    d = json.loads(SIGNING.read_bytes())
    pub = d['publicKey'].strip()
    check(
        hashlib.sha256(pub.encode()).hexdigest()
        == '6cbd56368eabc526dda8da1f0030f805f00e0d39817d143f5c07ac6999a3f210',
        'Чужой публичный ключ',
    )
    p, k = unpack(pub), unpack(d['privateKey'])
    check(
        len(k) == 158 and k[:6] == b'EdScB2' and k[38:54] == bytes.fromhex('00001000000000000000000200000000'),
        'Другие параметры ключа',
    )
    pad = hashlib.scrypt(d['password'].encode(), salt=k[6:38], n=32768, r=8, p=1, dklen=104, maxmem=48 << 20)
    x = bytes(a ^ b for a, b in zip(k[54:], pad))
    check(hashlib.blake2b(b'Ed' + x[:72], digest_size=32).digest() == x[72:], 'Ошибка пароля или ключа')
    check(p == b'Ed' + x[:8] + x[40:72], 'Ключи не совпадают')
    key = Ed25519PrivateKey.from_private_bytes(x[8:40])
    return key, p[2:10]


def digest(path, algorithm=hashlib.sha256):
    h = algorithm()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(262144), b''):
            h.update(block)
    return h.digest()


def sign_mac(folder, name, version):
    archive = folder / name
    with tarfile.open(archive, 'r:gz') as tar:
        plists = [m for m in tar if m.name == 'Такт.app/Contents/Info.plist']
        check(len(plists) == 1 and plists[0].isfile() and plists[0].size < 1048576, 'Info.plist')
        meta = plistlib.loads(tar.extractfile(plists[0]).read())
        check(
            meta['CFBundleIdentifier'] == 'chat.meguneri.takt'
            and meta['CFBundleShortVersionString'] == version,
            'Bundle/version mismatch',
        )
        executable = meta['CFBundleExecutable']
        check(executable and '/' not in executable, 'Invalid executable')
        info = tar.getmember('Такт.app/Contents/MacOS/' + executable)
        check(info.isfile(), 'Expected a regular Mac executable')
        with tar.extractfile(info) as binary:
            check(binary.read(8) == bytes.fromhex('cffaedfe0c000001'), 'Expected ARM64 executable')
    key, kid = mac_key()
    signature = key.sign(digest(archive, hashlib.blake2b))
    comment = f'timestamp:{int(time.time())}\tfile:{name}\thashed'.encode()
    lines = [
        b'untrusted comment: signature from minisign secret key',
        b64encode(b'ED' + kid + signature),
        b'trusted comment: ' + comment,
        b64encode(key.sign(signature + comment)),
    ]
    (folder / (name + '.sig')).write_bytes(b64encode(b'\n'.join(lines) + b'\n'))
    verify_mac(folder, name)


ROUTE_CHECK = """
import sys,json
from flask import Flask
from takt_downloads import register_download_routes
app=Flask('release_check')
app.config['PRIVATE_DOWNLOAD_FOLDER']='/data/downloads'
register_download_routes(app,release='test',origin='https://151.243.181.177',login_required=lambda f:f,
    csrf_required=lambda f:f,current_user_id=lambda:None,enforce_request_limit=None,client_network_address=None)
client=app.test_client()
previous,version,filename=sys.argv[1:]
url='/api/app-updates/desktop/darwin/aarch64/'
response=client.get(url+'0.0.0')
update=response.get_json()
if client.get(url+version).status_code!=204:
    raise RuntimeError('Wrong latest version')
if response.status_code!=200 or update['version']!=version or not update['url'].endswith('/'+filename):
    raise RuntimeError('incorrect update route')
if previous and previous!=version:
    upgrade=client.get(url+previous)
    if upgrade.status_code!=200 or upgrade.get_json()!=update:
        raise RuntimeError('Wrong upgrade from previous release')
print(json.dumps(update))
"""


def public_downloads(folder, *names):
    from urllib import request

    base = 'https://auth.aestryon.com/downloads'

    class RejectRedirects(request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None

    opener = request.build_opener(RejectRedirects)
    try:
        with opener.open(request.Request(base, headers={'Cache-Control': 'no-cache'}), timeout=15) as page:
            check(page.status == 200 and page.geturl() == base, 'Страница загрузок недоступна')
            html = page.read(512 * 1024)
        for name in names:
            check(
                ('href="/downloads/files/' + name + '"').encode('ascii') in html,
                'На странице загрузок нет ' + name,
            )
            url = base + '/files/' + name
            req = request.Request(url, headers={'Range': 'bytes=0-31', 'Cache-Control': 'no-cache'})
            with opener.open(req, timeout=15) as response, (folder / name).open('rb') as original:
                check(
                    response.geturl() == url
                    and response.status == 206
                    and response.headers.get('Content-Range')
                    == 'bytes 0-31/%d' % os.fstat(original.fileno()).st_size
                    and response.read(33) == original.read(32),
                    'Не подтверждена загрузка ' + name,
                )
        print('Проверены публичные ссылки без входа', *names, flush=True)
    except OSError as e:
        raise RuntimeError(
            'Проверка публичной страницы загрузок не прошла (' + str(getattr(e, 'code', type(e).__name__)) + ')'
        ) from None


def inspect(field):
    return subprocess.check_output(['docker', 'inspect', '-f', field, CONTAINER], timeout=15, text=True).strip()


def downloads():
    check(inspect("{{.State.Health.Status}}") == "healthy", "Контейнер Такта не готов")
    source = inspect('{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}')
    path = Path(source) / "downloads"
    check(path.is_absolute() and path.is_dir() and path.resolve() == path, "Нет каталога выдачи на томе Такта")
    return path


def names(version):
    return tuple('Takt-' + version + '-macos-arm64.' + ext for ext in ('dmg', 'app.tar.gz'))


def version_tuple(version):
    check(re.fullmatch(r'(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){2}', version), 'Неверная версия')
    return tuple(map(int, version.split('.')))


def latest(folder):
    versions = {
        f.name.split('-')[1]
        for f in folder.iterdir()
        if re.fullmatch(r'Takt-\d+\.\d+\.\d+-macos-arm64\.(dmg|app\.tar\.gz(?:\.sig)?)', f.name)
    }
    check(versions, 'Не найден предыдущий выпуск для Apple Silicon')
    return max(versions, key=version_tuple)


def verify_distribution(folder, version, previous=''):
    dmg, archive = names(version)
    package(folder, dmg, 250 << 20)
    verify_mac(folder, archive)
    result = subprocess.run(
        ['docker', 'exec', '-i', CONTAINER, 'python', '-', previous, version, archive],
        input=ROUTE_CHECK,
        capture_output=True,
        text=True,
        timeout=90,
    )
    check(result.returncode == 0, 'Не прошла проверка обновления ' + version)
    check(
        json.loads(result.stdout)['signature'] == (folder / (archive + '.sig')).read_text().strip(),
        'Подпись не совпадает с ответом сервера',
    )
    public_downloads(folder, dmg)


def sync_directory(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def promote(folder, stage, version):
    previous = latest(folder)
    check(version_tuple(version) >= version_tuple(previous), 'На сервере уже есть более новая версия')
    verify_distribution(folder, previous)
    dmg, archive = names(version)
    if previous == version:
        check(
            all(digest(folder / p) == digest(stage / p) for p in (dmg, archive)),
            'Эта версия уже опубликована с другими файлами',
        )
        print('Этот выпуск уже доступен. Проверены подпись и загрузки.')
        return
    sign_mac(stage, archive, version)
    added = []
    try:
        # Single links only. The API sees the new update once it has a signature.
        for name in (archive + '.sig', archive, dmg):
            source = stage / name
            source.chmod(0o644)
            with source.open('rb') as stream:
                os.fsync(stream.fileno())
            original = source.stat()
            os.link(source, folder / name, follow_symlinks=False)
            added.append((folder / name, original))
            source.unlink()
        sync_directory(folder)
        verify_distribution(folder, version, previous)
    except BaseException:
        for path, identity in reversed(added):
            if path.exists() and not path.is_symlink() and os.path.samestat(path.stat(), identity):
                path.unlink()
        sync_directory(folder)
        check(latest(folder) == previous, 'Проверьте предыдущую версию на VPS')
        raise


def receive_files(stage, version, records, stream):
    check([p[0] for p in records] == list(names(version)), 'Неверный набор файлов macOS')
    for name, size, sha in records:
        check(0 < size <= 250 << 20, 'Неверный размер файла')
        path = stage / name
        with path.open('xb') as dest:
            remaining = size
            while remaining:
                data = stream.read(min(remaining, 262144))
                check(data, 'Загрузка прервана')
                dest.write(data)
                remaining -= len(data)
        check(digest(path).hex() == sha, 'Хеш файла не совпал')
    check(not stream.read(1), 'Лишние данные в конце передачи')


def receive(version, records):
    import fcntl
    import resource

    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    version_tuple(version)
    STAGING.mkdir(mode=0o700, exist_ok=True)
    protected(STAGING, True)
    with (STAGING / 'publish.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        folder = downloads()
        check(
            shutil.disk_usage(folder).free > (1 << 30) + sum(p[1] for p in records),
            'Недостаточно места на VPS для выпуска macOS',
        )
        with tempfile.TemporaryDirectory(dir=folder, prefix='.takt-macos-') as tmp:
            receive_files(Path(tmp), version, records, sys.stdin.buffer)
            promote(folder, Path(tmp), version)
        print('Такт', version, 'macOS arm64 · https://auth.aestryon.com/downloads')
        for name, _, sha in records:
            print(name, 'SHA256', sha)
        print('Свободно на VPS %.2f ГиБ' % (shutil.disk_usage(folder).free / 2**30))
