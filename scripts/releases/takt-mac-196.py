"""Build the pinned macOS release and transfer to the Takt VPS for signing and publication."""
import shutil,stat,tempfile
STAGING=__import__('pathlib').Path('/var/lib/takt-release-review')
from pathlib import Path
from base64 import b64decode


import hashlib, json, os, re, resource, subprocess, sys

PUBLIC = 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI3OEI3MkM1N0I1MENFOUEKUldTYXpsQjd4WEtMdHd3aE9TbER0N2ppWGc5bjNjaXY2N2NnUkpzVGhEZnRsUGRuS3M0a3g3L3oK'
MAC = 'Takt-0.8.194-macos-arm64.app.tar.gz'
APK = 'Takt-0.8.191-android-universal-release.apk'

def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def package(folder, name, limit):
    path = folder / name
    check(not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= limit,
          'Проверьте наличие и размер ' + name)
    return path

def verify_mac(folder, public=PUBLIC, MAC=MAC):
    path = package(folder, MAC, 250 << 20)
    signature = package(folder, MAC + '.sig', 16384)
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

def compare_certificate(output, expected):
    signers = re.findall(r'^Signer #\d+ certificate SHA-256 digest:\s*([0-9a-f]{64})\s*$',output,re.I|re.M)
    check(len(signers)==1, 'Не удалось однозначно определить сертификат APK')
    check(signers[0].lower()==expected.lower(),'Сертификат APK отличается от сохранённого')

def verify_android(folder, APK=APK):
    apk = package(folder, APK, 150 << 20)
    proc = subprocess.run(['/usr/bin/apksigner','verify','--print-certs',str(apk)],
        env={'PATH':'/usr/bin:/bin','LANG':'C','JAVA_TOOL_OPTIONS':'-Xmx96m -XX:+UseSerialGC'},
        capture_output=True,text=True,errors='replace',timeout=180)
    check(proc.returncode==0, 'apksigner не подтвердил APK, код ' + str(proc.returncode))
    source = Path('/root/.config/takt/release-signing/android-release.json')
    expected = json.loads(source.read_bytes())['certificateSha256']
    compare_certificate(proc.stdout,expected)


from base64 import b64encode, b64decode as decode
import time, tarfile, plistlib, fcntl
def unpack(value):
    return decode(decode(value).splitlines()[1], validate=True)
def mac_key():
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
    d = json.loads(Path('/root/.config/takt/release-signing/desktop-updater.json').read_bytes())
    pub = d['publicKey'].strip()
    check(hashlib.sha256(pub.encode()).hexdigest() == '6cbd56368eabc526dda8da1f0030f805f00e0d39817d143f5c07ac6999a3f210', 'Чужой публичный ключ')
    p, k = unpack(pub), unpack(d['privateKey'])
    check(len(k)==158 and k[:6]==b'EdScB2' and k[38:54]==bytes.fromhex('00001000000000000000000200000000'), 'Другие параметры ключа')
    pad = hashlib.scrypt(d['password'].encode(), salt=k[6:38], n=32768, r=8, p=1, dklen=104, maxmem=48<<20)
    x = bytes(a^b for a,b in zip(k[54:],pad))
    check(hashlib.blake2b(b'Ed'+x[:72],digest_size=32).digest()==x[72:], 'Ошибка пароля или ключа')
    check(p == b'Ed'+x[:8]+x[40:72], 'Ключи не совпадают')
    key = Ed25519PrivateKey.from_private_bytes(x[8:40])
    verify = Ed25519PublicKey.from_public_bytes(p[10:])
    return key,p[2:10]

VERSION='0.8.196'
NEW_MAC=MAC.replace('0.8.194', VERSION)
NEW_APK=APK.replace('0.8.191', VERSION)

def digest(path, algorithm=hashlib.sha256):
    h = algorithm()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(262144), b''):
            h.update(block)
    return h.digest()

