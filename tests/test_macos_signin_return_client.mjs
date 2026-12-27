import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// The local return page runs in a fresh system browser tab. There is no
// Takt JavaScript, translation helper or app session in this context.
const source = readFileSync(new URL('../macOS/Sources/TaktMac/Identity.swift', import.meta.url), 'utf8');
const [, script] = source.match(/<script>([\s\S]+?)<\/script>/);
const proof = 'a'.repeat(32);

async function visit(code, result) {
  const pathname = '/takt/test';
  const calls = [];
  const elements = Object.fromEntries([...source.matchAll(/<p id="(\w+)"( hidden)?>/g)]
    .map(([, id, hidden]) => [id, { hidden: Boolean(hidden) }]));
  const page = {
    location: { hash: '#' + code, pathname },
    history: { replaceState(_, title, path) { calls.push(['clear', path]); } },
    document: { getElementById: id => elements[id] },
    fetch: async (url, options) => {
      calls.push([url, options.method, options.credentials]);
      if (result === 'offline') throw new Error('offline');
      return { ok: result === 'ok' };
    },
    window: { close() { calls.push(['close']); } },
  };
  await vm.runInNewContext(script, page, { timeout: 500 });
  return { calls, visible: Object.keys(elements).filter(id => !elements[id].hidden) };
}

test('Mac sign-in return posts only a valid proof or cancellation and can finish without app globals', async () => {
  for (const code of [proof, 'cancel']) {
    const { calls, visible } = await visit(code, 'ok');
    assert.deepEqual(calls, [['clear', '/takt/test'], ['/takt/test/' + code, 'POST', 'omit'], ['close']]);
    assert.deepEqual(visible, ['finished']);
  }
});

test('Mac sign-in return shows the retry message on invalid proof, HTTP or network failure', async () => {
  for (const code of ['', 'short', proof + '/extra']) {
    const { calls, visible } = await visit(code, 'ok');
    assert.deepEqual(calls, [['clear', '/takt/test']]);
    assert.deepEqual(visible, ['retry']);
  }
  for (const failure of ['bad response', 'offline']) {
    const { calls, visible } = await visit(proof, failure);
    assert.deepEqual(calls, [['clear', '/takt/test'], ['/takt/test/' + proof, 'POST', 'omit']]);
    assert.deepEqual(visible, ['retry']);
  }
});
