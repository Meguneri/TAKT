"""VPS-only feedback and service administration. Never publish screenshots as chat files."""
from datetime import UTC, datetime, timedelta
from functools import wraps
from io import BytesIO
from ipaddress import ip_address, ip_network
import re

from flask import Response, current_app, jsonify, make_response, render_template, request
from PIL import Image, ImageOps

from takt_message_content import provider_media_from_body
from takt_message_rows import TEST_COMPANION_PLATFORM_ID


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
CREATE INDEX IF NOT EXISTS support_requests_reporter ON support_requests(reporter_id,id);
CREATE TABLE IF NOT EXISTS support_replies (
    support_id INTEGER PRIMARY KEY REFERENCES support_requests(id) ON DELETE CASCADE,
    log_id INTEGER NOT NULL UNIQUE REFERENCES support_log(id) ON DELETE CASCADE,
    reply TEXT NOT NULL CHECK(length(reply) BETWEEN 1 AND 1500)
);
"""
PLATFORMS = {'android', 'windows', 'macos', 'ios', 'linux', 'native', 'web'}
STATUSES = {'open', 'in_progress', 'done'}
KINDS = {'account', 'complaint', 'bug'}

# Use account creation dates even for users who predate the registration log.
# Bot identities are assigned by the server and cannot be inferred from a username.
PEOPLE = """
 SELECT u.id, u.created_at, u.last_seen
 FROM users u LEFT JOIN account_security a ON a.user_id=u.id
 WHERE a.deleted_at IS NULL AND (u.platform_user_id IS NULL OR
    (u.platform_user_id NOT LIKE 'takt:feed:%' AND u.platform_user_id!=:companion))
"""

# The queue, image route and next submission use the same 30-day
# cutoff, including legacy timestamps with a timezone offset.
CURRENT_SCREENSHOT = """CAST(strftime('%s', r.created_at) AS INTEGER)
    >= CAST(strftime('%s', 'now', '-30 days') AS INTEGER)"""
SUPPORT_STATUS = """COALESCE(
    (SELECT status FROM support_log WHERE support_id=r.id ORDER BY id DESC LIMIT 1),'open')"""

# Leave message decisions with the existing moderation routes, including the
# reporter-visible resolution and its audit trail. Only workflow notes are private.
QUEUE = f"""
 SELECT r.id,'message' source,'message' kind,u.username reporter,s.username subject,
     r.reason,r.message_excerpt excerpt,r.details,r.created_at,r.resolution,
     '' platform,'' version,0 has_image,
     CASE WHEN r.status!='open' THEN 'done' ELSE COALESCE(
       (SELECT status FROM support_log WHERE report_id=r.id ORDER BY id DESC LIMIT 1),'open') END status
 FROM abuse_reports r JOIN users u ON u.id=r.reporter_id LEFT JOIN users s ON s.id=r.subject_user_id
 UNION ALL
 SELECT r.id,'support',r.kind,u.username,s.username,'','',r.details,r.created_at,NULL,
     r.platform,r.version,r.screenshot IS NOT NULL AND COALESCE(({CURRENT_SCREENSHOT}),0),
     {SUPPORT_STATUS}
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


def _reported_content(item, row):
    excerpt = item['excerpt']
    if row['message_id'] is None or row['deleted_at'] is not None:
        status = 'deleted'
    elif row['id'] is None:
        status = 'unavailable'
    # utc_now has second precision. An edit in the report's second cannot
    # be ordered safely, even if the first 500 characters still match.
    elif row['edited'] or re.sub(r'\s+', ' ', row['body']).strip()[:500] != excerpt:
        status = 'edited'
    else:
        status = 'original'
    body = row['body'] if status == 'original' else excerpt
    try:
        decoded = provider_media_from_body(body)
    except (ValueError, OverflowError, RecursionError):
        # A user can also send an ordinary text message with the media prefix.
        decoded = None
    media = None
    if decoded:
        media = {k: decoded[k] for k in ('provider', 'kind', 'title')}
        if media['provider'] == 'takt':
            media['url'] = decoded['url']  # Resolved exclusively from the bundled catalog.
        elif not media['title'] or '//' in media['title']:
            media['title'] = 'GIF' if media['kind'] == 'gif' else 'Стикер'
        item['excerpt'] = media['title']
        body = ''
    elif body.startswith('__TAKT_GIPHY__:'):
        # Old reports may truncate a provider payload in the middle of a URL.
        body = item['excerpt'] = 'GIPHY'
    return dict(status=status, body=body, media=media, attachments=[])


