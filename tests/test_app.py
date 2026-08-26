import io
from pathlib import Path

from app import create_app


ROOT = Path(__file__).resolve().parents[1]


def make_test_app(tmp_path: Path, database_name: str = "takt-test.sqlite3"):
    return create_app({
        "TESTING": True,
        "DATABASE": str(tmp_path / database_name),
        "UPLOAD_FOLDER": str(tmp_path / "uploads"),
        "SECRET_KEY": "test-secret",
    })


def demo_login(client) -> str:
    response = client.post("/api/auth/demo")
    assert response.status_code == 200
    return response.get_json()["csrf_token"]


def auth_headers(token: str) -> dict[str, str]:
    return {"X-CSRF-Token": token}


def test_takt_is_available_on_root_and_legacy_path(tmp_path):
    client = make_test_app(tmp_path).test_client()
    for path in ("/", "/messenger"):
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'id="messenger-app"' in html
        assert "Такт — всё важное остаётся" in html
        assert 'data-auth-dialog' in html
        assert 'data-new-chat-dialog' in html


def test_security_headers_keep_the_app_restricted(tmp_path):
    response = make_test_app(tmp_path).test_client().get("/")
    assert response.headers["Cache-Control"] == "no-store"
    assert "microphone=(self)" in response.headers["Permissions-Policy"]
    assert "camera=()" in response.headers["Permissions-Policy"]
    assert "script-src 'self'" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_api_requires_login_and_demo_session_returns_state(tmp_path):
    client = make_test_app(tmp_path).test_client()
    assert client.get("/api/state").status_code == 401
    demo_login(client)
    data = client.get("/api/state").get_json()
    assert data["current_user"]["username"] == "alexey"
    assert any(chat["title"] == "Антон" for chat in data["chats"])
    assert len(data["inbox"]) == 4


def test_registration_login_and_user_search(tmp_path):
    app = make_test_app(tmp_path)
    newcomer = app.test_client()
    registered = newcomer.post("/api/auth/register", json={
        "display_name": "Ирина Смирнова", "username": "irina", "password": "strong-pass",
    })
    assert registered.status_code == 201
    assert newcomer.get("/api/state").get_json()["chats"] == []

    alexey = app.test_client()
    demo_login(alexey)
    users = alexey.get("/api/users?q=ирин").get_json()["users"]
    assert users[0]["username"] == "irina"

    wrong = app.test_client().post("/api/auth/login", json={"username": "irina", "password": "wrong-pass"})
    assert wrong.status_code == 401


def test_create_direct_chat_and_exchange_messages_between_users(tmp_path):
    app = make_test_app(tmp_path)
    alexey = app.test_client()
    alexey_token = demo_login(alexey)
    created = alexey.post("/api/chats", headers=auth_headers(alexey_token), json={"kind": "direct", "usernames": ["anton"]})
    assert created.status_code == 200
    chat_id = created.get_json()["chat"]["id"]

    sent = alexey.post(
        f"/api/chats/{chat_id}/messages",
        headers=auth_headers(alexey_token),
        json={"body": "Сообщение между двумя аккаунтами"},
    )
    assert sent.status_code == 201

    anton = app.test_client()
    logged_in = anton.post("/api/auth/login", json={"username": "anton", "password": "demo12345"})
    assert logged_in.status_code == 200
    anton_state = anton.get("/api/state").get_json()
    direct = next(chat for chat in anton_state["chats"] if chat["id"] == chat_id)
    assert direct["title"] == "Алексей Соколов"
    assert any(item["body"] == "Сообщение между двумя аккаунтами" for item in anton_state["inbox"])


def test_messages_persist_and_csrf_is_required(tmp_path):
    database = "persistent.sqlite3"
    first_app = make_test_app(tmp_path, database)
    first_client = first_app.test_client()
    token = demo_login(first_client)
    assert first_client.post("/api/chats/1/messages", json={"body": "Без токена"}).status_code == 403
    sent = first_client.post(
        "/api/chats/1/messages",
        headers=auth_headers(token),
        json={"body": "Сообщение переживёт перезапуск"},
    )
    assert sent.status_code == 201

    second_client = make_test_app(tmp_path, database).test_client()
    demo_login(second_client)
    messages = second_client.get("/api/chats/1/messages").get_json()["messages"]
    assert messages[-1]["body"] == "Сообщение переживёт перезапуск"
    assert messages[-1]["mine"] is True


def test_inbox_status_is_private_to_current_user(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    updated = client.patch(
        "/api/inbox/1", headers=auth_headers(token),
        json={"status": "later", "note": "Проверить расходы", "remind_at": "Сегодня вечером"},
    )
    assert updated.status_code == 200
    assert all(item["id"] != 1 for item in client.get("/api/state").get_json()["inbox"])


def test_file_upload_is_stored_and_access_controlled(tmp_path):
    app = make_test_app(tmp_path)
    client = app.test_client()
    token = demo_login(client)
    uploaded = client.post(
        "/api/chats/1/attachments",
        headers=auth_headers(token),
        data={"kind": "file", "file": (io.BytesIO(b"hello takt"), "brief.txt")},
        content_type="multipart/form-data",
    )
    assert uploaded.status_code == 201
    attachment = uploaded.get_json()["message"]["attachment"]
    assert attachment["name"] == "brief.txt"
    assert client.get(attachment["url"]).data == b"hello takt"
    assert app.test_client().get(attachment["url"]).status_code == 401


def test_search_validation_and_frontend_capabilities(tmp_path):
    client = make_test_app(tmp_path).test_client()
    token = demo_login(client)
    results = client.get("/api/search?q=расходами").get_json()["results"]
    assert results[0]["chat_title"] == "Антон"
    assert client.post("/api/chats/1/messages", headers=auth_headers(token), json={"body": "  "}).status_code == 400
    assert client.post("/api/chats/999/messages", headers=auth_headers(token), json={"body": "Нет доступа"}).status_code == 404

    script = (ROOT / "static" / "js" / "messenger.js").read_text(encoding="utf-8")
    css = (ROOT / "static" / "css" / "messenger.css").read_text(encoding="utf-8")
    assert "MediaRecorder" in script
    assert "/attachments`" in script
    assert "window.setInterval" in script
    assert "item.chat_id === selectedChatId" in script
    assert '.ui-icon' in css
    assert "font-size: 15px" in css
    assert "height: 100dvh" in css
    assert "width: 44px; height: 44px" in css
    assert '@media (max-width: 520px)' in css
    assert 'html[data-theme="dark"]' in css
