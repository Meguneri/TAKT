"""Publish only the checked Takt 0.8.197 x64 installer. Signing stays on the trusted Takt host."""
import base64
import contextlib
import hashlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from base64 import b64decode, b64encode, b64decode as decode
from pathlib import Path

VERSION = "0.8.197"
COMMIT = "ffdd159b3f864016ab03c8d1c649d1b3081ba5e1"
NAME = "Takt-" + VERSION + "-windows-x64-setup.exe"
SIZE = 37221137
SHA = "b70639d997c8f66aa7574db903b1741241a06c726f509a29ac3223e4ff5b9c7a"
API_NAME = "Takt-0.8.197-server-only.tar.gz"
API_SIZE = 97885
API_SHA = "3090b7e9d952b494eb94d0cb40d4b552aebdff41ada23c4c38128d1d8c6700d8"
BASE = {
    ".dockerignore": "3da343a3a3dcacc8dd3a1d0277c18b9fa600776abeb3a452bfd9fb52423610af",
    "Dockerfile": "21ece67fd2cb3afaf83aec6842d6f70e977b84443b5524faf5a8940e8052b787",
    "app.py": "305dbe08a965d11506f39f3c9004e2ee3d5705bcb2222804af4b9fdd1e5ffc29",
    "docker-compose.vps.yml": "f9278730dc2d14d2abaebe88f872ab9acf71ddd5f593bb034c23f30d94043267",
    "requirements.txt": "b1fda70cbb7dfadda46aeac3d80ba759b99332916409667b833d84b0a6dd2549",
    "scripts/takt-data.py": "97bf2bd254d93c7db1c2fdb3bb8e51e58eb86f704e5312d22e1c54fe5832a92c",
    "takt_aestryon.py": "e1b1701a4ad897976f9008fb8f06019d90d2bd515cf081a9edb2b634c92fc04e",
    "takt_attachment_routes.py": "ebb736fedb3cf6ffd4c4ada8540ef07f91b861ba7d47618d3cc7390e751220af",
    "takt_conversation_reads.py": "f3f55b55e7a76f146edff20fe195d20af344154f9afe4ad60d05091e5ddac7cc",
    "takt_downloads.py": "b6b8e94e49c0f5ecb0dfb6585011755b1372aa4109a8c403ee3eece39f05cae0",
    "takt_maintenance.py": "1e2503594423541863ac2c0df70adc9cea345a4e61bb126eb90b73eb9986ad65",
    "takt_media.py": "0b46bc825c8180b7765667726d5818a68632555e6a1bcebe38e66d9352cf7423",
    "takt_state_routes.py": "6d041f5dd849be0b90755c4177856edb8f5547cd7d9a0b2bfa6d1e7cf4264b04"
}
NEW = {
    "Dockerfile": "ef8058266db91212f5004dcddbb931b3713b8cd18a55871be1b65694e0842360",
    "app.py": "ab44359074cd7c2397c82c1552a6ffc09990d3ebae6923eabadaa5aaab6cf849",
    "takt_aestryon.py": "d0ee781a678d2facc27b2dbfdf4d58e2102a960a64f9ff704793a1e0885801a6",
    "takt_attachment_routes.py": "c40cc1c4cfa05f3356e2007c2f7ff01d2ba5a8d6d16b338742e4819b3f59a6e3",
    "takt_chat_access.py": "f4ae153fc727648e529ff93683b443932dbdbf357083cc5f8b15b35b17bad775",
    "takt_chat_summaries.py": "07aea7db79452835afd9e9aae6e37ff73ddae054da4232e9f2c0e76dd40cb238",
    "takt_conversation_reads.py": "e82112bab6de239e1f92ac15439a2d59e6a79a684416654dcc1b02eb9cd8e5c0",
    "takt_group_routes.py": "5c0f955c97c9023aa1ee4ecd604dbe8feaccd471f608a315fe881c87fe23e98f",
    "takt_media.py": "c0055550adfcee7ad2b52cea2c03129c510136bd8a64917722084c8d1478fdc6",
    "takt_message_actions.py": "d8de1d5fd04292aec645997c1bab456c5c3315e9fa0c20f4572d71943079fbc4",
    "takt_message_content.py": "2fd77efba15c5f58bc30e62cda867828e8e30acfade615070079dcd692a01393",
    "takt_message_publish.py": "40ff71fafa0d810ba5923d8f12dcb0bd65d78fa3b782b19ac9347949eaaad23c",
    "takt_message_rows.py": "39837c46daba886aeec9e88b6d544c559afb8d7a809449146b9591065e8626a0",
    "takt_search_routes.py": "22f0dabe7cbd1e954a822c9f448afb802fa5435663a2c906fce09cfdb7af9e2b",
    "takt_state_routes.py": "f91a83b0185d64a874a217df521d72805c2ae8f50cf82124a3772f1abc13fb26"
}
PUBLIC = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI3OEI3MkM1N0I1MENFOUEKUldTYXpsQjd4WEtMdHd3aE9TbER0N2ppWGc5bjNjaXY2N2NnUkpzVGhEZnRsUGRuS3M0a3g3L3oK"
STAGING = Path("/var/lib/takt-release-review")
SIGNING = Path("/root/.config/takt/release-signing/desktop-updater.json")
CONTAINER = "takt-messenger"
ORIGIN = "https://151.243.181.177"
WINDOWS = re.compile(r"Takt-(\d{1,3}\.\d{1,3}\.\d{1,3})-windows-x64-setup\.exe")
# Same private-key format, trusted-comment verification and signature as takt-mac-196.py.
# The key is read only on the VPS. No production signing data is present in this file.
def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def package(folder, name, limit):
    path = folder / name
    check(not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= limit,
          'Проверьте наличие и размер ' + name)
    return path

