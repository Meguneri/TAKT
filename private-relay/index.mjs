const MAILBOX_ID = /^[A-Za-z0-9_-]{43}$/;
const CAPABILITY_HASH = /^[A-Za-z0-9_-]{43}$/;
const CAPABILITY = /^[A-Za-z0-9_-]{43}$/;
const ENVELOPE_ID = /^[A-Za-z0-9_-]{22,64}$/;
const POW_NONCE = /^[A-Za-z0-9_-]{1,64}$/;
const PADDING_CLASSES = new Set([1024, 4096, 16384, 65536, 262144, 1048576]);
const MAX_BODY_BYTES = 1_410_000;
const encoder = new TextEncoder();

const corsHeaders = (request, env) => {
  const origin = request.headers.get('origin') || '';
  const allowed = String(env.CLIENT_ORIGIN || '').split(',').map((item) => item.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
};

const json = (request, env, body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(request, env) },
});

const bytesToBase64Url = (bytes) => {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const base64UrlToBytes = (value) => {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('invalid base64url');
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + padding);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const sha256 = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const sha256Base64Url = async (value) => bytesToBase64Url(await sha256(value));

const bearerCapability = (request) => {
  const match = String(request.headers.get('authorization') || '').match(/^Bearer ([A-Za-z0-9_-]{43})$/);
  return match?.[1] || '';
};

const leadingZeroBits = (bytes) => {
  let count = 0;
  for (const byte of bytes) {
    if (byte === 0) { count += 8; continue; }
    count += Math.clz32(byte) - 24;
    break;
  }
  return count;
};

const requestJson = async (request) => {
  const announced = Number(request.headers.get('content-length') || 0);
  if (announced > MAX_BODY_BYTES) throw new RangeError('body too large');
  const text = await request.text();
  if (encoder.encode(text).byteLength > MAX_BODY_BYTES) throw new RangeError('body too large');
  return JSON.parse(text || '{}');
};

async function verifyRegistrationProof(payload, env) {
  const timestamp = Number(payload.proof_timestamp || 0);
  const nonce = String(payload.proof_nonce || '');
  const now = Math.floor(Date.now() / 1000);
  const bits = Math.max(12, Math.min(28, Number(env.REGISTRATION_POW_BITS || 18)));
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > 300 || !POW_NONCE.test(nonce)) return false;
  return leadingZeroBits(await sha256(`${payload.mailbox_id}.${timestamp}.${nonce}`)) >= bits;
}

async function createMailbox(request, env) {
  if (!env.REGISTRATION_RATE_LIMITER?.limit) {
    return json(request, env, { code: 'RELAY_RATE_LIMITER_REQUIRED' }, 503);
  }
  const sourceKey = request.headers.get('cf-connecting-ip') || 'unknown';
  const rate = await env.REGISTRATION_RATE_LIMITER.limit({ key: sourceKey });
  if (!rate?.success) return json(request, env, { code: 'RATE_LIMITED' }, 429);

  let payload;
  try { payload = await requestJson(request); }
  catch { return json(request, env, { code: 'INVALID_BODY' }, 400); }
  const mailboxId = String(payload.mailbox_id || '');
  const readHash = String(payload.read_capability_hash || '');
  const writeHash = String(payload.write_capability_hash || '');
  if (!MAILBOX_ID.test(mailboxId) || !CAPABILITY_HASH.test(readHash)
      || !CAPABILITY_HASH.test(writeHash) || readHash === writeHash
      || !await verifyRegistrationProof(payload, env)) {
    return json(request, env, { code: 'INVALID_MAILBOX' }, 400);
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 366 * 86400000).toISOString();
  const result = await env.DB.prepare(`
    INSERT INTO private_mailboxes
      (mailbox_id, read_capability_hash, write_capability_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(mailbox_id) DO NOTHING
  `).bind(mailboxId, readHash, writeHash, now.toISOString(), expiresAt).run();
  if (!result.meta.changes) return json(request, env, { code: 'MAILBOX_EXISTS' }, 409);
  return json(request, env, { mailbox_id: mailboxId, expires_at: expiresAt }, 201);
}

async function authorizedMailbox(request, env, mailboxId, mode) {
  const capability = bearerCapability(request);
  if (!capability || !CAPABILITY.test(capability) || !MAILBOX_ID.test(mailboxId)) return null;
  const hash = await sha256Base64Url(capability);
  const sql = mode === 'read'
    ? 'SELECT mailbox_id FROM private_mailboxes WHERE mailbox_id = ? AND read_capability_hash = ? AND expires_at > ?'
    : 'SELECT mailbox_id FROM private_mailboxes WHERE mailbox_id = ? AND write_capability_hash = ? AND expires_at > ?';
  return env.DB.prepare(sql).bind(mailboxId, hash, new Date().toISOString()).first();
}

