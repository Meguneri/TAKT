import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const moduleText = name => readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8');
const noop = () => {};

test('a call tap on a running app refreshes authenticated state only for the same recipient', () => {
  const handlers = new Map(), refreshes = [];
  const window = {setInterval:noop, addEventListener:(name, fn) => handlers.set(name, fn)};
  vm.runInNewContext(moduleText('client-lifecycle'), {window,document:{addEventListener:noop}});
  const session = {serverState:null};
  window.TaktClientLifecycle({session,syncBrandVisibility:noop,checkConnection:noop,
    loadState: async render => refreshes.push(render)}).bindClientLifecycle();
  const open = userId => handlers.get('takt-open-call')({detail:{userId}});
  open(2);
  session.serverState = {current_user:{id:2}};
  open(1); open(undefined); open(2);
  assert.deepEqual(refreshes, [false]);
});

test('cold start selects the tapped call only if it is still ringing for this user', async () => {
  for (const [status, initiator, expected] of [['ringing',1,['selected']],['active',1,[]],['ended',1,[]],['ringing',2,[]]]) {
    const shown = [];
    const window = {TaktFirebasePush:{consumePendingCallId(id) { assert.equal(id, '2'); return 'selected'; }}};
    vm.runInNewContext(moduleText('client-state'), {window,document:{hidden:false}});
    const next = {current_user:{id:2}, chats:[], inbox:[], event_cursor:3,
      calls:[{id:'selected', status, initiator_id:initiator}], incoming_call:{id:'other'}};
    const api = window.TaktClientState({session:{},navigation:{},realtime:{realtimeCursor:0},
      requestStartupJson: async url => {assert.equal(url, '/api/state');return next;},
      preserveAcknowledgedReads:noop,conversationCanMarkRead:()=>false,preserveAcknowledgedDrafts:noop,
      preserveAcknowledgedNotificationModes:noop,closeDisputeAnalysis:noop,flushDeferredChatNotifications:noop,
      syncAppearanceFromState:noop,syncAttentionIndicator:noop,syncAppBadge:noop,syncTabNotification:noop,
      syncCurrentUserUI:noop,checkNativeAppUpdate:noop,settingsDialog:{querySelector:noop},renderNoActiveChat:noop,
      getCall:noop,showIncomingCall:call=>shown.push(call.id),refreshHeaderStatus:noop,isConversationCacheOwner:()=>false});
    await api.loadState(false);
    assert.deepEqual(shown, expected);
  }
});

test('replayed call signals cannot sound ahead of Android confirmation, older clients retain realtime ringing', async () => {
  for (const android of [false,true]) {
    const window = android ? {TaktFirebasePush:{claimCallSound:()=>true}} : {};
    vm.runInNewContext(moduleText('realtime-event-router'), {window});
    const sounds = [], updates = [];
    const handle = window.TaktRealtimeEventRouter({
      getState:()=>({current_user:{id:2},chats:[{id:1}]}),getChatId:()=>0,getCall:noop,
      playSound:sound=>sounds.push(sound),scheduleRealtimeRefresh:(chat,state)=>updates.push([chat,state]),
    });
    await handle(['ringing','ended'].map(status => ({kind:'call',chat_id:1,payload:{call_id:'old',status}})));
    assert.deepEqual(sounds, android ? [] : ['call']);
    assert.deepEqual(updates, [[false,true]]);
  }
});
