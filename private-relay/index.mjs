const MAILBOX_ID = /^[A-Za-z0-9_-]{43}$/;
const CAPABILITY_HASH = /^[A-Za-z0-9_-]{43}$/;
const CAPABILITY = /^[A-Za-z0-9_-]{43}$/;
const ENVELOPE_ID = /^[A-Za-z0-9_-]{22,64}$/;
const POW_NONCE = /^[A-Za-z0-9_-]{1,64}$/;
const PADDING_CLASSES = new Set([1024, 4096, 16384, 65536, 262144, 1048576]);
const MAX_BODY_BYTES = 1_410_000;
const DAY = 86_400_000;
// Caps are for a separate test deployment. Stored Base64 also needs ~1/3
// overhead in D1, plus indexes and spare space for migrations.
const CAPACITY = Object.freeze({
  mailboxes: 4096, paddedBytes: 128 * 1024 * 1024,
  queueLength: 1024, queueBytes: 16 * 1024 * 1024,
});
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

const requestJson = async (request, maximum, fields) => {
  const announced = Number(request.headers.get('content-length') || 0);
  if (!Number.isSafeInteger(announced) || announced < 0 || announced > maximum || !request.body) {
    throw new RangeError('invalid body size');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let text = '', length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw new RangeError('body too large');
      text += decoder.decode(value, {stream: true});
    }
    text += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const payload = JSON.parse(text);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || Object.keys(payload).length !== fields.length
      || fields.some(key => !Object.hasOwn(payload,key))) throw new TypeError('invalid body');
  return payload;
};

async function throttle(request, env, limiter) {
  if (typeof limiter?.limit !== 'function') return json(request, env, {code: 'RELAY_RATE_LIMITER_REQUIRED'}, 503);
  const source = request.headers.get('cf-connecting-ip') || 'unknown';
  const rate = await limiter.limit({key: source});
  return rate?.success ? null : json(request, env, {code: 'RATE_LIMITED'}, 429);
}

async function verifyRegistrationProof(payload, env) {
  const timestamp = Number(payload.proof_timestamp || 0);
  const nonce = String(payload.proof_nonce || '');
  const now = Math.floor(Date.now() / 1000);
  const bits = Math.max(12, Math.min(28, Number(env.REGISTRATION_POW_BITS || 18)));
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > 300 || !POW_NONCE.test(nonce)) return false;
  return leadingZeroBits(await sha256(`${payload.mailbox_id}.${timestamp}.${nonce}`)) >= bits;
}

async function createMailbox(request, env) {
  if (typeof env.TRAFFIC_RATE_LIMITER?.limit !== 'function') {
    return json(request,env,{code:'RELAY_RATE_LIMITER_REQUIRED'},503);
  }
  const throttled = await throttle(request, env, env.REGISTRATION_RATE_LIMITER);
  if (throttled) return throttled;
  let payload;
  try {
    payload = await requestJson(request, 2048, [
      'mailbox_id', 'read_capability_hash', 'write_capability_hash', 'proof_timestamp', 'proof_nonce',
    ]);
  } catch { return json(request, env, {code: 'INVALID_BODY'}, 400); }
  const {mailbox_id:mailboxId, read_capability_hash:readHash, write_capability_hash:writeHash} = payload;
  if (![mailboxId,readHash,writeHash,payload.proof_nonce].every(item => typeof item === 'string')
      || !Number.isSafeInteger(payload.proof_timestamp) || !MAILBOX_ID.test(mailboxId) || !CAPABILITY_HASH.test(readHash)
      || !CAPABILITY_HASH.test(writeHash) || readHash === writeHash
      || !await verifyRegistrationProof(payload, env)) {
    return json(request, env, { code: 'INVALID_MAILBOX' }, 400);
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 366 * DAY).toISOString();
  const result = await env.DB.prepare(`
    INSERT INTO private_mailboxes
      (mailbox_id, read_capability_hash, write_capability_hash, created_at, expires_at)
    SELECT ?, ?, ?, ?, ? FROM private_capacity WHERE id = 1 AND mailboxes < ?
    ON CONFLICT(mailbox_id) DO NOTHING
  `).bind(mailboxId, readHash, writeHash, now.toISOString(), expiresAt, CAPACITY.mailboxes).run();
  if (!result.meta.changes) {
    const existing = await env.DB.prepare('SELECT 1 FROM private_mailboxes WHERE mailbox_id = ?').bind(mailboxId).first();
    return existing ? json(request, env, {code:'MAILBOX_EXISTS'},409) : json(request,env,{code:'RELAY_FULL'},507);
  }
  return json(request, env, { mailbox_id: mailboxId, expires_at: expiresAt }, 201);
}

