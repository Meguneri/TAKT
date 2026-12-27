import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { initNotificationIndicators } from './helpers/client-workflows.mjs';
import { chatNotificationsSource, clientRequestsSource, clientStateSource, notificationPolicyBindings, notificationPreferencesSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import { conversationLifecycleSection, lifecycleBindings } from './helpers/conversation-lifecycle-context.mjs';
import { initEventRouter } from './helpers/realtime-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const listSource = readFileSync(new URL('../static/js/conversation-list.js', import.meta.url), 'utf8');
const source = messengerAssemblySource;
const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
const nativeDeliverySource = readFileSync(new URL('../static/js/native-notifications.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const nativeDeliverySection = (start, end) => {
  const from = nativeDeliverySource.indexOf(start);
  const to = end === '  const pushKeyMatches =' ? nativeDeliverySource.indexOf('  return {\n', from) : nativeDeliverySource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Missing native delivery section');
  return 'var getSoundsEnabled = () => soundsEnabled;\n' + nativeDeliverySource.slice(from, to);
};
const composerReplySource = readFileSync(new URL('../static/js/composer-reply.js', import.meta.url), 'utf8');
const mediaPickerSource = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const composerControls = readFileSync(new URL('../static/js/composer-controls.js', import.meta.url), 'utf8');
const mobileLayout = readFileSync(new URL('../static/js/mobile-layout.js', import.meta.url), 'utf8');
const localPresenceSource = readFileSync(new URL('../static/js/local-presence.js', import.meta.url), 'utf8');
const section = (start, end, code = source) => {
  const from = code.indexOf(start), to = code.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing function ${start}`);
  return code.slice(from, to);
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

function notificationHarness() {
  const notifications = [], sounds = [], refreshes = [], previews = [];
  const attributes = {}, icon = {};
  const button = { hidden: true, setAttribute: (key, value) => { attributes[key] = value; },
    querySelector: () => ({ setAttribute: (key, value) => { icon[key] = value; } }) };
  const chats = [{ id: 7, feed_key: 'memes', read_only: true, notification_mode: 'muted' }, { id: 8, kind: 'direct' }];
  const context = vm.createContext({
    serverState: { current_user: { id: 1, username: 'reader' }, chats },
    activeChatId: 7, renderedChatId: 7, currentView: 'feeds', latestTabSender: '',
    conversationCache: new Map(chats.map((chat) => [chat.id, { chat: { ...chat } }])),
    conversationDirty: new Set(), remoteTypingByChat: new Map(), currentCall: null,
    app: { querySelector: () => button, querySelectorAll: () => [], classList: { contains: () => true } }, tr: (ru) => ru,
    applyRealtimeMessagePreview: (event) => { previews.push(event.chat_id); return false; }, invalidatePeerProfilePages() {},
    scheduleRealtimeRefresh: (...flags) => refreshes.push(flags), conversationCanMarkRead: () => false,
    syncAppBadge() {}, syncTabNotification() {},
    nativeNotificationsSupported: () => true, nativeFcmSupported: () => false,
    packagedDesktop: true, packagedMac: false, pinterestActive: false, presenceSurfaceActive: () => false,
    playIncomingRealtimeSound: () => sounds.push('standalone'), playSound: (kind) => sounds.push(kind), animateBrandMessage() {},
    showNativeNotification: async (...args) => { notifications.push(args); if (args[4]) sounds.push('toast'); return true; },
    messageSummaryText: message => message.body,
  });
  context.realtime = context;
  vm.runInContext(`${notificationPolicyBindings + workflowSection(chatNotificationsSource, "  const syncFeedNotificationControl =", "  return { syncFeedNotificationControl")}
    ${initEventRouter}
    globalThis.api = { syncFeedNotificationControl, applyChatNotificationMode, preserveAcknowledgedNotificationModes,
      flushDeferredChatNotifications, handleRealtimeEvents };`, context);
  const message = (chatId, body = 'Новое сообщение') => ({ kind: 'message', chat_id: chatId,
    payload: { sender_id: 2, sender: 'Источник', body } });
  return { context, api: context.api, chats, notifications, sounds, refreshes, previews, button, attributes, icon, message };
}

test('multi-chat catch-up indexes the chat list after its first lookup', async () => {
  const h = notificationHarness();
  const ids = Array.from({ length: 100 }, (_, index) => index + 200);
  h.chats.push(...ids.map(id => ({ id, last_message_id: id + 1 })));
  const find = h.chats.find;
  let scans = 0;
  h.chats.find = function (...args) { scans++; return find.apply(this, args); };
  h.context.scheduleTypingExpiry = () => {};
  await h.api.handleRealtimeEvents(ids.map(id => ({
    kind: 'typing', chat_id: id, payload: { user_id: 2, typing: true },
  })));
  assert.equal(scans, 1);
  assert.equal(h.context.remoteTypingByChat.size, 100);
  assert.equal(h.context.remoteTypingByChat.get(ids[99]).get(2).after_message_id, ids[99] + 1);
});

test('bursts refresh typing and profile previews once per chat while keeping the final typing state', async () => {
  const h = notificationHarness();
  const profiles = [], cards = [], typingTimers = [];
  let headerUpdates = 0;
  h.context.currentView = 'chats';
  h.context.invalidatePeerProfilePages = id => profiles.push(Number(id));
  h.context.syncChatCardStatus = id => cards.push(id);
  h.context.refreshHeaderStatus = () => { headerUpdates++; };
  h.context.scheduleTypingExpiry = () => typingTimers.push(true);
  const typing = (chatId, enabled) => ({ kind: 'typing', chat_id: chatId, payload: { user_id: 2, typing: enabled } });
  await h.api.handleRealtimeEvents([
    h.message(7), typing(7, true), h.message('7'), typing(7, false), typing(8, true), h.message(8),
  ]);
  assert.deepEqual(profiles, [7, 8]);
  assert.deepEqual(cards, [7, 8]);
  assert.equal(headerUpdates, 1);
  assert.equal(typingTimers.length, 1);
  assert.equal(h.context.remoteTypingByChat.has(7), false);
  assert.equal(h.context.remoteTypingByChat.get(8).get(2).typing, true);
});

test('reaction events notify through the existing Windows path without changing message previews', async () => {
  const h = notificationHarness();
  const reaction = {kind:'chat',chat_id:8,payload:{action:'reaction-notification',type:'reaction',sender_id:2,sender:'Антон',body:'❤️ Реакция на ваше сообщение',mentioned:false}};
  await h.api.handleRealtimeEvents([reaction]);
  assert.equal(h.notifications.length,1);assert.match(h.notifications[0][1],/❤️/);
  assert.deepEqual(h.sounds,['toast']);assert.deepEqual(h.previews,[]);
  h.api.applyChatNotificationMode(8,'muted');
  await h.api.handleRealtimeEvents([reaction]);assert.equal(h.notifications.length,1);
  h.api.applyChatNotificationMode(8,'mentions');
  await h.api.handleRealtimeEvents([reaction]);assert.equal(h.notifications.length,1);
  h.api.applyChatNotificationMode(8,'all');
  h.context.activeChatId=8;h.context.presenceSurfaceActive=()=>true;
  await h.api.handleRealtimeEvents([reaction]);assert.equal(h.notifications.length,1);
});

test('feed and personal chat notification controls expose mute mode while keeping calls and Saved controls', () => {
  const h = notificationHarness();
  h.api.syncFeedNotificationControl(h.chats[0]);
  assert.equal(h.button.hidden, false); assert.equal(h.icon.href, '#icon-bell-off');
  assert.match(h.attributes['aria-label'], /выключены/);
  h.api.applyChatNotificationMode(7, 'all');
  assert.equal(h.icon.href, '#icon-bell'); assert.match(h.button.title, /включены/);
  assert.equal(h.context.conversationCache.get(7).chat.notification_mode, 'all');
  assert.equal(h.chats[0].read_only, true);
  h.api.syncFeedNotificationControl(h.chats[1]); assert.equal(h.button.hidden, false);
  assert.equal(h.icon.href, '#icon-bell');
  h.context.activeChatId = 8;
  h.api.applyChatNotificationMode(8, 'muted');
  assert.equal(h.icon.href, '#icon-bell-off');
  h.api.syncFeedNotificationControl({id: 9, saved: true}); assert.equal(h.button.hidden, true);
  assert.match(html, /data-action="call"[^>]*aria-label="Позвонить"/);
  assert.match(html, /data-action="notifications" data-feed-notifications hidden/);
  assert.match(html, /class="header-menu"[\s\S]*data-action="notifications">Уведомления/);
});

test('muted feeds update history without native alerts and ordinary chats keep their single Windows alert', async () => {
  const h = notificationHarness();
  await h.api.handleRealtimeEvents([h.message(7)]);
  assert.equal(h.notifications.length, 0); assert.equal(h.sounds.length, 0);
  assert.deepEqual(h.previews, [7]); assert.equal(h.context.conversationDirty.has(7), true);
  assert.ok(h.refreshes.length > 0);
  delete h.chats[0].notification_mode;
  await h.api.handleRealtimeEvents([h.message(7)], { previousNotification: { chat_id: 7, body: 'deferred', _playSound: true } });
  assert.equal(h.notifications.length, 0, 'legacy cached feeds stay muted until their settings load');
  await h.api.handleRealtimeEvents([h.message(8, 'Обычный чат'), h.message(7, 'Тихая лента')]);
  assert.equal(h.notifications.length, 1); assert.equal(h.notifications[0][1], 'Обычный чат');
  assert.deepEqual(h.sounds, ['toast']);
});

test('muted feeds and people do not raise the desktop badge or tab alert and retain unread history', async () => {
  const badges = [], document = { title: '' };
  const chats = [{ id: 8, kind: 'direct', unread_count: 2 },
    { id: 7, feed_key: 'news', notification_mode: 'muted', unread_count: 9 },
    { id: 9, feed_key: 'memes', unread_count: 5 },
    { id: 10, kind: 'direct', notification_mode: 'muted', unread_count: 4 }];
  const context = vm.createContext({document, serverState: {chats}, latestTabSender: '', tr: ru => ru,
    window: {__TAURI__: {core: {invoke: async (command, payload) => badges.push({command, ...payload})}}}});
  const { syncTabNotification, syncAppBadge } = initNotificationIndicators(context);
  const sync = async () => { syncTabNotification(); await syncAppBadge(); };
  await sync();
  assert.equal(badges.at(-1).count, 2);
  assert.match(document.title, /^\(2\)/);
  assert.deepEqual(chats.map(chat => chat.unread_count), [2, 9, 5, 4]);
  chats[0].unread_count = 0;
  await sync();
  assert.equal(badges.at(-1).count, 0); assert.equal(document.title, 'Такт');
  chats[2].notification_mode = 'all';
  await sync();
  assert.equal(badges.at(-1).count, 5);
  assert.match(document.title, /^\(5\)/);
});

test('feed chat-list opt-in persists per account and ordinary chats remain listed', () => {
  const stored = new Map();
  const create = () => {
    const context = vm.createContext({serverState: {current_user: {id: 1}}, currentView: 'feeds',
      localStorage: {getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value)},
      renderChats() {}});
    context.getState = () => context.serverState;
    context.getCurrentView = () => context.currentView;
    vm.runInContext(`${section('  const feedChatListFallback =', '  const { renderChats, renderSpaces } =', listSource)}
      globalThis.preferences = {chatShownInChats, setFeedShownInChats};`, context);
    return context;
  };
  const h = create(), news = {id: 7, feed_key: 'news', unread_count: 5}, memes = {id: 9, feed_key: 'memes'};
  assert.equal(h.preferences.chatShownInChats(news), false);
  assert.equal(h.preferences.chatShownInChats(memes), false);
  assert.equal(h.preferences.chatShownInChats({id: 8, kind: 'direct'}), true);
  assert.equal(h.preferences.setFeedShownInChats('news', true), true);
  assert.equal(h.preferences.chatShownInChats(news), true);
  assert.equal(h.preferences.chatShownInChats(memes), false);
  h.serverState.current_user.id = 2;
  assert.equal(h.preferences.chatShownInChats(news), false);
  h.serverState.current_user.id = 1;
  assert.equal(create().preferences.chatShownInChats(news), true);
  h.preferences.setFeedShownInChats('news', false);
  assert.equal(create().preferences.chatShownInChats(news), false);
  assert.equal(news.unread_count, 5, 'List visibility must not mark a feed as read');
});

test('a blocked local preference store preserves the chosen feed visibility for this session', () => {
  const context = vm.createContext({serverState: {current_user: {id: 1}}, currentView: 'feeds',
    localStorage: {getItem: () => '0', setItem: () => {throw new Error('Storage unavailable');}}, renderChats() {}});
  context.getState = () => context.serverState;
  context.getCurrentView = () => context.currentView;
  vm.runInContext(`${section('  const feedChatListFallback =', '  const { renderChats, renderSpaces } =', listSource)}
    globalThis.preferences = {chatShownInChats, setFeedShownInChats};`, context);
  assert.equal(context.preferences.setFeedShownInChats('news', true), false);
  assert.equal(context.preferences.chatShownInChats({feed_key: 'news'}), true);
  context.serverState.current_user.id = 2;
  assert.equal(context.preferences.chatShownInChats({feed_key: 'news'}), false);
});

test('a muted personal chat updates its history without sound or popup and can be enabled again', async () => {
  const h = notificationHarness();
  h.api.applyChatNotificationMode(8, 'muted');
  await h.api.handleRealtimeEvents([h.message(8)]);
  assert.equal(h.notifications.length, 0); assert.equal(h.sounds.length, 0);
  assert.deepEqual(h.previews, [8]); assert.equal(h.context.conversationDirty.has(8), true);
  h.api.applyChatNotificationMode(8, 'all');
  await h.api.handleRealtimeEvents([h.message(8)]);
  assert.equal(h.notifications.length, 1); assert.equal(h.sounds.length, 1);
});

test('fallback inbox notifications respect personal mute and do not replay messages after enabling', () => {
  const h = notificationHarness(), shown = [];
  h.chats[0].notification_mode = 'muted';
  h.chats[1].notification_mode = 'all';
  const Notification = class {
    static permission = 'granted';
    constructor(title, options) { shown.push({title, ...options}); }
  };
  Object.assign(h.context, {document: {hidden: true}, window: {Notification}, Notification,
    backgroundPushEnabled: false, lastKnownInboxIds: new Set(['older:1']), appIconUrl: '/icon'});
  h.context.serverState.inbox = [
    {id: 1, message_id: 10, chat_id: 7, status: 'active', title: 'Muted feed', body: 'quiet'},
    {id: 2, message_id: 11, chat_id: 8, status: 'active', title: 'Allowed person', body: 'allowed'},
  ];
  vm.runInContext(`const session = globalThis; const hasBackgroundPush = () => backgroundPushEnabled;
    globalThis.inbox = () => {${workflowSection(clientStateSource, '    const currentIds = new Set(session.serverState.inbox', '    lastKnownInboxIds = currentIds;')}
    lastKnownInboxIds = currentIds;};`, h.context);
  h.context.inbox(); assert.equal(shown.length, 1); assert.equal(shown[0].body, 'allowed');
  h.chats[1].notification_mode = 'muted';
  h.context.serverState.inbox[1].message_id = 12;
  h.context.inbox(); assert.equal(shown.length, 1);
  h.chats[1].notification_mode = 'all';
  h.context.inbox(); assert.equal(shown.length, 1, 'Enabling must not replay already synchronized messages');
  h.context.serverState.inbox[1].message_id = 13;
  h.context.inbox(); assert.equal(shown.length, 2);
});

test('muting a feed during native portrait I/O cancels the queued popup and its fallback sound', async () => {
  const h = notificationHarness(), portrait = deferred(), calls = [];
  Object.assign(h.context, {
    soundsEnabled: true, nativeUpdateState: () => ({ installed_version: '0.8.125' }),
    nativeNotificationInvoke: () => async (command, payload) => { calls.push({ command, ...payload }); return true; },
    nativeNotificationsOptedOut: () => false, nativeNotificationPermission: async () => 'granted',
    nativeNotificationAvatar: () => portrait.promise, waitForNotification: operation => operation,
    window: { setTimeout, clearTimeout },
  });
  vm.runInContext(nativeDeliverySection('  const boundedNativeNotificationAvatar =', '  const requireNotificationTestDelivery ='), h.context);
  h.api.applyChatNotificationMode(7, 'all');
  await h.api.handleRealtimeEvents([h.message(7)]);
  await new Promise(resolve => setImmediate(resolve));
  h.api.applyChatNotificationMode(7, 'muted');
  portrait.resolve('avatar');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0, 'A popup queued before mute must not appear after the save');
  assert.equal(h.sounds.length, 0, 'Suppressing a popup must not trigger the fallback sound');
  await h.api.handleRealtimeEvents([h.message(8)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'Ordinary chat delivery remains enabled');
  assert.equal(calls[0].command, 'show_native_notification');
  assert.equal(calls[0].chatId, 8);
  assert.equal(calls[0].sound, true);
});

test('mentions notify only on exact username and another-device mute applies before the next message', async () => {
  const h = notificationHarness();
  h.api.applyChatNotificationMode(7, 'mentions');
  for (const body of ['@reader2', 'x@reader', '@reader_name', 'обычный мем']) await h.api.handleRealtimeEvents([h.message(7, body)]);
  assert.equal(h.notifications.length, 0);
  await h.api.handleRealtimeEvents([h.message(7, 'Привет, @ReAdEr!')]);
  assert.equal(h.notifications.length, 1);
  await h.api.handleRealtimeEvents([{ kind: 'chat', chat_id: 7,
    payload: { action: 'notification-settings-changed', mode: 'muted' } }, h.message(7, '@reader новый мем')]);
  assert.equal(h.chats[0].notification_mode, 'muted'); assert.equal(h.notifications.length, 1);
  h.api.applyChatNotificationMode(7, 'all');
  await h.api.handleRealtimeEvents([h.message(7), { kind: 'chat', chat_id: 7,
    payload: { action: 'notification-settings-changed', mode: 'muted' } }]);
  assert.equal(h.notifications.length, 1, 'mute cancels an alert deferred earlier in the same event page');
});

test('muting the last chat in an event page does not discard an earlier eligible chat alert', async () => {
  const h = notificationHarness();
  h.api.applyChatNotificationMode(7, 'all');
  await h.api.handleRealtimeEvents([h.message(8, 'Keep this alert'), h.message(7, 'Now muted'),
    { kind: 'chat', chat_id: 7, payload: { action: 'notification-settings-changed', mode: 'muted' } }]);
  assert.equal(h.notifications.length, 1);
  assert.equal(h.notifications[0][1], 'Keep this alert');
  assert.deepEqual(h.sounds, ['toast']);
});

test('a muted earlier chat and a visible conversation produce neither popup nor sound', async () => {
  const h = notificationHarness();
  h.api.applyChatNotificationMode(7, 'all');
  h.context.activeChatId = 8; h.context.presenceSurfaceActive = () => true;
  await h.api.handleRealtimeEvents([h.message(7, 'Muted other chat'), h.message(8, 'Visible chat'),
    { kind: 'chat', chat_id: 7, payload: { action: 'notification-settings-changed', mode: 'muted' } }]);
  assert.equal(h.notifications.length, 0);
  assert.deepEqual(h.sounds, []);
  assert.deepEqual(h.previews, [7, 8], 'Both conversations still receive their messages');
});

test('saving feed notification settings applies muted mode to the active chat and cache immediately', async () => {
  const h = notificationHarness();
  let save; const requests = [];
  Object.assign(h.context, {
    notificationPreferencesReady: true, notificationSettingsRequest: 3,
    notificationPreferences: { chat: { id: 7 } }, notificationSettingsChatId: 7,
    chatNotificationMode: { value: 'muted' }, quietEnabled: { checked: true }, quietStart: { value: '23:00' }, quietEnd: { value: '07:00' },
    notificationsDialog: { close() {} }, showToast() {},
    notificationSettingsForm: { addEventListener(_type, handler) { save = handler; }, querySelector: () => ({ disabled: false }) },
    requestNotificationJson: async (url, options) => { requests.push({ url, payload: JSON.parse(options.body) }); return { event_cursor: 200 }; },
  });
  h.api.applyChatNotificationMode(7, 'all');
  vm.runInContext(workflowSection(notificationPreferencesSource, "    notificationSettingsForm.addEventListener('submit'", '  return { renderNotificationDeviceState').trimEnd().slice(0, -2), h.context);
  await save({ preventDefault() {} });
  assert.equal(requests[0].payload.chat_id, 7); assert.equal(requests[0].payload.chat_mode, 'muted');
  assert.equal(requests[0].payload.quiet_enabled, true); assert.equal(requests[0].payload.quiet_start, '23:00');
  assert.equal(h.chats[0].notification_mode, 'muted');
  assert.equal(h.context.conversationCache.get(7).chat.notification_mode, 'muted');
  await h.api.handleRealtimeEvents([{ id: 100, kind: 'chat', chat_id: 7,
    payload: { action: 'notification-settings-changed', mode: 'all' } }]);
  assert.equal(h.chats[0].notification_mode, 'muted', 'A delayed event cannot reverse the acknowledged save.');
  const oldState = { current_user: { id: 1 }, event_cursor: 150, chats: [{ id: 7, notification_mode: 'all' }] };
  h.api.preserveAcknowledgedNotificationModes(oldState);
  assert.equal(oldState.chats[0].notification_mode, 'muted');
  h.context.stateCommittedEventCursor = 300;
  await h.api.handleRealtimeEvents([{ id: 250, kind: 'chat', chat_id: 7,
    payload: { action: 'notification-settings-changed', mode: 'all' } }]);
  assert.equal(h.chats[0].notification_mode, 'muted', 'A committed snapshot also fences old preference events.');
  h.api.applyChatNotificationMode(7, 'all', 351);
  h.api.applyChatNotificationMode(7, 'muted', 350);
  assert.equal(h.chats[0].notification_mode, 'all', 'A delayed save acknowledgement cannot undo a newer device event.');
});

test('unknown chats wait for metadata and still alert on the first ordinary message', async () => {
  const h = notificationHarness();
  await h.api.handleRealtimeEvents([h.message(99, 'first feed'), h.message(100, 'first ordinary')]);
  assert.equal(h.notifications.length, 0); assert.equal(h.sounds.length, 0);
  h.chats.push({ id: 99, feed_key: 'news', notification_mode: 'muted' }, { id: 100, kind: 'direct', notification_mode: 'all' });
  h.api.flushDeferredChatNotifications();
  assert.equal(h.notifications.length, 1); assert.equal(h.notifications[0][1], 'first ordinary');
  assert.deepEqual(h.sounds, ['toast']);
  h.api.flushDeferredChatNotifications();
  assert.equal(h.notifications.length, 1, 'Resolved events alert only once.');
  await h.api.handleRealtimeEvents([h.message(101, '@reader reply'), h.message(101, 'later ordinary text')]);
  h.chats.push({ id: 101, kind: 'group', notification_mode: 'mentions' });
  h.api.flushDeferredChatNotifications();
  assert.equal(h.notifications.length, 2); assert.equal(h.notifications[1][1], '@reader reply');
});

test('unknown chats remain in the single Windows catchup notification after their metadata arrives', async () => {
  const h = notificationHarness();
  Object.assign(h.context, { catchupNotification: null, catchupNotificationTimer: 0,
    window: { clearTimeout() {}, setTimeout: () => { throw new Error('No timer while the server advertises further pages'); } }, flushCatchupNotification() {} });
  vm.runInContext('realtimeCatchingUp = true;', h.context);
  await h.api.handleRealtimeEvents([h.message(99, 'overnight first')], { deferNotification: true });
  h.chats.push({ id: 99, kind: 'direct', notification_mode: 'all' });
  await h.api.flushDeferredChatNotifications();
  assert.equal(h.notifications.length, 0);
  const latest = await h.api.handleRealtimeEvents([h.message(8, 'overnight last')], {
    deferNotification: true, previousNotification: h.context.catchupNotification });
  await h.api.handleRealtimeEvents([], { previousNotification: latest });
  assert.equal(h.notifications.length, 1); assert.equal(h.notifications[0][1], 'overnight last');
});

test('a full-body mention signal survives short realtime previews and deferred notification copies', async () => {
  const h = notificationHarness();
  h.api.applyChatNotificationMode(7, 'mentions');
  const message = h.message(7, 'A short preview with no username');
  message.payload.mentioned = true;
  const notification = await h.api.handleRealtimeEvents([message], { deferNotification: true });
  assert.equal(h.notifications.length, 0);
  await h.api.handleRealtimeEvents([], { previousNotification: notification });
  assert.equal(h.notifications.length, 1);
  message.payload.mentioned = false; message.payload.body = '@reader2';
  await h.api.handleRealtimeEvents([message]);
  assert.equal(h.notifications.length, 1);
});

test('state, realtime and subscription requests advertise feed support through native transport', async () => {
  const requests = [];
  const context = vm.createContext({
    Headers, FormData, cachedStartupPending: false, startupViewGeneration: 0, csrfToken: 'csrf', deviceId: 'device', deviceLabel: 'Windows', devicePublicKey: '',
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => ({}) };
    },
  });
  vm.runInContext(`${'const session = globalThis; const getDevicePublicKey = () => globalThis.devicePublicKey;\n' + workflowSection(clientRequestsSource, "  let passwordChange =", "  const startupJsonRequests =")}globalThis.request = requestJson;`, context);
  for (const url of ['/api/state', '/api/events?cursor=1', '/api/feeds/news/subscribe']) {
    await context.request(url);
  }
  for (const { options } of requests) {
    assert.equal(options.headers.get('X-Takt-Features'), 'feeds-v1,group-policy-v1');
    assert.equal(options.headers.get('X-Takt-Device-Id'), 'device');
    assert.equal(options.headers.get('X-CSRF-Token'), 'csrf');
  }
});

test('feed composer is read-only and ordinary Android input stays enabled during a send', () => {
  const classes = new Set(), notice = { hidden: true }, attributes = {};
  const composer = { classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } } };
  const context = vm.createContext({
    serverState: { current_user: { id: 1 }, chats: [{ id: 7, kind: 'group', feed_key: 'news' }, { id: 8, kind: 'direct' }] },
    activeChatId: 7, cachedStartupPending: false, cachedStartupLocalReady: true, messageInput: { value: 'text' }, composerSpelling: { sync() {} },
    composerDraftAttachments: () => [], composerCharacterCount: {hidden:true, textContent:'', classList:{toggle(){}}}, messageTextLimit: 12000,
    composerRow: { classList: { toggle() {} } }, composerSendLocks: new Set(['1:8']),
    composerKey: (id) => `1:${id}`, localComposerDrafts: new Map(),
    sendButton: { addEventListener() {}, setAttribute(key, value) { attributes[key] = value; } }, tr: (ru) => ru,
    app: { querySelector: (selector) => selector === '.composer' ? composer : selector === '[data-feed-notice]' ? notice : { toggleAttribute() {} } },
  });
  context.window = {};
  vm.runInContext(composerControls, context);
  context.messageInput.setAttribute = (key, value) => { attributes[key] = value; };
  context.sync = context.window.TaktComposerControls({
    ...context, getState: () => context.serverState, getChatId: () => context.activeChatId,
    getReply: () => null, isReady: () => context.cachedStartupLocalReady,
  }).syncComposerState;
  context.sync();
  assert.equal(context.messageInput.disabled, true);
  assert.equal(context.sendButton.disabled, true);
  assert.equal(notice.hidden, false);
  assert.equal(classes.has('is-read-only'), true);
  context.serverState.chats.push({id:9, kind:'group', read_only:true, current_role:'restricted'});
  context.activeChatId = 9;
  context.sync();
  assert.equal(context.messageInput.disabled, true);
  assert.equal(context.sendButton.disabled, true);
  assert.match(notice.textContent, /только чтение/);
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
  vm.runInContext(`${section('  const syncMobileNavigationHeight =', '  const syncMobilePanelAccessibility =', mobileLayout)}globalThis.sync = syncMobileNavigationHeight;`, context);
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
  context.getState = () => context.serverState;
  context.getCurrentView = () => context.currentView;
  context.getNavigationEpoch = () => context.historyNavigationEpoch;
  vm.runInContext(`${section('  const subscribeFeed =', '  const renderCalls =', listSource)}globalThis.subscribe = subscribeFeed;`, context);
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
  vm.runInContext(`${lifecycleBindings}${conversationLifecycleSection('  const renderNoActiveChat =', '  const closeActiveConversation =')}globalThis.render = renderNoActiveChat;`, context);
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
  vm.runInContext(`${workflowStateBindings + workflowSection(clientStateSource, "  const captureCurrentList =", "  let stateRequestSequence =")}globalThis.sameView = (a, b, view) => sameListData(captureCurrentList(a, view), captureCurrentList(b, view));`, context);
  const first = { chats: [{ id: 1, kind: 'group' }], feeds: [{ key: 'news', subscribed: false }] };
  const subscribed = { chats: [...first.chats, { id: 2, kind: 'group', feed_key: 'news' }], feeds: [{ key: 'news', subscribed: true }] };
  assert.equal(context.sameView(first, subscribed, 'feeds'), false);
  assert.equal(context.sameView(first, subscribed, 'spaces'), true);
  assert.equal(context.sameView(first, subscribed, 'chats'), false);
});

test('unchanged list snapshots can be skipped while order, unread counts and nested media still trigger updates', () => {
  const context = vm.createContext({ currentView: 'chats', currentInboxFilter: 'all', currentLocale: 'ru' });
  vm.runInContext(`${workflowStateBindings + workflowSection(clientStateSource, "  const captureCurrentList =", "  let stateRequestSequence =")}
    globalThis.sameView = (a, b) => sameListData(captureCurrentList(a), captureCurrentList(b));`, context);
  const initial = { chats: [{ id: 1, last_attachment: { id: 3, width: 100 }, unread_count: 1 }, { id: 2 }] };
  assert.equal(context.sameView(initial, structuredClone(initial)), true);
  assert.equal(context.sameView(initial, { chats: [...initial.chats].reverse() }), false);
  const updated = structuredClone(initial);
  updated.chats[0].last_attachment.width = 563;
  assert.equal(context.sameView(initial, updated), false);
  updated.chats[0].last_attachment.width = 100;
  updated.chats[0].unread_count = 0;
  assert.equal(context.sameView(initial, updated), false);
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
  const forwarding = readFileSync(new URL('../static/js/message-forwarding.js', import.meta.url), 'utf8');
  const elements = { '[data-forward-dialog]': context.forwardDialog, '[data-forward-preview]': context.forwardPreview,
    '[data-forward-list]': context.forwardList };
  context.window = {};
  vm.runInContext(forwarding, context);
  const { openForwardDialog } = context.window.TaktMessageForwarding({
    ...context, app: {querySelector: selector => elements[selector]}, getState: () => context.serverState,
  });
  openForwardDialog({ id: 22, body: 'Мем', chat_id: 4 });
  assert.deepEqual(buttons.map((button) => button.dataset.forwardChatId), [1, 2, 5]);
  assert.equal(buttons[2].disabled, true, 'The existing blocked-contact restriction remains');
  assert.equal(context.forwardPreview.textContent, 'Мем');
});

test('read-only feeds reject stale reply and media picker actions before creating composer state', async () => {
  const context = vm.createContext({
    serverState: { chats: [{ id: 7, feed_key: 'memes' }] }, activeChatId: 7, replyTarget: null, window: {},
  });
  vm.runInContext(`${composerReplySource}
    const getState = () => serverState, getChatId = () => activeChatId;
    const { showReplyTarget } = window.TaktComposerReply({ getState, getChatId, setReplyTarget: (value) => { replyTarget = value; } });
    ${section('  const openMediaPicker =', '  const hasHotsEmoji =', mediaPickerSource)}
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
  vm.runInContext(`${localPresenceSource.slice(localPresenceSource.indexOf('  const publishTyping ='), localPresenceSource.indexOf('  const stopTyping ='))}const getState = () => serverState; globalThis.publish = publishTyping;`, context);
  await context.publish(7, true); await context.publish(7, false);
  assert.deepEqual(requests, []);
  await context.publish(8, true); await context.publish(8, false);
  assert.deepEqual(requests, [{ url: '/api/chats/8/typing', typing: true }, { url: '/api/chats/8/typing', typing: false }]);
});
