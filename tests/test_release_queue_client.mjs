import test from 'node:test';
import assert from 'node:assert/strict';
import {videoFirst, runAuditQueue, releaseConcurrency, isTimingAudit} from '../scripts/release-audit-queue.mjs';
test('release parallelism is bounded by both CPUs and free memory', () => {
  const GiB = 2 ** 30;
  assert.equal(releaseConcurrency(2, 16 * GiB), 1);
  assert.equal(releaseConcurrency(12, 2 * GiB), 1);
  assert.equal(releaseConcurrency(8, 7 * GiB), 2);
  assert.equal(releaseConcurrency(12, 9 * GiB), 3);
  assert.equal(releaseConcurrency(12, 16 * GiB), 3);
  assert.equal(releaseConcurrency(16, 12 * GiB), 3);
  assert.equal(releaseConcurrency(16, 16 * GiB), 4);
  assert.equal(releaseConcurrency(32, 64 * GiB), 4);
});
test('CPU and latency budgets are isolated from the functional browser pool', () => {
  for (const name of ['performance', 'cosmos-resolution', 'mobile-responsiveness', 'sync', 'reading-focus', 'media-handoff']) {
    assert.ok(isTimingAudit(['test', 'audit-' + name + '.mjs']));
  }
  assert.equal(isTimingAudit(['test', 'audit-media-albums.mjs']), false);
});
test('timing audit owns the browser budget and failure blocks remaining audits',async()=>{
 const active=new Set(),done=[];
 await runAuditQueue(['a','timing','b','c'],async job=>{
   if(job==='timing')assert.equal(active.size,0);
   else assert.equal(active.has('timing'),false);
   active.add(job);await new Promise(resolve=>setTimeout(resolve,10));active.delete(job);done.push(job);
 },2,job=>job==='timing');
 assert.equal(done[0],'timing');assert.equal(done.length,4);
 const attempted=[];
 await assert.rejects(runAuditQueue(['a','timing'],async job=>{attempted.push(job);throw Error('budget');},2,job=>job==='timing'),/budget/);
 assert.deepEqual(attempted,['timing']);
});
test('release queue runs every audit at most twice concurrently and awaits failures',async()=>{
 let active=0,max=0;const done=[];
 await runAuditQueue([1,2,3,4,5],async value=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,10));done.push(value);active--;});
 assert.equal(max,2);assert.deepEqual(done.sort(),[1,2,3,4,5]);
 let otherFinished=false;
 await assert.rejects(runAuditQueue([1,2,3],async value=>{if(value===1){await new Promise(r=>setTimeout(r,5));throw Error('failed');}await new Promise(r=>setTimeout(r,20));otherFinished=true;}),/failed/);
 assert.equal(otherFinished,true);
});

test('dedicated MP4 browser prioritizes playback without dropping checks or retries', async () => {
  const jobs = [['first','first.mjs'], ['timed','audit-performance.mjs'],
    ['video','audit-video-player.mjs',{attempts:2}], ['last','last.mjs']];
  const seen = [];
  await runAuditQueue(videoFirst(jobs), async job => {seen.push(job);}, 1, isTimingAudit);
  assert.deepEqual(seen, [jobs[1], jobs[2], jobs[0], jobs[3]]);
});

test('media checks follow video before unrelated functional checks', () => {
  const jobs = ['first','audit-media-albums','audit-video-player','audit-media-handoff','last'].map(s=>[s,s+'.mjs']);
  assert.deepEqual(videoFirst(jobs),[jobs[2],jobs[1],jobs[3],jobs[0],jobs[4]]);
});

test('retry browser setup closure once, never assertion failures or page crashes', async () => {
  const {retryBrowserSetup} = await import('../scripts/release-audit-queue.mjs');
  const message='browserContext.newPage: Target page, context or browser has been closed';
  assert.equal(retryBrowserSetup(message,1),true);
  assert.equal(retryBrowserSetup(message,2),false);
  assert.equal(retryBrowserSetup('AssertionError: oversize\n'+message,1),false);
  assert.equal(retryBrowserSetup('page.goto: Target page, context or browser has been closed',1),false);
});
