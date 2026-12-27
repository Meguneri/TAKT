"""Access checks for the VPS group policy, including legacy clients and re-entry."""
import io
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest

import app as module
from test_app import image_bytes, make_test_app


def user(app, username):
    client = app.test_client()
    response = client.post("/api/auth/register", json={
        "display_name": username.capitalize(), "username": username, "password": "strong-test-password",
    })
    assert response.status_code == 201
    client.environ_base["HTTP_X_CSRF_TOKEN"] = response.json["csrf_token"]
    with client.session_transaction() as session:
        client.uid = session["user_id"]
    return client


@pytest.fixture
def group(tmp_path):
    app = make_test_app(tmp_path, DEMO_MODE=False)
    owner, peer, newcomer = (user(app, username) for username in ("creator", "second", "third"))
    chat = owner.post("/api/chats", json={"kind": "group", "title": "Private", "usernames": ["second"]}).json["chat"]
    return owner, peer, newcomer, f"/api/chats/{chat['id']}"


def invite(owner, path):
    return "/api/invites/" + owner.post(path + "/invites").json["token"] + "/join"


def test_group_creation_and_reentry_refresh_membership_even_with_full_history(group):
    owner, peer, _, path = group
    chat_id = int(path.rsplit("/", 1)[-1])
    created = peer.get("/api/events?wait=0").json["events"]
    assert any(e["chat_id"] == chat_id and e["payload"].get("action") == "group-members" for e in created)
    def membership():
        summary = next(c for c in peer.get("/api/state").json["chats"] if c["id"] == chat_id)
        history = peer.get(path + "/messages").json["chat"]
        assert summary["history_after"] == history["history_after"] == 0
        assert summary["events_after"] == history["events_after"]
        return summary["events_after"]
    first = membership()
    url = invite(owner, path)
    assert peer.post(url).json["chat"]["events_after"] == first
    assert peer.delete(f"{path}/members/{peer.uid}").status_code == 200
    rejoined = peer.post(url).json["chat"]
    assert membership() == rejoined["events_after"] > first
    events = peer.get("/api/events?wait=0").json["events"]
    group_events = [e for e in events if e["chat_id"] == chat_id]
    assert group_events and all(e["id"] > first and e["payload"]["action"] == "group-members" for e in group_events)


def test_migrate_v47_keeps_legacy_admin_roles_history_and_explicit_transfer(tmp_path):
    config = {"DEMO_MODE": True, "BACKUP_FOLDER": str(tmp_path / "backups")}
    application = make_test_app(tmp_path, **config)
    database = application.config["DATABASE"]
    with sqlite3.connect(database) as db:
        db.execute("DROP TABLE group_policy")
        db.execute("DROP TABLE group_join_requests")
        db.execute("DROP TABLE group_exclusions")
        db.execute("ALTER TABLE chat_members DROP COLUMN history_after")
        db.execute("ALTER TABLE chat_members DROP COLUMN events_after")
        db.execute("DELETE FROM schema_migrations WHERE version>=48")
        db.execute("PRAGMA user_version=47")
        db.execute("UPDATE chat_members SET trashed_at='old' WHERE chat_id=3 AND user_id=1")
        db.execute("UPDATE chat_members SET role='member' WHERE chat_id=4")
        db.execute("UPDATE chat_members SET removed_at='old' WHERE chat_id=5 AND user_id=1")
        original = db.execute("SELECT chat_id,user_id,role,trashed_at,removed_at FROM chat_members ORDER BY rowid").fetchall()
    application = make_test_app(tmp_path, **config)
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT chat_id,user_id,role,trashed_at,removed_at FROM chat_members ORDER BY rowid").fetchall() == original
        assert db.execute("SELECT chat_id,owner_id,history,approval_required FROM group_policy ORDER BY chat_id").fetchall() == [
            (2, 1, "full", 0), (3, 4, "full", 0),
        ]
        assert db.execute("SELECT MAX(history_after),MAX(events_after) FROM chat_members").fetchone() == (0, 0)
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    admin = application.test_client()
    login = admin.post("/api/auth/login", json={"username": "sergey", "password": "demo12345"})
    admin.environ_base["HTTP_X_CSRF_TOKEN"] = login.json["csrf_token"]
    assert admin.get("/api/chats/3/messages").json["messages"]
    assert admin.patch("/api/chats/3/group-policy", json={"history": "from_join"}).status_code == 200
    assert admin.post("/api/chats/3/transfer", json={"user_id": 2}).status_code == 200
    assert admin.delete("/api/chats/5/members/1").status_code == 403
    assert admin.post("/api/chats/5/invites").status_code == 403
    assert admin.delete("/api/chats/5/members/4").status_code == 200
    make_test_app(tmp_path, **config)
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT owner_id,history FROM group_policy WHERE chat_id=3").fetchone() == (2, "from_join")
    assert len(list((tmp_path / "backups").glob("pre-migration-v47-*.sqlite3"))) == 1


