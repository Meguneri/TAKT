import { conversationLifecycleSection, lifecycleBindings } from './helpers/conversation-lifecycle-context.mjs';
import {createMediaContext} from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const navigationSource = readFileSync(new URL('../static/js/message-navigation.js', import.meta.url), 'utf8');
const shared = readFileSync(new URL('../static/js/shared-materials.js', import.meta.url), 'utf8');
const sharedSection = (start, end) => shared.slice(shared.indexOf(start), shared.indexOf(end, shared.indexOf(start)));
const mediaPickerSource = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const section = (start, end) => script.slice(script.indexOf(start), script.indexOf(end, script.indexOf(start)));

function sharedHarness() {
  const requests = [];
  const results = {
    items: [], classList: { toggle() {} }, setAttribute() {}, removeAttribute() {},
    replaceChildren() { this.items = []; }, append(item) { this.items.push(item); },
    get childElementCount() { return this.items.length; },
  };
  const context = createMediaContext({
    AbortController, sharedResults: results, sharedStatus: {}, sharedMore: { dataset: {} },
    sharedDialog: { open: true, addEventListener() {}, querySelector: () => ({ addEventListener() {} }) }, sharedRequestToken: 0, sharedController: null,
    sharedChatId: 7, sharedKind: 'media', sharedBefore: null,
    serverState: {current_user: {id: 1}},
    window: { setTimeout: () => 1, clearTimeout() {} }, tr: (ru) => ru,
    renderSharedMessage: (message, kind, chatId) => ({ ...message, kind, chatId }),
    renderSharedItems: (message, kind, chatId) => [{ ...message, kind, chatId }],
    requestJson: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })),
  });
  context.getState = () => context.serverState;
  vm.runInContext(`${sharedSection('  const loadShared =', '  const openShared =')}
    globalThis.load = loadShared; globalThis.resetSharedMaterials = resetSharedMaterials;`, context);
  return { context, results, requests };
}

test('switching shared tabs aborts old requests and ignores late responses', async () => {
  const { context, results, requests } = sharedHarness();
  const old = context.load();
  context.sharedKind = 'files';
  const next = context.load();
  assert.equal(requests[0].options.signal.aborted, true);
  requests[1].resolve({ messages: [{ id: 20 }], next_before: null }); await next;
  requests[0].resolve({ messages: [{ id: 10 }], next_before: 10 }); await old;
  assert.deepEqual(results.items.map((item) => item.id), [20]);
  assert.equal(results.items[0].kind, 'files');
  assert.equal(context.sharedBefore, null);
});

test('failed next page retains results and retries the same cursor', async () => {
  const { context, results, requests } = sharedHarness();
  const first = context.load(); requests[0].resolve({ messages: [{ id: 40 }], next_before: 40 }); await first;
  const second = context.load(true); requests[1].reject(new TypeError('offline')); await second;
  assert.equal(context.sharedMore.dataset.append, 'true');
  assert.equal(context.sharedMore.hidden, false);
  assert.equal(context.sharedMore.disabled, false);
  assert.deepEqual(results.items.map((item) => item.id), [40]);
  const retry = context.load(true);
  assert.equal(requests[1].url, requests[2].url);
  assert.match(requests[2].url, /before=40$/);
  requests[2].resolve({ messages: [{ id: 30 }], next_before: null }); await retry;
  assert.deepEqual(results.items.map((item) => item.id), [40, 30]);
});

test('closing the shared dialog prevents a pending result from rendering', async () => {
  const { context, results, requests } = sharedHarness();
  const pending = context.load(); context.sharedDialog.open = false;
  requests[0].resolve({ messages: [{ id: 1 }], next_before: null }); await pending;
  assert.deepEqual(results.items, []);
});

test('shared links scan empty candidate pages before displaying an older link', async () => {
  const { context, results, requests } = sharedHarness();
  context.sharedKind = 'links';
  const pending = context.load();
  requests[0].resolve({ messages: [], next_before: 500 }); await new Promise(setImmediate);
  assert.match(requests[1].url, /before=500$/);
  requests[1].resolve({ messages: [{ id: 20 }], next_before: null }); await pending;
  assert.deepEqual(results.items.map((item) => item.id), [20]);
  assert.equal(context.sharedMore.hidden, true);
});

test('shared links bound empty scans and let the user continue from the last cursor', async () => {
  const { context, results, requests } = sharedHarness();
  context.sharedKind = 'links';
  const pending = context.load();
  for (let i = 0; i < 3; i += 1) {
    requests[i].resolve({ messages: [], next_before: 2000 - i * 500 }); await new Promise(setImmediate);
  }
  await pending;
  assert.equal(requests.length, 3);
  assert.equal(context.sharedBefore, 1000);
  assert.equal(context.sharedMore.hidden, false);
  assert.match(context.sharedStatus.textContent, /продолжить/);
  const more = context.load(true);
  assert.match(requests[3].url, /before=1000$/);
  requests[3].resolve({ messages: [{ id: 20 }], next_before: null }); await more;
  assert.deepEqual(results.items.map((item) => item.id), [20]);
});

