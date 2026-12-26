"""VPS-only feedback and service administration. Never publish screenshots as chat files."""
from datetime import UTC, datetime, timedelta
from functools import wraps
from io import BytesIO
from ipaddress import ip_address, ip_network
import re

from flask import Response, current_app, jsonify, make_response, render_template, request
from PIL import Image, ImageOps


SCHEMA = """
CREATE TABLE IF NOT EXISTS registration_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    method TEXT NOT NULL,
    source TEXT NOT NULL,
    country TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS support_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK(kind IN ('account','complaint','bug')),
    details TEXT NOT NULL,
    version TEXT NOT NULL,
    platform TEXT NOT NULL,
    screenshot BLOB,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS support_log (
    id INTEGER PRIMARY KEY,
    support_id INTEGER REFERENCES support_requests(id) ON DELETE CASCADE,
    report_id INTEGER REFERENCES abuse_reports(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK(status IN ('open','in_progress','done')),
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK((support_id IS NULL) != (report_id IS NULL))
);
CREATE INDEX IF NOT EXISTS support_log_report ON support_log(report_id,id);
CREATE INDEX IF NOT EXISTS support_log_support ON support_log(support_id,id);
"""
PLATFORMS = {'android', 'windows', 'macos', 'ios', 'linux', 'native', 'web'}
STATUSES = {'open', 'in_progress', 'done'}
KINDS = {'account', 'complaint', 'bug'}

# Leave message decisions with the existing moderation routes, including the
# reporter-visible resolution and its audit trail. Only workflow notes are private.
QUEUE = """
 SELECT r.id,'message' source,'message' kind,u.username reporter,s.username subject,
     r.reason,r.message_excerpt excerpt,r.details,r.created_at,r.resolution,
     '' platform,'' version,0 has_image,
     CASE WHEN r.status!='open' THEN 'done' ELSE COALESCE(
       (SELECT status FROM support_log WHERE report_id=r.id ORDER BY id DESC LIMIT 1),'open') END status
 FROM abuse_reports r JOIN users u ON u.id=r.reporter_id LEFT JOIN users s ON s.id=r.subject_user_id
 UNION ALL
 SELECT r.id,'support',r.kind,u.username,s.username,'','',r.details,r.created_at,NULL,
     r.platform,r.version,r.screenshot IS NOT NULL,
     COALESCE((SELECT status FROM support_log WHERE support_id=r.id ORDER BY id DESC LIMIT 1),'open')
 FROM support_requests r JOIN users u ON u.id=r.reporter_id LEFT JOIN users s ON s.id=r.subject_user_id
"""

HISTORY = """
 SELECT l.id,CASE WHEN l.report_id IS NULL THEN 'support' ELSE 'message' END source,
    COALESCE(l.report_id,l.support_id) case_id,u.username actor,l.status action,l.note,l.created_at
 FROM support_log l LEFT JOIN users u ON l.actor_id=u.id
 UNION ALL
 SELECT l.id,'message',l.report_id,u.username,l.action,'',l.created_at
 FROM moderation_audit l LEFT JOIN users u ON l.actor_id=u.id
 UNION ALL
 SELECT r.id,'support',r.id,u.username,'submitted','',r.created_at
 FROM support_requests r JOIN users u ON u.id=r.reporter_id
"""


def is_admin(user_id):
    return str(int(user_id)) in {v.strip() for v in str(current_app.config.get('ADMIN_IDS', '')).split(',')}


def country_for(address):
    """Optional deployment-local map. Never trust browser location headers or forward IPs."""
    for entry in current_app.config.get('ADMIN_COUNTRIES', '').split(','):
        cidr, _, country = entry.strip().partition('=')
        if re.fullmatch('[A-Z]{2}', country):
            try:
                if ip_address(address) in ip_network(cidr):
                    return country
            except ValueError:
                continue
    return None


