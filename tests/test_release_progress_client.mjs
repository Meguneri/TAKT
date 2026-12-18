import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openProgress,localAuditKey} from '../scripts/release-progress.mjs';

test('interrupted local audit needs intact logs and ends with the run', t=>{
  const root=mkdtempSync(join(tmpdir(),'takt-progress-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir='release-audits-123', script='audit.mjs';
  const output=join(root,'.build-temp',dir);
  mkdirSync(output,{recursive:true});
  const log=join(output,'audit.mjs-2.log');
  writeFileSync(log,'passed');
  assert.equal(localAuditKey(root,[],null),undefined);
  assert.equal(openProgress(root,undefined),undefined);
  const start=Date.now();
  function save() {
    const run=openProgress(root,'key',start);
    run.pass(script,dir,2,log);
  }
  save();
  const next=openProgress(root,'key',start+1);
  assert.equal(next.has(script),true);
  assert.equal(next.has('other.mjs'),false);
  next.finish();
  assert.equal(openProgress(root,'key',start).has(script),false);
  save();
  assert.equal(openProgress(root,'key',start+3600000).has(script),false);
  save();
  assert.equal(openProgress(root,'different',start).has(script),false);
  save();
  writeFileSync(log,'changed');
  assert.equal(openProgress(root,'key',start).has(script),false);
  save();
  writeFileSync(join(root,'.build-temp','interrupted-browser-run.json'),'{');
  assert.equal(openProgress(root,'key',start).has(script),false);
});
