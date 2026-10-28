import test from 'node:test';
import assert from 'node:assert/strict';
import {runAuditQueue} from '../scripts/release-audit-queue.mjs';
test('release queue runs every audit at most twice concurrently and awaits failures',async()=>{
 let active=0,max=0;const done=[];
 await runAuditQueue([1,2,3,4,5],async value=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,10));done.push(value);active--;});
 assert.equal(max,2);assert.deepEqual(done.sort(),[1,2,3,4,5]);
 let otherFinished=false;
 await assert.rejects(runAuditQueue([1,2,3],async value=>{if(value===1){await new Promise(r=>setTimeout(r,5));throw Error('failed');}await new Promise(r=>setTimeout(r,20));otherFinished=true;}),/failed/);
 assert.equal(otherFinished,true);
});
