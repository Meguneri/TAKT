'use strict';
// Run locally on the release PC. Only the three validated values go to the VPS over stdin.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const dns = require('node:dns').promises;
const {spawnSync} = require('node:child_process');
const host = 'auth.aestryon.com';
const address = '151.243.181.177';
const redirect = 'https://' + host + '/api/auth/google/callback';

function readJson(filename) {
  try {
    if (!fs.lstatSync(filename).isFile() || fs.statSync(filename).size > 65536) return;
    return JSON.parse(fs.readFileSync(filename,'utf8').replace(/^\uFEFF/,''));
  } catch { return; }
}
function credentials(folder, project, expectedClient) {
  const expectedName = 'client_secret_' + expectedClient;
  const candidates = fs.readdirSync(folder).filter(n=>expectedClient
    ? (n === expectedName || n === expectedName + '.json')
    : /^client_secret.*\.json$/i.test(n))
    .map(n=>readJson(path.join(folder,n))?.web)
    .filter(w=>w && (!expectedClient || w.client_id === expectedClient) && w.project_id === project && Array.isArray(w.redirect_uris) && w.redirect_uris.includes(redirect));
  if (candidates.length !== 1) throw Error('Expected one Google web client JSON for this Firebase project and redirect in Downloads. Found ' + candidates.length);
  const {client_id,client_secret} = candidates[0];
  if (!/^[0-9]+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(client_id) ||
      !/^[a-zA-Z0-9_-]{16,256}$/.test(client_secret)) throw Error('Invalid Google client file.');
  return {TAKT_AUTH_ORIGIN:'https://' + host, TAKT_GOOGLE_CLIENT_ID:client_id, TAKT_GOOGLE_CLIENT_SECRET:client_secret};
}