test('mixed albums classify by MIME type including legacy attachment and audio', () => {
  const context = createMediaContext({});
  vm.runInContext(`${sharedSection('  const sharedAttachments =', '  const renderSharedMessage =')} globalThis.select = sharedAttachments;`, context);
  const message = { attachments: [{ id: 1, content_type: 'text/plain' }, { id: 2, content_type: 'image/png' }, { id: 3, content_type: 'video/mp4' }, { id: 4, content_type: 'audio/ogg' }] };
  assert.deepEqual(Array.from(context.select(message, 'media'), (item) => item.id), [2, 3]);
  assert.deepEqual(Array.from(context.select(message, 'files'), (item) => item.id), [1, 4]);
  assert.deepEqual(Array.from(context.select(message, 'photos'), (item) => item.id), [2]);
  assert.deepEqual(Array.from(context.select(message, 'videos'), (item) => item.id), [3]);
  const animated = { attachments: [...message.attachments, {id: 5, content_type: 'image/gif'}] };
  assert.deepEqual(Array.from(context.select(animated, 'photos'), item => item.id), [2]);
  assert.deepEqual(Array.from(context.select(animated, 'gifs'), item => item.id), [5]);
  assert.equal(context.select({ attachment: message.attachments[0] }, 'files').length, 1);
});

test('shared files use the guarded downloader instead of direct browser links', () => {
  const rendered = [];
  const make = (tag, className = '', text = '') => ({
    tag, className, textContent: text, dataset: {}, children: [],
    append(...children) { this.children.push(...children); }, setAttribute() {},
  });
  const context = createMediaContext({
    make, tr: (ru) => ru, getLocale: () => 'ru', formatSize: () => '2 МБ', iconMarkup: (name) => name,
    sharedAttachments: (message) => message.attachments,
  });
  vm.runInContext(`${sharedSection('  const renderSharedMessage =', '  const loadShared =')} globalThis.render = renderSharedMessage;`, context);
  rendered.push(context.render({ id: 9, sender: 'Анна', created_at: '2026-09-05T12:00:00Z', body: '', attachments: [{ url: '/api/attachments/2', name: 'отчёт.pdf', size: 2, content_type: 'application/pdf' }] }, 'files', 7));
  const download = rendered[0].children.flatMap((child) => child.children || []).find((child) => child.dataset?.sharedDownload !== undefined);
  assert.equal(download.tag, 'button');
  assert.equal(download.dataset.downloadUrl, '/api/attachments/2');
  assert.equal(download.dataset.downloadName, 'отчёт.pdf');
});

function focusedChatHarness() {
  const requests = [], rendered = [], scrolls = [], laterLoads = [], reads = [];
  const focusClasses = new Set();
  const focusedRow = { offsetWidth: 200, classList: { add: value => focusClasses.add(value), remove: value => focusClasses.delete(value) },
    scrollIntoView: value => scrolls.push(value), querySelector() {} };
  const cache = new Map();
  const context = createMediaContext({
    activeChatId: 7, renderedChatId: 7, chatRequestToken: 0, chatNavigationToken: 0, historyNavigationEpoch: 0, pendingConversationViewport: null,
    serverState: { current_user: { id: 1 }, chats: [{ id: 7, last_message_id: 700 }] },
    conversationCache: cache, conversationCanMarkRead: () => true, manuallyUnreadChats: new Set(),
    requestStartupJson: (url) => new Promise((resolve) => requests.push({ url, resolve })),
    chatPanel: { classList: { remove() {} } },
    messageArea: { scrollHeight: 1000, scrollTop: 700, clientHeight: 280, removeAttribute() {}, querySelector: () => focusedRow },
    rememberConversation: (payload) => cache.set(7, payload), syncOpenChatChrome() {},
    acknowledgeConversationRead: (...args) => reads.push(args),
    closeReadInboxItems() {}, syncAppBadge() {}, syncTabNotification() {},
    renderMessages: (payload) => rendered.push(payload), syncActiveConversationCard() {},
    setChatPanelOpen() {}, releaseConversationEnd() {}, playMotion() {}, showToast() {}, checkConnection() {},
    loadLaterHistory: (chatId) => { laterLoads.push(chatId); }, mergeFocusedHistoryPage: (_current, incoming) => incoming,
    confirmReadWhileComposing: async () => true,
    window: { clearTimeout() {}, setTimeout: () => 1 }, suspendConversationWarm() {}, foregroundHistoryRequests: 0,
    conversationWarmControllers: new Map(), scheduleConversationWarm() {}, latestConfirmedMessageId: (messages = []) => messages.at(-1)?.id || 0,
    conversationDirty: new Set(), scheduleRealtimeRefresh() {},
  });
  vm.runInContext(navigationSource, context);
  vm.runInContext(`const {focusConversationMessage,isSearchSource} = window.TaktMessageNavigation({
    app: {querySelector: () => null}, messageArea, motionPreference:{matches:false},
    releaseConversationEnd, openChat: (...args) => openChat(...args),
  });
  ${lifecycleBindings}${conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard')} globalThis.openChat = openChat;`, context);
  return { context, requests, cache, rendered, scrolls, laterLoads, focusClasses, reads };
}

