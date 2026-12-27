import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function modules(...names) {
  const window = {};
  const context = vm.createContext({window, document:{hidden:false}, AbortController, Event, crypto:{randomUUID}});
  for (const name of names) {
    vm.runInContext(readFileSync(new URL(`../static/js/${name}.js`, import.meta.url),'utf8'), context);
  }
  return window;
}

test('a read summary with no matching receipt does not keep refetching an unchanged live page', async () => {
  const {TaktClientRefresh} = modules('client-refresh');
  const chat = {id:7, last_message_id:222, last_sent_message_id:45, last_sent_read_at:'seen'};
  const session = {serverState:{chats:[chat]}};
  const cached = {messages:[{id:222, mine:false}]};
  const opens = [];
  let states = 0, receipt = null;
  const {poll} = TaktClientRefresh({
    session, navigation:{activeChatId:7,lastMessageId:222}, app:{classList:{contains:()=>true}},
    conversationCache:new Map([[7,cached]]), pendingSendsByChat:new Map(),
    tr:ru=>ru, messageArea:{querySelector:()=>receipt},
    loadState:async()=>{ ++states; return session.serverState; },
    openChat:async(...args)=>opens.push(args),
  });
  await poll(); await poll(); // Last outgoing is older than the loaded history.
  cached.messages.unshift({id:45,mine:true,kind:'system',body:'__TAKT_CALL__:missed:audio',read_at:'seen'});
  await poll(); // Call events do not render a .message-receipt.
  cached.messages[0] = {id:45,mine:true,kind:'text',read_at:'seen'};
  await poll(); // Virtualized, already confirmed in the local model.
  assert.equal(states,4);
  assert.deepEqual(opens,[]);

  cached.messages[0].read_at = null;
  cached.peer_read_through = 45;
  cached.peer_read_at = 'seen';
  await poll();
  assert.deepEqual(opens,[],'A peer read event may overtake a stale cached message');
  cached.peer_read_through = 44;
  cached.messages[0].delivered_at = 'delivered';
  await poll();
  assert.deepEqual(opens,[[7,true,true]],'A missed read event still repairs a stale cached message');
  cached.messages[0].read_at = 'seen';
  receipt = {getAttribute:()=> 'Отправлено'};
  await poll();
  assert.equal(opens.length,1,'The model can be newer than a reused DOM row');
  cached.messages[0].read_at = null;
  await poll();
  assert.equal(opens.length,2,'A visible stale receipt still needs reconciliation');
  cached.messages[0].read_at = 'seen';
  receipt = {getAttribute:()=> 'Прочитано'};
  await poll();
  assert.equal(opens.length,2);
  chat.last_message_id = 223;
  await poll();
  assert.equal(opens.length,3);
  assert.equal(states,10,'Each poll still fetches state');
});

