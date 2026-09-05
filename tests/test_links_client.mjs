import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read('../static/js/messenger.js');
const worker = read('../worker/index.mjs');
const fixtures = JSON.parse(read('./fixtures/message-links.json'));
const parser = source.slice(source.indexOf('  const trimMessageUrl ='), source.indexOf('  const firstMessageUrl ='));
const context = vm.createContext({ URL });
vm.runInContext(`${parser}; globalThis.links = extractMessageLinks;`, context);

test('Worker and client use the same link parser', () => {
  const workerParser = worker.slice(worker.indexOf('  const trimMessageUrl ='), worker.indexOf('async function sharedMessages('));
  assert.equal(workerParser.trim().replace(/\r/g, ''), parser.trim().replace(/\r/g, ''));
});

for (const fixture of fixtures) {
  test(`message links: ${fixture.body}`, () => {
    const links = Array.from(context.links(fixture.body));
    assert.deepEqual(links.map((link) => link.text), fixture.links);
    for (const link of links) {
      assert.equal(fixture.body.slice(link.index, link.end), link.text);
      assert.match(link.href, /^https?:\/\//);
    }
  });
}

test('bare Unicode domain gets a browser-compatible HTTPS destination', () => {
  assert.equal(context.links('пример.рф/тест')[0].href, 'https://xn--e1afmkfd.xn--p1ai/%D1%82%D0%B5%D1%81%D1%82');
});
