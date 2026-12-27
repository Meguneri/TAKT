import { clientRequestsSource, workflowSection } from './helpers/client-workflows.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const queueSource = readFileSync(new URL('../static/js/outbox-queue.js', import.meta.url), 'utf8');
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const outboxSource = readFileSync(new URL('../static/js/outbox-storage.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function boot(items, {mobile = false, now = Date.now(), sendFailure = null, send = null, refresh = async () => {}, confirm = () => {}, reportedOnline = true, reachable = true} = {}) {
  const stored = new Map(items.map(item => [item.clientId, structuredClone(item)]));
  const sent = [], scheduled = [], opened = [];
  const context = vm.createContext({
    Date: {now: () => now}, Number, String, Set, Map,
    serverState: {current_user: {id: 1}}, activeChatId: 7, navigator: {onLine: reportedOnline, locks: {request: async (_name, _options, run) => run({})}},
    canReachServer: () => reachable,
    outboxFlushPromise: null, outboxSessionPaused: false, outboxFlushRequested: false, outboxFlushWake: null,
    outboxRestoreToken: 0, startupViewGeneration: 0,
    cancelledUploadIds: new Set(), pendingSendsByChat: new Map(),
    optimisticMessagesByChat: new Map(), failedSendsByChat: new Map(), outboxOperationsByChat: new Map(),
    listOutboxItems: async () => [...stored.values()].map(item => structuredClone(item)),
    putOutboxItem: async item => stored.set(item.clientId, structuredClone(item)),
    deleteOutboxItem: async item => stored.delete(item.clientId),
    window: {clearTimeout() {}, setTimeout(_run, delay) { scheduled.push(delay); return scheduled.length; }},
    sendOutboxItem: async item => {sent.push(item.clientId); if (sendFailure) throw sendFailure; return send ? send(item) : {message: {id: 10}};},
    renderOutboxItem() {}, registerOutboxOperation() {}, removeOutboxOperation() {},
    removeOutboxVisual() {}, releaseOutboxPreview() {}, markComposerDraftSynced() {},
    applyConfirmedOutboxResponse: confirm, playSound() {}, outboxChannel: null,
    loadState: refresh, openChat: async (...args) => opened.push(args),
    app: {classList: {contains: () => !mobile}}, recordOperationalMetric() {}, uploadErrorDimension: () => 'network', showToast() {},
  });
  vm.runInContext(`${workflowSection(clientRequestsSource, "  const retryAfterSeconds =", "  const requestJson =")}
    ${queueSource}
    globalThis.api = window.TaktOutboxQueue({
      ...globalThis, getState: () => serverState, getChatId: () => activeChatId,
      isPaused: () => outboxSessionPaused, getGeneration: () => startupViewGeneration, retryAfterSeconds,
      listOutboxItems: (...args) => listOutboxItems(...args), renderOutboxItem: (...args) => renderOutboxItem(...args),
    });`, context);
  return {...context.api, sent, scheduled, stored, opened, context};
}
const item = (extra = {}) => ({clientId: 'same-id-after-restart', userId: 1, chatId: 7,
  type: 'text', status: 'queued', createdAt: '2026-09-10T00:00:00Z', ...extra});
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };

test('a delayed restored outbox cannot inject drafts or rows into another account or a signed-out view', async () => {
  for(const nextUser of [2,null]) {
    const h=boot([]),read=deferred(),rendered=[];
    h.context.listOutboxItems=()=>read.promise;
    h.context.renderOutboxItem=value=>rendered.push(value.clientId);
    const restore=h.restoreOutbox();
    h.context.serverState=nextUser?{current_user:{id:nextUser},drafts:[{chat_id:7,body:'Account B'}]}:null;
    h.context.optimisticMessagesByChat.set(7,'Current view');
    read.resolve([item({clientId:'old-draft',type:'operation',operation:'draft',method:'PUT',payload:{body:'Private A'}}),item({clientId:'old-message'})]);
    await restore;
    assert.deepEqual(rendered,[]);
    assert.equal(h.context.optimisticMessagesByChat.get(7),'Current view');
    if(nextUser)assert.equal(h.context.serverState.drafts[0].body,'Account B');
  }
});

test('a newer restore wins over an older snapshot for the same account', async () => {
  const h=boot([]),reads=[deferred(),deferred()],rendered=[];let index=0;
  h.context.listOutboxItems=()=>reads[index++].promise;
  h.context.renderOutboxItem=value=>rendered.push(value.clientId);
  const old=h.restoreOutbox(),fresh=h.restoreOutbox();
  reads[1].resolve([item({clientId:'fresh'})]);await fresh;
  reads[0].resolve([item({clientId:'stale'})]);await old;
  assert.deepEqual(rendered,['fresh']);
});

