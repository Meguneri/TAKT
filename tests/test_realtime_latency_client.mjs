import { clientStateSource, workflowStateBindings } from './helpers/client-workflows.mjs';
import { initRefresh } from './helpers/realtime-context.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('Android posts before portrait I/O and only silently refreshes the original active notification',()=>{
  const android=readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/TaktFirebaseMessagingService.kt',import.meta.url),'utf8');
  const render=android.slice(android.indexOf('  private fun showNotification('),android.indexOf('  private fun cachedNotificationAvatar('));
  const post=render.indexOf('.notify(notificationTag, notificationId, notification)');
  const work=render.indexOf('avatarUpdates.execute');
  const fetch=render.indexOf('val avatar = notificationAvatar(');
  assert.ok(post>=0 && work>post && fetch>work);
  assert.match(render.slice(fetch),/synchronized\(NotificationReadState\)[\s\S]*activeNotifications[\s\S]*NotificationAvatarPolicy\.canRefresh[\s\S]*showNotification\(data, avatar, true, postedAt, channelId\)/);
  assert.match(render,/NotificationReadState\.alreadyRead/);
  assert.match(render,/\.setOnlyAlertOnce\(refresh\)/);
  assert.match(render,/\.setWhen\(postedAt\)/);
});

test('desktop notification bursts share portrait work and a failed portrait can be retried',async()=>{
  let calls=0,release;
  class Reader { readAsDataURL(){this.result='data:image/png;base64,YQ==';this.onload();} }
  const context=vm.createContext({packagedMac:false,packagedDesktop:true,document:{querySelectorAll:()=>[]},FileReader:Reader,fetch:()=>{calls++;return new Promise(resolve=>release=resolve);}});
  const delivery=readFileSync(new URL('../static/js/native-notifications.js',import.meta.url),'utf8');
  const start=delivery.indexOf('  const nativeNotificationAvatar =');
  vm.runInContext(delivery.slice(start,delivery.indexOf('  const desktopNativeSoundSupported =',start))+'globalThis.avatar=nativeNotificationAvatar;',context);
  const first=context.avatar('/portrait'),second=context.avatar('/portrait');
  assert.equal(calls,1);release({ok:true,blob:async()=>({type:'image/png',size:16})});
  assert.equal(await first,await second);
  await context.avatar('/portrait');assert.equal(calls,1);
  const failed=context.avatar('/missing');release({ok:false});assert.equal(await failed,'');
  const retry=context.avatar('/missing');assert.equal(calls,3);release({ok:false});await retry;
});

test('a newer state snapshot cannot acknowledge realtime events that have not been handled',async()=>{
  const context=vm.createContext({cachedStartupPending:false,Number,Math,realtimeCursor:5,realtimeRunning:true,
    serverState:{current_user:{id:1}},accountReset:false,stateCommittedSequence:0,
    beginStateRequest:()=>1,stateSnapshotCanCommit:()=>true,captureCurrentList:()=>null,preserveAcknowledgedReads(){},
    requestStartupJson:async()=>({current_user:{id:1},event_cursor:10})});
  const start=clientStateSource.indexOf('  const loadState =');
  context.realtime = context;
  vm.runInContext(workflowStateBindings + clientStateSource.slice(start,clientStateSource.indexOf('    const activeChatIsVisible =',start))+'return nextState;};globalThis.load=loadState;',context);
  await context.load();assert.equal(context.realtimeCursor,5,'Only handled events can move a running stream cursor');
  context.realtimeRunning=false;
  context.stateCommittedSequence=2;
  await context.load();assert.equal(context.realtimeCursor,5,'A stale request cannot move the initial cursor');
  context.stateCommittedSequence=0;
  await context.load();assert.equal(context.realtimeCursor,10,'Initial bootstrap still starts from the loaded snapshot');
});

