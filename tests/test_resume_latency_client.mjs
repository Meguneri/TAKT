import { chatNotificationsSource, clientRefreshSource, clientRequestsSource, clientSessionSource, notificationPolicyBindings, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import { initEventRouter, initRealtimePreview } from './helpers/realtime-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const clientLifecycleSource = readFileSync(new URL('../static/js/client-lifecycle.js', import.meta.url), 'utf8');
const historySource = readFileSync(new URL('../static/js/conversation-history.js', import.meta.url), 'utf8');

test('verified startup skips a stalled optional snapshot read and subscribes before local drafts settle', async () => {
  const calls = [];
  let releaseOutbox, releaseDrafts;
  const context = vm.createContext({
    serverState: { current_user: { id: 1 }, chats: [] }, setMediaFavoritesAccount() {}, activeChatId: null,
    startupViewGeneration: 0, cachedStartupRestoreTask: new Promise(() => {}), cachedStartupLocalReady: true, authDialog: {open:false}, syncComposerState() {},
    loadState: async () => ({ current_user: { id: 1 }, chats: [] }),
    waitForClientOperation: promise => promise,
    hydrateConversationCache: async (userId, chats, options) => { assert.equal(options.priorityChatId, 0); calls.push('cache'); },
    restoreOutbox: () => new Promise(resolve => { releaseOutbox = resolve; }),
    restoreComposerDrafts: () => new Promise(resolve => { releaseDrafts = resolve; }),
    loadFavoriteMedia: async () => {}, renderNoActiveChat() {}, scheduleConversationWarm() {},
    startRealtime: () => calls.push('realtime'), heartbeatPresence() {},
    nativeNotificationsSupported: () => false, window: {}, completeInitialBoot() { calls.push('ready'); },
    focusComposer() {}, scheduleOutboxFlush() {}, openPendingNotification: () => calls.push('notifications'),
  });
  vm.runInContext(workflowStateBindings + workflowSection(clientSessionSource, "  const bootAuthenticated =", "  const bindAuthForm =") + 'globalThis.boot=bootAuthenticated;', context);
  const boot = context.boot();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['cache', 'realtime']);
  releaseOutbox(); releaseDrafts(); await boot;
  assert.deepEqual(calls, ['cache', 'realtime', 'ready', 'notifications'], 'Cold notification taps must wait for authenticated startup and local drafts');
});

for (const change of ['session revocation', 'account switch', 'account switch with a failed local read']) {
  test(`late local restoration after ${change} cannot resume the abandoned authenticated boot`, async () => {
    const calls = [];
    let releaseOutbox, failOutbox, releaseDrafts;
    const context = vm.createContext({
      serverState: { current_user: { id: 1 }, chats: [] }, setMediaFavoritesAccount() {}, activeChatId: null,
      startupViewGeneration: 0, cachedStartupRestoreTask: null, cachedStartupLocalReady: false,
      outboxSessionPaused: true, authDialog: { open: false },
      loadState: async () => ({ current_user: { id: 1 }, chats: [] }),
      waitForClientOperation: promise => promise,
      hydrateConversationCache: async () => calls.push('cache'),
      restoreOutbox: () => new Promise((resolve, reject) => { releaseOutbox = resolve; failOutbox = reject; }),
      restoreComposerDrafts: () => new Promise(resolve => { releaseDrafts = resolve; }),
      loadFavoriteMedia: async () => calls.push('favorites'),
      renderNoActiveChat: () => calls.push('empty'), scheduleConversationWarm: () => calls.push('warm'),
      startRealtime: () => calls.push('realtime'), heartbeatPresence: () => calls.push('presence'),
      nativeNotificationsSupported: () => false, window: {},
      realtime: { realtimeRunning: true, realtimeAbort: { abort: () => calls.push('abort') } },
      completeInitialBoot: () => calls.push('ready'), focusComposer: () => calls.push('focus'),
      openPendingNotification: () => calls.push('notifications'),
      syncComposerState: () => calls.push('composer'), scheduleOutboxFlush: () => calls.push('flush'),
    });
    vm.runInContext(workflowStateBindings + workflowSection(clientSessionSource, "  const bootAuthenticated =", "  const bindAuthForm =") + 'globalThis.boot=bootAuthenticated;', context);
    const boot = context.boot();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['cache', 'realtime'], 'The test must pause specifically while restoring local drafts and outbox');
    context.startupViewGeneration++;
    if (change === 'session revocation') context.authDialog.open = true;
    else context.serverState = { current_user: { id: 2 }, chats: [] };
    calls.length = 0;
    if (change.includes('failed')) failOutbox(new Error('Old account storage unavailable'));
    else releaseOutbox();
    releaseDrafts(); await boot;
    assert.deepEqual(calls, [], 'Stale completion must not restart realtime, render, announce ready or schedule delivery');
    assert.equal(context.outboxSessionPaused, true);
    assert.equal(context.realtime.realtimeRunning, true);
    assert.equal(context.cachedStartupLocalReady, false, 'The old account cannot enable the replacement composer');
  });
}

