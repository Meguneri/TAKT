import { mediaPreviews } from './helpers/image-context.mjs';
import {createMediaContext} from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const rowModuleSource = readFileSync(new URL('../static/js/message-rows.js', import.meta.url), 'utf8');
const clientLifecycleSource = readFileSync(new URL('../static/js/client-lifecycle.js', import.meta.url), 'utf8');
const messagePreviewsSource = readFileSync(new URL('../static/js/message-previews.js', import.meta.url), 'utf8');
const composerReplySource = readFileSync(new URL('../static/js/composer-reply.js', import.meta.url), 'utf8');
const linkInteractionsSource = readFileSync(new URL('../static/js/message-link-interactions.js', import.meta.url), 'utf8');
const composerInputSource = readFileSync(new URL('../static/js/composer-input.js', import.meta.url), 'utf8');
const connectionSource = readFileSync(new URL('../static/js/client-connection.js', import.meta.url), 'utf8');
const queueSource = readFileSync(new URL('../static/js/outbox-queue.js', import.meta.url), 'utf8');
const attachmentsSource = readFileSync(new URL('../static/js/composer-attachments.js', import.meta.url), 'utf8');
const attachmentsSection = (a, b) => attachmentsSource.slice(attachmentsSource.indexOf(a), attachmentsSource.indexOf(b, attachmentsSource.indexOf(a)));
const uploadSource = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const uploadSection = (a, b) => uploadSource.slice(uploadSource.indexOf(a), uploadSource.indexOf(b, uploadSource.indexOf(a)));
const outboxSource = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const navigationSource = readFileSync(new URL('../static/js/message-navigation.js', import.meta.url), 'utf8');
const sendSource = readFileSync(new URL('../static/js/composer-send.js', import.meta.url), 'utf8');
const stylesheet=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
function harness(){
 const noticeClasses=new Set();
 const appClasses=new Set();
 const node=()=>({setAttribute(name,value){this[name]=value;}});
 const copy=node(),detail=node(),icon=node(),retryLabel=node(),retry={...node(),querySelector:()=>retryLabel};
 const notice={hidden:true,dataset:{},querySelector:s=>({'button':retry,'[data-connection-copy]':copy,'[data-connection-detail]':detail,'[data-connection-icon]':icon})[s],classList:{contains:name=>noticeClasses.has(name),toggle:(name,force)=>force?noticeClasses.add(name):noticeClasses.delete(name)}};
 let pending;let timeout;let now=0;let nextTimer=0;const timers=new Map();
 const context=createMediaContext({AbortController,activeAnimations:new WeakMap(),playMotion:()=>null,window:{clearTimeout:id=>timers.delete(id),setTimeout:(callback,delay)=>{const id=++nextTimer;timers.set(id,{callback,at:now+delay});return id;}},navigator:{onLine:true},serverState:null,app:{classList:{toggle(name,on){if(on)appClasses.add(name);else appClasses.delete(name);}},querySelectorAll:()=>[notice]},tr:ru=>ru,fetch:(_url,{signal})=>new Promise((resolve,reject)=>{pending={resolve,reject,signal};}),waitForClientOperation:(op,_ms,cancel)=>{timeout=cancel;return op;}});
 context.cachedStartupPending = false;
 context.document = {hidden: false};
 vm.runInContext(connectionSource + `
   globalThis.api = window.TaktClientConnection({ ...globalThis, cancelMotion() {}, playMotion: (...args) => playMotion(...args), tr: (...args) => tr(...args), getUser: () => serverState?.current_user,
    isStartupPending: () => cachedStartupPending, hasQueuedMessages: () => !!globalThis.queued, poll: () => poll(), restartRealtime: () => restartRealtime(),
    scheduleOutboxFlush: () => scheduleOutboxFlush() });
 `, context);
 const advance=ms=>{now+=ms;for(const [id,timer] of timers){if(timer.at<=now){timers.delete(id);timer.callback();}}};
 return {context,notice,copy,detail,retry,advance,classes:noticeClasses,appClasses,render:state=>context.api.renderConnectionState(state),probe:()=>context.api.checkConnection(),get:()=>context.api.getConnectionState(),pending:()=>pending,timeout:()=>timeout()};
}
test('browser offline flag does not hide a reachable Takt server',async()=>{
 const h=harness();h.context.navigator.onLine=false;const p=h.probe();
 assert.equal(h.get(),'connecting');assert.ok(h.pending());
 h.pending().resolve({ok:true,json:async()=>({release:'test'})});await p;
 assert.equal(h.get(),'connected');
});

