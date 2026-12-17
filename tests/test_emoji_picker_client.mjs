import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const source = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');

const node = (tag, className = '', textContent = '') => ({
  tag, className, textContent, dataset: {}, children: [], scrollTop: 0,
  append(child) { this.children.push(...(child.tag === '#document-fragment' ? child.children : [child])); },
  replaceChildren(...children) { this.children = children; },
  setAttribute(name,value) {this[name]=value;}, getAttribute(name) {return this[name];},
});

test('emoji picker shows every category as a scrollable section, not only the selected group', () => {
  const results = node('div');
  const search = { value: '' };
  const context = vm.createContext({
    mediaResults: results, mediaSearch: search, getLocale: () => 'ru', emojiGroup: 'faces',
    localStorage: { getItem: () => JSON.stringify(['❤️']) },
    make: node, tr: (ru) => ru,
    document: {createDocumentFragment: () => node('#document-fragment')},
    customEmojis: new Map(), favoriteMedia: new Map(), iconMarkup: () => '',
  });
  const start = source.indexOf('  const emojiGroups =');
  const end = source.indexOf('  const insertEmoji =', start);
  const helperStart=source.indexOf('  const emojiFavoriteItem =');
  vm.runInContext(source.slice(start, end)+source.slice(source.indexOf('  const mediaFavoriteKey ='),source.indexOf('  const favoriteItem ='))
    +source.slice(helperStart,source.indexOf('  const favoriteItemFromControl =',helperStart))+'globalThis.render=renderEmojiResults;globalThis.groups=emojiGroups;', context);
  const allowed=JSON.parse(readFileSync(new URL('../static/packs/emoji.json',import.meta.url),'utf8'));
  assert.equal(JSON.stringify([...new Set(context.groups.flatMap(group=>group.items))]),JSON.stringify(allowed),'Server and picker must accept the same Unicode emoji');
  context.render();
  assert.deepEqual(results.children.map((item) => item.dataset.emojiSection),
    ['recent', 'faces', 'gestures', 'hearts', 'people', 'animals', 'food', 'activity', 'travel', 'objects', 'symbols']);
  assert.equal(results.children[0].children[1].children[0].children[0].dataset.emojiValue, '❤️');
  assert.ok(results.children[1].children[1].children.length > 20);
  search.value = 'сердце';
  context.render();
  assert.deepEqual(results.children.map((item) => item.dataset.emojiSection), ['hearts']);
  assert.match(css, /\.emoji-sections \{ display: block; overscroll-behavior: contain; \}/);
  assert.match(css, /\.media-picker \{ overflow: hidden; \}/);
});

test('mobile emoji picker scrolls its emoji list beyond the first row', async () => {
  const executablePath = resolveAuditBrowser();
  assert.ok(executablePath, 'A Chromium browser is required for the mobile picker layout audit.');
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const options = '<button class="emoji-option">😀</button>'.repeat(96);
    await page.setContent(`<style>${css}</style><style>html,body,.chat-panel{height:100%;margin:0}</style>
      <div class="chat-panel"><section class="media-picker">
      <header class="media-picker-tabs"><button>Эмодзи</button><button>GIF</button><button>Стикеры</button><button>Избранное</button></header>
      <label class="media-search"><input placeholder="Найти эмодзи"></label>
      <nav class="emoji-categories"><button>😀</button><button>❤️</button></nav>
      <div class="media-results emoji-sections"><section class="emoji-section"><h3 class="emoji-section-title">Эмоции</h3>
      <div class="emoji-grid">${options}</div></section></div></section></div>`);
    const before = await page.locator('.media-results').evaluate((element) => ({
      height: element.clientHeight, total: element.scrollHeight, top: element.scrollTop,
    }));
    assert.ok(before.height > 100 && before.total > before.height, JSON.stringify(before));
    await page.locator('.media-results').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const after = await page.locator('.media-results').evaluate((element) => element.scrollTop);
    assert.ok(after > 100, `Emoji rows must scroll on a phone, got ${after}px`);
  } finally { await browser.close(); }
});

test('jumping to a Takt pack starts all selected tiles without loading unrelated artwork', () => {
  const tiles = Array.from({length:12}, () => ({loading:'lazy'}));
  const other = {loading:'lazy'};
  const section = (id, images) => ({
    dataset:{emojiSection:id}, getBoundingClientRect:()=>({top:200}),
    querySelectorAll: selector => selector === 'img.takt-emoji' ? images : [],
  });
  const mediaResults = {scrollTop:0, getBoundingClientRect:()=>({top:10}),
    querySelectorAll:()=>[section('pixel',[other]),section('ghost',tiles)]};
  const context = vm.createContext({mediaResults, mediaSearch:{value:''}, mediaSearchTimer:0,
    emojiGroup:'pixel', syncCategorySelection() {}});
  vm.runInContext(source.slice(source.indexOf('  const handleMediaPickerClick ='),source.indexOf('  const handleMediaPickerKey ='))+
    'globalThis.click=handleMediaPickerClick;',context);
  context.click({target:{closest: selector=>selector==='[data-emoji-group]' ? {dataset:{emojiGroup:'ghost'}} : null}});
  assert.equal(mediaResults.scrollTop,190);
  assert.ok(tiles.every(image=>image.loading==='eager'));
  assert.equal(other.loading,'lazy');
});