test('browser push is delivered while badge updating stalls or fails',async()=>{
  const worker=readFileSync(new URL('../static/js/service-worker.js',import.meta.url),'utf8');
  for(const visible of [false,true])for(const fails of [false,true]){
    const handlers={},shown=[],posted=[];let finishBadge;
    const badge=new Promise((resolve,reject)=>{finishBadge=()=>fails?reject(new Error('Badge unavailable')):resolve();});
    const context=vm.createContext({Promise,self:{addEventListener:(name,handler)=>handlers[name]=handler,
      clients:{matchAll:async()=>visible?[{visibilityState:'visible',postMessage:value=>posted.push(value)}]:[]},
      registration:{setAppBadge:()=>badge,showNotification:async(...args)=>shown.push(args)}}});
    vm.runInContext(worker,context);
    let task;handlers.push({data:{json:()=>({title:'Антон',body:'Сообщение',chat_id:7,badge_count:2,avatar_url:'/portrait'})},waitUntil:value=>task=value});
    await tick();
    assert.equal(visible?posted.length:shown.length,1,'Badge I/O must not hold up the message');
    if(!visible)assert.equal(shown[0][1].icon,'/portrait');
    finishBadge();await task;
  }
});

test('slow history cannot delay state updates, and each refresh lane coalesces bursts',async()=>{
  const histories=[],states=[];
  const context=vm.createContext({Number,Boolean,Promise,activeChatId:7,chatNavigationToken:0,document:{hidden:false},app:{classList:{contains:()=>true}},
    openChat:id=>new Promise(resolve=>histories.push({id,resolve})),
    loadState:()=>new Promise(resolve=>states.push(resolve))});
  vm.runInContext(initRefresh+'globalThis.schedule=scheduleRealtimeRefresh;',context);
  const first=context.schedule(true,true);
  assert.equal(histories.length,1);
  assert.equal(states.length,1,'State must start while history remains unresolved');
  for(let i=0;i<20;i++)context.schedule(true,true);
  assert.equal(histories.length,1);assert.equal(states.length,1);
  states[0]();await tick();
  assert.equal(states.length,2,'New state events must not wait for slow history');
  states[1]();await tick();
  context.activeChatId=8;
  histories[0].resolve();await tick();
  assert.equal(histories.length,2);assert.equal(histories[1].id,8);
  histories[1].resolve();await first;
  context.document.hidden=true;
  const hidden=context.schedule(true,true);
  assert.equal(histories.length,2,'Background refresh must preserve deferred history behavior');
  assert.equal(states.length,3);states[2]();await hidden;
});

test('unpin updates a rendered snapshot without reloading history and preserves other events',async()=>{
  const window={};
  vm.runInNewContext(readFileSync(new URL('../static/js/realtime-event-router.js',import.meta.url),'utf8'),{window});
  let pins=[{id:7},{id:8}];
  const cached={pinned_messages:pins,messages:[]},refreshes=[],persisted=[];
  const dirty=new Set();
  const router=window.TaktRealtimeEventRouter({
    getState:()=>({chats:[{id:1}]}),getChatId:()=>1,getRenderedChatId:()=>1,
    conversationCache:new Map([[1,cached]]),conversationDirty:dirty,
    getPinnedMessages:()=>pins,syncPinnedMessages:next=>{pins=next;},
    persistConversationSnapshot:async snapshot=>persisted.push(snapshot),
    scheduleRealtimeRefresh:(...args)=>refreshes.push(args)
  });
  const unpin={kind:'chat',chat_id:1,payload:{action:'message-unpinned',message_id:7}};
  await router([unpin]);
  assert.deepEqual(pins,[{id:8}]);
  assert.deepEqual(cached.pinned_messages,pins);
  assert.equal(persisted.length,1);
  assert.deepEqual(refreshes.pop(),[false,false]);
  assert.equal(dirty.size,0);
  await router([unpin,{kind:'chat',chat_id:1,payload:{action:'title-changed'}}]);
  assert.deepEqual(refreshes.pop(),[true,true]);
  assert.ok(dirty.has(1));
  assert.equal(persisted.length,1);
});
