import os
import shutil
from pathlib import Path

import pytest

from takt_release import compute_release


ROOT = Path(__file__).resolve().parents[1]


def test_production_http_stack_pins_known_good_multipart_parser():
    requirements = (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
    assert "Flask==3.1.2" in requirements
    assert "Werkzeug==3.1.5" in requirements


@pytest.fixture
def release_tree(tmp_path):
    root = tmp_path / "release"
    files = {
        "app.py": b"server-v1",
        "takt_release.py": b"release-v1",
        "requirements.txt": b"flask-v1",
        "templates/messenger.html": b"page-v1",
        "static/js/messenger.js": b"script-v1",
        "static/css/messenger.css": b"style-v1",
        "static/images/og.png": b"image-v1",
    }
    for relative, content in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return root


@pytest.mark.parametrize("relative", [
    "app.py", "takt_release.py", "requirements.txt", "templates/messenger.html",
    "static/js/messenger.js", "static/css/messenger.css", "static/images/og.png",
])
def test_release_changes_with_content_even_when_timestamps_and_sizes_do_not(release_tree, relative):
    previous = compute_release(release_tree)
    path = release_tree / relative
    timestamp = path.stat().st_mtime_ns
    path.write_bytes(path.read_bytes().replace(b"v1", b"v2"))
    os.utime(path, ns=(timestamp, timestamp))
    assert compute_release(release_tree) != previous


def test_release_is_stable_across_restarts_copies_and_timestamp_changes(release_tree, tmp_path):
    previous = compute_release(release_tree)
    copied = tmp_path / "other-container"
    shutil.copytree(release_tree, copied)
    for path in copied.rglob("*"):
        os.utime(path, ns=(1000000000, 1000000000))
    assert compute_release(copied) == previous == compute_release(release_tree)


def test_added_renamed_and_removed_assets_change_release(release_tree):
    previous = compute_release(release_tree)
    asset = release_tree / "static/extra.txt"
    asset.write_text("new asset")
    added = compute_release(release_tree)
    assert added != previous
    renamed = asset.rename(release_tree / "static/renamed.txt")
    assert compute_release(release_tree) not in (previous, added)
    renamed.unlink()
    assert compute_release(release_tree) == previous


def test_release_excludes_secrets_user_data_and_build_metadata(release_tree):
    previous = compute_release(release_tree)
    for relative in (".env", "instance/takt.sqlite3", "instance/uploads/photo.png", "docs/notes.md",
                     "static/.DS_Store", "__pycache__/app.pyc", ".git/HEAD"):
        path = release_tree / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"private or unrelated content")
    assert compute_release(release_tree) == previous
