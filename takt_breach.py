"""Periodic Pwned Passwords checks for the VPS password provider."""
import base64
import hashlib
import hmac
import os
import re
import secrets
import stat
import tempfile
import threading
import time
from pathlib import Path

import requests
from cryptography.fernet import Fernet, InvalidToken
from flask import current_app

INTERVAL = 6 * 3600
RETRY = 15 * 60

SCHEMA = """
CREATE TABLE IF NOT EXISTS password_monitor (
    user_id INTEGER PRIMARY KEY REFERENCES login_protection(user_id) ON DELETE CASCADE,
    token TEXT NOT NULL, checked_at INTEGER, due_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('active','retry','pending'))
);
CREATE INDEX IF NOT EXISTS password_monitor_due ON password_monitor(due_at);
"""


def _range(prefix):
    try:
        reply = requests.get('https://api.pwnedpasswords.com/range/' + prefix,
                             headers={'Add-Padding': 'true'}, timeout=(2, 3), allow_redirects=False)
        if reply.status_code != 200:
            return None
        lines = reply.text.splitlines()
        if not lines or any(not re.fullmatch(r'[A-Fa-f0-9]{35}:[0-9]{1,16}', line) for line in lines):
            return None
        return [line[:35].upper() for line in lines if int(line[36:]) > 0]
    except requests.RequestException:
        return None


def _digest(password):
    # SHA-1 is the provider's lookup format only. Never persist this value.
    return hashlib.sha1(password.encode(), usedforsecurity=False).hexdigest().upper()


def check_password(password):
    if not current_app.config['BREACH_CHECK']:
        return None
    digest = _digest(password)
    suffixes = _range(digest[:5])
    return None if suffixes is None else digest[5:] in suffixes


def init_monitor(app):
    """Require both the server secret and a local key excluded from SQLite backups."""
    if not app.config['BREACH_CHECK'] or not app.config['BREACH_MONITOR']:
        return
    path = Path(app.config['DATABASE']).with_suffix('.breach-key')
    try:
        if not path.exists():
            # Publish a complete 0600 key atomically, even with multiple workers.
            with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
                tmp.write(secrets.token_bytes(32))
                tmp.flush()
                os.fsync(tmp.fileno())
                try:
                    os.link(tmp.name, path)
                except FileExistsError:
                    pass
        with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)), 'rb') as f:
            info = os.fstat(f.fileno())
            key = f.read(33)
            if (not stat.S_ISREG(info.st_mode) or len(key) != 32 or
                    (os.name == 'posix' and info.st_mode & 0o077)):
                raise OSError('Invalid password monitor key')
    except OSError:
        # Preserve login and one-off checks even when persistent storage is unavailable.
        app.logger.error('password_monitor_key_unavailable')
        return
    secret = app.secret_key
    if isinstance(secret, str):
        secret = secret.encode()
    app.extensions['breach_key'] = hmac.digest(secret, b'takt:monitor:v1:' + key, 'sha256')


def _keys(uid, password_hash):
    # Separate from OTP and from other users. Rotating the salted login hash
    # invalidates the old token, even if a password is later reused.
    secret = current_app.extensions['breach_key']
    context = f'takt:breach:v1:{uid}:{password_hash}'.encode()
    key = hmac.digest(secret, context, 'sha256')
    cipher = Fernet(base64.urlsafe_b64encode(hmac.digest(key, b'seal', 'sha256')))
    return cipher, hmac.digest(key, b'match', 'sha256')


def enabled():
    return current_app.config['BREACH_CHECK'] and 'breach_key' in current_app.extensions


def remember(db, uid, leaked, *, password, changed=False):
    # Same transaction as the authenticated login or password replacement.
    # A known exposure stays visible through outages and subsequent checks.
    db.execute('''INSERT INTO login_protection(user_id,leaked) VALUES(?,?)
        ON CONFLICT(user_id) DO UPDATE SET leaked=CASE
        WHEN ? THEN excluded.leaked WHEN leaked=1 THEN 1
        ELSE COALESCE(excluded.leaked, leaked) END''', (uid, leaked, changed))
    if changed:
        db.execute('DELETE FROM password_monitor WHERE user_id=?', (uid,))
    if not enabled():
        return
    login_hash = db.execute('SELECT password_hash FROM users WHERE id=?', (uid,)).fetchone()[0]
    cipher, key = _keys(uid, login_hash)
    digest = _digest(password).encode('ascii')
    token = cipher.encrypt(digest[:5] + hmac.digest(key, digest, 'sha256')).decode('ascii')
    now = int(time.time())
    db.execute('''INSERT INTO password_monitor(user_id,token,checked_at,due_at,state)
        VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,
        checked_at=COALESCE(excluded.checked_at,checked_at), due_at=excluded.due_at,
        state=excluded.state''', (uid, token, now if leaked is not None else None,
                                  now + (RETRY if leaked is None else INTERVAL),
                                  'retry' if leaked is None else 'active'))


