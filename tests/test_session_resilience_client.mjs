import { clientRequestsSource, workflowSection } from './helpers/client-workflows.mjs';
import { initRealtime } from './helpers/realtime-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const outboxSource = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const searchSource=readFileSync(new URL('../static/js/message-search.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('album stops before its next file when the signed-in account changes',async()=>{
 let finish;let uploads=0;
 const context=vm.createContext({serverState:{current_user:{id:1}},outboxSessionPaused:false,uploadOutboxAttachment:()=>{uploads++;return uploads===1?new Promise(resolve=>finish=resolve):Promise.resolve({});},putOutboxItem:async()=>{},renderOutboxItem(){}});
 context.getUserId = () => context.serverState?.current_user?.id;
 context.isSessionPaused = () => context.outboxSessionPaused;
 vm.runInContext(outboxSection('  const albumUploadProgress =', '\n  return {')+'globalThis.send=sendOutboxItem;',context);
 const sending=context.send({type:'album',userId:1,attachments:[{},{}]});context.serverState={current_user:{id:2}};finish({});await assert.rejects(sending,e=>e.cancelled===true);assert.equal(uploads,1);
});
test('album retry skips confirmed photos and persists each newly completed position',async()=>{
 const uploaded=[],persisted=[];
 const context=vm.createContext({serverState:{current_user:{id:1}},outboxSessionPaused:false,
  uploadOutboxAttachment:async (_item,_progress,attachment,position)=>{uploaded.push({id:attachment.clientId,position});return {message:{id:42}};},
  putOutboxItem:async item=>persisted.push(item.attachments.map(attachment=>attachment.uploadState)),renderOutboxItem(){}});
 context.getUserId = () => context.serverState?.current_user?.id;
 context.isSessionPaused = () => context.outboxSessionPaused;
 vm.runInContext(outboxSection('  const albumUploadProgress =', '\n  return {')+'globalThis.send=sendOutboxItem;',context);
 const item={type:'album',userId:1,attachments:[
  {clientId:'photo-1',uploadState:'sent'},
  {clientId:'photo-2',uploadState:'queued'},
  {clientId:'photo-3',uploadState:'queued'},
 ]};
 await context.send(item);
 assert.deepEqual(uploaded,[{id:'photo-2',position:1},{id:'photo-3',position:2}]);
 assert.deepEqual(persisted,[['sent','sent','queued'],['sent','sent','sent']]);
 uploaded.length = 0;
 assert.equal((await context.send(item)).message.id, 42);
 assert.deepEqual(uploaded,[{id:'photo-3',position:2}]);
});
test('the outbox replays staged photos if the final response does not confirm the album',async()=>{
 const context=vm.createContext({serverState:{current_user:{id:1}},outboxSessionPaused:false,
  uploadOutboxAttachment:async()=>({message:null,staged:true}),tr:(_ru,en)=>en,
  putOutboxItem:async()=>{},renderOutboxItem(){}});
 context.getUserId = () => context.serverState?.current_user?.id;
 context.isSessionPaused = () => context.outboxSessionPaused;
 vm.runInContext(outboxSection('  const albumUploadProgress =', '\n  return {')+'globalThis.send=sendOutboxItem;',context);
 const item={type:'album',userId:1,attachments:[
  {clientId:'photo-1',uploadState:'sent',uploadProgress:100},
  {clientId:'photo-2',uploadState:'queued'},
 ]};
 await assert.rejects(context.send(item), /not confirmed/);
 assert.deepEqual(item.attachments.map(part=>[part.uploadState,part.uploadProgress]),[['queued',0],['queued',0]]);
});
test('manual album retry preserves already confirmed photos',async()=>{
 const item={clientId:'album-1',type:'album',attachments:[
  {clientId:'photo-1',uploadState:'sent',uploadProgress:100},
  {clientId:'photo-2',uploadState:'failed',uploadProgress:35},
 ]};
 const context=vm.createContext({cancelledUploadIds:new Set(),serverState:{current_user:{id:1}},
  listOutboxItems:async()=>[item],putOutboxItem:async()=>{},renderOutboxItem(){},window:{clearTimeout(){},setTimeout:()=>1}});
 const queueSource = readFileSync(new URL('../static/js/outbox-queue.js', import.meta.url), 'utf8');
 vm.runInContext(queueSource + 'globalThis.retry = window.TaktOutboxQueue({ ...globalThis, isPaused: () => true, getState: () => serverState }).retryOutboxItem;', context);
 await context.retry('album-1');
 assert.deepEqual(item.attachments.map(attachment=>attachment.uploadState),['sent','queued']);
 assert.equal(item.attachments[0].uploadProgress,100);
});
test('closing search during debounce cannot retain old results under the new query',()=>{
 let close;const context=vm.createContext({searchDialog:{open:false,addEventListener:(_name,fn)=>close=fn,querySelector:()=>({scrollTop:25})},retainedSearch:null,searchController:null,searchTimer:42,searchRequestToken:1,searchContextKey:()=> 'new query',window:{clearTimeout(){}}});
 const from=searchSource.indexOf("  searchDialog.addEventListener('close',");
 vm.runInContext(searchSource.slice(from,searchSource.indexOf("  searchDialog.addEventListener('keydown',",from)),context);close();assert.equal(context.retainedSearch,null);
});
test('an old realtime loop cannot clear the controller of its replacement',async()=>{
 const requests=[];const context=vm.createContext({cachedStartupPending:false,AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:0,realtimeAbort:null,realtimeConnected:false,waitForClientOperation:operation=>operation,requestJson:()=>new Promise((_resolve,reject)=>requests.push(reject))});
 vm.runInContext(initRealtime+'globalThis.start=startRealtime;',context);
 context.start();context.realtimeRunning=false;context.start();const replacement=context.realtimeAbort;const error=Error('aborted');error.name='AbortError';requests[0](error);await new Promise(setImmediate);assert.equal(context.realtimeAbort,replacement);context.realtimeRunning=false;requests[1](error);await new Promise(setImmediate);
});
test('a page that finishes rendering after restart cannot advance the new stream cursor', async () => {
 const urls = [];
 let finishPage;
 const oldPage = new Promise(resolve => { finishPage = resolve; });
 const context = vm.createContext({ AbortController, serverState: {}, realtimeRunning: false, realtimeCursor: 4,
  waitForClientOperation: promise => promise,
  requestJson: url => { urls.push(url); return urls.length === 1 ? Promise.resolve({ cursor: 9, events: [{ id: 9 }] }) : new Promise(() => {}); },
  handleRealtimeEvents: () => oldPage,
 });
 vm.runInContext(initRealtime + 'globalThis.start=startRealtime;globalThis.restart=restartRealtime;', context);
 context.start();
 await new Promise(setImmediate);
 context.restart();
 const controller = context.realtimeAbort;
 finishPage(null);
 await new Promise(setImmediate);
 assert.match(urls[1], /after=4&/);
 assert.equal(context.realtimeCursor, 4);
 assert.equal(context.realtimeAbort, controller);
});

