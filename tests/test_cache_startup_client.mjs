import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../static/js/conversation-storage.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('  const hydrateConversationCache ='), source.indexOf('  const isConversationCacheOwner ='));
const turn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const snapshot = (userId, chatId, body, updatedAt = chatId) => ({ key: `${userId}:${chatId}`, userId, chatId, updatedAt,
  payload: { chat: { id: chatId }, messages: [{ id: chatId, body }] } });

function harness() {
  const priority = deferred(), snapshots = deferred(), dimensions = deferred(), reads = [], deleted = [];
  const stores = {
    snapshots: { get: key => { reads.push(key); return priority.promise; }, index: () => ({ getAll: () => snapshots.promise }) },
    mediaDimensions: { index: () => ({ getAll: () => dimensions.promise }), delete: key => deleted.push(key) },
  };
  const context = vm.createContext({ serverState: { current_user: { id: 1 }, chats: [{ id: 7 }, { id: 8 }, { id: 9 }] },
    conversationHydrationGeneration: 0, conversationCacheUserId: 1, conversationCacheLimit: 2, mediaDimensionCacheLimit: 2,
    conversationCache: new Map(), conversationRenderStart: new Map(), conversationWindows: new Map(), conversationDirty: new Set(),
    mediaDimensionCache: new Map(), mediaPreviewLayoutCache: new Map(), reportedMediaDimensions: new Set(),
    clearReadyMediaPreviews() {}, revealedSpoilers: new Set(), clearConversationViewCache() {},
    window: { taktNativeNormalizeApiUrls: payload => ({ ...payload, normalized: true }) },
    openConversationDatabase: async () => ({ transaction: name => ({ objectStore: () => stores[name] }) }),
    indexedRequest: request => request, conversationSnapshotKey: (user, chat) => `${user}:${chat}`,
  });
  context.getState = () => context.serverState;
  context.resetMediaAndViews = () => context.conversationCache.clear();
  vm.runInContext(code + 'globalThis.hydrate=hydrateConversationCache;', context);
  return { context, priority, snapshots, dimensions, reads, deleted };
}

test('selected chat restores before slow archive and media metadata, without evicting newer memory data', async () => {
  const h = harness();
  let ready = false;
  const task = h.context.hydrate(1, h.context.serverState.chats, { priorityChatId: 7 }).then(() => { ready = true; });
  await turn();
  h.priority.resolve(snapshot(1, 7, 'selected from disk'));
  await turn();
  assert.equal(ready, true, 'The selected chat must not wait for every cached conversation and image dimension');
  await task;
  assert.deepEqual(h.reads, ['1:7']);
  assert.equal(h.context.conversationCache.get(7).messages[0].body, 'selected from disk');
  assert.equal(h.context.conversationCache.get(7).normalized, true, 'Native media credentials must be renewed');
  h.context.conversationCache.set(8, snapshot(1, 8, 'fresh from network').payload);
  h.context.conversationDirty.add(8);
  h.snapshots.resolve([snapshot(1, 7, 'old selected'), snapshot(1, 8, 'old network'), snapshot(1, 9, 'other')]);
  h.dimensions.resolve([]);
  await turn();
  assert.equal(h.context.conversationCache.get(8).messages[0].body, 'fresh from network');
  assert.equal(h.context.conversationCache.get(7).messages[0].body, 'selected from disk');
  assert.equal(h.context.conversationDirty.has(8), true);
  assert.equal(h.context.conversationCache.size, 2);
});

test('startup without a selected chat never waits for the archive', async () => {
  const h = harness(); let ready = false;
  h.context.hydrate(1, h.context.serverState.chats, { priorityChatId: 0 }).then(() => { ready = true; });
  await turn();
  assert.equal(ready, true);
  assert.deepEqual(h.reads, []);
  h.snapshots.resolve([snapshot(1, 7, 'cache')]); h.dimensions.resolve([]);
  await turn();
  assert.equal(h.context.conversationCache.get(7).messages[0].body, 'cache');
});

test('late disk data cannot overwrite realtime updates or restore a removed chat', async () => {
  const h = harness(), task = h.context.hydrate(1, h.context.serverState.chats);
  await turn();
  h.context.conversationCache.set(7, snapshot(1, 7, 'edited elsewhere').payload);
  h.context.serverState.chats = [{ id: 7 }];
  h.context.mediaDimensionCache.set('photo', { width: 800, height: 600 });
  h.snapshots.resolve([snapshot(1, 7, 'old'), snapshot(1, 8, 'deleted chat')]);
  h.dimensions.resolve([{ key: '1:photo', mediaKey: 'photo', width: 100, height: 100 }]);
  await task;
  assert.equal(h.context.conversationCache.get(7).messages[0].body, 'edited elsewhere');
  assert.equal(h.context.conversationCache.has(8), false);
  assert.equal(h.context.mediaDimensionCache.get('photo').width, 800);
});