test('recent successful traffic skips a redundant probe but explicit retry always probes',async()=>{
 const h=harness();h.render('connected');
 h.context.TaktConnectionStatus.success();
 await h.probe();assert.equal(h.pending(),undefined);
 const retry=h.context.api.checkConnection({interactive:true});
 assert.ok(h.pending());h.pending().resolve({ok:true,json:async()=>({release:'test'})});await retry;
 h.context.TaktConnectionStatus.lastSuccess=0;
 const expired=h.probe();h.pending().resolve({ok:true,json:async()=>({release:'test'})});await expired;
});
test('a failed probe with browser offline flag still shows offline',async()=>{
 const h=harness();h.context.navigator.onLine=false;const p=h.probe();
 h.pending().reject(Error('network'));await p;
 assert.equal(h.get(),'offline');assert.match(h.copy.textContent,/Нет интернета/);
});

test('a failed connection retries itself and an ordinary successful API request clears a false offline indication',async()=>{
 const h=harness();const first=h.probe();h.pending().reject(Error('network'));await first;
 h.advance(2000);assert.equal(h.get(),'unavailable','Automatic retries keep the status text stable');
 h.pending().resolve({ok:true,json:async()=>({release:'test'})});await new Promise(setImmediate);assert.equal(h.get(),'connected');
 const stale=h.probe();h.context.TaktConnectionStatus.failure();assert.equal(h.get(),'unavailable');
 h.context.TaktConnectionStatus.success();assert.equal(h.get(),'connected');assert.equal(h.pending().signal.aborted,true);
 h.pending().reject(Error('late failure'));await stale;assert.equal(h.get(),'connected','An old failed probe cannot override a newer successful request');
});
test('server failure is distinct from browser offline and retry recovers',async()=>{const h=harness();const p=h.probe();assert.equal(h.get(),'connecting');h.pending().reject(Error('network'));await p;assert.equal(h.get(),'unavailable');assert.equal(h.retry.disabled,false);const r=h.probe();h.pending().resolve({ok:true,json:async()=>({release:'test'})});await r;assert.equal(h.get(),'connected');assert.equal(h.copy.textContent,'Снова на связи');h.advance(1800);assert.equal(h.notice.hidden,true);});
test('browser offline event shares the in-flight probe and accepts a real success',async()=>{
 const h=harness();const p=h.probe();const old=h.pending();h.context.navigator.onLine=false;
 await h.probe();assert.equal(h.pending(),old);
 old.resolve({ok:true,json:async()=>({release:'test'})});await p;
 assert.equal(h.get(),'connected');assert.equal(old.signal.aborted,false);
});
test('connection probes coalesce and reject invalid captive portal responses',async()=>{const h=harness();const p=h.probe();const first=h.pending();await h.probe();assert.equal(h.pending(),first);first.resolve({ok:true,json:async()=>({html:'login'})});await p;assert.equal(h.get(),'unavailable');});
test('recovery flushes the existing queue and resumes sync once, without opening a chat',async()=>{
 const h=harness(); const calls=[];
 Object.assign(h.context,{serverState:{current_user:{id:7}},realtimeRunning:false,scheduleOutboxFlush:()=>calls.push('queue'),poll:()=>calls.push('poll'),restartRealtime:()=>calls.push('realtime')});
 h.context.navigator.onLine=false;const disconnected=h.probe();h.pending().reject(Error('offline'));await disconnected;
 h.context.navigator.onLine=true;
 const recovered=h.probe();h.pending().resolve({ok:true,json:async()=>({release:'test'})});await recovered;
 assert.deepEqual(calls,['queue','poll','realtime']);
 const healthy=h.probe();h.pending().resolve({ok:true,json:async()=>({release:'test'})});await healthy;
 assert.deepEqual(calls,['queue','poll','realtime']);
});
test('connection status is one solid text line and only the main Takt mark rotates',()=>{
 const page=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
 assert.match(stylesheet,/\.connection-notice \{[^}]*position: relative;[^}]*width: 100%;[^}]*border-radius: 0;[^}]*background: var\(--surface-solid\);/s);
 assert.match(stylesheet,/\.connection-content > strong \{[^}]*overflow-wrap: anywhere;/);
 assert.match(stylesheet,/\.connection-notice button \{[^}]*width: 44px;[^}]*min-height: 44px;/);
 assert.doesNotMatch(stylesheet,/\.connection-notice\.is-compact/);
 assert.match(connectionSource,/element\.animate\(\[\{rotate:/);
 assert.doesNotMatch(page,/connection-brand/);
 assert.doesNotMatch(stylesheet,/\.list-panel, \.chat-panel \{ position: relative; \}/);
 assert.ok(stylesheet.lastIndexOf('.chat-panel { position: fixed;') > stylesheet.lastIndexOf('.chat-panel, .chat-header { position: relative;'), 'mobile fixed chat positioning must win the cascade');
});

test('a network relapse resumes the visible settling angle without snapping the mark',()=>{
 const animations=[];
 const element={animate(frames,options){const animation={frames,options,currentTime:350,cancelled:false,finished:new Promise(()=>{}),cancel(){this.cancelled=true;}};animations.push(animation);return animation;}};
 const context=createMediaContext({WeakMap,document:{hidden:false},motionPreference:{matches:false},app:{querySelectorAll:()=>[element]},window:{getComputedStyle:()=>({rotate:animations.length===2&&!animations[1].cancelled?'17deg':'0deg'})}});
 vm.runInContext(connectionSource.slice(connectionSource.indexOf('  const connectionBrandSpins ='), connectionSource.indexOf('  function canReachServer()'))+'globalThis.sync=syncConnectionBrandAnimation;',context);
 context.sync(true);context.sync(false);
 assert.equal(animations[1].frames[0].rotate,'30deg');
 assert.equal(animations[1].frames[1].rotate,'0deg');
 context.sync(true);assert.equal(animations[2].frames[0].rotate,'17deg');
 context.motionPreference.matches=true;context.sync(true);assert.equal(animations[2].cancelled,true);
});
test('IME confirmation and mobile Enter do not send a message',()=>{
 const handlers={};let sent=0,prevented=0,stopped=0,backs=0;
 const context=createMediaContext({Date,messageInput:{value:'',addEventListener:(name,fn,options)=>{handlers[name]=fn;if(name==='keydown')assert.equal(options,true,'Application send keys run before ProseMirror consumes Enter');}},sendMessage:()=>sent++,mobileLayoutPreference:{matches:false},composerIsComposing:false,composerCompositionEndedAt:0,replyTarget:null,composerDraftAttachments:()=>[],window:{matchMedia:()=>({matches:true})},latestEditableOwnMessage:()=>null});
 context.document={querySelector:()=>null};context.handleNativeBack=()=>{backs++;return true;};
 vm.runInContext("const getReplyTarget = () => replyTarget;\n" + composerInputSource.slice(composerInputSource.indexOf("    messageInput.addEventListener('compositionstart'"), composerInputSource.indexOf("    fileInput.addEventListener('change'")),context);
 const keydown=(properties={})=>handlers.keydown({key:'Enter',defaultPrevented:false,preventDefault(){this.defaultPrevented=true;prevented++;},stopImmediatePropagation(){stopped++;},...properties});
 keydown({isComposing:true});
 keydown({keyCode:229});
 handlers.compositionstart(); keydown();
 handlers.compositionend(); keydown();
 assert.equal(sent,0); assert.equal(prevented,0);assert.equal(stopped,0);
 context.composerCompositionEndedAt=0; context.mobileLayoutPreference.matches=true;
 keydown();
 assert.equal(sent,0); assert.equal(prevented,0);assert.equal(stopped,0);
 context.mobileLayoutPreference.matches=false;
 keydown({defaultPrevented:true});assert.equal(sent,0,'A formatting menu owns an already handled Enter');
 keydown();
 assert.equal(sent,1); assert.equal(prevented,1);assert.equal(stopped,1,'A sent Enter must not also create a ProseMirror paragraph');
 keydown({key:'Escape'});
 assert.equal(backs,1,'Escape reaches the app back stack before the rich editor consumes it');
 assert.equal(prevented,2);assert.equal(stopped,2);
 keydown({key:'Escape',defaultPrevented:true});assert.equal(backs,1,'A selection menu owns an already handled Escape');
});

test('selection inside a message suppresses app actions while unrelated selection does not',()=>{
 const row={contains:(node)=>node==='inside'};
 let selection={isCollapsed:false,toString:()=> 'selected',rangeCount:1,getRangeAt:()=>({commonAncestorContainer:'inside',intersectsNode:()=>true})};
 const context=createMediaContext({window:{getSelection:()=>selection}});
 vm.runInContext(linkInteractionsSource+'globalThis.selected=window.TaktMessageLinkInteractions(globalThis).hasSelectedTextWithin;',context);
 assert.equal(context.selected(row),true);
 selection={...selection,getRangeAt:()=>({commonAncestorContainer:'outside',intersectsNode:()=>false})};
 assert.equal(context.selected(row),false);
 selection={...selection,isCollapsed:true}; assert.equal(context.selected(row),false);
});

test('text interaction keeps the 12000-character limit, long quotes and source loading coherent',()=>{
 assert.match(readFileSync(new URL('../static/js/message-delivery.js',import.meta.url),'utf8'),/const messageTextLimit = 12000/);
 assert.doesNotMatch(readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8'),/data-message-input[^>]*maxlength=/);
 assert.match(sendSource,/messageTextLength\(snapshot\.body\) > messageTextLimit/);
 assert.match(composerReplySource,/jumpToReplySource\(String\(quote\.dataset\.replyId\), quote\)/);
 assert.match(navigationSource,/openChat\(chatId, false, true, true, targetId\)/);
 assert.match(navigationSource,/if \(!focusConversationMessage\(source, false\)\)/);
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 assert.match(css,/\.replying small \{[^}]*-webkit-line-clamp: 2/);
 assert.match(css,/\.message-body \{[^}]*overflow-wrap: anywhere[^}]*white-space: pre-wrap/);
});

test('reply and chat previews render real media instead of raw attachment names',()=>{
 assert.match(mediaPreviews,/const compactMediaPreview =/);
 assert.match(rowModuleSource,/message\.reply, 'message-quote-preview'/);
 assert.match(composerReplySource,/data-replying-media/);
 assert.match(messagePreviewsSource,/const compactMessagePreviewText =/);
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 assert.match(css,/\.message-quote-preview/);
 assert.match(css,/\.chat-card-media-thumb/);
});
test('fast initial connections stay silent while slow connections become visible',async()=>{
 const h=harness();const p=h.probe();h.advance(1000);assert.equal(h.notice.hidden,true);
 h.pending().resolve({ok:true,json:async()=>({release:'test'})});await p;
 h.advance(3000);assert.equal(h.notice.hidden,true);
 const slow=harness();const pending=slow.probe();slow.advance(1200);
 assert.equal(slow.notice.hidden,false);assert.equal(slow.retry.disabled,true);
 slow.pending().resolve({ok:true,json:async()=>({release:'test'})});await pending;
 assert.equal(slow.notice.hidden,true);
});
test('connection line stays readable and retryable through a long outage',()=>{
 const h=harness();h.render('offline');h.advance(4000);h.render('offline');h.advance(1200);
 assert.equal(h.classes.has('is-compact'),false);assert.equal(h.copy.textContent,'Нет интернета');
 assert.equal(h.retry.hidden,false);assert.equal(h.retry.disabled,false);assert.notEqual(h.detail['aria-hidden'],'true');
 assert.equal(h.retry.title,'Подключимся автоматически');
 assert.equal(h.detail.textContent,h.retry.title);
 const pending=harness(); pending.context.queued=true;pending.render('offline');
 assert.match(pending.retry.title,/очереди/);
 pending.context.queued=false;pending.render('unavailable');
 assert.doesNotMatch(pending.retry.title,/очереди/);
 assert.ok(h.appClasses.has('is-connection-lost'));
 h.render('connecting');h.render('unavailable');assert.equal(h.classes.has('is-compact'),false);
 assert.ok(h.appClasses.has('is-connection-lost'));
 h.render('connected');assert.ok(!h.appClasses.has('is-connection-lost'));
});
test('a new outage cancels success dismissal and a delayed connecting reveal',()=>{
 const h=harness();h.render('offline');h.render('connected');h.advance(1000);h.render('offline');h.advance(3000);
 assert.equal(h.notice.hidden,false);assert.equal(h.copy.textContent,'Нет интернета');
 const fast=harness();fast.render('connecting');fast.render('connected');fast.advance(2000);assert.equal(fast.notice.hidden,true);
});
test('a completed recovery fade cannot hide a more recent offline warning',()=>{
 const h=harness();let finish;
 h.context.playMotion=()=>({addEventListener:(_name,callback)=>{finish=callback;}});
 h.render('offline');h.render('connected');h.advance(1800);h.render('offline');finish();
 assert.equal(h.notice.hidden,false);assert.equal(h.get(),'offline');
});
test('locale refresh updates an offline line without hiding its detail or retry',()=>{
 const h=harness();h.render('offline');h.advance(5200);h.context.tr=(_ru,en)=>en;
 h.context.api.renderConnectionState('offline',{refresh:true});
 assert.equal(h.copy.textContent,'You’re offline');assert.equal(h.classes.has('is-compact'),false);
 assert.equal(h.retry.disabled,false);assert.equal(h.notice.hidden,false);
});

test('online and last-seen text occupy the same chat-card status track',()=>{
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 const rule=css.match(/\.view-card-copy > \.chat-card-status \{([^}]*)\}/)?.[1] || '';
 assert.match(rule,/display: block/);
 assert.match(rule,/inline-size: 100%/);
 assert.match(rule,/block-size: 1\.2em/);
 assert.match(rule,/min-block-size: 1\.2em/);
 assert.match(rule,/max-block-size: 1\.2em/);
 assert.match(rule,/white-space: nowrap/);
 const listSource=readFileSync(new URL('../static/js/conversation-list.js',import.meta.url),'utf8');
 assert.match(listSource,/if \(status\) renderChatCardStatus\(status, state\)/);
});
test('sending an image as a file preserves original bytes without compression',async()=>{const original={name:'original.png',type:'image/png',size:100};let compressed=0;const context=createMediaContext({compressImageForUpload:async()=>{compressed++;return {...original,name:'small.jpg'};},readUploadMediaDimensions:async()=>null,crypto:{randomUUID:()=> 'id'},showToast(){},tr:ru=>ru,formatSize:String});vm.runInContext(uploadSection('  const prepareAttachmentForUpload =','  const uploadAttachment =')+'globalThis.prepare=prepareAttachmentForUpload;',context);const result=await context.prepare(original,'file');assert.equal(result.file,original);assert.equal(compressed,0);await context.prepare(original,'image');assert.equal(compressed,1);});

