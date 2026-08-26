from pathlib import Path

from app import create_app


ROOT = Path(__file__).resolve().parents[1]


def test_ticho_is_available_on_root_and_legacy_path():
    client = create_app({"TESTING": True}).test_client()

    for path in ("/", "/messenger"):
        response = client.get(path)
        assert response.status_code == 200
        html = response.get_data(as_text=True)
        assert 'id="messenger-app"' in html
        assert "Тихо — всё важное остаётся" in html
        assert "css/messenger.css" in html
        assert "js/messenger.js" in html


def test_security_headers_keep_the_prototype_local_by_default():
    response = create_app({"TESTING": True}).test_client().get("/")

    assert response.headers["Cache-Control"] == "no-store"
    assert "microphone=(self)" in response.headers["Permissions-Policy"]
    assert "camera=()" in response.headers["Permissions-Policy"]
    assert "script-src 'self'" in response.headers["Content-Security-Policy"]
    assert response.headers["X-Content-Type-Options"] == "nosniff"


def test_core_ticho_product_flows_are_present():
    html = create_app({"TESTING": True}).test_client().get("/").get_data(as_text=True)
    script = (ROOT / "static" / "js" / "messenger.js").read_text(encoding="utf-8")

    assert 'data-view="inbox"' in html
    assert 'data-action="later"' in html
    assert 'data-search-dialog' in html
    assert 'data-action="transcript"' in html
    assert "localStorage.setItem('ticho.theme'" in script
    assert "renderSearch" in script
    assert "sendMessage" in script


def test_layout_is_responsive_and_supports_dark_mode():
    css = (ROOT / "static" / "css" / "messenger.css").read_text(encoding="utf-8")

    assert '@media (max-width: 820px)' in css
    assert '@media (max-width: 520px)' in css
    assert 'html[data-theme="dark"]' in css
    assert 'prefers-reduced-motion' in css