test('a focused source near the temporary end starts loading newer messages even without a scroll event', async () => {
  const { context, requests, laterLoads, scrolls, focusClasses } = focusedChatHarness();
  const jump = context.openChat(7, false, true, true, 20);
  requests[0].resolve({ chat: { id: 7 }, messages: [{ id: 20 }], focus_message_id: 20, next_after: 20 });
  await jump;
  assert.deepEqual(laterLoads, [7]);
  assert.equal(scrolls[0].block, 'center');assert.ok(focusClasses.has('is-reply-focus'));
});

test('summary excerpts retain the source chat and ignore navigation, account changes and stale responses', async () => {
  const requests = [];
  const make = (tag, className = '', text = '') => ({tag, className, textContent: text, dataset: {}, children: [], append(...items) {this.children.push(...items);}});
  const results = make('div'); results.replaceChildren = (...items) => {results.children = items;};
  let activeChatId = 7;
  let userId = 1;
  const context = createMediaContext({window: {}});
  vm.runInContext(readFileSync(new URL('../static/js/chat-summary.js', import.meta.url), 'utf8'), context);
  const elements = {'[data-summary-dialog]': {open: true}, '[data-summary-results]': results};
  const { openSummary } = context.window.TaktChatSummary({
    app: {querySelector: selector => elements[selector]},
    getActiveChatId: () => activeChatId, getUserId: () => userId, getLocale: () => 'ru',
    make, tr: ru => ru, formatTime: () => '12:00', openAppDialog() {}, closeFloatingMenus() {},
    requestJson: url => new Promise(resolve => requests.push({url, resolve})),
  });
  const payload = {decisions: [{message_id: 42, text: 'Решили проверить', sender: 'Анна', created_at: ''}], actions: [], files: [], other_count: 0};
  const old = openSummary(); activeChatId = 8; const next = openSummary();
  requests[1].resolve(payload); await next; requests[0].resolve(payload); await old;
  assert.equal(requests[1].url, '/api/chats/8/summary');
  const button = results.children[1].children[1];
  assert.equal(button.dataset.chatId, 8); assert.equal(button.dataset.summaryMessageId, 42);
  assert.match(results.children[0].textContent, /не список непрочитанных/);
  const changedAccount = openSummary(); userId = 2;
  requests[2].resolve({...payload, decisions: [{...payload.decisions[0], message_id: 99}]}); await changedAccount;
  assert.equal(results.children.length, 1, 'a previous account response must not paint excerpts');
  const empty = openSummary(); requests[3].resolve({...payload, decisions: []}); await empty;
  assert.match(results.children.at(-1).textContent, /недостаточно сообщений/);
});

test('compact media distinguish every preview type without exposing provider wire text', () => {
  const make = (tag, className = '', text = '') => ({tag, className, textContent: text, dataset: {}, children: [], append(...items) {this.children.push(...items);}, setAttribute() {}});
  const context = createMediaContext({make, tr: ru => ru, getLocale: () => 'ru',
    attachmentPreviewImage: () => make('img'), loadImageSource(image, url) {image.src = url;},
    attachmentPreviewUrl: item => item.url, attachmentPlaybackUrl: item => item.url + '?playback=1',
    previewableAttachmentKind: mime => mime.startsWith('video/') ? 'video' : 'image', attachmentPreviewLabel: () => 'Фото'});
  vm.runInContext(`${mediaPickerSource.slice(mediaPickerSource.indexOf('  const mediaFavoriteKey ='), mediaPickerSource.indexOf('  const favoriteItem ='))}
    ${sharedSection('  const sharedAttachments =', '  const loadShared =')} globalThis.render = renderSharedMessage;`, context);
  const message = {id: 1, body: '', sender: 'Анна', created_at: '2026-09-05', attachments: [{name: 'a.png', content_type: 'image/png', url: '/1'}, {name: 'b.mp4', content_type: 'video/mp4', url: '/2'}, {name: 'c.gif', content_type: 'image/gif', url: '/3'}]};
  const card = context.render(message, 'media', 7);
  assert.deepEqual(card.children[0].children.map(preview => preview.children.at(-1).textContent), ['Фото', 'Видео', 'GIF']);
  const gif = context.render({...message, attachments: [], body: '__TAKT_GIPHY__:2:secret', media: {kind: 'gif', url: '/gif'}}, 'gifs', 7);
  assert.equal(gif.children[1].textContent, 'GIF');
  assert.equal(gif.children[0].children[0].dataset.mediaTitle, 'GIF');
});