def verify_signature(folder, name, public=PUBLIC):
    path = package(folder, name, 250 << 20)
    signature = package(folder, name + '.sig', 16384)
    pub = b64decode(b64decode(public).splitlines()[1])
    lines = b64decode(signature.read_bytes().strip(), validate=True).splitlines()
    check(len(lines)==4 and lines[2].startswith(b'trusted comment: '), 'Формат подписи')
    sig = b64decode(lines[1], validate=True)
    check(len(sig)==74 and sig[2:10]==pub[2:10] and sig[:2] in (b'ED',b'Ed'), 'Другой ключ или алгоритм')
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    key = Ed25519PublicKey.from_public_bytes(pub[10:])
    key.verify(b64decode(lines[3],validate=True),sig[10:]+lines[2][len(b'trusted comment: '):])
    if sig[:2]==b'ED':
        h = hashlib.blake2b()
        with path.open('rb') as f:
            for part in iter(lambda:f.read(262144),b''):
                h.update(part)
        payload = h.digest()
    else:
        check(path.stat().st_size <= 48 << 20, 'Недостаточно памяти для старого формата')
        payload = path.read_bytes()
    key.verify(sig[10:],payload)

def unpack(value):
    return decode(decode(value).splitlines()[1], validate=True)

def signing_key():
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    d = json.loads(SIGNING.read_bytes())
    pub = d['publicKey'].strip()
    check(hashlib.sha256(pub.encode()).hexdigest() == '6cbd56368eabc526dda8da1f0030f805f00e0d39817d143f5c07ac6999a3f210', 'Чужой публичный ключ')
    p, k = unpack(pub), unpack(d['privateKey'])
    check(len(k)==158 and k[:6]==b'EdScB2' and k[38:54]==bytes.fromhex('00001000000000000000000200000000'), 'Другие параметры ключа')
    pad = hashlib.scrypt(d['password'].encode(), salt=k[6:38], n=32768, r=8, p=1, dklen=104, maxmem=48<<20)
    x = bytes(a^b for a,b in zip(k[54:],pad))
    check(hashlib.blake2b(b'Ed'+x[:72],digest_size=32).digest()==x[72:], 'Ошибка пароля или ключа')
    check(p == b'Ed'+x[:8]+x[40:72], 'Ключи не совпадают')
    key = Ed25519PrivateKey.from_private_bytes(x[8:40])
    return key,p[2:10]

