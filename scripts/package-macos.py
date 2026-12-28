"""Create or open a self-contained Takt source kit for an Apple Silicon Mac."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def stream_hash(stream):
    h = hashlib.sha256()
    for block in iter(lambda: stream.read(512 * 1024), b''):
        h.update(block)
    return h.hexdigest()


def git(folder, *args, **kwargs):
    return subprocess.check_output(['git', *args], cwd=folder, **kwargs).decode().strip()


def require_clean(repo, commit):
    check(
        git(repo, 'rev-parse', 'HEAD') == commit and not git(repo, 'status', '--porcelain'),
        'Рабочая копия изменена. Сохрани её отдельно перед повторным запуском.',
    )


def package(repo, output):
    commit = git(repo, 'rev-parse', 'HEAD')
    require_clean(repo, commit)
    version = json.loads((repo / 'package.json').read_bytes())['version']
    # One complete tree + its real commit. No history, credentials or local files.
    objects = git(repo, 'rev-list', '-1', '--objects', '--no-object-names', commit)
    with tempfile.TemporaryDirectory(prefix='takt-pack-') as tmp:
        pack = Path(tmp) / 'source.pack'
        with pack.open('xb') as dest:
            subprocess.run(
                ['git', 'pack-objects', '--stdout', '--delta-base-offset', '--threads=2'],
                cwd=repo,
                input=(objects + '\n').encode(),
                stdout=dest,
                check=True,
            )
        with pack.open('rb') as stream:
            meta = {'version': version, 'commit': commit, 'sha256': stream_hash(stream)}
        require_clean(repo, commit)
        with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_STORED) as kit:
            kit.writestr('__main__.py', (repo / 'scripts/package-macos.py').read_bytes())
            kit.writestr('manifest.json', json.dumps(meta).encode())
            kit.write(pack, 'source.pack')
    with output.open('rb') as stream:
        print(output.name, version, commit[:12], 'SHA256', stream_hash(stream))


def inspect(kit):
    check(sorted(kit.namelist()) == ['__main__.py', 'manifest.json', 'source.pack'], 'Неверный состав пакета')
    meta = json.loads(kit.read('manifest.json'))
    check(
        re.fullmatch(r'[a-f0-9]{40}', meta['commit'])
        and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', meta['version']),
        'Неверная версия',
    )
    with kit.open('source.pack') as stream:
        check(stream_hash(stream) == meta['sha256'], 'Архив повреждён. Скачай его заново.')
    return meta


def checkout(kit, meta, cache):
    commit = meta['commit']
    repo = cache / ('mac-' + commit[:12])
    check(not repo.is_symlink(), 'Ожидалась отдельная рабочая копия')
    if not repo.exists():
        with tempfile.TemporaryDirectory(dir=cache, prefix='new-mac-') as tmp:
            candidate = Path(tmp) / 'takt'
            subprocess.run(['git', 'init', '-q', '--template=', str(candidate)], check=True)
            (candidate / '.git/shallow').write_text(commit + '\n')
            with kit.open('source.pack') as src, subprocess.Popen(
                ['git', 'index-pack', '--stdin'],
                cwd=candidate,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
            ) as child:
                with child.stdin:
                    shutil.copyfileobj(src, child.stdin, 512 * 1024)
                check(child.wait() == 0, 'Не удалось восстановить файлы Git')
            git(candidate, 'checkout', '--quiet', '--detach', commit)
            git(candidate, 'fsck', '--connectivity-only', '--no-dangling')
            require_clean(candidate, commit)
            check(not repo.exists(), 'Каталог сборки занят')
            candidate.rename(repo)
    require_clean(repo, commit)
    check(
        meta['version'] == json.loads((repo / 'package.json').read_bytes())['version'],
        'Версия пакета не соответствует исходникам',
    )
    return repo


def run_kit(kit):
    parser = argparse.ArgumentParser(description='Такт для Mac с процессором Apple Silicon')
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--inspect', action='store_true', help='Проверить пакет без распаковки')
    modes.add_argument('--check', action='store_true', help='Проверить инструменты на Mac')
    modes.add_argument(
        '--build', action='store_true', help='Собрать DMG и обновление без отправки (по умолчанию)'
    )
    modes.add_argument('--publish', action='store_true', help='Опубликовать готовую проверенную сборку для Mac')
    modes.add_argument('--release', action='store_true', help='Проверить, собрать и опубликовать на VPS')
    args = parser.parse_args()
    meta = inspect(kit)
    print('Такт', meta['version'], '· macOS Apple Silicon ·', meta['commit'][:12], flush=True)
    if args.inspect:
        return
    check(platform.system() == 'Darwin' and platform.machine() == 'arm64', 'Нужен Mac с Apple Silicon')
    check(sys.version_info >= (3, 11), 'Нужен Python 3.11 или новее')
    for name in list(os.environ):
        if name.startswith('GIT_'):
            del os.environ[name]
    cache = Path.home() / 'Library/Caches/Takt-build'
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    repo = checkout(kit, meta, cache)
    action = next(('--' + name for name in ('publish', 'check', 'release') if getattr(args, name)), '--build')
    return subprocess.call([sys.executable, '-I', 'scripts/takt-mac.py', action], cwd=repo)


def main():
    if zipfile.is_zipfile(sys.argv[0]):
        with zipfile.ZipFile(sys.argv[0]) as kit:
            return run_kit(kit)
    parser = argparse.ArgumentParser(description='Package the clean checkout for an Apple Silicon Mac')
    parser.add_argument('output', type=Path)
    package(Path(__file__).resolve().parents[1], parser.parse_args().output)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (RuntimeError, OSError, ValueError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
