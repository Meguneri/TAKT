import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

function harness() {
  const elements = new Map();
  const element = (key) => {
    if (!elements.has(key)) elements.set(key, { open: false, children: [], listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      replaceChildren() { this.children = []; }, append(child) { this.children.push(child); },
      removeAttribute(name) { delete this[name]; }, get childElementCount() { return this.children.length; } });
    return elements.get(key);
  };
  const context = vm.createContext({ URL, app: { querySelector: element }, window: { location: { origin: 'https://takt.example' } },
    make: (tag) => ({ tag }), tr: (ru) => ru, openAppDialog: (dialog) => { dialog.open = true; } });
  vm.runInContext(`${section('  const safeMessageUrl =', '  const extractMessageLinks =')}
    ${section('  const youtubeVideoId =', '  const messageBodyElement =')}
    globalThis.api = { handleYoutubeMessageLink, youtubeEmbedUrl };`, context);
  const click = (href, options = {}, attributes = []) => {
    const event = { button: 0, defaultPrevented: false, target: { closest: () => ({ href, hasAttribute: (name) => attributes.includes(name) }) },
      preventDefault() { this.defaultPrevented = true; }, ...options };
    context.api.handleYoutubeMessageLink(event);
    return event;
  };
  return { context, element: (name) => element(`[data-youtube-${name}]`), click };
}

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