test('Apple WebKit detaches IndexedDB blobs before building multipart uploads',async()=>{
 const context=createMediaContext({navigator:{userAgent:'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15'},Blob,File,Date,tr:(_ru,en)=>en});
 vm.runInContext(outboxSection('  const appleWebKitUpload =', '  const uploadOutboxAttachment =')+'globalThis.materialize=materializeUploadBlob;',context);
 const original=new File([Uint8Array.from([1,2,3,4])],'photo.png',{type:'image/png',lastModified:123});
 const copied=await context.materialize(original,'photo.png');
 assert.notEqual(copied,original);assert.equal(copied.name,'photo.png');assert.equal(copied.type,'image/png');assert.equal(copied.size,4);
 assert.deepEqual([...new Uint8Array(await copied.arrayBuffer())],[1,2,3,4]);
 assert.match(outboxSection('  const uploadOutboxAttachment =', '  const requestOutboxJson ='),/const uploadFile = await materializeUploadBlob\(attachment\.file, attachment\.fileName\)/);
});

test('Android verifies an ordinary photo before multipart encoding and identifies an unreadable file',async()=>{
 const context=createMediaContext({navigator:{userAgent:'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36'},Blob,File,Date,tr:ru=>ru});
 vm.runInContext(outboxSection('  const appleWebKitUpload =', '  const uploadOutboxAttachment =')
   +'globalThis.materialize=materializeUploadBlob; globalThis.verified=preparedComposerUploadBlobs;',context);
 const original=new File([Uint8Array.from([1,2,3])],'photo.jpg',{type:'image/jpeg'});
 const copied=await context.materialize(original,'photo.jpg');
 assert.notEqual(copied,original);assert.equal(await copied.text(),'\x01\x02\x03');
 context.verified.add(copied);
 assert.equal(await context.materialize(copied,'photo.jpg'),copied,'Reuse the bytes already detached while attaching');
 class BrokenBlob extends Blob { async arrayBuffer(){throw new Error('picker lost access');} }
 await assert.rejects(context.materialize(new BrokenBlob(['photo'],{type:'image/jpeg'}),'photo.jpg'),
  error=>error.code==='LOCAL_FILE_UNREADABLE'&&error.status===422);
});

