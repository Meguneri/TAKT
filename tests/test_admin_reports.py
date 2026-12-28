"""Only reported evidence belongs in the VPS administrator's queue."""
import re

import pytest

from app import get_db
from takt_message_content import provider_media_body
from test_admin import register
from test_app import make_test_app


QUEUE = '/api/admin/queue'
BEFORE = '2026-12-20T10:00:00+00:00'
REPORTED = '2026-12-20T10:00:01+00:00'
AFTER = '2026-12-20T10:00:02+00:00'


@pytest.fixture
def console(tmp_path):
    service = make_test_app(tmp_path, DEMO_MODE=False)
    admin, _, uid = register(service, 'service_admin')
    service.config['ADMIN_IDS'] = str(uid)
    sender, headers, author = register(service, 'member_one')
    reader, rh, reporter = register(service, 'member_two')
    chat = sender.post('/api/chats', headers=headers, json={
        'kind': 'group', 'title': 'Hidden name', 'usernames': ['member_two'],
    }).json['chat']['id']
    with service.app_context():
        db = get_db()

        def report(body, *, edited=None, deleted=None, excerpt=None):
            mid = db.execute('''INSERT INTO messages
                (chat_id,sender_id,body,edited_at,deleted_at,created_at,transcript,reply_quote)
                VALUES(?,?,?,?,?,?,'private transcript','unreported quote')''',
                (chat, author, body, edited, deleted, BEFORE)).lastrowid
            if excerpt is None:
                excerpt = re.sub(r'\s+', ' ', body).strip()[:500]
            rid = db.execute('''INSERT INTO abuse_reports
                (chat_id,message_id,subject_user_id,reporter_id,reason,message_excerpt,created_at)
                VALUES(?,?,?,?,'spam',?,?)''', (chat, mid, author, reporter, excerpt, REPORTED)).lastrowid
            return rid, mid

        yield admin, db, report, chat, author, sender, headers, reader, rh


def test_queue_full_text_only_for_the_reported_row(console):
    admin, _, _, chat, _, sender, headers, reader, rh = console
    text = 'Один\n\n Два\t   три\n' + 'я' * 600 + '\nпоследняя строка'
    mid = sender.post(f'/api/chats/{chat}/messages', headers=headers, json={'body': text}).json['message']['id']
    sender.post(f'/api/chats/{chat}/messages', headers=headers, json={'body': 'private neighbour'})
    rid = reader.post(f'/api/messages/{mid}/reports', headers=rh, json={'reason': 'spam'}).json['report_id']
    support = reader.post('/api/support', headers=rh, data={'kind': 'bug', 'details': 'App froze'})
    assert support.json['id'] == rid
    auth = {'X-CSRF-Token': admin.get('/api/session').json['csrf_token']}
    assert admin.post(f'{QUEUE}/support/{rid}/reply', headers=auth, json={
        'previous': 'open', 'status': 'done', 'reply': 'Fixed in the latest release',
    }).status_code == 200
    assert reader.get(QUEUE).status_code == 403
    result = admin.get(QUEUE)
    assert result.cache_control.no_store and 'private neighbour' not in result.text
    assert 'Hidden name' not in result.text
    rows = {row['source']: row for row in result.json['items']}
    assert 'message' not in rows['support']
    assert rows['support']['reply'] == 'Fixed in the latest release'
    assert 'reply' not in rows['message'] and 'reply_at' not in rows['message']
    assert 'Fixed in the latest release' not in reader.get('/api/reports').text
    assert rows['message']['excerpt'] == re.sub(r'\s+', ' ', text)[:500]
    assert rows['message']['message'] == dict(status='original', body=text, media=None, attachments=[])


