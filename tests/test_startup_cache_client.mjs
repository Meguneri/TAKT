import { clientRequestsSource, clientSessionSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
const path = new URL('../static/js/startup-cache.js', import.meta.url);
const harness = () => {
  assert.ok(existsSync(path), 'Offline startup cache is implemented');
  const records = new Map(), storage = new Map();
  const context = vm.createContext({ window: {}, structuredClone, Date, JSON });
  vm.runInContext(readFileSync(path, 'utf8'), context);
  const cache = context.window.TaktStartupCache.create({
    storage: { getItem: key => storage.get(key) || null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) },
    read: async key => records.get(key), write: async (key,value) => records.set(key, structuredClone(value)),
  });
  return { cache, records, storage };
};
const state = id => ({ current_user: { id, username: `user${id}`, display_name: 'Name', avatar: 'A', bio: '', secret: 'never' }, chats: [{ id: 7, last_message: 'hello' }], inbox: [], drafts: [{ chat_id: 7, body: 'unsent' }], feeds: [], appearance: { theme: 'dark' }, event_cursor: 920, csrf_token: 'secret', incoming_call: { id: 9 }, calls: [{ id: 9 }] });

test('identical snapshots skip disk writes, queued snapshots coalesce and failures remain retryable', async () => {
  const storage = new Map(); let writes = 0, fail = false, saved;
  const context = vm.createContext({window:{}, structuredClone, Date, JSON});
  vm.runInContext(readFileSync(path,'utf8'), context);
  const cache = context.window.TaktStartupCache.create({
    storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}, read:async()=>saved,
    write:async(k,v)=>{ writes++; if(fail) throw Error('disk'); saved=v; },
  });
  await Promise.all(Array.from({length:100},()=>cache.save(state(1))));
  assert.equal(writes,1);
  await cache.save(state(1)); assert.equal(writes,1);
  const next=state(1); next.drafts[0].body='new draft';
  fail=true; await assert.rejects(cache.save(next));
  fail=false; await cache.save(next); assert.equal(saved.drafts[0].body,'new draft');
  const queued=state(1); const pending=cache.save(queued); queued.chats[0].last_message='mutated after save';
  await pending; assert.equal(saved.chats[0].last_message,'hello');
  cache.invalidate(); await cache.save(state(1)); assert.equal(writes,5);
});

test('a slow disk keeps the in-flight write and only the newest queued snapshot', async () => {
  let unblock, started; const ready=new Promise(resolve=>{started=resolve;});
  const values=new Map(), written=[];
  const context=vm.createContext({window:{},structuredClone,Date,JSON});
  vm.runInContext(readFileSync(path,'utf8'),context);
  const cache=context.window.TaktStartupCache.create({
    storage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},read:async()=>null,
    write:async(_id,value)=>{written.push(value.chats[0].last_message);if(written.length===1){started();await new Promise(resolve=>{unblock=resolve;});}},
  });
  const first=cache.save(state(1));await ready;
  const second=state(1);second.chats[0].last_message='intermediate';const pending=cache.save(second);
  second.chats[0].last_message='latest';const last=cache.save(second);const settled=cache.settled();
  unblock();await Promise.all([first,pending,last,settled]);
  assert.deepEqual(written,['hello','latest']);
});
test('cache restores display state, without credentials, live calls or an authoritative cursor', async () => {
  const { cache } = harness();
  await cache.save({ ...state(1), replay_floor: 230 });
  const saved = await cache.load();
  assert.equal(saved.replay_floor, 230, 'previously expired history stays hidden during offline startup');
  assert.equal(saved.current_user.id, 1); assert.equal(saved.chats[0].last_message, 'hello');
  assert.equal(saved.drafts[0].body, 'unsent'); assert.equal(saved.csrf_token, undefined);
  assert.equal(saved.current_user.secret, undefined); assert.equal(saved.event_cursor, 0);
  assert.equal(saved.incoming_call, null); assert.equal(saved.calls.length, 0);
});
test('logout immediately disables restore even if an earlier persistence operation completes later', async () => {
  const { cache } = harness(); await cache.save(state(1)); cache.clear();
  assert.equal(await cache.load(), null);
});
test('account switch selects only the new account and isolates stored records', async () => {
  const { cache, records } = harness(); await cache.save(state(1)); await cache.save(state(2));
  assert.equal((await cache.load()).current_user.id, 2); assert.equal(records.size, 2);
});
test('a read started before logout cannot restore the revoked local account', async () => {
  const { cache } = harness(); await cache.save(state(1));
  const restore = cache.load(); cache.clear(); assert.equal(await restore, null);
});
test('corrupt or mismatched cache is ignored rather than displayed for another account', async () => {
  const { cache, records } = harness(); await cache.save(state(1));
  records.set(1, state(2)); assert.equal(await cache.load(), null);
});

