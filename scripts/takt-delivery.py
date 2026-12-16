"""One-shot GitHub Actions -> VPS review staging. No keys, signing or publishing."""
import argparse
import hashlib
import http.client
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

REPO = 'Meguneri/TAKT'
SERVER = 'root@151.243.181.177'
LIMIT = 250 * 1024**2
STAGING = Path('/var/lib/takt-release-review')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def api(path, token, redirect=False):
    if not redirect:
        return json.loads(subprocess.check_output(
            ['gh', 'api', '--hostname', 'github.com', 'repos/' + REPO + path], timeout=30))
    conn = http.client.HTTPSConnection('api.github.com', timeout=30)
    try:
        conn.request('GET', '/repos/' + REPO + path, headers={
            'User-Agent': 'Takt-release-review', 'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github+json'})
        response = conn.getresponse()
        require(response.status == 302,
                'GitHub API HTTP %d' % response.status)
        return response.getheader('Location')
    finally:
        conn.close()


def ticket(run_id, commit, version, token, platform='macos'):
    require(platform in ('android', 'macos'), 'Invalid platform')
    branch, event = ('ci/android-194', 'push') if platform == 'android' else ('development', 'workflow_dispatch')
    require(re.fullmatch('[1-9][0-9]*', run_id) and re.fullmatch('[a-f0-9]{40}', commit)
            and re.fullmatch(r'[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}', version), 'Invalid release identifiers')
    endpoint = '/actions/runs/' + run_id
    run = api(endpoint, token)
    require(run['repository']['full_name'] == REPO and str(run['id']) == run_id
            and run['head_branch'] == branch and run['head_sha'] == commit
            and run['path'] == f'.github/workflows/build-{platform}.yml'
            and run['event'] == event and run['status'] == 'completed'
            and run['conclusion'] == 'success', 'Run is not an approved source for staging')
    items = api(endpoint + '/artifacts?per_page=100', token)
    matches = [a for a in items['artifacts'] if a['name'] == f'takt-{platform}-' + commit]
    require(items['total_count'] <= 100 and len(matches) == 1 and not matches[0]['expired'],
            'No unique active Actions archive for this commit')
    item = matches[0]
    require(0 < item['size_in_bytes'] <= 3 * LIMIT and
            re.fullmatch('sha256:[0-9a-f]{64}', item.get('digest') or ''), 'Missing digest or invalid size')
    url = api('/actions/artifacts/%d/zip' % item['id'], token, True)
    return dict(url=url, size=item['size_in_bytes'], digest=item['digest'], runId=run_id,
                commit=commit, version=version, platform=platform)


# Pin the disposable fixture, never accept an arbitrary run as a probe.
PROBE_SHA = 'bacc49e9bfadff16d0c202db9382ef2c70bcddd6'
PROBE_DIGEST = 'sha256:718abf6aada67ac567e4f2926875b9e1edf46e24c4f8b641348239e14be5929d'


def probe_ticket(token):
    path = '/actions/artifacts/16984132767'
    item = api(path, token)
    require(not item['expired'] and item['digest'] == PROBE_DIGEST
            and item['name'] == 'takt-delivery-probe-' + PROBE_SHA
            and item['size_in_bytes'] == 195, 'Missing or expired test archive')
    return dict(probe=True, url=api(path + '/zip', token, True), size=195, digest=PROBE_DIGEST)


def download(info, target):
    url = urlsplit(info['url'])
    require(url.scheme == 'https' and url.hostname and url.port in (None, 443)
            and not url.username and not url.password
            and url.hostname.endswith(('.blob.core.windows.net', '.actions.githubusercontent.com',
                                       '.githubusercontent.com')), 'Unexpected storage host')
    conn = http.client.HTTPSConnection(url.hostname, timeout=90)
    try:
        conn.request('GET', url.path + '?' + url.query, headers={'User-Agent':'Takt-release-review'})
        response = conn.getresponse()
        require(response.status == 200, 'Artifact download HTTP %d' % response.status)
        digest = hashlib.sha256()
        size = 0
        with target.open('xb') as out:
            while True:
                block = response.read(256 * 1024)
                if not block:
                    break
                size += len(block)
                require(size <= info['size'], 'Artifact size exceeded')
                digest.update(block)
                out.write(block)
        require(size == info['size'] and 'sha256:' + digest.hexdigest() == info['digest'],
                'Actions archive integrity check failed')
    finally:
        conn.close()


