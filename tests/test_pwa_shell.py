"""Public code is recoverable offline. API responses and signed-in pages are not."""
import re
from urllib.parse import urljoin

from test_app import demo_login, make_test_app


def test_offline_shell_only_opts_in_anonymous_template(tmp_path):
    app = make_test_app(tmp_path)
    browser = app.test_client()
    shell = "/?source=offline-shell"
    page = browser.get(shell)
    version = browser.get("/api/version").json["release"]
    assert page.headers["X-Takt-Offline-Shell"] == version
    assert page.headers["Cache-Control"] == "public, no-cache"
    assert f'data-release="{version}"' in page.text
    assert page.data == browser.get("/").data
    assert "Set-Cookie" not in page.headers
    probe = browser.head(shell)
    assert probe.data == b""
    assert probe.headers["X-Takt-Offline-Shell"] == version
    assert probe.headers["Cache-Control"] == "public, no-cache"
    assert "Set-Cookie" not in probe.headers
    for private in [browser.get("/"), browser.get("/messenger"), browser.get("/?source=installed"),
                    browser.get(shell, headers={"Authorization": "fixture"})]:
        assert "X-Takt-Offline-Shell" not in private.headers
        assert private.headers["Cache-Control"] == "no-store"
    demo_login(browser)
    assert "X-Takt-Offline-Shell" not in browser.head(shell).headers
    for path in (shell, "/api/session", "/api/state"):
        response = browser.get(path)
        assert "X-Takt-Offline-Shell" not in response.headers
        assert "public" not in response.headers.get("Cache-Control", "")


def test_offline_shell_loads_versioned_scripts_and_all_manifest_icons(tmp_path):
    browser = make_test_app(tmp_path).test_client()
    html = browser.get("/?source=offline-shell").text
    manifest = re.search(r'href="([^"]+\.webmanifest\?v=[^"]+)"', html).group(1)
    for icon in browser.get(manifest).json["icons"]:
        response = browser.get(urljoin(manifest, icon["src"]))
        assert response.status_code == 200
        assert response.mimetype.startswith("image/")
    chunks = re.findall(r'src="(/static/js/bundle-[\w-]+\.js)\?v=([a-f0-9]{64})"', html)
    assert chunks
    for url, version in chunks:
        assert browser.get(f"{url}?v={version}").status_code == 200
        stale = browser.get(f"{url}?v=stale")
        assert stale.status_code == 404
        assert "no-store" in stale.headers["Cache-Control"]
