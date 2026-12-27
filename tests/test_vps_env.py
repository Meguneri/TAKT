"""Deployment checks run locally with fixture content. No SSH or instance access."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from scripts import vps_env as config

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = (ROOT / "scripts/deploy-vps.ps1").read_text(encoding="utf-8")
COMPOSE = (ROOT / config.COMPOSE).read_text(encoding="utf-8")
SAMPLE = {
    "TAKT_ADMIN_IDS": "123,456",
    "TAKT_ADMIN_COUNTRIES": "127.0.0.0/8=DE",
    "TAKT_SECRET_KEY": "  'quoted' # Данные 🔑 \"value\" $$ $TOKEN ${SECRET} \\end\\",
    "TAKT_BREACH_CHECK": "1",
    "TAKT_GOOGLE_CLIENT_SECRET": "x=y $2b$123$",
    "TAKT_TRUSTED_PROXY_CIDRS": "10.2.0.0/16",
    "TAKT_STUN_URLS": "",
    "TAKT_TURN_URLS": "turn:example.invalid:3478?transport=udp,turns:example.invalid:5349",
    "TAKT_TURN_SECRET": "'''\\'($key) $ # \"Тест\"",
    "TAKT_ALERT_WEBHOOK_TOKEN": "token\\string",
    "GIPHY_API_KEY": "trailing tab here\t",
}
pytestmark = pytest.mark.skipif(os.name != "posix", reason="Linux VPS deployment helpers")


def folders(tmp_path):
    live = tmp_path / "live"
    staged = tmp_path / "next"
    live.mkdir()
    staged.mkdir()
    (staged / config.COMPOSE).write_text(COMPOSE)
    return live, staged


def resolved(active):
    return {"services": {"takt": {"environment": {**active, config.PROBE: "$"}}}}


def test_fallback_only_uses_running_service_and_covers_new_ice_secrets(tmp_path):
    current, release = folders(tmp_path)
    active = config.live_config([f"{name}={value}" for name, value in SAMPLE.items()] + ["HOME=unrelated"])
    assert config.stage_config(current, release, active) == "running-container"
    staged = release / ".env"
    assert not staged.stat().st_mode & 0o077
    assert set(line.split("=", 1)[0] for line in staged.read_text().splitlines()) == SAMPLE.keys()
    assert not (current / ".env").exists()


def test_real_compose_config_preserves_special_characters_without_environment_leaks(tmp_path, monkeypatch, capsys):
    if not shutil.which("docker") or subprocess.run(
        ["docker", "compose", "version"], timeout=10, capture_output=True,
    ).returncode:
        pytest.skip("Docker Compose CLI unavailable")
    # Local 'config' only. Do not inherit credentials or talk to a Docker daemon.
    for name in os.environ.copy():
        if name.startswith(("TAKT_", "COMPOSE_", "DOCKER_")) or name == "GIPHY_API_KEY":
            monkeypatch.delenv(name)
    monkeypatch.setenv("DOCKER_HOST", "unix:///unavailable-test-socket")
    current, release = folders(tmp_path)
    config.stage_config(current, release, SAMPLE)
    config.matches(SAMPLE, config.compose_config("test", release))
    monkeypatch.setenv("TAKT_ADMIN_IDS", "someone_else")
    with pytest.raises(ValueError, match="configuration unavailable"):
        config.matches(SAMPLE, config.compose_config("test", release))
    assert capsys.readouterr() == ("", "")


def test_existing_file_and_overlay_never_modify_live_config(tmp_path):
    current, release = folders(tmp_path)
    original = b"# confidential\r\nTAKT_SECRET_KEY=synthetic\r\n"
    (current / ".env").write_bytes(original)
    (release / ".env").write_bytes(original)
    assert config.stage_config(current, release, SAMPLE) == "existing-file"
    assert (release / ".env").read_bytes() == (current / ".env").read_bytes() == original
    (release / ".env").write_bytes(b"changed")
    with pytest.raises(ValueError):
        config.stage_config(current, release, SAMPLE)
    assert (current / ".env").read_bytes() == original


def test_configuration_failure_never_logs_command_details_or_env_values(tmp_path):
    current, release = folders(tmp_path)
    executable = tmp_path / "docker"
    executable.write_text("#!/bin/sh\necho 'PRIVATE_STDOUT'\necho 'PRIVATE_STDERR' >&2\nexit 2\n")
    executable.chmod(0o700)
    source = (ROOT / "scripts/vps_env.py").read_bytes()
    result = subprocess.run([sys.executable, "-I", "-", "stage", str(current), str(release), "test"],
                            env={"PATH": str(tmp_path)}, input=source, capture_output=True, timeout=15)
    assert result.returncode != 0
    assert result.stdout == b"" and b"Existing container preserved" in result.stderr
    assert b"PRIVATE" not in result.stderr and b"Traceback" not in result.stderr


@pytest.mark.parametrize("key", ["TAKT_ADMIN_IDS", "TAKT_STUN_URLS", "TAKT_TURN_SECRET", "TAKT_SECRET_KEY"])
def test_missing_or_changed_settings_fail_closed_without_leaking_values(key):
    values = dict(SAMPLE)
    del values[key]
    with pytest.raises(ValueError, match="configuration unavailable"):
        config.matches(SAMPLE, resolved(values))
    values[key] = "changed"
    with pytest.raises(ValueError, match="configuration unavailable"):
        config.matches(SAMPLE, resolved(values))


def test_refuses_missing_secret_ambiguous_entries_unsafe_env_and_unsupported_input(tmp_path):
    current, release = folders(tmp_path)
    for active in (["TAKT_ADMIN_IDS=123"], ["TAKT_SECRET_KEY=a", "TAKT_SECRET_KEY=b"]):
        with pytest.raises(ValueError):
            config.live_config(active)
    with pytest.raises(ValueError):
        config.fallback(COMPOSE, {**SAMPLE, "TAKT_SECRET_KEY": "line\nTAKT_ADMIN_IDS=5"})
    (current / ".env").symlink_to(release / config.COMPOSE)
    with pytest.raises(OSError):
        config.stage_config(current, release, SAMPLE)
    assert not (release / ".env").exists()


def test_check_precedes_backup_and_switch_and_rotation_is_explicit():
    assert "find /opt/takt" not in DEPLOY and "docker inspect -f '{{range .Config.Env}}" not in DEPLOY
    assert DEPLOY.index("check_configuration stage") < DEPLOY.index("scripts/takt-data.py backup")
    assert DEPLOY.index("check_space before-switch") < DEPLOY.index("check_configuration check")
    assert DEPLOY.index("check_configuration check") < DEPLOY.index("up -d --no-build")
    assert "if (-not $ApplyRetention) { $SkipRetention = $true }" in DEPLOY
    assert "$SkipRetention -and $ApplyRetention" in DEPLOY
    shell = DEPLOY.split("$remoteScript = @'\n", 1)[1].split("\n'@", 1)[0]
    subprocess.run(["bash", "-n"], input=shell, text=True, check=True)


def test_stale_configuration_cannot_add_an_unconfigured_admin():
    values = {key: value for key, value in SAMPLE.items() if key != "TAKT_ADMIN_IDS"}
    with pytest.raises(ValueError):
        config.matches(values, resolved(SAMPLE))
