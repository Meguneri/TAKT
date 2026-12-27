import { accountActionsSource, clientSessionSource, clientRefreshSource, clientStateSource, notificationPreferencesSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import { conversationLifecycleSection, lifecycleBindings } from './helpers/conversation-lifecycle-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const clientLifecycleSource = readFileSync(new URL('../static/js/client-lifecycle.js', import.meta.url), 'utf8');
const settingsCommandsSource = readFileSync(new URL('../static/js/settings-commands.js', import.meta.url), 'utf8');
const outboxSource = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
async function uploadHarness(){
 const timers=new Map();let id=0;let request;
 class Target{listeners={};addEventListener(n,f){this.listeners[n]=f;}emit(n,e={}){this.listeners[n]?.(e);}}
 class Xhr extends Target{upload=new Target();constructor(){super();request=this;}open(){}setRequestHeader(){}send(){}abort(){this.emit('abort');this.emit('loadend');}}
 const active=new Map();const context=vm.createContext({XMLHttpRequest:Xhr,FormData:class{append(){}},materializeUploadBlob:async value=>value,activeUploadRequests:active,cancelledUploadIds:new Set(),csrfToken:'',deviceId:'device',deviceLabel:'test',devicePublicKey:'',tr:ru=>ru,window:{setTimeout(fn){timers.set(++id,fn);return id;},clearTimeout(i){timers.delete(i);}}});
 context.getUploadCredentials = () => ({csrfToken: context.csrfToken, devicePublicKey: context.devicePublicKey});
 vm.runInContext(outboxSection('  const uploadOutboxAttachment =', '  const requestOutboxJson =')+'globalThis.upload=uploadOutboxAttachment;',context);
 const progress=[];const promise=context.upload({clientId:'one',chatId:1,fileName:'file'},p=>progress.push(p));
 await new Promise(resolve=>setImmediate(resolve));
 return {request,promise,timers,active,progress,expire(){const fn=[...timers.values()][0];timers.clear();fn();}};
}
test('stalled upload aborts and becomes retryable, not a user cancellation',async()=>{
 const h=await uploadHarness();const rejection=assert.rejects(h.promise,e=>e.status===408&&!e.cancelled);h.expire();await rejection;assert.equal(h.active.size,0);assert.equal(h.timers.size,0);
});
test('upload progress renews idle deadline and successful upload clears it',async()=>{
 const h=await uploadHarness();const previous=[...h.timers.keys()][0];h.request.upload.emit('progress',{lengthComputable:true,loaded:5,total:10});assert.equal(h.timers.has(previous),false);const next=[...h.timers.keys()][0];h.request.upload.emit('progress',{lengthComputable:true,loaded:50.1,total:100});assert.equal(h.timers.has(next),false);assert.deepEqual(h.progress,[50]);h.request.status=201;h.request.response={ok:true};h.request.emit('load');h.request.emit('loadend');assert.equal((await h.promise).ok,true);assert.equal(h.timers.size,0);assert.equal(h.active.size,0);
});
test('manual upload cancellation never schedules an automatic retry',async()=>{
 const h=await uploadHarness();const rejection=assert.rejects(h.promise,e=>e.cancelled===true&&!e.status);h.request.abort();await rejection;assert.equal(h.timers.size,0);
});
test('an unreadable local photo is actionable instead of retrying a broken Blob forever',async()=>{
 const h=await uploadHarness();
 h.request.taktTransportFailureCode='UPLOAD_BODY_READ';
 const rejection=assert.rejects(h.promise,e=>e.code==='LOCAL_FILE_UNREADABLE'&&e.status===422&&/выберите его заново/.test(e.message));
 h.request.emit('error');h.request.emit('loadend');
 await rejection;assert.equal(h.active.size,0);
});
test('notification operations serialize startup and manual changes and recover after failure',async()=>{
 let finish;const calls=[];const context=vm.createContext({getSessionGeneration:()=>1});vm.runInContext(workflowSection(notificationPreferencesSource, "  let notificationOperation =", "  let notificationToggleBusy =")+'globalThis.run=runNotificationOperation;',context);
 const startup=context.run(()=>new Promise(resolve=>{calls.push('startup');finish=resolve;}));const disable=context.run(()=>calls.push('disable'));await Promise.resolve();assert.deepEqual(calls,['startup']);finish();await startup;await disable;assert.deepEqual(calls,['startup','disable']);await assert.rejects(context.run(()=>Promise.reject(Error('offline'))));await context.run(()=>calls.push('enable'));assert.equal(calls.at(-1),'enable');
});
test('outbox text request timeout aborts its network request',async()=>{
 let timeout;let signal;const context=vm.createContext({AbortController,requestJson:(_url,options)=>{signal=options.signal;return new Promise(()=>{});},waitForClientOperation:(_op,ms,cancel)=>{assert.equal(ms,20000);timeout=cancel;return Promise.resolve();}});vm.runInContext(outboxSection('  const requestOutboxJson =', '  const sendOutboxItem =')+'globalThis.send=requestOutboxJson;',context);await context.send('/api/chats/1/messages',{});timeout();assert.equal(signal.aborted,true);
});

test('startup retry reloads even when draft storage is unavailable',()=>{
 let reloads=0,closed=0;
 const context=vm.createContext({releaseClientDatabases(close){if(close)closed++;},
   window:{location:{reload(){reloads++;}}}});
 vm.runInContext(settingsCommandsSource+"window.TaktSettingsCommands(globalThis)['retry-startup']();",context);
 assert.equal(closed,1);assert.equal(reloads,1);
});
test('returning from back-forward cache checks the owner before restarting realtime, polling and queued sends',async()=>{
 let callback,retry;const calls=[];
 const context=vm.createContext({
   session:{cachedStartupPending:false,serverState:{current_user:{id:1}}},
   document:{addEventListener(){}},
   window:{addEventListener:(name,fn)=>{if(name==='pageshow') callback=fn;},setInterval(){},setTimeout(fn){retry=fn;}},
   syncBrandVisibility(){},checkConnection(){},
   restartRealtime:()=>calls.push('realtime'),schedulePoll:()=>calls.push('poll'),
   scheduleOutboxFlush:()=>calls.push('outbox'),loadState:async()=>{calls.push('state');if(calls.length===1)throw Error('offline');},
 });
 vm.runInContext(clientLifecycleSource+'window.TaktClientLifecycle(globalThis).bindClientLifecycle();',context);
 callback({persisted:false});assert.deepEqual(calls,[]);
 callback({persisted:true});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['state']);
 assert.equal(context.session.restoredOwnerPending,true);
 await retry();
 assert.equal(context.session.restoredOwnerPending,false);
 assert.deepEqual(calls,['state','state','realtime','poll','outbox']);
 callback({persisted:true});
 context.session.startupViewGeneration=2;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(context.session.restoredOwnerPending,true, 'A superseded check must not release the outbox');
 await retry();
 assert.equal(context.session.restoredOwnerPending,false, 'Cancelling a switch can resume after a fresh owner check');
 calls.length=0;
 callback({persisted:true});
 context.session.serverState.current_user.id=2;
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['state']);
});

