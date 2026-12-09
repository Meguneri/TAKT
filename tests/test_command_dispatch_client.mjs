import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const load = (file, name, globals = {}) => {
  const window = globals.window || {};
  vm.runInNewContext(readFileSync(new URL('../static/js/' + file + '.js', import.meta.url), 'utf8'), { ...globals, window });
  return window[name];
};

test('retrying an old failed message leaves the selected chat and its draft alone', async () => {
  const requests = [], notices = [];
  let release;
  let removed = 0;
  const messageInput = { value: 'Другой черновик' };
  const navigation = { activeChatId: 3 };
  const session = { startupViewGeneration: 1, serverState: { current_user: { id: 2 }, chats: [{ id: 3 }, { id: 7 }] } };
  const failed = new Map([[7, [{ id: 11 }]]]);
  const makeCommands = load('conversation-commands', 'TaktConversationCommands', { crypto: { randomUUID: () => 'new-id' } });
  const commands = makeCommands({
    session, navigation, messageInput, failedSendsByChat: failed, showToast: (text) => notices.push(text),
    enqueueOutboxItem: (item) => {
      requests.push(item);
      return new Promise((resolve, reject) => { release = { resolve, reject }; });
    },
  });
  const row = { dataset: { messageId: '11', chatId: '7', retryBody: 'Отправь ещё раз', retryReplyId: '10' }, remove: () => { removed++; } };
  const button = { closest: () => row };
  const first = commands['retry-message'](button);
  await commands['retry-message'](button);
  await commands['retry-message']({ closest: () => ({ ...row }) });
  assert.equal(requests.length, 1);
  assert.equal(removed, 0);
  assert.equal(requests[0].reply.id, 10);
  assert.equal(requests[0].chatId, 7);
  assert.equal(messageInput.value, 'Другой черновик');
  assert.equal(navigation.activeChatId, 3);
  release.reject(new Error('Local storage unavailable'));
  await first;
  assert.equal(failed.get(7).length, 1);
  assert.deepEqual(notices, ['Local storage unavailable']);
  assert.equal(button.disabled, false);

  const second = commands['retry-message'](button);
  release.resolve();
  await second;
  assert.equal(removed, 1);
  assert.equal(failed.has(7), false);
  assert.equal(navigation.activeChatId, 3);
  assert.equal(messageInput.value, 'Другой черновик');
});

test('an unread command completing after account change leaves the new account alone', async () => {
  const unread = new Set();
  const calls = [];
  let respond;
  const session = { startupViewGeneration: 1, serverState: { chats: [{ id: 7, unread_count: 0 }] } };
  const commands = load('conversation-commands', 'TaktConversationCommands')({
    session, getMenuChatId: () => '7', closeChatCardMenu() {}, manuallyUnreadChats: unread,
    requestJson: () => new Promise(resolve => { respond = resolve; }),
    syncAppBadge: () => calls.push('badge'), syncTabNotification: () => calls.push('tab'),
  });
  commands['mark-chat-unread']();
  session.startupViewGeneration++;
  respond();
  await new Promise(setImmediate);
  assert.equal(unread.size, 0);
  assert.equal(session.serverState.chats[0].unread_count, 0);
  assert.deepEqual(calls, []);
});

test('profile keyboard activation restores focus without relying on a global event', () => {
  let focused = 0;
  const profilePopover = { hidden: true, querySelector: () => ({ focus: () => { focused++; } }) };
  const commands = load('settings-commands', 'TaktSettingsCommands')({
    profilePopover, closeFloatingMenus() {}, togglePopover: (popover) => { popover.hidden = false; },
  });
  commands.profile({}, { detail: 0 });
  assert.equal(focused, 1);
  commands.profile({}, { detail: 1 });
  assert.equal(focused, 1);
});

test('finishing the update save after switching accounts restores controls without reloading', async () => {
  let generation = 1, reloads = 0, updates = 0;
  let saved;
  const appClasses = new Set();
  const button = { disabled: false, setAttribute() {} };
  const window = { requestAnimationFrame: fn => fn(), location: { reload: () => { reloads++; } } };
  const commands = load('settings-commands', 'TaktSettingsCommands', { window })({
    app: {
      querySelectorAll: () => [button],
      classList: { contains: key => appClasses.has(key), add: key => appClasses.add(key), remove: key => appClasses.delete(key) },
    },
    getSessionGeneration: () => generation, realtime: {}, tr: (ru) => ru, showToast() {},
    persistDraft: () => new Promise(resolve => { saved = resolve; }), waitForClientOperation: promise => promise,
    syncNativeUpdateUI: () => { updates++; },
  });
  commands['reload-app']();
  await Promise.resolve();
  assert.equal(button.disabled, true);
  generation++;
  saved();
  await new Promise(setImmediate);
  assert.equal(button.disabled, false);
  assert.equal(reloads, 0);
  assert.equal(updates, 1);
});

test('a reply swipe consumes a media click once and an ordinary mobile press still opens the viewer', () => {
  let click, wasSwiped = true, checks = 0, opens = 0;
  const row = {};
  const media = { dataset: { mediaKind: 'video' }, closest: () => row };
  const app = { addEventListener(name, listener) { if (name === 'click') click = listener; } };
  const bind = load('messenger-interactions', 'TaktMessengerInteractions')({
    app, mobileLayoutPreference: { matches: true }, handleComposerAttachmentClick: () => false,
    isSwipeGeneratedPreviewClick: (_event, candidate) => { checks++; assert.equal(candidate, row); return wasSwiped; },
    openMediaViewer: (trigger) => { assert.equal(trigger, media); opens++; },
    handleMessageTap: () => assert.fail('the viewer owns the media click'),
  });
  bind.bindMessengerInteractions();
  const event = {
    target: { closest: selector => selector === '[data-open-media]' ? media : null },
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
  };
  click(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.stopped, true);
  assert.equal(opens, 0);
  wasSwiped = false;
  click({ ...event, defaultPrevented: false, stopped: false, shiftKey: true });
  assert.equal(opens, 1);
  assert.equal(checks, 2);
});

test('action dispatch keeps reply commands disabled and delegates calls, player navigation and Pinterest', () => {
  const events = [];
  const note = name => (...args) => events.push([name, ...args]);
  const messageInput = { disabled: true };
  let currentCall = null;
  const dialog = { id: 'call' };
  const dispatch = load('messenger-interactions', 'TaktMessengerActions')({
    settingsCommands: { settings: note('settings') },
    conversationCommands: { 'reply-message': note('reply') },
    messageInput, getCall: () => currentCall, callDialog: dialog,
    handlePinterestAction: (action, target) => {
      if (action !== 'pinterest-open') return false;
      events.push(['pinterest', target]);
      return true;
    },
    closeFloatingMenus: note('close-menus'), configureCallDialog: note('configure-call'),
    openAppDialog: note('show-call'), navigateMediaViewer: note('navigate-media'),
  });
  dispatch('reply-message');
  dispatch('toString');
  dispatch('settings', 'button', 'event');
  dispatch('call');
  currentCall = {};
  dispatch('video-call');
  dispatch('viewer-previous');
  dispatch('viewer-next');
  dispatch('pinterest-open', 'tile');
  messageInput.disabled = false;
  dispatch('reply-message', 'source', 'press');
  assert.deepEqual(events, [
    ['settings', 'button', 'event'], ['configure-call', null, false, true],
    ['close-menus'], ['show-call', dialog], ['navigate-media', -1], ['navigate-media', 1],
    ['pinterest', 'tile'], ['reply', 'source', 'press'],
  ]);
});
