import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { clientRefreshSource, clientRequestsSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import { conversationLifecycleSection, lifecycleBindings } from './helpers/conversation-lifecycle-context.mjs';
import { initEventRouter, initRealtimePreview } from './helpers/realtime-context.mjs';
import { initRealtime, initRefresh } from './helpers/realtime-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = messengerAssemblySource;
const messageOrderSource = readFileSync(new URL('../static/js/message-order.js', import.meta.url), 'utf8');
const historySource = readFileSync(new URL('../static/js/conversation-history.js', import.meta.url), 'utf8');
const paginationSource = readFileSync(new URL('../static/js/conversation-pagination.js', import.meta.url), 'utf8');
const cacheSource = readFileSync(new URL('../static/js/conversation-cache.js', import.meta.url), 'utf8');
const section = (start, end) => {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing client section: ${start}`);
  return source.slice(from, to);
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};

// This models the messages endpoint's actual forward/complete/latest/before
// contract, including its empty complete-only response for an oversized delta.
// Message IDs deliberately have gaps: they are global IDs, not chat offsets.
function historyApi(count, chatId = 7) {
  const messages = Array.from({ length: count }, (_, index) => ({
    id: (index + 1) * 3, chat_id: chatId, body: `Message ${index + 1}`,
    sender_id: index % 2 ? 1 : 2, mine: Boolean(index % 2),
    created_at: new Date(Date.UTC(2026, 8, 18, 0, 0, index)).toISOString(),
  }));
  const chat = { id: chatId, kind: 'direct', last_message_id: messages.at(-1)?.id || 0 };
  const read = url => {
    const parsed = new URL(url, 'https://takt.example');
    assert.equal(parsed.pathname, `/api/chats/${chatId}/messages`);
    const before = Number(parsed.searchParams.get('before') || 0);
    const after = Number(parsed.searchParams.get('after') || 0);
    const limit = Number(parsed.searchParams.get('limit') || 500);
    assert.ok(limit > 0 && limit <= 500);
    assert.ok(!after || !before);
    let page, nextAfter = null;
    if (after) {
      const newer = messages.filter(message => message.id > after);
      if (newer.length > limit) nextAfter = newer[limit - 1].id;
      page = nextAfter && parsed.searchParams.get('complete') === '1' ? [] : newer.slice(0, limit);
    } else page = messages.filter(message => !before || message.id < before).slice(-limit);
    return { chat: { ...chat }, messages: page.map(message => ({ ...message })),
      next_before: page.length && messages.some(message => message.id < page[0].id) ? page[0].id : null,
      next_after: nextAfter, focus_message_id: 0, pinned_messages: [] };
  };
  return { messages, chat, read };
}

function catchupHarness(count = 1000) {
  const server = historyApi(count), oldServer = historyApi(100);
  const cache = new Map([[7, oldServer.read('/api/chats/7/messages?peek=1&limit=80')]]);
  const requests = [], renders = [], failures = [], persisted = [];
  const context = vm.createContext({
    activeChatId: 7, renderedChatId: 7, chatRequestToken: 0, chatNavigationToken: 0,
    invalidatePeerProfilePages() {},
    historyNavigationEpoch: 1, pendingConversationViewport: null,
    serverState: { current_user: { id: 1 }, chats: [{ ...server.chat }] },
    conversationCache: cache, conversationCacheLimit: 24, conversationDirty: new Set(),
    conversationWindows: new Map(), conversationRenderStart: new Map([[7, 0]]),
    conversationRenderChunkSize: 18, historyPageRequests: new Map(), historyLoadErrors: new Set(),
    loadingEarlierMessages: false, manuallyUnreadChats: new Set(), typingReadConfirmed: new Map(),
    conversationCanMarkRead: () => false,
    requestStartupJson: url => {
      const request = { url, payload: server.read(url) };
      requests.push(request);
      return Promise.resolve(request.payload);
    },
    chatPanel: { classList: { remove: noop } },
    messageArea: { scrollTop: 40, setAttribute: noop, removeAttribute: noop },
    compareMessagesChronologically: (left, right) => left.id - right.id,
    syncOpenChatChrome: noop, clearNativeReadNotifications: noop,
    renderMessages: payload => { renders.push(payload); context.renderedChatId = Number(payload.chat.id); },
    syncActiveConversationCard: noop, setChatPanelOpen: noop, releaseConversationEnd: noop,
    playMotion: noop, showToast: message => failures.push(message), checkConnection: noop,
    window: { clearTimeout: noop, requestAnimationFrame: callback => callback() },
    foregroundHistoryRequests: 0, isSearchSource: () => false, suspendConversationWarm: noop,
    scheduleConversationWarm: noop, discardConversationView: noop,
    persistConversationSnapshot: async payload => persisted.push(payload),
    syncEarlierMessagesControl: noop, captureReadingAnchor: () => ({ messageId: '300', offset: 10 }),
    restoreReadingAnchor: noop, tr: ru => ru,
    cancelInlineMessageEdit: noop, cacheConversationView: noop, stopTyping: noop, persistDraft: async () => {},
    conversationFollowsEnd: true, writeConversationViewport: noop, restoreConversationView: () => false,
    applyDraft: noop, mobileLayoutPreference: { matches: true }, focusComposer: noop,
    animateConversation: noop, recordUiMetric: noop, renderConversationPlaceholder: noop,
    scheduleRealtimeRefresh: noop, pinnedListDialog: { open: false }, syncPinnedMessages: noop,
    requestJson: async () => ({ pinned_messages: [] }),
  });
  context.getCurrentUser = () => context.serverState?.current_user;
  context.getActiveChatId = () => context.activeChatId;
  context.getNavigationEpoch = () => context.historyNavigationEpoch;
  context.setLoadingEarlier = value => { context.loadingEarlierMessages = value; };
  vm.runInContext(historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))
    + initRealtimePreview
    + paginationSource.slice(paginationSource.indexOf('  const loadEarlierHistory ='), paginationSource.lastIndexOf('\n  return {'))
    + cacheSource.slice(cacheSource.indexOf('  const rememberConversation ='), cacheSource.indexOf('  const warmConversation ='))
    + lifecycleBindings + conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard')
    + 'globalThis.api = { openChat, loadEarlierHistory, applyRealtimeMessagePreview };', context);
  return { context, server, oldServer, cache, requests, renders, failures, persisted };
}

for (const overnightCount of [200, 1000, 2500]) {
  test(`${overnightCount} overnight messages reach the latest page in at most two requests and retain a gap-free older cursor`, async () => {
    const h = catchupHarness(100 + overnightCount);
    await h.context.api.openChat(7, true, false);
    assert.deepEqual(h.failures, []);
    assert.ok(h.requests.length <= 2, 'A long night must not replay every forward page before showing the latest messages');
    const latest = h.cache.get(7);
    assert.equal(latest.messages.at(-1).id, h.server.messages.at(-1).id);
    assert.ok(latest.messages.some(message => message.mine), 'Messages sent from the same account on another device are retained');
    assert.deepEqual(Array.from(latest.messages, message => message.id), h.server.messages.slice(-80).map(message => message.id));
    assert.equal(latest.next_before, latest.messages[0].id);
    let olderPages = 0;
    while (h.cache.get(7).next_before && olderPages++ < 50) await h.context.api.loadEarlierHistory(7);
    assert.equal(h.cache.get(7).next_before, null);
    assert.deepEqual(Array.from(h.cache.get(7).messages, message => message.id), h.server.messages.map(message => message.id));
  });
}

test('a compact media event requests canonical history without replacing a complete cached preview', () => {
  const h = catchupHarness(100);
  const before = JSON.stringify(h.cache.get(7));
  const stateBefore = JSON.stringify(h.context.serverState.chats);
  const added = h.context.api.applyRealtimeMessagePreview({ chat_id: 7, kind: 'message',
    payload: { message_id: 303, sender_id: 2, kind: 'text', body: 'Album', requires_history: true } });
  assert.equal(added, false);
  assert.equal(JSON.stringify(h.cache.get(7)), before);
  assert.equal(JSON.stringify(h.context.serverState.chats), stateBefore);
});

test('own realtime preview retains the send identifier for reconciliation before the POST response', () => {
  const h = catchupHarness(100);
  h.context.api.applyRealtimeMessagePreview({ chat_id: 7, kind: 'message',
    payload: { message_id: 303, sender_id: 1, body: 'Preview', client_id: 'same-send' } });
  const preview = h.cache.get(7).messages.at(-1);
  assert.equal(preview.mine, true);
  assert.equal(preview.client_id, 'same-send');
});

test('own event before send acknowledgement preserves one full local bubble and album progress', () => {
  const window = {};
  vm.runInNewContext(messageOrderSource, {window});
  const {combineConversationMessages: combine} = window.TaktMessageOrder();
  const local = { id: 'pending-send', client_id: 'send', mine: true, pending: true,
    body: 'Full original message '.repeat(50), attachments: [] };
  const event = { id: 303, client_id: 'send', mine: true, provisional: true, body: local.body.slice(0, 240) };
  assert.deepEqual(Array.from(combine([event], [local], [])), [local]);
  const album = { ...local, attachments: [{ url: 'blob:one' }, { url: 'blob:two' }], upload_progress: 45 };
  const partialHistory = { ...event, provisional: false, attachments: [{ url: '/api/attachments/1' }] };
  assert.deepEqual(Array.from(combine([partialHistory], [album], [])), [album]);
  const failedAlbum = { ...album, pending: false, failed: true, send_error: 'Second photo failed' };
  assert.deepEqual(Array.from(combine([partialHistory], [], [failedAlbum])), [failedAlbum],
    'An already uploaded first photo cannot hide the failed second photo and Retry control');
  const confirmed = { ...partialHistory, body: local.body, attachments: [{ url: '/api/attachments/1' }, { url: '/api/attachments/2' }] };
  assert.deepEqual(Array.from(combine([confirmed], [], [])), [confirmed]);
  assert.deepEqual(Array.from(combine([confirmed], [], [{ ...local, failed: true }])), [confirmed]);
  const peer = { ...event, mine: false };
  assert.equal(combine([peer], [local], []).length, 2, 'Peer client IDs cannot acknowledge a local send');
});

test('a delayed older page cannot join disjoint history after the same chat catches up overnight', async () => {
  const h = catchupHarness(1200);
  let releaseOlder;
  const request = h.context.requestStartupJson;
  h.context.requestStartupJson = url => {
    if (new URL(url, 'https://takt.example').searchParams.has('before') && !releaseOlder) {
      const response = h.server.read(url);
      h.requests.push({ url, payload: response });
      return new Promise(resolve => { releaseOlder = () => resolve(response); });
    }
    return request(url);
  };
  const older = h.context.api.loadEarlierHistory(7);
  await h.context.api.openChat(7, true, false);
  const latestIds = h.server.messages.slice(-80).map(message => message.id);
  assert.deepEqual(Array.from(h.cache.get(7).messages, message => message.id), latestIds);
  releaseOlder(); await older;
  assert.deepEqual(Array.from(h.cache.get(7).messages, message => message.id), latestIds,
    'A reply to an obsolete before cursor must not strand the 1000-message middle of the conversation');
  assert.equal(h.cache.get(7).next_before, latestIds[0]);
  await h.context.api.loadEarlierHistory(7);
  assert.deepEqual(Array.from(h.cache.get(7).messages, message => message.id), h.server.messages.slice(-160).map(message => message.id));
});

test('navigation wins over a delayed overnight delta without starting its fallback latest request', async () => {
  const h = catchupHarness(1200), nextChat = historyApi(12, 8);
  h.context.serverState.chats.push({ ...nextChat.chat });
  let releaseDelta;
  h.context.requestStartupJson = url => {
    h.requests.push({ url });
    if (url.startsWith('/api/chats/8/')) return Promise.resolve(nextChat.read(url));
    assert.ok(new URL(url, 'https://takt.example').searchParams.has('after'));
    return new Promise(resolve => { releaseDelta = () => resolve(h.server.read(url)); });
  };
  const waking = h.context.api.openChat(7, true, false);
  await h.context.api.openChat(8, false, true, true);
  releaseDelta(); await waking;
  assert.deepEqual(h.failures, []);
  assert.equal(h.context.activeChatId, 8);
  assert.equal(h.renders.at(-1).chat.id, 8);
  assert.equal(h.requests.length, 2, 'Old catch-up must not start another network request after navigation');
});

test('a late pinned response cannot show a pin from the previous chat', async () => {
  const h = catchupHarness(100), other = historyApi(12, 8);
  h.context.serverState.chats.push({ ...other.chat });
  const pins = [], visiblePins = [];
  h.context.requestJson = url => new Promise(resolve => pins.push({ url, resolve }));
  h.context.syncPinnedMessages = messages => visiblePins.push(messages.map(message => message.id));
  let finishOldHistory;
  const originalRead = h.context.requestStartupJson;
  h.context.requestStartupJson = url => url.startsWith('/api/chats/8/')
    ? new Promise(resolve => { finishOldHistory = () => resolve(other.read(url)); })
    : originalRead(url);
  const oldChat = h.context.api.openChat(8, false, true, true);
  assert.equal(visiblePins.at(-1).length, 0, 'the previous chat pin clears before history arrives');
  await h.context.api.openChat(7, false, true, true);
  assert.equal(h.context.activeChatId, 7);
  assert.equal(pins[0].url, '/api/chats/8/pinned');
  pins[0].resolve({ pinned_messages: [{ id: 888, body: 'Другой чат' }] });
  finishOldHistory();
  await oldChat;
  await tick();
  assert.ok(!visiblePins.some(ids => ids.includes(888)));
});

test('an edit event during user navigation is authoritatively refreshed after its older snapshot completes', async () => {
  const h = catchupHarness(100);
  let releaseSnapshot;
  h.context.requestStartupJson = url => {
    const snapshot = h.server.read(url);
    h.requests.push({ url, payload: snapshot });
    if (!releaseSnapshot) return new Promise(resolve => { releaseSnapshot = () => resolve(snapshot); });
    return Promise.resolve(snapshot);
  };
  Object.assign(h.context, {
    document: { hidden: false }, app: { classList: { contains: () => true } },
    currentCall: null, packagedDesktop: false, packagedMac: false, pinterestActive: false,
    nativeNotificationsSupported: () => false, nativeFcmSupported: () => true,
    presenceSurfaceActive: () => true, loadState: async () => h.context.serverState,
  });
  vm.runInContext(initRefresh + initEventRouter
    + 'globalThis.handle = handleRealtimeEvents;', h.context);
  const navigating = h.context.api.openChat(7, false, true, true);
  assert.equal(h.requests.length, 1);
  const edited = h.server.messages.at(-1);
  edited.body = 'Edited from another device during navigation';
  await h.context.handle([{ id: 1, kind: 'chat', chat_id: 7,
    payload: { action: 'message-edited', message_id: edited.id } }]);
  await tick();
  assert.equal(h.requests.length, 1, 'Realtime must preserve the in-flight user navigation');
  releaseSnapshot(); await navigating;
  await tick();
  assert.equal(h.cache.get(7).messages.at(-1).body, edited.body,
    'Navigation cannot acknowledge a concurrent edit by committing its older snapshot and dropping the refresh');
  assert.equal(h.context.chatNavigationToken, 0);
});

test('resume replaces a navigation still waiting in its cancelled retry backoff', async () => {
  const h = catchupHarness(100), requests = [];
  let releaseRetry;
  Object.assign(h.context, {
    AbortController, DOMException, navigator: { onLine: true },
    canReachServer: () => true,
    waitForClientOperation: promise => promise,
    wait: () => new Promise(resolve => { releaseRetry = resolve; }),
    requestJson: async url => {
      requests.push(url);
      if (url === '/api/state') return h.context.serverState;
      if (requests.filter(request => request.includes('/messages')).length === 1) throw new TypeError('Connection changed');
      return h.server.read(url);
    },
    cachedStartupPending: false, presenceSurfaceActive: () => true, retryVisibleImages: noop,
    restartRealtime: noop, schedulePoll: noop, scheduleOutboxFlush: noop,
    document: { hidden: false },
    app: { classList: { contains: () => true } },
    loadState: () => h.context.read('/api/state'),
  });
  vm.runInContext(workflowSection(clientRequestsSource, "  const startupJsonRequests =", "  return { requestJson")
    + initRefresh
    + workflowStateBindings + workflowSection(clientRefreshSource, "  let foregroundSyncTask =", "  return { poll")
    + 'globalThis.read = requestStartupJson; globalThis.suspend = suspendForegroundSync; globalThis.resume = resumeForegroundSync;', h.context);
  const navigating = h.context.api.openChat(7, false, true, true);
  await tick();
  assert.equal(typeof releaseRetry, 'function', 'The interrupted navigation must already be between retry attempts');
  assert.ok(h.context.chatNavigationToken);
  try {
    h.context.suspend();
    await h.context.resume();
    await tick();
    assert.equal(requests.filter(url => url.includes('/messages')).length, 2,
      'Foreground history must restart before the old backoff or suspended request settles');
    assert.equal(h.cache.get(7).messages.at(-1).id, h.server.messages.at(-1).id);
  } finally {
    releaseRetry();
    await navigating;
  }
  assert.equal(h.context.chatNavigationToken, 0);
  assert.equal(requests.filter(url => url.includes('/messages')).length, 2,
    'The abandoned generation must not start a third history request');
  assert.deepEqual(h.failures, []);
});

test('one thousand own-account event messages do not wait for history or state to finish before consuming the next event page', async () => {
  const h = catchupHarness(100), requests = [], refreshes = [];
  const events = Array.from({ length: 1000 }, (_, index) => ({
    id: index + 1, kind: 'message', chat_id: 7,
    payload: { message_id: (101 + index) * 3, sender_id: 1, body: `Sent on desktop ${index + 1}` },
  }));
  Object.assign(h.context, {
    cachedStartupPending: false, currentCall: null, packagedDesktop: true, packagedMac: false, pinterestActive: false,
    nativeNotificationsSupported: () => true, nativeFcmSupported: () => false,
    presenceSurfaceActive: () => true, playIncomingRealtimeSound: () => assert.fail('Own messages must stay silent'),
    showNativeNotification: () => assert.fail('Own messages must not notify the sender'),
    animateBrandMessage: noop,
    scheduleRealtimeRefresh: (...flags) => { refreshes.push(flags); return new Promise(() => {}); },
    realtimeRunning: false, realtimeCursor: 0, realtimeAbort: null, realtimeConnected: false,
    realtimeReconnectPending: false, realtimeEverConnected: false, realtimeRetryMs: 500,
    catchupNotification: null, catchupNotificationTimer: 0,
    AbortController, waitForClientOperation: promise => promise, schedulePoll: noop,
    requestJson: async url => {
      const after = Number(new URL(url, 'https://takt.example').searchParams.get('after'));
      requests.push(after);
      const page = events.filter(event => event.id > after).slice(0, 100);
      if (!page.length) { h.context.realtimeRunning = false; return { events: [], cursor: after }; }
      return { events: page, cursor: page.at(-1).id };
    },
  });
  vm.runInContext(initEventRouter
    + initRealtime
    + 'globalThis.start = startRealtime;', h.context);
  h.context.start();
  for (let attempt = 0; attempt < 20 && h.context.realtimeRunning; attempt++) await tick();
  assert.equal(h.context.realtimeRunning, false);
  assert.equal(h.context.realtimeCursor, 1000);
  assert.deepEqual(requests, Array.from({ length: 11 }, (_, index) => index * 100));
  assert.equal(h.cache.get(7).messages.at(-1).id, events.at(-1).payload.message_id);
  assert.equal(h.cache.get(7).messages.filter(message => message.provisional && message.mine).length, 1000);
  assert.equal(refreshes.length, 10);
});

test('position a clean cached conversation once its panel is active, before animating it', async () => {
  for (const dirty of [false, true]) {
    const h = catchupHarness(100);
    const steps = [];
    Object.assign(h.context, {
      activeChatId: null, renderedChatId: null, messagesById: new Map(),
      restoreInlineMessageDraft: noop, observeConversationGeometry: noop,
      restoreConversationView() {
        steps.push('attach');
        h.context.renderedChatId = 7;
        return () => steps.push('position');
      },
      applyDraft: () => steps.push('draft'),
      renderMessages: () => steps.push('render'),
      setChatPanelOpen: () => steps.push('activate'),
      animateConversation: () => steps.push('animate'),
    });
    if (dirty) h.context.conversationDirty.add(7);
    const request = h.context.api.openChat(7, false, true, true);
    const syncSteps = steps.slice();
    await request;
    assert.deepEqual(syncSteps, dirty
      ? ['attach', 'position', 'render', 'draft', 'activate', 'animate']
      : ['attach', 'draft', 'activate', 'position', 'animate']);
    assert.equal(steps.filter(s => s === 'position').length, 1);
  }
});

test('a delayed open respects reading a restored chat, without breaking explicit return to latest', async () => {
  for (const [label, manual, before, after, keep] of [
    ['scroll while login revalidates', false, true, false, true],
    ['login starts after scrolling', false, false, false, true],
    ['scroll while reopening', true, true, false, true],
    ['return to latest', true, false, false, false],
    ['still following the tail', false, true, true, false],
    ['the reader came back down', false, false, true, false],
  ]) {
    const {context, server} = catchupHarness(100);
    const positions = [];
    let deliver;
    context.renderMessages = (_payload, preserve) => positions.push(preserve);
    context.requestStartupJson = url => new Promise(resolve => { deliver = () => resolve(server.read(url)); });
    context.conversationFollowsEnd = before;
    const refreshing = context.api.openChat(7, false, true, manual);
    context.conversationFollowsEnd = after;
    deliver();
    assert.ok(await refreshing, label);
    assert.deepEqual(positions, [keep], label);
  }
});
