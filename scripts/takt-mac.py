"""Build locally, verify the release receipt and only publish on explicit request."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time

CACHE = Path.home() / 'Library/Caches/Takt-build'
OUT = Path('artifacts/unsigned')
GATE = Path('.build-temp/macos-release-receipt.json')
RECEIPT = OUT / 'macos-verified.json'


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def tool_version(cmd, env):
    try:
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=20)
        return proc.stdout.strip() if proc.returncode == 0 else ''
    except (OSError, subprocess.TimeoutExpired):
        return ''


def rust_tools(env):
    home = Path.home()
    cache = home / 'Library/Caches/Takt-build/rust'
    cargo = Path(env.get('CARGO_HOME') or home / '.cargo')
    rust = Path(env.get('RUSTUP_HOME') or home / '.rustup')
    paths = [
        cargo / 'bin',
        home / '.cargo/bin',
        Path('/opt/homebrew/opt/rust/bin'),
        Path('/usr/local/opt/rust/bin'),
        *[Path(p) for p in env['PATH'].split(':') if p.startswith('/')],
    ]
    for root in (rust, home / '.rustup', cache / 'rustup'):
        paths.append(root / 'toolchains/stable-aarch64-apple-darwin/bin')
        paths.extend(sorted(root.glob('toolchains/[0-9]*-aarch64-apple-darwin/bin'), reverse=True))
    for directory in dict.fromkeys(paths):
        if not (directory / 'cargo').is_file() or not (directory / 'rustc').is_file():
            continue
        test = env.copy()
        test['PATH'] = str(directory) + ':' + env['PATH']
        test['RUSTUP_AUTO_INSTALL'] = '0'
        if cache in directory.parents:
            test.update(CARGO_HOME=str(cache / 'cargo'), RUSTUP_HOME=str(cache / 'rustup'))
        version = tool_version(['rustc', '-vV'], test)
        if 'host: aarch64-apple-darwin' not in version:
            continue
        cv = tool_version(['cargo', '--version'], test)
        if not cv.startswith('cargo '):
            continue
        env.update(test)
        print('Rust OK —', directory, cv, flush=True)
        return True
    return False


def preflight(env):
    env['PATH'] = '/opt/homebrew/bin:/usr/local/bin:' + env.get('PATH', '/usr/bin:/bin')
    rust_ok = rust_tools(env)
    missing = [
        t
        for t in ('node', 'npm', 'ffmpeg', 'sips', 'hdiutil', 'codesign', 'xcrun')
        if not shutil.which(t, path=env['PATH'])
    ]
    if not tool_version(['xcrun', '--find', 'clang'], env):
        missing.append('Xcode Command Line Tools')
    if not tool_version(['xcrun', '--sdk', 'macosx', '--show-sdk-path'], env):
        missing.append('macOS SDK')
    packages = []
    if 'node' in missing or 'npm' in missing:
        packages.append('node')
    if 'ffmpeg' in missing:
        packages.append('ffmpeg')
    if missing:
        print('Не найдены:', ', '.join(missing))
        if packages:
            print('Команда Homebrew: brew install', ' '.join(packages))
        if 'macOS SDK' in missing or 'xcrun' in missing or 'Xcode Command Line Tools' in missing:
            print('Проверь инструменты Apple: xcode-select --install')
        raise RuntimeError('После настройки запусти команду ещё раз.')
    check(rust_ok, 'Нужны Cargo и Rust для Apple Silicon. Проверь rustup show.')
    node = tool_version(['node', '-p', 'process.versions.node'], env)
    check(node and int(node.split('.')[0]) >= 22, 'Нужен Node.js 22 или новее')
    print('Свободно на диске %.1f ГиБ' % (shutil.disk_usage(Path.cwd()).free / 2**30), flush=True)


def check_decoder(browser, env):
    print('Проверяю первый кадр H.264 в', browser, flush=True)
    result = subprocess.run(
        ['node', 'scripts/check-video-decoder.mjs'], env=dict(env, TAKT_BROWSER=str(browser)), timeout=50
    )
    if result.returncode not in (0, 2):
        raise RuntimeError('Не удалось выполнить проверку FFmpeg и браузера. См. ошибку выше.')
    return result.returncode == 0


CHROME_URL = 'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg'


def download_chrome(cache):
    # Keep one partial file across network failures and script restarts.
    partial = cache / 'chrome.dmg.part'
    final = cache / 'chrome.dmg'
    headers = cache / 'response.headers'
    validator = cache / 'if-range'
    for path in (partial, final, headers, validator):
        check(
            not path.is_symlink() and (not path.exists() or path.is_file()), 'Небезопасный путь к образу Chrome'
        )
    if final.is_file():
        print('Использую сохранённый образ Chrome.', flush=True)
        return final
    for attempt in range(6):
        offset = partial.stat().st_size if partial.exists() else 0
        args = [
            '/usr/bin/curl',
            '-q',
            '--fail',
            '--location',
            '--proto',
            '=https',
            '--connect-timeout',
            '30',
            '--speed-limit',
            '1',
            '--speed-time',
            '120',
            '--progress-bar',
            '--dump-header',
            str(headers),
        ]
        if offset:
            print('Докачиваю Chrome с %.1f МиБ.' % (offset / 2**20), flush=True)
            args += ['--continue-at', '-']
            if validator.exists():
                tag = validator.read_text().strip()
                if tag and '\r' not in tag and '\n' not in tag:
                    args += ['--header', 'If-Range: ' + tag]
        else:
            validator.unlink(missing_ok=True)
        try:
            code = subprocess.run(args + ['--output', str(partial), CHROME_URL]).returncode
        finally:
            if headers.exists():
                text = headers.read_text(encoding='latin1')
                if not offset:
                    tags = re.findall(r'(?im)^etag:[ \t]*("[^"\r\n]+")', text)
                    dates = re.findall(r'(?im)^last-modified:[ \t]*([^\r\n]+)', text)
                    if tags or dates:
                        validator.write_text((tags or dates)[-1])
                headers.unlink(missing_ok=True)
        if code == 0 and partial.is_file() and partial.stat().st_size:
            partial.replace(final)
            validator.unlink(missing_ok=True)
            return final
        if code == 33 and offset:
            print('Сервер не подтвердил продолжение этой версии. Загружаю образ заново.', flush=True)
            partial.unlink()
            continue
        if code not in (5, 6, 7, 16, 18, 22, 28, 35, 52, 55, 56, 92) or attempt == 5:
            raise RuntimeError(
                f'Загрузка Chrome прервана (curl {code}). Запусти команду повторно для продолжения.'
            )
        time.sleep(min(2**attempt, 15))
    raise RuntimeError('Не удалось получить полный образ Chrome.')


def verify_chrome(app):
    check(app.is_dir() and not app.is_symlink(), 'Google Chrome.app не найден в образе.')
    # Validate all nested components, then apply the Google identity requirement
    # to the outer app alone. The "=" marks literal text, not a path.
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)], check=True)
    requirement = 'anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV"'
    subprocess.run(['/usr/bin/codesign', '--verify', '-R=' + requirement, str(app)], check=True)
    print('Подпись Google Chrome и идентификатор разработчика проверены.', flush=True)


@contextmanager
def video_browser(env):
    candidates = [Path(env['TAKT_BROWSER'])]
    for apps in (Path('/Applications'), Path.home() / 'Applications'):
        for name in ('Google Chrome', 'Microsoft Edge', 'Google Chrome for Testing'):
            candidates.append(apps / (name + '.app') / 'Contents/MacOS' / name)
    for candidate in dict.fromkeys(candidates):
        if candidate.is_file() and check_decoder(candidate, env):
            yield str(candidate)
            return
    cache = Path.home() / 'Library/Caches/Takt-build/video-chrome-194'
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    check(not cache.is_symlink(), 'Проверь каталог загрузки Chrome')
    print('Нужен декодер H.264. Подключу официальный образ Chrome без установки.', flush=True)
    dmg = download_chrome(cache)
    mount = Path(tempfile.mkdtemp(prefix='takt-volume-'))
    mounted = verified = False
    try:
        subprocess.run(
            ['/usr/bin/hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', str(mount), str(dmg)],
            check=True,
        )
        mounted = True
        source = mount / 'Google Chrome.app'
        check(source.is_dir() and not source.is_symlink(), 'В образе не найден Google Chrome.app')
        # The HFS image carries Finder metadata on app_mode_loader. Never
        # modify the mounted original or sign it again. Keep the quarantine
        # flag and verify the actual temporary app used by Playwright.
        with tempfile.TemporaryDirectory(prefix='takt-chrome-test-') as tmp:
            app = Path(tmp) / 'Google Chrome.app'
            print('Готовлю временную копию Chrome без метаданных Finder.', flush=True)
            subprocess.run(['/usr/bin/ditto', '--norsrc', '--qtn', str(source), str(app)], check=True)
            verify_chrome(app)
            verified = True
            browser = app / 'Contents/MacOS/Google Chrome'
            check(
                browser.is_file() and browser.resolve().is_relative_to(app.resolve()), 'Неверный путь к Chrome'
            )
            check(
                check_decoder(browser, env), 'Даже Chrome не декодировал пробный кадр. Публикация остановлена.'
            )
            yield str(browser)
    finally:
        if mounted:
            mounted = subprocess.run(['/usr/bin/hdiutil', 'detach', str(mount)], check=False).returncode != 0
        if mounted or os.path.ismount(mount):
            print('Образ ещё подключён:', mount, 'Файл:', dmg)
        else:
            if verified:
                print('Проверенный образ сохранён до следующей сборки:', dmg)
            else:
                print('Chrome не запущен. Образ сохранён для повторной проверки:', dmg)
            if mount.exists():
                mount.rmdir()


def prepare(env):
    if not Path('node_modules/.bin/tauri').is_file():
        subprocess.run(['npm', 'ci', '--no-audit', '--no-fund'], env=env, check=True)
    deps = hashlib.sha256(Path('requirements.txt').read_bytes() + Path('requirements-dev.txt').read_bytes())
    root = CACHE / ('python-' + sys.implementation.cache_tag + '-' + deps.hexdigest()[:12])
    python = root / 'bin/python'
    if not python.is_file():
        subprocess.run([sys.executable, '-I', '-m', 'venv', str(root)], check=True)
    imports = (
        'import flask,pytest,gevent,pillow_heif,pywebpush,firebase_admin,cryptography,Cryptodome.Hash.keccak'
    )
    if (
        not (root / 'ready').is_file()
        or subprocess.run([str(python), '-I', '-c', imports], capture_output=True).returncode
    ):
        subprocess.run(
            [str(python), '-I', '-m', 'pip', 'install', '-q', '-r', 'requirements-dev.txt'], check=True
        )
        subprocess.run([str(python), '-I', '-c', imports], check=True)
        (root / 'ready').touch()
    env.update(
        TAKT_PYTHON=str(python),
        PATH=str(python.parent) + ':' + env['PATH'],
        PLAYWRIGHT_BROWSERS_PATH=str(CACHE / 'playwright'),
    )
    browser = subprocess.check_output(
        [
            'node',
            '--input-type=module',
            '-e',
            "import {resolveAuditBrowser} from './scripts/audit-python.mjs';console.log(resolveAuditBrowser()||'')",
        ],
        env=env,
        text=True,
    ).strip()
    if not browser:
        browser = subprocess.check_output(
            ['node', '-p', "require('playwright-core').chromium.executablePath()"], env=env, text=True
        ).strip()
        if not Path(browser).is_file() and not (CACHE / 'video-chrome-194/chrome.dmg').is_file():
            subprocess.run(
                ['node', 'node_modules/playwright-core/cli.js', 'install', 'chromium', '--no-shell'],
                env=env,
                check=True,
            )
    env['TAKT_BROWSER'] = browser


def output_manifest(version, commit, *, start=None):
    gate = json.loads(GATE.read_bytes())
    check(
        gate.get('commit') == commit and gate.get('version') == version and gate.get('nativeTests') is True,
        'Нет подтверждения тестов для этого коммита',
    )
    files = []
    for suffix in ('dmg', 'app.tar.gz'):
        name = f'Takt-{version}-macos-arm64.{suffix}'
        path = OUT / name
        check(
            path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= 250 << 20,
            'Проверь файл ' + name,
        )
        if start is not None:
            check(
                path.stat().st_mtime >= start - 1 and GATE.stat().st_mtime >= start - 1,
                'Файлы прошлой сборки не подходят',
            )
        files.append([name, path.stat().st_size, digest(path)])
    return {'version': version, 'commit': commit, 'files': files, 'gate': digest(GATE)}


def publish(version, commit):
    check(RECEIPT.is_file(), 'Нет завершённой сборки. Сначала запусти --build.')
    report = output_manifest(version, commit)
    check(report == json.loads(RECEIPT.read_bytes()), 'Обновление изменилось после тестов. Отправка отменена.')
    server = Path('scripts/macos-vps.py').read_text(encoding='utf-8')
    server += '\ntry:\n    receive(' + repr(version) + ', ' + repr(report['files']) + ')\n'
    server += 'except Exception as e:\n    sys.exit(str(e) if type(e) is RuntimeError else type(e).__name__)\n'
    command = [
        'ssh',
        '-T',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ServerAliveInterval=20',
        'root@151.243.181.177',
        'python3 -I -c ' + shlex.quote(server),
    ]
    print('Отправляю только два пакета macOS на подпись и публикацию.', flush=True)
    with subprocess.Popen(command, stdin=subprocess.PIPE) as proc:
        with proc.stdin:
            for name, _, _ in report['files']:
                with (OUT / name).open('rb') as src:
                    shutil.copyfileobj(src, proc.stdin, 262144)
        check(proc.wait() == 0, 'Проверь вывод VPS. Для повтора используй --publish без пересборки.')


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    for action in ('build', 'publish', 'check', 'release'):
        modes.add_argument('--' + action, action='store_true')
    args = parser.parse_args()
    check(platform.system() == 'Darwin' and platform.machine() == 'arm64', 'Нужен Mac с Apple Silicon')
    check(sys.version_info >= (3, 11), 'Нужен Python 3.11 или новее')
    import fcntl

    os.chdir(Path(__file__).resolve().parents[1])
    for name in list(os.environ):
        if name.startswith('GIT_'):
            del os.environ[name]
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (CACHE / '194-build.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('На этом Mac уже запущена сборка или отправка Такта.') from None
        commit = git('rev-parse', 'HEAD')
        version = json.loads(Path('package.json').read_bytes())['version']
        check(not git('status', '--porcelain'), 'В исходниках есть изменения. Сохрани их перед сборкой.')
        print('Такт', version, commit[:12], Path.cwd(), flush=True)
        if args.release and RECEIPT.is_file():
            receipt = json.loads(RECEIPT.read_bytes())
            if receipt.get('commit') == commit and receipt.get('version') == version:
                print('Есть готовая сборка. Сверяю результаты проверок и оба пакета.', flush=True)
                return publish(version, commit)
        if args.publish:
            return publish(version, commit)
        env = os.environ.copy()
        for key in (
            'TAURI_SIGNING_PRIVATE_KEY',
            'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
            'TAKT_RELEASE_RECEIPT',
            'TAKT_VERIFIED_RELEASE_RECEIPT',
            'CARGO_TARGET_DIR',
            'TAKT_NATIVE_ASSET_PROFILE',
        ):
            env.pop(key, None)
        env.update(TAKT_UNSIGNED_RELEASE='1', TAKT_MACOS_APP_ZIP='0')
        preflight(env)
        if args.check:
            subprocess.run(
                ['node', 'scripts/macos-permissions.mjs', '--check', str(CACHE / 'macos-cargo-target-aarch64')],
                env=env,
                check=True,
            )
            print('Инструменты проверены. Сборка и публикация не запускались.')
            return
        if args.release:
            print('После проверок и сборки начнётся публикация на VPS.', flush=True)
        else:
            print('Тестирую и собираю локально. Публикация выключена.', flush=True)
        prepare(env)
        with video_browser(env) as player:
            env['TAKT_VIDEO_BROWSER'] = player
            # Use the validated player for all checks if no bundled browser is installed.
            if not Path(env['TAKT_BROWSER']).is_file():
                env['TAKT_BROWSER'] = player
            start = time.time()
            subprocess.run(['sh', 'scripts/build-macos.sh'], env=env, check=True)
        check(
            commit == git('rev-parse', 'HEAD') and not git('status', '--porcelain'),
            'Исходники изменились при сборке',
        )
        report = output_manifest(version, commit, start=start)
        with tempfile.NamedTemporaryFile(mode='w', dir=OUT, delete=False) as dest:
            json.dump(report, dest)
        os.replace(dest.name, RECEIPT)
        for name, _, checksum in report['files']:
            print('SHA256', checksum, name, flush=True)
        if args.release:
            return publish(version, commit)
        print(
            'Готово. Пакеты находятся в', OUT.resolve(), '· Для публикации запусти ту же команду с --publish.'
        )
        subprocess.run(['open', '-R', str(OUT / report['files'][0][0])], check=False)


if __name__ == '__main__':
    try:
        run()
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