test('cancellation between album files prevents the next network upload',async()=>{
 let requests=0;const cancelled=new Set(['album']);
 const context=createMediaContext({cancelledUploadIds:cancelled,XMLHttpRequest:class{constructor(){requests++;}},navigator:{userAgent:'Android'},Blob,File});
 vm.runInContext(outboxSection('  const uploadOutboxAttachment =', '  const requestOutboxJson =')+'globalThis.upload=uploadOutboxAttachment;',context);
 await assert.rejects(context.upload({clientId:'album'},()=>{},{},1,3),e=>e.cancelled===true);assert.equal(requests,0);
});

test('returning to visible UI refreshes calendar presence without refetching messages',()=>{
 const calls=[];const context=createMediaContext({
   document:{hidden:false,addEventListener(){}}, syncVisibleChatCardStatuses:()=>calls.push('cards'),
   refreshHeaderStatus:()=>calls.push('header'), syncBrandVisibility(){}, checkConnection(){},
   window:{addEventListener(){},setInterval(fn,ms){if(ms===60000) context.refresh=fn;}},
 });
 vm.runInContext(clientLifecycleSource+'window.TaktClientLifecycle(globalThis).bindClientLifecycle();',context);
 context.refresh();assert.deepEqual(calls,['cards','header']);context.document.hidden=true;context.refresh();assert.equal(calls.length,2);
});

