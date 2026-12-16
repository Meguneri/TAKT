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


def ticket(run_id, commit, version, token):
    require(re.fullmatch('[1-9][0-9]*', run_id) and re.fullmatch('[a-f0-9]{40}', commit)
            and re.fullmatch(r'[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}', version), 'Invalid release identifiers')
    endpoint = '/actions/runs/' + run_id
    run = api(endpoint, token)
    require(run['repository']['full_name'] == REPO and str(run['id']) == run_id
            and run['head_branch'] == 'development' and run['head_sha'] == commit
            and run['path'] == '.github/workflows/build-macos.yml'
            and run['event'] == 'workflow_dispatch' and run['status'] == 'completed'
            and run['conclusion'] == 'success', 'Run is not an approved source for staging')
    items = api(endpoint + '/artifacts?per_page=100', token)
    matches = [a for a in items['artifacts'] if a['name'] == 'takt-macos-' + commit]
    require(items['total_count'] <= 100 and len(matches) == 1 and not matches[0]['expired'],
            'No unique active Actions archive for this commit')
    item = matches[0]
    require(0 < item['size_in_bytes'] <= 3 * LIMIT and
            re.fullmatch('sha256:[0-9a-f]{64}', item.get('digest') or ''), 'Missing digest or invalid size')
    url = api('/actions/artifacts/%d/zip' % item['id'], token, True)
    return dict(url=url, size=item['size_in_bytes'], digest=item['digest'], runId=run_id,
                commit=commit, version=version)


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
    names = ['Takt-' + info['version'] + '-macos-arm64.' + ext for ext in ('dmg', 'app.zip', 'app.tar.gz')]
    files = []
    with zipfile.ZipFile(archive) as z:
        require(sorted(z.namelist()) == sorted(names), 'Unexpected package names or count')
        for name in names:
            entry = z.getinfo(name)
            require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                    and 0 < entry.file_size <= LIMIT, 'Invalid archive entry')
            digest = hashlib.sha256()
            with z.open(entry) as src, (folder / name).open('xb') as out:
                while True:
                    block = src.read(256 * 1024)
                    if not block:
                        break
                    digest.update(block)
                    out.write(block)
                require(out.tell() == entry.file_size, 'Unexpected file size')
            files.append(dict(name=name, size=entry.file_size, sha256=digest.hexdigest()))
    manifest = dict(schema=1, repository=REPO, commit=info['commit'], runId=info['runId'],
                    platform='macos', version=info['version'], files=files)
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
    STAGING.mkdir(mode=0o700, exist_ok=True)
    st = STAGING.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid() and not (st.st_mode & 0o077),
            'Check staging folder permissions')
    require(shutil.disk_usage(STAGING).free > 2 * 1024**3, 'Low disk space')
    dest = STAGING / ('macos-' + info['runId'])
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
    parser.add_argument('--macos', nargs=3, metavar=('RUN_ID','COMMIT','VERSION'))
    args = parser.parse_args()
    info = None
    if args.macos:
        token = ''
        if shutil.which('gh'):
            result = subprocess.run(['gh','auth','token','--hostname','github.com'],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            if result.returncode == 0:
                token = result.stdout.strip()
        if not token:
            raise ValueError('Run gh auth login on the Mac before transferring a release.')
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