def registration(db, uid, payload, address, now):
    source = str(payload.get('source', ''))
    if source not in PLATFORMS | {'telegram', 'google', 'external'}:
        source = 'unknown'
    db.execute("""INSERT INTO registration_events(user_id,method,source,country,created_at)
                  VALUES(?,?,?,?,?)""",
               (uid, 'google' if 'ticket' in payload else 'password', source, country_for(address), now))


def screenshot_bytes(file):
    # Measure the uploaded bytes before decoding. The request limit also
    # includes the description and the multipart envelope.
    if file.stream.seek(0, 2) > 4 * 1024 * 1024:
        raise ValueError('size')
    file.stream.seek(0)
    with Image.open(file.stream, formats=['PNG', 'JPEG', 'WEBP']) as image:
        if image.width * image.height > 12_000_000 or getattr(image, 'is_animated', False):
            raise ValueError('size')
        image.thumbnail((1600, 1600))
        clean = ImageOps.exif_transpose(image).convert('RGB')
        clean.info.clear()
        out = BytesIO()
        clean.save(out, 'JPEG', quality=78)
        if out.tell() > 1024 * 1024:
            raise ValueError('size')
        return out.getvalue()


def register(app, *, get_db, login_required, csrf_required, current_user_id,
             session_credentials_revoked, utc_now, normalize_username):
    def admin(view):
        bound_read = csrf_required(view)

        @login_required
        @wraps(view)
        def protected(*args, **kwargs):
            uid = current_user_id()
            if not is_admin(uid) or session_credentials_revoked(get_db(), uid):
                return jsonify(error='Доступ только для администратора'), 403
            # Bind console reads to the tab's session even when the new account
            # is also an administrator. Direct links still use the current login.
            handler = bound_read if request.method == 'GET' and 'X-CSRF-Token' in request.headers else view
            result = make_response(handler(*args, **kwargs))
            result.cache_control.no_store = True
            result.headers['Cross-Origin-Resource-Policy'] = 'same-origin'
            return result
        return protected

    @app.get('/admin')
    @admin
    def admin_console():
        response = make_response(render_template('admin.html'))
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'")
        return response

    @app.post('/api/support')
    @login_required
    @csrf_required
    def support_request():
        request.max_content_length = 5 * 1024 * 1024
        uid = current_user_id()
        kind = request.form.get('kind')
        details = request.form.get('details', '').strip()
        platform = request.form.get('platform', 'web')
        version = request.form.get('version', '')
        if (kind not in KINDS or not 1 <= len(details) <= 2000 or platform not in PLATFORMS
                or not re.fullmatch(r'(?:\d{1,4}\.){2}\d{1,6}|', version)
                or set(request.files) - {'screenshot'} or len(request.files.getlist('screenshot')) > 1):
            return jsonify(error='Проверьте данные обращения'), 400
        try:
            shot = screenshot_bytes(request.files['screenshot']) if 'screenshot' in request.files else None
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            return jsonify(error='Выберите снимок PNG, JPEG или WebP до 12 Мп и 4 МБ'), 400
        db = get_db()
        with db:
            db.execute('BEGIN IMMEDIATE')
            if session_credentials_revoked(db, uid):
                return jsonify(error='Сеанс завершён'), 401
            subject_id = None
            if kind == 'account':
                name = normalize_username(request.form.get('subject', ''))
                subject = db.execute('''SELECT id FROM users WHERE username=? AND id!=?
                    AND NOT EXISTS(SELECT 1 FROM account_security WHERE user_id=users.id AND deleted_at IS NOT NULL)''',
                                     (name, uid)).fetchone()
                if not subject:
                    return jsonify(error='Укажите логин другого пользователя'), 400
                subject_id = subject[0]
            cutoff = (datetime.now(UTC) - timedelta(days=30)).isoformat(timespec='seconds')
            db.execute('UPDATE support_requests SET screenshot=NULL WHERE created_at<? AND screenshot IS NOT NULL', (cutoff,))
            if shot and db.execute('SELECT COALESCE(sum(length(screenshot)),0) FROM support_requests').fetchone()[0] + len(shot) > 128 * 1024**2:
                return jsonify(error='Нет места для снимка. Отправьте текст без вложения'), 409
            result = db.execute('''INSERT INTO support_requests
                (reporter_id,subject_user_id,kind,details,platform,version,screenshot,created_at)
                VALUES(?,?,?,?,?,?,?,?)''', (uid, subject_id, kind, details, platform, version, shot, utc_now()))
        return jsonify(id=result.lastrowid), 201

    @app.get('/api/admin/screenshots/<int:case_id>')
    @admin
    def support_image(case_id):
        row = get_db().execute('SELECT screenshot FROM support_requests WHERE id=?', (case_id,)).fetchone()
        if not row or not row[0]:
            return jsonify(error='Снимок недоступен'), 404
        return Response(row[0], mimetype='image/jpeg')

    def page(sql, args=()):
        offset = min(2**31, max(0, request.args.get('offset', 0, type=int)))
        rows = get_db().execute(sql + ' LIMIT 41 OFFSET ?', (*args, offset)).fetchall()
        return jsonify(items=[dict(row) for row in rows[:40]], more=len(rows) > 40)

    @app.get('/api/admin/registrations')
    @admin
    def registrations():
        return page('''SELECT e.id,u.username,e.method,e.source,e.country,e.created_at
            FROM registration_events e JOIN users u ON u.id=e.user_id ORDER BY e.id DESC''')

    @app.get('/api/admin/queue')
    @admin
    def admin_queue():
        kind, status = request.args.get('kind', ''), request.args.get('status', '')
        if (kind and kind not in KINDS | {'message'}) or (status and status not in STATUSES):
            return jsonify(error='Проверьте фильтр'), 400
        return page(f"""SELECT * FROM ({QUEUE}) WHERE (?='' OR kind=?) AND (?='' OR status=?)
                     ORDER BY created_at DESC,source,id DESC""", (kind, kind, status, status))

    @app.get('/api/admin/log')
    @admin
    def admin_log():
        source, case_id = request.args.get('source', ''), request.args.get('case_id', 0, type=int)
        return page(f"""SELECT * FROM ({HISTORY}) WHERE (?='' OR (source=? AND case_id=?))
                     ORDER BY created_at DESC,(action='submitted'),id DESC,source,action""", (source, source, case_id))

    @app.patch('/api/admin/queue/<source>/<int:case_id>')
    @admin
    @csrf_required
    def update_case(source, case_id):
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or not isinstance(body.get('note', ''), str):
            return jsonify(error='Проверьте данные'), 400
        note, status = body.get('note', '').strip(), str(body.get('status', ''))
        if (source not in ('message','support') or status not in STATUSES or len(note) > 1500
                or (source == 'message' and status == 'done')):
            return jsonify(error='Проверьте статус и заметку'), 400
        db = get_db()
        with db:
            db.execute('BEGIN IMMEDIATE')
            if session_credentials_revoked(db, current_user_id()):
                return jsonify(error='Сеанс завершён'), 401
            row = db.execute(f'SELECT status FROM ({QUEUE}) WHERE source=? AND id=?', (source, case_id)).fetchone()
            if not row:
                return jsonify(error='Заявка не найдена'), 404
            if (source == 'message' and row['status'] == 'done') or body.get('previous', row['status']) != row['status']:
                return jsonify(error='Статус уже изменился. Обновите список'), 409
            db.execute('''INSERT INTO support_log(support_id,report_id,actor_id,status,note,created_at)
                        VALUES(?,?,?,?,?,?)''', (case_id if source=='support' else None,
                        case_id if source=='message' else None, current_user_id(), status, note, utc_now()))
        return jsonify(ok=True)