def status(db, uid):
    if not enabled():
        return {'status': 'disabled'}
    row = db.execute('SELECT checked_at,state,due_at FROM password_monitor WHERE user_id=?', (uid,)).fetchone()
    if not row:
        return {'status': 'needs_password'}
    state = 'pending' if row['due_at'] <= time.time() else row['state']
    return {'status': state, 'checked_at': row['checked_at']}


def run_one(db, now, *, manual_user=None):
    if not enabled():
        return False
    select = '''SELECT m.user_id, m.token, u.password_hash, m.state, m.due_at
        FROM password_monitor m JOIN users u ON u.id=m.user_id '''
    if manual_user is None:
        # Keep the periodic path on the due_at index, independent of account count.
        row = db.execute(select + 'WHERE m.due_at<=? ORDER BY m.due_at LIMIT 1', (now,)).fetchone()
    else:
        row = db.execute(select + '''WHERE m.user_id=? AND (m.state!='pending' OR m.due_at<=?)''',
                         (manual_user, now)).fetchone()
    if not row:
        return False
    uid, token, login_hash, state, due_at = row
    # Both routes share a lease. Never check the same ticket concurrently or
    # hold a database writer while contacting the external service.
    with db:
        claimed = db.execute('''UPDATE password_monitor SET due_at=?, state='pending'
            WHERE user_id=? AND token=? AND due_at=? AND state=?''', (now + RETRY, uid, token, due_at, state))
        if not claimed.rowcount:
            return False
    cipher, key = _keys(uid, login_hash)
    try:
        payload = cipher.decrypt(token.encode('ascii'))
    except InvalidToken:
        # A rotated secret requires confirmation again. Keep any known alert.
        with db:
            db.execute('DELETE FROM password_monitor WHERE user_id=? AND token=?', (uid, token))
        return True
    prefix, tag = payload[:5].decode('ascii'), payload[5:]
    suffixes = _range(prefix)
    if suffixes is None:
        with db:
            db.execute('''UPDATE password_monitor SET state='retry'
                WHERE user_id=? AND token=? AND due_at=?''', (uid, token, now + RETRY))
        return True
    leaked = any(hmac.compare_digest(tag, hmac.digest(key, (prefix + suffix).encode('ascii'), 'sha256'))
                 for suffix in suffixes)
    with db:
        # Do not apply a stale result after re-enrolment, recovery or deletion.
        saved = db.execute('''UPDATE password_monitor SET checked_at=?, due_at=?, state='active'
            WHERE user_id=? AND token=? AND due_at=?
            AND EXISTS(SELECT 1 FROM users WHERE id=? AND password_hash=?)''',
                           (now, now + INTERVAL, uid, token, now + RETRY, uid, login_hash))
        if saved.rowcount:
            db.execute('UPDATE login_protection SET leaked=? WHERE user_id=? AND leaked IS NOT 1', (leaked, uid))
    return True


def start_poller(app, get_db):
    # Start after fork. The VPS health check also starts this on an idle server.
    if app.testing or not app.config['BREACH_CHECK'] or 'breach_key' not in app.extensions:
        return
    with app.extensions['breach_start_lock']:
        if 'breach_thread' in app.extensions:
            return
        stop = threading.Event()
        app.extensions['breach_stop'] = stop

        def run():
            while not stop.is_set():
                delay = 30
                try:
                    with app.app_context():
                        if run_one(get_db(), int(time.time())):
                            delay = 1
                except Exception as error:
                    # Exception details can contain the range URL.
                    app.logger.warning('password_monitor_error type=%s', type(error).__name__)
                stop.wait(delay)

        thread = threading.Thread(target=run, name='takt-password-monitor', daemon=True)
        app.extensions['breach_thread'] = thread
        thread.start()
