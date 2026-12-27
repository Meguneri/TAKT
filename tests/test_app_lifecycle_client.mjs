import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const factory = (file, name, globals = {}) => {
  const context = { window: {}, ...globals };
  vm.runInNewContext(readFileSync(new URL('../static/js/' + file + '.js', import.meta.url), 'utf8'), context);
  return context.window[name];
};
const eventTarget = (fields = {}) => {
  const listeners = new Map();
  return {
    ...fields,
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
    emit(name, event) { return (listeners.get(name) || []).map(callback => callback(event)); },
  };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('only the top dialog receives deferred focus and a delayed close leaves a new confirmation active', async () => {
  const frames = [], focus = [];
  const dialog = (name) => eventTarget({
    open: false, contains: () => false,
    showModal() { this.open = true; },
    close() { this.open = false; },
    querySelector: () => ({ focus: () => focus.push(name) }),
  });
  const older = dialog('older');
  const confirm = dialog('confirm');
  const accept = eventTarget({ classList: { toggle() {} } });
  const cancel = eventTarget();
  const body = { title: 'Delete?', message: '', acceptLabel: 'Yes', cancelLabel: 'Cancel' };
  const createDialogs = factory('app-dialogs', 'TaktAppDialogs', {
    document: { activeElement: null }, requestAnimationFrame: (fn) => frames.push(fn),
  });
  const api = createDialogs({
    app: { querySelectorAll: () => [older, confirm] },
    confirmDialog: confirm, confirmTitle: {}, confirmMessage: {}, confirmAccept: accept, confirmCancel: cancel,
  });
  api.openAppDialog(older);
  const result = api.requestAppConfirmation(body);
  for (const fn of frames.splice(0)) fn();
  assert.deepEqual(focus, ['confirm']);
  cancel.emit('click');
  assert.equal(await result, false);
  const next = api.requestAppConfirmation(body);
  confirm.emit('close');
  assert.equal(api.topAppDialog(), confirm);
  accept.emit('click');
  assert.equal(await next, true);
});

test('closing a popover repeatedly keeps a single exit and a stale finish cannot hide a reopened panel', () => {
  const animations = [];
  const popover = {
    hidden: false, dataset: {},
    getAnimations: () => animations.filter(animation => animation.active),
    animate() {
      const animation = eventTarget({ active: true, cancel() { this.active = false; this.emit('cancel'); } });
      animations.push(animation);
      return animation;
    },
  };
  const api = factory('popovers', 'TaktPopovers')({ motionPreference: { matches: false }, motionValue: () => 140 });
  api.hidePopover(popover);
  api.hidePopover(popover);
  assert.equal(animations.length, 1);
  api.showPopover(popover);
  api.hidePopover(popover);
  animations[0].emit('finish');
  assert.equal(popover.hidden, false);
  animations[1].emit('finish');
  assert.equal(popover.hidden, true);
});

test('outside clicks preserve a replaced tile and skip selectors for closed overlays', () => {
  const document = eventTarget();
  const api = factory('popovers', 'TaktPopovers', { document })({});
  let closed = 0, pathReads = 0, visibleChecks = 0;
  const panel = { hidden: true };
  api.bindOutsideOverlayClicks([[panel, '[data-gallery]', () => { closed++; }]]);
  const click = (inside) => document.emit('click', {
    composedPath: () => {
      pathReads++;
      return [{ matches: selector => { visibleChecks++; return inside && selector === '[data-gallery]'; } }];
    },
    target: { closest: () => null },
  });
  click(false);
  assert.equal(pathReads, 0);
  panel.hidden = false;
  click(true);
  assert.equal(closed, 0);
  click(false);
  assert.equal(closed, 1);
  assert.equal(visibleChecks, 2);
});

test('an offline event probes the new network even after a recent API success, periodic checks stay passive', () => {
  const document = eventTarget();
  let periodic;
  const window = eventTarget({ setInterval(fn, delay) { if (delay === 5000) periodic = fn; } });
  const calls = [];
  const lifecycle = factory('client-lifecycle', 'TaktClientLifecycle', { document, window })({
    app: { classList: { contains: () => false } }, session: {}, navigation: {},
    syncBrandVisibility() {}, suspendForegroundSync() { calls.push('suspend'); },
    checkConnection(options) { calls.push(options?.interactive === true ? 'probe' : 'idle'); },
  });
  lifecycle.bindClientLifecycle();
  window.emit('offline');
  periodic();
  assert.deepEqual(calls, ['idle', 'suspend', 'probe', 'idle']);
});

test('cross-tab outbox events refresh in a burst and never reopen a chat for an obsolete session', async () => {
  const document = eventTarget();
  const window = eventTarget({ setInterval() {} });
  const channel = eventTarget();
  const session = { serverState: { current_user: { id: 3 } }, startupViewGeneration: 5 };
  const restores = [], opens = [];
  let flushes = 0;
  const lifecycle = factory('client-lifecycle', 'TaktClientLifecycle', { document, window })({
    app: { classList: { contains: () => false } }, session, navigation: { activeChatId: 7 },
    syncBrandVisibility() {}, checkConnection() {}, outboxChannel: channel, outboxTabId: 'local',
    restoreOutbox: () => new Promise(resolve => restores.push(resolve)), openChat: async (...args) => opens.push(args),
    scheduleOutboxFlush: () => { flushes++; },
  });
  const message = (userId) => channel.emit('message', { data: { source: 'remote', userId } });
  lifecycle.bindClientLifecycle();
  message(4);
  assert.equal(restores.length, 0);
  message(3); message(3); message(3);
  assert.equal(restores.length, 1);
  restores[0]();
  await tick();
  assert.equal(restores.length, 2);
  assert.equal(opens.length, 0);
  restores[1]();
  await tick();
  assert.deepEqual(opens, [[7, true, false]]);
  assert.equal(flushes, 1);
  message(3);
  session.startupViewGeneration++;
  restores[2]();
  await tick();
  assert.equal(opens.length, 1);
  assert.equal(flushes, 1);
});

test('a people search invalidates the old result immediately and an old submit leaves a reopened form intact', async () => {
  const timers = new Map(), requests = [], navigation = [];
  let timer = 0;
  const window = { setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(id) { timers.delete(id); } };
  const input = eventTarget({ value: '', focus() {} });
  const dialog = eventTarget({ open: false, close() { this.open = false; } });
  const elements = { usernames: input, kind: { value: 'direct' }, title: { value: '' } };
  const submit = { disabled: false };
  const form = eventTarget({ elements, querySelector: () => submit, reset() { input.value = ''; } });
  const results = { classList: { add() {}, remove() {} }, replaceChildren(...children) { this.children = children; } };
  const app = { querySelector: selector => selector === '[data-people-results]' ? results : {} };
  const api = factory('people-picker', 'TaktPeoplePicker', { window })({
    app, newChatDialog: dialog, newChatForm: form, peopleInput: input, make: (_tag, _cls, text) => ({ text }),
    tr: (ru) => ru, openAppDialog: (target) => { target.open = true; },
    getSessionGeneration: () => 1, showToast() {}, loadState: async () => {}, switchView() {},
    navigateToChat: (id) => navigation.push(id),
    requestJson: (url) => new Promise(resolve => requests.push({ url, resolve })),
  });
  api.bindNewChatForm();
  api.openNewChat();
  input.value = 'old';
  input.emit('input');
  const invokeTimer = () => { const [id, callback] = [...timers].at(-1); timers.delete(id); callback(); };
  invokeTimer();
  input.value = 'new';
  input.emit('input');
  const prompt = results.children[0];
  requests[0].resolve({ users: [] });
  await tick();
  assert.equal(results.children[0], prompt);
  invokeTimer();
  requests[1].resolve({ users: [] });
  await tick();
  assert.match(results.children[0].text, /Никого не нашли/);

  const [pending] = form.emit('submit', { preventDefault() {} });
  api.closeNewChat();
  api.openNewChat();
  input.value = 'другой собеседник';
  requests[2].resolve({ chat: { id: 9 } });
  await pending;
  assert.equal(dialog.open, true);
  assert.equal(input.value, 'другой собеседник');
  assert.deepEqual(navigation, []);
});
