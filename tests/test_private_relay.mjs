import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import relay, { handleRelayRequest, sha256Base64Url, verifyRegistrationProof } from '../private-relay/index.mjs';

class RelayD1 {
  constructor() {
    this.mailboxes = new Map();
    this.envelopes = [];
    this.sequence = 0;
  }

  prepare(statement) {
    const sql = statement.replace(/\s+/g, ' ').trim();
    return {
      bind: (...values) => ({
        run: async () => {
          if (sql.startsWith('INSERT INTO private_mailboxes')) {
            const [mailboxId, readHash, writeHash, createdAt, expiresAt] = values;
            if (this.mailboxes.has(mailboxId)) return { meta: { changes: 0 } };
            this.mailboxes.set(mailboxId, { mailbox_id: mailboxId, readHash, writeHash, createdAt, expiresAt });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith('INSERT INTO private_envelopes')) {
            const [envelopeId, mailboxId, ciphertext, paddedSize, createdAt, expiresAt] = values;
            const duplicate = this.envelopes.some((row) => row.mailbox_id === mailboxId && row.envelope_id === envelopeId);
            if (duplicate) return { meta: { changes: 0 } };
            this.envelopes.push({ sequence: ++this.sequence, envelope_id: envelopeId, mailbox_id: mailboxId, ciphertext, padded_size: paddedSize, createdAt, expiresAt });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith('DELETE FROM private_envelopes WHERE mailbox_id')) {
            const [mailboxId, envelopeId] = values;
            const before = this.envelopes.length;
            this.envelopes = this.envelopes.filter((row) => row.mailbox_id !== mailboxId || row.envelope_id !== envelopeId);
            return { meta: { changes: before - this.envelopes.length } };
          }
          if (sql.startsWith('DELETE FROM private_envelopes WHERE expires_at')) {
            const [now] = values;
            const before = this.envelopes.length;
            this.envelopes = this.envelopes.filter((row) => row.expiresAt > now);
            return { meta: { changes: before - this.envelopes.length } };
          }
          if (sql.startsWith('DELETE FROM private_mailboxes WHERE expires_at')) {
            const [now] = values;
            let changes = 0;
            for (const [id, row] of this.mailboxes) {
              if (row.expiresAt <= now) { this.mailboxes.delete(id); changes += 1; }
            }
            return { meta: { changes } };
          }
          throw new Error(`Unsupported run: ${sql}`);
        },
        first: async () => {
          if (sql.startsWith('SELECT 1 AS same')) {
            const [mailboxId, id, bytes, size, now] = values;
            return this.envelopes.find((e) => e.mailbox_id === mailboxId && e.envelope_id === id
              && e.ciphertext === bytes && e.padded_size === size && e.expiresAt > now) || null;
          }
          if (!sql.startsWith('SELECT mailbox_id FROM private_mailboxes')) throw new Error(`Unsupported first: ${sql}`);
          const [mailboxId, hash, now] = values;
          const row = this.mailboxes.get(mailboxId);
          const expected = sql.includes('read_capability_hash') ? row?.readHash : row?.writeHash;
          return row && expected === hash && row.expiresAt > now ? { mailbox_id: mailboxId } : null;
        },
        all: async () => {
          if (!sql.startsWith('SELECT sequence, envelope_id')) throw new Error(`Unsupported all: ${sql}`);
          const [mailboxId, after, now, limit] = values;
          return {
            results: this.envelopes
              .filter((row) => row.mailbox_id === mailboxId && row.sequence > after && row.expiresAt > now)
              .sort((left, right) => left.sequence - right.sequence)
              .slice(0, limit)
              .map(({ sequence, envelope_id, ciphertext, padded_size }) => ({ sequence, envelope_id, ciphertext, padded_size })),
          };
        },
      }),
    };
  }
}

const value = (byte, size = 32) => Buffer.alloc(size, byte).toString('base64url');
test('maximum envelopes are byte-paginated with an advancing cursor', async () => {
  const db = new RelayD1(), mailboxId = value(1), token = value(2);
  db.mailboxes.set(mailboxId, {readHash: await sha256Base64Url(token), expiresAt: '2999-01-01'});
  for (let sequence=1; sequence<=3; sequence++) db.envelopes.push({sequence, mailbox_id: mailboxId,
    envelope_id: value(sequence,16), ciphertext: value(sequence,1048576), padded_size:1048576, expiresAt:'2999-01-01'});
  let after=0;
  for (let sequence=1; sequence<=3; sequence++) {
    const response=await handleRelayRequest(new Request(`https://relay.invalid/v1/mailboxes/${mailboxId}/envelopes?after=${after}`, {
      headers:{authorization:`Bearer ${token}`}}), {DB:db});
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

test('private relay stores only opaque mailbox capabilities and fixed padded ciphertext', async () => {
  const env = {
    DB: new RelayD1(),
    CLIENT_ORIGIN: 'https://talk.example',
    REGISTRATION_POW_BITS: '12',
    REGISTRATION_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  const mailboxId = value(1);
  const readToken = value(2);
  const writeToken = value(3);
  const payload = await registrationPayload(env, mailboxId, readToken, writeToken);

  const created = await handleRelayRequest(jsonRequest('/v1/mailboxes', 'POST', payload), env);
  assert.equal(created.status, 201);
  assert.deepEqual([...env.DB.mailboxes.keys()], [mailboxId]);
  assert.equal(env.DB.mailboxes.get(mailboxId).readHash, payload.read_capability_hash);
  assert.notEqual(env.DB.mailboxes.get(mailboxId).readHash, readToken);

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
  assert.equal(env.DB.envelopes.length, 1);
  assert.equal(env.DB.envelopes[0].ciphertext, ciphertext);
  assert.deepEqual(Object.keys(env.DB.envelopes[0]).sort(), [
    'ciphertext', 'createdAt', 'envelope_id', 'expiresAt', 'mailbox_id', 'padded_size', 'sequence',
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
  assert.equal(env.DB.envelopes.length, 0);
});

test('private relay rejects wrong capabilities, variable sizes, and unthrottled registration', async () => {
  const env = {
    DB: new RelayD1(),
    REGISTRATION_POW_BITS: '12',
    REGISTRATION_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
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

  const noLimiter = await relay.fetch(jsonRequest('/v1/mailboxes', 'POST', payload), { DB: new RelayD1(), REGISTRATION_POW_BITS: '12' });
  assert.equal(noLimiter.status, 503);
});

test('relay schema and main application contain no identity join', async () => {
  const schema = await readFile(new URL('../private-relay/drizzle/0001_private_envelope_relay.sql', import.meta.url), 'utf8');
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