def _load_reported_messages(db, items):
    reports = {item['id']: item for item in items if item['source'] == 'message'}
    if not reports:
        return
    # Do not use the chat serializer here. It includes reply text, forwarding
    # information, identities and attachment URLs unrelated to the complaint.
    originals = {}
    for row in db.execute(f"""
        SELECT r.id report_id,r.message_id,m.id,m.body,m.deleted_at,
            CASE WHEN m.edited_at IS NULL OR julianday(m.edited_at)<julianday(r.created_at)
                 THEN 0 ELSE 1 END edited
        FROM abuse_reports r LEFT JOIN messages m
          ON m.id=r.message_id AND m.chat_id=r.chat_id AND m.sender_id=r.subject_user_id
          AND m.kind!='system' AND julianday(m.created_at)<=julianday(r.created_at)
        WHERE r.id IN ({','.join('?' for _ in reports)})""", tuple(reports)):
        item = reports[row['report_id']]
        item['message'] = _reported_content(item, row)
        if item['message']['status'] == 'original':
            originals[row['report_id']] = item['message']
    if not originals:
        return
    for row in db.execute(f"""
        SELECT r.id, a.original_name, a.content_type, a.size
        FROM abuse_reports r JOIN messages m ON m.id=r.message_id
        LEFT JOIN message_attachments link ON link.message_id=m.id
        JOIN attachments a ON a.id=COALESCE(link.attachment_id,m.attachment_id)
        WHERE r.id IN ({','.join('?' for _ in originals)})
          AND julianday(a.created_at)<=julianday(r.created_at)
        ORDER BY r.id,link.position,a.id""", tuple(originals)):
        originals[row['id']]['attachments'].append(
            dict(name=row['original_name'], mime_type=row['content_type'], size=row['size']))


