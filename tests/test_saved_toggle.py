"""A bookmark is private to its owner and keyed by the original message ID."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from test_app import auth_headers
from test_message_publication import publication


def test_saved_same_source_concurrent_devices_undo_and_save_again(publication):
    app, sender, second, peer, token, second_token, peer_token, _, _, chat, source = publication
    saved = next(c["id"] for c in sender.get("/api/state").json["chats"] if c.get("saved"))
    peer_saved = next(c["id"] for c in peer.get("/api/state").json["chats"] if c.get("saved"))
    path = f'/api/messages/{source}'
    headers = auth_headers(token)
    barrier = Barrier(2)

    def forward(client, csrf, key):
        barrier.wait(timeout=10)
        return client.post(path + '/forward', headers=auth_headers(csrf), json={'chat_id': saved, 'client_id': key})

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(forward, sender, token, 'phone')
        b = pool.submit(forward, second, second_token, 'pc')
        responses = [a.result(), b.result()]
    assert sorted(r.status_code for r in responses) == [200, 201]
    copy = responses[0].json['message']['id']
    assert responses[1].json['message']['id'] == copy
    assert second.get(path + '/saved').json == {'copy_id': copy}
    assert peer.get(path + '/saved').json == {'copy_id': None}
    other = peer.post(path + '/forward', headers=auth_headers(peer_token), json={'chat_id': peer_saved}).json['message']['id']
    assert other != copy
    assert sender.delete(path + '/saved?copy_id=' + str(copy)).status_code in (400, 403)
    assert sender.delete(path + '/saved?copy_id=' + str(source), headers=headers).status_code == 409
    assert second.get(path + '/saved').json == {'copy_id': copy}
    # A regular forward is still repeatable, even after a private save.
    for _ in range(2):
        assert sender.post(path + '/forward', headers=headers, json={'chat_id': chat}).status_code == 201
    assert sender.delete(path + '/saved?copy_id=' + str(copy), headers=headers).status_code == 200
    assert second.get(path + '/saved').json == {'copy_id': None}
    assert peer.get(path + '/saved').json == {'copy_id': other}
    assert not [m for m in sender.get(f'/api/chats/{saved}/messages?peek=1').json['messages'] if not m['deleted']]
    again = sender.post(path + '/forward', headers=headers, json={'chat_id': saved})
    assert again.status_code == 201
    assert again.json['message']['body'] == 'Shared source message'
    assert again.json['message']['id'] != copy
    assert sender.delete(path + '/saved?copy_id=' + str(copy), headers=headers).status_code == 409
    assert sender.get(path + '/saved').json == {'copy_id': again.json['message']['id']}


def test_old_saved_duplicates_only_removed_on_explicit_undo(publication):
    app, sender, _, peer, token, _, peer_token, _, _, chat, source = publication
    saved = next(c["id"] for c in sender.get("/api/state").json["chats"] if c.get("saved"))
    headers = auth_headers(token)
    path = f'/api/messages/{source}'
    first = sender.post(path + '/forward', headers=headers, json={'chat_id': saved}).json['message']
    with app.app_context():
        from app import get_db
        db = get_db()
        duplicate = db.execute("""INSERT INTO messages(chat_id, sender_id, forwarded_from_id, body, created_at)
            SELECT chat_id, sender_id, forwarded_from_id, body, created_at FROM messages WHERE id=?""", (first["id"],)).lastrowid
        db.commit()
    different = peer.post(f'/api/chats/{chat}/messages', headers=auth_headers(peer_token),
                          json={'body': first["body"]}).json['message']
    retained = sender.post(f"/api/messages/{different['id']}/forward", headers=headers, json={'chat_id': saved})
    assert sender.get(path + '/saved').json == {'copy_id': duplicate}
    assert sender.delete(path + '/saved?copy_id=' + str(duplicate), headers=headers).status_code == 200
    messages = sender.get(f'/api/chats/{saved}/messages?peek=1').json['messages']
    assert [m['id'] for m in messages if not m['deleted']] == [retained.json['message']['id']]


def test_edited_private_copy_is_a_personal_note_even_if_the_original_is_unbookmarked(publication):
    _, sender, _, _, token, _, _, _, _, _, source = publication
    saved = next(c["id"] for c in sender.get("/api/state").json["chats"] if c.get("saved"))
    headers = auth_headers(token)
    path = f'/api/messages/{source}'
    note = sender.post(path + '/forward', headers=headers, json={'chat_id': saved}).json['message']['id']
    text = 'Мой комментарий к сообщению'
    assert sender.patch(f'/api/messages/{note}', headers=headers, json={'body': text}).status_code == 200
    assert sender.get(path + '/saved').json == {'copy_id': None}
    # An old open menu must not be able to erase the user's text.
    sender.delete(path + '/saved?copy_id=' + str(note), headers=headers)
    new = sender.post(path + '/forward', headers=headers, json={'chat_id': saved}).json['message']['id']
    assert new != note
    assert sender.delete(path + '/saved?copy_id=' + str(new), headers=headers).status_code == 200
    messages = sender.get(f'/api/chats/{saved}/messages?peek=1').json['messages']
    assert [(m['id'], m['body']) for m in messages if not m['deleted']] == [(note, text)]
