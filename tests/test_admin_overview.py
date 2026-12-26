"""VPS admin totals are about people and retained messages, not sessions or feed traffic."""
from datetime import UTC, datetime, timedelta

import app
from test_admin import register
from test_app import make_test_app


PATH = '/api/admin/overview'


def test_overview_requires_current_admin_and_has_empty_days(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False)
    admin, headers, uid = register(service, 'sample_admin')
    assert service.test_client().get(PATH).status_code == 401
    assert admin.get(PATH, headers=headers).status_code == 403
    service.config['ADMIN_IDS'] = str(uid)
    assert admin.get(PATH, headers={'X-CSRF-Token': 'expired'}).status_code == 403
    res = admin.get(PATH, headers=headers)
    assert res.status_code == 200 and res.cache_control.no_store
    assert res.headers['Cross-Origin-Resource-Policy'] == 'same-origin'
    assert 'sample_admin' not in res.text
    data = res.json
    assert data['users'] == dict(total=1, online=0, active_24h=1, active_7d=1, active_30d=1)
    assert data['queue'] == dict(open=0, in_progress=0)
    assert data['registrations_24h'] == 1 and data['messages_24h'] == 0
    assert len(data['daily']) == 7
    assert all(day['messages'] == 0 for day in data['daily'])
    assert sum(day['registrations'] for day in data['daily']) == 1


def test_overview_uses_rolling_windows_and_utc_days_without_duplicates(tmp_path, monkeypatch):
    now = datetime(2026, 1, 3, 12, 0, tzinfo=UTC)
    def ago(**kwargs):
        return (now - timedelta(**kwargs)).isoformat()

    monkeypatch.setattr(app, 'utc_now', ago)
    service = make_test_app(tmp_path, DEMO_MODE=False)
    admin, headers, uid = register(service, 'sample_admin')
    service.config['ADMIN_IDS'] = str(uid)
    with service.app_context():
        db = app.get_db()
        def add_person(name, seen, platform=None):
            return db.execute("""INSERT INTO users(username,display_name,avatar,last_seen,created_at,platform_user_id)
                VALUES (?,?,'',?,?,?)""", (name, name, seen, seen or ago(days=80), platform)).lastrowid

        yesterday = add_person('yesterday', ago(hours=24))
        add_person('prior', ago(hours=24, seconds=1))
        add_person('seven', ago(days=7))
        add_person('month', ago(days=30))
        add_person('never', None)
        feed = add_person('feed', ago(), 'takt:feed:news')
        bot = add_person('companion', ago(), app.TEST_COMPANION_PLATFORM_ID)
        retired = add_person('retired', ago())
        db.execute('INSERT INTO account_security(user_id,deleted_at) VALUES(?,?)', (retired, ago()))
        epoch = int(now.timestamp())
        db.executemany("INSERT INTO user_presence_sessions VALUES(?,?,?,?)", [
            (uid, 'pc', epoch + 45, ago()), (uid, 'mobile', epoch + 12, ago()),
            (yesterday, 'old', epoch, ago(hours=24)), (bot, 'test', epoch + 45, ago()),
            (retired, 'old', epoch + 15, ago()),
        ])
        chat = db.execute("INSERT INTO chats(title,kind,avatar,created_at) VALUES('','group','',?)",
                          (ago(days=30),)).lastrowid
        db.executemany("""INSERT INTO messages(chat_id,sender_id,body,kind,created_at,deleted_at)
                          VALUES (?,?,'hidden text',?,?,?)""", [
            (chat, uid, 'text', ago(), None), (chat, yesterday, 'voice', ago(hours=24), None),
            (chat, uid, 'text', ago(hours=24, seconds=1), None), (chat, uid, 'text', ago(days=6), None),
            (chat, uid, 'text', ago(days=7), None), (chat, uid, 'text', ago(), ago()),
            (chat, uid, 'system', ago(), None), (chat, feed, 'text', ago(), None),
            (chat, bot, 'text', ago(), None),
        ])
        db.executemany("""INSERT INTO abuse_reports(reporter_id,chat_id,subject_user_id,reason,status,created_at)
                          VALUES(?,?,?,'spam',?,?)""",
                       [(yesterday, chat, uid, status, ago()) for status in ('open','dismissed')])
        for statuses in [('open', 'in_progress'), ('done',)]:
            ticket = db.execute("""INSERT INTO support_requests(reporter_id,kind,details,platform,version,created_at)
                VALUES(?,'bug','private','web','',?)""", (uid, ago())).lastrowid
            db.executemany("""INSERT INTO support_log(support_id,actor_id,status,note,created_at)
                              VALUES(?,?,?,'private',?)""", [(ticket, uid, status, ago()) for status in statuses])
        db.commit()

    data = admin.get(PATH, headers=headers).json
    assert data == {
        'as_of': ago(),
        'users': dict(total=6, online=1, active_24h=2, active_7d=4, active_30d=5),
        'queue': dict(open=1, in_progress=1),
        'registrations_24h': 2, 'messages_24h': 2,
        'daily': [
            dict(date=ago(days=days)[:10], registrations=registrations, messages=messages)
            for days, registrations, messages in [
                (6, 0, 1), (5, 0, 0), (4, 0, 0), (3, 0, 0), (2, 0, 0), (1, 2, 2), (0, 1, 1),
            ]
        ],
    }
