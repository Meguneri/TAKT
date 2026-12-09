import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { validatePacket, validateAnalysis } from '../ai-analysis/protocol.mjs';

const source = readFileSync(new URL('../worker/index.mjs', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('// Dispute analysis gateway:'), source.indexOf('// End dispute analysis gateway.'));
const packet = () => ({ version: 1, confirmed: true, question: '', quotes: [
  { number: 1, participant: 'A', text: 'Договорились к восьми.' }, { number: 2, participant: 'B', text: 'Я не подтверждал время.' },
] });
const analysis = () => ({ summary: 'Разногласие.', positions: [{ participant: 'A', position: 'Считает время согласованным.', evidence: [1] }],
  assessment: { conclusion: 'Не хватает исходного контекста.', better_supported: 'unclear', evidence: [1, 2] }, uncertainties: ['Не хватает подтверждения.'], next_step: 'Уточнить.' });
const env = { TAKT_AI_SERVICE_URL: 'http://127.0.0.1:8790', TAKT_AI_SERVICE_TOKEN: 'test-relay-token-'.repeat(3), DB: {} };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
function api(overrides = {}) {
  const context = vm.createContext({ URL, Response, Headers, Request, Uint8Array, TextDecoder, AbortSignal,
    json, consumeRateLimit: async () => ({ allowed: true }), rateLimitResponse: () => json({ code: 'RATE_LIMITED' }, 429),
    fetch: async () => json({ provider: 'OpenAI', analysis: analysis() }), ...overrides });
  vm.runInContext(section + ';globalThis.api = {validateDisputePacket,validateDisputeAnalysis,disputeServiceUrl,disputeRelay,disputeConfig,disputeAnalysis};', context);
  return context.api;
}
const request = (value, headers = {}) => new Request('https://takt.test/api/dispute-analysis', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof value === 'string' ? value : JSON.stringify(value),
});
test('Worker strict packet parity with relay covers empty question, Unicode and hidden fields', () => {
  const gateway = api();
  const cases = [packet(), { ...packet(), question: '🙂'.repeat(1500) }, { ...packet(), question: '🙂'.repeat(1501) },
    { ...packet(), question: '\ud800' }, { ...packet(), confirmed: false }, { ...packet(), chat_id: 1 }, { ...packet(), quotes: [] }];
  for (const change of [p => p.quotes[0].avatar = '/private', p => p.quotes[0].number = true, p => p.quotes[0].participant = 'I',
    p => p.quotes[0].text = '\ud800', p => p.quotes[0].text = '🙂'.repeat(3000), p => p.quotes[0].text = 'x'.repeat(3001)]) {
    const value = packet(); change(value); cases.push(value);
  }
  for (const value of cases) {
    let relayValid = false; try { relayValid = validatePacket(value); } catch {}
    assert.equal(gateway.validateDisputePacket(value), relayValid);
  }
});
test('Worker output parity rejects hallucinated evidence, unsupported participant, duplicates and unsafe shape', () => {
  const gateway = api(), cases = [analysis()];
  for (const change of [a => a.assessment.evidence = [999], a => a.assessment.evidence = [true], a => a.assessment.evidence = [1, 1],
    a => a.assessment.better_supported = 'H', a => a.positions.push(a.positions[0]), a => a.chat_id = 1, a => a.summary = '\ud800']) {
    const value = analysis(); change(value); cases.push(value);
  }
  for (const value of cases) {
    let relayValid = false; try { relayValid = validateAnalysis(value, packet()); } catch {}
    assert.equal(gateway.validateDisputeAnalysis(value, packet()), relayValid);
  }
});
test('Worker fixed relay allowlist rejects external HTTP, userinfo, alternate paths, query and redirects', async () => {
  let seen;
  const gateway = api({ fetch: async (url, options) => { seen = { url, options }; return json({ provider: 'OpenAI', analysis: analysis() }); } });
  for (const url of ['https://evil.test', 'http://evil.test', 'http://key@127.0.0.1:8790', 'http://127.0.0.1:8790/other', 'http://127.0.0.1:8790?token=x', 'https://allowed.test:8443']) {
    assert.equal(gateway.disputeServiceUrl({ ...env, TAKT_AI_SERVICE_URL: url, TAKT_AI_SERVICE_ALLOWED_HOSTS: 'allowed.test' }), null);
  }
  assert.equal(gateway.disputeServiceUrl({ ...env, TAKT_AI_SERVICE_URL: 'https://allowed.test', TAKT_AI_SERVICE_ALLOWED_HOSTS: 'allowed.test' }), 'https://allowed.test');
  await gateway.disputeRelay(env, '/analyze', packet());
  assert.equal(seen.url, 'http://127.0.0.1:8790/analyze'); assert.equal(seen.options.redirect, 'error'); assert.ok(seen.options.signal);
  assert.deepEqual(JSON.parse(seen.options.body), packet()); assert.deepEqual(Object.keys(seen.options.headers).sort(), ['authorization', 'content-type']);
  for (const field of ['cookie', 'oai-authenticated-user-id', 'x-csrf-token', 'x-takt-device-id']) assert.equal(seen.options.headers[field], undefined);
});
test('Worker availability never reaches provider and fails closed on unreachable/unconfigured relay', async () => {
  let calls = 0;
  const gateway = api({ fetch: async (url, options) => { calls++; assert.ok(url.endsWith('/status')); assert.equal(options.method, 'GET'); return json({ available: true, provider: 'OpenAI' }); } });
  const configured = await gateway.disputeConfig({}, env, { id: 1 }); assert.equal((await configured.json()).available, true); assert.equal(calls, 1);
  const disabled = await gateway.disputeConfig({}, { ...env, TAKT_AI_SERVICE_TOKEN: '' }, { id: 1 }); assert.equal((await disabled.json()).available, false); assert.equal(calls, 1);
  const broken = api({ fetch: async () => { throw new Error('secret must never escape'); } });
  assert.equal((await (await broken.disputeConfig({}, env, { id: 1 })).json()).available, false);
});
test('Worker origin/JSON/packet/byte limits before forwarding; hostile transcript remains plain text', async () => {
  let calls = 0;
  const gateway = api({ fetch: async (_url, options) => { calls++; assert.deepEqual(JSON.parse(options.body), packet()); return json({ provider: 'OpenAI', analysis: analysis() }); } });
  assert.equal((await gateway.disputeAnalysis(request(packet(), { origin: 'https://evil.test' }), env, { id: 1 })).status, 403);
  assert.equal((await gateway.disputeAnalysis(request(packet(), { 'content-type': 'text/plain' }), env, { id: 1 })).status, 400);
  assert.equal((await gateway.disputeAnalysis(request({ ...packet(), attachments: [] }), env, { id: 1 })).status, 400);
  assert.equal((await gateway.disputeAnalysis(request('{'), env, { id: 1 })).status, 400);
  assert.equal((await gateway.disputeAnalysis(request('x'.repeat(65537)), env, { id: 1 })).status, 413);
  assert.equal(calls, 0);
  const result = await gateway.disputeAnalysis(request(packet(), { origin: 'https://takt.test' }), env, { id: 1 });
  assert.equal(result.status, 200); assert.equal(calls, 1); assert.equal(result.headers.get('cache-control'), 'no-store');
});
test('Worker dedicated limits and safe provider errors do not retry or leak response bodies', async () => {
  let calls = 0;
  const limited = api({ consumeRateLimit: async () => ({ allowed: false }), fetch: async () => { calls++; } });
  assert.equal((await limited.disputeAnalysis(request(packet()), env, { id: 1 })).status, 429); assert.equal(calls, 0);
  for (const [upstream, expected, code] of [
    [new Response('PRIVATE PROMPT', { status: 500 }), 502, 'AI_UPSTREAM_ERROR'],
    [new Response('PRIVATE PROMPT', { status: 302 }), 502, 'AI_UPSTREAM_ERROR'],
    [new Response('PRIVATE PROMPT', { status: 422 }), 422, 'AI_REFUSED'],
    [new Response('PRIVATE PROMPT', { status: 504 }), 504, 'AI_TIMEOUT'],
    [new Response('invalid-json'), 502, 'AI_INVALID_RESPONSE'],
    [json({ provider: 'OpenAI', analysis: { ...analysis(), user_id: 1 } }), 502, 'AI_INVALID_RESPONSE'],
  ]) {
    calls = 0;
    const gateway = api({ fetch: async () => { calls++; return upstream; } });
    const response = await gateway.disputeAnalysis(request(packet()), env, { id: 1 });
    assert.equal(response.status, expected); const body = await response.json(); assert.equal(body.code, code); assert.equal(JSON.stringify(body).includes('PRIVATE'), false); assert.equal(calls, 1);
  }
});
test('Worker routes use existing trusted-platform authentication and never acquire chat content', () => {
  const authIndex = source.indexOf('const userOrResponse = await requireUser(request, env.DB);');
  const routeIndex = source.indexOf("url.pathname === '/api/dispute-analysis/config'");
  assert.ok(authIndex >= 0 && routeIndex > authIndex);
  assert.ok(source.includes("if (userOrResponse instanceof Response) return userOrResponse;"));
  for (const forbidden of ['FROM messages', 'FROM chats', 'FROM attachments', 'OPENAI_API_KEY', 'previous_response_id', 'console.', 'INSERT INTO']) assert.equal(section.includes(forbidden), false);
  assert.ok(section.includes("consumeRateLimit(env.DB, scope"));
});
