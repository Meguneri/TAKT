"""Resume the pinned 0.8.202 release on schema 45 with a measured disk budget."""
import hashlib
import json
import os
import runpy
import sys
from pathlib import Path

ZIP = 'Takt202-Release.zip'
SHA = '041fa5b856a9583e741100029b2e096af20df7e3ccc4d8577330156921cf0fad'
APK = '1666dff4736cab14c14a4d00befb060d09c0a65f8c010740f77ee247fc9b3ec6'
SPACE = r"""
import os,sys,json,sqlite3
from pathlib import Path
root=Path('/data')
g=1024**3
stage=sys.argv[1]
if stage not in ('build','backup','switch'):
    raise ValueError('unknown phase')
for path in [root/'takt.sqlite3',root/'backups',root/'uploads']:
    if path.resolve(strict=True)!=path or path.stat().st_dev!=root.stat().st_dev:
        raise RuntimeError('Unexpected volume layout')
database=root/'takt.sqlite3'
with sqlite3.connect(database.as_uri()+'?mode=ro',uri=True,timeout=10) as conn:
    if conn.execute('pragma user_version').fetchone()[0]!=45:
        raise RuntimeError('Schema changed')
    db=max(database.stat().st_size,conn.execute('pragma page_count').fetchone()[0]*conn.execute('pragma page_size').fetchone()[0])
conn.close()
if db<=0 or not (root/'uploads').is_dir() or not (root/'backups').is_dir():
    raise RuntimeError('Missing input')
# Application headroom, concurrent writes and temporary files. No migration in 202.
reserve=2*g+g//2
peak=reserve+2*db
raw=overhead=0
if stage!='switch':
    def fail(error): raise error
    for parent,dirs,files in os.walk(root/'uploads',onerror=fail):
        for name in dirs+files:
            f=Path(parent)/name
            if f.is_symlink(): raise RuntimeError('Link in uploads')
        for name in files:
            f=Path(parent)/name
            if not f.is_file(): raise RuntimeError('Unexpected upload')
            raw+=f.stat().st_size
            overhead+=2048+12*len(os.fsencode(f))
    # Snapshot, uncompressed DB in ZIP, verification copy, ZIP & manifest overhead.
    peak+=db+raw+overhead+(db+raw)//100+16*1024**2
    if stage=='build': peak+=192*1024**2
v=os.statvfs(root)
free=v.f_bavail*v.f_frsize
limit=free-reserve-2*db
print(json.dumps([free,peak,limit,raw,db]))
print(int(free>peak))
"""

def install(app):
    """Keep the archive's lock, signing, backup, validation and rollback logic."""
    orig=app['in_app']
    original_run=app['run']
    count=0
    limit=None
    def inside(source,*args,**kw):
        nonlocal count,limit
        if source!=app['SPACE']:
            return orig(source,*args,**kw)
        phase=args[0]
        if phase=='backup':
            count+=1
            if count==1:
                phase='build'
                import shutil
                for d in ('/opt/takt/releases','/var/lib/docker'):
                    if os.path.isdir(d) and shutil.disk_usage(d).free<3*1024**3:
                        raise RuntimeError('Low space on the host filesystem')
        stats,ok=orig(SPACE,phase,timeout=300).splitlines()
        free,peak,maxfile,raw,db=json.loads(stats)
        print('%s: free %.2f GiB, required %.2f GiB, DB snapshot %.2f GiB' %
              (phase,free/2**30,peak/2**30,db/2**30),flush=True)
        if ok!='1' or free<=peak:
            raise RuntimeError('Stopped before '+phase+': insufficient space')
        if phase=='backup': limit=maxfile
        return '1'
    def run(*cmd,**kw):
        if cmd[:6]==('docker','exec','takt-messenger','python','scripts/takt-data.py','backup'):
            if not limit or limit<=0 or count!=2:
                raise RuntimeError('Missing disk budget')
            # Keep both SQLite temporaries on the same checked volume. Cap the ZIP.
            code=("import os,resource,runpy,sys;os.environ['TMPDIR']='/data/backups';"
                  "resource.setrlimit(resource.RLIMIT_FSIZE,(%d,%d));"
                  "sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')")%(limit,limit)
            cmd=(*cmd[:4],'-c',code,*cmd[4:])
        return original_run(*cmd,**kw)
    app['in_app']=inside
    app['run']=run

def main():
    if sys.argv[1:]!=['--publish'] or os.geteuid()!=0 or Path.cwd()!=Path('/root'):
        sys.exit('Run from /root with --publish')
    p=Path(ZIP)
    if p.is_symlink() or not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest()!=SHA:
        sys.exit('Wrong release archive')
    entry=runpy.run_path(ZIP)['main']
    app=entry.__globals__
    if app['VERSION']!='0.8.202': sys.exit('Unexpected version')
    install(app)
    sys.argv=[ZIP,'--publish',APK]
    entry()

if __name__=='__main__':
    try: main()
    except RuntimeError as exc: sys.exit(str(exc))
    except Exception as exc: sys.exit('Stopped: '+type(exc).__name__)