def _load_support_replies(db, tickets):
    """Enrich only the tickets on this page. Message reports have an independent ID space."""
    by_id = {item['id']: item for item in tickets}
    if not by_id:
        return
    for item in by_id.values():
        item.update(reply=None, reply_at=None)
    marks = ','.join('?' for _ in by_id)
    for row in db.execute(f'''SELECT a.support_id,a.reply,l.created_at FROM support_replies a
            JOIN support_log l ON l.id=a.log_id AND l.support_id=a.support_id
            WHERE a.support_id IN ({marks})''', tuple(by_id)):
        by_id[row['support_id']].update(reply=row['reply'], reply_at=row['created_at'])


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

    def console_page(template, status=200):
        response = make_response(render_template(template, status=status), status)
        response.cache_control.no_store = True
        response.headers['Cross-Origin-Resource-Policy'] = 'same-origin'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'")
        return response

    def explain_console_denial(view):
        @wraps(view)
        def navigation():
            response = make_response(view())
            if response.status_code not in (401, 403):
                return response
            # Older browsers may omit Fetch Metadata. A wildcard Accept alone
            # must never convert JSON failures to HTML.
            accepts = request.accept_mimetypes
            if (request.method == 'GET'
                    and request.headers.get('Sec-Fetch-Mode', 'navigate') == 'navigate'
                    and 'X-Requested-With' not in request.headers
                    and 'X-CSRF-Token' not in request.headers
                    and any(mime.lower() == 'text/html' and quality > 0 for mime, quality in accepts)
                    and accepts.best_match(('application/json', 'text/html')) == 'text/html'):
                return console_page('admin-access.html', response.status_code)
            return response
        return navigation

    @app.get('/admin')
    @explain_console_denial
    @admin
    def admin_console():
        return console_page('admin.html')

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
            db.execute(f'''UPDATE support_requests AS r SET screenshot=NULL
                           WHERE screenshot IS NOT NULL AND NOT ({CURRENT_SCREENSHOT})''')
            if shot and db.execute('SELECT COALESCE(sum(length(screenshot)),0) FROM support_requests').fetchone()[0] + len(shot) > 128 * 1024**2:
                return jsonify(error='Нет места для снимка. Отправьте текст без вложения'), 409
            result = db.execute('''INSERT INTO support_requests
                (reporter_id,subject_user_id,kind,details,platform,version,screenshot,created_at)
                VALUES(?,?,?,?,?,?,?,?)''', (uid, subject_id, kind, details, platform, version, shot, utc_now()))
        return jsonify(id=result.lastrowid), 201

    @app.get('/api/admin/screenshots/<int:case_id>')
    @admin
    def support_image(case_id):
        row = get_db().execute(f'''SELECT r.screenshot FROM support_requests r
            WHERE r.id=? AND ({CURRENT_SCREENSHOT})''', (case_id,)).fetchone()
        if not row or not row[0]:
            return jsonify(error='Снимок недоступен'), 404
        return Response(row[0], mimetype='image/jpeg')

    def page(sql, args=(), *, tickets=False):
        offset = min(2**31, max(0, request.args.get('offset', 0, type=int)))
        db = get_db()
        rows = db.execute(sql + ' LIMIT 41 OFFSET ?', (*args, offset)).fetchall()
        items = [dict(row) for row in rows[:40]]
        if tickets:
            _load_support_replies(db, items)
        return jsonify(items=items, more=len(rows) > 40)

    @app.get('/api/support')
    @login_required
    def support_history():
        # A browser tab can outlive its original login. Honor a supplied
        # session token on reads as well, just as the administrator queue does.
        read = csrf_required(page) if 'X-CSRF-Token' in request.headers else page
        db, uid = get_db(), current_user_id()
        with db:
            db.execute('BEGIN')
            if session_credentials_revoked(db, uid):
                return jsonify(error='Сеанс завершён'), 401
            result = make_response(read(f'''SELECT r.id,r.kind,r.details,r.created_at,{SUPPORT_STATUS} status
                FROM support_requests r WHERE r.reporter_id=? ORDER BY r.id DESC''', (uid,), tickets=True))
        result.cache_control.no_store = True
        result.headers['Cross-Origin-Resource-Policy'] = 'same-origin'
        return result

    @app.get('/api/admin/registrations')
    @admin
    def registrations():
        return page('''SELECT e.id,u.username,e.method,e.source,e.country,e.created_at
            FROM registration_events e JOIN users u ON u.id=e.user_id ORDER BY e.id DESC''')

    @app.get('/api/admin/overview')
    @admin
    def overview():
        db = get_db()
        now = datetime.fromisoformat(utc_now()).astimezone(UTC)
        daily = {}
        for days in range(6, -1, -1):
            day = (now.date() - timedelta(days=days)).isoformat()
            daily[day] = dict(date=day, registrations=0, messages=0)
        params = dict(companion=TEST_COMPANION_PLATFORM_ID, epoch=int(now.timestamp()),
                      start=next(iter(daily)), now=now.isoformat(),
                      day=(now - timedelta(days=1)).isoformat(),
                      week=(now - timedelta(days=7)).isoformat(),
                      month=(now - timedelta(days=30)).isoformat())
        # One read snapshot. Only count a person once even with multiple devices.
        with db:
            db.execute('BEGIN')
            users = db.execute(f"""
                SELECT COUNT(*) total,
                    COUNT(*) FILTER (WHERE id IN (SELECT user_id FROM user_presence_sessions
                                                   WHERE active_until > :epoch)) online,
                    COUNT(*) FILTER (WHERE last_seen BETWEEN :day AND :now) active_24h,
                    COUNT(*) FILTER (WHERE last_seen BETWEEN :week AND :now) active_7d,
                    COUNT(*) FILTER (WHERE last_seen BETWEEN :month AND :now) active_30d
                FROM ({PEOPLE})""", params).fetchone()
            # Drive the date range from each chat so SQLite can use
            # idx_messages_chat_created instead of scanning the entire history.
            totals = dict(registrations_24h=0, messages_24h=0)
            for row in db.execute(f"""
                WITH people AS ({PEOPLE})
                SELECT 'registrations' metric, substr(created_at,1,10) day,
                       COUNT(*) amount, COUNT(*) FILTER (WHERE created_at>=:day) recent
                FROM people WHERE created_at BETWEEN :start AND :now GROUP BY day
                UNION ALL
                SELECT 'messages', substr(m.created_at,1,10) day,
                       COUNT(*), COUNT(*) FILTER (WHERE m.created_at>=:day)
                FROM chats c CROSS JOIN messages m ON m.chat_id=c.id
                WHERE c.feed_key IS NULL AND m.created_at BETWEEN :start AND :now
                  AND m.kind!='system' AND m.deleted_at IS NULL AND m.sender_id IN (SELECT id FROM people)
                GROUP BY day""", params):
                metric = row['metric']
                daily[row['day']][metric] = row['amount']
                totals[metric + '_24h'] += row['recent']
            queue = dict(open=0, in_progress=0)
            queue.update(db.execute(f"""SELECT status, COUNT(*) FROM ({QUEUE})
                                       WHERE status!='done' GROUP BY status"""))
        return jsonify(as_of=params['now'], users=dict(users), queue=queue, daily=list(daily.values()), **totals)

    @app.get('/api/admin/queue')
    @admin
    def admin_queue():
        kind, status = request.args.get('kind', ''), request.args.get('status', '')
        if (kind and kind not in KINDS | {'message'}) or (status and status not in STATUSES):
            return jsonify(error='Проверьте фильтр'), 400
        offset = min(2**31, max(0, request.args.get('offset', 0, type=int)))
        db = get_db()
        with db:
            db.execute('BEGIN')  # Bind page, message bodies and metadata to one read snapshot.
            rows = db.execute(f"""SELECT * FROM ({QUEUE}) WHERE (?='' OR kind=?) AND (?='' OR status=?)
                     ORDER BY created_at DESC,source,id DESC LIMIT 41 OFFSET ?""",
                     (kind, kind, status, status, offset)).fetchall()
            items = [dict(row) for row in rows[:40]]
            _load_reported_messages(db, items)
            _load_support_replies(db, (item for item in items if item['source'] == 'support'))
        return jsonify(items=items, more=len(rows) > 40)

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
        request.max_content_length = 64 * 1024
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or 'reply' in body or not isinstance(body.get('note', ''), str):
            return jsonify(error='Проверьте данные'), 400
        note, status = body.get('note', '').strip(), str(body.get('status', ''))
        if (source not in ('message','support') or status not in STATUSES or len(note) > 1500
                or (source == 'message' and status == 'done')):
            return jsonify(error='Проверьте статус и заметку'), 400
        return save_case(source, case_id, body, status, note=note)

    # A v47 server ignores additional fields in the status PATCH. A separate
    # route makes an answer sent during rollback fail without closing the case.
    @app.post('/api/admin/queue/support/<int:case_id>/reply')
    @admin
    @csrf_required
    def reply_to_support(case_id):
        request.max_content_length = 64 * 1024
        body = request.get_json(silent=True)
        if not isinstance(body, dict) or set(body) != {'previous', 'status', 'reply'}:
            return jsonify(error='Проверьте данные ответа'), 400
        value, previous = body['reply'], body['previous']
        if (body['status'] != 'done' or not isinstance(previous, str)
                or previous not in STATUSES or not isinstance(value, str)
                or not 1 <= len(value.strip()) <= 1500 or re.search(r'[\x00\ud800-\udfff]', value)):
            return jsonify(error='Укажите итоговый ответ от 1 до 1500 символов и проверьте статус'), 400
        return save_case('support', case_id, body, 'done', reply=value.strip())

    def save_case(source, case_id, body, status, *, note='', reply=None):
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
            if source == 'support' and (reply is not None or status != 'done') and db.execute(
                    'SELECT 1 FROM support_replies WHERE support_id=?', (case_id,)).fetchone():
                return jsonify(error='Ответ уже отправлен. Обновите список'), 409
            log = db.execute('''INSERT INTO support_log(support_id,report_id,actor_id,status,note,created_at)
                        VALUES(?,?,?,?,?,?)''', (case_id if source=='support' else None,
                        case_id if source=='message' else None, current_user_id(), status, note, utc_now()))
            if reply is not None:
                db.execute('INSERT INTO support_replies(support_id,log_id,reply) VALUES(?,?,?)',
                           (case_id, log.lastrowid, reply))
        if reply is not None:
            return jsonify(ok=True, reply_sent=True)
        return jsonify(ok=True)
