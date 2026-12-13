import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const catalog = JSON.parse(read('static/packs/hots/catalog.json'));
const source = read('static/js/message-rows.js');
const picker = read('static/js/media-picker.js');
const packBlock = picker.slice(picker.indexOf('  const hotsCatalog ='), picker.indexOf('  const emojiGroups ='));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('bundled HoTS sprites contain all 900 exact game PNGs and preserve every generated atlas', () => {
  const originals = JSON.parse(read('docs/concepts/takt-hots-emotes/original-manifest.json'));
  const pngs = [...(read('static/packs/hots/emojis-v1.svg')+read('static/packs/hots/emojis-heroes-v2.svg')).matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)];
  assert.equal(pngs.length, 900);
  assert.deepEqual(pngs.map(([,data]) => digest(Buffer.from(data, 'base64'))), originals.files.map(item => item.sha256));
  const atlas = read('static/packs/hots/stickers-v1.svg').match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1];
  assert.equal(digest(Buffer.from(atlas, 'base64')), JSON.parse(read('docs/concepts/takt-hots-emotes/custom-manifest.json')).sha256);
  const extension = JSON.parse(read('docs/concepts/takt-hots-emotes/custom-heroes-manifest.json'));
  for (const item of extension.atlases) {
    const bytes = read('static/packs/hots/'+item.pack).match(/data:image\/(?:png|webp);base64,([A-Za-z0-9+/=]+)/)[1];
    assert.equal(digest(Buffer.from(bytes,'base64')),item.packedSha256 || item.sha256);
  }
  assert.equal(catalog.heroes.length,90);
  assert.equal(new Set(catalog.heroes.map(hero=>hero.id)).size,90);
  const context = vm.createContext({window: {}});
  vm.runInContext(read('static/js/hots-catalog.js'), context);
  assert.equal(JSON.stringify(context.window.TaktHotsCatalog), JSON.stringify(catalog));
});

test('all HoTS shortcodes are unique, unknown codes stay text, links keep their full address', () => {
  const node = (tag, className, textContent = '') => ({tag, className, textContent, children: [],
    append(child) {this.children.push(child);}, setAttribute() {}});
  const context = vm.createContext({window: {TaktHotsCatalog: catalog}, make: node, currentLocale: 'ru', getLocale: () => 'ru',
    document: {createTextNode: text => text}, extractMessageLinks: value => value.includes('https:')
      ? [{index: 0, end: value.length, text: value, href: value}] : [], tr: ru => ru});
  const bodyStart = source.indexOf('  const messageBodyElement =');
  const singleStart = source.indexOf('  const isSingleEmoji =');
  vm.runInContext(packBlock + 'const hasHotsEmoji = value => customEmojis.has(value);\n' + source.slice(bodyStart, source.indexOf('  const messageSignature =', bodyStart))
    + source.slice(singleStart, source.indexOf('  const isCompactMessage =', singleStart))
    + ';globalThis.api = {customEmojis, messageBodyElement, isSingleEmoji, hotsSticker};', context);
  assert.equal(context.api.customEmojis.size, 900);
  assert.ok(context.api.customEmojis.has(':hots_fenix_happy:'));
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

test('SVG views show 90 distinct complete stickers and original emoji using only bundled atlas requests', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage();
    const requests = [];
    await page.route('http://hots.test/**', async route => {
      const name = new URL(route.request().url()).pathname.slice(1);
      requests.push(name);
      await route.fulfill({contentType: 'image/svg+xml', body: read('static/packs/hots/' + name)});
    });
    await page.setContent(catalog.heroes.map(hero => `<img width="128" height="128" src="http://hots.test/${hero.stickerPack||'stickers-v1.svg'}#${hero.id}">`).join('')
      + '<img width="48" height="32" src="http://hots.test/emojis-v1.svg#murky-0">'
      + '<img width="48" height="32" src="http://hots.test/emojis-v1.svg#arthas-3">'
      + '<img width="48" height="32" src="http://hots.test/emojis-heroes-v2.svg#fenix-3">');
    await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0));
    const hashes = [];
    for (const image of await page.locator('img').all()) hashes.push(digest(await image.screenshot()));
    assert.equal(new Set(hashes).size, 93, 'Every SVG fragment must select its own artwork');
    assert.equal(new Set(requests).size,10);
  } finally {await browser.close();}
});
