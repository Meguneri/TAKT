import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger-motion.js', import.meta.url), 'utf8');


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
    window: {}, motionPreference: { matches: reduced }, mobileLayoutPreference: { matches: mobile }, activeAnimations: new WeakMap(),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), list, messageArea });
  vm.runInContext(source + 'globalThis.api = window.TaktMessengerMotion(globalThis);', context);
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
  h.played[0].animation.finish();
  h.cancelMotion(row);
  assert.equal(h.played[1].animation.cancelled, true);
  h.animateMessage(row);
  h.played[2].animation.finish();
  h.cancelMotion(row);
  assert.equal(h.played[2].animation.cancelled, false);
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
  assert.equal(h.animateMessage({}), null);
});

test('local send is visible immediately and settles at the sending edge on both layouts', () => {
  for (const mobile of [false, true]) {
    const h = harness({ mobile });
    const row = h.node();
    row.getBoundingClientRect = () => assert.fail('A send must not measure the new row.');
    h.animateMessage(row);
    assert.equal(h.played.length, 1);
    const { target, keyframes: [from, to], options } = h.played[0];
    assert.equal(target, row);
    if (!mobile) {
      assert.equal(from.opacity, .8);
      assert.equal(to.opacity, 1);
      assert.equal(from.overflow, 'clip');
      assert.equal(to.overflow, 'clip');
      assert.equal(from.transform, undefined);
      assert.equal(options.duration, 210);
      assert.equal(options.delay ?? 0, 0);
      continue;
    }
    assert.equal(from.opacity, .65);
    assert.equal(from.transform, 'translateY(7px) scale(.97)');
    assert.equal(from.transformOrigin, mobile ? 'right center' : 'left center');
    assert.equal(to.transformOrigin, from.transformOrigin);
    assert.equal(to.opacity, 1);
    assert.equal(to.transform, 'translateY(0) scale(1)');
    assert.equal(options.duration, 210);
    assert.equal(options.easing, 'ease-out');
    assert.equal(options.delay ?? 0, 0);
  }
});

test('history arrival animates visible new messages after all geometry reads, retaining every row', () => {
  const h = harness();
  const rows = Array.from({ length: 72 }, (_, i) => h.node((i - 2) * 30, 30));
  rows[3].classList.contains = name => name === 'incoming';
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
  assert.ok(h.played.every(item => item.keyframes[0].opacity === 0));
  assert.match(h.played[0].keyframes[0].transform, /translateX\(3px\)/);
  assert.match(h.played[1].keyframes[0].transform, /translateX\(-3px\)/);
});

test('desktop entrance keeps the conversation backdrop at full opacity', () => {
  const h = harness();
  h.animateConversation();
  assert.ok(h.played[0].keyframes.every(frame => (frame.opacity ?? 1) === 1));
});

test('desktop send moves the visible history and new content together from the pre-send position', () => {
  const h = harness();
  const {messageArea} = h;
  const attach = (top, height) => {
    const content = h.node(top, height);
    const row = Object.assign(h.node(top, height), {
      matches: s => s.includes('.message-row'), children: [content], lastElementChild: content,
      previousElementSibling: messageArea.lastElementChild, parentElement: messageArea,
    });
    messageArea.lastElementChild = row;
    return row;
  };
  messageArea.getBoundingClientRect = () => ({top:0,bottom:450,height:450});
  const old = attach(-200,50), visible = attach(300,70), anchor = attach(370,60);
  const settle = h.captureSendMotion();
  // 110px for the new row, minus 48px reclaimed from the composer.
  anchor.lastElementChild.getBoundingClientRect = () => ({top:308,bottom:368,height:60});
  const next = attach(368,110);
  settle();
  const shifts = h.played.filter(p => p.keyframes[0].transform === 'translateY(62px)');
  assert.deepEqual(new Set(shifts.map(p=>p.target)), new Set([visible.lastElementChild,anchor.lastElementChild,next.lastElementChild]));
  assert.ok(!h.played.some(p => p.target === old.lastElementChild));
  assert.ok(shifts.every(p=>p.options.duration <= 240 && p.keyframes.at(-1).transform === 'translateY(0)'));
});

test('no history measurement for reduced motion, hidden views, or mobile sends', () => {
  for (const flags of [{reduced:true},{hidden:true},{mobile:true},{initializing:true}]) {
    const h = harness(flags);
    h.messageArea.getBoundingClientRect = () => assert.fail('Unexpected layout read');
    assert.equal(h.captureSendMotion(), undefined);
  }
});
