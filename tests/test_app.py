from app import create_app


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
