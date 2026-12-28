"""Synthetic, private copies only. No Docker, production data or console credentials."""
from contextlib import closing
from types import SimpleNamespace
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import zipfile

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import restore_drill
import takt_backup as backup
import vps_snapshot as rotation

pytestmark = pytest.mark.skipif(os.name != "posix", reason="Linux container tooling")


def write_db(path, schema):
    with closing(sqlite3.connect(path)) as db:
        db.executescript(f"""
            PRAGMA user_version={schema};
            CREATE TABLE attachments(storage_key TEXT, size INTEGER);
            INSERT INTO attachments VALUES ('old',3),('new',3),('old',3);
            CREATE TABLE profile_avatars(storage_key TEXT);
            INSERT INTO profile_avatars VALUES ('ava');
            CREATE TABLE messages(body TEXT);
            INSERT INTO messages VALUES ('private text {schema}');
            CREATE TABLE users(id INTEGER);
            CREATE TABLE app_sessions(id INTEGER);
        """)
    path.chmod(0o600)


def archive(name, db, *, parent=None, stamp=None):
    files={'uploads/old':b'old','uploads/new':b'was','uploads/profile-avatars/ava':b'ava'}
    restore_drill.fixture_zip(name, db, files, parent=parent)
    if stamp:
        os.utime(name, (stamp, stamp))
    return name


@pytest.fixture
def store(tmp_path, monkeypatch):
    data = tmp_path/'data'
    (data/'uploads/profile-avatars').mkdir(parents=True)
    (data/'uploads/old').write_bytes(b'old')
    (data/'uploads/new').write_bytes(b'new')
    (data/'uploads/profile-avatars/ava').write_bytes(b'v47')
    (data/'uploads/extra').write_bytes(b'media')
    (data/'settings.key').write_bytes(b'never in backup')
    write_db(data/'takt.sqlite3',47)
    with closing(sqlite3.connect(data/'takt.sqlite3')) as db, db:
        db.execute("INSERT INTO attachments VALUES ('extra',5)")
    folder=data/'backups'
    folder.mkdir(mode=0o700)
    db=folder/'pre-migration-v45-to-v47-20261226T122151Z-abcd9988.sqlite3'
    write_db(db,45)
    for i in range(3):
        base=archive(folder/f'pre-deploy-abcdef{i}-release-9zuo9_Se-2026122{i}T031222Z.takt-backup.zip',
                     db, stamp=1700000000+i)
    point=archive(folder/'pre-deploy-49407c6-release-eouscoxw-20261226T122145Z.takt-backup.parts',
                  db,parent=base)
    (point/'parent.zip').unlink()
    os.link(base,point/'parent.zip')
    (folder/'operator-note').write_bytes(b'private operator notes')
    # Mirror a constrained volume. Each of two standalone old archives is 6 GiB.
    monkeypatch.setattr(rotation,'available',lambda root:
        (1719+6144*(3-len(list(folder.glob('*.takt-backup.zip')))))*1024**2)
    monkeypatch.setattr(rotation,'free_after',lambda state,names: len(names)*6144*1024**2)
    monkeypatch.setattr(rotation,'capacity',lambda report,state,items:(12000*1024**2,0))
    monkeypatch.setattr(backup.shutil,'disk_usage',lambda root:SimpleNamespace(free=rotation.available(root)))
    return data


def untouched(root):
    return {p.relative_to(root):hashlib.sha256(p.read_bytes()).hexdigest()
            for p in root.rglob('*') if p.is_file() and
            ('backups' not in p.parts or p.name=='operator-note')}


def tree(root):
    return {p.relative_to(root):(p.stat().st_ino,p.stat().st_size,p.stat().st_mtime_ns)
            for p in root.rglob('*') if p.is_file()}


def test_competing_launch_reports_busy_without_modifying_any_file(store):
    before = tree(store)
    with rotation.locked(store / 'backups'):
        with pytest.raises(backup.InvalidBackup, match='^backup_busy$'):
            rotation.run(store, 'prepare')
    assert tree(store) == before
    assert rotation.run(store, 'prepare')['removed'] == 0


