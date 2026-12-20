"""Space checks for the 0.8.202 re-entry script. No access to a real VPS."""
import json
import os
import runpy
import sqlite3
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

HELPER = Path(__file__).resolve().parents[1] / "scripts/releases/takt-resume-202.py"
GIB = 1024**3


@pytest.fixture
def space(tmp_path, capsys):
    script = runpy.run_path(str(HELPER))["SPACE"]
    root = tmp_path / "data"
    (root / "uploads").mkdir(parents=True)
    (root / "backups").mkdir()
    database = root / "takt.sqlite3"
    with sqlite3.connect(database) as db:
        db.execute("pragma user_version=45")
    db.close()
    attachment = root / "uploads" / "clip.mp4"
    attachment.write_bytes(b"video")
    original = Path.stat

    def stat(path, *args, **kwargs):
        fields = original(path, *args, **kwargs)
        size = {database: 0.26, attachment: 5.94}.get(path)
        if size is None:
            return fields
        return os.stat_result((*fields[:6], int(size * GIB), *fields[7:]))

    def probe(stage, free):
        volume = SimpleNamespace(f_bavail=int(free * GIB) // 4096, f_frsize=4096)
        with patch.object(Path, "stat", stat), patch.object(os, "statvfs", return_value=volume, create=True), \
                patch.object(sys, "argv", ["-", stage]):
            exec(script.replace("Path('/data')", f"Path({str(root)!r})"), {})
        details, passed = capsys.readouterr().out.splitlines()
        return json.loads(details), passed == "1"

    return root, probe


def test_peak_accounts_for_uploads_snapshot_archive_and_validation(space):
    _, probe = space
    (_, build, _, _, _), passed = probe("build", 9.65)
    assert passed
    (free, backup, limit, raw, db), passed = probe("backup", 9.48)
    assert passed and build > backup > raw + 3 * db + 2.5 * GIB
    assert limit + 2 * db + 2.5 * GIB == free
    assert not probe("backup", 9.1)[1]
    assert probe("switch", 3.3)[1]
    assert not probe("switch", 2.99)[1]


def test_different_schema_never_uses_this_budget(space):
    root, probe = space
    with sqlite3.connect(root / "takt.sqlite3") as db:
        db.execute("pragma user_version=44")
    db.close()
    with pytest.raises(RuntimeError, match="Schema changed"):
        probe("backup", 100)


def test_old_or_unknown_release_does_not_execute(tmp_path, monkeypatch):
    helper = runpy.run_path(str(HELPER))
    monkeypatch.chdir(tmp_path)
    (tmp_path / helper["ZIP"]).write_bytes(b"unknown")
    monkeypatch.setattr(sys, "argv", ["-", "--publish"])
    monkeypatch.setattr(os, "geteuid", lambda: 0, raising=False)
    monkeypatch.setattr(Path, "cwd", lambda: Path("/root"))
    with pytest.raises(SystemExit, match="Wrong release archive"):
        helper["main"]()