test('oversized original is rejected without discarding other draft files',()=>{
 class File{constructor(name,size,type){Object.assign(this,{name,size,type});}}
 const previous={id:'existing'};let result;const errors=[];
 const context=createMediaContext({File,androidBlobStorage:false,activeChatId:1,messageInput:{disabled:false},composerDraftAttachments:()=>[previous],crypto:{randomUUID:()=> 'new'},composerAttachmentDrafts:{set:(_id,value)=>result=value},renderComposerAttachments(){},app:{querySelector:()=>null},persistDraft:async()=>{},mobileLayoutPreference:{matches:false},focusComposer(){},showToast:msg=>errors.push(msg),tr:ru=>ru});
 Object.assign(context,{composerKey: id=>String(id), composerPreparationStates:new Map(), localComposerDrafts:new Map()});
 vm.runInContext(attachmentsSection('  const composerAttachmentLimit =','  const attachmentControlSelector =')+'const getChatId = () => activeChatId; globalThis.stage=stageComposerFiles;',context);
 context.stage([new File('too-large.png',101*1024*1024,'image/png'),new File('keep.txt',10,'text/plain')],{asFile:true});
 assert.equal(result.length,2);assert.equal(result[0],previous);assert.equal(result[1].file.name,'keep.txt');assert.match(errors[0],/too-large.png/);
});