@pytest.mark.parametrize('zip64',[False,True])
def test_single_snapshot_is_independent_and_restores_everything(store,tmp_path,monkeypatch,zip64):
    if zip64:
        # Force large-file records without consuming multiple GiB in CI.
        monkeypatch.setattr(zipfile,'ZIP64_LIMIT',512)
    before=untouched(store)
    folder=store/'backups'
    old=tree(folder)
    status=rotation.run(store,'prepare')
    assert status['removed']==0 and status['planned']['split']==1
    assert status['planned']['full']==3 and status['planned']['database']==1
    assert status['pending_full']==2
    assert status['upload_count']==4
    assert all(tree(folder)[k]==v for k,v in old.items())
    again=rotation.run(store,'prepare')
    assert again['plan']==status['plan']
    result=rotation.run(store,'apply',status['plan'])
    assert result['removed']==5 and result['restored'] is True
    assert untouched(store)==before
    kept,=folder.glob('*.takt-backup.zip')
    assert set(folder.iterdir())=={kept,folder/'operator-note'}
    assert kept.stat().st_nlink==1 and kept.stat().st_mode & 0o077==0
    # The ordinary CLI has stricter Unix file-type checks than inspect_backup.
    # Exercise a real restore into a second, entirely empty store.
    cli=tmp_path/'standard-restore'
    cli.mkdir()
    standard=backup.tm.verify_backup(kept)
    assert standard['database_user_version']==47 and standard['upload_count']==4
    proof=backup.tm.restore_backup(kept,cli/'takt.sqlite3',cli/'uploads',confirm_app_stopped=True)
    assert proof['pre_restore_backup'] is None
    verified=backup.inspect_backup(kept,scratch=tmp_path,expected=result['sha256'],restore=True)
    assert verified['database_user_version']==47
    restored=Path(verified['recovered'])
    for name in (store/'uploads').rglob('*'):
        if name.is_file():
            assert (restored/name.relative_to(store)).read_bytes()==name.read_bytes()
            assert (cli/name.relative_to(store)).read_bytes()==name.read_bytes()
    assert (cli/'takt.sqlite3').read_bytes()==(restored/'takt.sqlite3').read_bytes()
    with closing(sqlite3.connect(restored/'takt.sqlite3')) as db:
        assert db.execute('SELECT body FROM messages').fetchone()==('private text 47',)
    with zipfile.ZipFile(kept) as z:
        assert len(z.namelist())==6
        assert all('key' not in item for item in z.namelist())
        assert all(item.external_attr >> 16 == 0o100600 for item in z.infolist())
        if zip64:
            assert z.getinfo('database.sqlite3').extract_version >= 45
    assert 'private' not in json.dumps([status,result])
    with pytest.raises(backup.InvalidBackup):
        rotation.run(store,'apply',status['plan'])
    assert kept.exists()


@pytest.mark.parametrize('change', ['bad_token','source_replaced','new_backup','active_changed',
                                    'corrupt_delta','backup_symlink','extra_link','space','foreign_file'])
def test_plan_cannot_remove_anything_after_a_change(store,change,tmp_path,monkeypatch):
    folder=store/'backups'
    token=rotation.run(store,'prepare')['plan']
    first=sorted(folder.glob('*.takt-backup.zip'))[0]
    live=store/'takt.sqlite3'
    if change=='bad_token': token='0'*64
    if change=='source_replaced':
        body=first.read_bytes()
        first.rename(tmp_path/'other')
        first.write_bytes(body)
    if change=='new_backup':
        archive(folder/'pre-deploy-1111111-20261227T120000Z.takt-backup.zip',live)
    if change=='active_changed':
        with closing(sqlite3.connect(live)) as db:
            db.execute('PRAGMA user_version=48')
    if change=='corrupt_delta':
        point=next(folder.glob('bridge-*.takt-backup.parts'))
        with (point/'delta.bin').open('ab') as file: file.write(b'x')
    if change=='backup_symlink':
        first.rename(tmp_path/'other')
        first.symlink_to(tmp_path/'other')
    if change=='extra_link': os.link(first,tmp_path/'outside')
    if change=='space': monkeypatch.setattr(rotation,'available',lambda root: 24*1024**2)
    if change=='foreign_file':
        (next(folder.glob('pre-deploy-*.parts'))/'keep.key').write_bytes(b'key')
    previous=tree(store)
    with pytest.raises(backup.InvalidBackup):
        rotation.run(store,'apply',token)
    assert tree(store)==previous