def sign_mac(folder):
    archive = folder / NEW_MAC
    with tarfile.open(archive, 'r:gz') as tar:
        plists=[m for m in tar if m.name == 'Такт.app/Contents/Info.plist']
        check(len(plists)==1 and plists[0].isfile() and plists[0].size<1048576,'Info.plist')
        meta=plistlib.loads(tar.extractfile(plists[0]).read())
        check(meta['CFBundleIdentifier']=='chat.meguneri.takt' and meta['CFBundleShortVersionString']==VERSION,'Bundle/version mismatch')
        with tar.extractfile('Такт.app/Contents/MacOS/'+meta['CFBundleExecutable']) as binary:
            check(binary.read(8)==bytes.fromhex('cffaedfe0c000001'),'Expected ARM64 executable')
    key,kid=mac_key()
    signature=key.sign(digest(archive,hashlib.blake2b))
    comment=f'timestamp:{int(time.time())}\tfile:{NEW_MAC}\thashed'.encode()
    lines=[b'untrusted comment: signature from minisign secret key',b64encode(b'ED'+kid+signature),
           b'trusted comment: '+comment,b64encode(key.sign(signature+comment))]
    (folder/(NEW_MAC+'.sig')).write_bytes(b64encode(b'\n'.join(lines)+b'\n'))
    verify_mac(folder, MAC=NEW_MAC)
    return [NEW_MAC.replace('app.tar.gz','dmg'), NEW_MAC, NEW_MAC+'.sig']

def sign_android(folder):
    data=json.loads(Path('/root/.config/takt/release-signing/android-release.json').read_bytes())
    with tempfile.TemporaryDirectory(dir='/dev/shm') as tmp:
        store=Path(tmp)/'release.jks'
        store.write_bytes(decode(data['keyStoreBase64'],validate=True))
        env={'PATH':'/usr/bin:/bin','LANG':'C','JAVA_TOOL_OPTIONS':'-Xmx128m -XX:+UseSerialGC',
             'TAKT_STORE_PASS':data['password'],'TAKT_KEY_PASS':data.get('keyPassword') or data['password']}
        result=subprocess.run(['/usr/bin/apksigner','sign','--ks',str(store),'--ks-key-alias',data['alias'],
          '--ks-pass','env:TAKT_STORE_PASS','--key-pass','env:TAKT_KEY_PASS','--v4-signing-enabled','false',
          '--out',str(folder/NEW_APK),str(folder/NEW_APK.replace('-release','-unsigned'))],
          env=env,capture_output=True,timeout=240)
        check(result.returncode==0,'Android signing failed')
    verify_android(folder,APK=NEW_APK)
    return [NEW_APK]

# Isolated Flask test client, using the deployed route module and the real volume.
# No production sessions or application state are created.
ROUTE_CHECK="""
import sys,json
from flask import Flask
from takt_downloads import register_download_routes
app=Flask('release_check')
app.config['PRIVATE_DOWNLOAD_FOLDER']='/data/downloads'
register_download_routes(app,release='test',origin='https://151.243.181.177',login_required=lambda f:f,
    csrf_required=lambda f:f,current_user_id=lambda:None,enforce_request_limit=None,client_network_address=None)
client=app.test_client()
platform,version,filename=sys.argv[1:]
if platform=='macos':
    url='/api/app-updates/desktop/darwin/aarch64/'
    response=client.get(url+'0.8.190')
    update=response.get_json()
    if client.get(url+version).status_code!=204: raise RuntimeError('wrong latest version')
else:
    response=client.get('/api/app-updates/android')
    update=response.get_json()['update']
if response.status_code!=200 or update['version']!=version or not update['url'].endswith('/'+filename):
    raise RuntimeError('incorrect update route')
print(json.dumps(update))
"""

def previous_mac(folder):
    recent=MAC.replace('0.8.194','0.8.195')
    return recent if (folder/recent).is_file() else MAC

def route(folder,mac,new):
    name=(NEW_MAC if new else previous_mac(folder)) if mac else (NEW_APK if new else APK)
    version=name.split('-')[1]
    result=subprocess.run(['docker','exec','-i','takt-messenger','python','-',
        'macos' if mac else 'android',version,name],input=ROUTE_CHECK,capture_output=True,text=True,timeout=90)
    check(result.returncode==0,'Update route check failed for '+version)
    update=json.loads(result.stdout)
    if mac:
        check(update['signature']==(folder/(name+'.sig')).read_text().strip(),'Wrong signature from server')
    else:
        check(update['sha256']==digest(folder/name).hex() and update['version_code']==8000+int(version.split('.')[-1]),'Wrong Android update metadata')

