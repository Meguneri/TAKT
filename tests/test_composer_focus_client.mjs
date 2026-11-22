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
