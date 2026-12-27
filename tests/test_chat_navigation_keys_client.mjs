import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger-interactions.js', import.meta.url), 'utf8');
const keyboardModule = readFileSync(new URL('../static/js/messenger-keyboard.js', import.meta.url), 'utf8');
function node(tag, {chatId, classes = [], action, parent} = {}) {
  return {tagName: tag.toUpperCase(), dataset: {...(chatId ? {chatId: String(chatId)} : {}), ...(action ? {action} : {})},
    closest(selector) {
      for (let current = this; current; current = current.parent) {
        if (selector.split(',').some(part => {
          const rule = part.trim();
          if (rule === '[data-action]') return Boolean(current.dataset.action);
          if (!rule.endsWith('[data-chat-id]') || !current.dataset.chatId) return false;
          const prefix = rule.slice(0, -'[data-chat-id]'.length);
          return !prefix || (prefix.startsWith('.') ? current.classes.includes(prefix.slice(1)) : current.tagName === prefix.toUpperCase());
        })) return current;
      }
      return null;
    }, parent, classes};
}

function harness() {
  const navigated = [], handlers = new Map();
  const context = vm.createContext({
    window: {}, app: {addEventListener(type, callback) { handlers.set(type, callback); }},
    handleComposerAttachmentClick: () => false, handleMessageTap: () => false, handleAction() {}, handleMediaPickerClick() {},
    handleMediaPickerKey: () => false, navigateToChat: id => navigated.push(id), closeSearch() {},
  });
  vm.runInContext(source + 'window.TaktMessengerInteractions(globalThis).bindMessengerInteractions();', context);
  const event = (target, key, options = {}) => ({target, key, defaultPrevented: false, isComposing: false,
    preventDefault() {this.defaultPrevented = true;}, ...options});
  return {navigated, keydown: (target, key, options) => {const value = event(target, key, options); handlers.get('keydown')(value); return value;},
    click(target) { handlers.get('click')(event(target)); }};
}

test('space and newline in an inline message editor never activate its structural chat id', () => {
  const h = harness(), form = node('form', {chatId: 7}), input = node('textarea', {parent: form});
  for (const key of [' ', 'Enter']) assert.equal(h.keydown(input, key, {shiftKey: key === 'Enter'}).defaultPrevented, false);
  h.click(input); h.click(node('button', {parent: form}));
  assert.deepEqual(h.navigated, []);
});

test('Space and Enter still open focused inbox and conversation cards exactly once', () => {
  for (const kind of ['view-card', 'inbox-card']) for (const key of [' ', 'Enter']) {
    const h = harness(), card = node('article', {chatId: 7, classes: [kind]});
    assert.equal(h.keydown(card, key).defaultPrevented, true); assert.deepEqual(h.navigated, [7]);
    const clicked = harness(); clicked.click(node('strong', {parent: card})); assert.deepEqual(clicked.navigated, [7]);
  }
});

test('native chat buttons keep their browser keyboard activation and click navigation', () => {
  const h = harness(), button = node('button', {chatId: 7});
  for (const key of [' ', 'Enter']) assert.equal(h.keydown(button, key).defaultPrevented, false);
  assert.deepEqual(h.navigated, []); h.click(button); assert.deepEqual(h.navigated, [7]);
});

test('card keyboard navigation leaves nested controls, handled events and IME composition alone', () => {
  const h = harness(), card = node('article', {chatId: 7, classes: ['view-card']});
  const menu = node('button', {action: 'chat-card-menu', parent: card});
  h.keydown(menu, ' '); h.click(menu);
  assert.equal(h.keydown(node('input', {parent: card}), ' ').defaultPrevented, false);
  h.keydown(card, 'Enter', {defaultPrevented: true});
  assert.equal(h.keydown(card, ' ', {isComposing: true}).defaultPrevented, false);
  assert.deepEqual(h.navigated, []);
});

test('Space still toggles playback in the open video viewer', () => {
  const marker = keyboardModule.indexOf('if (topAppDialog() === mediaViewer) {');
  const from = keyboardModule.lastIndexOf("    document.addEventListener('keydown',", marker);
  const until = keyboardModule.indexOf('\n  };', from);
  assert.ok(from >= 0 && until > from);
  let handler, toggles = 0;
  const viewer = {classList: {contains: name => name === 'is-video-viewer'}};
  const context = vm.createContext({document: {addEventListener(type, callback) {assert.equal(type, 'keydown'); handler = callback;}},
    mediaViewer: viewer, topAppDialog: () => viewer, toggleViewerVideoPlayback: () => {toggles++;}});
  vm.runInContext(keyboardModule.slice(from, until), context);
  const event = {key: ' ', target: node('video'), defaultPrevented: false, preventDefault() {this.defaultPrevented = true;}};
  handler(event); assert.equal(event.defaultPrevented, true); assert.equal(toggles, 1);
});

test('global search works on either keyboard layout, preserving link and IME handling', () => {
  const window = {addEventListener() {}};
  const listeners = [];
  const document = {addEventListener(name, callback) { if (name === 'keydown') listeners.push(callback); }};
  vm.runInNewContext(keyboardModule, {window, document});
  const searches = [];
  let signedIn = true;
  window.TaktMessengerKeyboard({
    hasSession: () => signedIn, isMessageSearchShortcut: () => false,
    topAppDialog: () => null, mediaViewer: {},
    openSearch: id => searches.push(id),
  }).bindDocumentKeys();
  const press = (key, options = {}) => {
    const event = {key, ctrlKey:true, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...options};
    for (const listener of listeners) listener(event);
  };
  press('А', {shiftKey:true});
  press('F', {ctrlKey:false, metaKey:true, shiftKey:true});
  press('л');
  press('k', {defaultPrevented:true});
  press('K', {shiftKey:true});
  press('F', {shiftKey:true, isComposing:true});
  press('k', {altKey:true});
  signedIn = false;
  press('F', {shiftKey:true});
  assert.deepEqual(searches, [null, null, null]);
});