def test_stopped_compaction_retains_a_verified_standalone_source_and_can_retry(store,tmp_path,monkeypatch):
    folder=store/'backups'
    before=untouched(store)
    token=rotation.run(store,'prepare')['plan']
    with monkeypatch.context() as patch:
        def stop(*args,**kwargs):
            raise OSError('synthetic cancellation')
        patch.setattr(rotation,'compact',stop)
        with pytest.raises(OSError):
            rotation.run(store,'apply',token)
    assert untouched(store)==before
    bridge,=folder.glob('bridge-*.takt-backup.parts')
    assert backup.inspect_backup(bridge,scratch=tmp_path)['database_user_version']==47
    assert next(folder.glob('pre-deploy-*.parts')).is_dir()
    assert len(list(folder.glob('*.takt-backup.zip')))==1
    new=rotation.run(store,'prepare')
    assert new['plan']!=token
    result=rotation.run(store,'apply',new['plan'])
    assert result['restored'] and result['removed']==3
    assert untouched(store)==before


@pytest.mark.parametrize('failure', ['trial', 'after_write', 'linked', 'first_part', 'last_part', 'published'])
def test_recovery_after_a_real_interruption_preserves_a_complete_snapshot(store,tmp_path,monkeypatch,failure):
    folder=store/'backups'
    before=untouched(store)
    plan=rotation.run(store,'prepare')
    token=plan['plan']
    with monkeypatch.context() as patch:
        if failure in ('trial','after_write'):
            real=rotation.write_restored
            def save(*args):
                if failure=='after_write':
                    real(*args)
                raise InterruptedError()
            patch.setattr(rotation,'write_restored',save)
        else:
            real=Path.unlink
            def interrupt(path,*args,**kwargs):
                target={'linked':'archive.partial','first_part':'delta.bin','last_part':'parent.zip',
                        'published':'prepared.json'}[failure]
                if path.name == target:
                    if failure in ('first_part','last_part'):
                        real(path,*args,**kwargs)
                    raise InterruptedError()
                return real(path,*args,**kwargs)
            patch.setattr(Path,'unlink',interrupt)
        with pytest.raises(InterruptedError):
            rotation.run(store,'apply',token)
    assert untouched(store)==before
    current=next(folder.glob('takt-single-*.zip'),None) or next(folder.glob('bridge-v47-*.parts'))
    assert backup.inspect_backup(current,scratch=tmp_path)['database_user_version']==47
    repeated=rotation.run(store,'prepare')
    assert repeated['resume'] and repeated['removed']==0 and repeated['can_compact']
    status=rotation.run(store,'apply',repeated['plan'])
    assert status['kept']==1 and status['restored']
    assert untouched(store)==before
    point,=folder.glob('takt-single-*.zip')
    assert set(folder.iterdir())=={point,folder/'operator-note'}
    assert backup.inspect_backup(point,scratch=tmp_path,expected=status['sha256'])['upload_count']==4


@pytest.mark.parametrize('replace',['database','uploads','bridge_source_proof'])
def test_unchanged_schema_does_not_authorize_a_different_store(store,tmp_path,replace):
    folder=store/'backups'
    plan=rotation.run(store,'prepare')
    if replace=='database':
        (store/'takt.sqlite3').rename(tmp_path/'saved.db')
        write_db(store/'takt.sqlite3',47)
    elif replace=='uploads':
        (store/'uploads').rename(tmp_path/'uploads')
        (store/'uploads').mkdir()
    else:
        file=folder/rotation.JOURNAL/'prepared.json'
        record=json.loads(file.read_bytes())
        record['pin']='0'*64
        file.write_text(json.dumps(record))
    before=tree(store)
    for args in [('prepare',), ('apply',plan['plan'])]:
        with pytest.raises(backup.InvalidBackup):
            rotation.run(store,*args)
    assert tree(store)==before


