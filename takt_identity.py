"""Optional sign-in methods for local Takt accounts."""
import base64
import hashlib
import hmac
import io
import json
import re
import secrets
import time
from urllib.parse import urlencode, urlsplit

import takt_breach
import takt_password_sources
from takt_breach import check_password, remember

import pyotp
import qrcode
import requests
import webauthn
from cryptography.fernet import Fernet, InvalidToken
from flask import current_app, render_template, request, session, Response
from google.auth.transport.requests import Request
from google.oauth2.id_token import verify_oauth2_token
from webauthn.helpers import bytes_to_base64url
from webauthn.helpers.structs import AuthenticatorSelectionCriteria, ResidentKeyRequirement, UserVerificationRequirement

SCHEMA = """
CREATE TABLE IF NOT EXISTS login_protection (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    leaked INTEGER, otp TEXT, last_step INTEGER, google_sub TEXT UNIQUE,
    credential BLOB UNIQUE, public_key BLOB, counter INTEGER,
    alerts INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS pending_login_alerts (
    binding TEXT PRIMARY KEY REFERENCES app_session_bindings(token_hash) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS identity_challenges (
    ticket TEXT PRIMARY KEY, purpose TEXT NOT NULL, binding TEXT NOT NULL,
    value TEXT NOT NULL, expires INTEGER NOT NULL
);
"""


def leak_warning(leaked, payload, password):
    if leaked and payload.get('accept_risk') is not True:
        return {'code': 'PASSWORD_LEAKED', 'error': 'Этот пароль уже был в утечках. Выберите другой пароль.'}
    if (current_app.config['BREACH_CHECK'] and payload.get('accept_risk') is not True
            and takt_password_sources.common_password(password)):
        return {'code': 'PASSWORD_COMMON', 'error': 'Это распространённый пароль. Выберите другой пароль.'}


def origin():
    value = current_app.config.get('AUTH_ORIGIN', '')
    # Google rejects public IP literals. Never build a redirect from a Host header.
    if not isinstance(value, str) or not re.fullmatch(
            r'https://(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}(:[0-9]{1,5})?', value):
        return ''
    try:
        return value if urlsplit(value).port != 0 else ''
    except ValueError:
        return ''


GOOGLE_CALLBACK = '/api/auth/google/callback'


def google_page(mode=None, proof=None, error=None, return_to=None):
    nonce = secrets.token_urlsafe(24)
    heading, operation = {
        'login': ('Завершите вход', 'вход'),
        'link': ('Подключите аккаунт Google', 'привязку'),
        'register': ('Продолжите регистрацию', 'регистрацию'),
    }.get(mode, (error, ''))
    return Response(render_template('google-return.html', nonce=nonce, proof=proof,
                                    heading=heading, operation=operation, return_to=return_to),
                    status=400 if error else 200, headers={
                        'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
                        'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex',
                        'Content-Security-Policy': (f"default-src 'none'; script-src 'nonce-{nonce}'; "
                                                   f"style-src 'nonce-{nonce}'; frame-ancestors 'none'; "
                                                   "base-uri 'none'; form-action 'none'")})


def features():
    config = current_app.config
    return dict(google_available=bool(origin() and config.get('GOOGLE_CLIENT_ID') and config.get('GOOGLE_CLIENT_SECRET')),
                passkey_origin=origin())


def protection(db, uid):
    return dict(db.execute('SELECT * FROM login_protection WHERE user_id=?', (uid,)).fetchone() or {})


def info(db, uid):
    row = protection(db, uid)
    monitor = takt_breach.status(db, uid)
    extra = monitor.get('xon', {})
    safe = monitor.get('common') == [] and not extra.get('possible') and not extra.get('unavailable')
    return dict(**features(), password_monitor=monitor, password_leaked=bool(row.get('leaked')),
                protected=monitor['status'] == 'active' and safe and row.get('leaked') == 0 and bool(row.get('otp')),
                two_factor=bool(row.get('otp')), google_linked=bool(row.get('google_sub')),
                has_passkey=bool(row.get('credential')), login_alerts=bool(row.get('alerts', 1)),
                sessions=db.execute('SELECT count(*) FROM app_sessions WHERE user_id=? AND revoked_at IS NULL', (uid,)).fetchone()[0])


def cipher():
    key = current_app.secret_key
    if isinstance(key, str):
        key = key.encode()
    return Fernet(base64.urlsafe_b64encode(hmac.digest(key, b'takt:otp:v1', 'sha256')))