def test_owner_protected_transfer_members_and_idempotent_invites(group):
    owner, peer, newcomer, path = group
    members = path + "/members"
    assert owner.get(members).json["group_policy"] == {
        "owner_id": owner.uid, "history": "full", "approval_required": False,
    }
    assert peer.post(path + "/transfer", json={"user_id": peer.uid}).status_code == 403
    assert owner.patch(f"{members}/{peer.uid}", json={"role": "admin"}).status_code == 200
    assert owner.patch(f"{members}/{owner.uid}", json={"role": "member"}).status_code == 409
    assert peer.patch(path + "/group-policy", json={"history": "from_join"}).status_code == 403
    assert peer.patch(f"{members}/{owner.uid}", json={"role": "member"}).status_code == 403
    assert peer.delete(f"{members}/{owner.uid}").status_code == 403
    for username in ("creator", "second"):
        added = peer.post(members, json={"username": username})
        assert added.status_code == 200
        assert {item["role"] for item in added.json["members"]} == {"admin"}
    url = invite(peer, path)
    assert newcomer.post(url).status_code == 200
    assert newcomer.post(url).status_code == 200
    assert owner.get(path + "/moderation").json["invites"][0]["use_count"] == 1
    assert owner.delete(f"{members}/{newcomer.uid}").status_code == 200
    assert newcomer.post(url).status_code == 403
    assert newcomer.get(members).status_code == 404
    assert owner.post(path + "/transfer", json={"user_id": newcomer.uid}).status_code == 404
    assert owner.post(members, json={"username": "third"}).status_code == 200
    assert newcomer.get(members).status_code == 200
    transferred = owner.post(path + "/transfer", json={"user_id": newcomer.uid})
    assert transferred.json["group_policy"]["owner_id"] == newcomer.uid
    assert transferred.json["current_role"] == "admin"
    assert newcomer.get(members).json["current_role"] == "admin"
    assert owner.delete(f"{members}/{newcomer.uid}").status_code == 403
    assert newcomer.delete(f"{members}/{newcomer.uid}").status_code == 200
    assert owner.get(members).json["group_policy"]["owner_id"] == owner.uid


def test_pending_join_authorized_once_and_stale_decisions_rejected(group):
    owner, peer, newcomer, path = group
    assert owner.patch(path + "/group-policy", json={"approval_required": "false"}).status_code == 400
    assert owner.patch(path + "/group-policy", json={"history": "unknown"}).status_code == 400
    assert owner.patch(path + "/group-policy", json={"approval_required": True}).status_code == 200
    url = invite(owner, path)
    # 0.8.209 dereferences chat.id on every success. Its existing error
    # handler can show a pending status without claiming access to a chat.
    legacy = newcomer.post(url, headers={"X-Takt-Features": "feeds-v1"})
    assert legacy.status_code == 409 and legacy.json["code"] == "GROUP_REQUEST_PENDING"
    assert "заявка" in legacy.json["error"].lower() and "chat" not in legacy.json
    modern = newcomer.post(url, headers={"X-Takt-Features": "feeds-v1, group-policy-v1"})
    assert modern.status_code == 202 and modern.json == {"pending": True}
    for _ in range(2):
        pending = newcomer.post(url)
        assert pending.status_code == 202 and pending.json == {"pending": True}
        assert newcomer.get(path + "/messages").status_code == 404
    queue = owner.get(path + "/moderation").json
    assert len(queue["requests"]) == 1 and queue["requests"][0]["username"] == "third"
    assert queue["invites"][0]["use_count"] == 0
    admin_chat = next(c for c in owner.get("/api/state").json["chats"] if c["title"] == "Private")
    peer_chat = next(c for c in peer.get("/api/state").json["chats"] if c["title"] == "Private")
    assert admin_chat["pending_requests"] == 1
    assert peer_chat.get("pending_requests") is None
    request = f"{path}/requests/{queue['requests'][0]['id']}"
    assert peer.patch(request, json={"action": "approve"}).status_code == 403
    assert owner.patch(request, json={"action": "decline"}).status_code == 200
    assert newcomer.post(url).status_code == 202
    assert owner.patch(request, json={"action": "approve"}).status_code == 404
    request = f"{path}/requests/{owner.get(path + '/moderation').json['requests'][0]['id']}"
    assert owner.delete(f"{path}/invites/{queue['invites'][0]['token']}").status_code == 200
    assert owner.get(path + "/moderation").json["requests"] == []
    assert owner.patch(request, json={"action": "approve"}).status_code == 404
    assert newcomer.post(invite(owner, path)).status_code == 202
    request = f"{path}/requests/{owner.get(path + '/moderation').json['requests'][0]['id']}"
    assert owner.patch(request, json={"action": "approve"}).status_code == 200
    assert newcomer.get(path + "/members").status_code == 200
    assert owner.get(path + "/moderation").json["requests"] == []
    assert sum(item["use_count"] for item in owner.get(path + "/moderation").json["invites"]) == 1