async function authorizedMailbox(request, env, mailboxId, mode) {
  const capability = bearerCapability(request);
  if (!capability || !CAPABILITY.test(capability) || !MAILBOX_ID.test(mailboxId)) return null;
  const hash = await sha256Base64Url(capability);
  const sql = mode === 'read'
    ? 'SELECT mailbox_id, expires_at FROM private_mailboxes WHERE mailbox_id = ? AND read_capability_hash = ? AND expires_at > ?'
    : 'SELECT mailbox_id FROM private_mailboxes WHERE mailbox_id = ? AND write_capability_hash = ? AND expires_at > ?';
  const now = new Date();
  const row = await env.DB.prepare(sql).bind(mailboxId, hash, now.toISOString()).first();
  if (row && mode === 'read' && row.expires_at <= new Date(now.getTime() + 60 * DAY).toISOString()) {
    // Keep existing addresses live for active recipients. A sender cannot
    // prolong storage, and an expired address cannot be brought back to life.
    await env.DB.prepare(`
      UPDATE private_mailboxes SET expires_at = ?
      WHERE mailbox_id = ? AND read_capability_hash = ? AND expires_at = ? AND expires_at > ?
    `).bind(new Date(now.getTime() + 366 * DAY).toISOString(),mailboxId,hash,row.expires_at,now.toISOString()).run();
  }
  return row ? hash : null;
}

async function putEnvelope(request, env, mailboxId) {
  const capabilityHash = await authorizedMailbox(request, env, mailboxId, 'write');
  if (!capabilityHash) {
    return json(request, env, { code: 'MAILBOX_UNAVAILABLE' }, 404);
  }
  let payload;
  try { payload = await requestJson(request, MAX_BODY_BYTES, ['envelope_id','ciphertext','padded_size']); }
  catch { return json(request, env, { code: 'INVALID_BODY' }, 400); }
  const {envelope_id:envelopeId, ciphertext, padded_size:paddedSize} = payload;
  if (typeof envelopeId !== 'string' || typeof ciphertext !== 'string'
      || !ENVELOPE_ID.test(envelopeId) || !PADDING_CLASSES.has(paddedSize)
      || ciphertext.length !== Math.ceil(paddedSize * 4 / 3)) {
    return json(request, env, {code:'INVALID_ENVELOPE'},400);
  }
  let bytes;
  try { bytes = base64UrlToBytes(ciphertext); } catch { bytes = new Uint8Array(); }
  if (bytes.byteLength !== paddedSize || bytesToBase64Url(bytes) !== ciphertext) {
    return json(request, env, { code: 'INVALID_ENVELOPE' }, 400);
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * DAY).toISOString();
  const result = await env.DB.prepare(`
    INSERT INTO private_envelopes
      (envelope_id, mailbox_id, ciphertext, padded_size, created_at, expires_at)
    SELECT ?, ?, ?, ?, ?, ?
    FROM private_capacity
    WHERE id = 1 AND padded_bytes <= ?
      AND EXISTS (SELECT 1 FROM private_mailboxes
                  WHERE mailbox_id = ? AND write_capability_hash = ? AND expires_at > ?)
      AND (SELECT COUNT(*) < ? AND COALESCE(SUM(padded_size),0) <= ?
           FROM private_envelopes WHERE mailbox_id = ?)
    ON CONFLICT(mailbox_id, envelope_id) DO NOTHING
  `).bind(envelopeId, mailboxId, ciphertext, paddedSize, now.toISOString(), expiresAt,
    CAPACITY.paddedBytes - paddedSize, mailboxId, capabilityHash, now.toISOString(),
    CAPACITY.queueLength, CAPACITY.queueBytes - paddedSize, mailboxId).run();
  if (!result.meta.changes) {
    // Even at capacity, an accepted delivery can be acknowledged after a
    // lost response. A different payload under that ID is never acknowledged.
    const existing = await env.DB.prepare(`
      SELECT (ciphertext = ? AND padded_size = ? AND expires_at > ?) AS same
      FROM private_envelopes WHERE mailbox_id = ? AND envelope_id = ?
    `).bind(ciphertext, paddedSize, now.toISOString(), mailboxId, envelopeId).first();
    if (!existing) return json(request, env, {code:'QUEUE_FULL'}, 507);
    if (!existing.same) return json(request, env, {code:'ENVELOPE_CONFLICT'}, 409);
  }
  return json(request, env, { envelope_id: envelopeId, duplicate: !result.meta.changes }, result.meta.changes ? 201 : 200);
}