test('an unrequested realtime AbortError reconnects instead of silently falling back to polling',async()=>{
 let requests=0;const aborted=Error('transport suspended');aborted.name='AbortError';
 const context=vm.createContext({cachedStartupPending:false,AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:4,realtimeAbort:null,realtimeConnected:true,realtimeEverConnected:true,realtimeReconnectPending:false,realtimeRetryMs:500,
  document:{hidden:false},navigator:{onLine:true},schedulePoll(){},poll(){},waitForClientOperation:operation=>operation,requestJson:()=>{requests++;return requests===1?Promise.reject(aborted):new Promise(()=>{});},wait:async()=>{},recordOperationalMetric(){},handleRealtimeEvents:async()=>{}});
 vm.runInContext(initRealtime+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);assert.equal(requests,2);assert.equal(context.realtimeRunning,true);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});
test('a failed realtime render retries from the previous cursor',async()=>{
 const urls=[];let processing=0;
 const context=vm.createContext({cachedStartupPending:false,AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:4,realtimeAbort:null,realtimeConnected:false,realtimeEverConnected:false,realtimeReconnectPending:false,realtimeRetryMs:500,
  packagedDesktop:false,catchupNotification:null,catchupNotificationTimer:0,
  document:{hidden:false},navigator:{onLine:true},waitForClientOperation:operation=>operation,requestJson:url=>{urls.push(url);return urls.length===1?Promise.resolve({cursor:9,events:[{id:9}]}):new Promise(()=>{});},wait:async()=>{},recordOperationalMetric(){},handleRealtimeEvents:async()=>{processing++;throw Error('render failed');}});
 vm.runInContext(initRealtime+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);assert.equal(processing,1);assert.match(urls[1],/after=4&/);assert.equal(context.realtimeCursor,4);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});