def otp_step(encrypted, code, last=-1):
    if not re.fullmatch('[0-9]{6}', str(code)):
        return None
    try:
        totp = pyotp.TOTP(cipher().decrypt(encrypted.encode()).decode())
    except InvalidToken:
        return None
    now = int(time.time()) // 30
    for step in (now, now - 1, now + 1):
        if step > last and totp.verify(str(code), for_time=step * 30):
            return step
    return None


def require_factor(db, uid, payload):
    row = protection(db, uid)
    if row.get('otp'):
        step = otp_step(row['otp'], payload.get('otp'), row['last_step'])
        if step is None:
            db.rollback()
            return {'code': 'OTP_REQUIRED', 'error': 'Введите новый шестизначный код из приложения.'}
        db.execute('UPDATE login_protection SET last_step=? WHERE user_id=?', (step, uid))


def binding():
    return hashlib.sha256(session.get('csrf_token', '').encode()).hexdigest()


def issue(db, purpose, value, owner='', ttl=300):
    ticket = secrets.token_urlsafe(32)
    db.execute('DELETE FROM identity_challenges WHERE expires<=?', (time.time(),))
    db.execute('INSERT INTO identity_challenges VALUES(?,?,?,?,?)',
               (ticket, purpose, owner, value, int(time.time()) + ttl))
    return ticket


def consume(db, purpose, ticket, owner=''):
    row = db.execute('''DELETE FROM identity_challenges WHERE ticket=? AND purpose=?
        AND binding=? AND expires>? RETURNING value''', (str(ticket), purpose, owner, time.time())).fetchone()
    return row[0] if row else None


def google_subject(db, payload, mode):
    if not features()['google_available']:
        return None
    proof = str(payload.get('proof', '')).strip()
    if not re.fullmatch('[A-Za-z0-9_-]{32}', proof):
        return None
    return consume(db, 'google-' + mode, payload.get('ticket'), hashlib.sha256(proof.encode()).hexdigest())


def link_google(db, uid, payload, mode):
    subject = google_subject(db, payload, mode)
    if not subject or db.execute('SELECT 1 FROM login_protection WHERE google_sub=?', (subject,)).fetchone():
        return False
    return db.execute('UPDATE login_protection SET google_sub=? WHERE user_id=? AND google_sub IS NULL',
                      (subject, uid)).rowcount == 1


def exchange_google(config, code, verifier, nonce):
    client = config['GOOGLE_CLIENT_ID']
    result = requests.post('https://oauth2.googleapis.com/token', data=dict(
        client_id=client, client_secret=config['GOOGLE_CLIENT_SECRET'], code=code, code_verifier=verifier,
        redirect_uri=origin() + GOOGLE_CALLBACK, grant_type='authorization_code'),
        timeout=(3, 6), allow_redirects=False)
    result.raise_for_status()
    claims = verify_oauth2_token(result.json()['id_token'], Request(), client)
    if claims.get('nonce') != nonce or not claims.get('sub') or claims.get('azp', client) != client:
        raise ValueError('Invalid Google assertion')
    return claims['sub']