def test_queue_edit_boundaries_and_report_identity(console):
    admin, db, report, chat, _, *_ = console
    old, _ = report('Edited\nbefore report', edited=BEFORE)
    cases = {}
    for edited in (REPORTED, AFTER):
        rid, _ = report('x' * 500 + 'private change', edited=edited)
        cases[rid] = ('edited', 'x' * 500)
    rid, _ = report('private replacement', excerpt='saved')
    cases[rid] = ('edited', 'saved')
    rid, _ = report('private deleted', excerpt='previous', deleted=AFTER)
    cases[rid] = ('deleted', 'previous')
    for field, value in [('subject_user_id', None), ('subject_user_id', 1), ('chat_id', chat + 1)]:
        rid, _ = report('x' * 500 + 'private foreign')
        if field == 'chat_id':
            value = db.execute("""INSERT INTO chats(title,kind,avatar,created_at)
                                VALUES('Another','group','',?)""", (BEFORE,)).lastrowid
        db.execute(f'UPDATE abuse_reports SET {field}=? WHERE id=?', (value, rid))
        cases[rid] = ('unavailable', 'x' * 500)
    db.commit()
    response = admin.get(QUEUE)
    assert 'private' not in response.text and 'unreported' not in response.text
    messages = {r['id']: r['message'] for r in response.json['items']}
    assert messages.pop(old) == dict(status='original', body='Edited\nbefore report', media=None, attachments=[])
    assert messages == {i: dict(status=status, body=body, media=None, attachments=[])
                        for i, (status, body) in cases.items()}


def test_queue_catalog_sticker_and_archived_media_never_expose_remote_urls(console):
    admin, db, report, *_ = console
    sticker = '__TAKT_STICKER__:1:hots-malfurion'
    current, _ = report(sticker)
    archived, mid = report(sticker)
    db.execute('DELETE FROM messages WHERE id=?', (mid,))
    legacy, _ = report('__TAKT_GIPHY__:1:sticker:abc:https://media.giphy.com/a.gif')
    gif, _ = report(provider_media_body('gif', 'abc', 'https://media.giphy.com/a.gif',
                                       'https://media.giphy.com/b.gif', 'Танец'))
    report('__TAKT_GIPHY__:2:{"url":"https://media.giphy.com/truncated')
    db.commit()
    response = admin.get(QUEUE)
    assert 'https:' not in response.text and '__TAKT_GIPHY__' not in response.text
    messages = {r['id']: r['message'] for r in response.json['items']}
    for rid, status in [(current, 'original'), (archived, 'deleted')]:
        assert messages[rid] == dict(status=status, body='', attachments=[], media=dict(
            kind='sticker', provider='takt', title='Малфурион · HotS',
            url='/api/packs/hots/stickers-heroes-v2-04.svg#malfurion'))
    assert messages[legacy]['media']['kind'] == 'sticker'
    assert messages[gif]['media'] == dict(kind='gif', provider='giphy', title='Танец')


def test_queue_attachment_metadata_album_order_and_legacy_files(console):
    admin, db, report, chat, author, *_ = console
    album, mid = report('Caption')
    legacy, single = report('')
    removed, deleted = report('', deleted=AFTER)
    changed, edited = report('', edited=AFTER)
    for name, message, pos, created in [('last', mid, 1, BEFORE), ('first', mid, 0, BEFORE),
                                         ('later', mid, 2, AFTER), ('old', single, None, BEFORE),
                                         ('deleted-file', deleted, 0, BEFORE), ('edited-file', edited, 0, BEFORE)]:
        aid = db.execute("""INSERT INTO attachments
            (chat_id,uploader_id,original_name,storage_key,content_type,size,kind,created_at)
            VALUES(?,?,?,?,'image/jpeg',123,'file',?)""",
            (chat, author, name, 'secret-key-' + name, created)).lastrowid
        if not pos:
            db.execute('UPDATE messages SET attachment_id=? WHERE id=?', (aid, message))
        if pos is not None:
            db.execute('INSERT INTO message_attachments VALUES(?,?,?)', (message, aid, pos))
    db.commit()
    response = admin.get(QUEUE)
    assert 'secret-key' not in response.text and '/api/attachments' not in response.text
    files = {r['id']: r['message']['attachments'] for r in response.json['items']}
    assert files[album] == [dict(name=n, mime_type='image/jpeg', size=123) for n in ('first', 'last')]
    assert files[legacy] == [dict(name='old', mime_type='image/jpeg', size=123)]
    assert files[removed] == files[changed] == []


def test_queue_paginates_before_loading_full_text(console):
    admin, db, report, *_ = console
    for i in range(41):
        report(str(i))
    db.commit()
    page = admin.get(QUEUE + '?kind=message&status=open').json
    assert len(page['items']) == 40 and page['more']
    assert [r['message']['body'] for r in page['items']] == [str(i) for i in range(40, 0, -1)]
    end = admin.get(QUEUE + '?offset=40').json
    assert not end['more'] and [r['message']['body'] for r in end['items']] == ['0']
    assert admin.get(QUEUE + '?status=done').json == dict(items=[], more=False)
