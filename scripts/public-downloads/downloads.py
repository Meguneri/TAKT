"""Public installers only. No account DB, app secrets or authentication cookies."""
import re
from pathlib import Path
from flask import Flask, abort, render_template, send_file

app = Flask(__name__, static_folder=None, template_folder='.')
folder = Path('/packages')
labels = {'macos-arm64.dmg': ('macOS', 'Apple Silicon', 'DMG'),
          'macos-x64.dmg': ('macOS', 'Intel', 'DMG'),
          'windows-x64-setup.exe': ('Windows', '64 бита', 'EXE'),
          'android-universal-release.apk': ('Android', 'Универсальная версия', 'APK')}


def latest():
    files = {}
    for path in folder.iterdir():
        match = re.fullmatch(r'Takt-([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})-(.+)', path.name)
        if not match or match[2] not in labels or path.is_symlink() or not path.is_file():
            continue
        stat = path.stat()
        if stat.st_nlink != 1 or not stat.st_size:
            continue
        version = tuple(map(int, match[1].split('.')))
        if match[2] not in files or files[match[2]][0] < version:
            files[match[2]] = (version, path.name, match[1], round(stat.st_size / 1048576, 1))
    return {files[k][1]: (*labels[k], *files[k][2:]) for k in labels if k in files}


@app.after_request
def headers(response):
    response.headers.update({'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        'Cache-Control':'no-store'})
    return response


@app.get('/downloads', strict_slashes=False)
def page():
    return render_template('index.html', files=latest())


@app.get('/downloads/files/<name>')
def package(name):
    if name not in latest():
        abort(404)
    return send_file(folder/name, as_attachment=True, conditional=True, mimetype='application/octet-stream')