test('logout in another tab fences an already-running write before it can reactivate cached startup', async () => {
  const records = new Map(), values = new Map();
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const context = vm.createContext({ window: {}, structuredClone, Date, JSON });
  vm.runInContext(readFileSync(path, 'utf8'), context);
  let releaseWrite, writeStarted;
  const started = new Promise(resolve => { writeStarted = resolve; });
  const first = context.window.TaktStartupCache.create({ storage, read: async key => records.get(key), write: async (key, value) => {
    writeStarted();
    await new Promise(resolve => { releaseWrite = resolve; });
    records.set(key, structuredClone(value));
  } });
  const second = context.window.TaktStartupCache.create({ storage, read: async key => records.get(key), write: async (key, value) => records.set(key, value) });
  values.set(first.key, '1');
  const pending = first.save(state(1));
  await started;
  second.clear(1);
  assert.equal(storage.getItem(first.key), null);
  releaseWrite();
  await pending;
  assert.equal(storage.getItem(first.key), null, 'A stale tab must not restore the account marker after logout elsewhere');
  assert.equal(await first.load(), null);
  assert.equal(await second.load(), null);
});

test('locking the previous account in another tab does not erase the newly selected account marker', async () => {
  const records = new Map(), values = new Map();
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const context = vm.createContext({ window: {}, structuredClone, Date, JSON });
  vm.runInContext(readFileSync(path, 'utf8'), context);
  const create = () => context.window.TaktStartupCache.create({ storage,
    read: async key => records.get(key), write: async (key, value) => records.set(key, structuredClone(value)) });
  const first = create(), second = create();
  await first.save(state(1));
  await second.save(state(2));
  first.clear(1);
  assert.equal(storage.getItem(second.key), '2');
  assert.equal((await second.load()).current_user.id, 2);
  assert.equal(records.size, 2, 'Each account keeps its own local data');
});

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (a,b) => source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const lateResponseHarness = () => {
  let releaseBody, bodyStarted, locks = 0;
  const bodyReady = new Promise(resolve => { bodyStarted = resolve; });
  const body = new Promise(resolve => { releaseBody = resolve; });
  const context = vm.createContext({ cachedStartupPending: false, startupViewGeneration: 0,
    Headers, FormData, DOMException, csrfToken: 'first-session', deviceId: 'device', deviceLabel: 'phone', devicePublicKey: '',
    tr: text => text, retryAfterSeconds: () => 0, hostedAuth: false, setAuthMode() {},
    app: { querySelector: () => ({ hidden: false }) }, authError: {}, showAuth: () => { locks++; },
    // Deliberately ignore AbortSignal, as a native transport can do while decoding its response.
    fetch: async () => ({ ok: false, status: 401, headers: new Headers(), json: () => { bodyStarted(); return body; } }),
  });
  vm.runInContext('const session = globalThis; const getDevicePublicKey = () => globalThis.devicePublicKey;\n' + workflowSection(clientRequestsSource, "  let passwordChange =", "  const startupJsonRequests =") + '\nglobalThis.request = requestJson;', context);
  return { context, bodyReady, release: data => releaseBody(data), locks: () => locks };
};

