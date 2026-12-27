// Measure application work and statement counts on one local Node event loop.
// This deliberately has no HTTP server or binding to real Sites resources.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { client, freshDatabase, localD1, seedHistory } from './sites-fixture.mjs';

const {values} = parseArgs({ options:{
  clients:{type:'string', default:'50'}, waves:{type:'string', default:'5'},
  empty:{type:'boolean', default:false}, 'wait-ms':{type:'string', default:'0'},
}});
const clients = Number(values.clients), waves = Number(values.waves);
const empty = values.empty, waitMs = Number(values['wait-ms']);
assert.ok(Number.isInteger(clients) && clients > 1 && clients % 2 === 0 && clients <= 200);
assert.ok(Number.isInteger(waves) && waves > 0 && waves <= 20);
assert.ok(Number.isInteger(waitMs) && waitMs >= 0 && waitMs <= 25000 && (empty || waitMs === 0));
const db = freshDatabase();
seedHistory(db, clients / 2, empty ? 0 : 40);
const env = { DB:localD1(db) };
const users = Array.from({length:clients}, (_, i) => ({
  id:i + 1, chat:1 + Math.floor(i/2), call:client(env, i + 1), cursor:0,
}));
const elapsed = {}, counts = {};
async function phase(name, run) {
  const before = env.DB.queries;
  const results = await Promise.all(users.map(async user => {
    const start = performance.now();
    const value = await run(user);
    (elapsed[name] ||= []).push(performance.now() - start);
    return value;
  }));
  counts[name] = (counts[name] || 0) + env.DB.queries - before;
  return results;
}

const seen = new Set();
const start = performance.now();
for (let wave = 0; wave < waves; wave++) {
  if (empty) {
    await phase('events', async user => {
      const response = await user.call('/api/events?after=0&wait=' + waitMs);
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.equal(page.connected, true);
      assert.deepEqual(page.events, []);
      assert.equal(page.cursor, 0);
      assert.equal(page.latest_cursor, 0);
    });
    continue;
  }
  const ids = await phase('send', async ({id, chat, call}) => {
    const body = JSON.stringify({body:'Договор ' + wave, client_id:'sites-' + id + '-' + wave});
    const response = await call('/api/chats/' + chat + '/messages', {method:'POST', body});
    assert.equal(response.status, 201);
    return (await response.json()).message.id;
  });
  await phase('events', async user => {
    const response = await user.call('/api/events?wait=0&after=' + user.cursor);
    assert.equal(response.status, 200);
    const data = await response.json();
    const incoming = data.events.filter(event => event.kind === 'message' && event.payload.sender_id !== user.id);
    assert.equal(incoming.length, 1);
    const expected = ids[(user.id - 1) ^ 1];
    assert.equal(incoming[0].payload.message_id, expected);
    assert.ok(!seen.has(expected));
    seen.add(expected);
    user.cursor = data.cursor;
  });
  await phase('search', async ({chat, call}) => {
    const response = await call('/api/search?chat_id=' + chat + '&q=договор');
    assert.equal(response.status, 200);
    const {results, next_before} = await response.json();
    assert.equal(results.length, 30);
    assert.equal(next_before, results.at(-1).id);
    assert.ok(results.every((item,index) => item.chat_id === chat && (!index || item.id < results[index-1].id)));
  });
}
const seconds = Number(((performance.now() - start) / 1000).toFixed(3));
const count = sql => db.prepare(sql).get().n;
assert.equal(seen.size, empty ? 0 : clients * waves);
if (empty) assert.equal(count('SELECT count(*) n FROM realtime_events'), 0);
assert.equal(count('SELECT count(*) n FROM messages WHERE delivered_at IS NOT NULL'), seen.size);
assert.equal(count("SELECT count(*) n FROM realtime_events WHERE kind='delivery'"), seen.size);
assert.equal(count('SELECT count(*) n FROM realtime_poll_leases'), 0);
assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
db.close();
const measurements = {};
for (const [name, samples] of Object.entries(elapsed)) {
  samples.sort((a,b) => a-b);
  measurements[name] = {
    n:samples.length,
    p95_ms:Number(samples[Math.ceil(samples.length*0.95)-1].toFixed(2)),
    sql_per_request:Number((counts[name]/samples.length).toFixed(2)),
  };
}
console.log(JSON.stringify({clients,waves,empty,waitMs,seconds,observed:seen.size,measurements}));