def test_with_room_no_old_point_is_removed_before_a_full_trial_restore(store,monkeypatch):
    before=tree(store/'backups')
    monkeypatch.setattr(rotation,'available',lambda root:30*1024**3)
    plan=rotation.run(store,'prepare')
    assert plan['pending_full']==0
    prior=rotation.compact
    def compact(*args):
        assert before.items() <= tree(store/'backups').items()
        return prior(*args)
    monkeypatch.setattr(rotation,'compact',compact)
    assert rotation.run(store,'apply',plan['plan'])['kept']==1


def test_invalid_or_foreign_artifact_is_held_before_bridge_creation(store):
    folder=store/'backups'
    (folder/'manual-client-export.takt-backup.zip').write_bytes(b'my file')
    before=tree(store)
    with pytest.raises(backup.InvalidBackup,match='unrecognized_archive'):
        rotation.run(store,'prepare')
    assert tree(store)==before


def local_container(code,store,monkeypatch):
    """Use the actual two stdin programs. Local fixtures replace Docker and /data."""
    import subprocess
    outer={'__name__':'host_test'}
    exec(compile(code,'<test-host>','exec'),outer)
    cid='1'*64
    trace=[]
    def docker(args,**options):
        assert args[:4]==['docker','-H','unix:///var/run/docker.sock','inspect']
        return cid+'\nhealthy\ntakt\nV\n'
    invoke=subprocess.run
    def execute(command,**options):
        assert command[3:12]==['exec','-i','--user','10001:10001',cid,'python','-IB','-',command[11]]
        assert options['input']==outer['PROGRAM'].encode('ascii')
        setup=("""
import os,sys,builtins,io
from pathlib import Path
root=Path(sys.argv[1])
del sys.argv[1]
os.getuid=lambda:10001
os.getgid=lambda:10001
realopen=builtins.open
def local_open(name,*args,**kwargs):
    if name == '/proc/self/mountinfo': return io.BytesIO(b'5 3 8:1 / /data rw - ext4 /dev/x rw\\n')
    return realopen(name,*args,**kwargs)
builtins.open=local_open
os.environ.update(TAKT_DATABASE='/data/takt.sqlite3',TAKT_UPLOAD_FOLDER='/data/uploads',TAKT_BACKUP_FOLDER='/data/backups')
""")
        # Redirect just the root and the measured capacity of the toy fixture.
        inner=options['input'].decode('ascii').replace("root = Path('/data')","root = Path(root_path)").replace(
            "rotation.status = status",
            "rotation.available = lambda root: 30*1024**3\n    b.shutil.disk_usage = lambda p: types.SimpleNamespace(free=30*1024**3)\n    rotation.status = status")
        result=invoke([sys.executable,'-IB','-',str(store),*command[11:]],input=(setup+'\nroot_path=root\n'+inner).encode(),
                      capture_output=True,timeout=15)
        trace.append(result.stdout.decode())
        assert not result.stderr and result.returncode ==0, (result.stdout,result.stderr)
        return result
    monkeypatch.setattr(subprocess,'check_output',docker)
    monkeypatch.setattr(subprocess,'run',execute)
    return outer,trace,cid


def test_packed_host_and_isolated_container_launch(store,monkeypatch):
    import subprocess
    import vps_snapshot_kit as kit
    code=kit.program()
    assert code.isascii() and code==kit.program()
    outer,trace,cid=local_container(code,store,monkeypatch)
    assert outer['launch'](['prepare'])==0
    prepared=json.loads(trace[-1].splitlines()[-1])
    assert prepared['removed']==0 and prepared['plan']
    assert outer['launch'](['apply',prepared['plan']])==0
    final=json.loads(trace[-1].splitlines()[-1])
    assert final['kept']==1 and final['restored']
    assert str(store) not in ''.join(trace) and 'private text' not in ''.join(trace)
    for args in ([],['apply'],['apply','x'*64],['apply','0'*64,'extra'],['--other']):
        with pytest.raises(ValueError):
            outer['launch'](args)
    monkeypatch.setattr(subprocess,'check_output',lambda *a,**kw:cid+'\nunhealthy\ntakt\nV\n')
    with pytest.raises(ValueError):
        outer['launch'](['prepare'])
    assert len(trace)==2