const server = String.raw`
import json,os,re,socket,subprocess,sys,tempfile,time,urllib.request
from pathlib import Path

domain = 'auth.aestryon.com'
marker = b'Takt OAuth HTTPS'
route = b"""
# Takt Google OAuth
auth.aestryon.com {
    @callback {
        method GET
        path /api/auth/google/callback
    }
    handle @callback {
        reverse_proxy takt:8000 {
            header_up -Cookie
            header_up -Authorization
            header_down -Set-Cookie
        }
    }
    handle /takt-oauth-ready {
        respond "Takt OAuth HTTPS" 200
    }
    handle {
        respond 404
    }
}
"""

def require(ok, msg):
    if not ok:
        print('STOP:', msg, flush=True)
        raise SystemExit(1)

def run(*args, data=None):
    return subprocess.run(args, input=data, capture_output=True, check=True, timeout=35).stdout

def metadata(container, field):
    return json.loads(run('docker','inspect','--format','{{json .' + field + '}}',container))

def stage_env(original, values):
    require(re.search(rb'^TAKT_SECRET_KEY=.+',original,re.M), 'Active Takt .env not recognized.')
    additions = []
    for key,val in values.items():
        name = key.encode('ascii')
        lines = re.findall(rb'^[ \t]*(?:export[ \t]+)?' + name + rb'[ \t]*=(.*)$', original, re.M)
        if lines:
            require(len(lines)==1 and lines[0].strip().strip(b'\x22\x27') == val.encode('ascii'),
                    'Existing value for ' + key + ' differs. No overwrite.')
        else:
            additions.append(name + b'=' + val.encode('ascii'))
    return original if not additions else original.rstrip(b'\n')+b'\n'+b'\n'.join(additions)+b'\n'

def install_private(file, data, previous):
    with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        require(file.read_bytes() == previous and not file.is_symlink(),'Environment changed during setup.')
        os.replace(tmp.name,file)
    finally:
        Path(tmp.name).unlink(missing_ok=True)

def caddy():
    config = Path('/opt/aestryon/Caddyfile')
    require(config.is_file() and not config.is_symlink(), 'Check Caddyfile path.')
    matches=[]
    for cid in run('docker','ps','--filter','network=edge','-q').decode().split():
        for mount in metadata(cid,'Mounts'):
            dest = mount['Destination']
            if (dest=='/etc/caddy/Caddyfile' and Path(mount['Source'])==config) or (
                dest=='/etc/caddy' and Path(mount['Source'])==config.parent):
                matches.append(cid)
    require(len(matches)==1,'Cannot identify exactly one Caddy container. No changes.')
    cid=matches[0]
    target='/etc/caddy/Caddyfile'
    before=config.read_bytes()
    require(run('docker','exec',cid,'cat',target)==before, 'Caddy mount mismatch.')
    if route in before:
        run('docker','exec','-w','/etc/caddy',cid,'caddy','validate','--config',target,'--adapter','caddyfile')
        return
    require(domain.encode() not in before,'Domain already in use. Check existing site.')
    candidate=before+b'\n'+route
    run('docker','exec','-i','-w','/etc/caddy',cid,'caddy','validate','--config','-','--adapter','caddyfile',data=candidate)
    backup=config.with_name('Caddyfile.before-takt-google-'+str(time.time_ns()))
    with backup.open('xb') as saved:
        saved.write(before)
    require(config.read_bytes()==before,'Caddyfile changed while validating.')
    def reload(contents):
        # Keep the existing inode for single-file Docker bind mounts.
        with config.open('r+b') as fp:
            fp.write(contents)
            fp.truncate()
            fp.flush()
            os.fsync(fp.fileno())
        run('docker','exec','-w','/etc/caddy',cid,'caddy','reload','--config',target,'--adapter','caddyfile')
    try:
        reload(candidate)
    except Exception:
        reload(before)
        raise
    print('Caddy reloaded. Backup:', backup, flush=True)

def configure(values):
    os.umask(0o077)
    try:
        ips={entry[4][0] for entry in socket.getaddrinfo(domain,443,type=socket.SOCK_STREAM)}
    except socket.gaierror as e:
        require(False,'VPS DNS lookup failed for '+domain+' ('+str(e)+'). No changes.')
    require(ips=={'151.243.181.177'},'Check A and AAAA records for '+domain+'. VPS resolved: '+str(sorted(ips))+'. No changes.')
    print('VPS DNS OK',flush=True)
    folder=Path(metadata('takt-messenger','Config.Labels')['com.docker.compose.project.working_dir']).resolve()
    require(folder.parent==Path('/opt/takt/releases') and (folder/'docker-compose.vps.yml').is_file(),'Unexpected Takt directory.')
    file=folder/'.env'
    require(not file.is_symlink() and file.is_file() and file.stat().st_uid==0,'Check Takt .env ownership.')
    original=file.read_bytes()
    updated=stage_env(original,values)
    caddy()
    for attempt in range(25):
        try:
            with urllib.request.urlopen('https://'+domain+'/takt-oauth-ready', timeout=5) as r:
                if r.geturl()=='https://'+domain+'/takt-oauth-ready' and r.read(256)==marker:
                    break
        except OSError:
            pass
        time.sleep(3)
    else:
        require(False,'HTTPS pending. Check certificate and retry. Credentials not installed.')
    print('HTTPS OK',flush=True)
    if updated!=original:
        install_private(file,updated,original)
    require(file.read_bytes()==updated,'Check OAuth environment.')
    print('OAuth settings saved for the next Takt deployment. Running app unchanged.',flush=True)
`;
async function checkLocalDns(configuring,lookup=dns.lookup) {
  let records;
  try {
    records=await lookup(host,{all:true,family:4});
  } catch (err) {
    // SSH connects to the pinned IP with strict host-key verification.
    // The server independently checks A/AAAA before any changes.
    if (configuring && ['ETIMEOUT','ETIMEDOUT','EAI_AGAIN','ENOTFOUND','EAI_FAIL'].includes(err.code)) return false;
    throw Error('Local DNS lookup failed for '+host+' ('+err.code+')');
  }
  if (!records.length || records.some(r=>r.address!==address)) {
    throw Error('Check A record for '+host+'. PC resolved: '+records.map(r=>r.address).join(', '));
  }
  return true;
}
async function main() {
  const project = 'takt-messenger-2026';
  console.log('Google Cloud: https://console.cloud.google.com/auth/clients?project='+project);
  console.log('Authorized redirect URI: '+redirect);
  const configuring = process.argv[2]==='--configure';
  const resolved = await checkLocalDns(configuring);
  console.log(resolved ? 'PC DNS A OK' : 'PC DNS unavailable. Checking DNS on the VPS before changes.');
  if (!configuring) return;
  const values = credentials(path.join(os.homedir(),'Downloads'),project,process.argv[3]);
  console.log('Google web client, project and redirect OK');
  const encoded = Buffer.from(JSON.stringify(values)).toString('base64');
  const input=server+"\nimport base64\ntry:\n    configure(json.loads(base64.b64decode('"+encoded+"')))\nexcept Exception as e:\n    print('Setup stopped:',type(e).__name__)\n    sys.exit(1)\n";
  const r = spawnSync('ssh.exe',['-T','-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=15','root@'+address,'python3 -I -u -'],
    {input,stdio:['pipe','inherit','inherit']});
  if (r.error) throw Error('Unable to run Windows OpenSSH: '+r.error.code);
  if (r.status!==0) throw Error('VPS setup did not complete.');
}
if (require.main===module) main().catch(error=>{ console.error(error.message); process.exitCode=1; });
module.exports={credentials,server,redirect,checkLocalDns};
