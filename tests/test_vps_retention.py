import importlib.util
import os
from pathlib import Path
import pytest
spec=importlib.util.spec_from_file_location('retention',Path(__file__).resolve().parents[1]/'scripts/vps-retention.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def fixture(tmp):
 data=tmp/'data';releases=tmp/'releases'
 for p in (data/'backups',data/'downloads',releases): p.mkdir(parents=True)
 return data,releases

def test_preserves_latest_and_weekly_monthly_backups(tmp_path):
 data,releases=fixture(tmp_path);now=100*m.DAY
 for age in (0,1,2,4,8,9,31,32):
  p=data/'backups'/f'{age}.takt-backup.zip';p.write_bytes(b'backup');os.utime(p,(now-age*m.DAY,now-age*m.DAY))
 removed={Path(r['path']).name for r in m.plan(data,releases,releases/'current',now=now)}
 assert removed=={'4.takt-backup.zip','9.takt-backup.zip','32.takt-backup.zip'}

def test_installer_pair_and_independent_platforms(tmp_path):
 data,releases=fixture(tmp_path)
 for version in (1,2,3):
  for suffix in ('windows-x64-setup.exe','windows-x64-setup.exe.sig','android-universal-release.apk'):
   p=data/'downloads'/f'Takt-0.8.{version}-{suffix}';p.write_bytes(b'file');os.utime(p,(0,0))
 p=data/'downloads'/'Takt-0.8.1-macos-arm64.dmg';p.write_bytes(b'mac');os.utime(p,(0,0))
 records=m.plan(data,releases,releases/'current',now=100*m.DAY)
 assert len(records)==3 and all('0.8.1-' in Path(r['path']).name and 'macos' not in Path(r['path']).name for r in records)

def test_keeps_active_mount_and_cached_release(tmp_path):
 data,releases=fixture(tmp_path)
 for i in range(7):
  p=releases/f'{i:07x}';p.mkdir();(p/'docker-compose.vps.yml').write_text('source');os.utime(p,(i,i))
 (releases/'0000001'/'target').mkdir();os.utime(releases/'0000001',(1,1))
 records=m.plan(data,releases,releases/'0000000',protected=[releases/'0000002'/'static'],now=100*m.DAY)
 assert [Path(r['path']).name for r in records]==['0000003']

def test_changed_target_prevents_deletion(tmp_path):
 data,releases=fixture(tmp_path)
 for i in range(4):
  p=data/'backups'/f'{i}.takt-backup.zip';p.write_bytes(b'old');os.utime(p,(i,i))
 records=m.plan(data,releases,releases/'current',now=5*m.DAY)
 Path(records[0]['path']).write_bytes(b'new content')
 with pytest.raises(RuntimeError,match='changed'): m.apply_plan(records,data,releases)
 assert len(list((data/'backups').iterdir()))==4

def test_apply_preserves_configuration_and_skips_unknown_files(tmp_path):
 data,releases=fixture(tmp_path)
 for i in range(4):
  p=releases/f'{i:07x}';p.mkdir();(p/'docker-compose.vps.yml').write_text('source');(p/'.env').write_text('secret configuration');os.utime(p,(i,i))
 records=m.plan(data,releases,releases/'0000003',now=10*m.DAY)
 m.apply_plan(records,data,releases)
 assert not (releases/'0000000').exists()
 assert next((tmp_path/'release-configs').iterdir()).read_text()=='secret configuration'


def test_split_backup_parent_is_never_an_old_backup_candidate(tmp_path):
    data, releases = fixture(tmp_path)
    folder = data / "backups"
    for index in range(5):
        path = folder / f"{index}.takt-backup.zip"
        path.write_bytes(b"synthetic")
        os.utime(path, (index, index))
    parts = folder / "split.takt-backup.parts"
    parts.mkdir()
    os.link(folder / "0.takt-backup.zip", parts / "parent.zip")
    candidates = m.plan(data, releases, releases / "current", now=100 * m.DAY)
    assert [Path(item["path"]).name for item in candidates] == ["1.takt-backup.zip"]


def test_cli_pins_predecessor_even_if_it_is_the_oldest(tmp_path,monkeypatch,capsys):
 import json,sys
 data,releases=fixture(tmp_path)
 for i in range(6):
  p=releases/f'{i:07x}';p.mkdir();(p/'docker-compose.vps.yml').write_text('source');os.utime(p,(i,i))
 monkeypatch.setattr(m.subprocess,'check_output',lambda *args,**kwargs:'')
 argv=['vps-retention.py','--data-root',str(data),'--release-root',str(releases),
       '--current-release',str(releases/'0000005'),'--previous-release',str(releases/'0000000')]
 monkeypatch.setattr(sys,'argv',argv)
 m.main()
 report=json.loads(capsys.readouterr().out)
 assert {Path(row['path']).name for row in report['items']}=={'0000001','0000002'}
 (releases/'0000000').rename(tmp_path/'moved')
 argv.extend(['--apply-plan',report['sha256']])
 with pytest.raises(SystemExit,match='Previous working'):
  m.main()
 assert (releases/'0000001').exists()
