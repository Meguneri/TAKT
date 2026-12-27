from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import patch
import pytest

SOURCE = (Path(__file__).resolve().parents[1] / 'scripts/deploy-vps.ps1').read_text(encoding='utf-8')
CHECK = SOURCE.split("<<'PY'\n", 1)[1].split('\nPY\n', 1)[0]

@pytest.mark.parametrize('stage,free_mib,passes', [
    ('before-backup', 1400, False), ('before-backup', 7000, True),
    ('before-switch', 100, False), ('before-switch', 800, True),
])
def test_capacity_uses_application_available_blocks(stage, free_mib, passes):
    stats = SimpleNamespace(f_bavail=free_mib*256, f_frsize=4096, f_bfree=99999999)
    with patch('os.statvfs', return_value=stats, create=True), patch('pathlib.Path.stat', return_value=SimpleNamespace(st_size=100*1024**2)), patch('pathlib.Path.rglob', return_value=[]), patch.object(sys, 'argv', ['check', stage]):
        if passes:
            exec(compile(CHECK, 'deployment-space-check', 'exec'), {})
        else:
            with pytest.raises(SystemExit, match='existing application remains running'):
                exec(compile(CHECK, 'deployment-space-check', 'exec'), {})

def test_capacity_checks_precede_backup_and_switch():
    assert SOURCE.index('check_space before-backup') < SOURCE.index('scripts/takt-data.py backup')
    assert SOURCE.index('docker-compose.vps.yml build') < SOURCE.index('check_space before-switch') < SOURCE.index('docker-compose.vps.yml up -d --no-build')


def test_server_archive_contains_every_docker_input_without_native_caches():
    import shlex
    root = Path(__file__).resolve().parents[1]
    paths = (root / 'scripts/vps-source-paths.txt').read_text().splitlines()
    for line in (root / 'Dockerfile').read_text().splitlines():
        if line.startswith('COPY '):
            for source in shlex.split(line)[1:-1]:
                assert source in paths, source
    assert all((root / p).exists() for p in paths)
    assert not {'src-tauri', 'node_modules', 'artifacts', '.build-temp', 'instance'} & set(paths)
    assert SOURCE.index('health" != healthy') < SOURCE.index('--apply-plan "$retention_sha"')


def test_deployment_can_preserve_all_historical_files_without_skipping_backup():
    assert '[switch]$SkipRetention' in SOURCE
    assert SOURCE.index('backup-verified') < SOURCE.index("if [ '__SKIP_RETENTION__' = '1' ]")
    skipped, retained = SOURCE.split("if [ '__SKIP_RETENTION__' = '1' ]; then", 1)[1].split('\nelse\n', 1)
    assert 'retention-skipped' in skipped and '--apply-plan' not in skipped
    assert '--apply-plan' in retained.split('\nfi\n', 1)[0]



def test_deploy_records_previous_only_after_health_and_protects_it_on_both_passes():
    assert SOURCE.index('--capture') < SOURCE.index('up -d --no-build')
    assert SOURCE.index('health" != healthy') < SOURCE.index('--record "$predecessor"')
    assert SOURCE.index('--record "$predecessor"') < SOURCE.index('ln -sfn')
    assert '--previous-release "$current"' in SOURCE
    assert SOURCE.count('"$'+'{protect[@]}"') == 2