def test_single_kit_checks_applies_and_rechecks_same_store(store,monkeypatch,capsys):
    import vps_snapshot_once as once
    monkeypatch.setattr(rotation,'available',lambda root:30*1024**3)
    with closing(sqlite3.connect(store/'takt.sqlite3')) as db, db:
        db.execute('CREATE TABLE realtime_events(id INTEGER)')
    (store/'takt.breach-key').write_bytes(b'K'*32)
    (store/'takt.breach-key').chmod(0o600)
    approval=rotation.run(store,'prepare')
    code=once.host_program(approval)
    outer,trace,_=local_container(code,store,monkeypatch)
    # Only substitute the Docker mount discovery and the tiny fixture's free
    # space. The real schema check, monitor key metadata and probe run twice.
    outer['PROBE'] += f"""
def roots():
    return (Path({str(store)!r}),)*4
class FS:
    def __getattr__(self,key): return getattr(__import__('os'),key)
    def statvfs(self,path):
        return SimpleNamespace(f_flag=0,f_bavail=31*2**20,f_frsize=1024)
os=FS()
"""
    before=tree(store)
    assert outer['once']('check')==0
    assert tree(store)==before and '"plan"' not in trace[-1]
    assert outer['once']('apply')==0
    final=json.loads(trace[-1].splitlines()[-1])
    assert final['kept']==1 and final['restored'] and final['removed']==5
    remaining=tree(store)
    assert outer['once']('apply')==0
    assert json.loads(trace[-1].splitlines()[-1])['already_kept']
    assert tree(store)==remaining
    output=capsys.readouterr().out
    assert 'OK check' in output and output.count('OK complete')==2
    assert output.count('"before"')==3 and output.count('"after"')==2
    assert output.count('"rollback"')==3
    assert str(store) not in output and 'K'*32 not in output
    assert approval['plan'] not in output and 'private text' not in ''.join(trace)
    (store/'takt.breach-key').chmod(0o644)
    assert outer['once']('apply')==2 and len(trace)==3
    assert 'key_unsafe' in capsys.readouterr().out



def test_47_host_daily_two_releases_shared_parent_and_two_schema_copies(store,tmp_path):
    folder=store/'backups'
    names=['daily-20261219T214417Z-35b8996a.takt-backup.zip',
           'pre-deploy-72bdb2e-release-ea5a8ffc-20261220T160145Z.takt-backup.zip',
           'pre-deploy-f3cdfc7-release-0whhc4jk-20261220T173530Z.takt-backup.zip']
    for source,name in zip(sorted(folder.glob('*.takt-backup.zip')),names):
        source.rename(folder/name)
    assert (folder/names[2]).stat().st_nlink==2
    write_db(folder/'pre-migration-v44-to-v45-20261220T160400Z-5878cfc0.sqlite3',44)
    (folder/'pre-migration-v45-to-v47-20261226T122151Z-abcd9988.sqlite3').rename(
        folder/'pre-migration-v45-to-v47-20261226T122357Z-a47da16d.sqlite3')
    before=tree(folder)
    preview=rotation.run(store,'prepare')
    assert preview['planned']==dict(full=3,split=1,database=2)
    assert preview['pending_full']==2 and preview['can_compact']
    assert (folder/names[2]).stat().st_nlink==3
    assert before.items()<=tree(folder).items()
    result=rotation.run(store,'apply',preview['plan'])
    assert result['kept']==1 and result['removed']==6
    assert result['restored'] and result['upload_count']==4
    kept,=folder.glob('*.takt-backup.zip')
    assert backup.inspect_backup(kept,scratch=tmp_path,expected=result['sha256'])['database_user_version']==47
    again=rotation.run(store,'prepare')
    assert again['kept']==1 and again['removed']==0 and again['sha256']==result['sha256']


