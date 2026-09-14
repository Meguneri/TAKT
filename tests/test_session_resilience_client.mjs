import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('album stops before its next file when the signed-in account changes',async()=>{
 let finish;let uploads=0;
 const context=vm.createContext({serverState:{current_user:{id:1}},outboxSessionPaused:false,uploadOutboxAttachment:()=>{uploads++;return uploads===1?new Promise(resolve=>finish=resolve):Promise.resolve({});},renderOutboxItem(){}});
 vm.runInContext(section('  const sendOutboxItem =','  const scheduleOutboxFlush =')+'globalThis.send=sendOutboxItem;',context);
 const sending=context.send({type:'album',userId:1,attachments:[{},{}]});context.serverState={current_user:{id:2}};finish({});await assert.rejects(sending,e=>e.cancelled===true);assert.equal(uploads,1);
});
test('closing search during debounce cannot retain old results under the new query',()=>{
 let close;const context=vm.createContext({searchDialog:{open:false,addEventListener:(_name,fn)=>close=fn,querySelector:()=>({scrollTop:25})},retainedSearch:null,searchController:null,searchTimer:42,searchRequestToken:1,searchContextKey:()=> 'new query',window:{clearTimeout(){}}});
 vm.runInContext(section("  searchDialog.addEventListener('close',", "  searchDialog.addEventListener('keydown',"),context);close();assert.equal(context.retainedSearch,null);
});
test('an old realtime loop cannot clear the controller of its replacement',async()=>{
 const requests=[];const context=vm.createContext({AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:0,realtimeAbort:null,realtimeConnected:false,waitForClientOperation:operation=>operation,requestJson:()=>new Promise((_resolve,reject)=>requests.push(reject))});
 vm.runInContext(section('  const startRealtime =','  const composerKey =')+'globalThis.start=startRealtime;',context);
 context.start();context.realtimeRunning=false;context.start();const replacement=context.realtimeAbort;const error=Error('aborted');error.name='AbortError';requests[0](error);await new Promise(setImmediate);assert.equal(context.realtimeAbort,replacement);context.realtimeRunning=false;requests[1](error);await new Promise(setImmediate);
});
test('an unrequested realtime AbortError reconnects instead of silently falling back to polling',async()=>{
 let requests=0;const aborted=Error('transport suspended');aborted.name='AbortError';
 const context=vm.createContext({AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:4,realtimeAbort:null,realtimeConnected:true,realtimeEverConnected:true,realtimeReconnectPending:false,realtimeRetryMs:500,
  document:{hidden:false},navigator:{onLine:true},schedulePoll(){},poll(){},waitForClientOperation:operation=>operation,requestJson:()=>{requests++;return requests===1?Promise.reject(aborted):new Promise(()=>{});},wait:async()=>{},recordOperationalMetric(){},handleRealtimeEvents:async()=>{}});
 vm.runInContext(section('  const startRealtime =','  const composerKey =')+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);assert.equal(requests,2);assert.equal(context.realtimeRunning,true);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});
test('a failed realtime render retries from the previous cursor',async()=>{
 const urls=[];let processing=0;
 const context=vm.createContext({AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:4,realtimeAbort:null,realtimeConnected:false,realtimeEverConnected:false,realtimeReconnectPending:false,realtimeRetryMs:500,
  document:{hidden:false},navigator:{onLine:true},waitForClientOperation:operation=>operation,requestJson:url=>{urls.push(url);return urls.length===1?Promise.resolve({cursor:9,events:[{id:9}]}):new Promise(()=>{});},wait:async()=>{},recordOperationalMetric(){},handleRealtimeEvents:async()=>{processing++;throw Error('render failed');}});
 vm.runInContext(section('  const startRealtime =','  const composerKey =')+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);assert.equal(processing,1);assert.match(urls[1],/after=4&/);assert.equal(context.realtimeCursor,4);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});
test('a stalled realtime long poll is aborted and replaced',async()=>{
 let requests=0,cancellations=0,watchdogs=0;
 const context=vm.createContext({AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:2,realtimeAbort:null,realtimeConnected:true,realtimeEverConnected:true,realtimeReconnectPending:false,realtimeRetryMs:500,
  document:{hidden:false},navigator:{onLine:true},schedulePoll(){},poll(){},requestJson:()=>{requests++;return new Promise(()=>{});},waitForClientOperation:(operation,timeout,cancel)=>{assert.equal(timeout,30000);watchdogs++;if(watchdogs===1){cancel();cancellations++;return Promise.reject(Error('timeout'));}return operation;},wait:async()=>{},recordOperationalMetric(){},handleRealtimeEvents:async()=>{}});
 vm.runInContext(section('  const startRealtime =','  const composerKey =')+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);assert.equal(requests,2);assert.equal(cancellations,1);assert.equal(context.realtimeRunning,true);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});

test('the first realtime failure immediately enables fallback sync and keeps visible recovery prompt',async()=>{
 let requests=0,pollSchedules=0,polls=0,retryDelay=0;
 const context=vm.createContext({AbortController,realtimeRunning:false,realtimeGeneration:0,serverState:{},realtimeCursor:12,realtimeAbort:null,realtimeConnected:true,realtimeEverConnected:true,realtimeReconnectPending:false,realtimeRetryMs:8000,
  document:{hidden:false},navigator:{onLine:true},schedulePoll:()=>pollSchedules++,poll:()=>{polls++;},requestJson:()=>{requests++;return requests===1?Promise.reject(Error('weak network')):new Promise(()=>{});},waitForClientOperation:operation=>operation,wait:async delay=>{retryDelay=delay;},recordOperationalMetric(){},handleRealtimeEvents:async()=>{}});
 vm.runInContext(section('  const startRealtime =','  const composerKey =')+'globalThis.start=startRealtime;',context);
 context.start();await new Promise(setImmediate);
 assert.equal(pollSchedules,1);assert.equal(polls,1);assert.ok(retryDelay>=4000&&retryDelay<=4250);assert.equal(requests,2);
 context.realtimeRunning=false;context.realtimeAbort.abort();
});

test('safe JSON reads retry one transient failure and allow the native connect deadline',async()=>{
 let attempts=0,delay=0;const timeouts=[];
 const context=vm.createContext({AbortController,navigator:{onLine:true},Math,wait:async value=>{delay=value;},requestJson:()=>{attempts++;if(attempts===1){const error=Error('network');error.code='NETWORK_UNAVAILABLE';return Promise.reject(error);}return Promise.resolve({ok:true});},waitForClientOperation:(operation,timeout)=>{timeouts.push(timeout);return operation;}});
 vm.runInContext(section('  const requestStartupJson =','  const prepareDeviceKey =')+'globalThis.read=requestStartupJson;',context);
 assert.deepEqual(await context.read('/api/state'),{ok:true});assert.equal(attempts,2);assert.ok(delay>=250&&delay<=450);assert.deepEqual(timeouts,[20000,20000]);
});