test('a stalled realtime long poll is aborted and replaced',async()=>{
 let requests=0,cancellations=0,watchdogs=0;
 const context=vm.createContext({cachedStartupPending:false,AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:2,realtimeAbort:null,realtimeConnected:true,realtimeEverConnected:true,realtimeReconnectPending:false,realtimeRetryMs:500,
  document:{hidden:false},navigator:{onLine:true},schedulePoll(){},poll(){},requestJson:()=>{requests++;return new Promise(()=>{});},waitForClientOperation:(operation,timeout,cancel)=>{assert.equal(timeout,30000);watchdogs++;if(watchdogs===1){cancel();cancellations++;return Promise.reject(Error('timeout'));}return operation;},wait:async()=>{},recordOperationalMetric(){},handleRealtimeEvents:async()=>{}});
 vm.runInContext(initRealtime+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);assert.equal(requests,2);assert.equal(cancellations,1);assert.equal(context.realtimeRunning,true);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});

test('the first realtime failure immediately enables fallback sync and keeps visible recovery prompt',async()=>{
 let requests=0,pollSchedules=0,polls=0,retryDelay=0;
 const context=vm.createContext({cachedStartupPending:false,AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:12,realtimeAbort:null,realtimeConnected:true,realtimeEverConnected:true,realtimeReconnectPending:false,realtimeRetryMs:8000,
  document:{hidden:false},navigator:{onLine:true},schedulePoll:()=>pollSchedules++,poll:()=>{polls++;},requestJson:()=>{requests++;return requests===1?Promise.reject(Error('weak network')):new Promise(()=>{});},waitForClientOperation:operation=>operation,wait:async delay=>{retryDelay=delay;},recordOperationalMetric(){},handleRealtimeEvents:async()=>{}});
 vm.runInContext(initRealtime+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);
 assert.equal(pollSchedules,1);assert.equal(polls,1);assert.ok(retryDelay>=4000&&retryDelay<=4250);assert.equal(requests,2);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});

test('safe JSON reads retry one transient failure and allow the native connect deadline',async()=>{
 let attempts=0,delay=0;const timeouts=[];
 const context=vm.createContext({AbortController,navigator:{onLine:true},canReachServer:()=>true,Math,wait:async value=>{delay=value;},requestJson:()=>{attempts++;if(attempts===1){const error=Error('network');error.code='NETWORK_UNAVAILABLE';return Promise.reject(error);}return Promise.resolve({ok:true});},waitForClientOperation:(operation,timeout)=>{timeouts.push(timeout);return operation;}});
 vm.runInContext(workflowSection(clientRequestsSource, "  const startupJsonRequests =", "  return { requestJson")+'globalThis.read=requestStartupJson;',context);
 assert.deepEqual(await context.read('/api/state'),{ok:true});assert.equal(attempts,2);assert.ok(delay>=250&&delay<=450);assert.deepEqual(timeouts,[20000,20000]);
});


test('a concurrent 401 using the previous password cookie cannot sign out a rotated session', async () => {
  for (const changed of [true, false]) {
    const session = { startupViewGeneration: 1, csrfToken: 'old' };
    const pending = new Map();
    const window = {};
    let signOuts = 0;
    vm.runInNewContext(clientRequestsSource, {
      window, Headers, FormData, DOMException, fetch: (url) => new Promise(resolve => pending.set(url, resolve)),
    });
    const { requestJson, requestPasswordChange } = window.TaktClientRequests({
      session, getDevicePublicKey: () => '', tr: (ru) => ru,
      showAuth: () => { signOuts++; }, setAuthMode() {}, authError: {},
      app: { querySelector: () => ({}) },
    });
    const state = requestJson('/api/state');
    const password = requestPasswordChange({ method: 'POST' });
    const stateRejected = assert.rejects(state, changed ? { name: 'AbortError' } : { status: 401 });
    const passwordRejected = changed ? password : assert.rejects(password, { status: 403 });
    const respond = (path, status, data) => pending.get(path)({ status, ok: status < 400, headers: new Headers(), json: async () => data });
    respond('/api/state', 401, { code: 'SESSION_REVOKED' });
    await new Promise(setImmediate);
    assert.equal(signOuts, 0, 'The old response must wait for credential rotation before acting');
    respond('/api/account/password', changed ? 200 : 403, changed ? { csrf_token: 'new' } : {});
    await Promise.all([stateRejected, passwordRejected]);
    assert.equal(session.csrfToken, changed ? 'new' : 'old');
    assert.equal(signOuts, changed ? 0 : 1);
  }
});
