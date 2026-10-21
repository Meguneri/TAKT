import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const start = source.indexOf("  messageArea.addEventListener('dblclick', (event) => {");
const end = source.indexOf('  const resizeInlineMessageEditor =', start);
assert.ok(start > 0 && end > start, 'quick-heart handler must exist');

test('desktop double-click adds one heart while preserving text, controls, media and mobile gestures', () => {
  let handler;
  let mobile = false;
  const calls = [];
  const message = { id: 42, kind: 'text', reactions: [] };
  const row = {
    dataset: { messageId: '42' },
    matches: () => false,
  };
  const area = {
    addEventListener: (name, listener) => { if (name === 'dblclick') handler = listener; },
    contains: (element) => element === row,
  };
  const context = vm.createContext({
    messageArea: area,
    mobileLayoutPreference: { get matches() { return mobile; } },
    messagesById: new Map([['42', message]]),
    toggleReaction: (id, emoji) => { calls.push({ id, emoji }); },
  });
  vm.runInContext(source.slice(start, end), context);
  assert.equal(typeof handler, 'function');
  const event = (control = false, bubble = true) => ({
    button: 0,
    target: { closest: (selector) => {
      if (selector === '.message-row[data-message-id]') return row;
      if (selector === '.message-bubble') return bubble ? {} : null;
      return control ? {} : null;
    } },
  });

  handler(event());
  assert.deepEqual(calls, [{ id: 42, emoji: '❤️' }]);
  message.reactions = [{ emoji: '❤️', mine: true, count: 1 }];
  handler(event());
  assert.equal(calls.length, 1, 'a second double-click must not remove the existing heart');
  message.reactions = [];
  handler(event()); // Selecting a word in the bubble still adds the heart.
  assert.equal(calls.length, 2);
  handler(event(true));
  handler(event(false, false));
  mobile = true; handler(event()); mobile = false;
  message.pending = true; handler(event()); delete message.pending;
  assert.equal(calls.length, 2);
});

test('mobile double tap hearts immediately and cancels the single-tap menu', () => {
  const timers = new Map();
  const calls = [];
  let nextTimer = 0;
  let selected = false;
  const row = { dataset: { messageId: '42' }, matches: () => false };
  const bubble = { closest: () => row };
  const message = { id: 42, kind: 'text', reactions: [] };
  const context = vm.createContext({
    pendingMobileMessageTap: null,
    mobileLayoutPreference: { matches: true },
    messagePointerGesture: null,
    activeChatId: 7,
    messageArea: { contains: (candidate) => candidate === row },
    messagesById: new Map([['42', message]]),
    hasSelectedTextWithin: () => selected,
    clearMobileMessageSelection: () => { selected = false; },
    toggleReaction: (id, emoji) => { calls.push({ id, emoji }); },
    openMessageMenu: (...args) => { calls.push({ menu: args[0] }); },
    pressMobileMessage() {}, clearMobileMessagePress() {},
    window: {
      setTimeout: (callback) => { const id = ++nextTimer; timers.set(id, callback); return id; },
      clearTimeout: (id) => timers.delete(id),
    },
    Math, Date,
  });
  vm.runInContext(`function cancelPendingMobileMessageTap() {
    if (pendingMobileMessageTap) window.clearTimeout(pendingMobileMessageTap.timer);
    pendingMobileMessageTap = null;
  }`, context);
  const tapStart = source.indexOf("    const tappedMessage = event.target.closest('.message-bubble-stack')");
  const tapEnd = source.indexOf('    const reportAction =', tapStart);
  assert.ok(tapStart > 0 && tapEnd > tapStart);
  vm.runInContext(`function tap(event) { ${source.slice(tapStart, tapEnd)} }`, context);
  const touch = (x = 20, control = false) => ({
    clientX: x, clientY: 20,
    target: { closest: (selector) => selector === '.message-bubble-stack' ? bubble
      : selector.startsWith('button,') && control ? {} : null },
    preventDefault() {}, stopPropagation() {},
  });

  context.tap(touch());
  assert.equal(timers.size, 1);
  selected = true; // WebView may select a word between the two taps.
  context.tap(touch());
  assert.equal(timers.size, 0);
  assert.deepEqual(calls, [{ id: 42, emoji: '❤️' }]);
  assert.equal(selected, false);

  context.tap(touch());
  assert.equal(timers.size, 1);
  const callback = [...timers.values()][0];
  callback();
  assert.equal(calls.at(-1).menu, row, 'a single tap still opens message actions');
  assert.equal(timers.size, 1); // The fake clock retains executed callbacks until cleared.
  context.tap(touch(20, true));
  assert.equal(calls.filter((item) => item.emoji).length, 1, 'controls never react');
  context.tap({ ...touch(), target: { closest: () => null } });
  assert.equal(calls.filter((item) => item.emoji).length, 1, 'chat cards and empty space do not enter the tap gesture');
});