def digest(path, algorithm=hashlib.sha256):
    h = algorithm()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(262144), b''):
            h.update(block)
    return h.digest()

def protected(path, directory=False):
    info = path.lstat()
    valid = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    check(valid and info.st_uid == os.geteuid() and not info.st_mode & 0o077 and
          path.is_absolute() and path.resolve() == path, "Проверьте владельца и права " + str(path))


def sign_windows(folder):
    archive = folder / NAME
    check(archive.stat().st_size == SIZE and digest(archive).hex() == SHA,
          "Хеш установщика не совпадает с проверенной сборкой")
    protected(SIGNING)
    key,kid=signing_key()
    signature=key.sign(digest(archive,hashlib.blake2b))
    comment=f'timestamp:{int(time.time())}\tfile:{NAME}\thashed'.encode()
    lines=[b'untrusted comment: signature from minisign secret key',b64encode(b'ED'+kid+signature),
           b'trusted comment: '+comment,b64encode(key.sign(signature+comment))]
    (folder/(NAME+'.sig')).write_bytes(b64encode(b'\n'.join(lines)+b'\n'))
    verify_signature(folder, NAME)


def run(*cmd, data=None, cwd=None, timeout=90):
    # The Compose env and signer diagnostics must not reach a terminal/log.
    result = subprocess.run(cmd, input=data, cwd=cwd, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=timeout)
    check(result.returncode == 0, "Не выполнена проверка " + " ".join(cmd[:2]) +
          " (код " + str(result.returncode) + ")")
    return result.stdout.decode("utf-8").strip()


def inspect(field):
    return run("docker", "inspect", "-f", field, CONTAINER)


def in_app(script, *args, timeout=90):
    return run("docker", "exec", "-i", CONTAINER, "python", "-", *args,
               data=script.encode("utf-8"), timeout=timeout)


def downloads():
    check(inspect("{{.State.Health.Status}}") == "healthy", "Контейнер Такта не готов")
    source = inspect('{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}')
    path = Path(source) / "downloads"
    check(path.is_absolute() and path.is_dir() and path.resolve() == path, "Нет каталога выдачи на томе Такта")
    return path


# Use a separate Flask app, without writing to live users, sessions or messages.
# The production HTTP listener must independently reject unauthenticated updates.
ROUTE = r"""
from flask import Flask
from takt_downloads import register_download_routes
from urllib import error, request
import hashlib, json, sys
from pathlib import Path

name, origin, latest = sys.argv[1:]
version = name.split("-")[1]
app = Flask("verify_windows")
app.config["PRIVATE_DOWNLOAD_FOLDER"] = "/data/downloads"
register_download_routes(app, release="check", origin=origin, login_required=lambda f:f,
    csrf_required=lambda f:f, current_user_id=lambda:None, enforce_request_limit=None, client_network_address=None)
client = app.test_client()
route = "/api/app-updates/desktop/windows/x86_64/"
url = "/api/app-updates/desktop/files/" + name
def require(ok):
    if not ok: raise ValueError("Update check failed")
def get(path, status, **opts):
    response = client.get(path, **opts)
    require(response.status_code == status and "no-store" in response.headers.get("Cache-Control",""))
    return response
full = get(url, 200, buffered=False)
h = hashlib.sha256()
size = 0
with full:
    for part in full.response:
        h.update(part)
        size += len(part)
byte_range = get(url, 206, headers={"Range":"bytes=0-31"})
require(byte_range.headers["Content-Range"] == "bytes 0-31/" + str(size))
with (Path("/data/downloads") / name).open("rb") as stream:
    require(byte_range.data == stream.read(32))
if latest == "yes":
    for current in (["0.0.0","0.8.191"] if version=="0.8.197" else ["0.0.0"]):
        record = get(route+current, 200).get_json()
        require(record["version"]==version and record["url"]==origin+url)
        require(record["signature"]==(Path("/data/downloads")/(name+".sig")).read_text().strip())
    get(route+version,204)
    info = get("/api/app-updates/windows",200).get_json()["update"]
    require(info == {"version":version, "sha256":h.hexdigest(), "size":size})
    local = request.build_opener(request.ProxyHandler({}))
    with local.open("http://127.0.0.1:8000/internal/ready",timeout=8) as r:
        require(r.status == 200)
    for path in (route+"0.8.191",url):
        try: local.open("http://127.0.0.1:8000"+path,timeout=8)
        except error.HTTPError as e: require(e.code == 401)
        else: raise RuntimeError("authentication required")
print(json.dumps([size,h.hexdigest()]))
"""