test('a slow upload never blocks a different chat while preserving order inside its own chat', async () => {
  const gate = deferred();
  const h = boot([item({clientId:'video',type:'attachment'}), item({clientId:'same-chat',createdAt:'2026-09-10T00:00:01Z'}),
    item({clientId:'other-chat',chatId:8,createdAt:'2026-09-10T00:00:02Z'})], {send: value => value.clientId === 'video' ? gate.promise : {}});
  const running = h.flushOutbox();
  await tick();
  try { assert.deepEqual(h.sent, ['video','other-chat']); }
  finally { gate.resolve({}); await running; }
  assert.deepEqual(h.sent, ['video','other-chat','same-chat']);
});

test('a newly queued chat can send during an already running upload', async () => {
  const gate = deferred();
  const h = boot([item({clientId:'video',type:'album'})], {send: value => value.clientId === 'video' ? gate.promise : {}});
  const running = h.flushOutbox(); await tick();
  h.stored.set('new-chat', item({clientId:'new-chat',chatId:9}));
  void h.flushOutbox(); await tick();
  try { assert.deepEqual(h.sent, ['video','new-chat']); }
  finally { gate.resolve({}); await running; }
});

test('upload concurrency leaves room for text and stays bounded across chats', async () => {
  const gates = new Map(Array.from({length:5}, (_, index) => [`video-${index}`, deferred()]));
  const entries = [...gates.keys()].map((clientId,index) => item({clientId,chatId:index+10,type:'attachment'}));
  entries.push(item({clientId:'text',chatId:99}));
  const h = boot(entries, {send: value => gates.get(value.clientId)?.promise || {}});
  const running = h.flushOutbox(); await tick();
  try {
    assert.ok(h.sent.includes('text'));
    assert.equal(h.sent.filter(id => id.startsWith('video')).length, 2);
  } finally { for (const gate of gates.values()) gate.resolve({}); await running; }
  assert.equal(h.sent.length, 6);
});

test('a concurrent account switch neither confirms old sends nor launches their following messages', async () => {
  const gates = [deferred(), deferred()];
  const h = boot([item({clientId:'one',chatId:7}), item({clientId:'two',chatId:8}),
    item({clientId:'following',chatId:7,createdAt:'2026-09-10T00:00:01Z'})], {send: value => gates[value.chatId-7].promise});
  const running = h.flushOutbox(); await tick();
  h.context.serverState.current_user.id = 2;
  gates.forEach(gate => gate.resolve({})); await running;
  assert.deepEqual(h.sent, ['one','two']);
  assert.equal(h.stored.size, 3);
  assert.equal(h.context.pendingSendsByChat.size, 0);
});

test('a failed lane preserves its retry order while other chats drain', async () => {
  const gate=deferred();
  const h=boot([item({clientId:'video',type:'album'}),item({clientId:'after-video',createdAt:'2026-09-10T00:00:01Z'}),
    item({clientId:'other',chatId:8}),item({clientId:'after-other',chatId:8,createdAt:'2026-09-10T00:00:02Z'})],
    {send:value=>value.clientId==='video'?gate.promise:{}});
  const running=h.flushOutbox();await tick();
  assert.deepEqual(h.sent,['video','other','after-other']);
  gate.reject(Object.assign(new Error('Slow connection'),{status:503}));await running;
  assert.deepEqual(h.sent,['video','other','after-other']);
  const retry=h.stored.get('video');
  assert.equal(retry.status,'queued');assert.ok(retry.nextAttemptAt>0);
  assert.ok(h.stored.has('after-video'));
});

test('cancellation and immediate manual retry stay scoped to the affected lane', async () => {
  const first=deferred(), second=deferred();let attempts=0;
  const h=boot([item({clientId:'cancel',type:'attachment'}),item({clientId:'other',chatId:8,type:'album'})],
    {send:value=>value.clientId==='other'?second.promise:++attempts===1?first.promise:{}});
  const running=h.flushOutbox();await tick();
  h.context.cancelledUploadIds.add('cancel');
  h.stored.set('cancel',{...h.stored.get('cancel'),status:'failed',autoRetry:false});
  first.reject(Object.assign(new Error('Cancelled'),{cancelled:true}));await tick();
  assert.deepEqual(h.sent,['cancel','other']);
  h.context.cancelledUploadIds.delete('cancel');
  h.stored.set('cancel',{...h.stored.get('cancel'),status:'queued',autoRetry:true,nextAttemptAt:0});
  void h.flushOutbox();await tick();
  try{assert.deepEqual(h.sent,['cancel','other','cancel']);}
  finally{second.resolve({});await running;}
  assert.equal(h.stored.size,0);
});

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
  let lastRead;
  const database = {transaction: () => ({objectStore: () => ({index: () => ({getAll: () => {
    const listeners = new Map();
    lastRead = persisted.map(entry => structuredClone(entry));
    const request = {result: lastRead, addEventListener: (name, fn) => listeners.set(name, fn)};
    queueMicrotask(() => listeners.get('success')?.());
    return request;
  }})})})};
  const context = vm.createContext({outboxMemory: memory, openOutboxDatabase: async () => database, Map});
  vm.runInContext(`${outboxSection('  const listOutboxItems =', '  const resetOutboxDatabase =')}globalThis.list = listOutboxItems;`, context);
  const listed = await context.list(1);
  assert.deepEqual(Array.from(listed, entry => entry.clientId).sort(), ['remote-updated', 'volatile']);
  assert.equal(listed.find(entry => entry.clientId === 'remote-updated').attempts, 2);
  memory.delete('volatile');
  assert.equal(await context.list(1), lastRead, 'durable-only reads need no merge allocation');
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
  assert.deepEqual([...new Set(h.scheduled)], [90000]);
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