def install(folder,source,names,mac):
    created=[]
    with tempfile.TemporaryDirectory(dir=folder,prefix='.takt-196-') as tmp:
        tmp=Path(tmp)
        for name in names:
            target=tmp/name
            shutil.copyfile(source/name,target)
            check(digest(target)==digest(source/name),'Failed copy verification')
            target.chmod(0o644)
            with target.open('rb') as f: os.fsync(f.fileno())
        try:
            for name in names:
                os.link(tmp/name,folder/name)
                created.append(name)
            route(folder,mac,True)
        except BaseException:
            for name in reversed(created):
                if (folder/name).samefile(tmp/name): (folder/name).unlink()
            raise

def publish(source,platform):
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    os.nice(10)
    path=subprocess.check_output(['docker','inspect','-f','{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}','takt-messenger'],text=True).strip()
    folder=Path(path)/'downloads'
    check(folder.is_absolute() and folder.resolve()==folder and folder.is_dir(),'Invalid downloads volume')
    check(shutil.disk_usage(folder).free>1024**3,'Not enough space on volume')
    mac=platform=='macos'
    with (STAGING/'publish.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if mac: verify_mac(folder, MAC=previous_mac(folder))
        else: verify_android(folder)
        route(folder,mac,False)
        names=(sign_mac if mac else sign_android)(source)
        print('Signature verified:',platform,VERSION,flush=True)
        install(folder,source,names,mac)
        print('Published and checked with deployed route:',platform,VERSION,flush=True)
        for name in names: print(name,digest(folder/name).hex())

def receive(records):
    os.umask(0o077)
    STAGING.mkdir(mode=0o700,exist_ok=True)
    st=STAGING.lstat()
    check(stat.S_ISDIR(st.st_mode) and st.st_uid==os.geteuid() and not st.st_mode & 0o077,'Invalid staging directory')
    check(shutil.disk_usage(STAGING).free > (1<<30),'Low disk space')
    check([n for n,_,_ in records]==[NEW_MAC.replace('app.tar.gz','dmg'),NEW_MAC],'Unexpected file names')
    with tempfile.TemporaryDirectory(dir=STAGING) as d:
        for name,size,sha in records:
            check(0<size<=250<<20,'Invalid size')
            path=Path(d)/name
            with path.open('xb') as f:
                remaining=size
                while remaining:
                    data=sys.stdin.buffer.read(min(remaining,262144))
                    check(data,'Transfer interrupted')
                    f.write(data)
                    remaining-=len(data)
            check(digest(path).hex()==sha,'Transfer checksum mismatch')
        check(not sys.stdin.buffer.read(1),'Unexpected trailing bytes')
        publish(Path(d),'macos')

# LOCAL ENTRY POINT
import platform, shlex
COMMIT='ca0d865746d3869f82e3561cb793797c4f7cc878'
PREVIOUS='512b090d8ebd699ca35065fde22acc78b8e3cfe5'

def git(repo,*args):
    return subprocess.check_output(['git','-C',str(repo),*args],text=True).strip()

def checkout():
    base=Path.home()/'Library/Caches/Takt-build'
    repo=base/('mac-'+COMMIT[:12])
    origin='https://github.com/Meguneri/TAKT.git'
    ref='refs/heads/release/macos-0.8.196'
    def verify(path):
        check(not path.is_symlink() and (path/'.git').is_dir() and not (path/'.git').is_symlink()
              and Path(git(path,'rev-parse','--show-toplevel')).resolve()==path.resolve()
              and Path(git(path,'rev-parse','--absolute-git-dir')).resolve()==path.resolve()/'.git',
              'Неожиданный каталог Git '+str(path))
        check(git(path,'remote','get-url','--all','origin')==origin,'Неверный origin в '+str(path))
        check(git(path,'rev-parse','HEAD')==COMMIT,'Неверная ревизия в '+str(path))
        check(not git(path,'branch','--show-current'),'Открыта локальная ветка в '+str(path))
        status=git(path,'status','--porcelain','--untracked-files=normal')
        check(not status,'Изменения в '+str(path)+'\n'+'\n'.join(status.splitlines()[:10]))
    if not repo.exists() and not repo.is_symlink():
        print('Загружаю отдельную копию релиза. Предыдущий каталог останется на месте.',flush=True)
        with tempfile.TemporaryDirectory(dir=base,prefix='fetch-196-') as tmp:
            stage=Path(tmp)/'repo'
            stage.mkdir()
            git(stage,'init','-q')
            git(stage,'remote','add','origin',origin)
            check(git(stage,'remote','get-url','--all','origin')==origin,'Git подменяет адрес GitHub')
            subprocess.run(['git','-C',str(stage),'-c','credential.helper=','-c','credential.helper=!gh auth git-credential',
                '-c','http.version=HTTP/1.1','fetch','--depth=1','--no-tags','origin',ref],check=True)
            check(git(stage,'rev-parse','FETCH_HEAD')==COMMIT,'Ветка выпуска изменилась. Сборка остановлена.')
            git(stage,'checkout','--detach',COMMIT)
            verify(stage)
            stage.rename(repo)
    verify(repo)
    return repo

def prepare(env):
    for name in ('Aestryon.Talk','TAKT-player-concepts'):
        py=Path.home()/'Programming'/name/'.venv/bin/python'
        if py.is_file() and subprocess.run([str(py),'-I','-c','import flask,pytest,gevent,pillow_heif,pywebpush,firebase_admin,cryptography'],capture_output=True).returncode==0:
            env['TAKT_PYTHON']=str(py)
            break
    else:
        py=Path('.venv/bin/python').absolute()
        if not py.exists(): subprocess.run([sys.executable,'-m','venv','.venv'],check=True)
        subprocess.run([str(py),'-m','pip','install','-q','-r','requirements-dev.txt'],check=True)
        env['TAKT_PYTHON']=str(py)
    env['PATH']=str(py.parent)+':'+env['PATH']
    browser=subprocess.check_output(['node','--input-type=module','-e',
        "import {resolveAuditBrowser} from './scripts/audit-python.mjs';console.log(resolveAuditBrowser()||'')"],env=env,text=True).strip()
    if browser: env['TAKT_BROWSER']=browser
    else:
        env['PLAYWRIGHT_BROWSERS_PATH']=str(Path.home()/'Library/Caches/Takt-build/playwright')
        subprocess.run(['node','node_modules/playwright-core/cli.js','install','chromium','--no-shell'],env=env,check=True)
        env['TAKT_BROWSER']=subprocess.check_output(['node','-p',"require('playwright-core').chromium.executablePath()"],env=env,text=True).strip()
    check(Path(env['TAKT_BROWSER']).is_file(),'Не найден Chromium')

def tool_version(cmd,env):
    try:
        proc=subprocess.run(cmd,env=env,capture_output=True,text=True,timeout=20)
        return proc.stdout.strip() if proc.returncode==0 else ''
    except (OSError,subprocess.TimeoutExpired):
        return ''

def rust_tools(env):
    home=Path.home()
    cache=home/'Library/Caches/Takt-build/rust'
    cargo=Path(env.get('CARGO_HOME') or home/'.cargo')
    rust=Path(env.get('RUSTUP_HOME') or home/'.rustup')
    paths=[cargo/'bin',home/'.cargo/bin',Path('/opt/homebrew/opt/rust/bin'),
           Path('/usr/local/opt/rust/bin'),*[Path(p) for p in env['PATH'].split(':') if p.startswith('/')]]
    for root in (rust,home/'.rustup',cache/'rustup'):
        paths.append(root/'toolchains/stable-aarch64-apple-darwin/bin')
        paths.extend(sorted(root.glob('toolchains/[0-9]*-aarch64-apple-darwin/bin'),reverse=True))
    for directory in dict.fromkeys(paths):
        if not (directory/'cargo').is_file() or not (directory/'rustc').is_file(): continue
        test=env.copy()
        test['PATH']=str(directory)+':'+env['PATH']
        test['RUSTUP_AUTO_INSTALL']='0'
        if cache in directory.parents:
            test.update(CARGO_HOME=str(cache/'cargo'),RUSTUP_HOME=str(cache/'rustup'))
        version=tool_version(['rustc','-vV'],test)
        if 'host: aarch64-apple-darwin' not in version: continue
        cv=tool_version(['cargo','--version'],test)
        if not cv.startswith('cargo '): continue
        env.update(test)
        print('Rust OK —',directory,cv,flush=True)
        return True
    return False

def install_rust(env):
    cache=Path.home()/'Library/Caches/Takt-build/rust'
    cache.mkdir(parents=True,exist_ok=True)
    env.update(CARGO_HOME=str(cache/'cargo'),RUSTUP_HOME=str(cache/'rustup'))
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        exe=Path(tmp)/'rustup-init'
        url='https://static.rust-lang.org/rustup/archive/1.29.3/aarch64-apple-darwin/rustup-init'
        subprocess.run(['/usr/bin/curl','--proto','=https','--proto-redir','=https','--retry','3','-fsSL',url,'-o',str(exe)],check=True)
        check(digest(exe).hex()=='63752a1919a3a4793173ec70f8f212621a7ce38ba6a246095984482f4de20f9f','Неверная контрольная сумма rustup')
        exe.chmod(0o700)
        subprocess.run([str(exe),'-y','--no-modify-path','--profile','minimal','--default-toolchain','stable','--default-host','aarch64-apple-darwin'],env=env,check=True)
    check(rust_tools(env),'Не удалось запустить установленный Cargo')

def preflight(env):
    env['PATH']='/opt/homebrew/bin:/usr/local/bin:'+env.get('PATH','/usr/bin:/bin')
    rust_ok=rust_tools(env)
    missing=[t for t in ('node','npm','ffmpeg','sips','hdiutil','codesign','xcrun') if not shutil.which(t,path=env['PATH'])]
    if not tool_version(['xcrun','--find','clang'],env): missing.append('Xcode Command Line Tools')
    if not tool_version(['xcrun','--sdk','macosx','--show-sdk-path'],env): missing.append('macOS SDK')
    packages=[]
    if 'node' in missing or 'npm' in missing: packages.append('node')
    if 'ffmpeg' in missing: packages.append('ffmpeg')
    if missing:
        print('Не найдены:',', '.join(missing))
        if packages: print('Команда Homebrew: brew install',' '.join(packages))
        if 'macOS SDK' in missing or 'xcrun' in missing or 'Xcode Command Line Tools' in missing:
            print('Проверь инструменты Apple: xcode-select --install')
        if not rust_ok: print('Также нужен Rust. Скрипт предложит установить его при повторном запуске.')
        raise RuntimeError('После настройки запусти этот же скрипт повторно.')
    print('Свободно на диске: %.1f ГиБ' % (shutil.disk_usage(Path.cwd()).free/2**30),flush=True)
    if not rust_ok:
        print('Рабочая пара Cargo и rustc для Apple Silicon не найдена. Минимальный Rust будет установлен в ~/Library/Caches/Takt-build/rust без изменения PATH оболочки.')
        check(sys.stdin.isatty() and input('Установить Rust и продолжить? [да/нет] ').strip().lower() in ('да','yes','y'),'Установка отменена. Сборка не началась.')
        install_rust(env)


from contextlib import contextmanager

def check_decoder(browser, env):
    print('Проверяю первый кадр H.264 в', browser, flush=True)
    result = subprocess.run(['node', 'scripts/check-video-decoder.mjs'],
                            env=dict(env, TAKT_BROWSER=str(browser)), timeout=50)
    if result.returncode not in (0, 2):
        raise RuntimeError('Не удалось выполнить проверку FFmpeg и браузера. См. ошибку выше.')
    return result.returncode == 0

CHROME_URL = 'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg'

def download_chrome(cache):
    # Keep one partial file across network failures and script restarts.
    partial = cache/'chrome.dmg.part'
    final = cache/'chrome.dmg'
    headers = cache/'response.headers'
    validator = cache/'if-range'
    for path in (partial, final, headers, validator):
        check(not path.is_symlink() and (not path.exists() or path.is_file()), 'Небезопасный путь к образу Chrome')
    if final.is_file():
        print('Использую сохранённый образ Chrome.', flush=True)
        return final
    for attempt in range(6):
        offset = partial.stat().st_size if partial.exists() else 0
        args = ['/usr/bin/curl','-q','--fail','--location','--proto','=https','--connect-timeout','30',
                '--speed-limit','1','--speed-time','120','--progress-bar','--dump-header',str(headers)]
        if offset:
            print('Докачиваю Chrome с %.1f МиБ.' % (offset/2**20), flush=True)
            args += ['--continue-at','-']
            if validator.exists():
                tag = validator.read_text().strip()
                if tag and '\r' not in tag and '\n' not in tag:
                    args += ['--header','If-Range: '+tag]
        else:
            validator.unlink(missing_ok=True)
        try:
            code = subprocess.run(args + ['--output',str(partial),CHROME_URL]).returncode
        finally:
            if headers.exists():
                text = headers.read_text(encoding='latin1')
                if not offset:
                    tags = re.findall(r'(?im)^etag:[ \t]*("[^"\r\n]+")', text)
                    dates = re.findall(r'(?im)^last-modified:[ \t]*([^\r\n]+)', text)
                    if tags or dates: validator.write_text((tags or dates)[-1])
                headers.unlink(missing_ok=True)
        if code == 0 and partial.is_file() and partial.stat().st_size:
            partial.replace(final)
            validator.unlink(missing_ok=True)
            return final
        if code == 33 and offset:
            print('Сервер не подтвердил продолжение этой версии. Загружаю образ заново.',flush=True)
            partial.unlink()
            continue
        if code not in (5,6,7,16,18,22,28,35,52,55,56,92) or attempt == 5:
            raise RuntimeError(f'Загрузка Chrome прервана (curl {code}). Запусти 0.8.196 повторно для продолжения.')
        time.sleep(min(2**attempt, 15))
    raise RuntimeError('Не удалось получить полный образ Chrome.')

def verify_chrome(app):
    check(app.is_dir() and not app.is_symlink(), 'Google Chrome.app не найден в образе.')
    # Validate all nested components, then apply the Google identity requirement
    # to the outer app alone. The "=" marks literal text, not a path.
    subprocess.run(['/usr/bin/codesign','--verify','--deep','--strict',str(app)],check=True)
    requirement = 'anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV"'
    subprocess.run(['/usr/bin/codesign','--verify','-R='+requirement,str(app)],check=True)
    print('Подпись Google Chrome и идентификатор разработчика проверены.',flush=True)

@contextmanager
def video_browser(env):
    candidates = [Path(env['TAKT_BROWSER'])]
    for apps in (Path('/Applications'), Path.home()/'Applications'):
        for name in ('Google Chrome','Microsoft Edge','Google Chrome for Testing'):
            candidates.append(apps/(name+'.app')/'Contents/MacOS'/name)
    for candidate in dict.fromkeys(candidates):
        if candidate.is_file() and check_decoder(candidate, env):
            yield str(candidate)
            return
    cache = Path.home()/'Library/Caches/Takt-build/video-chrome-194'
    cache.mkdir(mode=0o700,parents=True,exist_ok=True)
    check(not cache.is_symlink(), 'Проверь каталог загрузки Chrome')
    print('Нужен декодер H.264. Подключу официальный образ Chrome без установки.',flush=True)
    dmg = download_chrome(cache)
    mount = Path(tempfile.mkdtemp(prefix='takt-volume-'))
    mounted = verified = completed = False
    try:
        subprocess.run(['/usr/bin/hdiutil','attach','-readonly','-nobrowse','-mountpoint',str(mount),str(dmg)],check=True)
        mounted = True
        source = mount/'Google Chrome.app'
        check(source.is_dir() and not source.is_symlink(), 'В образе не найден Google Chrome.app')
        # The HFS image carries Finder metadata on app_mode_loader. Never
        # modify the mounted original or sign it again. Keep the quarantine
        # flag and verify the actual temporary app used by Playwright.
        with tempfile.TemporaryDirectory(prefix='takt-chrome-test-') as tmp:
            app = Path(tmp)/'Google Chrome.app'
            print('Готовлю временную копию Chrome без метаданных Finder.',flush=True)
            subprocess.run(['/usr/bin/ditto','--norsrc','--qtn',str(source),str(app)],check=True)
            verify_chrome(app)
            verified = True
            browser = app/'Contents/MacOS/Google Chrome'
            check(browser.is_file() and browser.resolve().is_relative_to(app.resolve()),'Неверный путь к Chrome')
            check(check_decoder(browser,env),'Даже Chrome не декодировал пробный кадр. Публикация остановлена.')
            yield str(browser)
            completed = True
    finally:
        if mounted:
            mounted = subprocess.run(['/usr/bin/hdiutil','detach',str(mount)],check=False).returncode != 0
        if mounted or os.path.ismount(mount):
            print('Образ ещё подключён:', mount, 'Файл:', dmg)
        else:
            if completed:
                dmg.unlink(missing_ok=True)
            elif verified:
                print('Проверенный образ сохранён до следующей сборки:',dmg)
            else:
                print('Chrome не запущен. Образ сохранён для повторной проверки:',dmg)
            if mount.exists(): mount.rmdir()


def run():
    check(platform.system()=='Darwin' and platform.machine()=='arm64','Требуется macOS Apple Silicon')
    print('После успешной сборки и проверок пакет будет передан на VPS для подписи и публикации.',flush=True)
    lock_path=Path.home()/'Library/Caches/Takt-build/194-build.lock'
    for key in ('GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES'):
        os.environ.pop(key,None)
    lock_path.parent.mkdir(parents=True,exist_ok=True)
    lock=lock_path.open('a')
    try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError: raise RuntimeError('Сборка 0.8.196 уже запущена.')
    repo=checkout()
    print('Такт',VERSION,repo,COMMIT,flush=True)
    os.chdir(repo)
    check(git(repo,'rev-parse','HEAD')==COMMIT,'Неверная версия кода')
    env=os.environ.copy()
    for name in ('TAURI_SIGNING_PRIVATE_KEY','TAURI_SIGNING_PRIVATE_KEY_PASSWORD','TAKT_RELEASE_RECEIPT','TAKT_VERIFIED_RELEASE_RECEIPT','CARGO_TARGET_DIR','TAKT_NATIVE_ASSET_PROFILE'):
        env.pop(name,None)
    env.update(TAKT_UNSIGNED_RELEASE='1',TAKT_MACOS_APP_ZIP='0')
    preflight(env)
    if not Path('node_modules').exists():
        subprocess.run(['npm','ci','--no-audit','--no-fund'],env=env,check=True)
    check(Path('node_modules/.bin/tauri').exists(),'Не найден Tauri CLI')
    prepare(env)
    with video_browser(env) as player:
        env['TAKT_VIDEO_BROWSER']=player
        print('Видео проверяется в',player,flush=True)
        start=time.time()
        subprocess.run(['sh','scripts/build-macos.sh'],env=env,check=True)
    check(git(repo,'rev-parse','HEAD')==COMMIT and not git(repo,'status','--porcelain'),'Во время сборки изменились файлы')
    receipt=json.loads(Path('.build-temp/macos-release-receipt.json').read_bytes())
    check(receipt.get('commit')==COMMIT and receipt.get('version')==VERSION and receipt.get('nativeTests') is True,'Нет подтверждения проверок')
    directory=Path('artifacts/unsigned')
    records=[]
    for name in (NEW_MAC.replace('app.tar.gz','dmg'),NEW_MAC):
        path=package(directory,name,250<<20)
        check(path.stat().st_mtime>=start-1,'Устаревший файл')
        records.append((name,path.stat().st_size,digest(path).hex()))
    print('Сборка проверена за',round(time.time()-start),'сек. Передаю на VPS для подписи и публикации.',flush=True)
    src=Path(__file__).read_text().split('# LOCAL ENTRY POINT')[0]
    src+='\ntry:\n    receive('+repr(records)+')\nexcept Exception as e:\n    sys.exit(str(e) if type(e) is RuntimeError else type(e).__name__)\n'
    cmd=['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ServerAliveInterval=20','root@151.243.181.177','python3 -I -c '+shlex.quote(src)]
    with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
        for name,_,_ in records:
            with (directory/name).open('rb') as f: shutil.copyfileobj(f,proc.stdin,262144)
        proc.stdin.close()
        check(proc.wait()==0,'Проверь вывод VPS. Повторно сборку пока не запускай.')

if __name__=='__main__':
    try: run()
    except Exception as e: sys.exit(str(e))