test('overnight resume starts the selected conversation before slow state resolves and coalesces wake events', async () => {
  let finishState; const calls = [];
  const context = vm.createContext({ cachedStartupPending: false, serverState: { current_user: { id: 1 } }, activeChatId: 7, chatNavigationToken: 0,
    retryVisibleImages() {}, presenceSurfaceActive: () => true, restartRealtime() {}, schedulePoll() {}, scheduleOutboxFlush() {},
    loadState: () => new Promise(resolve => { finishState = () => resolve({ chats: [{ id: 7 }] }); }),
    openChat: async id => calls.push(id), checkConnection() {}, app: { classList: { contains: () => true } } });
  vm.runInContext(workflowStateBindings + workflowSection(clientRefreshSource, "  let foregroundSyncTask =", "  return { poll") + 'globalThis.resume=resumeForegroundSync;', context);
  const first = context.resume(); const duplicate = context.resume();
  assert.deepEqual(calls, [7], 'history must not wait for a large /api/state response');
  assert.equal(first, duplicate);
  finishState(); await first;
  assert.deepEqual(calls, [7]);
});

test('a suspended refresh cannot block the next wake or clear its replacement task', async () => {
  const states = [], chats = [];
  const context = vm.createContext({ cachedStartupPending: false, serverState: { current_user: { id: 1 } }, activeChatId: 7, chatNavigationToken: 0,
    retryVisibleImages() {}, presenceSurfaceActive: () => true, restartRealtime() {}, schedulePoll() {}, scheduleOutboxFlush() {},
    loadState: () => new Promise(resolve => states.push(resolve)), openChat: async id => chats.push(id),
    checkConnection() {}, cancelStartupJson() {}, app: { classList: { contains: () => true } } });
  vm.runInContext(workflowStateBindings + workflowSection(clientRefreshSource, "  let foregroundSyncTask =", "  return { poll") +
    'globalThis.resume=resumeForegroundSync;globalThis.suspend=suspendForegroundSync;', context);
  const abandoned = context.resume(); context.suspend();
  const current = context.resume();
  assert.notEqual(current, abandoned);
  assert.deepEqual(chats, [7, 7]);
  states[0]({ chats: [{ id: 7 }] }); await abandoned;
  assert.equal(context.resume(), current, 'old completion must not clear the new refresh');
  states[1]({ chats: [{ id: 7 }] }); await current;
});

