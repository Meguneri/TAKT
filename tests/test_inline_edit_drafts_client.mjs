import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/inline-message-edit.js',import.meta.url),'utf8');
const draftSource=source.slice(source.indexOf('  const inlineMessageDrafts ='),source.indexOf('  const restoreInlineMessageDraft ='));
function harness(records=new Map()) {
  let fail=false;const notices=[];
  const context=vm.createContext({serverState:{current_user:{id:1}},localStorage:{
    get length(){return records.size;},key:i=>[...records.keys()][i],getItem:key=>records.get(key)||null,
    setItem:(key,value)=>{if(fail)throw Error('Quota');records.set(key,value);},removeItem:key=>records.delete(key)},
    showToast:text=>notices.push(text),tr:ru=>ru});
  context.getState=()=>context.serverState;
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

test('group edit recovery respects the current admission, history floor and read-only role',()=>{
  const h=harness();
  const chat={id:7,kind:'group',current_role:'member',events_after:4,history_after:2};
  h.context.serverState.chats=[chat];
  h.form.dataset.eventsAfter='4';
  h.context.capture(h.form);
  assert.equal(h.context.read(7,9).body,'Новая правка');
  for(const grants of [{current_role:'restricted'}, {history_after:9}, {events_after:12}]) {
    const loaded=harness(h.records);
    loaded.context.serverState.chats=[{...chat,...grants}];
    assert.equal(loaded.context.read(7,9),null);
    assert.equal(loaded.context.read(7),null);
    assert.equal(loaded.context.capture(h.form),null);
  }
});

test('cancel and successful enqueue remove only their own edit and detached events cannot resurrect it',()=>{
  const h=harness();const draft=h.context.capture(h.form);
  h.context.write({...draft,messageId:10,body:'Другая правка'});
  h.context.remove(draft);h.form.isConnected=false;h.context.capture(h.form);
  assert.equal(h.context.read(7,9),null);assert.equal(h.context.read(7,10).body,'Другая правка');
  assert.equal(harness(h.records).context.read(7,9),null);
});

function cancellationHarness() {
  const h=harness(); h.context.capture(h.form);
  const row={classList:{remove(){}},querySelector:()=>({focus(){}})};
  h.form.closest=()=>row;
  // Chromium blurs a focused textarea during removal while its form is still connected.
  h.form.replaceWith=()=>{h.context.capture(h.form);h.form.isConnected=false;};
  Object.assign(h.context,{messageArea:{querySelector:selector=>selector==='[data-inline-message-editor]'&&h.form.isConnected?h.form:null},
    messagesById:new Map([['9',{body:'Оригинал'}]]),editingMessageId:9,
    messageBodyElement:body=>body,mobileLayoutPreference:{matches:false}});
  const from=source.indexOf('  const cancelInlineMessageEdit =');
  const until=source.indexOf('  const saveInlineMessageEdit =',from);
  vm.runInContext(`${source.slice(from,until)} globalThis.cancel=cancelInlineMessageEdit;`,h.context);
  return h;
}

test('cancel retires the focused editor before removal blur can recreate its journal',()=>{
  const h=cancellationHarness();h.context.cancel({restoreFocus:true});
  assert.equal(h.context.read(7,9),null,'Removal blur cannot recreate the cancelled edit');
  assert.equal(harness(h.records).context.read(7,9),null,'Cancelled edit stays gone after restart');
  h.form.isConnected=true;h.context.capture(h.form);
  assert.equal(h.context.read(7,9),null,'Late events from the retired form remain ignored');
  const reopened={...h.form,dataset:{editOwner:'1',chatId:'7',messageId:'9',originalBody:'Оригинал'}};
  h.context.capture(reopened);assert.equal(h.context.read(7,9).body,'Новая правка','A new editor can save a new draft for the same message');
});

test('leaving a chat still preserves its unfinished edit while retiring the old form',()=>{
  const h=cancellationHarness();h.context.cancel({discard:false});
  assert.equal(h.context.read(7,9).body,'Новая правка');
  assert.equal(harness(h.records).context.read(7,9).body,'Новая правка');
  h.form.isConnected=true;h.form.querySelector=()=>({value:'Позднее событие',selectionStart:0,selectionEnd:0});
  h.context.capture(h.form);assert.equal(h.context.read(7,9).body,'Новая правка');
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
