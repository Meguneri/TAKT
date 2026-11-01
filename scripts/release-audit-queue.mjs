import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// Each audit owns its database, server and browser profile. Bound concurrency
// to two so a release does not launch dozens of browsers competing for RAM.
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

export async function runReleaseAudits(root,jobs) {
 const output=resolve(root,'.build-temp',`release-audits-${Date.now()}`);mkdirSync(output,{recursive:true});
 await runAuditQueue(jobs,async([label,script,{attempts=1}={}])=>{
  for(let attempt=1;attempt<=attempts;attempt++) {
   const path=resolve(output,`${script}-${attempt}.log`),fd=openSync(path,'w');
   console.log(`Starting: ${label} (${attempt}/${attempts})`);
   const started=Date.now();
   const status=await new Promise(resolveResult=>{
    const child=spawn(process.execPath,[resolve(root,'scripts',script)],{cwd:root,env:process.env,stdio:['ignore',fd,fd],timeout:15*60*1000,killSignal:'SIGKILL',windowsHide:true});
    child.on('error',()=>resolveResult(-1));child.on('close',code=>resolveResult(code));
   }).finally(()=>closeSync(fd));
   if(status===0) {console.log(`Passed: ${label} (${Math.round((Date.now()-started)/1000)}s)`);return;}
   console.error(readFileSync(path,'utf8').slice(-8000));
   if(attempt===attempts) throw new Error(`Release audit failed: ${label}. Log: ${path}`);
   console.warn(`Retrying ${label} from a fresh fixture.`);
  }
 },2,job=>['audit-performance.mjs','audit-cosmos-resolution.mjs'].includes(job[1]));
 console.log(`Browser audit logs: ${output}`);
}