def test_standard_verifier_failure_keeps_both_linked_recovery_points(store,monkeypatch):
    folder=store/'backups'
    before=untouched(store)
    plan=rotation.run(store,'prepare')
    old=next(folder.glob('pre-deploy-*.parts'))
    fresh=next(folder.glob('bridge-*.parts'))
    def stop(path,*,scratch):
        assert path.name=='archive.partial' and scratch==folder
        raise backup.tm.MaintenanceError('unsupported')
    with monkeypatch.context() as patch:
        patch.setattr(backup.tm,'verify_backup',stop)
        with pytest.raises(backup.InvalidBackup,match='standard_restore_incompatible'):
            rotation.run(store,'apply',plan['plan'])
    assert untouched(store)==before
    assert (old/'parent.zip').samefile(fresh/'parent.zip')
    assert not list(folder.glob('takt-single-*.zip'))
    assert rotation.run(store,'apply',plan['plan'])['kept']==1


def test_competing_snapshot_during_publication_preserves_older_points(store,monkeypatch):
    folder=store/'backups'
    plan=rotation.run(store,'prepare')
    old=next(folder.glob('pre-deploy-*.parts'))
    fresh=next(folder.glob('bridge-*.parts'))
    other=folder/'daily-20261227T231100Z-11f67a90.takt-backup.zip'
    def meanwhile(step):
        if step=='standalone_verified':
            archive(other,store/'takt.sqlite3')
    monkeypatch.setattr(rotation,'status',meanwhile)
    with pytest.raises(backup.InvalidBackup,match='store_changed'):
        rotation.run(store,'apply',plan['plan'])
    assert other.is_file() and (old/'parent.zip').samefile(fresh/'parent.zip')


@pytest.mark.parametrize('name',['daily-family.takt-backup.zip','daily-20261219T214417Z-manual.takt-backup.zip',
                                 'daily-20261219T214417Z-35b8996a-old.takt-backup.zip'])
def test_do_not_infer_irregular_archives_are_daily_points(store,name):
    assert not rotation.FULL.fullmatch(name)

@pytest.mark.parametrize('interruption', ['one','both','archive','final_check','publication','last_part'])
def test_one_command_resumes_only_the_original_decision(store,monkeypatch,interruption):
    folder=store/'backups'
    before=untouched(store)
    ticket=rotation.run(store,'prepare')
    def execute():
        return rotation.run(store,'apply',ticket['plan'],expected=ticket)
    with monkeypatch.context() as patch:
        unlink=Path.unlink
        def stop(path,*args,**kwargs):
            part=path.name
            removed=unlink(path,*args,**kwargs)
            if ((part.endswith('.zip') and path.parent==folder and
                 len(list(folder.glob('*.takt-backup.zip')))=={'one':2,'both':1}.get(interruption))
                or (interruption=='last_part' and part=='parent.zip')):
                raise InterruptedError()
            return removed
        patch.setattr(Path,'unlink',stop)
        def pause(step):
            if {'final_check':'checking_standard_restore','publication':'standalone_verified'}.get(interruption)==step:
                raise InterruptedError()
        patch.setattr(rotation,'status',pause)
        if interruption=='archive':
            write=rotation.write_restored
            def interrupt(*args):
                write(*args)
                raise InterruptedError()
            patch.setattr(rotation,'write_restored',interrupt)
        with pytest.raises(InterruptedError):
            execute()
    old=tree(folder)
    checked=rotation.run(store,'prepare',expected=ticket)
    assert checked['plan']==ticket['plan'] and checked['removed']==0
    assert tree(folder)==old and untouched(store)==before
    done=execute()
    assert done['restored'] and done['kept']==1 and done['removed']==5
    assert done['created_at']==ticket['created_at'] and done['sha256']!=ticket['sha256']
    assert untouched(store)==before and not (folder/rotation.JOURNAL).exists()
    kept=tree(folder)
    for action in ('prepare','apply'):
        again=rotation.run(store,action,ticket['plan'] if action=='apply' else None,expected=ticket)
        assert again['already_kept'] and again['removed']==0 and again['sha256']==done['sha256']
        assert kept==tree(folder)


