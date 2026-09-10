import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function boot(items, {mobile = false, now = Date.now()} = {}) {
  const stored = new Map(items.map(item => [item.clientId, structuredClone(item)]));
  const sent = [], scheduled = [], opened = [];
  const context = vm.createContext({
    Date: {now: () => now}, Number, String, Set, Map,
    serverState: {current_user: {id: 1}}, activeChatId: 7, navigator: {onLine: true},
    outboxFlushPromise: null, outboxSessionPaused: false, outboxFlushRequested: false,
    cancelledUploadIds: new Set(), pendingSendsByChat: new Map(),
    optimisticMessagesByChat: new Map(), failedSendsByChat: new Map(), outboxOperationsByChat: new Map(),
    listOutboxItems: async () => [...stored.values()].map(item => structuredClone(item)),
    putOutboxItem: async item => stored.set(item.clientId, structuredClone(item)),
    deleteOutboxItem: async item => stored.delete(item.clientId),
    withOutboxLock: operation => operation(), scheduleOutboxFlush: delay => scheduled.push(delay),
    sendOutboxItem: async item => {sent.push(item.clientId); return {message: {id: 10}};},
    renderOutboxItem() {}, registerOutboxOperation() {}, removeOutboxOperation() {},
    removeOutboxVisual() {}, releaseOutboxPreview() {}, markComposerDraftSynced() {},
    applyConfirmedOutboxResponse() {}, playSound() {}, outboxChannel: null,
    loadState: async () => {}, openChat: async (...args) => opened.push(args),
    app: {classList: {contains: () => !mobile}},
  });
  vm.runInContext(`${section('  async function flushOutbox()', '  const enqueueOutboxItem =')}
    globalThis.api = {flushOutbox, restoreOutbox};`, context);
  return {...context.api, sent, scheduled, stored, opened};
}
const item = (extra = {}) => ({clientId: 'same-id-after-restart', userId: 1, chatId: 7,
  type: 'text', status: 'queued', createdAt: '2026-09-10T00:00:00Z', ...extra});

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