def test_restricted_cannot_publish_or_recover_role_on_any_device(group):
    owner, peer, _, path = group
    other = peer.application.test_client()
    login = other.post("/api/auth/login", json={"username": "second", "password": "strong-test-password"})
    other.environ_base["HTTP_X_CSRF_TOKEN"] = login.json["csrf_token"]
    message = peer.post(path + "/messages", json={"body": "Earlier"}).json["message"]
    ref = f"/api/messages/{message['id']}"
    assert other.put(path + "/draft", json={"body": "queued"}).status_code == 200
    url = invite(owner, path)
    assert owner.patch(f"{path}/members/{peer.uid}", json={"role": "restricted"}).status_code == 200
    assert owner.post(path + "/transfer", json={"user_id": peer.uid}).status_code == 409
    assert other.post(url).json["chat"]["current_role"] == "restricted"
    assert owner.post(path + "/members", json={"username": "second"}).status_code == 200
    for client in (peer, other):
        state = client.get("/api/state").json
        chat = next(chat for chat in state["chats"] if chat["title"] == "Private")
        assert chat["read_only"] and chat["current_role"] == "restricted"
        assert all(d["chat_id"] != chat["id"] for d in state["drafts"])
        assert client.get(path + "/messages").json["messages"][0]["body"] == "Earlier"
        for method, endpoint, payload in (
            ("POST", path + "/messages", {"body": "denied"}),
            ("POST", path + "/typing", {"typing": True}),
            ("PUT", path + "/draft", {"body": "draft"}),
            ("POST", path + "/calls", {"mode": "audio"}),
            ("PATCH", ref, {"body": "edit"}),
            ("PUT", ref + "/reactions", {"emoji": "👍"}),
            ("PUT", ref + "/pin", {}),
            ("POST", ref + "/forward", {"chat_id": chat["id"]}),
            ("DELETE", ref, {}),
        ):
            response = client.open(endpoint, method=method, json=payload)
            assert response.status_code in (403, 404), (method, endpoint, response.status_code, response.json)
        assert client.post(path + "/attachments", data={"file": (io.BytesIO(image_bytes()), "image.png")}).status_code in (403, 404)
    assert peer.delete(f"{path}/members/{peer.uid}").status_code == 200
    assert peer.post(url).json["chat"]["current_role"] == "restricted"
    assert owner.patch(f"{path}/members/{peer.uid}", json={"role": "member"}).status_code == 200
    assert other.post(path + "/messages", json={"body": "ok"}).status_code == 201