def review(info, archive, folder):
    android = info['platform'] == 'android'
    names = ['Takt-' + info['version'] + '-macos-arm64.' + ext for ext in ('dmg', 'app.zip', 'app.tar.gz')]
    if android:
        names = ['Takt-' + info['version'] + '-android-universal-unsigned.apk']
    files = []
    with zipfile.ZipFile(archive) as z:
        require(sorted(z.namelist()) == sorted(names), 'Unexpected package names or count')
        for name in names:
            entry = z.getinfo(name)
            require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                    and 0 < entry.file_size <= (150 * 1024**2 if android else LIMIT), 'Invalid archive entry')
            digest = hashlib.sha256()
            with z.open(entry) as src, (folder / name).open('xb') as out:
                while True:
                    block = src.read(256 * 1024)
                    if not block:
                        break
                    digest.update(block)
                    out.write(block)
                require(out.tell() == entry.file_size, 'Unexpected file size')
            if android:
                with zipfile.ZipFile(folder / name) as apk:
                    entries = apk.namelist()
                    require(len(entries) == len(set(entries)), 'Duplicate APK entries')
                    expected = ['AndroidManifest.xml'] + [f'lib/{abi}/libtakt_lib.so'
                        for abi in ('arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64')]
                    require(all(key in entries and apk.getinfo(key).file_size > 0 for key in expected),
                            'Incomplete universal APK')
            files.append(dict(name=name, size=entry.file_size, sha256=digest.hexdigest()))
    manifest = dict(schema=1, repository=REPO, commit=info['commit'], runId=info['runId'],
                    platform=info['platform'], version=info['version'], files=files)
    raw = (json.dumps(manifest, indent=2) + '\n').encode()
    (folder / 'review.json').write_bytes(raw)
    return hashlib.sha256(raw).hexdigest()


def remote(info):
    os.umask(0o077)
    if info is None:
        conn = http.client.HTTPSConnection('api.github.com', timeout=15)
        conn.request('GET', '/zen', headers={'User-Agent':'Takt-release-review'})
        status = conn.getresponse().status
        conn.close()
        require(status == 200, 'GitHub connectivity HTTP %d' % status)
        print('VPS -> GitHub API: OK. Free MiB:', shutil.disk_usage('/var/lib').free // 1024**2)
        return
    if info.get('probe'):
        expected = ('Takt delivery probe ' + PROBE_SHA + '\n').encode()
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / 'probe.zip'
            download(info, archive)
            with zipfile.ZipFile(archive) as z:
                require(z.namelist() == ['probe.txt']
                        and z.getinfo('probe.txt').file_size == len(expected)
                        and z.read('probe.txt') == expected, 'Unexpected test payload')
        print('GitHub Actions -> VPS OK. SHA256 OK. Temporary archive removed.')
        return
    STAGING.mkdir(mode=0o700, exist_ok=True)
    st = STAGING.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid() and not (st.st_mode & 0o077),
            'Check staging folder permissions')
    require(shutil.disk_usage(STAGING).free > 2 * 1024**3, 'Low disk space')
    dest = STAGING / (info['platform'] + '-' + info['runId'])
    require(not dest.exists() and not dest.is_symlink(), 'Review folder already exists')
    with tempfile.TemporaryDirectory(dir=STAGING) as tmp:
        archive = Path(tmp) / 'artifact.zip'
        folder = Path(tmp) / 'review'
        folder.mkdir()
        download(info, archive)
        checksum = review(info, archive, folder)
        folder.rename(dest)
    print('Staged only:', dest)
    print('Review SHA256:', checksum)



# LOCAL ENTRY POINT
def main():
    if __file__ == '<stdin>':
        return remote(None)
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--probe', action='store_true')
    modes.add_argument('--macos', nargs=3, metavar=('RUN_ID','COMMIT','VERSION'))
    modes.add_argument('--android', nargs=3, metavar=('RUN_ID','COMMIT','VERSION'))
    args = parser.parse_args()
    info = None
    if args.macos or args.android or args.probe:
        token = ''
        if shutil.which('gh'):
            result = subprocess.run(['gh','auth','token','--hostname','github.com'],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            if result.returncode == 0:
                token = result.stdout.strip()
        if not token:
            raise ValueError('Run gh auth login on the Mac before transferring a release.')
        if args.probe:
            info = probe_ticket(token)
        elif args.android:
            info = ticket(*args.android, token, 'android')
        else:
            info = ticket(*args.macos, token)
    else:
        print('Mac GitHub CLI:', 'installed' if shutil.which('gh') else 'not installed', flush=True)
    source = Path(__file__).read_text().split('# LOCAL ENTRY POINT')[0]
    # The server receives a short-lived URL over stdin. No token, command-line URL or persistent credentials.
    source += '\ntry:\n    remote(' + repr(info) + ')\nexcept Exception as e:\n    sys.exit(str(e) if type(e) is ValueError else type(e).__name__)\n'
    subprocess.run(['ssh','-T','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',
                    SERVER,'python3 -I -'], input=source.encode(),check=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        sys.exit(str(e) if type(e) is ValueError else type(e).__name__)
