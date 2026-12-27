import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import relay, { handleRelayRequest, sha256Base64Url, verifyRegistrationProof, purgeExpired } from '../private-relay/index.mjs';

import {relayFixture,relayMigrations} from '../scripts/private-relay-fixture.mjs';

function fixture(t) {
  const {env,database} = relayFixture();
  t.after(() => database.close());
  function addMailbox(id,read,write,expiry='2999-01-01') {
    database.prepare('INSERT INTO private_mailboxes VALUES (?,?,?,?,?)').run(id,read,write,'2025-01-01',expiry);
  }
  function addEnvelope(mailbox,id,size,bytes,expiry='2999-01-01') {
    database.prepare('INSERT INTO private_envelopes (mailbox_id,envelope_id,padded_size,ciphertext,created_at,expires_at) VALUES (?,?,?,?,?,?)')
      .run(mailbox,id,size,bytes,'2025-01-01',expiry);
  }
  const usage = () => ({...database.prepare('SELECT * FROM private_capacity').get()});
  return {env,database,addMailbox,addEnvelope,usage};
}

const value = (byte, size = 32) => Buffer.alloc(size, byte).toString('base64url');
test('maximum envelopes are byte-paginated with an advancing cursor', async t => {
  const {env,addMailbox,addEnvelope} = fixture(t);
  const mailboxId = value(1), token = value(2);
  addMailbox(mailboxId,await sha256Base64Url(token),value(3));
  for (let i=1; i<=3; i++) addEnvelope(mailboxId,value(i,16),1048576,value(i,1048576));
  const prepare = env.DB.prepare;
  env.DB.prepare = sql => ({bind(...values) {
    const statement = prepare(sql).bind(...values);
    return {...statement,all:async() => {
      const result = await statement.all();
      assert.equal(result.results.length,1,'bound the D1 result before materializing ciphertext');
      return result;
    }};
  }});
  let after=0;
  for (let sequence=1; sequence<=3; sequence++) {
    const response=await handleRelayRequest(new Request(`https://relay.invalid/v1/mailboxes/${mailboxId}/envelopes?after=${after}`, {
      headers:{authorization:`Bearer ${token}`}}), env);
    const body=await response.text();assert.ok(Buffer.byteLength(body)<=1500000);
    const page=JSON.parse(body);assert.equal(page.envelopes.length,1);assert.equal(page.cursor,sequence);after=page.cursor;
  }
});
const jsonRequest = (path, method, body, token = '') => new Request(`https://relay.invalid${path}`, {
  method,
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function registrationPayload(env, mailboxId, readToken, writeToken) {
  const proofTimestamp = Math.floor(Date.now() / 1000);
  const payload = {
    mailbox_id: mailboxId,
    read_capability_hash: await sha256Base64Url(readToken),
    write_capability_hash: await sha256Base64Url(writeToken),
    proof_timestamp: proofTimestamp,
    proof_nonce: '',
  };
  for (let nonce = 0; nonce < 200_000; nonce += 1) {
    payload.proof_nonce = nonce.toString(36);
    if (await verifyRegistrationProof(payload, env)) return payload;
  }
  throw new Error('Could not find registration proof');
}

test('private relay stores only opaque mailbox capabilities and fixed padded ciphertext', async t => {
  const {env,database,usage} = fixture(t);
  const mailboxId = value(1);
  const readToken = value(2);
  const writeToken = value(3);
  const payload = await registrationPayload(env, mailboxId, readToken, writeToken);

  const created = await handleRelayRequest(jsonRequest('/v1/mailboxes', 'POST', payload), env);
  assert.equal(created.status, 201);
  const saved = database.prepare('SELECT * FROM private_mailboxes').get();
  assert.equal(saved.mailbox_id,mailboxId);
  assert.equal(saved.read_capability_hash,payload.read_capability_hash);
  assert.notEqual(saved.read_capability_hash,readToken);
  assert.equal(usage().mailboxes,1);

  const ciphertext = value(7, 1024);
  const envelopeId = value(4, 16);
  const inserted = await handleRelayRequest(jsonRequest(`/v1/mailboxes/${mailboxId}/envelopes`, 'POST', {
    envelope_id: envelopeId,
    ciphertext,
    padded_size: 1024,
  }, writeToken), env);
  assert.equal(inserted.status, 201);
  const repeat = (body) => handleRelayRequest(jsonRequest(`/v1/mailboxes/${mailboxId}/envelopes`, 'POST', {
    envelope_id: envelopeId, ciphertext: body, padded_size: 1024,
  }, writeToken), env);
  assert.deepEqual(await (await repeat(ciphertext)).json(), { envelope_id: envelopeId, duplicate: true });
  assert.equal((await repeat(value(33, 1024))).status, 409);
  assert.deepEqual(usage(),{id:1,mailboxes:1,envelopes:1,padded_bytes:1024});
  const written = database.prepare('SELECT * FROM private_envelopes').get();
  assert.equal(written.ciphertext,ciphertext);
  assert.deepEqual(Object.keys(written).sort(), [
    'ciphertext','created_at','envelope_id','expires_at','mailbox_id','padded_size','sequence',
  ]);

  const read = await handleRelayRequest(new Request(`https://relay.invalid/v1/mailboxes/${mailboxId}/envelopes`, {
    headers: { authorization: `Bearer ${readToken}` },
  }), env);
  assert.equal(read.status, 200);
  const result = await read.json();
  assert.equal(result.envelopes[0].ciphertext, ciphertext);
  assert.equal(result.envelopes[0].envelope_id, envelopeId);

  const removed = await handleRelayRequest(new Request(`https://relay.invalid/v1/mailboxes/${mailboxId}/envelopes/${envelopeId}`, {
    method: 'DELETE', headers: { authorization: `Bearer ${readToken}` },
  }), env);
  assert.equal(removed.status, 204);
  assert.deepEqual(usage(),{id:1,mailboxes:1,envelopes:0,padded_bytes:0});
});

test('private relay rejects wrong capabilities, variable sizes, and unthrottled registration', async t => {
  const {env} = fixture(t);
  const mailboxId = value(5);
  const readToken = value(6);
  const writeToken = value(7);
  const payload = await registrationPayload(env, mailboxId, readToken, writeToken);
  assert.equal((await relay.fetch(jsonRequest('/v1/mailboxes', 'POST', payload), env)).status, 201);

  const denied = await relay.fetch(jsonRequest(`/v1/mailboxes/${mailboxId}/envelopes`, 'POST', {
    envelope_id: value(8, 16), ciphertext: value(9, 1024), padded_size: 1024,
  }, value(10)), env);
  assert.equal(denied.status, 404);

  const wrongSize = await relay.fetch(jsonRequest(`/v1/mailboxes/${mailboxId}/envelopes`, 'POST', {
    envelope_id: value(8, 16), ciphertext: value(9, 1000), padded_size: 1024,
  }, writeToken), env);
  assert.equal(wrongSize.status, 400);

  const noLimiter = await relay.fetch(jsonRequest('/v1/mailboxes', 'POST', payload), {...env,REGISTRATION_RATE_LIMITER:undefined});
  assert.equal(noLimiter.status, 503);
});

test('relay schema and main application contain no identity join', async () => {
  const schema = relayMigrations.join('\n');
  const mainWorker = await readFile(new URL('../worker/index.mjs', import.meta.url), 'utf8');
  for (const forbidden of ['user_id', 'sender_id', 'recipient_id', 'chat_id', 'filename', 'mime_type', 'plaintext']) {
    assert.doesNotMatch(schema, new RegExp(`\\b${forbidden}\\b`, 'i'));
  }
  assert.doesNotMatch(mainWorker, /private-mailboxes|private_envelopes/);
  assert.match(schema, /CHECK \(padded_size IN \(1024, 4096, 16384, 65536, 262144, 1048576\)\)/);
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(schema);
    assert.deepEqual(
      sqlite.prepare('PRAGMA table_info(private_envelopes)').all().map((column) => column.name),
      ['sequence', 'envelope_id', 'mailbox_id', 'ciphertext', 'padded_size', 'created_at', 'expires_at'],
    );
    assert.throws(() => sqlite.prepare(`
      INSERT INTO private_envelopes
        (envelope_id, mailbox_id, ciphertext, padded_size, created_at, expires_at)
      VALUES ('bad', 'missing', 'opaque', 1000, 'now', 'later')
    `).run(), /CHECK constraint failed/);
  } finally {
    sqlite.close();
  }
});


async function queue(t) {
  const context = fixture(t);
  const id = value(30), read = value(31), write = value(32);
  context.addMailbox(id, await sha256Base64Url(read), await sha256Base64Url(write));
  const endpoint = '/v1/mailboxes/' + id + '/envelopes';
  const send = (key,payload=value(37,1024),size=1024) => relay.fetch(jsonRequest(endpoint,'POST',{
    envelope_id:key,ciphertext:payload,padded_size:size,
  },write),context.env);
  const fetchPage = () => relay.fetch(jsonRequest(endpoint,'GET',undefined,read),context.env);
  const consume = key => relay.fetch(jsonRequest(endpoint+'/'+key,'DELETE',undefined,read),context.env);
  return {...context,id,read,write,endpoint,send,fetchPage,consume};
}

test('a concurrent last slot is atomic, retries survive capacity, removing frees the slot', async t => {
  const {database,addEnvelope,usage,id,send,consume} = await queue(t);
  const small = value(7,1024);
  database.exec('BEGIN');
  for (let i=0;i<1023;i++) addEnvelope(id,'message_'+String(i).padStart(16,'0'),1024,small);
  database.exec('COMMIT');
  const ids = [value(10,16),value(11,16)];
  const requests = await Promise.all(ids.map(key => send(key)));
  const results = requests.map(response => response.status);
  assert.deepEqual([...results].sort(),[201,507]);
  const accepted = ids[results.indexOf(201)], rejected = ids[results.indexOf(507)];
  assert.equal(usage().envelopes,1024);
  assert.equal((await send(accepted)).status,200);
  assert.equal((await send(accepted,value(12,1024))).status,409);
  assert.equal((await consume(accepted)).status,204);
  assert.equal((await send(rejected)).status,201);
  assert.equal(usage().envelopes,1024);
});

test('per-queue bytes and aggregate budgets are enforced independently', async t => {
  const {database,addEnvelope,usage,id,send,consume,env} = await queue(t);
  const large = value(50,1048576);
  for (let i=0;i<16;i++) addEnvelope(id,value(100+i,16),1048576,large);
  assert.equal(usage().padded_bytes,16*1048576);
  assert.equal((await send(value(51,16))).status,507);
  await consume(value(100,16));
  assert.equal((await send(value(51,16))).status,201);
  // Simulate the other queues' contribution without allocating 128 MiB.
  database.prepare('UPDATE private_capacity SET padded_bytes = ?').run(128*1048576);
  assert.equal((await send(value(52,16))).status,507);
  assert.equal((await send(value(51,16))).status,200);
  assert.equal((await consume(value(51,16))).status,204);
  assert.equal((await send(value(52,16))).status,201);
  database.prepare('UPDATE private_capacity SET mailboxes = ?').run(4096);
  const pending = await registrationPayload(env,value(60),value(61),value(62));
  assert.equal((await relay.fetch(jsonRequest('/v1/mailboxes','POST',pending),env)).status,507);
  assert.equal(usage().mailboxes,4096);
});

test('read renews near-expiry addresses, writes and wrong keys cannot; expired data is removed', async t => {
  const {id,env,database,endpoint,write,usage,send,fetchPage,addEnvelope} = await queue(t);
  const inDays = days => new Date(Date.now()+days*86_400_000).toISOString();
  const near = inDays(15), expired = inDays(-1);
  const expiry = () => database.prepare('SELECT expires_at FROM private_mailboxes').get().expires_at;
  database.prepare('UPDATE private_mailboxes SET expires_at=?').run(near);
  assert.equal((await send(value(77,16))).status,201);
  assert.equal((await relay.fetch(jsonRequest(endpoint,'GET',undefined,write),env)).status,404);
  assert.equal(expiry(),near);
  addEnvelope(id,value(78,16),1024,value(39,1024),expired);
  assert.equal((await (await fetchPage()).json()).envelopes.length,1);
  const next = expiry();
  assert.ok(next > inDays(365));
  assert.equal((await fetchPage()).status,200);
  assert.equal(expiry(),next);
  assert.ok(await purgeExpired(env) < .8);
  assert.deepEqual(usage(),{id:1,mailboxes:1,envelopes:1,padded_bytes:1024});
  database.prepare('UPDATE private_mailboxes SET expires_at=?').run(expired);
  assert.equal((await fetchPage()).status,404);
  assert.equal(expiry(),expired);
  assert.equal(await purgeExpired(env),0);
  assert.deepEqual(usage(),{id:1,mailboxes:0,envelopes:0,padded_bytes:0});
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM private_envelopes').get().n,0);
});

test('missing or exhausted traffic budgets fail closed without identifiers in errors, logs or health',async t=>{
  const {env,send,fetchPage,consume,id,database} = await queue(t);
  const status=()=>relay.fetch(jsonRequest('/health','GET'),env);
  assert.deepEqual(await (await status()).json(),{ok:true});
  const success = env.TRAFFIC_RATE_LIMITER;
  delete env.TRAFFIC_RATE_LIMITER;
  assert.equal((await status()).status,503);
  assert.equal((await fetchPage()).status,503);
  env.TRAFFIC_RATE_LIMITER={limit: async()=>({success:false})};
  for (const attempt of [send(value(55,16)),fetchPage(),consume(value(33,16))]) assert.equal((await attempt).status,429);
  env.TRAFFIC_RATE_LIMITER=success;
  database.prepare('UPDATE private_capacity SET mailboxes=?').run(3300);
  const logs=[];
  t.mock.method(console,'warn',(...args)=>logs.push(args));
  let work;
  const run=()=>{
    relay.scheduled(null,env,{waitUntil(p){work=p;}});
    return work;
  };
  await run();
  assert.deepEqual(logs,[['RELAY_CAPACITY_HIGH']]);
  env.DB={prepare(){throw new Error('secret database detail '+id);}};
  const failed=await fetchPage();
  assert.equal(failed.status,503);
  assert.deepEqual(await failed.json(),{code:'RELAY_UNAVAILABLE'});
  await assert.rejects(run(),{message:'RELAY_MAINTENANCE_FAILED'});
  assert.deepEqual(logs,[['RELAY_CAPACITY_HIGH']]);
});

test('malformed, identifying and overlong streamed payloads fail without queueing',async t=>{
  const {env,endpoint,write,usage} = await queue(t);
  const url='https://relay.invalid'+endpoint;
  const headers={authorization:'Bearer '+write,'content-type':'application/json'};
  let pulled=0,stopped=false;
  const stream=new ReadableStream({
    pull(controller){
      pulled++;
      controller.enqueue(new Uint8Array(128*1024).fill(32));
      if (pulled>25) controller.close();
    },
    cancel(){stopped=true;},
  });
  const oversize=new Request(url,{method:'POST',headers,body:stream,duplex:'half'});
  assert.equal((await relay.fetch(oversize,env)).status,400);
  assert.ok(stopped && pulled<20);
  const correct={ciphertext:value(1,1024),padded_size:1024,envelope_id:value(22,16)};
  for (const body of [null,[],{...correct,chat_id:11},{...correct,ciphertext:[correct.ciphertext]},
                      {...correct,padded_size:'1024'}]) {
    assert.equal((await relay.fetch(jsonRequest(endpoint,'POST',body,write),env)).status,400);
  }
  for (const extra of [{cookie:'session=test'},{origin:'https://other.invalid'}]) {
    assert.equal((await relay.fetch(new Request(url,{headers:{...headers,...extra}}),env)).status,403);
  }
  for (const query of ['?token=unused','?after=1&after=2']) {
    assert.equal((await relay.fetch(new Request(url+query,{headers}),env)).status,400);
  }
  assert.deepEqual(usage(),{id:1,mailboxes:1,envelopes:0,padded_bytes:0});
});

test('upgrading an existing nonempty relay preserves ciphertext and initializes counters once',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(relayMigrations[0]);
  db.prepare('INSERT INTO private_mailboxes VALUES (?,?,?,?,?)').run(value(2),value(3),value(4),'now','later');
  const original=value(61,1024);
  db.prepare('INSERT INTO private_envelopes VALUES (?,?,?,?,?,?,?)').run(91,value(13,16),value(2),original,1024,'now','later');
  for(let i=0;i<2;i++) {
    db.exec(relayMigrations[1]);
    assert.deepEqual({...db.prepare('SELECT * FROM private_capacity').get()},
                     {id:1,mailboxes:1,envelopes:1,padded_bytes:1024});
    assert.equal(db.prepare('SELECT ciphertext FROM private_envelopes WHERE sequence=91').get().ciphertext,original);
  }
});