test('cancelling an active upload keeps the durable item ready for retry',async()=>{
 const item={clientId:'media-1',chatId:4,status:'sending',attachments:[{uploadState:'uploading'}],uploadIndex:1};let saved=null,rendered=null,aborted=0;
 const context=createMediaContext({serverState:{current_user:{id:7}},listOutboxItems:async()=>[item],cancelledUploadIds:new Set(),activeUploadRequests:new Map([['media-1',{abort:()=>aborted++}]]),putOutboxItem:async value=>saved=value,renderOutboxItem:value=>rendered=value,outboxFlushPromise:Promise.resolve(),tr:ru=>ru});
 vm.runInContext(queueSource+'globalThis.cancel=window.TaktOutboxQueue({...globalThis,getState:()=>serverState}).cancelOutboxItem;',context);
 await context.cancel('media-1');
 assert.equal(aborted,1);assert.equal(saved,item);assert.equal(rendered,item);assert.equal(item.status,'failed');assert.equal(item.attachments[0].uploadState,'failed');assert.match(item.error,/можно повторить/);
});

test('upload status distinguishes queue, offline wait and album progress',()=>{
 const context=createMediaContext({navigator:{onLine:true},tr:(ru,en)=>ru,canReachServer:()=>context.navigator.onLine||context.provenConnection});
 vm.runInContext(rowModuleSource.slice(rowModuleSource.indexOf('  const messageUploadStatusLabel ='), rowModuleSource.indexOf('  const rowStateSignatures ='))+'globalThis.label=messageUploadStatusLabel;',context);
 assert.equal(context.label({queued:true}),'В очереди');
 context.navigator.onLine=false;assert.equal(context.label({queued:true}),'Ждёт сети');
 context.provenConnection=true;assert.equal(context.label({queued:true}),'В очереди');
 assert.equal(context.label({upload_progress:42,upload_index:2,upload_total:3}),'Файл 2/3 · 42%');
 const photo={queued:true,upload_index:2,attachments:[{kind:'video'},{kind:'image'}],send_error:'Не удалось загрузить фото 2 из 2. Сбой сети.'};
 assert.equal(context.label(photo),'Повторим отправку');
 context.provenConnection=false;
 assert.equal(context.label(photo),'Ждёт сети');
 context.provenConnection=true;
 assert.equal(context.label({...photo,queued:false,upload_progress:17}),'17%');
 assert.equal(context.label({...photo,upload_index:1}),'В очереди');
});
