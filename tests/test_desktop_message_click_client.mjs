import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/message-shortcuts.js', import.meta.url), 'utf8');

function harness() {
  const timers = new Map(), calls = [];
  const state = { chat: 7, selected: false, mounted: true, blocked: false };
  const surface = () => {
    const handlers = new Map();
    return {
      addEventListener(type, fn) { handlers.set(type, [...handlers.get(type) || [], fn]); },
      emit(type, event = {}) { for (const fn of handlers.get(type) || []) fn(event); },
    };
  };
  const document = surface(), app = surface(), messageArea = surface();
  const row = { dataset: { messageId: '42' }, matches: () => state.blocked };
  messageArea.contains = node => node === row && state.mounted;
  const target = { closest: selector => {
    if (selector === '.message-row[data-message-id]') return row;
    if (selector === '.message-bubble') return state.outside ? null : target;
    if (selector === '.message-bubble-stack') return target;
    return state.control && selector.includes(state.control) ? target : null;
  } };
  const window = { ...surface(), setTimeout(fn) { timers.set(fn, fn); return fn; }, clearTimeout: id => timers.delete(id) };
  vm.runInNewContext(source, { document, window });
  const { handleMessageTap, bindMessageShortcuts } = window.TaktMessageShortcuts({
    app, messageArea, mobileLayoutPreference: { matches: false }, getChatId: () => state.chat,
    messagesById: new Map([['42', { id: 42 }]]), hasSelectedTextWithin: () => state.selected,
    toggleReaction: (id, emoji) => calls.push([id, emoji]),
    openMessageMenu: (node, point) => calls.push([node.dataset.messageId, point.x, point.y]),
  });
  bindMessageShortcuts();
  const click = (options = {}) => {
    const event = { target, button: 0, detail: 1, clientX: 24, clientY: 68, ...options };
    app.emit('click', event);
    messageArea.emit('click', event);
    handleMessageTap(event);
    return event;
  };
  const settle = () => { for (const fn of timers.values()) fn(); timers.clear(); };
  return { window, document, messageArea, state, click, settle, calls };
}

test('desktop double click still selects text and reacts once without opening actions', () => {
  const h = harness();
  h.click();
  h.state.selected = true;
  const event = h.click({ detail: 2 });
  h.messageArea.emit('dblclick', event);
  h.settle();
  assert.deepEqual(h.calls, [[42, '❤️']]);
});

test('desktop controls, selected text, modified clicks and the surrounding chat stay outside the menu', () => {
  const h = harness();
  for (const control of ['button', 'a,', 'audio', 'video', '[data-open-media]', '[data-inline-message-editor]']) {
    h.state.control = control;
    h.click(); h.settle();
  }
  h.state.control = null;
  for (const option of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey', 'defaultPrevented']) {
    h.click({ [option]: true }); h.settle();
  }
  h.click({ button: 2 }); h.settle();
  for (const flag of ['selected', 'outside', 'blocked']) {
    h.state[flag] = true; h.click(); h.settle(); h.state[flag] = false;
  }
  assert.deepEqual(h.calls, []);
});

test('one desktop click opens actions at the cursor after allowing a second click', () => {
  const h = harness();
  h.click();
  assert.deepEqual(h.calls, []);
  h.settle();
  assert.deepEqual(h.calls, [['42', 24, 68]]);
});

test('a deferred desktop click cannot reopen a stale menu after another interaction', () => {
  for (const change of [
    h => h.messageArea.emit('scroll'), h => h.document.emit('pointerdown'), h => h.document.emit('keydown'),
    h => h.window.emit('blur'), h => h.window.emit('pagehide'), h => h.state.chat++,
    h => { h.state.selected = true; }, h => { h.state.mounted = false; }, h => { h.state.blocked = true; },
    h => { h.state.outside = true; h.click(); },
  ]) {
    const h = harness();
    h.click(); change(h); h.settle();
    assert.deepEqual(h.calls, [], change.toString());
  }
});
