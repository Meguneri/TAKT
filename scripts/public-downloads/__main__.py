import os, sys, json, subprocess, time, zipfile, re
from pathlib import Path

def run(*args, data=None):
    return subprocess.check_output(args, input=data, timeout=60)

def docker(*args, data=None):
    return run('docker', *args, data=data)

def inspect(cid, key):
    return json.loads(docker('inspect','-f','{{json .'+key+'}}',cid))

config=Path('/opt/aestryon/Caddyfile')
target='/etc/caddy/Caddyfile'
assert config.is_file() and not config.is_symlink()
before=config.read_bytes()
matches=[cid for cid in docker('ps','--filter','network=edge','-q').decode().split()
         for m in inspect(cid,'Mounts') if (m['Destination'],m['Source']) in
         [(target,str(config)),('/etc/caddy',str(config.parent))]]
cid,=matches
assert docker('exec',cid,'cat',target)==before
domain='auth.aestryon.com'
anchor=b'    handle /takt-oauth-ready {'
assert before.count(anchor)==1 and before.split(anchor)[0].rstrip().endswith(b'}')
assert b'auth.aestryon.com {' in before.split(anchor)[0].split(b'@callback {')[0]
takt='takt-messenger'
volume,=[Path(m['Source']) for m in inspect(takt,'Mounts') if m['Destination']=='/data']
packages=volume/'downloads'
assert packages.is_dir() and not packages.is_symlink() and (volume/'takt.sqlite3').is_file()
name='takt-downloads-'+str(time.time_ns())
root=Path('/opt')/name
root.mkdir(mode=0o755)
root.chmod(0o755)
with zipfile.ZipFile(sys.argv[0]) as z:
    for f in ('downloads.py','logo.svg','index.html'):
        (root/f).write_bytes(z.read(f))
        (root/f).chmod(0o644)
block=('''    @publicDownloads {
        method GET HEAD
        path /downloads /downloads/ /downloads/files/*
    }
    handle @publicDownloads {
        reverse_proxy '''+name+''':8050 {
            header_up -Cookie
            header_up -Authorization
            header_down -Set-Cookie
        }
    }
''').encode()
assert b'@publicDownloads' not in before
after=before.replace(anchor,block+anchor)
docker('exec','-i','-w','/etc/caddy',cid,'caddy','validate','--config','-','--adapter','caddyfile',data=after)
def reload(data):
    with config.open('r+b') as out:
        out.write(data)
        out.truncate()
        out.flush()
        os.fsync(out.fileno())
    docker('exec','-w','/etc/caddy',cid,'caddy','reload','--config',target,'--adapter','caddyfile')

def get(path, partial=False):
    import urllib.request
    url='https://'+domain+path
    req=urllib.request.Request(url,headers={'Range':'bytes=0-31'} if partial else {})
    with urllib.request.urlopen(req,timeout=15) as response:
        assert response.url==url and response.status==(206 if partial else 200)
        return response.read(33 if partial else 100000)

assert b'Takt OAuth HTTPS' in get('/takt-oauth-ready')
docker('run','-d','--name',name,'--network','edge','--restart','unless-stopped',
       '--user','10001:10001','--read-only','--tmpfs','/tmp:rw,noexec,nosuid,size=32m',
       '--cap-drop','ALL','--security-opt','no-new-privileges','--memory','192m',
       '-v',str(root)+':/site:ro','-v',str(packages)+':/packages:ro','-w','/site',
       '--entrypoint','gunicorn',inspect(takt,'Image'),'--bind','0.0.0.0:8050',
       '--worker-class','gevent','--workers','1','downloads:app')
switched=False
try:
    time.sleep(2)
    docker('exec',name,'python','-c',"import urllib.request as u; assert b'/downloads/files/' in u.urlopen('http://127.0.0.1:8050/downloads',timeout=6).read()")
    backup=config.with_name('Caddyfile.before-'+name)
    with backup.open('xb') as f:
        f.write(before)
    print('Backup',backup,flush=True)
    assert config.read_bytes()==before
    switched=True
    reload(after)
    html=get('/downloads')
    paths=re.findall(rb'href="(/downloads/files/[^"]+)"',html)
    assert paths and b'Takt OAuth HTTPS' in get('/takt-oauth-ready')
    for path in paths:
        data=get(path.decode(),True)
        assert len(data)==32
        print('OK',path.decode())
    print('READY https://auth.aestryon.com/downloads')
except BaseException:
    if switched:
        reload(before)
    docker('rm','-f',name)
    raise