@pytest.mark.parametrize('change', ['later','earlier','token','source','unknown','count','timestamp','foreign_migration'])
def test_one_command_refuses_other_tickets_or_insufficient_time(store,monkeypatch,change):
    folder=store/'backups'
    ticket=rotation.run(store,'prepare')
    if change in ('earlier','later'):
        now=rotation.time.time()
        offset={'earlier':-300,'later':86400-60}[change]
        monkeypatch.setattr(rotation.time,'time',lambda:now+offset)
    elif change=='token': ticket['plan']='1'*64
    elif change=='source': ticket['sha256']='1'*64
    elif change=='unknown': ticket['unknown']+=1
    elif change=='count': ticket['upload_count']+=1
    elif change=='foreign_migration':
        (folder/'operator-note').rename(folder/'pre-migration-v47-to-v48-20261227T215700Z-faedace0.sqlite3')
    else: ticket['created_at']='2026-12-01T00:00:00+00:00'
    before=tree(folder)
    with pytest.raises(backup.InvalidBackup):
        rotation.run(store,'apply',ticket['plan'],expected=ticket)
    assert tree(folder)==before


@pytest.mark.parametrize('change',['witness','new','other','unsafe_stage','outside_link'])
def test_one_command_resume_freezes_approved_sources(store,monkeypatch,change):
    folder=store/'backups'
    ticket=rotation.run(store,'prepare')
    def execute():
        return rotation.run(store,'apply',ticket['plan'],expected=ticket)
    with monkeypatch.context() as patch:
        def interrupt(step):
            if step=='trial_restore': raise InterruptedError()
        patch.setattr(rotation,'status',interrupt)
        with pytest.raises(InterruptedError):
            execute()
    journal=folder/rotation.JOURNAL
    if change=='witness':
        path=journal/'approved.json'
        obj=json.loads(path.read_bytes())
        obj['singles'].pop()
        path.write_text(json.dumps(obj))
    elif change=='new':
        archive(folder/'daily-20261227T215100Z-0101abcd.takt-backup.zip',store/'takt.sqlite3')
    elif change=='other':
        (folder/'something-else').write_bytes(b'not a backup')
    elif change=='unsafe_stage':
        (journal/'work').mkdir()
        (journal/'work'/'keep.user').write_bytes(b'do not touch')
    else:
        os.link(next(folder.glob('*.sqlite3')),store/'link.sqlite3')
    before=tree(folder)
    with pytest.raises(backup.InvalidBackup):
        execute()
    assert tree(folder)==before

def test_restore_previous_service_login_revocation_and_rollback(tmp_path,monkeypatch):
    import shutil
    import subprocess
    import backup_bridge
    if not shutil.which('git') or subprocess.run(
        ['git','-C',str(restore_drill.ROOT),'cat-file','-e',restore_drill.LAST_RELEASE+'^{commit}'],
        env=dict(os.environ,GIT_NO_LAZY_FETCH='1'),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL
    ).returncode:
        pytest.skip('needs the pinned previous release in Git history')
    # Only the apparent free space is simulated. The SQLite databases, legacy
    # server, API, restoration, session revocation, migration and files are real.
    def available(path):
        if isinstance(path,int):
            assert os.fstat(path).st_dev==tmp_path.stat().st_dev
        else:
            assert Path(path).resolve().is_relative_to(tmp_path)
        return 5 * 1024**3
    monkeypatch.setattr(rotation,'available',available)
    monkeypatch.setattr(backup_bridge,'_free',available)
    monkeypatch.setattr(backup.shutil,'disk_usage',lambda path:SimpleNamespace(free=available(path)))
    report=restore_drill.drill(tmp_path,current=True)
    assert report['synthetic'] and report['migration_snapshots']==1
    assert [test['schema'] for test in report['starts']]==[47,48,48]
    assert report['rollback']['schema']==47
    assert all(test['denied_after_restart'] for test in report['starts'][1:])
    for test in [*report['starts'],report['rollback']]:
        assert test['login'] and test['revoked'] and test['restored_sessions']==2
        assert test['history']==3 and test['verified_attachments']==2
    assert '_cookie' not in json.dumps(report) and 'password' not in json.dumps(report)