def register(app, *, get_db, login_required, csrf_required, current_user_id, authenticated_password,
             lock_authenticated_mutation, reply, limit, address, establish_session, reactivate):
    def bad():
        get_db().rollback()
        return reply({'error': 'Не удалось подтвердить вход. Начните заново.'}, 400)

    def throttle():
        return limit('identity', address(), 30, 300)

    @app.post('/api/auth/google/start')
    def google_start():
        if limited := throttle():
            return limited
        payload = request.get_json(silent=True)
        mode = payload.get('mode') if isinstance(payload, dict) else None
        if not features()['google_available'] or mode not in ('login', 'register', 'link'):
            return bad()
        return_to = payload.get('return_to')
        if return_to is not None:
            if not isinstance(return_to, str):
                return bad()
            local = re.fullmatch(r'http://127\.0\.0\.1:([0-9]{4,5})/takt/[a-f0-9]{48}', return_to)
            if return_to not in (origin(), 'https://151.243.181.177') and not (
                    local and 1024 <= int(local[1]) <= 65535):
                return bad()
        db = get_db()
        # The browser gets only state. The originating app keeps a separate,
        # unguessable ticket and must also present the browser's one-time proof.
        verifier, nonce, ticket = [secrets.token_urlsafe(32) for _ in range(3)]
        state = issue(db, 'oauth', json.dumps([mode, verifier, nonce, ticket, return_to]))
        db.commit()
        query = urlencode(dict(client_id=app.config['GOOGLE_CLIENT_ID'], response_type='code', scope='openid',
                              redirect_uri=origin() + GOOGLE_CALLBACK, state=state, nonce=nonce,
                              prompt='select_account', code_challenge_method='S256',
                              code_challenge=bytes_to_base64url(hashlib.sha256(verifier.encode()).digest())))
        return reply({'url': 'https://accounts.google.com/o/oauth2/v2/auth?' + query, 'ticket': ticket})

    @app.get(GOOGLE_CALLBACK)
    def google_return():
        if not features()['google_available'] or request.host.lower() != urlsplit(origin()).netloc.lower():
            return bad()
        db = get_db()
        data = consume(db, 'oauth', request.args.get('state'))
        db.commit()
        if not data:
            return google_page(error='Срок входа истёк или ссылка уже использована')
        mode, verifier, nonce, ticket, *target = json.loads(data)
        return_to = target[0] if target else None
        if request.args.get('error') or not request.args.get('code'):
            return google_page(error='Вход через Google отменён', return_to=return_to)
        try:
            subject = exchange_google(app.config, request.args['code'], verifier, nonce)
        except Exception:
            return google_page(error='Google не подтвердил вход', return_to=return_to)
        proof = secrets.token_urlsafe(24)
        db.execute('INSERT INTO identity_challenges VALUES(?,?,?,?,?)', (
            ticket, 'google-' + mode, hashlib.sha256(proof.encode()).hexdigest(), subject, int(time.time()) + 180))
        db.commit()
        return google_page(mode, proof, return_to=return_to)

    @app.post('/api/auth/passkey/start')
    def passkey_start():
        if limited := throttle():
            return limited
        if not origin():
            return bad()
        db = get_db()
        options = webauthn.generate_authentication_options(rp_id=urlsplit(origin()).hostname,
                                                          user_verification=UserVerificationRequirement.REQUIRED)
        ticket = issue(db, 'signin', options.challenge.hex())
        db.commit()
        return reply(dict(ticket=ticket, options=json.loads(webauthn.options_to_json(options))))

    @app.post('/api/auth/identity')
    def identity_login():
        if limited := throttle():
            return limited
        payload = request.get_json(silent=True) or {}
        db = get_db()
        if not origin() or not isinstance(payload, dict):
            return bad()
        ticket = str(payload.get('ticket', ''))
        if not re.fullmatch(r'[a-zA-Z0-9_-]{43}', ticket):
            return bad()
        if limited := limit('identity-ticket', hashlib.sha256(ticket.encode()).hexdigest(), 8, 300):
            return limited
        db.execute('BEGIN IMMEDIATE')
        if payload.get('method') == 'google':
            subject = google_subject(db, payload, 'login')
            row = db.execute('SELECT user_id FROM login_protection WHERE google_sub=?', (subject,)).fetchone()
        else:
            challenge = consume(db, 'signin', payload.get('ticket'))
            if not challenge:
                return bad()
            try:
                credential = payload['credential']
                key = webauthn.helpers.base64url_to_bytes(credential['id'])
                row = db.execute('SELECT * FROM login_protection WHERE credential=?', (key,)).fetchone()
                if not row:
                    return bad()
                result = webauthn.verify_authentication_response(
                    credential=credential, expected_challenge=bytes.fromhex(challenge), expected_origin=origin(),
                    expected_rp_id=urlsplit(origin()).hostname, credential_public_key=row['public_key'],
                    credential_current_sign_count=row['counter'], require_user_verification=True)
                if result.credential_id != key:
                    return bad()
            except Exception:
                return bad()
            db.execute('UPDATE login_protection SET counter=? WHERE credential=?', (result.new_sign_count, key))
        if not row:
            return bad()
        uid = row['user_id']
        if error := require_factor(db, uid, payload):
            return reply(error, 403)
        reactivate(db, uid)
        return reply(dict(authenticated=True, csrf_token=establish_session(uid)))

    @app.post('/api/account/identity')
    @login_required
    @csrf_required
    def identity_change():
        payload = request.get_json(silent=True) or {}
        db, uid = get_db(), int(current_user_id())
        if not isinstance(payload, dict):
            return bad()
        action = payload.get('action')
        if action == 'check-password-now':
            # This read-only check needs no new password or factor. Enrolment
            # still goes through authenticated_password and the OTP check below.
            if not takt_breach.enabled():
                return reply({'error': 'Проверка утечек отключена на сервере.'}, 503)
            if limited := limit('password-monitor-manual', f'user:{uid}', 1, 60):
                return limited
            takt_breach.run_one(db, int(time.time()), manual_user=uid)
            snapshot = info(db, uid)
            if snapshot['password_monitor']['status'] == 'needs_password':
                return reply({'error': 'Подтвердите текущий пароль для проверки.',
                              'code': 'PASSWORD_MONITOR_REQUIRED'}, 409)
            return reply({key: snapshot[key] for key in ('password_monitor', 'password_leaked', 'protected')})
        if action == 'alerts' and isinstance(payload.get('enabled'), bool):
            db.execute('''INSERT INTO login_protection(user_id,alerts) VALUES(?,?)
                ON CONFLICT(user_id) DO UPDATE SET alerts=excluded.alerts''', (uid, payload['enabled']))
            if not payload['enabled']:
                db.execute('''DELETE FROM pending_login_alerts WHERE binding IN (
                    SELECT token_hash FROM app_session_bindings WHERE user_id=?)''', (uid,))
            db.commit()
            return reply({'ok': True})
        user, failure = authenticated_password(payload)
        if failure:
            return failure
        if action == 'enable-xon' and payload.get('consent') is True:
            if limited := limit('password-monitor-enrol', f'user:{uid}', 1, 60):
                return limited
        if action == 'check-password':
            if not takt_breach.enabled():
                return bad()
            password = str(payload['current_password'])
            leaked = check_password(password)
        if error := lock_authenticated_mutation(user):
            return error
        if action in ('enable-xon', 'disable-xon'):
            on = action == 'enable-xon'
            if on and payload.get('consent') is not True:
                db.rollback()
                return bad()
            if not takt_breach.configure_extra(db, user, str(payload['current_password']), on):
                db.rollback()
                return reply({'error': 'Сначала включите проверку утечек.', 'code': 'PASSWORD_MONITOR_REQUIRED'}, 409)
            db.commit()
            if on:
                takt_breach.run_one(db, int(time.time()), manual_user=uid)
            return reply({'ok': True})
        if action == 'check-password':
            remember(db, uid, leaked, password=password)
            db.commit()
            return reply({'ok': True})
        db.execute('INSERT OR IGNORE INTO login_protection(user_id) VALUES(?)', (uid,))
        row = protection(db, uid)
        result = {'ok': True}
        if action == 'otp-start' and not row['otp']:
            secret = pyotp.random_base32()
            ticket = issue(db, 'enrol', cipher().encrypt(secret.encode()).decode(), binding())
            db.commit()
            qr = io.BytesIO()
            qrcode.make(pyotp.TOTP(secret).provisioning_uri(user['username'], issuer_name='Такт')).save(qr, format='PNG')
            return reply(dict(ticket=ticket, secret=secret, qr=base64.b64encode(qr.getvalue()).decode()))
        if action == 'otp-confirm' and not row['otp']:
            token = consume(db, 'enrol', payload.get('ticket'), binding())
            step = otp_step(token, payload.get('otp')) if token else None
            if step is None:
                db.rollback()
                return reply({'error': 'Проверьте код. Для подключения отведено 5 минут.'}, 400)
            db.execute('UPDATE login_protection SET otp=?,last_step=? WHERE user_id=?', (token, step, uid))
            db.execute("DELETE FROM identity_challenges WHERE purpose='enrol' AND binding=?", (binding(),))
        elif action == 'otp-off':
            db.execute('UPDATE login_protection SET otp=NULL,last_step=NULL WHERE user_id=?', (uid,))
        elif action == 'google-link':
            if not link_google(db, uid, payload, 'link'):
                return bad()
        elif action == 'google-off':
            db.execute('UPDATE login_protection SET google_sub=NULL WHERE user_id=?', (uid,))
        elif action == 'key-start' and origin() and not row['credential']:
            options = webauthn.generate_registration_options(
                rp_id=urlsplit(origin()).hostname, rp_name='Такт', user_name=user['username'],
                user_id=secrets.token_bytes(32), authenticator_selection=AuthenticatorSelectionCriteria(
                    resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED))
            result = dict(ticket=issue(db, 'key', options.challenge.hex(), binding()),
                          options=json.loads(webauthn.options_to_json(options)))
        elif action == 'key-confirm' and origin() and not row['credential']:
            challenge = consume(db, 'key', payload.get('ticket'), binding())
            if not challenge:
                return bad()
            try:
                verified = webauthn.verify_registration_response(
                    credential=payload['credential'], expected_challenge=bytes.fromhex(challenge),
                    expected_rp_id=urlsplit(origin()).hostname, expected_origin=origin(), require_user_verification=True)
            except Exception:
                return bad()
            if db.execute('SELECT 1 FROM login_protection WHERE credential=?', (verified.credential_id,)).fetchone():
                return bad()
            db.execute('UPDATE login_protection SET credential=?,public_key=?,counter=? WHERE user_id=?',
                       (verified.credential_id, verified.credential_public_key, verified.sign_count, uid))
        elif action == 'key-off':
            db.execute('UPDATE login_protection SET credential=NULL,public_key=NULL,counter=NULL WHERE user_id=?', (uid,))
        else:
            return bad()
        db.commit()
        return reply(result)
