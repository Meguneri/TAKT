import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const linksSource = readFileSync(new URL('../static/js/message-links.js', import.meta.url), 'utf8');
const inlineSource = readFileSync(new URL('../static/js/inline-video.js', import.meta.url), 'utf8');
const previewsSource = readFileSync(new URL('../static/js/link-previews.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

function harness(saved = null, storageFails = false, mobile = false, native = false, android = false) {
  const storage = new Map(saved ? [['takt-youtube-opening', saved]] : []);
  const opened = [];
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
  const context = vm.createContext({ URL, app: { querySelector: element }, document: { body, documentElement: { dataset: native ? { appShell: 'native' } : {} }, fullscreenElement: null, addEventListener() {} }, mobileLayoutPreference: { matches: mobile }, nativeShellDetected: native, packagedAndroid: native && android, showToast() {}, window: { location: { origin: native ? 'http://tauri.localhost' : 'https://takt.example' }, setTimeout, __TAURI__: { core: { invoke: async (command, args) => opened.push({command, args}) } } },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => { if (storageFails) throw Error('quota'); storage.set(key, value); } },
    waitForClientOperation: promise => promise,
    make: (tag) => ({ tag }), tr: (ru) => ru, openAppDialog: (dialog) => { dialog.open = true; } });
  vm.runInContext(`${linksSource}
    ${inlineSource}
    const links = window.TaktMessageLinks(globalThis);
    const { safeMessageUrl, youtubeVideoId, youtubeEmbedUrl } = links;
    const { playYoutubeCard, stopInlinePlayback } = window.TaktInlineVideo({ ...globalThis, ...links });
    ${section('  const youtubeDialog =', '  const { playYoutubeCard, stopInlinePlayback')}
    ${section('  const handleYoutubeMessageLink =', '  const messageBodyElement =')}
    globalThis.api = { handleYoutubeMessageLink, youtubeEmbedUrl };`, context);
  const click = (href, options = {}, attributes = [], title = false) => {
    const link = { href, hasAttribute: (name) => attributes.includes(name) };
    const event = { button: 0, defaultPrevented: false, target: { closest: (selector) => selector === '.youtube-preview-title' ? (title ? {} : null) : link },
      preventDefault() { this.defaultPrevented = true; }, ...options };
    context.api.handleYoutubeMessageLink(event);
    return event;
  };
  return { context, storage, opened, body, element: (name) => element(`[data-youtube-${name}]`), click };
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

test('YouTube choice does not load the player until requested and close releases it', () => {
  const { click, element } = harness();
  assert.equal(click('https://youtu.be/M7lc1UVf-VE?t=1m30s').defaultPrevented, true);
  assert.equal(element('dialog').open, true);
  assert.equal(element('player').childElementCount, 0);
  assert.equal(element('external').href, 'https://youtu.be/M7lc1UVf-VE?t=1m30s');
  element('play').listeners.click(); element('play').listeners.click();
  assert.equal(element('player').childElementCount, 1);
  const frame = element('player').children[0];
  assert.equal(new URL(frame.src).searchParams.get('start'), '90');
  assert.equal(new URL(frame.src).searchParams.get('origin'), 'https://takt.example');
  assert.equal(frame.referrerPolicy, 'strict-origin');
  element('dialog').open = false; element('dialog').listeners.close();
  assert.equal(element('player').childElementCount, 0);
  element('play').listeners.click();
  assert.equal(element('player').childElementCount, 0);
});

test('phone YouTube playback uses the application fullscreen surface and its button can collapse it', async () => {
  const h = harness(null, false, true);
  h.click('https://youtube.com/shorts/M7lc1UVf-VE');
  h.element('play').listeners.click();
  assert.equal(h.element('dialog').classList.contains('is-app-fullscreen'), true);
  assert.equal(h.body.classList.contains('youtube-app-fullscreen-open'), true);
  assert.equal(h.element('fullscreen').textContent, 'Свернуть');
  await h.element('fullscreen').listeners.click();
  assert.equal(h.element('dialog').classList.contains('is-app-fullscreen'), false);
  assert.equal(h.body.classList.contains('youtube-app-fullscreen-open'), false);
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

test('native preview title opens externally while its desktop thumbnail keeps inline playback', async () => {
  const h = harness(null, false, false, true);
  h.click('https://youtube.com/watch?v=M7lc1UVf-VE', {}, [], true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.opened.length, 1);
  assert.equal(h.element('dialog').open, false);
  h.click('https://youtube.com/watch?v=M7lc1UVf-VE');
  assert.equal(h.element('dialog').open, true);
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

test('replacing a video destroys the previous iframe and keyboard activation opens choice', () => {
  const { click, element } = harness();
  click('https://youtube.com/shorts/M7lc1UVf-VE', { button: undefined });
  element('play').listeners.click();
  assert.equal(element('player').childElementCount, 1);
  click('https://m.youtube.com/live/abcdefghijk');
  assert.equal(element('player').childElementCount, 0);
  element('play').listeners.click();
  assert.equal(new URL(element('player').children[0].src).pathname, '/embed/abcdefghijk');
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


test('remembered inline choice survives a fresh client; settings can restore asking', () => {
  const h = harness();
  h.click('https://youtu.be/M7lc1UVf-VE');
  h.element('remember').checked = true;
  h.element('play').listeners.click();
  assert.equal(h.storage.get('takt-youtube-opening'), 'inline');
  const restored = harness(h.storage.get('takt-youtube-opening'));
  restored.click('https://youtu.be/M7lc1UVf-VE');
  assert.equal(restored.element('player').childElementCount, 1);
  restored.element('setting').value = 'ask';
  restored.element('setting').listeners.change();
  restored.click('https://youtu.be/abcdefghijk');
  assert.equal(restored.element('player').childElementCount, 0);
});

test('external preference leaves navigation to the normal browser/native handler', () => {
  const h = harness('external');
  assert.equal(h.click('https://youtu.be/M7lc1UVf-VE').defaultPrevented, false);
  assert.equal(h.element('dialog').open, false);
});

test('dialog external action invokes native opener once and remembers choice', async () => {
  const h = harness();
  h.click('https://youtu.be/M7lc1UVf-VE');
  h.element('remember').checked = true;
  let prevented = false;
  h.element('external').listeners.click({currentTarget: h.element('external'), preventDefault() { prevented = true; }});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prevented, true);
  assert.equal(h.opened.length, 1);
  assert.equal(h.opened[0].command, 'open_external_url');
  assert.equal(h.opened[0].args.url, 'https://youtu.be/M7lc1UVf-VE');
  assert.equal(h.storage.get('takt-youtube-opening'), 'external');
});

test('storage denial does not block playback or falsely retain preference', () => {
  const h = harness(null, true);
  h.click('https://youtu.be/M7lc1UVf-VE');
  h.element('remember').checked = true;
  h.element('play').listeners.click();
  assert.equal(h.element('player').childElementCount, 1);
  assert.match(h.element('hint').textContent, /Не удалось запомнить/);
  assert.equal(h.storage.size, 0);
});

test('native opener failure is visible inside the modal', async () => {
  const h = harness();
  h.context.window.__TAURI__.core.invoke = async () => { throw Error('unknown command'); };
  h.click('https://youtu.be/M7lc1UVf-VE');
  h.element('external').listeners.click({currentTarget: h.element('external'), preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(h.element('hint').textContent, /0.8.6/);
});