def check_route(folder, name, latest=True):
    verify_signature(folder, name)
    expected = [(folder / name).stat().st_size, digest(folder / name).hex()]
    received = json.loads(in_app(ROUTE, name, ORIGIN, "yes" if latest else "no", timeout=160))
    check(received == expected, "Хеш скачанного пакета отличается от установленного на VPS")
    if name == NAME:
        check(expected == [SIZE, SHA], "Эта версия уже занята другой сборкой")


def versions(folder):
    known = []
    for path in folder.iterdir():
        match = WINDOWS.fullmatch(path.name)
        if match:
            parts = tuple(map(int, match.group(1).split(".")))
            check(match.group(1) == ".".join(map(str, parts)), "Неоднозначная версия Windows")
            known.append((parts, path.name))
    check(known, "Нет предыдущей версии Windows")
    known.sort(reverse=True)
    check((0, 8, 191) <= known[0][0] <= (0, 8, 197), "На сервере неожиданная версия Windows")
    current = known[0][1]
    check_route(folder, current)
    if current == NAME:
        check(len(known) >= 2, "Не найден предыдущий установщик")
        check_route(folder, known[1][1], False)
    else:
        check(not os.path.lexists(folder / (NAME + ".sig")), "На сервере уже есть подпись 0.8.197 без EXE")
    return current


SERVER_STATE = r"""
import hashlib,json,sqlite3,sys
from pathlib import Path
with sqlite3.connect('file:/data/takt.sqlite3?mode=ro',uri=True,timeout=12) as db:
    if db.execute('pragma quick_check(1)').fetchone()!=('ok',) or db.execute('pragma foreign_key_check').fetchone():
        raise RuntimeError("Database integrity")
    version=db.execute('pragma user_version').fetchone()[0]
files={}
for name in sys.argv[1:]:
    file=Path('/app')/name
    if file.is_symlink():
        raise ValueError("Unexpected server link")
    files[name]=hashlib.sha256(file.read_bytes().replace(b'\r\n',b'\n')).hexdigest() if file.is_file() else None
print(json.dumps([version,files]))
"""

SPACE = r"""
import sys,os
from pathlib import Path
fields=os.statvfs('/data')
available=fields.f_bavail*fields.f_frsize
needed=2*Path('/data/takt.sqlite3').stat().st_size + 512*1024**2
if sys.argv[1]=='backup':
    needed+=4*1024**3+sum(p.stat().st_size for p in Path('/data/uploads').rglob('*') if p.is_file())
print(int(available>needed))
"""


def server_version():
    runtime=sorted(n for n in set(NEW)|set(BASE) if n.endswith(".py"))
    schema, state = json.loads(in_app(SERVER_STATE, *runtime, timeout=300))
    check(schema in (42, 44), "Схема сервера неожиданная. Проверьте версию перед выпуском")
    reference = {**BASE, **NEW} if schema == 44 else BASE
    for name in runtime:
        if name=="takt_aestryon.py" and state.get(name)==NEW[name]:
            continue
        check(name in state and state[name]==reference.get(name),
              "Версия модулей API не совпала с проверенной. Отличается " + name + ". Публикация остановлена.")
    return schema


