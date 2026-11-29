import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const linksSource = readFileSync(new URL('../static/js/message-links.js', import.meta.url), 'utf8');
const linkInteractionsSource = readFileSync(new URL('../static/js/message-link-interactions.js', import.meta.url), 'utf8');
const inlineSource = readFileSync(new URL('../static/js/inline-video.js', import.meta.url), 'utf8');
const previewsSource = readFileSync(new URL('../static/js/link-previews.js', import.meta.url), 'utf8');

function harness(saved = null, storageFails = false, mobile = false, native = false, android = false) {
  const storage = new Map(saved ? [['takt-youtube-opening', saved]] : []);
  const opened = [];
  const notices = [];
  const elements = new Map();
  const element = (key) => {
    if (!elements.has(key)) {
      const classes = new Set();
      elements.set(key, { open: false, children: [], listeners: {}, classList: { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)), contains: name => classes.has(name), toggle(name, force) { const active = force === undefined ? !classes.has(name) : Boolean(force); if (active) classes.add(name); else classes.delete(name); return active; } },
      addEventListener(name, callback) { this.listeners[name] = callback; },
      replaceChildren() { this.children = []; }, append(child) { this.children.push(child); },
      setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; }, querySelector(selector) { return selector === 'iframe' ? this.children.find(child => child.tag === 'iframe') || null : null; }, get childElementCount() { return this.children.length; } });
    }
    return elements.get(key);
  };
  const body = element('body');
  const context = vm.createContext({ URL, app: { querySelector: element }, document: { body, documentElement: { dataset: native ? { appShell: 'native' } : {} }, fullscreenElement: null, addEventListener() {} }, mobileLayoutPreference: { matches: mobile }, nativeShellDetected: native, packagedAndroid: native && android, showToast: (message) => notices.push(message), window: { location: { origin: native ? 'http://tauri.localhost' : 'https://takt.example' }, setTimeout, __TAURI__: { core: { invoke: async (command, args) => opened.push({command, args}) } } },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => { if (storageFails) throw Error('quota'); storage.set(key, value); } },
    waitForClientOperation: promise => promise,
    make: (tag) => ({ tag }), tr: (ru) => ru, openAppDialog: (dialog) => { dialog.open = true; } });
  vm.runInContext(`${linksSource}
    ${inlineSource}
    const links = window.TaktMessageLinks(globalThis);
    const { safeMessageUrl, youtubeVideoId, youtubeEmbedUrl } = links;
    const { playYoutubeCard, stopInlinePlayback } = window.TaktInlineVideo({ ...globalThis, ...links });
    ${linkInteractionsSource}
    const handlers = [];
    window.TaktMessageLinkInteractions({
      ...globalThis, safeMessageUrl, youtubeVideoId,
      app: { addEventListener(type, callback) { if (type === 'click') handlers.push(callback); } },
    }).bindMessageLinks();
    globalThis.api = { handleYoutubeMessageLink: handlers[0], youtubeEmbedUrl };`, context);
  const click = (href, options = {}, attributes = [], title = false) => {
    const link = { href, hasAttribute: (name) => attributes.includes(name) };
    const event = { button: 0, defaultPrevented: false, target: { closest: (selector) => selector === '.youtube-preview-title' ? (title ? {} : null) : link },
      preventDefault() { this.defaultPrevented = true; }, ...options };
    context.api.handleYoutubeMessageLink(event);
    return event;
  };
  return { context, storage, opened, notices, body, element: (name) => element(`[data-youtube-${name}]`), click };
}

test('YouTube metadata shares pending requests, bounds the cache and retries failures', async () => {
  const requests = [];
  let finishFirst;
  const first = new Promise(resolve => { finishFirst = resolve; });
  const context = vm.createContext({ window: {}, requestJson: async url => {
    const id = url.split('/').at(-2);
    requests.push(id);
    if (id === 'first' && requests.length === 1) return first;
    if (id === 'retry' && requests.filter(value => value === id).length === 1) throw new Error('Offline');
    return { title: id };
  } });
  vm.runInContext(previewsSource + 'globalThis.title = window.TaktLinkPreviews(globalThis).youtubePreviewTitle;', context);
  const left = context.title('first'), right = context.title('first');
  assert.equal(left, right);
  assert.deepEqual(requests, ['first']);
  finishFirst({ title: ' Title   from YouTube ' });
  assert.equal(await left, 'Title from YouTube');
  for (let index = 0; index < 128; index++) await context.title(`video-${index}`);
  assert.equal(await context.title('video-127'), 'video-127');
  assert.equal(requests.filter(id => id === 'video-127').length, 1);
  assert.equal(await context.title('first'), 'first', 'The oldest completed title was evicted');
  assert.equal(await context.title('retry'), '');
  assert.equal(await context.title('retry'), 'retry');
});

