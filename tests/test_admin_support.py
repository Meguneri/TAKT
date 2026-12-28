"""Synthetic support tickets. A published answer and an internal note are distinct."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app import get_db
from test_admin import register
from test_app import make_test_app


@pytest.fixture
def ticket(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False, BACKUP_FOLDER=str(tmp_path / 'backups'))
    admin, headers, aid = register(app, 'help_desk')
    app.config['ADMIN_IDS'] = str(aid)
    client, auth, uid = register(app, 'support_user')
    submitted = client.post('/api/support', headers=auth, data={
        'kind': 'bug', 'details': 'Attachment disappeared', 'version': '0.8.209', 'platform': 'android',
    })
    assert submitted.status_code == 201
    return app, admin, headers, client, auth, uid, submitted.json['id']


def test_support_reply_visible_only_to_reporter_and_console(ticket):
    app, admin, headers, client, auth, _, rid = ticket
    assert client.get('/api/account/security').json['support_replies'] is True
    assert app.test_client().get('/api/support').status_code == 401
    initial = client.get('/api/support', headers=auth)
    assert initial.cache_control.no_store and initial.json['more'] is False
    row, = initial.json['items']
    assert row == {
        'id': rid, 'kind': 'bug', 'details': 'Attachment disappeared', 'status': 'open',
        'created_at': row['created_at'], 'reply': None, 'reply_at': None,
    }
    endpoint = f'/api/admin/queue/support/{rid}'
    assert admin.patch(endpoint, headers=headers, json={'status': 'in_progress', 'note': 'Private triage'}).status_code == 200
    assert client.get('/api/support').json['items'] == [dict(row, status='in_progress')]
    reply = 'Обновите приложение.\nФайл сохранён.'
    send = {'status': 'done', 'previous': 'in_progress', 'reply': ' ' + reply + ' '}
    assert client.post(endpoint + '/reply', headers=auth, json=send).status_code == 403
    assert admin.post(endpoint + '/reply', json=send).status_code == 403
    sent = admin.post(endpoint + '/reply', headers=headers, json=send)
    assert sent.status_code == 200 and sent.json == {'ok': True, 'reply_sent': True}
    queued, = admin.get('/api/admin/queue').json['items']
    assert queued['reply'] == reply and queued['reply_at']
    public = dict(row, status='done', reply=reply, reply_at=queued['reply_at'])
    assert client.get('/api/support').json['items'] == [public]
    assert admin.get('/api/support').json == {'items': [], 'more': False}
    assert admin.patch(endpoint, headers=headers, json={'status': 'done', 'note': 'Private follow-up'}).status_code == 200
    assert client.get('/api/support').json['items'] == [public]
    assert 'Private follow-up' in admin.get('/api/admin/log').text
    # An old tab presenting a token from the previous account cannot load new data.
    assert client.get('/api/support', headers=headers).status_code == 403
    assert client.delete('/api/account', headers=auth, json={
        'confirmation': 'support_user', 'current_password': 'sample-only-password',
    }).status_code == 200
    assert client.get('/api/support').status_code == 401
    with app.app_context():
        db = get_db()
        for table in ('support_replies', 'support_log'):
            assert not db.execute(f'SELECT 1 FROM {table} WHERE support_id=?', (rid,)).fetchone()


def test_public_answer_requires_explicit_final_status_and_matching_revision(ticket):
    _, admin, headers, client, _, _, rid = ticket
    endpoint = f'/api/admin/queue/support/{rid}'
    answer = endpoint + '/reply'
    valid = {'previous': 'open', 'status': 'done', 'reply': 'А' * 1500}
    assert admin.patch(endpoint, headers=headers, json=valid).status_code == 400
    for note in ('Internal', '', None):
        assert admin.post(answer, headers=headers, json=dict(valid, note=note)).status_code == 400
    assert admin.post(answer, headers=headers, json={'previous': 'open', 'status': 'done'}).status_code == 400
    for invalid in (None, True, {}, 42, '', ' \n ', 'А' * 1501, 'bad\x00text'):
        assert admin.post(answer, headers=headers, json=dict(valid, reply=invalid)).status_code == 400
    assert admin.post(answer, headers=headers, json={'status': 'done', 'reply': 'Missing previous'}).status_code == 400
    assert admin.post(answer, headers=headers, json=dict(valid, status='open')).status_code == 400
    assert admin.post(answer, headers=headers, json=dict(valid, previous='in_progress')).status_code == 409
    assert admin.patch(f'/api/admin/queue/message/{rid}', headers=headers, json=dict(valid, status='in_progress')).status_code == 400
    assert client.get('/api/support').json['items'][0]['status'] == 'open'
    assert admin.post(answer, headers=headers, json=valid).status_code == 200
    assert admin.post(answer, headers=headers, json=valid).status_code == 409
    assert admin.patch(endpoint, headers=headers, json={'previous': 'done', 'status': 'open'}).status_code == 409
    assert client.get('/api/support').json['items'][0]['reply'] == valid['reply']


def test_only_one_admin_can_answer_even_if_ticket_was_already_closed(ticket):
    app, admin, headers, client, _, _, rid = ticket
    other, second, aid = register(app, 'second_desk')
    app.config['ADMIN_IDS'] += ',' + str(aid)
    endpoint = f'/api/admin/queue/support/{rid}'
    # A v47 admin could close a ticket without publishing any answer.
    legacy = admin.patch(endpoint, headers=headers, json={'status': 'done'})
    assert legacy.status_code == 200 and legacy.json == {'ok': True}
    ready = Barrier(2)

    def send(browser, session, answer):
        ready.wait(timeout=10)
        return browser.post(endpoint + '/reply', headers=session, json={
            'previous': 'done', 'status': 'done', 'reply': answer,
        }).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(send, admin, headers, 'First')
        later = pool.submit(send, other, second, 'Second')
        assert sorted([first.result(), later.result()]) == [200, 409]
    row, = client.get('/api/support').json['items']
    expected = 'First' if first.result() == 200 else 'Second'
    assert row['reply'] == expected
    log = admin.get(f'/api/admin/log?source=support&case_id={rid}').json['items']
    assert len(log) == 3 and not any(item['note'] for item in log)


def test_support_history_pages_existing_tickets_across_schema_47_upgrade(ticket, tmp_path):
    app, admin, headers, _, _, uid, rid = ticket
    assert admin.patch(f'/api/admin/queue/support/{rid}', headers=headers, json={
        'status': 'done', 'note': 'Private legacy note',
    }).status_code == 200
    with app.app_context():
        db = get_db()
        with db:
            db.executemany("""INSERT INTO support_requests(reporter_id,kind,details,platform,version,created_at)
                VALUES(?,'complaint',?,'web','','2026-12-28T01:00:00+00:00')""",
                ((uid, f'Request {n}') for n in range(40)))
            db.execute('DROP TABLE IF EXISTS support_replies')
            db.execute('PRAGMA user_version=47')
    upgraded = make_test_app(tmp_path, DEMO_MODE=False, BACKUP_FOLDER=str(tmp_path / 'backups'))
    browser = upgraded.test_client()
    assert browser.post('/api/auth/login', json={'username': 'support_user', 'password': 'sample-only-password'}).status_code == 200
    page = browser.get('/api/support').json
    assert page['more'] and [item['id'] for item in page['items']] == list(range(rid + 40, rid, -1))
    final = browser.get('/api/support?offset=40').json
    assert not final['more'] and [item['id'] for item in final['items']] == [rid]
    last = final['items'][0]
    assert last['status'] == 'done' and last['reply'] is None and last['reply_at'] is None
    assert 'Private legacy note' not in str(final)