async function getEnvelopes(request, env, mailboxId, params) {
  const capabilityHash = await authorizedMailbox(request, env, mailboxId, 'read');
  if (!capabilityHash) {
    return json(request, env, { code: 'MAILBOX_UNAVAILABLE' }, 404);
  }
  const after = Number(params.get('after') ?? 0);
  const limit = Number(params.get('limit') ?? 50);
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    return json(request, env, { code: 'INVALID_CURSOR' }, 400);
  }
  const now = new Date().toISOString();
  const rows = await env.DB.prepare(`
    WITH candidates AS (
      SELECT sequence, padded_size
      FROM private_envelopes
      WHERE mailbox_id = ? AND sequence > ? AND expires_at > ?
        AND EXISTS (SELECT 1 FROM private_mailboxes
                    WHERE mailbox_id = ? AND read_capability_hash = ? AND expires_at > ?)
      ORDER BY sequence LIMIT ?
    ), page AS (
      SELECT sequence, SUM(padded_size) OVER (ORDER BY sequence) AS used
      FROM candidates
    )
    SELECT e.sequence, e.envelope_id, e.ciphertext, e.padded_size
    FROM page JOIN private_envelopes AS e ON e.sequence = page.sequence
    WHERE page.used <= 1048576
    ORDER BY page.sequence
  `).bind(mailboxId, after, now, mailboxId, capabilityHash, now, limit).all();
  // One maximum padded envelope fits the native 1,500,000-byte response limit;
  // two do not. Advance only over envelopes included in this bounded page.
  const envelopes = [];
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
  const capabilityHash = await authorizedMailbox(request, env, mailboxId, 'read');
  if (!capabilityHash) {
    return json(request, env, { code: 'MAILBOX_UNAVAILABLE' }, 404);
  }
  if (!ENVELOPE_ID.test(envelopeId)) return json(request, env, { code: 'ENVELOPE_UNAVAILABLE' }, 404);
  const result = await env.DB.prepare(`
    DELETE FROM private_envelopes WHERE mailbox_id = ? AND envelope_id = ?
    AND EXISTS (SELECT 1 FROM private_mailboxes WHERE mailbox_id = ? AND read_capability_hash = ? AND expires_at > ?)
  `).bind(mailboxId, envelopeId, mailboxId, capabilityHash, new Date().toISOString()).run();
  return new Response(null, { status: result.meta.changes ? 204 : 404, headers: corsHeaders(request, env) });
}

async function route(request, env) {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || request.headers.has('cookie') || (request.headers.has('origin')
      && !corsHeaders(request,env)['access-control-allow-origin'])) {
    return json(request,env,{code:'UNSUPPORTED_CLIENT'},403);
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  const allowedQuery = request.method === 'GET' && url.pathname.endsWith('/envelopes') ? ['after','limit'] : [];
  if ([...url.searchParams.keys()].some(key => !allowedQuery.includes(key) || url.searchParams.getAll(key).length !== 1)) {
    return json(request,env,{code:'INVALID_QUERY'},400);
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    const ready = typeof env.TRAFFIC_RATE_LIMITER?.limit === 'function'
      && typeof env.REGISTRATION_RATE_LIMITER?.limit === 'function'
      && Boolean(await env.DB.prepare('SELECT 1 FROM private_capacity WHERE id = ?').bind(1).first());
    return json(request,env,{ok:ready},ready ? 200 : 503);
  }
  if (request.method === 'POST' && url.pathname === '/v1/mailboxes') return createMailbox(request, env);
  const match = url.pathname.match(/^\/v1\/mailboxes\/([A-Za-z0-9_-]{43})\/envelopes(?:\/([A-Za-z0-9_-]{22,64}))?$/);
  if (match) {
    const throttled = await throttle(request, env, env.TRAFFIC_RATE_LIMITER);
    if (throttled) return throttled;
  }
  if (match && request.method === 'POST' && !match[2]) return putEnvelope(request, env, match[1]);
  if (match && request.method === 'GET' && !match[2]) return getEnvelopes(request, env, match[1], url.searchParams);
  if (match && request.method === 'DELETE' && match[2]) return deleteEnvelope(request, env, match[1], match[2]);
  return json(request, env, { code: 'NOT_FOUND' }, 404);
}

async function handleRelayRequest(request,env) {
  try { return await route(request,env); }
  catch {
    // D1 exceptions can include query and binding details. Never emit them.
    return json(request,env,{code:'RELAY_UNAVAILABLE'},503);
  }
}

async function purgeExpired(env) {
  const now = new Date().toISOString();
  await env.DB.prepare('DELETE FROM private_envelopes WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare('DELETE FROM private_mailboxes WHERE expires_at <= ?').bind(now).run();
  const counts = await env.DB.prepare('SELECT mailboxes, padded_bytes FROM private_capacity WHERE id = ?').bind(1).first();
  if (!counts) throw new Error('Missing relay capacity');
  return Math.max(counts.mailboxes / CAPACITY.mailboxes, counts.padded_bytes / CAPACITY.paddedBytes);
}

async function maintain(env) {
  try {
    if (await purgeExpired(env) >= 0.8) console.warn('RELAY_CAPACITY_HIGH');
  } catch {
    throw new Error('RELAY_MAINTENANCE_FAILED');
  }
}

export default {
  fetch: handleRelayRequest,
  scheduled(_event, env, context) { context.waitUntil(maintain(env)); },
};

export { handleRelayRequest, leadingZeroBits, purgeExpired, sha256Base64Url, verifyRegistrationProof };