test('an aborted native request cannot lock the account when its ignored-abort 401 eventually arrives', async () => {
  const h = lateResponseHarness(), controller = new AbortController();
  const pending = h.context.request('/api/session', { signal: controller.signal });
  await h.bodyReady;
  controller.abort();
  h.release({ error: 'Old session' });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(h.locks(), 0);
});

test('a late revoked-session response from account A cannot lock newly authenticated account B', async () => {
  const h = lateResponseHarness();
  const pending = h.context.request('/api/chats/7');
  await h.bodyReady;
  h.context.startupViewGeneration++;
  h.context.csrfToken = 'second-session';
  h.release({ code: 'SESSION_REVOKED', error: 'Old session revoked' });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(h.locks(), 0);
  assert.equal(h.context.csrfToken, 'second-session');
  h.context.fetch = async () => ({ ok: true, json: async () => ({ user_id: 2 }) });
  assert.equal((await h.context.request('/api/session')).user_id, 2, 'Current-generation requests still work');
});

test('a stale transport failure does not mark the next session offline', async () => {
  const h = lateResponseHarness();
  let rejectFetch, failures = 0;
  h.context.fetch = () => new Promise((_resolve, reject) => { rejectFetch = reject; });
  h.context.TaktConnectionStatus = { failure: () => { failures++; } };
  const pending = h.context.request('/api/state');
  h.context.startupViewGeneration++;
  rejectFetch(new Error('Connection closed'));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(failures, 0);
});

test('cached cold startup opens the local list and finishes its boot screen without awaiting a server', async () => {
  assert.ok(clientSessionSource.includes('const restoreCachedStartup ='), 'Independent local startup exists');
  const calls = [];
  const context = vm.createContext({ serverState: null, cachedStartupPending: false, outboxSessionPaused: false,
    startupViewGeneration: 0, cachedStartupRestoreTask: null, activeChatId: null, pendingConversationViewport: null,
    authDialog: { open: false }, startupCache: { load: async () => state(1) },
    window: { matchMedia: () => ({ matches: true }) },
    readConversationViewport: () => null, syncCurrentUserUI: () => calls.push('user'),
    switchView: () => calls.push('list'), currentView: 'chats', renderNoActiveChat: () => calls.push('empty'),
    completeInitialBoot: () => calls.push('ready'), syncComposerState() {},
    restoreOutbox: async () => calls.push('outbox'), restoreComposerDrafts: async () => calls.push('drafts'),
    hydrateConversationCache: async () => calls.push('history'), waitForClientOperation: promise => promise,
    openChat: async () => {}, syncAttentionIndicator() {}, syncTabNotification() {}, syncStartupConnection() {},
  });
  vm.runInContext(workflowStateBindings + workflowSection(clientSessionSource, "  const restoreCachedStartup =", "  const establishFrontendSession =") + '\nglobalThis.restore = restoreCachedStartup;', context);
  await context.restore();
  assert.ok(calls.includes('ready')); assert.ok(calls.includes('history')); assert.ok(calls.includes('drafts'));
  assert.equal(context.cachedStartupPending, true); assert.equal(context.outboxSessionPaused, true);
});

test('unverified cached sessions cannot send typing or presence, including pagehide keepalives', async () => {
  const {context} = lateResponseHarness();
  context.cachedStartupPending = true;
  const sent = [];
  context.fetch = async url => { sent.push(url); throw new Error('unexpected network call'); };
  for (const active of [true, false]) {
    for (const [url, body] of [['/api/chats/1/typing', {typing:active}], ['/api/presence', {active, presence_id:'device'}]]) {
      await assert.rejects(context.request(url, {
        method:'POST', body:JSON.stringify(body), keepalive:!active,
      }), {code:'SESSION_PENDING'});
    }
  }
  assert.deepEqual(sent, []);
});
