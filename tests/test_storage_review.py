"""Exercise the real Flask schema and APIs on disposable synthetic storage only."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
import os
import sqlite3
import time

import pytest

from scripts import storage_review as review
from scripts import vps_storage
from test_admin import register
from test_app import image_bytes, make_test_app
import takt_attachment_routes
from takt_media import preview_directory


pytestmark = pytest.mark.skipif(os.name != 'posix', reason='Linux VPS storage review')


def service(folder):
    return make_test_app(folder, database_name='takt.sqlite3', DEMO_MODE=False,
                         BACKUP_FOLDER=str(folder / 'test-backups'))


def old_file(path, content=b'old'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    stamp = time.time() - 32 * vps_storage.DAY
    os.utime(path, (stamp, stamp))
    return path


def support_ticket(client, headers, *, shot=True):
    form = {'kind': 'bug', 'details': 'private-text-marker', 'platform': 'web'}
    if shot:
        form['screenshot'] = BytesIO(image_bytes()), 'private-name.png'
    response = client.post('/api/support', headers=headers, data=form)
    assert response.status_code == 201
    return response.json['id']


def test_expired_screenshots_stop_being_served_before_next_support_submission(tmp_path):
    app = service(tmp_path)
    admin, owner, uid = register(app, 'review_admin')
    reporter, headers, reporter_id = register(app, 'review_author')
    app.config['ADMIN_IDS'] = str(uid)
    old = support_ticket(reporter, headers)
    recent = support_ticket(reporter, headers)
    assert admin.patch(f'/api/admin/queue/support/{old}', headers=owner,
                       json={'status': 'in_progress', 'note': 'private-note-marker'}).status_code == 200
    database = tmp_path / 'takt.sqlite3'
    with closing(sqlite3.connect(database)) as db:
        # Opposite offsets deliberately invert lexical and chronological order.
        cutoff = datetime.now(timezone.utc) - timedelta(days=30)
        for ticket, hours, zone in [(old, -1, 12), (recent, 1, -12)]:
            stamp = (cutoff + timedelta(hours=hours)).astimezone(timezone(timedelta(hours=zone)))
            db.execute('UPDATE support_requests SET created_at=? WHERE id=?', (stamp.isoformat(), ticket))
        size = db.execute('SELECT length(screenshot) FROM support_requests WHERE id=?', (old,)).fetchone()[0]
        db.commit()
    plan = review.review(tmp_path)
    assert plan['ok'] and plan['audit']['screenshots'] == 2
    assert plan['audit']['expired_screenshots'] == 1
    assert plan['audit']['expired_screenshot_bytes'] == size
    assert plan['candidate_allocated_bytes'] == 0
    assert 'private-' not in json.dumps(plan)
    assert admin.get(f'/api/admin/screenshots/{old}').status_code == 404
    assert admin.get(f'/api/admin/screenshots/{recent}').status_code == 200
    visible = {row['id']: row['has_image'] for row in admin.get('/api/admin/queue?kind=bug').json['items']}
    assert not visible[old] and visible[recent]
    # A read by an admin must not perform background deletion.
    with closing(sqlite3.connect(database)) as db:
        assert db.execute('SELECT length(screenshot) FROM support_requests WHERE id=?', (old,)).fetchone()[0] == size
    support_ticket(reporter, headers, shot=False)
    with closing(sqlite3.connect(database)) as db:
        assert db.execute('SELECT screenshot FROM support_requests WHERE id=?', (old,)).fetchone() == (None,)
        assert db.execute('SELECT length(screenshot) FROM support_requests WHERE id=?', (recent,)).fetchone()[0] > 0
        assert db.execute('SELECT COUNT(*) FROM support_log WHERE support_id=?', (old,)).fetchone()[0] == 1
    assert reporter.delete('/api/account', headers=headers,
        json={'confirmation':'review_author','current_password':'sample-only-password'}).status_code == 200
    with closing(sqlite3.connect(database)) as db:
        assert db.execute('SELECT COUNT(*) FROM support_requests WHERE reporter_id=?', (reporter_id,)).fetchone()[0] == 0
        assert db.execute('SELECT COUNT(*) FROM support_log WHERE support_id=?', (old,)).fetchone()[0] == 0
        assert not db.execute('PRAGMA foreign_key_check').fetchall()
    after = review.review(tmp_path)
    assert after['ok'] and after['audit']['deleted_accounts'] == 1
    assert not after['audit']['screenshots'] and not after['audit']['deleted_account_requests']
    assert review.review(tmp_path, confirm=plan['review_sha256'])['alerts'] == ['review_changed']


def test_application_deletion_preserves_forwarded_album_and_staged_part_and_releases_private_original(tmp_path, monkeypatch):
    # No background media work in the fixture. Use real cache keys and small
    # stand-ins for completed transcodes. Playback is tested separately.
    monkeypatch.setattr(takt_attachment_routes, 'warm_attachment_previews', lambda *_: None)
    app = service(tmp_path)
    author, headers, author_id = register(app, 'storage_owner')
    peer, other, peer_id = register(app, 'storage_peer')
    saved = next(row['id'] for row in author.get('/api/state').json['chats'] if row['saved'])
    direct = author.post('/api/chats', headers=headers,
                         json={'kind':'direct','usernames':['storage_peer']}).json['chat']['id']
    assert author.put('/api/profile/avatar', headers=headers,
                      data={'file':(BytesIO(image_bytes()), 'avatar.png')}).status_code == 200

    def post(client, auth, chat, cid, **extra):
        response = client.post(f'/api/chats/{chat}/attachments', headers=auth, data={
            'file':(BytesIO(image_bytes()), 'sample.png'), 'client_id':cid, **extra})
        assert response.status_code == 201
        return response.json

    first = post(author, headers, saved, 'album-first', message_client_id='album', total='2', position='0')
    assert first['staged']
    album = post(author, headers, saved, 'album-second', message_client_id='album', total='2', position='1')['message']
    private = post(author, headers, saved, 'owner-only')['message']
    assert author.post(f"/api/messages/{album['id']}/forward", headers=headers, json={'chat_id':direct}).status_code == 201
    assert post(peer, other, direct, 'incomplete', message_client_id='pending', total='2', position='0')['staged']
    database = tmp_path / 'takt.sqlite3'
    with closing(sqlite3.connect(database)) as db:
        db.execute("UPDATE attachments SET created_at='2022-01-01' WHERE uploader_id=?", (peer_id,))
        targets = {cid:tmp_path / 'uploads' / key for cid,key in db.execute('SELECT client_id,storage_key FROM attachments')}
        avatar = tmp_path / 'uploads/profile-avatars' / db.execute(
            'SELECT storage_key FROM profile_avatars WHERE user_id=?', (author_id,)).fetchone()[0]
        db.commit()
    derivatives = []
    for target in targets.values():
        for name in ('display.webp', 'playback-compat.mp4'):
            derivatives.append(old_file(preview_directory(target) / name))
    assert avatar.is_file()
    before = review.review(tmp_path)
    assert before['ok'] and before['held']['album_part']['files'] == 1
    assert before['audit']['unlinked_attachment_rows'] == 0
    assert not before['candidates']
    assert author.delete('/api/account', headers=headers,
        json={'confirmation':'storage_owner','current_password':'sample-only-password'}).status_code == 200
    assert not avatar.exists() and not targets['owner-only'].exists()
    assert peer.get(private['attachment']['url']).status_code == 404
    for attachment in album['attachments']:
        response = peer.get(attachment['url'] + '?download=1')
        assert response.status_code == 200 and response.data == image_bytes()
        response.close()
    assert all(path.is_file() for path in derivatives)
    plan = review.review(tmp_path)
    assert plan['ok']
    assert plan['audit']['deleted_account_private_rows'] == 0
    assert plan['audit']['forwarded_files'] == plan['audit']['retained_shared_files'] == 2
    assert plan['audit']['deleted_owner_reservations'] == plan['audit']['reservations_without_file'] == 1
    assert plan['audit']['deleted_owner_reserved_bytes'] == len(image_bytes())
    assert plan['held']['shared_after_deletion']['files'] == 2
    assert plan['held']['album_part']['files'] == 1
    for kind in ('preview','transcode'):
        assert plan['held']['with_source_' + kind]['files'] == 3
        assert plan['candidates']['orphan_' + kind]['files'] == 1
    assert plan['candidate_logical_bytes'] == 6
    assert review.review(tmp_path, confirm=plan['review_sha256'])['confirmed']
    assert all(path.is_file() for path in derivatives)
    # Recreate isolated residues from an interrupted old deployment. This
    # diagnostic must block review rather than printing private data.
    with closing(sqlite3.connect(database)) as db:
        db.execute("INSERT INTO drafts(user_id,chat_id,body,updated_at) VALUES(?,?,'private-draft-marker','now')",
                   (author_id, saved))
        db.execute("""INSERT INTO support_requests(reporter_id,kind,details,version,platform,created_at,screenshot)
                      VALUES(?,'bug','private-ticket-marker','','web','invalid',X'0011')""", (author_id,))
        db.commit()
    blocked = review.review(tmp_path)
    assert set(blocked['alerts']) == {'deleted_account_private_rows', 'deleted_account_requests',
                                      'deleted_account_screenshots', 'undated_screenshots'}
    assert blocked['audit']['deleted_account_drafts'] == 1 and 'review_sha256' not in blocked
    assert 'private-' not in json.dumps(blocked)


def test_review_is_redacted_repeatable_and_fails_closed_on_changed_files(tmp_path, capsys, monkeypatch):
    service(tmp_path)
    uploads = tmp_path / 'uploads'
    old = old_file(uploads / ('1'*64 + '.png'), b'old-original')
    old_file(uploads / 'profile-avatars' / ('3-' + '2'*32 + '.jpg'))
    old_file(uploads / 'private-label-marker')
    old_file(uploads / '.temporary.upload')
    linked = old_file(uploads / ('3'*32 + '.png'))
    os.link(linked, uploads / ('4'*32 + '.png'))
    recent = uploads / ('5'*32 + '.png')
    recent.write_bytes(b'recent')
    old_file(preview_directory(old) / 'thumb.webp')
    active = old_file(uploads / ('9'*32 + '.mp4'))
    old_file(preview_directory(active) / 'playback.part.next.mp4')
    media = tmp_path / 'media-previews'
    for name in ['thumb.webp', 'voice-aac.mp4', 'timeline-v1.webp']:
        old_file(media / ('6'*64) / name)
    for name in ['full.webp', 'playback.mp4', 'full.test.next', 'playback.test.next.mp4']:
        old_file(media / ('7'*64) / name)
    old_file(media / ('8'*64) / 'playback.mp4')
    (media / ('8'*64) / 'display.webp').write_bytes(b'new')
    old_file(media / 'unknown' / 'private-label-marker')
    # The review must not open backups, build caches, monitor keys or releases.
    scanned = set()
    scan = vps_storage.scan
    def observe(folder, counters):
        scanned.add(folder.relative_to(tmp_path).parts[0])
        yield from scan(folder, counters)
    monkeypatch.setattr(vps_storage, 'scan', observe)
    args = ['--data', str(tmp_path)]
    assert review.main(args) == 0
    text = capsys.readouterr().out
    assert 'private-label-marker' not in text and str(tmp_path) not in text and old.name not in text
    assert scanned == {'uploads','media-previews'}
    plan = json.loads(text)
    assert plan['read_only'] and 'confirmed' not in plan
    assert plan['database_bytes'] > 0 and plan['wal_bytes'] == 0
    files = [path.stat() for folder in (uploads, media) for path in folder.rglob('*') if path.is_file()]
    sizes = {(info.st_dev,info.st_ino): info.st_blocks * 512 for info in files}
    assert plan['held_allocated_bytes'] + plan['candidate_allocated_bytes'] == sum(sizes.values())
    assert plan['candidate_logical_bytes'] == len(b'old-original') + 12
    assert plan['candidate_allocated_bytes'] == sum(item['allocated_bytes'] for item in plan['candidates'].values())
    assert plan['candidates']['orphan_preview']['files'] == 2
    assert plan['candidates']['orphan_transcode']['files'] == 1
    assert plan['held']['temporary_media']['files'] == 3
    assert plan['held']['source_with_recent_or_busy_media']['files'] == 1
    assert plan['held']['recent_or_busy_media']['files'] == 4
    assert plan['held']['hardlink']['files'] == 2
    assert plan['held']['with_source_preview']['files'] == 1
    assert plan['held']['temporary_upload']['files'] == 1
    assert plan['held']['unknown_upload']['files'] == plan['held']['unknown_media']['files'] == 1
    assert plan['held']['recent_upload']['files'] == 1
    confirm = [*args, '--confirm', plan['review_sha256']]
    assert review.main(confirm) == 0
    assert json.loads(capsys.readouterr().out)['confirmed'] is True
    info = old.stat()
    old.write_bytes(b'new-original')
    os.utime(old, ns=(info.st_atime_ns, info.st_mtime_ns))
    assert review.main(confirm) == 1
    changed = json.loads(capsys.readouterr().out)
    assert changed['alerts'] == ['review_changed'] and 'review_sha256' not in changed
    assert old.read_bytes() == b'new-original'
    (uploads / '.active.upload').write_bytes(b'partial')
    busy = review.review(tmp_path)
    assert 'active_file_writes' in busy['alerts'] and 'review_sha256' not in busy
    (uploads / 'bad').symlink_to(tmp_path)
    assert review.review(tmp_path)['alerts'] == ['unsafe_entries']


@pytest.mark.parametrize('journal', ['WAL','DELETE'])
def test_live_or_uncommitted_db_never_gets_a_review_token(tmp_path, journal):
    service(tmp_path)
    database = tmp_path / 'takt.sqlite3'
    plan = review.review(tmp_path)
    assert plan['ok']
    with closing(sqlite3.connect(database)) as db:
        assert db.execute('PRAGMA journal_mode=' + journal).fetchone()[0].upper() == journal
        db.execute('CREATE TABLE review_fixture(id INTEGER PRIMARY KEY)')
        db.commit()
        db.execute('INSERT INTO review_fixture VALUES(1)')
        current = review.review(tmp_path, confirm=plan['review_sha256'])
        assert current['alerts'] == ['database_busy'] and 'confirmed' not in current
        assert current['database_bytes'] > 0
        assert current['wal_bytes' if journal == 'WAL' else 'journal_bytes'] > 0
        db.rollback()
    assert review.review(tmp_path, confirm=plan['review_sha256'])['alerts'] == ['review_changed']


def test_review_detects_an_object_created_during_the_second_scan(tmp_path, monkeypatch):
    service(tmp_path)
    original = review._files
    count = 0
    def racing(data):
        nonlocal count
        count += 1
        if count == 2:
            (data / 'uploads' / 'just-created').write_bytes(b'partial')
        yield from original(data)
    monkeypatch.setattr(review, '_files', racing)
    result = review.review(tmp_path)
    assert result['alerts'] == ['files_changed']
    assert 'confirmed' not in result and 'review_sha256' not in result
