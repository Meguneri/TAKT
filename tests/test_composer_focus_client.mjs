import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/composer-controls.js',import.meta.url),'utf8');
const from=source.indexOf('  const focusComposer ='),to=source.indexOf('  const dismissMobileKeyboard =',from);
assert.ok(from>=0&&to>from);
function fixture(){
  const callbacks=[],message={},other={},body={};
  let selected=null,calls=0;
  const document={hidden:false,body,activeElement:body,querySelector:()=>null};
  const input={disabled:false,focus(){calls++;document.activeElement=input;}};
  const context=vm.createContext({getChatId:()=>1,document,messageInput:input,
    messageArea:{contains:node=>node===message},app:{classList:{contains:()=>true}},
    window:{getSelection:()=>selected,requestAnimationFrame:callback=>callbacks.push(callback),setTimeout:callback=>callbacks.push(callback)}});
  vm.runInContext(`${source.slice(from,to)}globalThis.focus=focusComposer;`,context);
  return {context,callbacks,message,other,input,document,setSelection:value=>selected=value,calls:()=>calls,
    run:()=>callbacks.splice(0).forEach(callback=>callback())};
}

test('delayed composer focus preserves text selected in the conversation after sending',()=>{
  const h=fixture();h.context.focus();
  h.setSelection({isCollapsed:false,anchorNode:h.message,focusNode:h.message});h.run();
  assert.equal(h.calls(),0,'Neither delayed focus attempt may erase a newer message selection');
});
test('ordinary sending still restores composer focus and a cleared selection does not block it',()=>{
  const h=fixture();h.context.focus();h.run();assert.equal(h.calls(),2);
  h.setSelection({isCollapsed:false,anchorNode:h.message,focusNode:h.message});h.context.focus();h.run();assert.equal(h.calls(),2);
  h.setSelection({isCollapsed:true,anchorNode:h.message,focusNode:h.message});h.context.focus();h.run();assert.equal(h.calls(),4);
});
test('explicit immediate typing can still focus the composer with a message selected',()=>{
  const h=fixture();h.setSelection({isCollapsed:false,anchorNode:h.message,focusNode:h.message});
  h.context.focus({force:true,immediate:true});assert.equal(h.calls(),1);assert.equal(h.document.activeElement,h.input);
});
test('a selection spanning into the conversation is protected, unrelated selections are not',()=>{
  const h=fixture();h.setSelection({isCollapsed:false,anchorNode:h.other,focusNode:h.message});h.context.focus();h.run();assert.equal(h.calls(),0);
  h.setSelection({isCollapsed:false,anchorNode:h.other,focusNode:h.other});h.context.focus();h.run();assert.equal(h.calls(),2);
});
test('delayed focus retains existing modal, hidden-page and other-editor guards',()=>{
  for(const guard of ['modal','hidden','editor']){
    const h=fixture();if(guard==='modal')h.document.querySelector=()=>({});
    if(guard==='hidden')h.document.hidden=true;
    if(guard==='editor')h.document.activeElement={matches:()=>true};
    h.context.focus();h.run();assert.equal(h.calls(),0,guard);
  }
});
test('a delayed chat-opening focus cannot steal a newer keyboard navigation target',()=>{
  const h=fixture();h.context.focus({force:true});
  const nextCard={matches:()=>false};h.document.activeElement=nextCard;h.run();
  assert.equal(h.calls(),0);assert.equal(h.document.activeElement,nextCard);
});
test('background restoration leaves a card already focused for keyboard navigation alone',()=>{
  const h=fixture(),card={matches:selector=>selector.includes('.view-card')};
  h.document.activeElement=card;h.context.focus({force:true});h.run();
  assert.equal(h.calls(),0);assert.equal(h.document.activeElement,card);
  h.context.focus({force:true,immediate:true});assert.equal(h.calls(),1);
});

test('typing leaves the rich editor editability alone until the active chat actually changes it', () => {
  const controls = readFileSync(new URL('../static/js/composer-controls.js', import.meta.url), 'utf8');
  const window = {};
  vm.runInNewContext(controls, { window });
  const values = new Map();
  let inputWrites = 0;
  let disabled = false, disabledWrites = 0, placeholder = '', placeholderWrites = 0;
  const messageInput = {
    value: '', isRich: true,
    hasAttribute: key => values.has(key),
    getAttribute: key => values.get(key),
    setAttribute(key, value) { inputWrites++; values.set(key, value); },
    get disabled() { return disabled; },
    set disabled(value) { disabledWrites++; disabled = value; values.set('aria-disabled', String(value)); },
    get placeholder() { return placeholder; },
    set placeholder(value) { placeholderWrites++; placeholder = value; },
  };
  const classes = { toggle() {} };
  const composerRow = { classList: classes };
  const composerCharacterCount = { hidden: true, textContent: '', classList: classes };
  const chat = { id: 1 };
  let queries = 0;
  const { syncComposerState, messageTextLength } = window.TaktComposerControls({
    app: { querySelector: () => { queries++; return null; } }, composerRow, composerCharacterCount, messageInput,
    sendButton: { addEventListener() {}, setAttribute() {} }, getReply: () => null,
    getChatId: () => 1, getState: () => ({ current_user: { id: 7 }, chats: [chat] }),
    isReady: () => true, tr: (_ru, en) => en, messageTextLimit: 12000, composerDraftAttachments: () => [],
    composerSendLocks: new Set(), composerKey: () => '7:1', localComposerDrafts: new Map(),
  });
  syncComposerState();
  const initialQueries = queries;
  assert.equal(messageTextLength('а🌟я'), 3);
  for (const text of ['a', 'ab', 'abc']) {
    messageInput.value = text;
    syncComposerState();
  }
  assert.equal(queries, initialQueries, 'Typing must not scan the message history for controls');
  assert.equal(disabledWrites, 1);
  assert.equal(placeholderWrites, 1);
  assert.equal(inputWrites, 1, 'Typing within the limit must not rewrite validity for every character');
  messageInput.value = 'a'.repeat(12001);
  syncComposerState();
  assert.equal(values.get('aria-invalid'), 'true');
  messageInput.value = 'abc';
  syncComposerState();
  assert.equal(values.get('aria-invalid'), 'false');
  chat.read_only = true;
  syncComposerState();
  assert.equal(disabled, true);
  assert.equal(disabledWrites, 2);
  chat.read_only = false;
  syncComposerState();
  assert.equal(disabled, false);
  assert.equal(disabledWrites, 3);
});
