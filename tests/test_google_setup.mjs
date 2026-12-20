import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {resolveAuditPython} from '../scripts/audit-python.mjs';
const {server,credentials,redirect,checkLocalDns}=createRequire(import.meta.url)('../scripts/configure-google.cjs');

test('check system DNS, reject conflicting results and defer outages only to the checked VPS', async()=>{
  const lookup=async(host,opts)=>{
    assert.equal(host,'auth.aestryon.com');
    assert.deepEqual(opts,{all:true,family:4});
    return [{address:'151.243.181.177'}];
  };
  assert.equal(await checkLocalDns(false,lookup),true);
  const timeout=async()=>{throw Object.assign(new Error('timeout'),{code:'ETIMEOUT'})};
  assert.equal(await checkLocalDns(true,timeout),false);
  await assert.rejects(checkLocalDns(false,timeout),/ETIMEOUT/);
  for(const result of [[],[{address:'192.0.2.1'}],[{address:'151.243.181.177'},{address:'192.0.2.1'}]]) {
    await assert.rejects(checkLocalDns(true,async()=>result),/Check A record/);
  }
});

test('VPS requires correct DNS before touching Docker, Caddy or environment',()=>{
  const check=String.raw`
def metadata(*args):
    raise AssertionError('unexpected Docker access')
for addresses in [[],['192.0.2.1'],['151.243.181.177','::1'],None]:
    def lookup(*args, **kwargs):
        if addresses is None: raise socket.gaierror(socket.EAI_AGAIN, 'timeout')
        return [(0,0,0,0,(ip,443)) for ip in addresses]
    socket.getaddrinfo=lookup
    try:
        configure({})
    except SystemExit as exc:
        assert exc.code==1
    else:
        raise AssertionError('accepted invalid DNS')
`;
  const r=spawnSync(resolveAuditPython(process.cwd()),['-I','-'],{input:server+check,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/VPS DNS lookup failed/);
});

test('local setup selects exactly one matching web client and never emits other fields',t=>{
  fs.mkdirSync('output',{recursive:true});
  const folder=fs.mkdtempSync('output/google-setup-');
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const web={project_id:'example-project',client_id:'123-demo.apps.googleusercontent.com',client_secret:'only_test_data_here',redirect_uris:[redirect]};
  const add = (n,object)=>fs.writeFileSync(path.join(folder,'client_secret_'+n+'.json'),JSON.stringify(object));
  add('a',{web:{...web,redirect_uris:['https://elsewhere.test/']}});
  add('b',{installed:web});
  add('c',{web:{...web,project_id:'another-project'}});
  assert.throws(()=>credentials(folder,web.project_id),/Found 0/);
  add('d',{web});
  assert.deepEqual(credentials(folder,web.project_id),{TAKT_AUTH_ORIGIN:'https://auth.aestryon.com',
    TAKT_GOOGLE_CLIENT_ID:web.client_id,TAKT_GOOGLE_CLIENT_SECRET:web.client_secret});
  add('e',{web});
  assert.throws(()=>credentials(folder,web.project_id),/Found 2/);
  const exact = () => credentials(folder,web.project_id,web.client_id);
  assert.throws(exact,/Found 0/);
  add(web.client_id,{web:{...web,client_id:'456-other.apps.googleusercontent.com'}});
  assert.throws(exact,/Found 0/);
  add(web.client_id,{web});
  assert.equal(exact().TAKT_GOOGLE_CLIENT_ID,web.client_id);
  const name=path.join(folder,'client_secret_'+web.client_id);
  fs.renameSync(name+'.json',name);
  assert.equal(exact().TAKT_GOOGLE_CLIENT_ID,web.client_id);
});

test('server setup preserves existing variables, refuses conflicts and is repeatable',()=>{
  const check=String.raw`
base=b'TAKT_SECRET_KEY=fake\n# keep this\n'
data={'TAKT_AUTH_ORIGIN':'https://auth.aestryon.com','TAKT_GOOGLE_CLIENT_SECRET':'test-only'}
result=stage_env(base,data)
assert result.startswith(base) and stage_env(result,data)==result
try:
    stage_env(result,{'TAKT_GOOGLE_CLIENT_SECRET':'different'})
except SystemExit:
    pass
else:
    raise AssertionError('replaced a credential')
with tempfile.TemporaryDirectory(dir='output') as folder:
    file=Path(folder)/'.env'
    file.write_bytes(base)
    install_private(file,result,base)
    assert file.read_bytes()==result and file.stat().st_mode & 0o777==0o600
`;
  const r=spawnSync(resolveAuditPython(process.cwd()),['-I','-'],{input:server+check,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
});

test('callback site is added once, with a backup, and rolls back on a failed Caddy reload',()=>{
  const check=String.raw`
with tempfile.TemporaryDirectory(dir='output') as tmpdir:
    parent=Path(tmpdir)
    file=parent/'Caddyfile'
    PathReal=Path
    def Path(value):
        return file if value=='/opt/aestryon/Caddyfile' else PathReal(value)
    original=b'example.org {\n    respond 200\n}\n'
    file.write_bytes(original)
    reloads=[]
    def run(*cmd,data=None):
        if cmd[1]=='ps': return b'abc'
        if 'cat' in cmd: return file.read_bytes()
        if 'validate' in cmd:
            if data: assert data.startswith(original) and b'reverse_proxy takt:8000' in data
            return b''
        if 'reload' in cmd:
            reloads.append(file.read_bytes())
            if len(reloads)==1: raise RuntimeError('test reload failed')
            return b''
        raise AssertionError(cmd)
    def metadata(*args):
        return [dict(Destination='/etc/caddy/Caddyfile',Source=str(file))]
    try:
        caddy()
    except RuntimeError:
        pass
    assert file.read_bytes()==original and len(reloads)==2
    caddy()
    caddy()
    assert file.read_bytes().count(route)==1 and len(reloads)==3
    assert all(x.read_bytes()==original for x in parent.glob('Caddyfile.before-*'))
`;
  const r=spawnSync(resolveAuditPython(process.cwd()),['-I','-'],{input:server+check,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
});
