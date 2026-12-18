import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,renameSync,writeFileSync,statSync,rmSync} from 'node:fs';
import {hostname,release} from 'node:os';
import {resolve} from 'node:path';
import {resolveAuditBrowser,resolveAuditPython} from './audit-python.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => hash(JSON.stringify(value));
const lifetime = 60 * 60 * 1000;

export function localAuditKey(root, jobs, commit) {
  if (!commit || process.env.CI || process.env.GITHUB_ACTIONS) return;
  try {
    const browser = resolveAuditBrowser();
    const {size,mtimeMs} = statSync(browser);
    const python = execFileSync(resolveAuditPython(root), ['-c',
      'import sys,importlib.metadata as m;print(sys.executable,sys.version,sorted((d.name,d.version) for d in m.distributions()))'],
      {cwd:root,encoding:'utf8',timeout:15000});
    const env = Object.keys(process.env).filter(k=>/^(TAKT_AUDIT_|TAKT_NATIVE_ASSET_PROFILE|NODE_OPTIONS|TZ$|LANG$|PLAYWRIGHT_)/.test(k))
      .sort().map(k=>[k,process.env[k]]);
    return digest([root,commit,jobs,hostname(),release(),process.platform,process.arch,process.version,
      browser,size,mtimeMs,python,env,readFileSync(resolve(root,'node_modules/playwright-core/package.json'),'utf8')]);
  } catch {
    console.warn('Cannot identify browser environment. Running the complete queue.');
  }
}

// Only an interrupted local run has a checkpoint. It cannot issue a receipt.
export function openProgress(root,key,now=Date.now()) {
  if (!key) return;
  const path=resolve(root,'.build-temp','interrupted-browser-run.json');
  let state={key,started:now,passed:{}};
  try {
    const {data,checksum}=JSON.parse(readFileSync(path,'utf8'));
    if (checksum===digest(data) && data.key===key && Number.isSafeInteger(data.started)
        && data.started<=now && now-data.started<lifetime && data.passed && typeof data.passed==='object') state=data;
  } catch { /* Missing or damaged checkpoints grant no credit. */ }
  function save() {
    const tmp=path+'.'+process.pid+'.tmp';
    writeFileSync(tmp,JSON.stringify({data:state,checksum:digest(state)}),{mode:0o600});
    renameSync(tmp,path);
  }
  save();
  return {
    has(script) {
      const entry=state.passed[script];
      if (!entry || !/^release-audits-\d+$/.test(entry.dir) || !Number.isInteger(entry.attempt)) return false;
      try {
        return entry.sha===hash(readFileSync(resolve(root,'.build-temp',entry.dir,script+'-'+entry.attempt+'.log')));
      } catch { return false; }
    },
    pass(script,dir,attempt,log) {
      state.passed[script]={dir,attempt,sha:hash(readFileSync(log))};
      save();
    },
    finish() { rmSync(path,{force:true}); },
  };
}
