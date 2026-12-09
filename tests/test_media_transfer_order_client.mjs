import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const queueSource = readFileSync(new URL('../static/js/outbox-queue.js', import.meta.url), 'utf8');
const source = messengerAssemblySource;
const sendSource = readFileSync(new URL('../static/js/composer-send.js', import.meta.url), 'utf8');
const outboxSource = readFileSync(new URL('../static/js/outbox-storage.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const section = (first, last) => {
  const start = source.indexOf(first), end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, `Missing executable section: ${first}`);
  return source.slice(start, end);
};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const item = (clientId, extra = {}) => ({clientId, userId: 1, chatId: 7,
  type: 'attachment', status: 'queued', createdAt: '2026-10-27T12:00:01Z',
  body: 'photo.jpg', fileName: 'photo.jpg', attachments: [], ...extra});

// The production queue reads independent IndexedDB snapshots. Keeping those
// separate from outboxMemory is essential: send() must not mutate the original
// additions object by reference and accidentally hide a stale queued render.
function harness({pausePreview = true, pauseComposerWrite = false} = {}) {
  const previous = item('previous', {type: 'text', createdAt: '2026-10-27T12:00:00Z'});
  const stored = new Map([[previous.clientId, structuredClone(previous)]]);
  const previousPost = deferred(), photoPost = deferred(), previewGate = deferred(), composerGate = deferred();
  const previewEntered = deferred(), composerEntered = deferred();
  const ready = new Set(), rendered = [], sent = [];
  const context = vm.createContext({
    Date, Number, String, Boolean, Set, Map, Promise, window: {clearTimeout: clearImmediate, setTimeout: setImmediate},
    serverState: {current_user: {id: 1}}, activeChatId: 7,
    canReachServer: () => true, navigator: {locks: {request: async (_name, _options, run) => run({})}},
    outboxFlushPromise: null, outboxSessionPaused: false, outboxFlushRequested: false, outboxFlushWake: null,
    cancelledUploadIds: new Set(), pendingSendsByChat: new Map(), outboxMemory: new Map(),
    outboxChannel: null, outboxTabId: 'test-tab', conversationCache: new Map(),
    listOutboxItems: async () => [...stored.values()].map(value => structuredClone(value)),
    outboxStoreOperation: async (_mode, operation) => {
      const writes = [];
      operation({put: value => writes.push(['put', structuredClone(value)]), delete: key => writes.push(['delete', key])});
      await tick();
      for (const [kind, value] of writes) {
        if (kind === 'put') stored.set(value.clientId, value); else stored.delete(value);
      }
    },
    deleteOutboxItem: async (value) => { stored.delete(value.clientId); },
    sendOutboxItem: value => {
      sent.push(value.clientId);
      return value.clientId === 'previous' ? previousPost.promise : photoPost.promise;
    },
    renderOutboxItem: value => rendered.push({id: value.clientId, status: value.status, decoded: ready.has(value.clientId)}),
    prepareOutboxPreviewFrames: async value => {
      if (value.type === 'operation') return;
      previewEntered.resolve();
      if (pausePreview) await previewGate.promise;
      ready.add(value.clientId);
    },
    localComposerDrafts: new Map(), androidBlobStorage: false,
    writeComposerJournal() {},
    writeComposerRecord: async () => { composerEntered.resolve(); if (pauseComposerWrite) await composerGate.promise; },
    showComposerSaveError(error) { throw error; },
    volatileAttachmentTransfer: () => false, showVolatileAttachmentWarning() {},
    removeOutboxVisual() {}, removeOutboxOperation() {}, releaseOutboxPreview() {},
    markComposerDraftSynced() {}, applyConfirmedOutboxResponse() {}, playSound() {},
    loadState: async () => {}, openChat: async () => {}, app: {classList: {contains: () => true}},
    recordOperationalMetric() {}, uploadErrorDimension: () => 'network', showToast() {},
  });
  vm.runInContext(`${outboxSection('  const putOutboxItem =', '  const listOutboxItems =')}
    ${queueSource}
    const { flushOutbox, enqueueOutboxItem, scheduleOutboxFlush } = window.TaktOutboxQueue({
      ...globalThis, putOutboxItem, getState: () => serverState, getChatId: () => activeChatId,
      isPaused: () => outboxSessionPaused, retryAfterSeconds: () => 0,
    });
    ${sendSource}
    const { finishComposerTransfer } = window.TaktComposerSend({ ...globalThis, listOutboxItems, outboxStoreOperation, scheduleOutboxFlush, getState: () => serverState });
    globalThis.api = {flushOutbox, finishComposerTransfer, enqueueOutboxItem};`, context);
  const photo = item('photo');
  const snapshot = {key: '1:7', userId: 1, chatId: 7, pendingItems: [photo],
    body: '', reply: null, attachments: [], revision: 'before', clearRevision: 'after', updatedAt: 1};
  context.localComposerDrafts.set(snapshot.key, snapshot);
  return {...context.api, context, photo, snapshot, stored, ready, rendered, sent,
    previousPost, photoPost, previewGate, composerGate, previewEntered, composerEntered};
}

for (const path of ['composer', 'enqueue']) {
  test(`${path}: a running flush cannot paint newly queued media before its first frame is ready`, async () => {
    const h = harness();
    const flush = h.flushOutbox();
    await tick(); await tick();
    assert.deepEqual(h.sent, ['previous']);
    const transfer = path === 'composer'
      ? h.finishComposerTransfer(h.snapshot) : h.enqueueOutboxItem(h.photo);
    await h.previewEntered.promise;
    // Completing the older POST makes the already-running production flush
    // scan IndexedDB again. It is not waiting for the new transfer's caller.
    h.previousPost.resolve({});
    await tick(); await tick(); await tick();
    const earlyFrames = h.rendered.filter(frame => frame.id === 'photo');
    try {
      assert.deepEqual(earlyFrames, [], 'The outgoing row became visible while its decoded frame was still pending');
      assert.ok(!h.sent.includes('photo'), 'The previous flush published the photo before visual handoff preparation');
    } finally {
      h.previewGate.resolve();
      await transfer;
      h.photoPost.resolve({});
      await flush;
    }
    assert.ok(h.rendered.some(frame => frame.id === 'photo' && frame.decoded), 'The prepared photo must still appear');
  });
}

test('composer cleanup cannot replace a sending media row with an obsolete queued snapshot', async () => {
  const h = harness({pausePreview: false, pauseComposerWrite: true});
  const flush = h.flushOutbox();
  await tick(); await tick();
  const transfer = h.finishComposerTransfer(h.snapshot);
  await h.composerEntered.promise;
  h.previousPost.resolve({});
  await tick(); await tick(); await tick();
  assert.ok(h.sent.includes('photo'), 'Exercise the overlap after durable publication and before composer cleanup');
  assert.equal(h.context.outboxMemory.get('photo')?.status, 'sending');
  const beforeCleanup = h.rendered.length;
  try {
    h.composerGate.resolve();
    await transfer;
    const laterFrames = h.rendered.slice(beforeCleanup).filter(frame => frame.id === 'photo');
    assert.ok(laterFrames.every(frame => frame.status !== 'queued'),
      `Composer cleanup restored a queued row over the active upload: ${JSON.stringify(laterFrames)}`);
  } finally {
    h.composerGate.resolve(); h.photoPost.resolve({});
    await transfer; await flush;
  }
});