test('desktop foreground coalesces wake events and refreshes both the chat list and open conversation',async()=>{
 let release;const calls=[];
 const context=vm.createContext({cachedStartupPending:false,serverState:{current_user:{id:1}},activeChatId:7,chatNavigationToken:0,
  retryVisibleImages(){},presenceSurfaceActive:()=>true,restartRealtime:()=>calls.push('realtime'),schedulePoll:()=>calls.push('poll'),
  scheduleOutboxFlush:()=>calls.push('outbox'),loadState:()=>new Promise(resolve=>{release=()=>resolve({chats:[{id:7}]});}),
  openChat:async(...args)=>calls.push(['chat',...args]),checkConnection:()=>calls.push('connection'),
  app:{classList:{contains:name=>name==='chat-open'}},Number});
 vm.runInContext(workflowStateBindings + workflowSection(clientRefreshSource, "  let foregroundSyncTask =", "  return { poll")+'globalThis.resume=resumeForegroundSync;',context);
 const first=context.resume();const duplicate=context.resume();
 assert.equal(first,duplicate);assert.deepEqual(calls,['realtime','poll','outbox',['chat',7,true,true]]);
 release();await first;
 assert.deepEqual(calls.at(-1),['chat',7,true,true]);
});

test('a failed cached refresh keeps visible messages and switches to automatic connection recovery',()=>{
 const openChat=conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard');
 assert.match(openChat,/if \(chatChanged && !displayedCachedConversation\) showToast\(error\.message\);/);
 assert.match(openChat,/else void checkConnection\(\);/);
});

