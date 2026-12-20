import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = name => readFileSync(new URL(`../static/js/${name}.js`, import.meta.url), 'utf8');
const boot = script('boot');
test('untranspiled Flask and native scripts avoid post-ES2020 logical assignments', () => {
  const incompatible = [];
  for (const dir of ['static/js', 'native-shell']) {
    const root = new URL(`../${dir}/`, import.meta.url);
    for (const file of readdirSync(root).filter(name => name.endsWith('.js'))) {
      if (/(?:\|\||&&|\?\?)=/.test(readFileSync(new URL(file, root), 'utf8'))) incompatible.push(file);
    }
  }
  assert.deepEqual(incompatible, []);
});
const makeWindow = () => {
  const saved = new Map();
  const context = vm.createContext({
    navigator: {userAgent: 'Android'},
    document: {documentElement: {dataset: {appShell: 'native'}}, addEventListener() {}},
    localStorage: {getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value)},
    setTimeout() {}, URL,
  });
  vm.runInContext('globalThis.window = globalThis', context);
  return context;
};

test('the first script prepares device and message IDs without overriding native WebView APIs', () => {
  const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
  assert.match(html.match(/<script\b[^>]+>/)[0], /js\/boot\.js/);
  const context = makeWindow();
  const native = () => 'native';
  context.crypto = {randomUUID: native};
  const originalAt = vm.runInContext('Array.prototype.at', context);
  vm.runInContext(boot, context);
  assert.equal(context.crypto.randomUUID, native);
  assert.equal(vm.runInContext('Array.prototype.at', context), originalAt);
});

test('a fresh Android device retains its ID with getRandomValues alone', () => {
  const context = makeWindow();
  let draws = 0;
  context.crypto = {getRandomValues(bytes) {
    assert.equal(bytes.length, 16);
    for (let i = 0; i < bytes.length; i++) bytes[i] = draws + i;
    draws++;
    return bytes;
  }};
  vm.runInContext('delete String.prototype.replaceAll; Math.random = () => { throw Error("weak randomness"); };', context);
  vm.runInContext(boot + script('client-platform'), context);
  const first = context.TaktClientPlatform();
  assert.equal(first.deviceId, '000102030405460788090a0b0c0d0e0f');
  assert.equal(first.packagedAndroid, true);
  assert.equal(context.TaktClientPlatform().deviceId, first.deviceId);
  assert.equal(context.crypto.randomUUID(), '01020304-0506-4708-890a-0b0c0d0e0f10');
  assert.equal(draws, 2);
});

test('history, links and pending settings work without native at or hasOwn', () => {
  const context = makeWindow();
  vm.runInContext('delete Array.prototype.at; delete String.prototype.at; delete Object.hasOwn;', context);
  vm.runInContext(boot + script('message-links'), context);
  assert.equal(vm.runInContext('[1, 2].at(-1)', context), 2);
  assert.equal(vm.runInContext('[].at(-1)', context), undefined);
  assert.equal(vm.runInContext('Object.keys(Array.prototype).includes("at")', context), false);
  const [link] = context.TaktMessageLinks({}).extractMessageLinks('Сайт https://example.org/a.');
  assert.equal(link.href, 'https://example.org/a');
  assert.equal(vm.runInContext("Object.hasOwn({expected_updated_at: null}, 'expected_updated_at')", context), true);
  assert.equal(vm.runInContext("Object.hasOwn({}, 'constructor')", context), false);
});

test('old WebViews can replace and clear children, including fragments and reused nodes', () => {
  const context = makeWindow();
  vm.runInContext(`
    class Element {
      constructor() { this.children = []; this.ownerDocument = document; }
      set textContent(value) { this.children = []; }
      append(...nodes) {
        for (const node of nodes) this.children.push(...(node instanceof DocumentFragment ? node.children : [node]));
      }
    }
    class DocumentFragment extends Element {}
    document.createDocumentFragment = () => new DocumentFragment();
  ` + boot + `
    const container = new Element(), icon = new Element(), fragment = new DocumentFragment();
    container.append(icon, 'old');
    fragment.append('new');
    container.replaceChildren('title', icon, fragment);
  `, context);
  assert.equal(vm.runInContext("container.children.join(':')", context), 'title:[object Object]:new');
  assert.equal(vm.runInContext('container.children[1] === icon', context), true);
  assert.equal(vm.runInContext('container.replaceChildren(); container.children.length', context), 0);
});