async function putEnvelope(request, env, mailboxId) {
  if (!await authorizedMailbox(request, env, mailboxId, 'write')) {
    return json(request, env, { code: 'MAILBOX_UNAVAILABLE' }, 404);
  }
  let payload;
  try { payload = await requestJson(request); }
  catch { return json(request, env, { code: 'INVALID_BODY' }, 400); }
  const envelopeId = String(payload.envelope_id || '');
  const ciphertext = String(payload.ciphertext || '');
  const paddedSize = Number(payload.padded_size || 0);
  let bytes;
  try { bytes = base64UrlToBytes(ciphertext); } catch { bytes = new Uint8Array(); }
  if (!ENVELOPE_ID.test(envelopeId) || !PADDING_CLASSES.has(paddedSize)
      || bytes.byteLength !== paddedSize || bytesToBase64Url(bytes) !== ciphertext) {
    return json(request, env, { code: 'INVALID_ENVELOPE' }, 400);
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 86400000).toISOString();
  const result = await env.DB.prepare(`
    INSERT INTO private_envelopes
      (envelope_id, mailbox_id, ciphertext, padded_size, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(mailbox_id, envelope_id) DO NOTHING
  `).bind(envelopeId, mailboxId, ciphertext, paddedSize, now.toISOString(), expiresAt).run();
  if (!result.meta.changes) {
    // A lost response is safe to retry. Never acknowledge different bytes under the same id.
    const existing = await env.DB.prepare(`
      SELECT 1 AS same FROM private_envelopes
      WHERE mailbox_id = ? AND envelope_id = ? AND ciphertext = ? AND padded_size = ? AND expires_at > ?
    `).bind(mailboxId, envelopeId, ciphertext, paddedSize, now.toISOString()).first();
    if (!existing) return json(request, env, { code: 'ENVELOPE_CONFLICT' }, 409);
  }
  return json(request, env, { envelope_id: envelopeId, duplicate: !result.meta.changes }, result.meta.changes ? 201 : 200);
}

async function getEnvelopes(request, env, mailboxId, params) {
  if (!await authorizedMailbox(request, env, mailboxId, 'read')) {
    return json(request, env, { code: 'MAILBOX_UNAVAILABLE' }, 404);
  }
  const after = Number(params.get('after') || 0);
  const limit = Math.min(100, Number(params.get('limit') || 50));
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1) {
    return json(request, env, { code: 'INVALID_CURSOR' }, 400);
  }
  const rows = await env.DB.prepare(`
    SELECT sequence, envelope_id, ciphertext, padded_size
    FROM private_envelopes
    WHERE mailbox_id = ? AND sequence > ? AND expires_at > ?
    ORDER BY sequence LIMIT ?
  `).bind(mailboxId, after, new Date().toISOString(), limit).all();
  // One maximum padded envelope fits the native 1,500,000-byte response limit;
  // two do not. Advance only over envelopes included in this bounded page.
  const envelopes = [];
  const encoder = new TextEncoder();
  let bytes = 128; // wrapper, cursor and comma budget, including safe integer IDs
  for (const row of rows.results || []) {
    const size = encoder.encode(JSON.stringify(row)).byteLength + 1;
    if (bytes + size > 1_450_000) {
      if (!envelopes.length) return json(request, env, {code: 'ENVELOPE_TOO_LARGE'}, 500);
      break;
    }
    envelopes.push(row); bytes += size;
  }
  return json(request, env, { envelopes, cursor: envelopes.length ? envelopes.at(-1).sequence : after });
}

async function deleteEnvelope(request, env, mailboxId, envelopeId) {
  if (!await authorizedMailbox(request, env, mailboxId, 'read')) {
    return json(request, env, { code: 'MAILBOX_UNAVAILABLE' }, 404);
  }
  if (!ENVELOPE_ID.test(envelopeId)) return json(request, env, { code: 'ENVELOPE_UNAVAILABLE' }, 404);
  const result = await env.DB.prepare('DELETE FROM private_envelopes WHERE mailbox_id = ? AND envelope_id = ?')
    .bind(mailboxId, envelopeId).run();
  return new Response(null, { status: result.meta.changes ? 204 : 404, headers: corsHeaders(request, env) });
}

async function handleRelayRequest(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  if (request.method === 'GET' && url.pathname === '/health') return json(request, env, { ok: true });
  if (request.method === 'POST' && url.pathname === '/v1/mailboxes') return createMailbox(request, env);
  const match = url.pathname.match(/^\/v1\/mailboxes\/([A-Za-z0-9_-]{43})\/envelopes(?:\/([A-Za-z0-9_-]{22,64}))?$/);
  if (match && request.method === 'POST' && !match[2]) return putEnvelope(request, env, match[1]);
  if (match && request.method === 'GET' && !match[2]) return getEnvelopes(request, env, match[1], url.searchParams);
  if (match && request.method === 'DELETE' && match[2]) return deleteEnvelope(request, env, match[1], match[2]);
  return json(request, env, { code: 'NOT_FOUND' }, 404);
}

async function purgeExpired(env) {
  const now = new Date().toISOString();
  await env.DB.prepare('DELETE FROM private_envelopes WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare('DELETE FROM private_mailboxes WHERE expires_at <= ?').bind(now).run();
}

export default {
  fetch: handleRelayRequest,
  scheduled(_event, env, context) { context.waitUntil(purgeExpired(env)); },
};

export { handleRelayRequest, leadingZeroBits, purgeExpired, sha256Base64Url, verifyRegistrationProof };
