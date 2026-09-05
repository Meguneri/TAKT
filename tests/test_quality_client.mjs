import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
function harness(){
 const copy={},retry={},notice={querySelector:s=>s==='button'?retry:copy};let pending;let timeout;
 const context=vm.createContext({AbortController,navigator:{onLine:true},serverState:null,app:{classList:{toggle(){}},querySelectorAll:()=>[notice]},tr:ru=>ru,fetch:(_url,{signal})=>new Promise((resolve,reject)=>{pending={resolve,reject,signal};}),waitForClientOperation:(op,_ms,cancel)=>{timeout=cancel;return op;}});
 vm.runInContext(section("  let connectionState =","  const requestJson =")+'globalThis.api={checkConnection,get:()=>connectionState};',context);
 return {context,notice,copy,retry,probe:()=>context.api.checkConnection(),get:()=>context.api.get(),pending:()=>pending,timeout:()=>timeout()};
}
test('offline state is immediate and makes no request',async()=>{const h=harness();h.context.navigator.onLine=false;await h.probe();assert.equal(h.get(),'offline');assert.equal(h.pending(),undefined);assert.match(h.copy.textContent,/Нет сети/);});
test('server failure is distinct from browser offline and retry recovers',async()=>{const h=harness();const p=h.probe();assert.equal(h.get(),'connecting');h.pending().reject(Error('network'));await p;assert.equal(h.get(),'unavailable');assert.equal(h.retry.disabled,false);const r=h.probe();h.pending().resolve({ok:true,json:async()=>({release:'test'})});await r;assert.equal(h.get(),'connected');assert.equal(h.notice.hidden,true);});
test('late success cannot erase a newer offline event',async()=>{const h=harness();const p=h.probe();const old=h.pending();h.context.navigator.onLine=false;await h.probe();old.resolve({ok:true,json:async()=>({release:'test'})});await p;assert.equal(h.get(),'offline');assert.equal(old.signal.aborted,true);});
test('connection probes coalesce and reject invalid captive portal responses',async()=>{const h=harness();const p=h.probe();const first=h.pending();await h.probe();assert.equal(h.pending(),first);first.resolve({ok:true,json:async()=>({html:'login'})});await p;assert.equal(h.get(),'unavailable');});
test('IME confirmation does not send a message',()=>{let handler,sent=0,prevented=0;const context=vm.createContext({messageInput:{addEventListener:(_n,fn)=>handler=fn},sendMessage:()=>sent++});vm.runInContext(section("  messageInput.addEventListener('keydown', (event) => {","  fileInput.addEventListener('change'"),context);handler({key:'Enter',isComposing:true,preventDefault:()=>prevented++});handler({key:'Enter',keyCode:229,preventDefault:()=>prevented++});assert.equal(sent,0);assert.equal(prevented,0);handler({key:'Enter',preventDefault:()=>prevented++});assert.equal(sent,1);});
test('sending an image as a file preserves original bytes without compression',async()=>{const original={name:'original.png',type:'image/png',size:100};let compressed=0;const context=vm.createContext({compressImageForUpload:async()=>{compressed++;return {...original,name:'small.jpg'};},readUploadMediaDimensions:async()=>null,crypto:{randomUUID:()=> 'id'},showToast(){},tr:ru=>ru,formatSize:String});vm.runInContext(section('  const prepareAttachmentForUpload =','  const uploadAttachment =')+'globalThis.prepare=prepareAttachmentForUpload;',context);const result=await context.prepare(original,'file');assert.equal(result.file,original);assert.equal(compressed,0);await context.prepare(original,'image');assert.equal(compressed,1);});

test('cancellation between album files prevents the next network upload',async()=>{
 let requests=0;const cancelled=new Set(['album']);
 const context=vm.createContext({cancelledUploadIds:cancelled,XMLHttpRequest:class{constructor(){requests++;}}});
 vm.runInContext(section('  const uploadOutboxAttachment =','  const requestOutboxJson =')+'globalThis.upload=uploadOutboxAttachment;',context);
 await assert.rejects(context.upload({clientId:'album'},()=>{},{},1,3),e=>e.cancelled===true);assert.equal(requests,0);
});

test('returning to visible UI refreshes calendar presence without refetching messages',()=>{
 const calls=[];const context=vm.createContext({document:{hidden:false},serverState:{chats:[{id:1},{id:2}]},syncChatCardStatus:id=>calls.push(id),refreshHeaderStatus:()=>calls.push('header')});
 vm.runInContext(section('  const refreshVisiblePresence =','  window.setInterval(refreshVisiblePresence')+'globalThis.refresh=refreshVisiblePresence;',context);
 context.refresh();assert.deepEqual(calls,[1,2,'header']);context.document.hidden=true;context.refresh();assert.equal(calls.length,3);
});

test('oversized original is rejected without discarding other draft files',()=>{
 class File{constructor(name,size,type){Object.assign(this,{name,size,type});}}
 const previous={id:'existing'};let result;const errors=[];
 const context=vm.createContext({File,activeChatId:1,messageInput:{disabled:false},composerDraftAttachments:()=>[previous],crypto:{randomUUID:()=> 'new'},composerAttachmentDrafts:{set:(_id,value)=>result=value},renderComposerAttachments(){},app:{querySelector:()=>null},persistDraft:async()=>{},mobileLayoutPreference:{matches:false},focusComposer(){},showToast:msg=>errors.push(msg),tr:ru=>ru});
 vm.runInContext(section('  const stageComposerFiles =','  const pasteClipboardFiles =')+'globalThis.stage=stageComposerFiles;',context);
 context.stage([new File('too-large.png',17*1024*1024,'image/png'),new File('keep.txt',10,'text/plain')],{asFile:true});
 assert.equal(result.length,2);assert.equal(result[0],previous);assert.equal(result[1].file.name,'keep.txt');assert.match(errors[0],/too-large.png/);
});