def current_source():
    current = Path(inspect('{{index .Config.Labels "com.docker.compose.project.working_dir"}}'))
    project = inspect('{{index .Config.Labels "com.docker.compose.project"}}')
    check(re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project), "Неизвестный проект Compose")
    check(current.is_absolute() and current.resolve() == current and current.is_dir()
          and current.parent == Path("/opt/takt/releases"), "Проверьте путь активного релиза")
    active = current.parent.parent / "current"
    check(active.is_symlink() and active.resolve() == current, "Ссылка current не совпала с рабочим контейнером")
    env_file = current / ".env"
    check(env_file.is_file() and not env_file.is_symlink(), "В активном релизе нет штатного .env")
    for name, value in BASE.items():
        source = current / name
        allowed = (value, NEW[name]) if name=="takt_aestryon.py" else (value,)
        check(source.is_file() and source.resolve()==source and
              hashlib.sha256(source.read_bytes().replace(b"\r\n",b"\n")).hexdigest() in allowed,
              "Отличается серверный файл " + name + ". Нужна проверка актуального кода")
    for name in set(NEW)-set(BASE):
        check(not os.path.lexists(current/name), "Уже существует новый модуль "+name+". Автозамена запрещена")
    # Never follow a link out of the release or overwrite unexpected overlay changes.
    check(not any(p.is_symlink() for p in current.rglob("*")), "В исходниках обнаружена символическая ссылка")
    return current, project, active


def apply_modules(directory, data):
    check(len(data)==API_SIZE and hashlib.sha256(data).hexdigest()==API_SHA, "Архив API изменён")
    with tarfile.open(mode="r:gz", fileobj=io.BytesIO(data)) as tar:
        files = tar.getmembers()
        check(sorted(m.name for m in files) == sorted(NEW), "Неверный состав API")
        for member in files:
            check(member.isfile() and 0 < member.size < (2 << 20), "Неверный тип файла API")
            content = tar.extractfile(member).read()
            check(hashlib.sha256(content).hexdigest() == NEW[member.name], "Неверный хеш " + member.name)
            target = directory / member.name
            check(target.resolve()==target and target.parent==directory, "Непредвиденный путь API")
            if member.name in BASE:
                check(target.is_file(), "Нет файла для обновления " + member.name)
                target.write_bytes(content)
            else:
                with target.open("xb") as new_file:
                    new_file.write(content)
            target.chmod(0o644)


def wait_healthy():
    for attempt in range(32):
        try:
            status = inspect("{{.State.Health.Status}}")
        except RuntimeError:
            status = "starting"
        if status=="healthy":
            return
        if status=="unhealthy":
            break
        time.sleep(3)
    raise RuntimeError("Контейнер не прошёл проверку готовности")


