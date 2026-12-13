import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read('../static/js/message-links.js');
const worker = read('../worker/index.mjs');
const fixtures = JSON.parse(read('./fixtures/message-links.json'));
const context = vm.createContext({ URL, window: {} });
vm.runInContext(source + 'globalThis.links = window.TaktMessageLinks({}).extractMessageLinks;', context);

test('Python IDN snapshot matches the client and Worker zones', () => {
  const zones = JSON.parse(read('../static/data/message-idn-zones.json'));
  const clientZones = source.match(/const messageIdnZones = new Set\('([^']+)'/)[1]
    .split(' ').map(zone => `xn--${zone}`);
  assert.deepEqual(zones, clientZones);
  assert.equal(new Set(zones).size, zones.length);
});

test('Worker and client use the same link parser', () => {
  // Compare through the parser's own return statement. Its next neighbour
  // in the Worker is an unrelated route registration that can change freely.
  function parser(text) {
    const normalized = text.replace(/\r/g, '');
    const start = normalized.indexOf('  const trimMessageUrl =');
    const tail = '\n    return links;\n  };';
    const end = normalized.indexOf(tail, start);
    assert.ok(start >= 0 && end > start, 'missing link parser boundaries');
    return normalized.slice(start, end + tail.length);
  }
  assert.equal(parser(worker), parser(source));
});

test('finding a preview link skips parsing addresses after the first valid link', () => {
  let parses = 0;
  class MeasuredUrl extends URL {
    constructor(value) { super(value); parses++; }
  }
  const measured = vm.createContext({ URL: MeasuredUrl, window: {} });
  vm.runInContext(source + 'globalThis.first = window.TaktMessageLinks({}).firstMessageUrl;', measured);
  assert.equal(measured.first('Обычный текст без ссылок'), null);
  assert.equal(parses, 0);
  const body = Array.from({ length: 200 }, (_, index) => `https://takt.example/${index}`).join(' ');
  assert.equal(measured.first(body).href, 'https://takt.example/0');
  assert.equal(parses, 2);
  assert.equal(context.links(body).length, 200);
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
test('ordinary dotted Cyrillic words do not become links or previews', () => {
  assert.equal(context.links('в яндекс.маркете мне ещё не давали').length, 0);
  assert.equal(context.links('слово.слово').length, 0);
  assert.equal(context.links('https://яндекс.маркете/test').length, 1, 'Explicit URLs remain intentional links.');
  assert.equal(context.links('пример.рус')[0].text, 'пример.рус');
});