test('the safety poll continues during the first long wait and switches cadence only after processing events', async () => {
  const window = modules('client-refresh','realtime-transport');
  const timers = new Map(), requests = [], calls = [];
  let sequence = 0;
  window.setTimeout = (fn, ms) => { timers.set(++sequence,{fn,ms}); return sequence; };
  window.clearTimeout = id => timers.delete(id);
  const session = {serverState:{current_user:{id:1},receipt:'client-v1',chats:[]}};
  const realtime = {realtimeCursor:3};
  const {schedulePoll,poll} = window.TaktClientRefresh({
    session,realtime,navigation:{},conversationCache:new Map(),
    loadState:async()=>{ calls.push('state'); return session.serverState; },
  });
  const {startRealtime} = window.TaktRealtimeTransport({
    realtime,schedulePoll,poll,getState:()=>session.serverState,isStartupPending:()=>false,
    requestJson:url=>new Promise(resolve=>requests.push({url,resolve})),
    waitForClientOperation:promise=>promise, handleRealtimeEvents:async()=>{ calls.push('apply'); },
    deliveryReceipts:{resume(){},events:events=>calls.push('ack '+events[0].id)},
  });
  schedulePoll();
  startRealtime();
  assert.match(requests[0].url,/after=3&wait=20000&receipt=client-v1/);
  assert.equal(timers.get(sequence).ms,2500);
  await timers.get(sequence).fn();
  assert.deepEqual(calls,['state']);
  requests[0].resolve({events:[{id:4,kind:'message'}],cursor:4,receipt:'client-v1'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['state','apply','ack 4']);
  assert.equal(timers.size,1);
  assert.equal(timers.get(sequence).ms,15000);
  assert.match(requests[1].url,/after=4&wait=20000/);
  realtime.realtimeRunning=false;
  requests[1].resolve({});
});

test('an in-flight poll cannot reopen a chat after a focused jump or an account switch', async () => {
  for (const accountSwitch of [false,true]) {
    const {TaktClientRefresh} = modules('client-refresh');
    const navigation = {activeChatId:7, lastMessageId:30, historyNavigationEpoch:1};
    const session = {serverState:{current_user:{id:1}, chats:[{id:7,last_message_id:30}]}};
    const conversationCache = new Map([[7,{messages:[{id:30}]}]]);
    const opens = [];
    let resume;
    const {poll} = TaktClientRefresh({
      session,navigation,conversationCache,pendingSendsByChat:new Map(),app:{classList:{contains:()=>true}},
      loadState:()=>new Promise(resolve=>{resume=resolve;}), openChat:async(...args)=>opens.push(args),
    });
    const waiting = poll();
    session.serverState = {current_user:{id:accountSwitch?2:1}, chats:[{id:7,last_message_id:31}]};
    if (!accountSwitch) {
      ++navigation.historyNavigationEpoch;
      navigation.lastMessageId=12;
      conversationCache.set(7,{focus_message_id:6,next_after:12,messages:[{id:12}]});
    }
    resume(session.serverState);
    await waiting;
    assert.deepEqual(opens,[],String(accountSwitch));
  }
});

test('state refresh applies reply-only changes, deletions and late reply details without clobbering local edits', async () => {
  const {TaktClientState,TaktComposerDrafts} = modules('client-state','composer-drafts');
  const noop = () => {};
  const navigation = {activeChatId:7}, localComposerDrafts = new Map(), composerSendLocks = new Set();
  const messageInput = {value:'', dispatchEvent:noop};
  const snapshot = (cursor, reply) => ({
    event_cursor:cursor, current_user:{id:1}, chats:[{id:7}], inbox:[],
    drafts:[{chat_id:7, body:'unchanged', reply}],
  });
  const session = {serverState:snapshot(1, null)};
  let shown = null, next, applied = 0;
  const drafts = TaktComposerDrafts({
    localComposerDrafts, messageInput, composerSendLocks, conversationCache:new Map(),
    getChatId:()=>7, getState:()=>session.serverState, getReplyTarget:()=>shown,
    composerDraftAttachments:()=>[], isLocalReady:()=>true, renderComposerAttachments:noop,
    clearReply:()=>{ shown = null; }, showReplyTarget:reply=>{ shown=reply; },
  });
  drafts.applyDraft(7);
  const {loadState} = TaktClientState({
    session, navigation, realtime:{realtimeCursor:0}, localComposerDrafts, messageInput, composerSendLocks,
    requestStartupJson:async()=>next, composerKey:drafts.composerKey, applyDraft:id=>{ ++applied; drafts.applyDraft(id); },
    preserveAcknowledgedReads:noop, conversationCanMarkRead:()=>false, preserveAcknowledgedDrafts:drafts.preserveAcknowledgedDrafts,
    preserveAcknowledgedNotificationModes:noop, flushDeferredChatNotifications:noop, syncAppearanceFromState:noop,
    syncAttentionIndicator:noop,syncAppBadge:noop,syncTabNotification:noop,syncCurrentUserUI:noop,checkNativeAppUpdate:noop,
    settingsDialog:{querySelector:noop}, refreshHeaderStatus:noop,isConversationCacheOwner:()=>false,
  });
  const update = async (cursor, reply) => { next = snapshot(cursor,reply); await loadState(false); };
  await update(2,{id:12,quote:'first'});
  assert.equal(shown?.quote,'first');
  await update(3,{id:12,quote:'second'});
  assert.equal(shown.quote,'second');
  await update(4,{id:13,quote:'second'});
  assert.equal(shown.id,13);
  await update(5,{id:13,quote:'second',body:'source',sender:'Author'});
  assert.equal(shown.body,'source');
  await update(6,{id:13,quote:'second',body:'source',sender:'Author'});
  await update(3,null);
  assert.equal(applied,4,'Identical and out-of-order snapshots leave the composer alone');
  await update(7,null);
  assert.equal(shown,null);
  const displayed = localComposerDrafts.get('1:7');
  for (const field of ['dirty','pendingItems','attachments']) {
    localComposerDrafts.set('1:7',{[field]:field==='dirty' ? true : [{}]});
    await update(8,{id:14,quote:field});
  }
  localComposerDrafts.set('1:7',displayed);
  composerSendLocks.add('1:7');
  await update(9,{id:15,quote:'preparing'});
  assert.equal(applied,5);
  assert.equal(shown,null);
  composerSendLocks.delete('1:7'); // Preparation cancelled, field still shows the clean baseline.
  await update(10,{id:15,quote:'preparing'});
  assert.equal(shown?.quote,'preparing');
  assert.equal(applied,6);
});