test('offline cancels a stalled refresh so online can fetch immediately and still coalesces focus', async () => {
  const listeners = new Map(), pending = [];
  let cancellations = 0;
  const context = vm.createContext({ cachedStartupPending: false, serverState: { current_user: { id: 1 } }, activeChatId: 7, chatNavigationToken: 0,
    retryVisibleImages() {}, presenceSurfaceActive: () => true, restartRealtime() {}, schedulePoll() {}, scheduleOutboxFlush() {},
    loadState: () => new Promise(resolve => pending.push(resolve)), openChat: async () => {},
    cancelStartupJson: () => cancellations++, checkConnection() {}, flushOperationalMetrics() {}, cancelConnectionProbe() {},
    app: { classList: { contains: () => true } },
    document: { addEventListener() {} }, syncBrandVisibility() {},
    window: { setInterval() {}, addEventListener: (name, callback) => listeners.set(name, callback) },
  });
  vm.runInContext(workflowStateBindings + workflowSection(clientRefreshSource, "  let foregroundSyncTask =", "  return { poll")
    + clientLifecycleSource
    + 'window.TaktClientLifecycle({ ...globalThis, session, suspendForegroundSync, resumeForegroundSync }).bindClientLifecycle();'
    + 'globalThis.resume=resumeForegroundSync;', context);
  const abandoned = context.resume();
  listeners.get('offline')();
  assert.equal(cancellations, 1, 'Disconnected history/state requests must not hold the next network until their timeout');
  listeners.get('online')();
  const replacement = context.resume();
  assert.notEqual(replacement, abandoned);
  assert.equal(pending.length, 2, 'Online and focus must share one new refresh');
  pending[0](); await abandoned;
  assert.equal(context.resume(), replacement);
  pending[1](); await replacement;
});

