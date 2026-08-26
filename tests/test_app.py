from pathlib import Path

from app import create_app


ROOT = Path(__file__).resolve().parents[1]


def make_test_app(tmp_path: Path):
    return create_app({"TESTING": True, "DATABASE": str(tmp_path / "takt-test.sqlite3")})


def test_takt_is_available_on_root_and_legacy_path(tmp_path):
    client = make_test_app(tmp_path).test_client()

    for path in ("/", "/messenger"):
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'id="messenger-app"' in html
        assert "Такт — всё важное остаётся" in html
        assert "css/messenger.css" in html
        assert "js/messenger.js" in html


def test_security_headers_keep_the_local_mvp_restricted(tmp_path):
    response = make_test_app(tmp_path).test_client().get("/")

    assert response.headers["Cache-Control"] == "no-store"
    assert "microphone=(self)" in response.headers["Permissions-Policy"]
    assert "camera=()" in response.headers["Permissions-Policy"]
    assert "script-src 'self'" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_state_api_returns_seeded_chats_and_attention_items(tmp_path):
    response = make_test_app(tmp_path).test_client().get("/api/state")

    assert response.status_code == 200
    data = response.get_json()
    assert data["current_user"]["username"] == "alexey"
    assert any(chat["title"] == "Антон" for chat in data["chats"])
    assert len(data["inbox"]) == 4


def test_messages_are_persisted_between_app_instances(tmp_path):
    database = tmp_path / "persistent.sqlite3"
    first_client = create_app({"TESTING": True, "DATABASE": str(database)}).test_client()

    sent = first_client.post("/api/chats/1/messages", json={"body": "Сообщение переживёт перезапуск"})
    assert sent.status_code == 201

    second_client = create_app({"TESTING": True, "DATABASE": str(database)}).test_client()
    messages = second_client.get("/api/chats/1/messages").get_json()["messages"]
    assert messages[-1]["body"] == "Сообщение переживёт перезапуск"
    assert messages[-1]["mine"] is True


def test_inbox_status_is_saved_and_removed_from_active_state(tmp_path):
    client = make_test_app(tmp_path).test_client()

    updated = client.patch("/api/inbox/1", json={"status": "later", "note": "Проверить расходы", "remind_at": "Сегодня вечером"})
    assert updated.status_code == 200

    state = client.get("/api/state").get_json()
    assert all(item["id"] != 1 for item in state["inbox"])


def test_search_and_message_validation(tmp_path):
    client = make_test_app(tmp_path).test_client()

    results = client.get("/api/search?q=расходами").get_json()["results"]
    assert results[0]["chat_title"] == "Антон"
    assert client.post("/api/chats/1/messages", json={"body": "  "}).status_code == 400
    assert client.post("/api/chats/999/messages", json={"body": "Нет доступа"}).status_code == 404


def test_frontend_uses_server_api_and_readable_responsive_scale():
    script = (ROOT / "static" / "js" / "messenger.js").read_text(encoding="utf-8")
    css = (ROOT / "static" / "css" / "messenger.css").read_text(encoding="utf-8")

    assert "requestJson('/api/state')" in script
    assert "/messages`" in script
    assert "font-size: 15px" in css
    assert "height: 100dvh" in css
    assert "width: 44px; height: 44px" in css
    assert '@media (max-width: 520px)' in css
    assert 'html[data-theme="dark"]' in css
