import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function boot(items, {mobile = false, now = Date.now(), sendFailure = null, reportedOnline = true, reachable = true} = {}) {
  const stored = new Map(items.map(item => [item.clientId, structuredClone(item)]));
  const sent = [], scheduled = [], opened = [];
  const context = vm.createContext({
    Date: {now: () => now}, Number, String, Set, Map,
    serverState: {current_user: {id: 1}}, activeChatId: 7, navigator: {onLine: reportedOnline},
    canReachServer: () => reachable,
    outboxFlushPromise: null, outboxSessionPaused: false, outboxFlushRequested: false,
    cancelledUploadIds: new Set(), pendingSendsByChat: new Map(),
    optimisticMessagesByChat: new Map(), failedSendsByChat: new Map(), outboxOperationsByChat: new Map(),
    listOutboxItems: async () => [...stored.values()].map(item => structuredClone(item)),
    putOutboxItem: async item => stored.set(item.clientId, structuredClone(item)),
    deleteOutboxItem: async item => stored.delete(item.clientId),
    withOutboxLock: operation => operation(), scheduleOutboxFlush: delay => scheduled.push(delay),
    sendOutboxItem: async item => {sent.push(item.clientId); if (sendFailure) throw sendFailure; return {message: {id: 10}};},
    renderOutboxItem() {}, registerOutboxOperation() {}, removeOutboxOperation() {},
    removeOutboxVisual() {}, releaseOutboxPreview() {}, markComposerDraftSynced() {},
    applyConfirmedOutboxResponse() {}, playSound() {}, outboxChannel: null,
    loadState: async () => {}, openChat: async (...args) => opened.push(args),
    app: {classList: {contains: () => !mobile}},
  });
  vm.runInContext(`${section('  const retryDelay =', '  const appleWebKitUpload =')}
    ${section('  async function flushOutbox()', '  const enqueueOutboxItem =')}
    globalThis.api = {flushOutbox, restoreOutbox};`, context);
  return {...context.api, sent, scheduled, stored, opened};
}
const item = (extra = {}) => ({clientId: 'same-id-after-restart', userId: 1, chatId: 7,
  type: 'text', status: 'queued', createdAt: '2026-09-10T00:00:00Z', ...extra});

test('a proven server connection flushes queued messages despite a stale offline flag', async () => {
  const connected = boot([item()], {reportedOnline: false, reachable: true});
  await connected.flushOutbox();
  assert.deepEqual(connected.sent, ['same-id-after-restart']);
  const disconnected = boot([item()], {reportedOnline: false, reachable: false});
  await disconnected.flushOutbox();
  assert.deepEqual(disconnected.sent, []);
  assert.equal(disconnected.stored.size, 1);
});

test('another tab settling an item cannot resurrect a stale durable outbox copy', async () => {
  const persisted = [item({clientId: 'remote-updated', status: 'queued', attempts: 2})];
  const memory = new Map([
    ['remote-updated', item({clientId: 'remote-updated', status: 'sending', attempts: 1})],
    ['remote-deleted', item({clientId: 'remote-deleted', status: 'sending'})],
    ['volatile', item({clientId: 'volatile', volatile: true})],
  ]);
  const database = {transaction: () => ({objectStore: () => ({index: () => ({getAll: () => {
    const listeners = new Map();
    const request = {result: persisted.map(entry => structuredClone(entry)), addEventListener: (name, fn) => listeners.set(name, fn)};
    queueMicrotask(() => listeners.get('success')?.());
    return request;
  }})})})};
  const context = vm.createContext({outboxMemory: memory, openOutboxDatabase: async () => database, Map});
  vm.runInContext(`${section('  const listOutboxItems =', '  const outboxPreviewUrl =')}globalThis.list = listOutboxItems;`, context);
  const listed = await context.list(1);
  assert.deepEqual(Array.from(listed, entry => entry.clientId).sort(), ['remote-updated', 'volatile']);
  assert.equal(listed.find(entry => entry.clientId === 'remote-updated').attempts, 2);
});

test('restart resumes an interrupted send with its original id without reopening mobile chat', async () => {
  for (const mobile of [false, true]) {
    const h = boot([item({status: 'sending'})], {mobile});
    await h.restoreOutbox();
    assert.equal(h.stored.values().next().value.status, 'queued');
    await h.flushOutbox();
    assert.deepEqual(h.sent, ['same-id-after-restart']);
    assert.equal(h.stored.size, 0);
    assert.equal(h.opened[0][2], !mobile);
  }
});

test('restart restores a pending retry timer without sending early or touching permanent failures', async () => {
  const h = boot([item({autoRetry: true, nextAttemptAt: 6000}),
    item({clientId: 'permanent', status: 'failed', autoRetry: false})], {now: 1000});
  await h.restoreOutbox(); await h.flushOutbox();
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.scheduled, [5000]);
  assert.equal(h.stored.size, 2);
  const due = boot([...h.stored.values()], {now: 6000});
  await due.restoreOutbox(); await due.flushOutbox();
  assert.deepEqual(due.sent, ['same-id-after-restart']);
  assert.deepEqual([...due.stored.keys()], ['permanent']);
});

test('rate-limited outbox waits for Retry-After and keeps its durable id', async () => {
  const failure = Object.assign(new Error('Rate limited'), {status: 429, retryAfter: 90});
  const h = boot([item()], {now: 1000, sendFailure: failure});
  await h.flushOutbox();
  const pending = h.stored.values().next().value;
  assert.equal(pending.clientId, 'same-id-after-restart');
  assert.equal(pending.status, 'queued');
  assert.equal(pending.autoRetry, true);
  assert.equal(pending.nextAttemptAt, 91000);
  assert.deepEqual(h.scheduled, [90000]);
});

test('transient failure still auto-retries after its visible retry control appears', async () => {
  const failure = Object.assign(new Error('Network unavailable'), {status: 0});
  const h = boot([item({attempts: 11})], {now: 1000, sendFailure: failure});
  await h.flushOutbox();
  const pending = h.stored.values().next().value;
  assert.equal(pending.attempts, 12);
  assert.equal(pending.status, 'failed');
  assert.equal(pending.autoRetry, true);
  assert.ok(h.scheduled[0] > 0);
  const retry = boot([pending], {now: pending.nextAttemptAt});
  await retry.flushOutbox();
  assert.deepEqual(retry.sent, ['same-id-after-restart']);
  assert.equal(retry.stored.size, 0);
});

test('a later message cannot overtake a delayed retry in the same chat after wake or restart', async () => {
  const first=item({clientId:'first',nextAttemptAt:6000,autoRetry:true});
  const second=item({clientId:'second',createdAt:'2026-09-10T00:00:01Z'});
  const other=item({clientId:'other-chat',chatId:8,createdAt:'2026-09-10T00:00:02Z'});
  const h=boot([first,second,other],{now:1000});
  await h.restoreOutbox();await h.flushOutbox();
  assert.deepEqual(h.sent,['other-chat']);
  const resumed=boot([...h.stored.values()],{now:6000});await resumed.flushOutbox();
  assert.deepEqual(resumed.sent,['first','second']);
});