test('display-only cache stays isolated and available without structuredClone', async () => {
  const context = makeWindow();
  vm.runInContext(script('startup-cache'), context);
  let persisted;
  const cache = context.TaktStartupCache.create({
    storage: context.localStorage, write: async (_, data) => { persisted = data; }, read: async () => persisted,
  });
  await cache.save({current_user: {id: 7}, chats: [{id: 8}], drafts: [{body: 'offline'}], csrf_token: 'secret'});
  const restored = await cache.load();
  assert.equal(restored?.chats[0].id, 8);
  assert.equal(restored.csrf_token, undefined);
  restored.drafts[0].body = 'new text';
  assert.equal((await cache.load()).drafts[0].body, 'offline');
});

test('the separate spelling worker normalizes apostrophes without String.replaceAll', async () => {
  let reply;
  const self = {location: {href: 'https://example.test/spelling-worker.js'}, postMessage: value => { reply = value; }};
  const fetch = async () => ({ok: true, arrayBuffer: async () => {
    const bytes = readFileSync(new URL('../static/data/spelling/en.bin', import.meta.url));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }});
  vm.runInNewContext('delete String.prototype.replaceAll;\n' + script('spelling-worker'), {self, URL, fetch});
  await self.onmessage({data: {id: 9, text: 'don’t helo'}});
  assert.equal(reply.unavailable, undefined);
  assert.deepEqual(Array.from(reply.ranges, mark => [mark.start, mark.end]), [[6, 10]]);
});

test('video controls preserve focused actions without the focus-visible selector', () => {
  const context = makeWindow();
  context.matchMedia = () => ({matches: true});
  context.CSS = {supports: () => false};
  context.clearTimeout = () => {};
  context.setTimeout = () => assert.fail('focused controls must stay visible');
  vm.runInContext(script('video-playback'), context);
  const {createViewerVideoControls} = context.TaktVideoPlayback({tr: text => text});
  let transferred = false;
  const button = {setAttribute() {}, focus() { transferred = true; }};
  const querySelector = selector => {
    assert.notEqual(selector, ':focus-visible');
    return button;
  };
  const classList = {contains: () => false, remove() {}, toggle() {}};
  const controls = createViewerVideoControls({
    viewer: {open: true, classList}, stage: {classList}, speed: {}, video: {paused: false, buffered: {length: 0}},
    panel: {querySelector, dataset: {}}, centerButton: {classList, querySelector, matches: querySelector, setAttribute() {}},
    progress: {style: {setProperty() {}}, setAttribute() {}},
  });
  controls.sync();
  controls.show();
  assert.equal(transferred, true);
});

test('custom themes keep muted and faint labels in WebViews without CSS color-mix', () => {
  for (const [background, muted, faint] of [
    ['#000000', 'rgb(184,180,184)', 'rgb(148,145,148)'],
    ['#ffffff', 'rgb(69,69,75)', 'rgb(92,92,98)'],
  ]) {
    const context = makeWindow(), values = new Map();
    context.CSS = {supports: () => false};
    context.document.readyState = 'loading';
    context.document.documentElement.style = {
      getPropertyValue: key => values.get(key), setProperty: (key, value) => values.set(key, value),
      removeProperty: key => values.delete(key),
    };
    const theme = {id: 'local', name: 'Local', background, accent: '#aabbcc'};
    context.localStorage.setItem('takt.custom-appearance.v1', JSON.stringify({themes: [theme], theme: theme.id}));
    vm.runInContext(script('custom-appearance'), context);
    assert.equal(values.get('--muted'), muted);
    assert.equal(values.get('--faint'), faint);
    assert.equal(context.document.documentElement.dataset.customLight, background === '#ffffff' ? 'true' : undefined);
    context.document.dispatchEvent = () => {};
    context.Event = Event;
    context.TaktCustomAppearance.clearTheme();
    assert.equal(context.document.documentElement.dataset.customLight, undefined);
    assert.equal(values.has('--faint'), false);
  }
});
