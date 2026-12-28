"""Standalone PowerShell VPS handoff, isolated host checks and synthetic receipts."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import vps_snapshot_once as once

TICKET = dict(schema=47, planned=dict(full=3,split=1,database=2), pending_full=2,unknown=1,
              resume=False,can_compact=True, upload_count=18,sha256='a'*64,
              created_at='2026-12-27T21:42:08+00:00',removed=0,restored=False,plan='e'*64)
HOST = '192.0.2.5'


@pytest.mark.parametrize('change', [
    dict(schema=48),dict(planned={'unknown':3}),dict(unknown=-1),dict(resume=True),dict(removed=2),
    dict(can_compact=False),dict(restored=True),dict(pending_full=3),dict(plan='f'*63),
    dict(upload_count=True),dict(created_at='2026-12-27'),dict(sha256="x')\ncommand"),
])
def test_no_new_or_malformed_authorization(change):
    with pytest.raises(ValueError):
        once.build({**TICKET,**change},HOST)


def test_exact_private_payload():
    with pytest.raises(ValueError):
        once.build(TICKET,"192.0.2.5; unexpected")
    binary=once.build(TICKET,HOST)
    assert binary==once.build({**TICKET,'operator_note':'unrelated'},HOST)
    assert binary.startswith(b'\xef\xbb\xbf')
    text=binary.decode('utf-8-sig').replace('\r\n','\n')
    assert 'unrelated' not in text and text.count('root@')==1 and '28.12.2026 20:42:08' in text
    source=text.split("$payload = @'\n",1)[1].split("\n'@",1)[0]
    assert source==once.host_program(TICKET).rstrip('\n')
    assert hashlib.sha256(source.encode('ascii')).hexdigest() in text
    assert 'def notify(' not in source and 'TAKT_ALERT_WEBHOOK_URL' not in source
    assert 'def inspect_releases(' in source and 'def record_transition(' not in source
    assert 'StrictHostKeyChecking=yes' in text and '-T -a -x' in text
    assert 'Invoke-Expression' not in text and 'Set-ExecutionPolicy' not in text


def test_host_uses_distinct_postcheck_after_approval():
    env={'__name__':'test'}
    exec(once.host_program(TICKET),env)
    calls=[]
    def launch(args, *, expected_id):
        calls.append((args,expected_id))
        return 0
    env.update(container_id=lambda:'f'*64, launch=launch, measure=lambda stage: {'space_low'}, history=lambda:None)
    assert env['once']('apply')==3
    assert calls==[(['apply',TICKET['plan']],'f'*64)]
    calls.clear()
    env['measure']=lambda stage:{'key_unsafe'}
    assert env['once']('apply')==2 and not calls
    ids=iter(['a'*64,'b'*64])
    env.update(measure=lambda stage:set(), container_id=lambda:next(ids))
    assert env['once']('apply')==2 and not calls
    with pytest.raises(ValueError):
        env['once']('prepare')


@pytest.mark.skipif(sys.platform != 'linux' or not shutil.which('pwsh'), reason='PowerShell Linux stand-in')
def test_powershell_with_ssh_standin(tmp_path):
    # No real SSH can be resolved. This executable only compares bytes and argv.
    interpreter=shutil.which('pwsh')
    source=once.host_program(TICKET).rstrip('\n')
    program=tmp_path/'Takt Test.ps1'
    program.write_bytes(once.build(TICKET,HOST))
    downloads=tmp_path/'Downloads'
    downloads.mkdir()
    shim=tmp_path/'ssh.exe'
    shim.write_text('#!'+str(Path(sys.executable).resolve())+'\n'+r'''
import hashlib,json,os,sys
from pathlib import Path
sent=sys.stdin.buffer.read().replace(b'\r\n',b'\n').rstrip(b'\n')
assert hashlib.sha256(sent).hexdigest()==os.environ["EXPECTED"]
assert sys.argv[1:]==['-T','-a','-x','-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=15',
                      '-o','ServerAliveCountMax=6','root@192.0.2.5','python3 -IB - '+os.environ['ACTION']]
Path(os.environ['HOME'],'invoked').write_text('yes')
if os.environ['ACTION']=='check':
    print('OK check')
    raise SystemExit(0)
mode=os.environ['REPLY']
if mode=='busy':
    print('{"blocked":"backup_busy","type":"InvalidBackup"}')
    raise SystemExit(1)
if mode=='blocked':
    print('{"blocked":"plan_changed"}')
    raise SystemExit(1)
if mode!='missing':
    print(json.dumps(dict(schema=47, restored=True, kept=1, removed=6, upload_count=18, sha256='f'*64)))
print('OK apply')
if mode=='low':
    print('CHECK capacity_before_release')
    raise SystemExit(3)
print('OK complete')
''')
    shim.chmod(0o700)
    def run(action,reply='normal'):
        env=dict(os.environ,HOME=str(tmp_path),PATH=str(tmp_path)+':/usr/bin:/bin',ACTION=action,REPLY=reply,
                 POWERSHELL_TELEMETRY_OPTOUT='1', POWERSHELL_UPDATECHECK='Off',
                 EXPECTED=hashlib.sha256(source.encode('ascii')).hexdigest())
        assert shutil.which('ssh.exe', path=env['PATH'])==str(shim)
        return subprocess.run([interpreter,'-NoProfile','-NonInteractive','-File',str(program)] +
                              (['-Apply'] if action=='apply' else []),env=env,cwd=tmp_path,
                              timeout=30,text=True,capture_output=True)
    assert run('check').returncode==0 and not any(downloads.iterdir())
    busy=run('apply','busy')
    assert busy.returncode and 'другой процесс' in busy.stderr and not any(downloads.iterdir())
    for mode in ('blocked','missing'):
        assert run('apply',mode).returncode and not any(downloads.iterdir())
    confirmed=run('apply')
    assert confirmed.returncode==0 and 'ZIP SHA256 '+('f'*64) in confirmed.stdout
    receipt,=downloads.glob('*.sha256')
    assert receipt.read_text().strip()=='f'*64
    low=run('apply','low')
    assert low.returncode!=0 and 'ZIP SHA256' in low.stdout
    receipt.write_text('prior receipt')
    mismatch=run('apply')
    assert mismatch.returncode!=0 and receipt.read_text()=='prior receipt'
    assert 'Копия проверена' not in mismatch.stdout
    marker=tmp_path/'invoked'
    marker.write_text('not invoked')
    program.write_bytes(program.read_bytes().replace(b'PROBE = ',b'XXXXXX= '))
    assert run('apply').returncode and marker.read_text()=='not invoked'

@pytest.mark.skipif(os.name!='posix' or not shutil.which('bash'), reason='macOS Bash launcher')
def test_mac_terminal_uses_exact_same_plan_and_never_replaces_a_prior_checksum(tmp_path):
    shell=shutil.which('bash')
    downloads=tmp_path/'Downloads'
    downloads.mkdir()
    program=downloads/'Takt-Backup210 (1).sh'
    program.write_bytes(once.build_mac(TICKET,HOST))
    sent=once.host_program(TICKET).rstrip('\n')
    shim=tmp_path/'ssh'
    shim.write_text('#!'+str(Path(sys.executable).resolve())+'\n'+r'''
import hashlib,json,os,sys
content=sys.stdin.buffer.read().rstrip(b'\n')
assert hashlib.sha256(content).hexdigest()==os.environ["EXPECTED"]
assert sys.argv[1:]==['-T','-a','-x','-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=15',
                      '-o','ServerAliveCountMax=6','root@192.0.2.5','python3 -IB - '+os.environ['ACTION']]
if os.environ['ACTION']=='check':
    print('OK check')
    raise SystemExit(0)
mode=os.environ['REPLY']
if mode=='busy':
    print('{"blocked":"backup_busy","type":"InvalidBackup"}')
    raise SystemExit(1)
if mode=='blocked':
    print('{"blocked":"plan_changed"}')
    raise SystemExit(1)
if mode!='missing':
    print(json.dumps(dict(schema=47,restored=True,kept=1,removed=6,upload_count=18,sha256='f'*64),separators=(',',':')))
print('OK apply')
if mode=='low': raise SystemExit(3)
print('OK complete')
''')
    shim.chmod(0o700)
    def run(*args,reply='normal'):
        env=dict(HOME=str(tmp_path),PATH=str(tmp_path)+':/usr/bin:/bin',
                 ACTION='apply' if args else 'check',REPLY=reply,EXPECTED=hashlib.sha256(sent.encode()).hexdigest())
        assert shutil.which('ssh',path=env['PATH'])==str(shim)
        return subprocess.run([shell,str(program),*args],env=env,cwd=tmp_path,timeout=15,text=True,capture_output=True)
    assert run().returncode==0 and not list(downloads.glob('*.sha256'))
    assert run('--apply','unexpected').returncode==2
    busy=run('--apply',reply='busy')
    assert busy.returncode and 'другой процесс' in busy.stderr and not list(downloads.glob('*.sha256'))
    for mode in ('blocked','missing'):
        assert run('--apply',reply=mode).returncode and not list(downloads.glob('*.sha256'))
    assert run('--apply').returncode==0
    receipt,=downloads.glob('*.sha256')
    assert receipt.read_text().strip()=='f'*64 and receipt.stat().st_mode & 0o077==0
    assert run('--apply',reply='low').returncode==3
    receipt.write_text('old')
    assert run('--apply').returncode and receipt.read_text()=='old'
