import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const moduleText = name => readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8');
const account = id => ({ current_user: { id }, receipt: 'client-v1' });
const event = (id, sender = 2) => ({ id, kind: 'message', payload: { sender_id: sender, message_id: id } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function requests(storage = new Map()) {
  const timers = new Map(), calls = [];
  const session = { serverState: account(1), startupViewGeneration: 1, csrfToken: 'device' };
  let nextTimer = 0, fail = false;
  const window = {
    setTimeout(run, ms) { timers.set(++nextTimer, { run, ms }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  const localStorage = {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  const fetch = async (url, options) => {
    if (url.startsWith('/api/chats/')) return Response.json({ messages: [
      { id: 20, sender_id: 2 }, { id: 21, mine: true, sender_id: 1 }, { id: 22, delivered_at: 'sent', sender_id: 2 },
      { id: 23, provisional: true, sender_id: 2 },
    ] });
    assert.equal(url, '/api/delivery');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.get('X-CSRF-Token'), 'device');
    calls.push(JSON.parse(options.body).message_ids);
    if (fail) throw new Error('offline');
    return Response.json({ ok: true });
  };
  vm.runInNewContext(moduleText('client-requests'), {
    window, fetch, localStorage, Headers, FormData, AbortController, DOMException, navigator: { onLine: true },
  });
  const client = window.TaktClientRequests({ session, getDevicePublicKey: () => null,
    waitForClientOperation: promise => promise, tr: label => label });
  const fire = async () => {
    const [id, timer] = timers.entries().next().value;
    timers.delete(id);
    timer.run();
    await tick();
    return timer.ms;
  };
  return { ...client, session, calls, fire, timers, storage, fail: value => { fail = value; } };
}

test('receipt batches contain only real incoming messages and survive a failed POST and restart', async () => {
  const device = requests();
  const partial = event(9);
  partial.payload.requires_history = true;
  device.deliveryReceipts.events([event(1), event(1), event(3, 1), partial, { kind: 'chat', payload: { message_id: 6 } }]);
  await device.requestJson('/api/chats/1/messages?peek=1&before=25');
  device.fail(true);
  await device.fire();
  assert.deepEqual(device.calls, [[1, 20]]);
  assert.equal(device.timers.size, 1);
  const restart = requests(device.storage);
  restart.deliveryReceipts.resume();
  await restart.fire();
  assert.deepEqual(restart.calls, [[1, 20]]);
  assert.equal(restart.storage.size, 0);
  assert.equal(restart.timers.size, 0);
});

test('queued acknowledgements retry, split at 100, and cannot follow a session change', async () => {
  const device = requests();
  device.deliveryReceipts.events(Array.from({ length: 107 }, (_, i) => event(i + 1)));
  device.fail(true);
  await device.fire();
  device.fail(false);
  assert.ok(await device.fire() >= 500);
  assert.deepEqual(device.calls.map(batch => batch.length), [100, 100, 7]);
  device.deliveryReceipts.events([event(200)]);
  device.session.serverState = account(3);
  device.session.startupViewGeneration++;
  await device.fire();
  assert.equal(device.calls.length, 3);
  assert.equal(device.timers.size, 0);
});

test('stale cursor only moves after a successful snapshot and history recovery, then drains each page once', async () => {
  const window = {};
  vm.runInNewContext(moduleText('realtime-transport'), { window, AbortController, navigator: { onLine: true }, document: {} });
  const realtime = { realtimeCursor: 2, realtimeRetryMs: 500 };
  const after = [], handled = [], confirmed = [];
  let retry = true;
  const requestJson = async url => {
    if (after.length > 8) { realtime.realtimeRunning = false; return {}; } const query = new URL(url, 'http://localhost').searchParams;
    if (query.get('receipt') !== 'client-v1') { realtime.realtimeRunning = false; return {}; }
    const cursor = Number(query.get('after'));
    after.push(cursor);
    if (cursor < 10) return { receipt: 'client-v1', resync_required: true, events: [event(3)], cursor: 8, latest_cursor: 10 };
    if (cursor === 10) return { receipt: 'client-v1', events: [event(11)], cursor: 11, latest_cursor: 12 };
    if (cursor === 11) return { receipt: 'client-v1', events: [event(12)], cursor: 12, latest_cursor: 12 };
    realtime.realtimeRunning = false;
    return {};
  };
  const { startRealtime } = window.TaktRealtimeTransport({
    realtime, getState: () => account(1), isStartupPending: () => false, requestJson,
    waitForClientOperation: promise => promise, wait: async () => {}, schedulePoll() {}, poll() {},
    recordOperationalMetric() {},
    recoverRealtime: async () => {
      if (retry) { retry = false; throw new Error('history unavailable'); }
      return 10;
    },
    handleRealtimeEvents: async events => { handled.push(...events.map(e => e.id)); },
    deliveryReceipts: { resume() {}, events: events => confirmed.push(...events.map(e => e.id)) },
  });
  startRealtime();
  await tick();
  assert.deepEqual(after, [2, 2, 10, 11, 12]);
  assert.deepEqual(handled, [11, 12]);
  assert.deepEqual(confirmed, handled);
  assert.equal(realtime.realtimeCursor, 12);
});

test('replacement history walks backwards to its anchor, with no stale rows, gaps or duplicates', async () => {
  const window = {};
  vm.runInNewContext(moduleText('conversation-history') + moduleText('conversation-lifecycle'), { window });
  const { mergeHistoryPage } = window.TaktConversationHistory({});
  const page = (first, last) => ({ chat: { id: 42 }, next_before: first > 1 ? first : null,
    messages: Array.from({ length: 1 + last - first }, (_, i) => ({ id: i + first })) });
  const before = [];
  const replacement = await window.TaktRecoveryHistory(page(161, 240), 35, async cursor => {
    before.push(cursor);
    return page(cursor - 80, cursor);
  }, mergeHistoryPage);
  assert.deepEqual(before, [161, 81]);
  assert.deepEqual(Array.from(replacement.messages, m => m.id), Array.from({ length: 240 }, (_, i) => i + 1));
  assert.equal(replacement.next_before, null);
  await assert.rejects(window.TaktRecoveryHistory(page(161, 240), 1, async () => page(161, 240), mergeHistoryPage));
  const bounded = await window.TaktRecoveryHistory(page(921, 1000), 1,
    async cursor => page(cursor - 80, cursor - 1), mergeHistoryPage);
  assert.equal(bounded.messages.length, 480);
  assert.equal(bounded.next_before, 521);
  const unanchored = await window.TaktRecoveryHistory(page(161, 240), 0,
    async cursor => page(cursor - 80, cursor - 1), mergeHistoryPage, 173);
  assert.equal(unanchored.messages.length, 240);
});

test('gap recovery invalidates untrusted snapshots, not drafts, and rejects failed active history', async () => {
  const window = {};
  vm.runInNewContext(moduleText('realtime-sync'), { window });
  const cached = new Map([[11, { messages: [{ id: 7 }] }], [12, { messages: [{ id: 8 }] }]]);
  const drafts = new Map([[11, 'unfinished']]);
  const groups = [], discarded = [], opened = [], dirty = new Set();
  const state = { ...account(1), event_cursor: 500, replay_floor: 410, chats: [{ id: 11, kind: 'group' }] };
  let loaded = false;
  const navigation = { historyNavigationEpoch: 3 };
  vm.runInNewContext(moduleText('conversation-lifecycle'), { window });
  const lifecycle = window.TaktConversationLifecycle({ navigation });
  const { recoverRealtime, reconcileConversationAccess } = window.TaktRealtimeRecovery({
    app: { classList: { contains: () => true } }, navigation,
    getActiveChatId: () => 11, getRenderedChatId: () => 11,
    getSessionGeneration: () => 1, getState: () => state,
    conversationCache: cached, conversationDirty: dirty, remoteTypingByChat: new Map(),
    localComposerDrafts: drafts, discardConversationView: id => discarded.push(id),
    invalidatePeerProfilePages() {}, suspendConversationWarm() {},
    syncGroupPolicy: (...args) => groups.push(args),
    loadState: async () => {
      assert.equal(navigation.recoveringHistory(), true);
      // A completed draft flush would otherwise start a read=1 request and
      // invalidate the token used to recover older pages.
      assert.equal(await lifecycle.openChat(11, true, true), undefined);
      return state;
    },
    openChat: async (...args) => { opened.push(args); return loaded && { chat: { id: 11 }, messages: [] }; },
  });
  // /state can win the race against an older /events long poll.
  reconcileConversationAccess({ ...state, event_cursor: 20 }, state);
  assert.equal(cached.has(11), false);
  await assert.rejects(recoverRealtime(410, () => true));
  assert.equal(navigation.recoveringHistory, null);
  assert.equal(opened[0][4], 0);
  assert.equal(opened[0][5].oldest, 7);
  assert.equal(cached.size, 0);
  assert.ok(discarded.includes(12));
  assert.equal(drafts.get(11), 'unfinished');
  loaded = true;
  assert.equal(await recoverRealtime(410, () => true), 500);
  assert.equal(navigation.recoveringHistory, null);
  assert.equal(opened[1][5].oldest, 7, 'a failed first page must not lose the reading anchor');
  assert.deepEqual(groups.at(-1), [11, 'resync']);
});

test('membership changes close stale group controls, discard views and fence old page requests without losing drafts', () => {
  const window = {};
  vm.runInNewContext(moduleText('realtime-sync'), { window });
  for (const next of [null, { history_after: 90 }, { events_after: 510 }]) {
    const old = { id: 42, kind: 'group', history_after: 10, events_after: 300 };
    const previous = { ...account(1), chats: [old], event_cursor: 500 };
    const state = { ...account(1), chats: next ? [{ ...old, ...next }] : [], event_cursor: 600 };
    const navigation = { historyNavigationEpoch: 3, chatRequestToken: 4 };
    const cached = new Map([[42, { messages: [{ id: 11 }] }]]);
    const groups = [], discarded = [], cleared = [], refreshed = [], drafts = new Map([[42, 'unsaved']]);
    const { reconcileConversationAccess } = window.TaktRealtimeRecovery({
      navigation, getActiveChatId: () => 42, getRenderedChatId: () => 42, getState: () => state,
      conversationCache: cached, conversationDirty: new Set(), remoteTypingByChat: new Map(),
      discardConversationView: id => discarded.push(id), localComposerDrafts: drafts,
      invalidatePeerProfilePages() {}, suspendConversationWarm() {}, syncGroupPolicy: (...args) => groups.push(args),
      clearRestrictedHistory: () => cleared.push(42), scheduleRealtimeRefresh: (...args) => refreshed.push(args),
    });
    reconcileConversationAccess(previous, state);
    assert.equal(cached.size, 0);
    assert.deepEqual(discarded, [42]);
    assert.deepEqual(groups, [[42, 'access-revoked']]);
    assert.deepEqual(cleared, [42]);
    assert.equal(navigation.historyNavigationEpoch, 4);
    assert.equal(navigation.chatRequestToken, 5);
    assert.equal(refreshed.length, next ? 1 : 0);
    assert.equal(drafts.get(42), 'unsaved');
  }
});

test('a group request cannot hide a membership change or revocation from the same page', async () => {
  const window = {};
  vm.runInNewContext(moduleText('realtime-event-router'), { window });
  const groups = [];
  const state = { ...account(1), chats: [{ id: 9, kind: 'group' }, { id: 42, kind: 'group' }] };
  const handle = window.TaktRealtimeEventRouter({
    getState: () => state, getChatId: () => 0, conversationDirty: new Set(),
    syncGroupPolicy: (...args) => groups.push(args), scheduleRealtimeRefresh() {},
  });
  const update = (chat_id, action) => ({ chat_id, kind: 'chat', payload: { action } });
  await handle([update(9, 'group-members'), update(9, 'group-requests'),
    update(42, 'access-revoked'), update(42, 'group-policy'), update(42, 'group-requests')]);
  assert.deepEqual(groups, [[9, 'group-members'], [42, 'access-revoked']]);
});

test('a late page from a previous membership cannot revoke the new one or paint its old messages', async () => {
  const window = {};
  vm.runInNewContext(moduleText('realtime-event-router'), { window });
  const actions = [], revoked = [];
  const state = { ...account(1), chats: [{ id: 9, kind: 'group', events_after: 80, history_after: 17 }] };
  const handle = window.TaktRealtimeEventRouter({
    getState: () => state, getChatId: () => 0, conversationDirty: new Set(),
    revokeConversationAccess: id => revoked.push(id), syncGroupPolicy: (...args) => actions.push(args),
    scheduleRealtimeRefresh() {},
  });
  const removal = { id: 80, chat_id: 9, kind: 'chat', payload: { action: 'access-revoked' } };
  await handle([removal, { ...event(79), chat_id: 9 }, { ...event(81), chat_id: 9, payload: { message_id: 17 } }]);
  assert.deepEqual(actions, []);
  assert.deepEqual(revoked, []);
  await handle([{ ...removal, id: 82 }]);
  assert.deepEqual(actions, [[9, 'access-revoked']]);
  assert.deepEqual(revoked, [9]);
});

test('an old history response is neither displayed nor acknowledged after rejoining a group', async () => {
  for (const query of ['peek=1&limit=80', 'peek=1&before=120', 'peek=1&after=12', 'read=1&through=20']) {
    const device = requests();
    device.session.serverState.chats = [{ id: 1, kind: 'group', events_after: 0, history_after: 0 }];
    const pending = device.requestJson('/api/chats/1/messages?' + query);
    device.session.serverState.chats = [{ id: 1, kind: 'group', events_after: 31, history_after: 25 }];
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(device.timers.size, 0);
    assert.equal(device.storage.size, 0);
  }
});

test('resync rejects invalid boundaries and pages from a different membership', async () => {
  const window = {};
  vm.runInNewContext(moduleText('conversation-history') + moduleText('conversation-lifecycle'), { window });
  const { mergeHistoryPage } = window.TaktConversationHistory({});
  const valid = { chat: { id: 42, history_after: 0, events_after: 2 }, messages: [{ id: 6 }], next_before: 6 };
  const invalid = [
    { ...valid, next_before: 'wrong' },
    { ...valid, messages: [{ id: 5 }], next_before: -1 },
    { ...valid, messages: [{ id: 2 }], chat: { ...valid.chat, events_after: 7 }, next_before: null },
  ];
  for (const badPage of invalid) {
    await assert.rejects(window.TaktRecoveryHistory(valid, 2, async () => badPage, mergeHistoryPage));
  }
});

test('a delayed file read cannot borrow credentials after an account change', async () => {
  const window = {};
  let session = true, started = false;
  vm.runInNewContext(moduleText('outbox-transport'), { window, Blob, File, WeakSet,
    navigator: { userAgent: '' }, document: { documentElement: { dataset: {} } },
    XMLHttpRequest: class { constructor() { started = true; } } });
  const transport = window.TaktOutboxTransport({
    isSessionPaused: () => false, getUserId: () => 1, cancelledUploadIds: new Set(), renderOutboxItem() {},
  });
  const task = transport.sendOutboxItem({ userId: 1, clientId: 'upload', type: 'attachment', file: new Blob() }, () => session);
  session = false;
  await assert.rejects(task, error => error.cancelled);
  assert.equal(started, false);
});

test('group uploads, text, media and draft operations send the queued admission, including zero', async () => {
  const window = { setTimeout() {}, clearTimeout() {} }, routes = [];
  class Upload {
    upload = { addEventListener() {} };
    status = 201;
    response = { message: { id: 12 } };
    open(method, url) { routes.push([method, url]); }
    setRequestHeader() {}
    addEventListener(name, fn) { this[name] = fn; }
    send() { this.load(); this.loadend(); }
  }
  vm.runInNewContext(moduleText('outbox-transport'), {
    window, Blob, File, FormData, AbortController, navigator: { userAgent: '' }, XMLHttpRequest: Upload,
  });
  const { sendOutboxItem } = window.TaktOutboxTransport({
    isSessionPaused: () => false, getUserId: () => 1, cancelledUploadIds: new Set(), activeUploadRequests: new Map(),
    requestJson: async (url, options) => routes.push([options.method, url]),
    waitForClientOperation: task => task, renderOutboxItem() {}, getUploadCredentials: () => ({}),
  });
  const item = { userId: 1, chatId: 7, clientId: 'id', eventsAfter: 22 };
  await sendOutboxItem({ ...item, type: 'attachment', file: new Blob(), fileName: 'sample.png' });
  await sendOutboxItem({ ...item, type: 'text' });
  await sendOutboxItem({ ...item, type: 'media', eventsAfter: 0 });
  await sendOutboxItem({ ...item, type: 'operation', method: 'DELETE', url: '/api/chats/7/draft' });
  await sendOutboxItem({ ...item, type: 'operation', method: 'PUT', url: '/api/chats/7/draft' });
  await sendOutboxItem({ ...item, type: 'text', eventsAfter: undefined });
  assert.deepEqual(routes, [
    ['POST', '/api/chats/7/attachments?events_after=22'], ['POST', '/api/chats/7/messages?events_after=22'],
    ['POST', '/api/chats/7/media?events_after=0'], ['DELETE', '/api/chats/7/draft?events_after=22'],
    ['PUT', '/api/chats/7/draft?events_after=22'], ['POST', '/api/chats/7/messages'],
  ]);
});