test('summary source navigation loads exact historical context instead of searching only the latest page', async () => {
  const calls = []; let closed = false;
  const listeners = new Map();
  const interactionsSource = readFileSync(new URL('../static/js/messenger-interactions.js', import.meta.url), 'utf8');
  const target = { closest: selector => selector === '[data-summary-message-id]' ? { dataset: { chatId: '7', summaryMessageId: '42' } } : null };
  const context = createMediaContext({
    app: {addEventListener: (type, callback) => listeners.set(type, callback)}, handleComposerAttachmentClick: () => false,
    closeSummary() {closed = true;}, activeChatId: 7,
    openChat: async (...args) => {calls.push(args); return null;},
  });
  context.window = {clearTimeout() {}};
  vm.runInContext(navigationSource, context);
  context.navigateToSource = context.window.TaktMessageNavigation({app: {querySelector: () => null},
    openChat: context.openChat}).navigateToSource;
  vm.runInContext(interactionsSource + 'window.TaktMessengerInteractions(globalThis).bindMessengerInteractions();', context);
  listeners.get('click')({ target });
  await new Promise(setImmediate);
  assert.equal(closed, true);
  assert.deepEqual(calls, [[7, false, true, true, 42]]);
});

test('source jump requests context without marking read and refresh preserves that context', async () => {
  const { context, requests, scrolls } = focusedChatHarness();
  const jump = context.openChat(7, false, true, true, 20);
  assert.match(requests[0].url, /peek=1&limit=80&focus=20$/);
  requests[0].resolve({ chat: { id: 7 }, messages: [{ id: 20 }], focus_message_id: 20 }); await jump;
  assert.equal(scrolls.length, 1);
  const refresh = context.openChat(7, true, false);
  assert.match(requests[1].url, /focus=20$/);
  requests[1].resolve({ chat: { id: 7 }, messages: [{ id: 20 }], focus_message_id: 20 }); await refresh;
  assert.equal(scrolls.length, 1);
  const latest = context.openChat(7, false, true, true, 0);
  assert.doesNotMatch(requests[2].url, /focus=/);
  requests[2].resolve({ chat: { id: 7 }, messages: [{ id: 700 }], focus_message_id: 0 }); await latest;
});

test('a late source jump cannot replace a newer navigation', async () => {
  const { context, requests, rendered, scrolls } = focusedChatHarness();
  const jump = context.openChat(7, false, true, true, 20);
  const latest = context.openChat(7, false, true, true, 0);
  requests[1].resolve({ chat: { id: 7 }, messages: [{ id: 700 }] }); await latest;
  requests[0].resolve({ chat: { id: 7 }, messages: [{ id: 20 }], focus_message_id: 20 }); await jump;
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].messages[0].id, 700);
  assert.equal(scrolls.length, 0);
});

test('a history read that finishes after leaving the chat still confirms the seen message', async () => {
  const { context, requests, rendered, reads } = focusedChatHarness();
  const opening = context.openChat(7, false, true, true, 0);
  assert.match(requests[0].url, /read=1.*&through=700$/);
  context.chatRequestToken += 1;
  context.activeChatId = null;
  requests[0].resolve({ chat: { id: 7, last_message_id: 701 }, messages: [{ id: 701 }] });
  await opening;
  assert.deepEqual(reads, [[7, 700, 1]]);
  assert.equal(rendered.length, 0);
});

test('background refresh cannot supersede an in-flight source navigation', async () => {
  const { context, requests, rendered, scrolls } = focusedChatHarness();
  const jump = context.openChat(7, false, true, true, 20);
  await context.openChat(7, true, false);
  assert.equal(requests.length, 1);
  requests[0].resolve({ chat: { id: 7 }, messages: [{ id: 20 }], focus_message_id: 20 }); await jump;
  assert.equal(rendered[0].focus_message_id, 20);
  assert.equal(scrolls.length, 1);
  const refresh = context.openChat(7, true, false);
  assert.equal(requests.length, 2);
  requests[1].resolve({ chat: { id: 7 }, messages: [{ id: 20 }], focus_message_id: 20 }); await refresh;
});