test('restored selection cannot overwrite its saved draft before the composer renders',async()=>{
 let saved='caption before update',input='';let writes=0,mergedLatestId=-1;
 const noop=()=>{};
 const context=vm.createContext({activeChatId:7,renderedChatId:null,chatRequestToken:0,chatNavigationToken:0,historyNavigationEpoch:0,pendingConversationViewport:null,conversationCache:new Map(),serverState:{current_user:{id:1},chats:[{id:7,last_message_id:19}]},cancelInlineMessageEdit:noop,cacheConversationView:noop,stopTyping:noop,persistDraft:async()=>{writes++;saved=input;},writeConversationViewport:noop,messageArea:{setAttribute:noop,removeAttribute:noop},syncActiveConversationCard:noop,conversationCanMarkRead:()=>false,chatPanel:{classList:{remove:noop}},syncOpenChatChrome:noop,renderConversationPlaceholder:noop,applyDraft:()=>{input=saved;},requestStartupJson:async()=>({chat:{id:7},messages:[]}),requestJson:async()=>({pinned_messages:[]}),pinnedListDialog:{open:false},syncPinnedMessages:noop,rememberConversation:noop,renderMessages:noop,mergeLatestChatSummary:(payload)=>({payload,added:false}),restoreConversationView:()=>null,conversationDirty:new Set(),mergePendingMessagePreviews:(current,payload,latestId)=>{mergedLatestId=latestId;return payload;},showToast:message=>{throw Error(message);},window:{clearTimeout:noop},foregroundHistoryRequests:0,suspendConversationWarm:noop,scheduleConversationWarm:noop,warmPeerProfilePreview:noop,latestConfirmedMessageId:()=>0});
 vm.runInContext(lifecycleBindings + conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard')+'globalThis.open=openChat;',context);await context.open(7,false,false);assert.equal(writes,0);assert.equal(input,'caption before update');assert.equal(saved,'caption before update');
 await context.open(7,true,false);assert.equal(mergedLatestId,19);
});

test('state snapshots never roll the chat list back after a newer request or realtime event',()=>{
 const context=vm.createContext({serverState:{chats:[]},realtimeCursor:40});
 context.realtime = context;
 vm.runInContext(workflowStateBindings + workflowSection(clientStateSource, "  let stateRequestSequence =", "  const loadState =")+'globalThis.begin=beginStateRequest;globalThis.commit=stateSnapshotCanCommit;',context);
 const older=context.begin();const newer=context.begin();
 assert.equal(context.commit(newer,40),true);
 assert.equal(context.commit(older,40),false);
 const staleRealtime=context.begin();
 assert.equal(context.commit(staleRealtime,39),false);
 assert.equal(context.commit(context.begin(),40),true);
});

test('an older successful state response remains usable when the later request fails',()=>{
 const context=vm.createContext({serverState:{chats:[]},realtimeCursor:8});
 context.realtime = context;
 vm.runInContext(workflowStateBindings + workflowSection(clientStateSource, "  let stateRequestSequence =", "  const loadState =")+'globalThis.begin=beginStateRequest;globalThis.commit=stateSnapshotCanCommit;',context);
 const successful=context.begin();context.begin();
 assert.equal(context.commit(successful,8),true);
});

test('snapshot ordering remains monotonic without acknowledging unseen stream events',()=>{
 const context=vm.createContext({serverState:{chats:[]},realtimeCursor:8});
 context.realtime = context;
 vm.runInContext(workflowStateBindings + workflowSection(clientStateSource, "  let stateRequestSequence =", "  const loadState =")+'globalThis.begin=beginStateRequest;globalThis.commit=stateSnapshotCanCommit;',context);
 assert.equal(context.commit(context.begin(),12),true);
 assert.equal(context.realtimeCursor,8);
 assert.equal(context.commit(context.begin(),10),false);
 assert.equal(context.commit(context.begin(),12),true);
});

test('switching accounts invalidates old state responses and resets the per-user event cursor',()=>{
 const panelClasses=new Set(['is-peer-composing']);
 const context=vm.createContext({serverState:{chats:[]},realtimeCursor:91,remoteTypingByChat:new Map(),
  recordingOwnerEpoch:0,startupViewGeneration:0,recorder:null,cancelVoiceRecording() {},
  resetSharedContext() {},
  resetReadActivity() {},typingIndicatorLabel:{textContent:'old'},
  chatPanel:{classList:{remove(name){panelClasses.delete(name);}}},
  catchupNotification:{body:'old account'},catchupNotificationTimer:1,window:{clearTimeout(){}}});
 context.realtime = context;
 vm.runInContext(workflowStateBindings + workflowSection(clientStateSource, "  let stateRequestSequence =", "  const loadState =")+'globalThis.begin=beginStateRequest;globalThis.commit=stateSnapshotCanCommit;globalThis.reset=resetStateSynchronization;',context);
 const oldAccount=context.begin();context.reset();
 assert.equal(context.realtimeCursor,0);
 assert.equal(context.catchupNotification,null);
 assert.equal(panelClasses.has('is-peer-composing'),false);
 assert.equal(context.typingIndicatorLabel.textContent,'');
 assert.equal(context.commit(oldAccount,92),false);
 assert.equal(context.commit(context.begin(),3),true);
});

test('every authentication boundary resets state synchronization before loading an account',()=>{
 const switchAction=workflowSection(accountActionsSource, '  const switchAccount =', '  const cancelAccountSwitch =');
 assert.match(switchAction,/persistDraft\(\)[\s\S]*?showAuth\(\)[\s\S]*?authForm\.elements\.username\.focus\(\)/);
 assert.doesNotMatch(switchAction,/api\/auth\/logout|serverState = null|clearConversationViewCache/);
 const accountActions=accountActionsSource;
 assert.equal((accountActions.match(/resetStateSynchronization\(\)/g)||[]).length,3);
 assert.match(accountActions,/app\.querySelectorAll\('dialog\[open\]'\)[\s\S]*?setAuthMode\('login'\); authForm\.reset\(\);[\s\S]*?showAuth\(\)/);
 assert.match(accountActionsSource,/const cancelAccountSwitch =[\s\S]*?hideAuth\(\);[\s\S]*?outboxSessionPaused = false; scheduleOutboxFlush\(\)/);
 const authSubmit=workflowSection(clientSessionSource, '  const bindAuthForm =', '  let startupSessionTask =');
 assert.match(authSubmit,/accountSwitchPending = false;[\s\S]*?resetStateSynchronization\(\);[\s\S]*?bootAuthenticated\(\)/);
 assert.match(authSubmit,/resetStateSynchronization\(\);[\s\S]*?bootAuthenticated\(\)/);
});
