import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (start, end) => {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing function ${start}`);
  return source.slice(from, to);
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test('state, realtime and subscription requests advertise feed support through native transport', async () => {
  const requests = [];
  const context = vm.createContext({
    Headers, FormData, csrfToken: 'csrf', deviceId: 'device', deviceLabel: 'Windows', devicePublicKey: '',
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => ({}) };
    },
  });
  vm.runInContext(`${section('  const requestJson =', '  const flushOperationalMetrics =')}globalThis.request = requestJson;`, context);
  for (const url of ['/api/state', '/api/events?cursor=1', '/api/feeds/news/subscribe']) {
    await context.request(url);
  }
  for (const { options } of requests) {
    assert.equal(options.headers.get('X-Takt-Features'), 'feeds-v1');
    assert.equal(options.headers.get('X-Takt-Device-Id'), 'device');
    assert.equal(options.headers.get('X-CSRF-Token'), 'csrf');
  }
});

test('feed composer is read-only and ordinary Android input stays enabled during a send', () => {
  const classes = new Set(), notice = { hidden: true }, attributes = {};
  const composer = { classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } } };
  const context = vm.createContext({
    serverState: { current_user: { id: 1 }, chats: [{ id: 7, kind: 'group', feed_key: 'news' }, { id: 8, kind: 'direct' }] },
    activeChatId: 7, messageInput: { value: 'text' }, composerSpelling: { sync() {} },
    composerDraftAttachments: () => [], syncComposerCharacterCount: () => 4, messageTextLimit: 12000,
    composerRow: { classList: { toggle() {} } }, composerSendLocks: new Set(['1:8']),
    composerKey: (id) => `1:${id}`, localComposerDrafts: new Map(),
    sendButton: { setAttribute(key, value) { attributes[key] = value; } }, tr: (ru) => ru,
    app: { querySelector: (selector) => selector === '.composer' ? composer : selector === '[data-feed-notice]' ? notice : { toggleAttribute() {} } },
  });
  vm.runInContext(`${section('  const syncComposerState =', '  const focusComposer =')}globalThis.sync = syncComposerState;`, context);
  context.sync();
  assert.equal(context.messageInput.disabled, true);
  assert.equal(context.sendButton.disabled, true);
  assert.equal(notice.hidden, false);
  assert.equal(classes.has('is-read-only'), true);
  context.activeChatId = 8;
  context.sync();
  assert.equal(context.messageInput.disabled, false, 'Sending must keep the ordinary mobile textarea mounted and enabled');
  assert.equal(context.sendButton.disabled, true);
  assert.equal(attributes['aria-busy'], 'true');
  assert.equal(notice.hidden, true);
  assert.equal(classes.has('is-read-only'), false);
  context.composerSendLocks.clear();
  context.sync();
  assert.equal(context.sendButton.disabled, false);
  context.serverState.chats[1].blocked_by_me = true;
  context.sync();
  assert.equal(context.messageInput.disabled, true);
});

test('bottom navigation reserves its measured height as text scales and resets on desktop', () => {
  const styles = new Map();
  let height = 76;
  const context = vm.createContext({
    document: { documentElement: { style: {
      setProperty: (key, value) => styles.set(key, value), removeProperty: (key) => styles.delete(key),
    } } },
    mobileLayoutPreference: { matches: true }, navRail: { getBoundingClientRect: () => ({ height }) },
  });
  vm.runInContext(`${section('  const syncMobileNavigationHeight =', '  const nativeAppIsForeground =')}globalThis.sync = syncMobileNavigationHeight;`, context);
  context.sync();
  assert.equal(styles.get('--takt-navigation-height'), '76px');
  height = 131.78; context.sync();
  assert.equal(styles.get('--takt-navigation-height'), '132px');
  context.mobileLayoutPreference.matches = false; context.sync();
  assert.equal(styles.has('--takt-navigation-height'), false);
});

function subscriptionHarness() {
  const requests = [], navigation = [], toasts = [];
  let refreshed = 0;
  const context = vm.createContext({
    serverState: { current_user: { id: 1 } }, currentView: 'feeds', historyNavigationEpoch: 3,
    feedSubscriptionsPending: new Set(), renderFeeds() {},
    requestJson(url, options) { const response = deferred(); requests.push({ url, options, response }); return response.promise; },
    loadState: async () => { refreshed += 1; }, navigateToChat: async (id) => { navigation.push(id); },
    showToast: (message) => toasts.push(message),
  });
  vm.runInContext(`${section('  const subscribeFeed =', '  const renderCalls =')}globalThis.subscribe = subscribeFeed;`, context);
  return { context, requests, navigation, toasts, refreshed: () => refreshed };
}

test('feed subscription suppresses duplicate clicks and retries a failed request', async () => {
  const h = subscriptionHarness();
  const first = h.context.subscribe('news');
  await h.context.subscribe('news');
  assert.equal(h.requests.length, 1);
  assert.equal(h.context.feedSubscriptionsPending.has('1:news'), true);
  h.requests[0].response.reject(new Error('offline'));
  await first;
  assert.deepEqual(h.toasts, ['offline']);
  assert.equal(h.context.feedSubscriptionsPending.size, 0);
  const retry = h.context.subscribe('news');
  assert.equal(h.requests[1].url, '/api/feeds/news/subscribe');
  assert.equal(h.requests[1].options.body, '{}');
  h.requests[1].response.resolve({ chat: { id: 11 } });
  await retry;
  assert.equal(h.refreshed(), 1);
  assert.deepEqual(h.navigation, [11]);
});

test('late subscription cannot reopen a feed after the user navigates elsewhere', async () => {
  const h = subscriptionHarness();
  const operation = h.context.subscribe('memes');
  h.context.historyNavigationEpoch += 1;
  h.requests[0].response.resolve({ chat: { id: 12 } });
  await operation;
  assert.equal(h.refreshed(), 1);
  assert.deepEqual(h.navigation, []);
});

test('refreshing an already empty conversation does not cancel a pending feed subscription', () => {
  const empty = { classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {} };
  const context = vm.createContext({
    activeChatId: null, renderedChatId: null, chatRequestToken: 5, historyNavigationEpoch: 3,
    chatPanel: empty, messageArea: empty, messagesById: new Map(), typingIndicatorLabel: {},
    lastMessageId: 0, messageInput: { style: {} }, conversationJumpBottom: null,
    syncPinnedMessages() {}, clearConversationViewCache() {}, clearReply() {}, renderComposerAttachments() {},
    syncComposerState() {}, setChatPanelOpen() {}, tr: (ru) => ru, iconMarkup: () => '',
    app: { querySelector: () => ({}) },
  });
  vm.runInContext(`${section('  const renderNoActiveChat =', '  const closeActiveConversation =')}globalThis.render = renderNoActiveChat;`, context);
  context.render(); context.render();
  assert.equal(context.historyNavigationEpoch, 3, 'A state refresh cannot be mistaken for user navigation');
  assert.equal(context.chatRequestToken, 7, 'Pending conversation responses are still cancelled');
  context.activeChatId = 7; context.renderedChatId = 7;
  context.render();
  assert.equal(context.historyNavigationEpoch, 4, 'Closing a real conversation still invalidates its history requests');
  context.render();
  assert.equal(context.historyNavigationEpoch, 4);
});

test('subscription pending state belongs to its account and stale results do not navigate', async () => {
  const h = subscriptionHarness();
  const a = h.context.subscribe('news');
  h.context.serverState.current_user.id = 2;
  const b = h.context.subscribe('news');
  assert.equal(h.requests.length, 2, 'Account B must be able to subscribe while account A is pending');
  assert.equal(h.context.feedSubscriptionsPending.has('2:news'), true);
  h.requests[0].response.resolve({ chat: { id: 11 } });
  await a;
  assert.equal(h.refreshed(), 0);
  assert.deepEqual(h.navigation, []);
  assert.equal(h.context.feedSubscriptionsPending.has('2:news'), true);
  h.requests[1].response.resolve({ chat: { id: 11 } });
  await b;
  assert.equal(h.refreshed(), 1);
  assert.equal(h.context.feedSubscriptionsPending.size, 0);
  assert.deepEqual(h.navigation, [11]);
});

test('feed catalog changes refresh its list without adding feeds to the groups view', () => {
  const context = vm.createContext({ currentView: 'feeds', currentInboxFilter: 'all', currentLocale: 'ru' });
  vm.runInContext(`${section('  const listStateSignature =', '  const make =')}globalThis.signature = listStateSignature;`, context);
  const first = { chats: [{ id: 1, kind: 'group' }], feeds: [{ key: 'news', subscribed: false }] };
  const subscribed = { chats: [...first.chats, { id: 2, kind: 'group', feed_key: 'news' }], feeds: [{ key: 'news', subscribed: true }] };
  assert.notEqual(context.signature(first, 'feeds'), context.signature(subscribed, 'feeds'));
  assert.equal(context.signature(first, 'spaces'), context.signature(subscribed, 'spaces'));
  assert.notEqual(context.signature(first, 'chats'), context.signature(subscribed, 'chats'));
});

test('posts can be forwarded out of feeds to saved and ordinary chats but never into feeds', () => {
  const buttons = [];
  const element = () => ({ dataset: {}, append() {} });
  const context = vm.createContext({
    serverState: { chats: [{ id: 1, saved: true, kind: 'direct' }, { id: 2, kind: 'direct' },
      { id: 3, kind: 'group', read_only: true }, { id: 4, kind: 'group', feed_key: 'memes' },
      { id: 5, kind: 'direct', blocked_by_me: true }] },
    forwardMessage: null, forwardPreview: {}, forwardDialog: {},
    forwardList: { replaceChildren() { buttons.length = 0; }, append(button) { buttons.push(button); } },
    make: element, makeAvatar: element, formatPresence: () => '', tr: (ru) => ru, openAppDialog() {},
  });
  vm.runInContext(`${section('  const openForwardDialog =', '  const forwardToChat =')}globalThis.open = openForwardDialog;`, context);
  context.open({ id: 22, body: 'Мем', chat_id: 4 });
  assert.deepEqual(buttons.map((button) => button.dataset.forwardChatId), [1, 2, 5]);
  assert.equal(buttons[2].disabled, true, 'The existing blocked-contact restriction remains');
  assert.equal(context.forwardMessage.id, 22);
});

test('read-only feeds reject stale reply and media picker actions before creating composer state', async () => {
  const context = vm.createContext({
    serverState: { chats: [{ id: 7, feed_key: 'memes' }] }, activeChatId: 7, replyTarget: null,
  });
  vm.runInContext(`${section('  const showReplyTarget =', '  let connectionState =')}
    ${section('  const openMediaPicker =', '  const formatReminder =')}
    globalThis.actions = { showReplyTarget, openMediaPicker, sendGiphyMedia };`, context);
  context.actions.showReplyTarget({ id: 4, body: 'Мем' });
  context.actions.openMediaPicker('gif');
  await context.actions.sendGiphyMedia({ id: 'gif', kind: 'gif' });
  assert.equal(context.replyTarget, null);
});

test('leaving a feed emits no typing mutation and ordinary chats still publish start and stop', async () => {
  const requests = [];
  const context = vm.createContext({
    serverState: { chats: [{ id: 7, feed_key: 'news' }, { id: 8 }] },
    requestJson: async (url, options) => requests.push({ url, typing: JSON.parse(options.body).typing }),
  });
  vm.runInContext(`${section('  const publishTyping =', '  const confirmReadWhileComposing =')}globalThis.publish = publishTyping;`, context);
  await context.publish(7, true); await context.publish(7, false);
  assert.deepEqual(requests, []);
  await context.publish(8, true); await context.publish(8, false);
  assert.deepEqual(requests, [{ url: '/api/chats/8/typing', typing: true }, { url: '/api/chats/8/typing', typing: false }]);
});
