import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const draftSource=source.slice(source.indexOf('  const inlineMessageDrafts ='),source.indexOf('  const restoreInlineMessageDraft ='));
function harness(records=new Map()) {
  let fail=false;const notices=[];
  const context=vm.createContext({serverState:{current_user:{id:1}},localStorage:{
    get length(){return records.size;},key:i=>[...records.keys()][i],getItem:key=>records.get(key)||null,
    setItem:(key,value)=>{if(fail)throw Error('Quota');records.set(key,value);},removeItem:key=>records.delete(key)},
    showToast:text=>notices.push(text),tr:ru=>ru});
  vm.runInContext(`${draftSource};Object.assign(globalThis,{read:readInlineMessageDraft,write:writeInlineMessageDraft,capture:captureInlineMessageDraft,remove:removeInlineMessageDraft,deleted:markInlineMessageDraftDeleted});`,context);
  const form={isConnected:true,dataset:{editOwner:'1',chatId:'7',messageId:'9',originalBody:'Оригинал'},
    querySelector:()=>({value:'Новая правка',selectionStart:2,selectionEnd:6,selectionDirection:'forward'})};
  return {context,records,form,notices,set fail(value){fail=value;}};
}

test('inline edit preserves original, selection and account/chat/message ownership across process recreation',()=>{
  const h=harness();h.context.capture(h.form);
  const restored=harness(h.records);const draft=restored.context.read(7,9);
  assert.equal(draft.body,'Новая правка');assert.equal(draft.originalBody,'Оригинал');
  assert.deepEqual([draft.selectionStart,draft.selectionEnd],[2,6]);
  assert.equal(restored.context.read(8),null);
  restored.context.serverState.current_user.id=2;assert.equal(restored.context.read(7),null);
  restored.context.capture(h.form);assert.equal(h.records.size,1,'A stale editor cannot write for another account');
  restored.context.remove(draft);assert.equal(h.records.size,1,'A stale callback cannot remove another account’s edit');
});

test('cancel and successful enqueue remove only their own edit and detached events cannot resurrect it',()=>{
  const h=harness();const draft=h.context.capture(h.form);
  h.context.write({...draft,messageId:10,body:'Другая правка'});
  h.context.remove(draft);h.form.isConnected=false;h.context.capture(h.form);
  assert.equal(h.context.read(7,9),null);assert.equal(h.context.read(7,10).body,'Другая правка');
  assert.equal(harness(h.records).context.read(7,9),null);
});

test('source deletion retains text as a recovery draft and never recreates the source',()=>{
  const h=harness();h.context.capture(h.form);h.context.deleted(7,9);
  const draft=harness(h.records).context.read(7,9);
  assert.equal(draft.deleted,true);assert.equal(draft.body,'Новая правка');assert.equal(draft.originalBody,'Оригинал');
});

test('bad storage records are ignored and unavailable storage retains an in-memory edit with one notice',()=>{
  const records=new Map([['takt.message-edit.1:7:9','{'],['takt.message-edit.1:7:10',JSON.stringify({userId:2,chatId:7,messageId:10,body:'foreign',originalBody:'foreign'})]]);
  const h=harness(records);assert.equal(h.context.read(7),null);h.fail=true;
  h.context.capture(h.form);h.context.write({...h.context.read(7),body:'Продолжение'});
  assert.equal(h.context.read(7).body,'Продолжение');assert.equal(h.notices.length,1);
});
