import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../static/js/service-worker.js', import.meta.url), 'utf8');
function setup(store = new Map(), options = {}) {
  const handlers = {}, shown = [], posted = [], closed = [], opened = [];
  const cache = {
    match: async key => store.get(key)?.clone(),
    put: async (key, response) => { store.set(key, response); },
  };
  const context = vm.createContext({URL, Response, setTimeout, clearTimeout,
    caches: {open: async () => { if (options.storageFail) throw Error('storage blocked'); return cache; }},
    self: {location: {origin: 'https://takt.test'}, addEventListener: (name, fn) => {handlers[name] = fn;},
      clients: {matchAll: async () => options.visible ? [{visibilityState: 'visible', focus: async () => {}, postMessage: value => posted.push(value)}] : [],
        openWindow: async path => opened.push(path)},
      registration: {
        showNotification: async (...args) => { if (options.fail) throw Error('permission'); shown.push(args); },
        getNotifications: async () => shown.map(([, detail], index) => ({data: detail.data, close: () => closed.push(index)})),
      },
    },
  });
  vm.runInContext(source, context);
  const emit = (name,event) => {
    let task;
    handlers[name]({...event, waitUntil: value => { task = value; }});
    return task;
  };
  const push = payload => emit('push',{data:{json:()=>payload}});
  const owner = (user_id,previous_user_id=0) => emit('message',{source:{url:'https://takt.test/'},
    data:{type:'takt-push-account',user_id,previous_user_id}});
  const click = data => emit('notificationclick',{notification:{data,close(){}}});
  return {push, shown, posted, closed, opened, emit, owner, click};
}
const message = (id = 42, user = 1) => ({user_id: user, chat_id: 7, message_id: id, title: 'Name', body: 'Message'});

test('reactions to read messages have independent deduplication and never replace message toasts', async () => {
  const store = new Map(), client = setup(store);
  await client.push(message());
  await client.push({type: 'read_sync', user_id: 1, chat_id: 7, read_through: 42});
  const reaction = {...message(), type: 'reaction', notification_id: 42};
  await client.push(reaction);
  await client.push(reaction);
  assert.equal(client.shown.length, 2);
  assert.notEqual(client.shown[0][1].tag, client.shown[1][1].tag);
  await client.push({type: 'read_sync', user_id: 1, chat_id: 7, read_through: 99});
  assert.ok(!client.closed.includes(1));
  const restarted = setup(store);
  await restarted.push(reaction);
  assert.equal(restarted.shown.length, 0);
});

test('identical deliveries notify once, including simultaneous retries and worker restart', async () => {
  const store = new Map();
  const first = setup(store);
  await Promise.all([first.push(message()), first.push(message())]);
  assert.equal(first.shown.length, 1);
  const restarted = setup(store);
  await restarted.push(message());
  assert.equal(restarted.shown.length, 0);
});

test('out of order messages and separate accounts are not suppressed', async () => {
  const worker = setup();
  await worker.push(message(43));
  await worker.push(message(42));
  await worker.push(message(42, 2));
  await worker.push({...message(42), force_show: true});
  assert.equal(worker.shown.length, 4);
});

test('read synchronization still closes only matching account messages', async () => {
  const worker = setup();
  await worker.push(message(42));
  await worker.push(message(43));
  await worker.push(message(42, 2));
  await worker.push({type: 'read_sync', user_id: 1, chat_id: 7, read_through: 42});
  assert.equal(worker.shown.length, 3);
  assert.deepEqual(worker.closed, [0]);
});

test('failed notification does not consume dedup key', async () => {
  const store = new Map(), options = {fail: true};
  const worker = setup(store, options);
  await assert.rejects(worker.push(message()));
  options.fail = false;
  await worker.push(message());
  assert.equal(worker.shown.length, 1);
});

test('foreground synchronization reaches the page even when persistence is unavailable', async () => {
  const worker = setup(new Map(), {visible: true, storageFail: true});
  await Promise.all([worker.push(message()), worker.push(message())]);
  assert.equal(worker.posted.length, 2);
  assert.equal(worker.shown.length, 0);
});

test('blocked persistence still delivers and remembers duplicates in memory', async () => {
  const worker = setup(new Map(), {storageFail: true});
  await worker.push(message());
  await worker.push(message());
  assert.equal(worker.shown.length, 1);
  assert.equal(worker.shown[0][0], 'Такт');
  assert.doesNotMatch(JSON.stringify(worker.shown), /Name|Message|chat_id/);
});

test('recipient survives restart, logout and a late previous-account logout', async () => {
  const store = new Map(), first = setup(store);
  await first.owner(1);
  await first.push(message());
  await first.owner(2);
  await first.owner(0,1);
  assert.ok(first.closed.includes(0));
  const second = setup(store);
  await second.push({...message(43),force_show:true});
  await second.push(message(44,2));
  assert.equal(second.shown.length,1);
  await second.click(message(43));
  await second.click(message(44,2));
  assert.deepEqual(second.opened,['/#chat=7&user=2']);
  await second.owner(0,2);
  const signedOut = setup(store);
  await signedOut.push(message(45,2));
  await signedOut.click(message(44,2));
  assert.equal(signedOut.shown.length+signedOut.opened.length,0);
});

test('subscription changes request page-side renewal without credentials or message text', async () => {
  const client = setup(new Map(),{visible:true});
  await client.owner(2);
  await client.emit('pushsubscriptionchange',{});
  await client.push(message(48,2));
  await client.click(message(48,2));
  await client.click(message(48,1));
  assert.deepEqual(client.posted.map(p=>p.type),['takt-push-renew','takt-push','takt-open-chat']);
  assert.equal(client.posted.at(-1).user_id,2);
  assert.doesNotMatch(JSON.stringify(client.posted), /Name|Message|token/);
});

test('persisted delivery ledger is bounded and stores identifiers only', async () => {
  const store = new Map(), now = Date.now();
  store.set('https://takt.test/__takt/push-deliveries', new Response(JSON.stringify(
    Array.from({length:2100}, (_,index) => [`1:7:${index+1}`, now-index]),
  )));
  const worker = setup(store);
  await worker.push(message(5000));
  const entries = await store.get('https://takt.test/__takt/push-deliveries').json();
  assert.equal(entries.length, 2048);
  assert.ok(entries.some(([key]) => key === '1:7:5000'));
  assert.ok(entries.every(([key, timestamp]) => /^[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(key) && Number.isFinite(timestamp)));
});

test('read arriving alongside a delayed post cannot resurrect that message', async () => {
  const worker = setup();
  await Promise.all([worker.push(message()), worker.push({type:'read_sync',user_id:1,chat_id:7,read_through:42})]);
  assert.equal(worker.shown.length-worker.closed.length, 0);
  await worker.push(message(41));
  assert.equal(worker.shown.length-worker.closed.length, 0);
});
