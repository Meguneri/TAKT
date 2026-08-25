from pathlib import Path

from app import create_app


ROOT = Path(__file__).resolve().parents[1]


def test_messenger_is_available_on_root_and_legacy_path():
    client = create_app({"TESTING": True}).test_client()

    for path in ("/", "/messenger"):
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'id="messenger-app"' in html
        assert "css/messenger.css" in html
        assert "js/messenger.js" in html


def test_messenger_security_headers_allow_only_local_microphone_use():
    response = create_app({"TESTING": True}).test_client().get("/")

    assert response.headers["Cache-Control"] == "no-store"
    assert "microphone=(self)" in response.headers["Permissions-Policy"]
    assert "camera=()" in response.headers["Permissions-Policy"]
    assert "script-src 'self'" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_profile_dialog_supports_a_persisted_unique_nickname():
    response = create_app({"TESTING": True}).test_client().get("/")
    html = response.get_data(as_text=True)

    assert "data-profile-dialog" in html
    assert "data-profile-nickname" in html
    assert "data-profile-save" in html
    assert "Глобальная уникальность будет подтверждаться сервером" in html

    script = (ROOT / "static" / "js" / "messenger.js").read_text(encoding="utf-8")
    assert 'const NICKNAME_STORAGE_KEY = "aestryon.talk.nickname";' in script
    assert "RESERVED_NICKNAMES" in script
    assert "localStorage.setItem" in script


def test_primary_actions_use_consistent_icons_without_outer_star_dots():
    response = create_app({"TESTING": True}).test_client().get("/")
    html = response.get_data(as_text=True)
    css = (ROOT / "static" / "css" / "messenger.css").read_text(encoding="utf-8")

    assert "edge-light" not in html
    assert "edge-light" not in css
    assert html.count('class="ui-icon') >= 10
    assert 'data-action="call"' in html
    assert 'data-action="menu"' in html
    assert ".ui-icon-search" in css