test('native Android opens YouTube externally without creating an in-chat player', async () => {
  const h = harness('inline', false, true, true, true);
  const event = h.click('https://youtube.com/watch?v=M7lc1UVf-VE');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(event.defaultPrevented, true);
  assert.equal(h.element('dialog').open, false);
  assert.equal(h.element('player').childElementCount, 0);
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].command, 'open_external_url');
  assert.equal(h.opened[0].args.url, 'https://youtube.com/watch?v=M7lc1UVf-VE');
});

test('ordinary links, browser choice, downloads and modified clicks retain their behavior', () => {
  const { click, element } = harness();
  for (const href of ['https://example.com', 'https://youtube.com.evil.test/watch?v=M7lc1UVf-VE', 'https://user:pass@youtube.com/watch?v=M7lc1UVf-VE']) {
    assert.equal(click(href).defaultPrevented, false);
  }
  const href = 'https://youtube.com/watch?v=M7lc1UVf-VE';
  for (const options of [{ button: 1 }, { button: 2 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
    assert.equal(click(href, options).defaultPrevented, false);
  }
  for (const attribute of ['download', 'data-youtube-external']) assert.equal(click(href, {}, [attribute]).defaultPrevented, false);
  assert.equal(element('dialog').open, false);
});

test('embed copies only a validated video ID and numeric start time', () => {
  const { context } = harness();
  for (const [suffix, start] of [['?t=1h2m3s', '3723'], ['?start=45', '45'], ['#t=2m', '120'], ['?t=-1', null], ['?t=abc&origin=https://evil.test&autoplay=0', null]]) {
    const result = new URL(context.api.youtubeEmbedUrl(new URL(`https://youtu.be/M7lc1UVf-VE${suffix}`)));
    assert.equal(result.origin, 'https://www.youtube.com');
    assert.equal(result.searchParams.get('start'), start);
    assert.equal(result.searchParams.get('origin'), 'https://takt.example');
    assert.equal(result.searchParams.get('autoplay'), '1');
  }
});

test('native YouTube playback uses the trusted HTTPS embed document while browser playback stays direct', () => {
  const browser = harness();
  const native = harness(null, false, false, true);
  const source = new URL('https://youtu.be/M7lc1UVf-VE?t=45');

  const browserEmbed = new URL(browser.context.api.youtubeEmbedUrl(source));
  assert.equal(browserEmbed.origin, 'https://www.youtube.com');
  assert.equal(browserEmbed.pathname, '/embed/M7lc1UVf-VE');
  assert.equal(browserEmbed.searchParams.get('origin'), 'https://takt.example');

  const nativeEmbed = new URL(native.context.api.youtubeEmbedUrl(source));
  assert.equal(nativeEmbed.origin, 'https://151.243.181.177');
  assert.equal(nativeEmbed.pathname, '/embed/youtube/M7lc1UVf-VE');
  assert.equal(nativeEmbed.searchParams.get('start'), '45');
  assert.equal(nativeEmbed.searchParams.has('origin'), false);
});

test('Shorts, regular YouTube and external video files open directly across layouts', async () => {
  for (const href of ['https://youtube.com/shorts/M7lc1UVf-VE', 'https://youtu.be/M7lc1UVf-VE?t=45', 'https://example.com/video.mp4?token=1']) {
    assert.equal(harness('inline').click(href).defaultPrevented, false);
    for (const mobile of [false, true]) {
      const h = harness('inline', false, mobile, true, mobile);
      assert.equal(h.click(href).defaultPrevented, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.opened.length, 1);
      assert.equal(h.opened[0].command, 'open_external_url');
      assert.equal(h.opened[0].args.url, href);
    }
  }
});

test('a native opener failure reports an error without opening the old player', async () => {
  const h = harness(null, false, true, true, true);
  h.context.window.__TAURI__.core.invoke = async () => { throw new Error('no handler'); };
  assert.equal(h.click('https://youtube.com/shorts/M7lc1UVf-VE').defaultPrevented, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.notices, ['Не удалось открыть видео. Попробуйте снова.']);
  assert.equal(h.element('dialog').open, false);
});