test('closing the chat and throttling timers cannot hold a newly queued send behind a history refresh', async () => {
  for (const type of ['attachment', 'album', 'text', 'media']) {
    const gate = deferred();
    const h = boot([item({clientId:'first'})], {refresh: () => gate.promise});
    const running = h.flushOutbox();
    await tick();
    h.context.activeChatId = null;
    h.stored.set('next', item({clientId:'next', type}));
    h.scheduleOutboxFlush();
    await tick();
    try {
      assert.deepEqual(h.sent, ['first','next']);
      assert.equal(h.stored.size, 0);
    } finally { gate.resolve(); await running; }
    assert.deepEqual(h.opened, []);
  }
});

test('a rendering failure after server acknowledgement cannot enqueue a duplicate upload', async () => {
  const h = boot([item({type:'attachment'})], {confirm: () => { throw Error('detached view'); }});
  h.context.activeChatId = null;
  await h.flushOutbox();
  assert.equal(h.stored.size, 0);
  assert.equal(h.scheduled.length, 0);
});

test('an acknowledged message refreshes the list while a different chat is still uploading', async () => {
  const gate = deferred();
  let refreshes = 0;
  const h = boot([item({clientId:'photo',type:'attachment'}),item({clientId:'slow',type:'album',chatId:8})],
    {send: entry => entry.clientId==='slow' ? gate.promise : {}, refresh: async () => { refreshes++; }});
  h.context.activeChatId = null;
  const running = h.flushOutbox();
  await tick();
  try { assert.ok(refreshes > 0); } finally { gate.resolve({}); await running; }
});

test('a response from a previous login of the same account cannot confirm rows in the new view', async () => {
  const gate = deferred(), confirmed = [];
  const h = boot([item()], { send: () => gate.promise, confirm: value => confirmed.push(value) });
  const task = h.flushOutbox();
  await tick();
  h.context.startupViewGeneration++;
  gate.resolve({message: {id: 10}});
  await task;
  assert.deepEqual(confirmed, []);
  assert.equal(h.stored.size, 1, 'Retry under the current session must use the same client id');
});

test('rejoining a group cannot send an old queue or restore a quoted draft from the previous membership', async () => {
  const h = boot([
    item({ clientId: 'prior', eventsAfter: 5 }),
    item({ clientId: 'prior-draft', type: 'operation', operation: 'draft', method: 'PUT', payload: { body: 'prior' }, eventsAfter: 5 }),
    item({ clientId: 'current', eventsAfter: 17 }),
    item({ clientId: 'gone', chatId: 8, eventsAfter: 9 }),
  ]);
  h.context.serverState.chats = [{ id: 7, kind: 'group', events_after: 17 }];
  const visible = [];
  h.context.renderOutboxItem = row => visible.push(row.clientId);
  await h.restoreOutbox();
  assert.deepEqual(visible, ['current']);
  assert.equal(h.context.serverState.drafts?.length || 0, 0);
  await h.flushOutbox();
  assert.deepEqual(h.sent, ['current']);
  assert.ok(h.stored.has('prior'), 'Local work is preserved');
});

test('a rejected old admission stops the lane, retains local work and refreshes group access', async () => {
  let refreshes = 0;
  const h = boot([item({ clientId: 'prior', eventsAfter: 0 }), item({ clientId: 'next', eventsAfter: 0 })], {
    sendFailure: Object.assign(new Error('stale admission'), { status: 409, code: 'CHAT_MEMBERSHIP_CHANGED' }),
    refresh: async () => { refreshes++; h.context.serverState.chats[0].events_after = 77; },
  });
  h.context.serverState.chats = [{ id: 7, kind: 'group', events_after: 0 }];
  await h.flushOutbox();
  await h.flushOutbox();
  assert.equal(refreshes, 1);
  assert.deepEqual(h.sent, ['prior']);
  assert.equal(h.stored.size, 2);
  assert.equal(h.stored.get('prior').autoRetry, false);
});
