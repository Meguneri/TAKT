import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,readFileSync} from 'node:fs';
import {localAuditKey,openProgress} from './release-progress.mjs';
import {basename,resolve} from 'node:path';
import {availableParallelism, freemem} from 'node:os';

// Each functional audit owns its server, database and browser profile.
// Leave headroom for the OS, Chromium renderers and other running applications.
export function releaseConcurrency(cpus = availableParallelism(), free = freemem()) {
  const gib = free / 2 ** 30;
  // Four simultaneous profiles can stall SQLite writes on a 12-thread host.
  if (cpus >= 16 && gib >= 16) return 4;
  if (cpus >= 10 && gib >= 8) return 3;
  if (cpus >= 6 && gib >= 4) return 2;
  return 1;
}

const timingAudits = new Set([
  'audit-performance.mjs', 'audit-cosmos-resolution.mjs', 'audit-mobile-responsiveness.mjs', 'audit-sync.mjs',
  'audit-reading-focus.mjs', 'audit-media-handoff.mjs',
]);
export const isTimingAudit = job => timingAudits.has(job[1]);

export async function runAuditQueue(jobs, execute, concurrency=2, exclusive=()=>false) {
  // Timing budgets must measure the app, not a second CPU-throttled browser.
  // Keep all assertions unchanged and retain parallelism for functional audits.
  if(jobs.some(exclusive)) {
    await runAuditQueue(jobs.filter(exclusive),execute,1);
    await runAuditQueue(jobs.filter(job=>!exclusive(job)),execute,concurrency);
    return;
  }
  let next=0, failure;
  await Promise.all(Array.from({length:Math.min(concurrency,jobs.length)},async()=>{
    while(!failure && next<jobs.length) {
      const job=jobs[next++];
      try {await execute(job);} catch(error) {failure ||= error;}
    }
  }));
  if(failure) throw failure;
}

// Run the decoder-dependent check first in the functional pool on machines
// with a dedicated MP4 browser. Keep the timing group and all retries intact.
const mediaChecks = new Set(['audit-media-albums.mjs','audit-media-handoff.mjs']);
export const videoFirst = jobs => [
  ...jobs.filter(job => job[1] === 'audit-video-player.mjs'),
  ...jobs.filter(job => mediaChecks.has(job[1])),
  ...jobs.filter(job => job[1] !== 'audit-video-player.mjs' && !mediaChecks.has(job[1])),
];

export function retryBrowserSetup(log, attempt) {
  return attempt === 1 && log.trimStart().startsWith('browserContext.newPage: Target page, context or browser has been closed');
}

export async function runReleaseAudits(root,jobs,commit) {
 if (process.env.TAKT_VIDEO_BROWSER) jobs = videoFirst(jobs);
 const output=resolve(root,'.build-temp',`release-audits-${Date.now()}`);mkdirSync(output,{recursive:true});
 const key=localAuditKey(root,jobs,commit);
 const progress=openProgress(root,key);
 const concurrency = releaseConcurrency();
 console.log('Browser audits: ' + jobs.length + ' total, ' + jobs.filter(isTimingAudit).length + ' isolated, up to ' + concurrency + ' functional audits in parallel.');
 await runAuditQueue(jobs,async([label,script,{attempts=1}={}])=>{
  // Always remeasure timing and validate the (possibly temporary) video decoder.
  const reusable=progress && !timingAudits.has(script) && script!=='audit-video-player.mjs';
  if(reusable && progress.has(script)) {
    console.log('Resumed: '+label);
    return;
  }
  for(let attempt=1;attempt<=attempts;attempt++) {
   const path=resolve(output,`${script}-${attempt}.log`),fd=openSync(path,'w');
   console.log(`Starting: ${label} (${attempt}/${attempts})`);
   const started=Date.now();
   const status=await new Promise(resolveResult=>{
    const child=spawn(process.execPath,[resolve(root,'scripts',script)],{cwd:root,env:process.env,stdio:['ignore',fd,fd],timeout:15*60*1000,killSignal:'SIGKILL',windowsHide:true});
    child.on('error',()=>resolveResult(-1));child.on('close',code=>resolveResult(code));
   }).finally(()=>closeSync(fd));
   if(status===0) {
    if(reusable) progress.pass(script,basename(output),attempt,path);
    console.log(`Passed: ${label} (${Math.round((Date.now()-started)/1000)}s)`);return;}
   const log=readFileSync(path,'utf8');
   console.error(log.slice(-8000));
   if(attempts===1 && status===1 && retryBrowserSetup(log,attempt)) attempts=2;
   if(attempt===attempts) throw new Error(`Release audit failed: ${label}. Log: ${path}`);
   console.warn(`Retrying ${label} from a fresh fixture.`);
  }
 },concurrency,isTimingAudit);
 progress?.finish();
 console.log(`Browser audit logs: ${output}`);
}