def update_api(data):
    current, project, active = current_source()
    original_id = inspect("{{.Id}}")
    original_image = inspect("{{.Image}}")
    check(re.fullmatch(r"sha256:[a-f0-9]{64}", original_image), "Неизвестный образ")
    check(in_app(SPACE,"backup") == "1", "Не хватает места для резервной копии и миграции")
    directory = Path(tempfile.mkdtemp(dir=current.parent, prefix=COMMIT[:7]+"-release-"))
    shutil.copytree(current, directory, dirs_exist_ok=True)
    directory.chmod(0o700)
    (directory / ".env").chmod(0o600)
    apply_modules(directory, data)
    (directory/".takt-windows-api-197").write_text(COMMIT+"\n",encoding="ascii")

    def compose(root, *args, timeout=120):
        return run("docker","compose","-p",project,"-f","docker-compose.vps.yml",*args,cwd=root,timeout=timeout)

    def config(root):
        # No env value, token, or resolved Compose config goes to the log.
        settings = json.loads(compose(root,"config","--format","json"))
        check(list(settings["services"])==["takt"],"Нештатные сервисы Compose")
        service = settings["services"]["takt"]
        check(service["image"]=="takt-messenger:latest" and service["container_name"]==CONTAINER,
              "Неизвестный образ Такта")
        check(Path(service["build"]["context"]).resolve()==root,"Иной каталог сборки")
        service["build"]["context"] = "."
        configured = service["environment"]
        running = dict(item.split("=",1) for item in json.loads(inspect("{{json .Config.Env}}")) if "=" in item)
        check(all(running.get(k)==str(v) for k,v in configured.items()),"Конфигурация отличается от рабочего контейнера")
        return settings

    check(config(current)==config(directory), "Конфигурация новой версии изменилась")
    backup = "/data/backups/pre-deploy-" + directory.name + "-" + time.strftime("%Y%m%dT%H%M%SZ",time.gmtime()) + ".takt-backup.zip"
    print("Создаю и проверяю резервную копию истории и вложений…",flush=True)
    run("docker","exec",CONTAINER,"python","scripts/takt-data.py","backup","--database","/data/takt.sqlite3",
        "--uploads","/data/uploads","--output",backup,timeout=7200)
    print("Проверенная копия",backup,flush=True)
    print("Обновляю API сервера 0.8.188. Веб-интерфейс останется прежним.",flush=True)
    compose(directory,"build",timeout=3600)
    check(in_app(SPACE,"switch")=="1", "Недостаточно места для обновления сервера")
    check(inspect("{{.Id}}")==original_id and active.resolve()==current and server_version()==42,
          "Параллельно изменился действующий релиз")
    try:
        compose(directory,"up","-d","--no-build",timeout=300)
        wait_healthy()
        check(server_version()==44, "Неверная схема или версия API после запуска")
    except BaseException:
        # Refuse to start old code on a changed or unknown schema. Never restore data automatically.
        try:
            schema = in_app("import sqlite3; print(sqlite3.connect('file:/data/takt.sqlite3?mode=ro',uri=True).execute('pragma user_version').fetchone()[0])")
        except Exception:
            schema = "unknown"
        if schema == "42":
            run("docker","image","tag",original_image,"takt-messenger:latest")
            compose(current,"up","-d","--no-build",timeout=300)
            wait_healthy()
            print("Схема осталась прежней. Восстановлен старый контейнер.",flush=True)
        else:
            print("Схема изменилась или недоступна. Автооткат БД отключён. Проверьте",backup,flush=True)
        raise
    check(active.is_symlink() and active.resolve()==current, "Ссылка на релиз изменилась")
    link = directory.parent.parent / (".current-"+directory.name)
    link.symlink_to(directory, target_is_directory=True)
    os.replace(link,active)
    print("Схема 44 и новый API проверены. Сохранён старый релиз",current,flush=True)


@contextlib.contextmanager
def private_stage(parent):
    path = Path(tempfile.mkdtemp(dir=parent,prefix=".takt-win197-"))
    protected(path, True)
    try:
        yield path
    finally:
        # Only files this operation created. No cache or previous release cleanup.
        for filename in (NAME, NAME+".sig"):
            (path/filename).unlink(missing_ok=True)
        path.rmdir()


