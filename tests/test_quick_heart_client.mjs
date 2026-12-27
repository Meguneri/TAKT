import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/message-shortcuts.js', import.meta.url), 'utf8');
const gesturesSource = readFileSync(new URL('../static/js/conversation-gestures.js', import.meta.url), 'utf8');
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
  const eventTarget = { addEventListener() {} };
  const context = vm.createContext({
    document: eventTarget, window: { ...eventTarget }, app: eventTarget,
    messageArea: area,
    mobileLayoutPreference: { get matches() { return mobile; } },
    messagesById: new Map([['42', message]]),
    toggleReaction: (id, emoji) => { calls.push({ id, emoji }); },
  });
  vm.runInContext(source + '\nwindow.TaktMessageShortcuts(globalThis).bindMessageShortcuts();', context);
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
  const row = { dataset: { messageId: '42' }, matches: () => false, classList: { add() {}, remove() {} } };
  const bubble = { closest: () => row };
  const message = { id: 42, kind: 'text', reactions: [] };
  const context = vm.createContext({
    mobileLayoutPreference: { matches: true },
    getChatId: () => 7,
    messageArea: { contains: (candidate) => candidate === row },
    messagesById: new Map([['42', message]]),
    hasSelectedTextWithin: () => selected,
    clearMobileMessageSelection: () => { selected = false; },
    toggleReaction: (id, emoji) => { calls.push({ id, emoji }); },
    openMessageMenu: (...args) => { calls.push({ menu: args[0] }); },
    window: {
      setTimeout: (callback) => { const id = ++nextTimer; timers.set(id, callback); return id; },
      clearTimeout: (id) => timers.delete(id),
    },
    Math, Date,
  });
  vm.runInContext(`${gesturesSource}
    ${source}
    const { allowsMobileMessageTap } = window.TaktConversationGestures(globalThis);
    globalThis.tap = window.TaktMessageShortcuts({ ...globalThis, allowsMobileMessageTap }).handleMessageTap;`, context);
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

test('keyboard reflow preserves a single tap while real scrolling still cancels the menu', () => {
  const timers = new Set(), listeners = {}, shown = [];
  const row = { matches: () => false, classList: { add() {}, remove() {} } };
  const target = { closest: selector => selector === '.message-bubble-stack' ? target
    : selector === '.message-row[data-message-id]' ? row : null };
  const events = { addEventListener() {} };
  let keyboard = true;
  const document = { ...events, documentElement: { hasAttribute: name => keyboard && name === 'data-composer-keyboard' } };
  const window = { ...events, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn) };
  vm.runInNewContext(source, {document,window});
  const shortcuts = window.TaktMessageShortcuts({
    messageArea: {
      contains: node => node === row,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    },
    app: events, mobileLayoutPreference: {matches:true}, getChatId: () => 1,
    hasSelectedTextWithin: () => false, allowsMobileMessageTap: () => true, openMessageMenu: node => shown.push(node),
  });
  shortcuts.bindMessageShortcuts();
  const emit = type => listeners[type].forEach(fn => fn({target}));
  const tap = () => {
    emit('pointerdown');
    keyboard = false;
    shortcuts.handleMessageTap({target,clientX:42,clientY:32,preventDefault() {},stopPropagation() {}});
    emit('scroll');
  };
  tap();
  assert.equal(timers.size, 1);
  for (const timer of timers) timer();
  timers.clear();
  assert.deepEqual(shown, [row]);
  tap();
  assert.equal(timers.size, 0);
  keyboard = true;
  tap();
  emit('wheel');
  assert.equal(timers.size, 0);
  keyboard = true;
  tap();
  shortcuts.cancelPendingMobileMessageTap(); // A swipe exceeded the movement threshold.
  assert.equal(timers.size, 0);
});