test('an account switch fences pending cache reads and disk pruning', async () => {
  const h = harness(), task = h.context.hydrate(1, h.context.serverState.chats);
  await turn();
  h.context.serverState.current_user.id = 2;
  h.context.conversationCacheUserId = 2;
  h.snapshots.resolve([snapshot(1, 7, 'private old account')]);
  h.dimensions.resolve(Array.from({ length: 3 }, (_, id) => ({ key: `1:${id}`, mediaKey: String(id), width: 100, height: 100 })));
  await task;
  assert.equal(h.context.conversationCache.size, 0);
  assert.equal(h.context.mediaDimensionCache.size, 0);
  assert.deepEqual(h.deleted, []);
});

test('background restoration preserves recent chat and media eviction order', async () => {
  const h = harness(), task = h.context.hydrate(1, h.context.serverState.chats);
  await turn();
  h.context.conversationCache.set(7, snapshot(1, 7, 'selected now').payload);
  h.context.mediaDimensionCache.set('fresh', { width: 800, height: 600 });
  h.snapshots.resolve([snapshot(1, 8, 'old'), snapshot(1, 9, 'more recent')]);
  // Media reads stay stalled; other saved chats must still become available.
  await turn();
  assert.deepEqual([...h.context.conversationCache.keys()], [9, 7]);
  h.dimensions.resolve([
    { key: '1:old', mediaKey: 'old', width: 100, height: 100, updatedAt: 1 },
    { key: '1:recent', mediaKey: 'recent', width: 200, height: 200, updatedAt: 2 },
  ]);
  await task;
  assert.deepEqual([...h.context.mediaDimensionCache.keys()], ['recent', 'fresh']);
});

test('superseded hydration for the same account cannot install its earlier snapshot', async () => {
  const h = harness(), oldRead = deferred(), newRead = deferred();
  let reads = 0;
  h.context.openConversationDatabase = async () => ({ transaction: name => ({ objectStore: () => name === 'snapshots'
    ? { index: () => ({ getAll: () => ++reads === 1 ? oldRead.promise : newRead.promise }) }
    : { index: () => ({ getAll: () => Promise.resolve([]) }) } }) });
  const first = h.context.hydrate(1, h.context.serverState.chats);
  await turn();
  const second = h.context.hydrate(1, h.context.serverState.chats);
  await turn();
  oldRead.resolve([snapshot(1, 7, 'superseded')]);
  await first;
  assert.equal(h.context.conversationCache.size, 0);
  newRead.resolve([snapshot(1, 7, 'current')]);
  await second;
  assert.equal(h.context.conversationCache.get(7).messages[0].body, 'current');
});

test('a stale account cannot clear current chats before opening storage', async () => {
  const h = harness();
  h.context.conversationCache.set(7, snapshot(1, 7, 'current account').payload);
  h.context.openConversationDatabase = () => assert.fail('A stale account must not open storage');
  await h.context.hydrate(2, [{ id: 7 }]);
  assert.equal(h.context.conversationCacheUserId, 1);
  assert.equal(h.context.conversationCache.get(7).messages[0].body, 'current account');
});

test('disk history must match the account, replay floor and current membership including a rejoin with full history', async () => {
  for (const [record, valid] of [
    [{ userId: 2 }, false], [{ eventCursor: 99 }, false], [{ historyAfter: 3 }, false],
    [{ eventsAfter: 12 }, false], [{ eventsAfter: undefined }, false], [{}, true],
  ]) {
    const h = harness();
    h.context.serverState.replay_floor = 100;
    h.context.serverState.chats[0] = { id: 7, kind: 'group', history_after: 0, events_after: 88 };
    const task = h.context.hydrate(1, h.context.serverState.chats, { priorityChatId: 7 });
    h.priority.resolve({ ...snapshot(1, 7, 'history'), eventCursor: 100, historyAfter: 0, eventsAfter: 88, ...record });
    h.snapshots.resolve([]);
    h.dimensions.resolve([]);
    await task;
    assert.equal(h.context.conversationCache.has(7), valid, JSON.stringify(record));
  }
});

test('a preview cannot relabel expired history and a late database open cannot cross memberships', async () => {
  const window = {}, database = deferred(), writes = [];
  vm.runInNewContext(source, { window });
  window.indexedDB = {};
  const chat = { id: 7, history_after: 3, events_after: 18 };
  const state = { current_user: { id: 1 }, chats: [chat], event_cursor: 900, replay_floor: 240 };
  const { persistConversationSnapshot } = window.TaktConversationStorage({
    getState: () => state, openClientDatabase: () => database.promise, conversationCacheLimit: 6,
    indexedRequest: async () => 1,
  });
  const old = { chat, messages: [{ id: 4 }], snapshotCursor: 182 };
  await persistConversationSnapshot(old);
  const pending = persistConversationSnapshot({ ...old, snapshotCursor: 241 });
  state.chats = [{ ...chat, events_after: 89 }];
  database.resolve({ transaction: () => ({
    objectStore: () => ({ put: row => writes.push(row), index: () => ({ count: () => 1 }) }),
    addEventListener: (type, done) => { if (type === 'complete') done(); },
  }) });
  await pending;
  assert.equal(writes.length, 0);
  await persistConversationSnapshot({ chat: state.chats[0], messages: [{ id: 5 }] });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].eventCursor, 900);
  assert.equal(writes[0].eventsAfter, 89);
});
