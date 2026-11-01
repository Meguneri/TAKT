import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const context=vm.createContext({});
vm.runInContext(`${section('  const compareMessagesChronologically =','  const isMessageGroupStart =')}
${section('  const combineConversationMessages =','  const normalizeConversationWindowStart =')}
globalThis.combine=combineConversationMessages;`,context);
const incoming={id:11,created_at:'2026-11-01T12:01:00Z',body:'received'};
const pending={id:'pending-local',client_id:'local',mine:true,pending:true,created_at:'2026-11-01T12:00:00Z'};
test('clock skew cannot place a new local message before an already received message',()=>{
  assert.deepEqual(Array.from(context.combine([incoming],[pending],[]),m=>m.id),[11,'pending-local']);
  const confirmed={...pending,id:12,pending:false,created_at:'2026-11-01T12:01:01Z'};
  assert.deepEqual(Array.from(context.combine([confirmed,incoming],[pending],[]),m=>m.id),[11,12]);
});
test('a provisional media server ID keeps the complete local preview at its canonical position',()=>{
  const photo={...pending,attachments:[{url:'blob:photo'}]};
  const provisional={...pending,id:12,provisional:true,created_at:'2026-11-01T12:01:01Z'};
  const later={id:13,created_at:'2026-11-01T12:01:01Z'};
  const before=context.combine([later,provisional,incoming],[photo],[]);
  assert.deepEqual(Array.from(before,m=>m.id),[11,'pending-local',13]);
  assert.equal(before[1].attachments[0].url,'blob:photo');assert.equal(photo.sort_id,undefined);
  const after=context.combine([later,{...provisional,provisional:false},incoming],[],[]);
  assert.deepEqual(Array.from(after,m=>m.id),[11,12,13]);
});
