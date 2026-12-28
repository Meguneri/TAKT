"""Account recovery and retirement for the VPS password-authenticated service.

Recovery tokens are high-entropy one-time secrets. Shared conversation history
keeps an anonymous author row; deleting that row would corrupt other accounts.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from pathlib import Path

from flask import jsonify, request, session
import takt_identity
import takt_admin
from takt_group_routes import leave_admin_role
from werkzeug.security import check_password_hash, generate_password_hash


SCHEMA = """
CREATE TABLE IF NOT EXISTS account_security (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    recovery_hash TEXT,
    recovery_created_at TEXT,
    recovery_used_at TEXT,
    deleted_at TEXT
);
"""


def register_routes(app, *, get_db, login_required, csrf_required, current_user_id,
                    establish_session, request_device_id, utc_now, enforce_request_limit,
                    client_network_address, normalize_username, is_service_moderator,
                    emit_chat_event, unlink_if_available, session_credentials_revoked, reactivate):
    def private_response(payload, status=200):
        response = jsonify(payload)
        response.headers['Cache-Control'] = 'no-store'
        return response, status

    def revoke_credentials(db, user_id, now, *, preserve_device=None):
        db.execute('UPDATE app_session_bindings SET revoked_at = ? WHERE user_id = ?', (now, user_id))
        db.execute('UPDATE app_sessions SET revoked_at = ? WHERE user_id = ?', (now, user_id))
        # Current-device private keys remain valid after an authenticated password
        # change; recovery and account deletion revoke every device instead.
        db.execute("UPDATE e2ee_devices SET status='revoked',revoked_at=? WHERE user_id=? AND (? IS NULL OR device_id!=?)",
                   (now, user_id, preserve_device, preserve_device))
        db.execute('DELETE FROM mls_key_packages WHERE user_id=? AND (? IS NULL OR device_id!=?)',
                   (user_id, preserve_device, preserve_device))
        for table in ('push_subscriptions', 'native_push_subscriptions'):
            db.execute(f'DELETE FROM {table} WHERE user_id=? AND (? IS NULL OR device_id!=?)',
                       (user_id, preserve_device, preserve_device))
        db.execute('DELETE FROM user_presence_sessions WHERE user_id=?', (user_id,))

    def authenticated_password(payload):
        limited = enforce_request_limit('account-reauth', f'user:{current_user_id()}', 10, 300)
        if limited:
            return None, limited
        db = get_db()
        # Scrypt runs without a writer lock. The short mutation transaction below
        # revalidates the exact credential snapshot and current session binding.
        user = db.execute('''SELECT id,username,password_hash FROM users WHERE id=?
            AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)''',
                          (int(current_user_id()),)).fetchone()
        supplied = str(payload.get('current_password', ''))
        if not user or not user['password_hash'] or len(supplied) > 1024 or not check_password_hash(user['password_hash'], supplied):
            return None, private_response({'error': 'Подтвердите текущий пароль', 'code': 'REAUTH_REQUIRED'}, 403)
        return user, None

    def lock_authenticated_mutation(user):
        db = get_db()
        db.execute('BEGIN IMMEDIATE')
        if session_credentials_revoked(db, int(user['id'])):
            db.rollback()
            return private_response({'error': 'Этот сеанс завершён', 'code': 'SESSION_REVOKED'}, 401)
        current = db.execute('SELECT username,password_hash FROM users WHERE id=?', (user['id'],)).fetchone()
        if not current or current['username'] != user['username'] or current['password_hash'] != user['password_hash']:
            db.rollback()
            return private_response({'error': 'Подтвердите текущий пароль', 'code': 'REAUTH_REQUIRED'}, 403)
        payload = request.get_json(silent=True) or {}
        if not (request.endpoint == 'identity_change' and payload.get('action') == 'key-start'):
            if error := takt_identity.require_factor(db, user['id'], payload):
                return private_response(error, 403)
        return None

    takt_identity.register(app, get_db=get_db, login_required=login_required, csrf_required=csrf_required,
                           current_user_id=current_user_id, authenticated_password=authenticated_password,
                           lock_authenticated_mutation=lock_authenticated_mutation, reply=private_response,
                           limit=enforce_request_limit, address=client_network_address,
                           establish_session=establish_session, reactivate=reactivate)

    def password_error(password):
        return not 8 <= len(password) <= 1024

    @app.get('/api/account/security')
    @login_required
    def account_security():
        user_id, db = int(current_user_id()), get_db()
        row = db.execute('SELECT recovery_hash,recovery_created_at,recovery_used_at FROM account_security WHERE user_id=?', (user_id,)).fetchone()
        user = db.execute('SELECT password_hash FROM users WHERE id=?', (user_id,)).fetchone()
        return private_response({
            **takt_identity.info(db, user_id),
            'password_auth': bool(user and user['password_hash']),
            'recovery_ready': bool(row and row['recovery_hash'] and not row['recovery_used_at']),
            'recovery_created_at': row['recovery_created_at'] if row else None,
            'service_moderator': is_service_moderator(user_id),
            'admin': takt_admin.is_admin(user_id),
            'support_replies': True,
        })

    @app.post('/api/account/recovery-code')
    @login_required
    @csrf_required
    def issue_recovery_code():
        user, error = authenticated_password(request.get_json(silent=True) or {})
        if error:
            return error
        if error := lock_authenticated_mutation(user):
            return error
        raw, now = secrets.token_hex(32).upper(), utc_now()
        digest = hashlib.sha256(raw.encode('ascii')).hexdigest()
        get_db().execute('''INSERT INTO account_security(user_id,recovery_hash,recovery_created_at,recovery_used_at)
                          VALUES(?,?,?,NULL) ON CONFLICT(user_id) DO UPDATE SET
                          recovery_hash=excluded.recovery_hash,recovery_created_at=excluded.recovery_created_at,recovery_used_at=NULL''',
                         (user['id'], digest, now))
        get_db().commit()
        return private_response({'recovery_code': '-'.join(raw[index:index+8] for index in range(0, len(raw), 8)), 'created_at': now})

    @app.post('/api/account/password')
    @login_required
    @csrf_required
    def change_password():
        payload = request.get_json(silent=True) or {}
        password = str(payload.get('new_password', ''))
        if password_error(password):
            return private_response({'error': 'Пароль должен содержать от 8 до 1024 символов'}, 400)
        user, error = authenticated_password(payload)
        if error:
            return error
        leaked = takt_identity.check_password(password)
        if warning := takt_identity.leak_warning(leaked, payload, password):
            return private_response(warning, 409)
        password_hash = generate_password_hash(password)
        if error := lock_authenticated_mutation(user):
            return error
        db, now = get_db(), utc_now()
        device_id = request_device_id()
        db.execute('UPDATE users SET password_hash=? WHERE id=?', (password_hash, user['id']))
        db.execute('UPDATE account_security SET recovery_hash=NULL,recovery_used_at=? WHERE user_id=?', (now, user['id']))
        takt_identity.remember(db, user['id'], leaked, password=password, changed=True)
        revoke_credentials(db, user['id'], now, preserve_device=device_id)
        # Rotate the cookie binding too, making copies of the old cookie unusable.
        token = establish_session(int(user['id']), device_id=device_id)
        return private_response({'ok': True, 'authenticated': True, 'csrf_token': token, 'recovery_code_invalidated': True})

    @app.post('/api/auth/recover')
    def recover_account():
        payload = request.get_json(silent=True) or {}
        username = normalize_username(str(payload.get('username', '')))[:100]
        for scope, subject, limit in (('auth-recover-ip', client_network_address(), 20), ('auth-recover-account', username or 'invalid', 10)):
            limited = enforce_request_limit(scope, subject, limit, 300)
            if limited:
                return limited
        password = str(payload.get('new_password', ''))
        if password_error(password):
            return private_response({'error': 'Пароль должен содержать от 8 до 1024 символов'}, 400)
        supplied_code = str(payload.get('recovery_code', ''))
        raw = re.sub(r'[\s-]', '', supplied_code).upper() if len(supplied_code) <= 200 else ''
        digest = hashlib.sha256(raw.encode('utf-8')).hexdigest()
        db = get_db()
        def recovery_snapshot():
            return db.execute('''SELECT u.id,s.recovery_hash FROM users u JOIN account_security s ON s.user_id=u.id
                WHERE u.username=? AND s.deleted_at IS NULL AND s.recovery_used_at IS NULL''', (username,)).fetchone()

        def valid_recovery(row):
            matches = hmac.compare_digest(str(row['recovery_hash'] or '') if row else '0' * 64, digest)
            return bool(re.fullmatch(r'[0-9A-F]{64}', raw) and row and matches)

        # Reject invalid codes before expensive hashing; consume a still-valid
        # code only under the writer lock after the password hash is ready.
        row = recovery_snapshot()
        if not valid_recovery(row):
            return private_response({'error': 'Логин или код восстановления не подходит', 'code': 'RECOVERY_INVALID'}, 401)
        leaked = takt_identity.check_password(password)
        if warning := takt_identity.leak_warning(leaked, payload, password):
            return private_response(warning, 409)
        password_hash = generate_password_hash(password)
        db.execute('BEGIN IMMEDIATE')
        current = recovery_snapshot()
        if not valid_recovery(current) or current['id'] != row['id']:
            db.rollback()
            return private_response({'error': 'Логин или код восстановления не подходит', 'code': 'RECOVERY_INVALID'}, 401)
        now = utc_now()
        db.execute('UPDATE account_security SET recovery_hash=NULL,recovery_used_at=? WHERE user_id=?', (now, row['id']))
        db.execute('UPDATE users SET password_hash=? WHERE id=?', (password_hash, row['id']))
        db.execute('DELETE FROM login_protection WHERE user_id=?', (row['id'],))
        takt_identity.remember(db, row['id'], leaked, password=password, changed=True)
        revoke_credentials(db, row['id'], now)
        token = establish_session(int(row['id']))
        return private_response({'ok': True, 'authenticated': True, 'csrf_token': token})

    @app.delete('/api/account')
    @login_required
    @csrf_required
    def delete_account():
        payload = request.get_json(silent=True) or {}
        user, error = authenticated_password(payload)
        if error:
            return error
        if error := lock_authenticated_mutation(user):
            return error
        db, user_id, now = get_db(), int(user['id']), utc_now()
        if str(payload.get('confirmation', '')).strip() != user['username']:
            db.rollback()
            return private_response({'error': 'Для подтверждения введите свой логин', 'code': 'CONFIRMATION_REQUIRED'}, 400)
        orphaned = db.execute('''SELECT c.id,c.title FROM chats c JOIN chat_members mine ON mine.chat_id=c.id
            WHERE c.kind='group' AND mine.user_id=? AND mine.role='admin' AND mine.removed_at IS NULL
              AND EXISTS(SELECT 1 FROM chat_members peer WHERE peer.chat_id=c.id AND peer.user_id!=? AND peer.removed_at IS NULL)
              AND NOT EXISTS(SELECT 1 FROM chat_members admin WHERE admin.chat_id=c.id AND admin.user_id!=? AND admin.role='admin' AND admin.removed_at IS NULL AND admin.trashed_at IS NULL)''',
            (user_id, user_id, user_id)).fetchall()
        if orphaned:
            db.rollback()
            return private_response({'error': 'Сначала назначьте другого администратора в своих группах', 'code': 'GROUP_ADMIN_REQUIRED',
                                     'chats': [dict(row) for row in orphaned]}, 409)
        for group in db.execute("SELECT chat_id FROM group_policy WHERE owner_id=?", (user_id,)).fetchall():
            if not leave_admin_role(db, group[0], user_id, now, leaving=True):
                db.rollback()
                return private_response({'error': 'Сначала передайте группу', 'code': 'GROUP_ADMIN_REQUIRED'}, 409)
        chats = [row[0] for row in db.execute('SELECT chat_id FROM chat_members WHERE user_id=?', (user_id,))]
        avatar = db.execute('SELECT storage_key FROM profile_avatars WHERE user_id=?', (user_id,)).fetchone()
        active_calls = db.execute('''SELECT call.id,call.chat_id FROM calls call JOIN chats chat ON chat.id=call.chat_id
            WHERE call.status IN ('ringing','active') AND (call.initiator_id=? OR (chat.kind='direct' AND EXISTS(
                SELECT 1 FROM chat_members member WHERE member.chat_id=chat.id AND member.user_id=?)))''', (user_id, user_id)).fetchall()
        for call in active_calls:
            db.execute("UPDATE calls SET status='ended',ended_at=? WHERE id=?", (now, call['id']))
            emit_chat_event(db, call['chat_id'], 'call', {'call_id': call['id'], 'status': 'ended'})
        # Saved history belongs only to this account. A forwarded attachment may
        # remain referenced by another chat, so never cascade-delete its storage.
        saved_ids = [row[0] for row in db.execute('SELECT id FROM chats WHERE saved_owner_id=?', (user_id,))]
        for chat_id in saved_ids:
            db.execute('DELETE FROM message_attachments WHERE message_id IN (SELECT id FROM messages WHERE chat_id=?)', (chat_id,))
            db.execute("UPDATE messages SET body='',transcript='',attachment_id=NULL,deleted_at=?,edited_at=NULL WHERE chat_id=?", (now, chat_id))
            db.execute('DELETE FROM chat_pinned_messages WHERE chat_id=?', (chat_id,))
        # An upload is private only when no surviving message still references it.
        unshared = db.execute('''SELECT a.id,a.storage_key FROM attachments a WHERE a.uploader_id=?
            AND NOT EXISTS(SELECT 1 FROM message_attachments link JOIN messages message ON message.id=link.message_id
                           WHERE link.attachment_id=a.id AND message.deleted_at IS NULL)
            AND NOT EXISTS(SELECT 1 FROM messages message WHERE message.attachment_id=a.id AND message.deleted_at IS NULL)''',
            (user_id,)).fetchall()
        for attachment in unshared:
            db.execute('UPDATE messages SET attachment_id=NULL WHERE attachment_id=?', (attachment['id'],))
            db.execute('DELETE FROM attachments WHERE id=?', (attachment['id'],))
        revoke_credentials(db, user_id, now)
        for table in ('drafts', 'inbox_items', 'media_favorites', 'emoji_favorites', 'notification_settings',
                      'chat_notification_settings', 'user_appearance_settings', 'profile_avatars', 'profile_avatar_events',
                      'chat_read_state', 'chat_typing_state', 'realtime_events', 'message_reactions'):
            db.execute(f'DELETE FROM {table} WHERE user_id=?', (user_id,))
        db.execute('DELETE FROM user_blocks WHERE blocker_id=? OR blocked_id=?', (user_id, user_id))
        db.execute('UPDATE chat_invites SET revoked_at=?,revoked_by=? WHERE created_by=? AND revoked_at IS NULL', (now, user_id, user_id))
        db.execute('DELETE FROM group_join_requests WHERE user_id=? OR token IN (SELECT token FROM chat_invites WHERE created_by=?)',
                   (user_id, user_id))
        db.execute('DELETE FROM group_exclusions WHERE user_id=?', (user_id,))
        db.execute('UPDATE chat_members SET removed_at=? WHERE user_id=?', (now, user_id))
        db.execute('DELETE FROM push_deliveries WHERE user_id=?', (user_id,))
        db.execute("DELETE FROM login_protection WHERE user_id=?", (user_id,))
        db.execute("DELETE FROM registration_events WHERE user_id=?", (user_id,))
        db.execute("DELETE FROM support_requests WHERE reporter_id=?", (user_id,))
        db.execute("UPDATE users SET username=?,display_name='Удалённый аккаунт',avatar='×',bio='',password_hash=NULL,platform_user_id=NULL,last_seen=NULL WHERE id=?",
                   ('deleted_' + secrets.token_hex(16), user_id))
        db.execute('''INSERT INTO account_security(user_id,deleted_at) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET
                      deleted_at=excluded.deleted_at,recovery_hash=NULL,recovery_created_at=NULL,recovery_used_at=NULL''', (user_id, now))
        for chat_id in chats:
            if chat_id not in saved_ids:
                emit_chat_event(db, chat_id, 'chat', {'action': 'account-deleted', 'user_id': user_id})
        db.commit()
        session.clear()
        # Private originals are unlinked only after their references are committed.
        # Shared uploads and other users' history are untouched.
        for attachment in unshared:
            key = str(attachment['storage_key'])
            if Path(key).name == key:
                unlink_if_available(Path(str(app.config['UPLOAD_FOLDER'])) / key)
        if avatar and Path(str(avatar['storage_key'])).name == str(avatar['storage_key']):
            unlink_if_available(Path(str(app.config['UPLOAD_FOLDER'])) / 'profile-avatars' / str(avatar['storage_key']))
        return private_response({'ok': True, 'authenticated': False, 'shared_history_retained': True})
