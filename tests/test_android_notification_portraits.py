"""Local native payloads, signed portrait URLs and chat profile ownership."""
import io

import pytest

import app as server
from test_app import auth_headers, image_bytes
from test_native_notification_registration import native_fixture


@pytest.mark.parametrize(("name", "label"), [
    ("🎧 Музыка", "М"),
    ("🌴Следопыт 🎵Мира", "С М"),
    ("🧑🏽‍💻", "Т"),
])
def test_notification_initials_ignore_emoji_without_changing_the_profile(name, label):
    assert server.generated_notification_avatar(9, name) == server.generated_notification_avatar(9, label)


def test_native_direct_and_group_portraits_survive_temporary_loss(tmp_path, monkeypatch):
    app, receiver, headers, _, token, recipient, _, sent = native_fixture(tmp_path, monkeypatch)
    sender = app.test_client()
    login = sender.post("/api/auth/login", json={"username": "anton", "password": "demo12345"})
    author_headers = auth_headers(login.json["csrf_token"])
    name = "🎧 Музыка"
    profile = sender.patch("/api/profile", headers=author_headers, json={"display_name": name}).json["user"]
    author = profile["id"]
    assert author != recipient
    group = receiver.post("/api/chats", headers=headers, json={
        "kind": "group", "title": "Test group", "usernames": ["anton"],
    }).json["chat"]["id"]

    def notify(chat_id, key):
        response = sender.post(f"/api/chats/{chat_id}/messages", headers=author_headers,
                               json={"body": "Test", "client_id": key})
        assert response.status_code == 201
        message = response.json["message"]
        server.deliver_push_for_message(app.config, chat_id, message["id"], author)
        address, payload = sent[-1]
        assert address == token
        assert (payload["user_id"], payload["chat_id"], payload["message_id"]) == (recipient, chat_id, message["id"])
        assert payload["sender_id"] == message["sender_id"] == author
        assert payload["sender_name"] == name
        assert payload["avatar_url"].startswith(f"/api/notification-avatars/{author}?")
        return payload["avatar_url"]

    url = notify(1, "android-fallback")
    anonymous = app.test_client()
    assert anonymous.get(url).data == server.generated_notification_avatar(author, "М")
    assert anonymous.get(url.replace(f"/{author}?", f"/{recipient}?")).status_code == 403

    def upload(client, auth, data):
        return client.put("/api/profile/avatar", headers=auth, data={
            "file": (io.BytesIO(data), "portrait.png"),
        }, content_type="multipart/form-data").json["user"]["avatar"]

    picture = image_bytes(size=(19, 13))
    own = upload(receiver, headers, image_bytes(size=(13, 19)))
    portrait = upload(sender, author_headers, picture)
    assert own != portrait
    for chat_id in (1, group):
        url = notify(chat_id, f"android-photo-{chat_id}")
        with monkeypatch.context() as outage:
            def missing(*_args, **_kwargs):
                raise FileNotFoundError()

            outage.setattr(server, "send_file", missing)
            unavailable = anonymous.get(url)
            assert unavailable.status_code == 503
            assert unavailable.headers["Cache-Control"] == "no-store"
        with anonymous.get(url) as restored:
            assert restored.status_code == 200 and restored.data == picture
        history = receiver.get(f"/api/chats/{chat_id}/messages?peek=1").json
        latest = history["messages"][-1]
        assert (latest["sender_id"], latest["avatar"]) == (author, portrait)
        card = next(item for item in receiver.get("/api/state").json["chats"] if item["id"] == chat_id)
        if chat_id == 1:
            for peer in (history["chat"], card):
                assert (peer["peer_user_id"], peer["avatar"]) == (author, portrait)
        else:
            assert card["last_avatar"] == portrait
            assert card["avatar"] != portrait