def sync_dir(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(folder, stage, previous):
    check(versions(folder)==previous, "Канал Windows изменился до публикации")
    check(shutil.disk_usage(folder).free > (1<<30)+SIZE, "Недостаточно места на томе загрузок")
    created=[]
    with private_stage(folder) as tmp:
        for filename in (NAME+".sig", NAME):
            path = tmp / filename
            shutil.copyfile(stage / filename, path)
            check(digest(path)==digest(stage / filename), "Копия на томе загрузок повреждена")
            path.chmod(0o644)
            with path.open("rb") as f:
                os.fsync(f.fileno())
        verify_signature(tmp, NAME)
        try:
            for filename in (NAME+".sig", NAME):
                os.link(tmp/filename, folder/filename, follow_symlinks=False)
                created.append(filename)
            sync_dir(folder)
            check_route(folder, NAME)
            check_route(folder, previous, False)
            check(server_version()==44, "API изменился во время выпуска")
        except BaseException:
            for filename in reversed(created):
                candidate = folder/filename
                if not candidate.is_symlink() and candidate.exists() and candidate.samefile(tmp/filename):
                    candidate.unlink()
            sync_dir(folder)
            check_route(folder, previous)
            print("Проверка не прошла. Снова выдаётся", previous, flush=True)
            raise


def receive(stage, stream, with_api):
    with (stage/NAME).open("xb") as out:
        remaining = SIZE
        while remaining:
            block = stream.read(min(262144, remaining))
            check(block, "Передача EXE была прервана")
            out.write(block)
            remaining -= len(block)
    extra = stream.read(API_SIZE+1 if with_api else 1)
    if with_api:
        check(len(extra)==API_SIZE and hashlib.sha256(extra).hexdigest()==API_SHA, "Неверные данные архива API")
    else:
        check(not extra, "Лишние данные после EXE")
    check(digest(stage/NAME).hex()==SHA, "Установщик изменился при передаче")
    return extra


def remote(operation, with_api):
    import fcntl, resource
    check(os.geteuid()==0, "Нужен действующий административный доступ к VPS")
    check(operation in ("check", "publish", "verify"), "Неизвестное действие")
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    os.umask(0o077)
    if operation != "publish":
        folder=downloads()
        current=versions(folder)
        schema=server_version()
        if operation == "verify":
            check(current==NAME and schema==44, "Полная версия 0.8.197 пока не доступна")
            print("Проверено. Обновление 0.8.191 → 0.8.197, ответ 204 для последней версии, подпись и загрузка.")
        else:
            protected(SIGNING)
            check(json.loads(SIGNING.read_bytes())["publicKey"].strip()==PUBLIC,
                  "Комплект подписи принадлежит другому приложению")
            if schema==42:
                current_source()
                check(in_app(SPACE,"backup")=="1", "Не хватает места для резервной копии")
            print("Сервер готов. Действующая версия",current,"схема",schema,
                  "публичный ключ совпал. На сервере ничего не изменено.")
        return
    STAGING.mkdir(exist_ok=True,mode=0o700)
    protected(STAGING, True)
    check(shutil.disk_usage(STAGING).free>(1<<30)+SIZE,"Недостаточно места для приёма установщика")
    with (STAGING/"publish.lock").open("a") as lock, private_stage(STAGING) as stage:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        extra=receive(stage,sys.stdin.buffer,with_api)
        folder=downloads()
        previous=versions(folder)
        schema=server_version()
        print("Проверена выдача и подпись",previous,"схема",schema,flush=True)
        if previous==NAME and schema==44:
            print("Эта сборка уже опубликована. Пакет, подпись и предыдущий выпуск проверены.")
            return
        check(with_api or schema==44, "Для Избранного и напоминаний требуется переход с 42 на 44. Используйте --with-api")
        if previous!=NAME:
            sign_windows(stage)
            print("Подпись обновления проверена тем же ключом, что и предыдущая версия.",flush=True)
        if schema==42:
            update_api(extra)
        check(downloads()==folder and server_version()==44, "Проверьте том данных или API")
        if previous!=NAME:
            publish(folder,stage,previous)
        else:
            check_route(folder,NAME)
        print("Опубликовано и проверено на VPS", NAME, SHA, flush=True)


# LOCAL ENTRY POINT


def remote_code(operation, with_api):
    # Only this reviewed file goes to the remote interpreter. The EXE and optional
    # data archive travel separately on stdin and are hash checked at both ends.
    source = Path(__file__).read_text(encoding="utf-8").split("\n# LOCAL ENTRY POINT\n",1)[0]
    source += "\ntry:\n    remote("+repr(operation)+", "+repr(with_api)+")\n"
    source += """except Exception as e:
    label = str(e) if type(e) is RuntimeError else type(e).__name__
    if isinstance(e,FileNotFoundError) and e.filename==str(SIGNING):
        label = 'На VPS не найден прежний комплект подписи. Не создавайте новый ключ.'
    if isinstance(e,BlockingIOError): label = 'Уже идёт другая публикация'
    sys.exit('Выпуск не подтверждён. '+label)
"""
    return source


def command(operation, with_api, on_vps):
    import shlex, zlib
    source=remote_code(operation, with_api)
    if on_vps:
        check(sys.platform.startswith("linux"),"Режим --on-vps предназначен для сервера Linux")
        return [sys.executable,"-I","-c",source]
    if os.name == "nt":
        # Never run an ssh.exe from the extracted release or the current working directory.
        system = Path(os.environ.get("SystemRoot", r"C:\Windows"))
        git = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Git" / "usr" / "bin" / "ssh.exe"
        ssh = system / "System32" / "OpenSSH" / "ssh.exe"
        paths = (git, ssh) if os.getenv("SSH_AUTH_SOCK") else (ssh, git)
        binary = next((str(p) for p in paths if p.is_absolute() and p.is_file()), None)
    else:
        binary = shutil.which("ssh")
    check(binary, "Не найден OpenSSH. На Windows подходит также Git for Windows.")
    args=[binary,"-T","-o","StrictHostKeyChecking=yes","-o","ForwardAgent=no",
          "-o","ConnectTimeout=18","-o","ServerAliveInterval=20","-o","PreferredAuthentications=publickey",
          "-o","PasswordAuthentication=no","-o","ClearAllForwardings=yes"]
    key=Path.home()/".ssh"/"takt_vps_codex_ed25519"
    if key.is_file():
        args.extend(["-i",str(key),"-o","IdentitiesOnly=yes"])
    payload=base64.b64encode(zlib.compress(source.encode("utf-8"),9)).decode("ascii")
    program="import zlib,base64;exec(compile(zlib.decompress(base64.b64decode('"+payload+"')),'takt-windows-197.py','exec'))"
    args.extend(["root@151.243.181.177","python3 -I -c "+shlex.quote(program)])
    check(len(subprocess.list2cmdline(args))<30000,"Слишком длинная команда OpenSSH")
    return args


def main():
    import argparse
    parser=argparse.ArgumentParser(description="Такт 0.8.197 для Windows x64")
    group=parser.add_mutually_exclusive_group()
    group.add_argument("--check",action="store_true",help="Проверка без изменений на сервере (по умолчанию)")
    group.add_argument("--check-files",action="store_true",help="Только сверка локальных файлов, без SSH")
    group.add_argument("--publish",action="store_true",help="Подписать и опубликовать только этот выпуск Windows")
    group.add_argument("--verify",action="store_true",help="Проверить уже опубликованный выпуск")
    parser.add_argument("--with-api",action="store_true",help="Разрешить только если нужна схема 42 → 44 с резервным копированием")
    parser.add_argument("--on-vps",action="store_true",help="Запустить на самом VPS без SSH")
    parser.add_argument("--directory",type=Path,default=Path(__file__).resolve().parent,help="Путь к распакованному выпуску")
    args=parser.parse_args()
    check(not args.with_api or args.publish,"--with-api допустим только при публикации")
    operation="publish" if args.publish else ("verify" if args.verify else "check")
    print("Такт",VERSION,"Windows x64",COMMIT[:12],flush=True)
    records=[]
    if args.check_files or args.publish or (not args.verify and (args.directory/NAME).exists()):
        records.append((NAME,SIZE,SHA))
        if args.check_files or args.with_api or (operation=="check" and (args.directory/API_NAME).exists()):
            records.append((API_NAME,API_SIZE,API_SHA))
        for name,size,sha in records:
            binary=package(args.directory,name,size)
            check(binary.stat().st_size==size and digest(binary).hex()==sha,"Размер или хеш не совпадает. "+name)
        print("SHA-256 проверен",SHA,flush=True)
    if args.check_files:
        print("Установщик и серверный архив совпадают с проверенными файлами. Подключения к серверу не было.")
        return
    cmd=command(operation,args.with_api,args.on_vps)
    with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
        try:
            if args.publish:
                for name,_,_ in records:
                    with (args.directory/name).open("rb") as f:
                        shutil.copyfileobj(f,proc.stdin,262144)
        except BrokenPipeError:
            pass
        finally:
            with contextlib.suppress(BrokenPipeError):
                proc.stdin.close()
        status=proc.wait()
    if status==255:
        raise RuntimeError("Не удалось подключиться по SSH. Нужен компьютер с уже настроенным доступом к серверу Такта.")
    check(status==0,"Успех не подтверждён. После обрыва соединения запустите проверку --verify.")


if __name__=="__main__":
    try:
        main()
    except Exception as e:
        sys.exit(str(e) if isinstance(e,(RuntimeError,OSError)) else type(e).__name__)

