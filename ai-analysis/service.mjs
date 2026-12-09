import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { AnalysisError, ERROR_MESSAGES, MAX_PACKET_BYTES, PRIVACY_NOTICE, validatePacket, validateAnalysis, analysisSchema, ANALYSIS_INSTRUCTIONS } from './protocol.mjs';

const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const sameToken = (received, token) => {
  const a = Buffer.from(received || ''), b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
};
const boundedInt = (value, fallback, min, max) => /^\d+$/.test(String(value || '')) && Number(value) >= min && Number(value) <= max ? Number(value) : fallback;
export function serviceConfiguration(env = process.env) {
  const token = String(env.TAKT_AI_SERVICE_TOKEN || '').trim();
  const apiKey = String(env.OPENAI_API_KEY || '').trim();
  const model = String(env.TAKT_AI_MODEL || '').trim();
  return { token, apiKey, model, available: token.length >= 32 && Boolean(apiKey) && /^[a-zA-Z0-9_.:-]{1,100}$/.test(model),
    timeout: boundedInt(env.TAKT_AI_TIMEOUT_MS, 45000, 100, 60000),
    concurrency: boundedInt(env.TAKT_AI_CONCURRENCY, 2, 1, 8),
    hourlyLimit: boundedInt(env.TAKT_AI_HOURLY_LIMIT, 60, 1, 1000),
    port: boundedInt(env.TAKT_AI_PORT, 8790, 1024, 65535) };
}
async function readStream(stream, maximum) {
  const chunks = []; let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > maximum) throw new AnalysisError('AI_PAYLOAD_TOO_LARGE', 413);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function readProviderResponse(response) {
  if (Number(response.headers.get('content-length') || 0) > 65536) throw new AnalysisError('AI_INVALID_RESPONSE', 502);
  try { return JSON.parse(await readStream(response.body, 65536)); }
  catch { throw new AnalysisError('AI_INVALID_RESPONSE', 502); }
}
export async function analyzePacket(packet, config, fetchImpl = fetch) {
  validatePacket(packet);
  if (!config.available) throw new AnalysisError('AI_UNAVAILABLE', 503);
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => {
    controller.abort(); reject(new AnalysisError('AI_TIMEOUT', 504));
  }, config.timeout); });
  try {
    return await Promise.race([timeout, (async () => {
      const response = await fetchImpl(OPENAI_RESPONSES_URL, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: config.model, store: false, max_output_tokens: 4096,
          instructions: ANALYSIS_INSTRUCTIONS,
          input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ question: packet.question, quotes: packet.quotes }) }] }],
          text: { format: { type: 'json_schema', name: 'takt_dispute_analysis', strict: true, schema: analysisSchema(packet) } },
        }),
      });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new AnalysisError('AI_UPSTREAM_ERROR', 502); }
      const value = await readProviderResponse(response);
      const content = Array.isArray(value.output) ? value.output.filter(item => item.type === 'message').flatMap(item => Array.isArray(item.content) ? item.content : []) : [];
      if (content.some(item => item.type === 'refusal')) throw new AnalysisError('AI_REFUSED', 422);
      if (value.status !== 'completed' || value.error || value.incomplete_details) throw new AnalysisError('AI_INVALID_RESPONSE', 502);
      const output = content.filter(item => item.type === 'output_text');
      if (output.length !== 1 || typeof output[0].text !== 'string') throw new AnalysisError('AI_INVALID_RESPONSE', 502);
      let analysis;
      try { analysis = JSON.parse(output[0].text); } catch { throw new AnalysisError('AI_INVALID_RESPONSE', 502); }
      validateAnalysis(analysis, packet);
      return { provider: 'OpenAI', analysis };
    })()]);
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError(controller.signal.aborted ? 'AI_TIMEOUT' : 'AI_UPSTREAM_ERROR', controller.signal.aborted ? 504 : 502);
  } finally { clearTimeout(timer); }
}
export function createAnalysisService({ env = process.env, fetchImpl = fetch, now = () => Date.now() } = {}) {
  const config = serviceConfiguration(env);
  let inFlight = 0, count = 0, bucket = -1;
  const server = createServer(async (request, response) => {
    const send = (status, data) => { response.writeHead(status, jsonHeaders); response.end(JSON.stringify(data)); };
    try {
      // A local server-to-server endpoint. Browsers and cross-origin credentials are never accepted.
      if (request.headers.origin || request.headers.cookie || config.token.length < 32 || !sameToken(request.headers.authorization, config.token)) {
        request.resume(); return send(401, { code: 'AI_AUTH_REQUIRED', error: ERROR_MESSAGES.AI_AUTH_REQUIRED });
      }
      if (request.url === '/status' && request.method === 'GET') return send(200, { available: config.available, provider: 'OpenAI', max_quotes: 40, privacy_notice: PRIVACY_NOTICE });
      if (request.url !== '/analyze' || request.method !== 'POST') { request.resume(); return send(404, { code: 'NOT_FOUND', error: 'Не найдено' }); }
      if (!config.available) { request.resume(); throw new AnalysisError('AI_UNAVAILABLE', 503); }
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) { request.resume(); throw new AnalysisError('AI_BAD_PACKET'); }
      if (Number(request.headers['content-length'] || 0) > MAX_PACKET_BYTES) { request.resume(); throw new AnalysisError('AI_PAYLOAD_TOO_LARGE', 413); }
      let packet;
      try { packet = JSON.parse(await readStream(request, MAX_PACKET_BYTES)); }
      catch (error) { if (error instanceof AnalysisError) throw error; throw new AnalysisError('AI_BAD_PACKET'); }
      validatePacket(packet);
      const currentBucket = Math.floor(now() / 3600000);
      if (bucket !== currentBucket) { bucket = currentBucket; count = 0; }
      if (count >= config.hourlyLimit) throw new AnalysisError('AI_RATE_LIMITED', 429);
      if (inFlight >= config.concurrency) throw new AnalysisError('AI_BUSY', 429);
      count++; inFlight++;
      try { send(200, await analyzePacket(packet, config, fetchImpl)); } finally { inFlight--; }
    } catch (error) {
      const safe = error instanceof AnalysisError ? error : new AnalysisError('AI_UPSTREAM_ERROR', 502);
      if (!response.headersSent) send(safe.status, { code: safe.code, error: ERROR_MESSAGES[safe.code] || ERROR_MESSAGES.AI_UPSTREAM_ERROR });
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.timeout = 70000;
  server.maxConnections = 16;
  return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = serviceConfiguration();
  createAnalysisService().listen(config.port, '127.0.0.1', () => {
    // Never log credentials, prompts, quote text, provider bodies or model responses.
    console.info(`Takt analysis relay listening on loopback; configured=${config.available}`);
  });
}