def test_history_policy_covers_previous_replies_search_attachments_and_reentry(group):
    owner, peer, newcomer, path = group
    chat_id = int(path.rsplit("/", 1)[-1])
    marker = "historysecrettoken"
    previous = owner.post(path + "/messages", json={"body": marker + " https://example.org"}).json["message"]
    ref = f"/api/messages/{previous['id']}"
    assert owner.put(ref + "/pin").status_code == 200
    def upload_once():
        return owner.post(path + "/attachments", data={"file": (io.BytesIO(image_bytes()), "image.png"),
                                                        "client_id": "history-media"})
    upload = upload_once()
    retry = upload_once()
    assert retry.status_code == 200 and retry.json["duplicate"]
    assert retry.json["message"]["id"] == upload.json["message"]["id"]
    media = f"/api/attachments/{upload.json['message']['attachment']['id']}"
    policy = owner.patch(path + "/group-policy", json={"history": "from_join"})
    assert policy.status_code == 200
    url = invite(owner, path)
    assert newcomer.post(url).status_code == 200
    assert len(peer.get(path + "/messages").json["messages"]) == 2
    assert peer.get(media).status_code == 200
    assert newcomer.get(media).status_code == 404
    assert newcomer.get(path + "/messages").json["messages"] == []
    assert newcomer.get(path + "/messages?focus=" + str(previous["id"])).status_code == 404
    assert newcomer.get(path + "/pinned").json["pinned_messages"] == []
    for kind in ("media", "links"):
        assert newcomer.get(path + "/shared?kind=" + kind).json["messages"] == []
    assert newcomer.get("/api/search?q=" + marker).json["results"] == []
    assert newcomer.post(ref + "/forward", json={"chat_id": chat_id}).status_code == 404
    assert newcomer.put(ref + "/reactions", json={"emoji": "❤️"}).status_code == 404
    assert newcomer.post(path + "/messages", json={"body": "new", "reply_to_id": previous["id"]}).status_code == 400
    assert newcomer.put(path + "/draft", json={"body": "draft", "reply_to_id": previous["id"]}).status_code == 400
    reply = owner.post(path + "/messages", json={"body": "visible", "reply_to_id": previous["id"], "reply_quote": marker})
    assert reply.status_code == 201
    assert owner.patch(path + "/group-policy", json={"history": "full"}).status_code == 200
    for route in (path + "/messages", "/api/state", "/api/search?q=visible", "/api/export", "/api/events?wait=0"):
        response = newcomer.get(route)
        assert response.status_code == 200 and marker not in response.get_data(as_text=True), route
    assert [m["body"] for m in newcomer.get(path + "/messages").json["messages"]] == ["visible"]
    assert newcomer.delete(f"{path}/members/{newcomer.uid}").status_code == 200
    assert newcomer.get(path + "/messages").status_code == 404
    assert newcomer.post(url).status_code == 200
    assert len(newcomer.get(path + "/messages").json["messages"]) == 3


@pytest.mark.parametrize("forwarded", [False, True])
def test_group_files_revalidate_before_304_and_range_after_removal_or_reentry(group, forwarded):
    owner, peer, third, path = group
    origin = path
    if forwarded:
        direct = owner.post("/api/chats", json={"kind": "direct", "usernames": ["third"]}).json["chat"]
        origin = f"/api/chats/{direct['id']}"
    sent = owner.post(origin + "/attachments", data={"file": (io.BytesIO(image_bytes()), "private.png")})
    assert sent.status_code == 201
    message = sent.json["message"]
    if forwarded:
        response = owner.post(f"/api/messages/{message['id']}/forward", json={"chat_id": int(path.split("/")[-1])})
        assert response.status_code == 201
    media = f"/api/attachments/{message['attachment']['id']}"
    validators = {}
    for suffix in ("", "?preview=thumb", "?preview=display", "?download=1"):
        url = media + suffix
        initial = peer.get(url)
        assert initial.status_code == 200
        assert initial.cache_control.private and initial.cache_control.no_cache
        assert initial.cache_control.max_age == 0 and initial.cache_control.must_revalidate
        assert "Cookie" in initial.vary
        validators[url] = {"If-None-Match": initial.headers["ETag"]}
        unchanged = peer.get(url, headers=validators[url])
        assert unchanged.status_code == 304 and unchanged.cache_control.must_revalidate
    if forwarded:
        # The third account has access only through the direct chat.
        assert third.get(media + "?preview=thumb").cache_control.max_age == 86400
    assert peer.get(media, headers={"Range": "bytes=0-5"}).status_code == 206
    assert owner.patch(path + "/group-policy", json={"history": "from_join"}).status_code == 200
    assert owner.delete(f"{path}/members/{peer.uid}").status_code == 200
    for reenter in (False, True):
        if reenter:
            assert owner.post(path + "/members", json={"username": "second"}).status_code == 200
        for url, headers in validators.items():
            assert peer.get(url, headers=headers).status_code == 404
        assert peer.get(media, headers={"Range": "bytes=0-5"}).status_code == 404


