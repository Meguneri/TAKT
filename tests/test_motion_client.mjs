import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('  const motionValue ='), source.indexOf('  const { readConversationViewport,'));

function harness({ reduced = false, mobile = false, initializing = false, hidden = false } = {}) {
  const played = [];
  const node = (top = 0, height = 50) => ({
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ top, bottom: top + height, height }),
    animate(keyframes, options) {
      const handlers = {};
      const animation = { cancelled: false, addEventListener: (name, fn) => { handlers[name] = fn; },
        cancel() { this.cancelled = true; handlers.cancel?.(); }, finish: () => handlers.finish?.() };
      played.push({ target: this, keyframes, options, animation });
      return animation;
    },
  });
  const list = node(0, 400), messageArea = node(), header = node();
  list.children = Array.from({ length: 100 }, (_, i) => node(i * 50));
  const context = vm.createContext({ document: { hidden, documentElement: {} }, app: { classList: { contains: () => initializing }, querySelector: () => header },
    motionPreference: { matches: reduced }, mobileLayoutPreference: { matches: mobile }, activeAnimations: new WeakMap(),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), list, messageArea });
  vm.runInContext(section + 'globalThis.api = { playMotion, animateCollection, animateConversation, animateMessage, animateMessages };', context);
  return { ...context.api, context, played, list, messageArea, node };
}

test('navigation animates at most six visible cards with a short bounded stagger', () => {
  const h = harness(); h.animateCollection();
  assert.equal(h.played.length, 6);
  assert.deepEqual(h.played.map(item => item.options.delay), [0, 22, 44, 66, 88, 110]);
  assert.ok(h.played.every(item => item.options.duration + item.options.delay <= 400));
  assert.equal(h.list.children.length, 100);
  h.played.length = 0;
  h.list.getBoundingClientRect = () => ({ top: 100, bottom: 200 });
  h.animateCollection();
  assert.deepEqual(h.played.map(item => item.target), h.list.children.slice(2, 4));
});

test('reduced motion, initialization and background tabs do not animate content', () => {
  for (const options of [{ reduced: true }, { initializing: true }, { hidden: true }]) {
    const h = harness(options);
    h.animateCollection(); h.animateMessage(h.node()); h.animateConversation();
    assert.equal(h.played.length, 0);
  }
});

test('repeated motion cancels the previous animation without retaining finished effects', () => {
  const h = harness(), row = h.node();
  h.animateMessage(row); h.animateMessage(row);
  assert.equal(h.played[0].animation.cancelled, true);
  assert.equal(h.context.activeAnimations.get(row), h.played[1].animation);
  h.played[0].animation.finish();
  assert.equal(h.context.activeAnimations.get(row), h.played[1].animation);
  h.played[1].animation.finish();
  assert.equal(h.context.activeAnimations.has(row), false);
  assert.equal(h.played[1].options.fill, undefined);
});

test('desktop conversation entry leaves mobile panel and reply swipes in control', () => {
  const desktop = harness(); desktop.animateConversation();
  assert.equal(desktop.played.length, 2);
  assert.equal(desktop.played[0].target, desktop.messageArea);
  const mobile = harness({ mobile: true }); mobile.animateConversation();
  assert.equal(mobile.played.length, 0);
});

test('absence of Web Animations leaves functional content available', () => {
  const h = harness();
  assert.equal(h.playMotion({}, []), null);
  assert.equal(h.playMotion(null, []), null);
});

test('history arrival animates visible new messages after all geometry reads, retaining every row', () => {
  const h = harness();
  const rows = Array.from({ length: 72 }, (_, i) => h.node((i - 2) * 30, 30));
  h.messageArea.getBoundingClientRect = () => ({ top: 0, bottom: 120 });
  let reads = 0;
  for (const row of rows) {
    const measure = row.getBoundingClientRect;
    row.getBoundingClientRect = () => { reads++; assert.equal(h.played.length, 0, 'Layout was read after animation writes.'); return measure(); };
  }
  h.animateMessages(rows);
  assert.equal(reads, 72);
  assert.deepEqual(h.played.map(item => item.target), rows.slice(2, 6));
  assert.equal(rows.length, 72);
  assert.ok(h.played.every(item => item.options.duration === 240));
});