function previewHarness() {
  const cache = new Map([[7, { chat: { id: 7 }, messages: [], next_before: null }]]);
  const renders = [], writes = [];
  const context = vm.createContext({ conversationCache: cache, activeChatId: 7, renderedChatId: 7,
    serverState: { current_user: { id: 1 }, chats: [{ id: 7, last_message_id: 0 }] },
    compareMessagesChronologically: (a, b) => a.id - b.id,
    rememberConversation: (payload, options) => { cache.set(7, payload); if (options?.persist !== false) writes.push(payload); },
    renderMessages: payload => renders.push(payload),
  });
  vm.runInContext('const getCurrentUser = () => serverState?.current_user;\n' + historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {')) + initRealtimePreview + 'globalThis.preview=applyRealtimeMessagePreview;', context);
  return { context, cache, renders, writes };
}
test('100 queued overnight previews retain every message without 100 DOM renders and disk writes', () => {
  const h = previewHarness();
  for (let id = 1; id <= 100; id++) h.context.preview({ chat_id: 7, payload: { message_id: id, body: String(id), sender_id: 2 } }, { defer: true });
  assert.equal(h.cache.get(7).messages.length, 100);
  assert.equal(h.renders.length, 0);
  assert.equal(h.writes.length, 0);
});
test('replaying older queued messages cannot roll back a newer chat snapshot', () => {
  const h = previewHarness();
  Object.assign(h.context.serverState.chats[0], { last_message_id: 100, last_message: 'latest from other device' });
  h.context.preview({ chat_id: 7, payload: { message_id: 25, body: 'old', sender_id: 2 } });
  assert.equal(h.context.serverState.chats[0].last_message_id, 100);
  assert.equal(h.context.serverState.chats[0].last_message, 'latest from other device');
});

test('real event handler commits the complete backlog once and retains authoritative refresh and dirty state', async () => {
  const h = previewHarness(), persisted = [], refreshes = [], readConfirms = [];
  Object.assign(h.context, { conversationDirty: new Set(), currentCall: null, packagedDesktop: false, packagedMac: false, pinterestActive: false,
    app: { classList: { contains: (name) => name === 'chat-open' } },
    nativeNotificationsSupported: () => false, nativeFcmSupported: () => false, presenceSurfaceActive: () => true,
    conversationCanMarkRead: () => true, confirmReadWhileComposing: (id) => { readConfirms.push(id); return Promise.resolve(true); },
    playIncomingRealtimeSound() {}, animateBrandMessage() {}, invalidatePeerProfilePages() {},
    persistConversationSnapshot: async payload => persisted.push(payload),
    scheduleRealtimeRefresh: (...args) => refreshes.push(args) });
  vm.runInContext(notificationPolicyBindings + workflowSection(chatNotificationsSource, "  const chatMessageNotificationAllowed =", "  const notificationModeCursors =")
    + initEventRouter
    + 'globalThis.handle=handleRealtimeEvents;', h.context);
  await h.context.handle(Array.from({ length: 100 }, (_, i) => ({ kind: 'message', chat_id: 7,
    payload: { message_id: i + 1, body: String(i + 1), sender_id: i % 2 ? 1 : 2 } })));
  assert.equal(h.renders.length, 1);
  assert.equal(persisted.length, 1);
  assert.equal(h.writes.length, 0);
  assert.equal(persisted[0].messages.length, 100);
  assert.equal(h.context.conversationDirty.has(7), true);
  assert.deepEqual(refreshes, [[true, true]]);
  assert.deepEqual(readConfirms, [7]);
});

test('suspending the app cancels history/state I/O, never retries it, and a late response cannot commit', async () => {
  const pending = [], retries = [];
  const context = vm.createContext({ AbortController, DOMException, navigator: { onLine: true }, serverState: { current_user: { id: 1 } },
    waitForClientOperation: promise => promise, wait: async () => retries.push('retry'),
    requestJson: (url, options) => new Promise(resolve => pending.push({ url, signal: options.signal, resolve })),
  });
  vm.runInContext(workflowSection(clientRequestsSource, "  const startupJsonRequests =", "  return { requestJson")
    + workflowStateBindings + workflowSection(clientRefreshSource, "  let foregroundSyncTask =", "  return { poll")
    + 'globalThis.read = requestStartupJson; globalThis.suspend = suspendForegroundSync;', context);
  const state = context.read('/api/state'), history = context.read('/api/chats/7/messages?limit=80');
  const finished = Promise.allSettled([state, history]);
  assert.equal(pending.length, 2);
  context.suspend();
  assert.ok(pending.every(request => request.signal.aborted), 'Sleep must cancel the native HTTP operation immediately');
  const immediate = await Promise.race([finished, new Promise(resolve => setImmediate(() => resolve(null)))]);
  assert.ok(immediate, 'A WebView that ignores abort must not hold the UI until its timeout');
  // Some WebViews may still resolve a response that had already reached JS.
  pending.forEach(request => request.resolve({ stale: true }));
  const results = await finished;
  assert.ok(results.every(result => result.status === 'rejected' && result.reason.name === 'AbortError'));
  assert.deepEqual(retries, []);
  const resumed = context.read('/api/state');
  assert.equal(pending.length, 3); assert.equal(pending[2].signal.aborted, false);
  pending[2].resolve({ fresh: true });
  assert.deepEqual(await resumed, { fresh: true });
});

test('poll does not refetch unchanged focused history or receipts outside it, but detects actual changes', async () => {
  const calls = [];
  const ctx = vm.createContext({window:{}, document:{hidden:false}});
  vm.runInContext(clientRefreshSource, ctx);
  const navigation = {activeChatId:4, lastMessageId:80};
  const chat = {id:4,last_message_id:1200,last_sent_message_id:1199,last_sent_read_at:'seen'};
  const session = {serverState:{chats:[{...chat}]}};
  const conversationCache = new Map([[4,{focus_message_id:11,next_after:80}]]);
  let receipt = null, states = 0;
  const {poll} = ctx.window.TaktClientRefresh({
    session,navigation,conversationCache,pendingSendsByChat:new Map(),
    app:{classList:{contains:()=>true}},messageArea:{querySelector:()=>receipt},tr:ru=>ru,
    loadState:async()=>{states++;return session.serverState={chats:[{...chat}]};},
    openChat:async(...args)=>calls.push(args),
  });
  await poll();
  await poll();
  assert.equal(states,2);
  assert.deepEqual(calls,[]);
  chat.last_message_id = 1201;
  await poll();
  await poll();
  assert.deepEqual(calls,[[4,true,true]]);
  receipt = {getAttribute:()=> 'Отправлено'};
  await poll();
  assert.equal(calls.length,2);
  receipt = {getAttribute:()=> 'Прочитано'};
  await poll();
  assert.equal(calls.length,2);
  conversationCache.set(4,{focus_message_id:0});
  await poll();
  assert.equal(calls.length,3);
});
