from pathlib import Path


def test_default_application_is_isolated_at_import():
    from app import app
    locations = [Path(app.config[name]).resolve() for name in
                 ("DATABASE", "UPLOAD_FOLDER", "BACKUP_FOLDER", "PRIVATE_DOWNLOAD_FOLDER")]
    assert len({path.parent for path in locations}) == 1
    assert locations[0].parent.name.startswith("takt-pytest-import-")
    assert locations[0].is_file()
    assert all(Path(app.instance_path).resolve() not in path.parents for path in locations)
