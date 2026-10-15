import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const catalog = JSON.parse(read('static/packs/hots/catalog.json'));
const source = read('static/js/messenger.js');
const packBlock = source.slice(source.indexOf('  const hotsCatalog ='), source.indexOf('  const emojiGroups ='));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('bundled HoTS sprites contain the exact 60 game PNGs and the selected sticker atlas', () => {
  const originals = JSON.parse(read('docs/concepts/takt-hots-emotes/original-manifest.json'));
  const pngs = [...read('static/packs/hots/emojis-v1.svg').matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)];
  assert.equal(pngs.length, 60);
  assert.deepEqual(pngs.map(([,data]) => digest(Buffer.from(data, 'base64'))), originals.files.map(item => item.sha256));
  const atlas = read('static/packs/hots/stickers-v1.svg').match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1];
  assert.equal(digest(Buffer.from(atlas, 'base64')), JSON.parse(read('docs/concepts/takt-hots-emotes/custom-manifest.json')).sha256);
  const context = vm.createContext({window: {}});
  vm.runInContext(read('static/js/hots-catalog.js'), context);
  assert.equal(JSON.stringify(context.window.TaktHotsCatalog), JSON.stringify(catalog));
});

test('all HoTS shortcodes are unique, unknown codes stay text, links keep their full address', () => {
  const node = (tag, className, textContent = '') => ({tag, className, textContent, children: [],
    append(child) {this.children.push(child);}, setAttribute() {}});
  const context = vm.createContext({window: {TaktHotsCatalog: catalog}, make: node, currentLocale: 'ru',
    document: {createTextNode: text => text}, extractMessageLinks: value => value.includes('https:')
      ? [{index: 0, end: value.length, text: value, href: value}] : [], tr: ru => ru});
  const bodyStart = source.indexOf('  const messageBodyElement =');
  const singleStart = source.indexOf('  const isSingleEmoji =');
  vm.runInContext(packBlock + source.slice(bodyStart, source.indexOf('  const syncHotsComposerPreview =', bodyStart))
    + source.slice(singleStart, source.indexOf('  const isCompactMessage =', singleStart))
    + ';globalThis.api = {hotsEmojis, messageBodyElement, isSingleEmoji, hotsSticker};', context);
  assert.equal(context.api.hotsEmojis.size, 60);
  const token = ':hots_murky_happy:';
  const mixed = context.api.messageBodyElement('Привет ' + token + ' ❤️ :hots_unknown_happy: <script>');
  assert.equal(mixed.children[0], 'Привет ');
  assert.equal(mixed.children[1].tag, 'img');
  assert.equal(mixed.children[1].alt, token);
  assert.equal(mixed.children[2], ' ❤️ :hots_unknown_happy: <script>');
  assert.equal(context.api.isSingleEmoji(token), true);
  assert.equal(context.api.isSingleEmoji(token + token), false);
  assert.equal(context.api.isSingleEmoji(':hots_unknown_happy:'), false);
  for (const old of ['👍🏽', '🇷🇺', '👨‍👩‍👧‍👦', '❤️']) assert.equal(context.api.isSingleEmoji(old), true);
  const url = 'https://example.com/' + token;
  assert.equal(context.api.messageBodyElement(url).children[0].href, url);
});

test('SVG views show six distinct complete stickers and emoji without additional image requests', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage();
    const requests = [];
    await page.route('http://hots.test/**', async route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      requests.push(name);
      await route.fulfill({contentType: 'image/svg+xml', body: read('static/packs/hots/' + name)});
    });
    await page.setContent(catalog.heroes.map(hero => `<img width="128" height="128" src="http://hots.test/stickers-v1.svg#${hero.id}">`).join('')
      + '<img width="48" height="32" src="http://hots.test/emojis-v1.svg#murky-0">'
      + '<img width="48" height="32" src="http://hots.test/emojis-v1.svg#arthas-3">');
    await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0));
    const hashes = [];
    for (const image of await page.locator('img').all()) hashes.push(digest(await image.screenshot()));
    assert.equal(new Set(hashes).size, 8, 'Every SVG fragment must select its own artwork');
    assert.deepEqual([...new Set(requests)].sort(), ['emojis-v1.svg', 'stickers-v1.svg']);
  } finally {await browser.close();}
});