def test_late_admin_cannot_read_or_review_reports_on_earlier_messages(group):
    owner, peer, newcomer, path = group
    marker = "старый текст до вступления"
    old = peer.post(path + "/messages", json={"body": marker}).json["message"]
    reported = owner.post(f"/api/messages/{old['id']}/reports", json={"reason": "spam"}).json["report_id"]
    assert owner.patch(path + "/group-policy", json={"history": "from_join", "approval_required": True}).status_code == 200
    assert newcomer.post(invite(owner, path)).status_code == 202
    assert owner.post(path + "/messages", json={"body": "ещё до решения"}).status_code == 201
    request_id = owner.get(path + "/moderation").json["requests"][0]["id"]
    assert owner.patch(f"{path}/requests/{request_id}", json={"action": "approve"}).status_code == 200
    assert owner.patch(f"{path}/members/{newcomer.uid}", json={"role": "admin"}).status_code == 200
    assert newcomer.get(path + "/messages").json["messages"] == []
    assert newcomer.get(path + "/summary").json["source_count"] == 0
    assert newcomer.get(path + "/moderation").json["reports"] == []
    assert newcomer.patch(f"/api/reports/{reported}", json={"action": "dismiss"}).status_code == 404
    assert owner.get(path + "/moderation").json["reports"][0]["message_excerpt"] == marker
    visible = peer.post(path + "/messages", json={"body": "теперь видно"}).json["message"]
    chat = next(chat for chat in newcomer.get("/api/state").json["chats"] if chat["title"] == "Private")
    assert chat["last_sender_id"] == peer.uid and chat["last_sender"] == visible["sender"]
    assert chat["last_avatar"] == visible["avatar"] and chat["last_avatar"] != chat["avatar"]
    assert chat["unread_count"] == 1


def test_issuer_demotion_revokes_pending_decisions_and_live_invites(group):
    owner, peer, newcomer, path = group
    assert owner.patch(f"{path}/members/{peer.uid}", json={"role": "admin"}).status_code == 200
    assert owner.patch(path + "/group-policy", json={"approval_required": True}).status_code == 200
    link = invite(peer, path)
    assert newcomer.post(link).status_code == 202
    request_id = owner.get(path + "/moderation").json["requests"][0]["id"]
    assert owner.patch(f"{path}/members/{peer.uid}", json={"role": "member"}).status_code == 200
    assert peer.get(path + "/moderation").status_code == 403
    assert owner.get(path + "/moderation").json["requests"] == []
    assert owner.patch(f"{path}/requests/{request_id}", json={"action": "approve"}).status_code == 404
    assert newcomer.post(link).status_code == 404


def test_account_retirement_reassigns_owner_without_leaving_valid_links(group):
    owner, peer, newcomer, path = group
    old_link = invite(owner, path)
    retirement = {"current_password": "strong-test-password", "confirmation": "creator"}
    assert owner.delete("/api/account", json=retirement).status_code == 409
    assert owner.patch(f"{path}/members/{peer.uid}", json={"role": "admin"}).status_code == 200
    assert owner.delete("/api/account", json=retirement).status_code == 200
    assert peer.get(path + "/members").json["group_policy"]["owner_id"] == peer.uid
    assert newcomer.post(old_link).status_code == 404
    assert newcomer.post(invite(peer, path)).status_code == 200


def test_concurrent_invite_joins_fill_only_one_remaining_place(group):
    owner, peer, newcomer, path = group
    other = user(owner.application, "fourth")
    chat_id = int(path.rsplit("/", 1)[-1])
    with owner.application.app_context():
        db = module.get_db()
        for index in range(98):
            cursor = db.execute("INSERT INTO users(username,display_name,avatar,created_at) VALUES(?, 'User','U','now')",
                                (f"member{index}",))
            db.execute("INSERT INTO chat_members(chat_id,user_id,removed_at) VALUES(?,?,?)",
                       (chat_id, cursor.lastrowid, "now" if index == 0 else None))
        db.commit()
    url = invite(owner, path)
    with ThreadPoolExecutor(2) as pool:
        statuses = list(pool.map(lambda client: client.post(url).status_code, (newcomer, other)))
    assert sorted(statuses) == [200, 409]
    assert peer.post(url).status_code == 200
    assert owner.get(path + "/moderation").json["invites"][0]["use_count"] == 1
    assert len(owner.get(path + "/members").json["members"]) == 100
