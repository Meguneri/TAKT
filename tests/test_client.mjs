import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { initNotificationIndicators, notificationIndicatorsSource, accountActionsSource, chatNotificationsSource, clientRequestsSource, clientSessionSource, clientStateSource, clientStorageSource, notificationPolicyBindings, notificationPreferencesSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import { conversationLifecycleSection, lifecycleBindings } from './helpers/conversation-lifecycle-context.mjs';
import { initEventRouter, initRealtimePreview, realtimeEventRouter } from './helpers/realtime-context.mjs';
import { initRealtime, initRefresh, initRealtimeMessages, realtimeMessages, realtimeRefresh, realtimeTransport } from './helpers/realtime-context.mjs';
import { imageSources, mediaPreviews, avatars } from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = messengerAssemblySource;
const appChromeSource = readFileSync(new URL('../static/js/app-chrome.js', import.meta.url), 'utf8');
const bootSource = readFileSync(new URL('../static/js/boot-ui.js', import.meta.url), 'utf8');
const platformSource = readFileSync(new URL('../static/js/client-platform.js', import.meta.url), 'utf8');
const messageSearchModule = readFileSync(new URL('../static/js/message-search.js', import.meta.url), 'utf8');
const draftsSource = readFileSync(new URL('../static/js/composer-drafts.js', import.meta.url), 'utf8');
const sendSource = readFileSync(new URL('../static/js/composer-send.js', import.meta.url), 'utf8');
const nativeVideoSource = readFileSync(new URL('../static/js/native-video-source.js', import.meta.url), 'utf8');
const downloadSource = readFileSync(new URL('../static/js/media-download.js', import.meta.url), 'utf8');
const gallerySource = readFileSync(new URL('../static/js/media-gallery.js', import.meta.url), 'utf8');
const linkInteractionsSource = readFileSync(new URL('../static/js/message-link-interactions.js', import.meta.url), 'utf8');
const clientLifecycleSource = readFileSync(new URL('../static/js/client-lifecycle.js', import.meta.url), 'utf8');
const appDialogsSource = readFileSync(new URL('../static/js/app-dialogs.js', import.meta.url), 'utf8');
const popoversSource = readFileSync(new URL('../static/js/popovers.js', import.meta.url), 'utf8');
const messagePreviewsSource = readFileSync(new URL('../static/js/message-previews.js', import.meta.url), 'utf8');
const mediaDimensionsSource = readFileSync(new URL('../static/js/media-dimensions.js', import.meta.url), 'utf8');
const settingsCommandsSource = readFileSync(new URL('../static/js/settings-commands.js', import.meta.url), 'utf8');
const conversationCommandsSource = readFileSync(new URL('../static/js/conversation-commands.js', import.meta.url), 'utf8');
const interactionsSource = readFileSync(new URL('../static/js/messenger-interactions.js', import.meta.url), 'utf8');
const cacheSettingsSource = readFileSync(new URL('../static/js/cache-settings.js', import.meta.url), 'utf8');
const linksSource = readFileSync(new URL('../static/js/message-links.js', import.meta.url), 'utf8');
const previewsSource = readFileSync(new URL('../static/js/link-previews.js', import.meta.url), 'utf8');
const inlineSource = readFileSync(new URL('../static/js/inline-video.js', import.meta.url), 'utf8');
const uploadSource = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const attachmentsSource = readFileSync(new URL('../static/js/composer-attachments.js', import.meta.url), 'utf8');
const localizationSource = readFileSync(new URL('../static/js/localization.js', import.meta.url), 'utf8');
const appearanceControls = readFileSync(new URL('../static/js/appearance-controls.js', import.meta.url), 'utf8');
const menusSource = readFileSync(new URL('../static/js/conversation-menus.js', import.meta.url), 'utf8');
const inlineEditSource = readFileSync(new URL('../static/js/inline-message-edit.js', import.meta.url), 'utf8');
const updaterSource = readFileSync(new URL('../static/js/app-update-ui.js', import.meta.url), 'utf8');
const motionSource = readFileSync(new URL('../static/js/messenger-motion.js', import.meta.url), 'utf8');
const queueSource = readFileSync(new URL('../static/js/outbox-queue.js', import.meta.url), 'utf8');
const outboxMessagesSource = readFileSync(new URL('../static/js/outbox-messages.js', import.meta.url), 'utf8');
const readActivitySource = readFileSync(new URL('../static/js/read-activity.js', import.meta.url), 'utf8');
const localPresenceSource = readFileSync(new URL('../static/js/local-presence.js', import.meta.url), 'utf8');
const rowModuleSource = readFileSync(new URL('../static/js/message-rows.js', import.meta.url), 'utf8');
const renderSource = readFileSync(new URL('../static/js/conversation-render.js', import.meta.url), 'utf8');
const windowSource = readFileSync(new URL('../static/js/conversation-window.js', import.meta.url), 'utf8');
const viewportSource = readFileSync(new URL('../static/js/conversation-viewport.js', import.meta.url), 'utf8');
const historySource = readFileSync(new URL('../static/js/conversation-history.js', import.meta.url), 'utf8');
const cosmosSource = readFileSync(new URL('../static/js/cosmos-background.js', import.meta.url), 'utf8');
const videoPlayback = readFileSync(new URL('../static/js/video-playback.js', import.meta.url), 'utf8');
const appearanceSync = readFileSync(new URL('../static/js/appearance-sync.js', import.meta.url), 'utf8');
const messageSearch = readFileSync(new URL('../static/js/message-search.js', import.meta.url), 'utf8');
const cosmosSection = (start, end) => cosmosSource.slice(cosmosSource.indexOf(start), cosmosSource.indexOf(end, cosmosSource.indexOf(start)));
const keyboardSource = readFileSync(new URL('../static/js/messenger-keyboard.js', import.meta.url), 'utf8');
const historyControlsSource = readFileSync(new URL('../static/js/conversation-history-controls.js', import.meta.url), 'utf8');
const shortcutSource = readFileSync(new URL('../static/js/message-shortcuts.js', import.meta.url), 'utf8');
const composerReplySource = readFileSync(new URL('../static/js/composer-reply.js', import.meta.url), 'utf8');
const messageActionsSource = readFileSync(new URL('../static/js/message-actions.js', import.meta.url), 'utf8');
const composerInputSource = readFileSync(new URL('../static/js/composer-input.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const downloadsScript = readFileSync(new URL('../static/js/downloads.js', import.meta.url), 'utf8');
const downloadsHtml = readFileSync(new URL('../templates/downloads.html', import.meta.url), 'utf8');
const nativeTransport = readFileSync(new URL('../native-shell/native-transport.js', import.meta.url), 'utf8');
const nativeLib = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
const androidPushService = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/TaktFirebaseMessagingService.kt', import.meta.url), 'utf8');
const androidPushBridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/NativePushBridge.kt', import.meta.url), 'utf8');

test('macOS titlebar leaves distinct panes under traffic lights without a duplicate title', () => {
  const macConfig = JSON.parse(readFileSync(new URL('../src-tauri/tauri.macos.conf.json', import.meta.url), 'utf8'));
  const nativeCapabilities = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  const boot = readFileSync(new URL('../static/js/boot.js', import.meta.url), 'utf8');
  assert.equal(macConfig.app.windows[0].titleBarStyle, 'Overlay');
  assert.ok(nativeCapabilities.permissions.includes('core:window:allow-start-dragging'));
  assert.match(boot, /root\.dataset\.appShell === 'native'/);
  assert.match(boot, /root\.dataset\.nativePlatform = .*'macos'/s);
  assert.match(html, /class="mac-window-toolbar" data-tauri-drag-region/);
  assert.doesNotMatch(html, /class="mac-window-title"/);
  assert.match(html, /class="message-stage">[\s\S]*?class="cosmos-credit"/);
  assert.match(css, /\.mac-window-toolbar \{ display: none;/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.messenger-app \{ padding: 0; \}/);
  assert.doesNotMatch(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.app-shell \{[^}]*padding-top:/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.app-shell \{[^}]*--mac-rail-width: 88px;[^}]*grid-template-columns: var\(--mac-rail-width\)/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.nav-rail \{ padding-top: 41px; \}/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] :is\(\.list-panel, \.chat-panel\) \{ padding-top: 0; \}/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.mac-window-toolbar \{[^}]*width: 100%;/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] :is\(\.list-header-actions, \.chat-profile-trigger, \.chat-actions\) \{[^}]*z-index: 3;/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.rail-nav \{[^}]*max-width: 72px;/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.rail-icon \.ui-icon \{[^}]*width: 25px; height: 25px;/);
  assert.match(css, /html\[data-app-shell="native"\]\[data-native-platform="macos"\] \.rail-button small \{[^}]*font-size: 10\.5px;/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="cosmos"\] \.composer \{ background: rgba\(15, 12, 29, \.96\); \}/);
  assert.match(css, /\.cosmos-credit \{ position: absolute;[^}]*bottom: 8px; z-index: 0;/);
  assert.match(html, /data-settings-dialog[\s\S]*data-action="switch-account"[\s\S]*data-action="logout"/);
  assert.match(html, /data-profile-popover[\s\S]*data-action="switch-account"[\s\S]*data-action="logout"/);
  assert.match(accountActionsSource, /const switchAccount =[\s\S]*?persistDraft\(\)[\s\S]*?showAuth\(\)/);
  assert.match(accountActionsSource, /const cancelAccountSwitch =[\s\S]*?hideAuth\(\)/);
});

test('three separate header typing dots remain centered with a fixed in-chat overlay', () => {
  assert.match(css, /\.message-area \{[^}]*padding: 12px max\(16px, 3%\);/);
  assert.match(css, /\.message-area \{ padding: 24px clamp\(24px, 1\.8vw, 36px\); \}/);
  assert.match(css, /\.message-area \{ padding: 12px 10px; \}/);
  assert.match(css, /\.message-stage > \.message-area \{ padding-bottom: 17px; \}/);
  assert.match(presenceSource, /for \(let index = 0; index < 3; index \+= 1\) dots\.append/);
  assert.match(css, /\.chat-person > span\.is-typing \{ display: inline-flex; align-items: center;/);
  assert.match(css, /\.chat-person \.chat-header-typing-dots \{ flex: none; display: inline-flex; align-items: center;/);
  assert.match(css, /@keyframes takt-header-typing-dot/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.chat-header-typing-dots i \{ animation: none; opacity: 1; \} \}/);
  assert.doesNotMatch(css, /takt-typing-ellipsis|clip-path: inset\(0 100% 0 0\)/);
  assert.doesNotMatch(css, /\.chat-typing-indicator \{/);
  assert.match(css, /\.view-card-copy > \.chat-card-status\.is-typing, \.chat-person span\.is-typing \{ color: var\(--primary\); font-weight: 750; \}/);
});
test('sending keeps the Android composer enabled and preserves text typed during upload', () => {
  assert.match(composerControlsSource, /const disabled = contactBlocked \|\| readOnly \|\| !isReady\(\);/);
  assert.match(composerControlsSource, /if \(messageInput\.disabled !== disabled[\s\S]*?messageInput\.disabled = disabled;/);
  assert.match(composerControlsSource, /const sendDisabled = [^;]*\|\| preparing \|\| Boolean\(pending\);/);
  assert.match(composerControlsSource, /if \(sendButton\.disabled !== sendDisabled\) sendButton\.disabled = sendDisabled;/);
  assert.match(sendSource, /const sendingBody = messageInput\.value;/);
  assert.match(sendSource, /const remaining = composerTextAfterSend\(messageInput\.value, sendingBody\);/);
  const context = vm.createContext({ window: {} });
  vm.runInContext(`${draftsSource} globalThis.afterSend = window.TaktComposerDrafts({}).composerTextAfterSend;`, context);
  assert.equal(context.afterSend('уже отправлено', 'уже отправлено'), '');
  assert.equal(context.afterSend('уже отправлено\\', 'уже отправлено'), '\\');
  assert.equal(context.afterSend('уже отправлено новое', 'уже отправлено'), ' новое');
  assert.equal(context.afterSend('совсем новый текст', 'уже отправлено'), 'совсем новый текст');
});

test('Windows catch-up coalesces event pages and toast clicks navigate to the sender chat', () => {
  const nativeLib = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.match(realtimeTransport, /const catchingUp = Number\(payload\.latest_cursor \|\| 0\) > pageCursor;/);
  assert.match(realtimeTransport, /const deferNotification = catchingUp \|\| \(packagedDesktop && !packagedMac[\s\S]*?staleWindowsBatch \|\| Boolean\(realtime\.catchupNotification\)/);
  assert.match(realtimeTransport, /window\.setTimeout\(flushCatchupNotification, 2500\)/);
  assert.match(nativeLib, /notification = notification\.on_activated\(move \|_\|/);
  assert.match(nativeLib, /window\.dispatchEvent\(new CustomEvent\('takt-open-chat'/);
});

test('Windows wake-up sends only the last stale message across separate event responses, then sends fresh messages immediately', async () => {
  const timers = new Map(), delivered = [], handled = [];
  let nextTimer = 0, releaseRequest;
  const old = new Date(Date.now() - 60000).toISOString();
  const fresh = new Date().toISOString();
  const response = (id, created_at) => ({ events: [{ id, kind: 'message', created_at,
    payload: { sender_id: 2, sender: 'Peer', body: `Message ${id}` } }], cursor: id, latest_cursor: id });
  const responses = [response(1, old), response(2, old), response(3, old)];
  const context = vm.createContext({
    Date, Number, Boolean, AbortController, Math, Promise, cachedStartupPending: false,
    packagedDesktop: true, packagedMac: false,
    serverState: { current_user: { id: 1 } }, realtimeRunning: false, realtimeCursor: 0,
    realtimeConnected: false, realtimeReconnectPending: false, realtimeEverConnected: false,
    realtimeRetryMs: 500, realtimeAbort: null,
    window: { setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
      clearTimeout: id => timers.delete(id) },
    requestJson: () => responses.length ? Promise.resolve(responses.shift())
      : new Promise(resolve => { releaseRequest = resolve; }),
    waitForClientOperation: promise => promise,
    handleRealtimeEvents: async (events, { deferNotification, previousNotification }) => {
      const latest = events.at(-1)?.payload || previousNotification;
      handled.push({ body: latest?.body, deferNotification });
      if (latest && !deferNotification) delivered.push(latest.body);
      return latest;
    },
    schedulePoll() {}, recordOperationalMetric() {}, navigator: { onLine: true },
    wait: async () => {},
  });
  vm.runInContext(`globalThis.catchupNotification = null; globalThis.catchupNotificationTimer = 0;
    ${initRealtime}
    globalThis.start = startRealtime;`, context);
  context.start();
  for (let attempt = 0; attempt < 10 && handled.length < 3; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(handled.length, 3);
  assert.deepEqual(delivered, []);
  assert.equal(timers.size, 1);
  [...timers.values()][0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(delivered, ['Message 3']);
  releaseRequest(response(4, fresh));
  for (let attempt = 0; attempt < 10 && handled.length < 5; attempt++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(delivered, ['Message 3', 'Message 4']);
});

test('saved chat stays first but uses a compact unmarked card without descriptions', () => {
  const context = vm.createContext({
    tr: (ru) => ru,
    currentLocale: 'ru',
    formatTime: () => '',
    Date,
  });
  vm.runInContext(`const getLocale = () => currentLocale;
    ${section('  const formatPresence =', '  const syncHeaderPresence =', presenceSource)}
    globalThis.formatPresence = formatPresence;`, context);

  assert.equal(context.formatPresence({ saved: true, kind: 'direct' }), 'Личные заметки и файлы');
  const listSource = readFileSync(new URL('../static/js/conversation-cards.js', import.meta.url), 'utf8');
  assert.match(listSource, /chat\.saved[^\n]+is-saved/);
  assert.match(listSource, /if \(chat\.saved\) \{\s*copy\.append\(heading\);/);
  assert.doesNotMatch(listSource, /chat\.saved\s*\?\s*tr\('Сохраняйте важное'/);
  assert.match(listSource, /menu\.hidden = Boolean\(chat\.saved\)/);
  assert.match(presenceSource, /profileTrigger\.disabled = Boolean\(chat\.saved \|\| chat\.feed_key\)/);
  assert.match(menusSource, /if \(chat\?\.saved\) return;/);
  assert.match(realtimeEventRouter, /const ownMessage = Number\(event\.payload\?\.sender_id\) === Number\(serverState\.current_user\?\.id\)/);
  assert.match(css, /\.avatar\.is-saved/);
  assert.match(css, /\.view-card\.is-saved \{[^}]*padding:/);
  assert.doesNotMatch(css, /\.view-card\.is-saved \{[^}]*box-shadow:/);
  assert.match(css, /\.view-card\.is-active \{[^}]*inset 3px 0 0/);
  assert.match(css, /\.view-card\.is-active::before \{[^}]*display: none/);
});

// Execute the production functions, not a duplicate of the scrolling algorithm.
// The geometry model reproduces clamped scrollTop and delayed layout changes
// without requiring a browser or introducing a frontend test dependency.
const pushSource = readFileSync(new URL('../static/js/push-registration.js', import.meta.url), 'utf8');
const soundSource = readFileSync(new URL('../static/js/chat-sounds.js', import.meta.url), 'utf8');
const pushSection = (start, end) => pushSource.slice(pushSource.indexOf(start), pushSource.indexOf(end, pushSource.indexOf(start)));
const nativeDeliverySource = readFileSync(new URL('../static/js/native-notifications.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const nativeDeliverySection = (start, end) => {
  const from = nativeDeliverySource.indexOf(start);
  const to = end === '  const pushKeyMatches =' ? nativeDeliverySource.indexOf('  return {\n', from) : nativeDeliverySource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Missing native delivery section');
  return 'var getSoundsEnabled = () => soundsEnabled;\n' + nativeDeliverySource.slice(from, to);
};
const messageMedia = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');
const mediaPickerSource = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const viewerSource = readFileSync(new URL('../static/js/media-viewer.js', import.meta.url), 'utf8');
const viewerGestureSource = readFileSync(new URL('../static/js/media-viewer-gestures.js', import.meta.url), 'utf8');
const mobileLayoutSource = readFileSync(new URL('../static/js/mobile-layout.js', import.meta.url), 'utf8');
const conversationGesturesSource = readFileSync(new URL('../static/js/conversation-gestures.js', import.meta.url), 'utf8');
const composerControlsSource = readFileSync(new URL('../static/js/composer-controls.js', import.meta.url), 'utf8');
const presenceSource = readFileSync(new URL('../static/js/conversation-presence.js', import.meta.url), 'utf8');
const section = (start, end, source = script) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing client section: ${start}`);
  return source.slice(from, to);
};

test('chat card actions stay a compact menu and remain inside the viewport at text zoom', () => {
  assert.match(css, /\.chat-card-menu\s*\{[^}]*width:\s*min\(264px,\s*calc\(100vw - 16px\)\)/);
  assert.match(css, /\.chat-card-menu button\s*\{[^}]*overflow-wrap:\s*anywhere/);
  const menu = {
    hidden: true,
    style: {},
    getBoundingClientRect: () => ({ width: 264, height: 260 }),
    querySelector: () => ({ focus() {} }),
  };
  const context = vm.createContext({
    chatCardMenu: menu,
    window: { innerWidth: 800, innerHeight: 600 },
    showPopover: (node) => { node.hidden = false; },
  });
  vm.runInContext(`${menusSource.slice(menusSource.indexOf('  const positionChatCardMenu ='), menusSource.indexOf('  const openChatCardMenu ='))}
    globalThis.positionMenu = positionChatCardMenu;`, context);
  context.positionMenu(760, 560);
  assert.equal(menu.hidden, false);
  assert.equal(menu.style.left, '528px');
  assert.equal(menu.style.top, '332px');
  context.positionMenu(350, 100, true);
  assert.equal(menu.style.left, '86px');
  assert.equal(menu.style.top, '100px');
});

function viewportHarness({ reducedMotion = false, resizeObserver = true, getSelection, conversationWindows } = {}) {
  const frames = new Map();
  const listeners = new Map();
  const saved = new Map();
  let writes = 0;
  const rows = [];
  let frameId = 0;
  let top = 0;
  let observer;
  let earlierLoads = 0;
  const jumpBottom = { hidden: true, setAttribute(name) { if (name === 'hidden') this.hidden = true; },
    toggleAttribute(name, force) { if (name === 'hidden') this.hidden = Boolean(force); } };
  const area = {
    scrollHeight: 2000,
    clientHeight: 600,
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
    scrollTo(options) { this.lastScroll = options; this.scrollTop = options.top; },
    getBoundingClientRect: () => ({ top: 80 }),
    get children() { return rows; },
    contains: node => rows.includes(node),
    querySelector: (selector) => selector === '.earlier-messages' ? { control: true, dataset: {} } : rows[0],
    querySelectorAll: () => rows,
    addEventListener: (name, callback) => listeners.set(name, callback),
  };
  const row = { dataset: { messageId: '42' }, isConnected: true, layoutTop: 1000 };
  row.getBoundingClientRect = () => ({ top: 80 + row.layoutTop - top, bottom: 180 + row.layoutTop - top });
  rows.push(row);
  const context = vm.createContext({
    messageArea: area, conversationWindows,
    sessionStorage: {
      getItem: key => saved.get(key),
      setItem(key, value) { writes++; saved.set(key, value); },
      removeItem: key => saved.delete(key),
    },
    window: {
      getSelection,
      requestAnimationFrame: (callback) => { frames.set(++frameId, callback); return frameId; },
      cancelAnimationFrame: (id) => frames.delete(id),
      setTimeout,
      clearTimeout,
      addEventListener: (name, callback) => listeners.set(`window:${name}`, callback),
    },
    ResizeObserver: resizeObserver ? class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); observer = this; }
      observe(target) { assert.ok(!this.targets.has(target), 'unchanged rows must not restart observation'); this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    } : undefined,
    motionPreference: { matches: reducedMotion },
    conversationJumpBottom: jumpBottom, conversationCache: new Map(),
    revealEarlierMessages: () => { earlierLoads += 1; },
  });
  vm.runInContext(`
    let activeChatId = 1, renderedChatId = 1;
    let serverState = { current_user: { id: 7 } };
    let pendingConversationViewport = null;
    let conversationFollowsEnd = true;
    let loadingEarlierMessages = false;
    const dateScrollIndicator = { hidden: true };
    const syncConversationDateIndicator = () => {};
    const scheduleConversationWindow = () => {};
    ${viewportSource.replace('takt.conversation.viewport.v1', 'viewport')}
    const { scrollConversationToEnd, stabilizeConversationEnd, captureConversationViewport,
      restoreStoredConversationViewport, observeConversationGeometry, readConversationViewport,
      releaseConversationEnd, scheduleConversationViewportCapture, syncConversationJumpBottom,
      syncConversationScrollIntent, clearConversationViewport } = window.TaktConversationViewport({
      messageArea, conversationJumpBottom, conversationCache, conversationWindows, motionPreference,
      getUserId: () => serverState.current_user.id, getActiveChatId: () => activeChatId, getRenderedChatId: () => renderedChatId,
      followsEnd: () => conversationFollowsEnd, setFollowsEnd: value => { conversationFollowsEnd = value; },
      getPendingViewport: () => pendingConversationViewport, setPendingViewport: value => { pendingConversationViewport = value; },
      isLoadingEarlier: () => loadingEarlierMessages,
    });
    ${conversationGesturesSource}
    const { bindConversationGestures } = window.TaktConversationGestures({
      messageArea, releaseConversationEnd, mobileLayoutPreference: { matches: false },
    });
    ${historyControlsSource}
    const { bindHistoryScroll } = window.TaktConversationHistoryControls({
      messageArea, dateScrollIndicator, getChatId: () => activeChatId, getNavigationEpoch: () => 0,
      conversationCache: new Map([[1, {}], [2, {}]]), conversationRenderStart: new Map([[1, 0], [2, 0]]),
      isLoadingEarlier: () => loadingEarlierMessages, followsEnd: () => conversationFollowsEnd,
      loadEarlierHistory: revealEarlierMessages, scheduleConversationWindow, syncConversationScrollIntent,
      syncConversationJumpBottom, syncConversationDateIndicator, scheduleConversationViewportCapture,
    });
    ${section('  bindConversationGestures();', '  bindDocumentPaste();')}
    globalThis.api = {
      scrollConversationToEnd, stabilizeConversationEnd, captureConversationViewport,
      restoreStoredConversationViewport, observeConversationGeometry, readConversationViewport,
      releaseConversationEnd, clearConversationViewport,
      setPending: (value) => { pendingConversationViewport = value; },
      changeChat: () => { activeChatId = 2; renderedChatId = 2; },
      followsEnd: () => conversationFollowsEnd,
    };
  `, context);
  return {
    ...context.api, area, row, saved, jumpBottom,
    writes: () => writes,
    emit: (name, event = {}) => listeners.get(name)?.(event),
    resize: () => observer ? observer.callback() : listeners.get('window:resize')(),
    observed: () => observer?.targets,
    earlierLoads: () => earlierLoads,
    tick: () => {
      const batch = [...frames.values()];
      frames.clear();
      batch.forEach((callback) => callback());
    },
    flush: () => {
      for (let count = 0; frames.size && count < 10; count += 1) {
        const batch = [...frames.values()];
        frames.clear();
        batch.forEach((callback) => callback());
      }
      assert.equal(frames.size, 0, 'Animation frames must settle');
    },
  };
}

function mediaHarness() {
  const learned = new Map();
  const reports = [];
  const context = vm.createContext({
    window: {}, mediaDimensionCache: learned, mediaDimensionCacheLimit: 1024, mediaPreviewLayoutCache: new Map(),
    persistMediaDimensions: async () => {}, deletePersistedMediaDimensions: async () => {},
    requestJson: async (url, options) => { reports.push({ url, ...JSON.parse(options.body) }); },
  });
  vm.runInContext(`
    ${mediaDimensionsSource}
    const { mediaDimensionKey, knownMediaDimensions, learnMediaDimensions } = window.TaktMediaDimensions(globalThis);
    ${section('  const applyAdaptiveMediaSize =', '  const messageAttachment =', messageMedia)}
    ${rowModuleSource}
    const { messageSignature } = window.TaktMessageRows({});
    globalThis.api = { prepareAdaptiveMedia, discoverAdaptiveMedia, messageSignature };
  `, context);
  const figure = (kind = 'image') => {
    const properties = {};
    return {
      dataset: {}, properties, closest: () => null,
      classList: { contains: (name) => name === `attachment-${kind}` },
      style: { setProperty: (name, value) => { properties[name] = value; } },
    };
  };
  return { ...context.api, figure, learned, reports };
}

test('known image/video previews stay compact, proportional and never upscale', () => {
  const h = mediaHarness();
  for (const [id, width, height, previewWidth] of [
    [1, 1600, 1600, 380], [2, 1920, 1080, 380], [3, 900, 1600, 236.25], [4, 96, 80, 96],
  ]) {
    const message = { attachment: { id, width, height } };
    const figure = h.figure(id === 3 ? 'video' : 'image');
    h.prepareAdaptiveMedia(figure, message);
    assert.equal(Number(figure.dataset.mediaPreviewWidth), previewWidth);
    assert.equal(Number(figure.dataset.mediaAspectRatio), width / height);
    assert.ok(previewWidth / Number(figure.dataset.mediaAspectRatio) <= 420);
    const before = { ...figure.properties };
    h.discoverAdaptiveMedia(figure, message, width * 2, height * 2);
    assert.deepEqual(figure.properties, before);
    assert.equal(h.reports.length, 0, 'Authoritative dimensions must not be overwritten');
  }
  const sticker = h.figure();
  h.prepareAdaptiveMedia(sticker, { media: { url: '/sticker', width: 512, height: 512 } }, { sticker: true });
  assert.equal(sticker.dataset.mediaPreviewWidth, '240');
  const video = h.figure('video');
  h.prepareAdaptiveMedia(video, { attachment: { id: 5, width: 1920, height: 1080 } });
  assert.equal(video.dataset.mediaPreviewWidth, '340', 'videos keep the existing compact size');
  const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
  assert.match(css, /\.message-row\.has-media \.message-bubble-line > \.message-bubble-stack\.is-image-preview \{[^}]*--media-preview-max-width: 380px;[^}]*max-width: 100%;/);
  assert.match(rowModuleSource, /visualMedia\?\.classList\?\.contains\('attachment-image'\)\) bubbleStack\.classList\.add\('is-image-preview'\)/);
});

test('extreme panoramas, tall strips and invalid metadata cannot escape compact bounds', () => {
  const h = mediaHarness();
  for (const [id, width, height] of [[31, 1, 8192], [32, 8192, 1], [33, Infinity, 400], [34, 0, 0]]) {
    const figure = h.figure();
    h.prepareAdaptiveMedia(figure, { attachment: { id, width, height } });
    const boxWidth = Number(figure.dataset.mediaPreviewWidth);
    const boxHeight = boxWidth / Number(figure.dataset.mediaAspectRatio);
    assert.ok(boxWidth >= 1 && boxWidth <= 380);
    assert.ok(boxHeight >= 1 && boxHeight <= 380);
  }
});

test('unknown legacy media keep their reserved shape after decode and row replacement', () => {
  const h = mediaHarness();
  for (const kind of ['image', 'video']) {
    const id = kind === 'image' ? 20 : 21;
    const message = { attachment: { id, url: `/media/${id}` } };
    const initial = h.figure(kind);
    h.prepareAdaptiveMedia(initial, message);
    assert.equal(initial.dataset.mediaSized, 'true');
    assert.equal(initial.dataset.mediaPreviewWidth, '340', 'unknown media keeps its stable reserved size');
    assert.equal(initial.dataset.mediaAspectRatio, String(kind === 'video' ? 16 / 9 : 1));
    const before = { ...initial.properties };
    h.discoverAdaptiveMedia(initial, message, 800, 1600);
    assert.deepEqual(initial.properties, before);
    const replaced = h.figure(kind);
    h.prepareAdaptiveMedia(replaced, { attachment: { ...message.attachment, width: 800, height: 1600 } });
    assert.deepEqual(replaced.properties, before, 'Polling, editing or chat switching must reuse the session layout');
    assert.equal(h.learned.get(`attachment:${id}`).height, 1600);
  }
  assert.equal(h.reports.length, 2);
});

test('scrolling GIFs between thumbnail and original never resizes or learns thumbnail dimensions', () => {
  const h = mediaHarness();
  const message = { media: { provider_id: 'gif-1', url: '/full.gif', preview_url: '/small.webp' } };
  const figure = h.figure();
  h.prepareAdaptiveMedia(figure, message);
  const reserved = { ...figure.properties };
  h.discoverAdaptiveMedia(figure, message, 100, 50, { preview: true });
  assert.equal(h.learned.size, 0);
  for (let iteration = 0; iteration < 20; iteration += 1) {
    h.discoverAdaptiveMedia(figure, message, 480, 270);
    h.discoverAdaptiveMedia(figure, message, 100, 50, { preview: true });
    assert.deepEqual(figure.properties, reserved);
  }
  assert.equal(h.learned.get('provider:giphy:gif-1').width, 480);
  assert.equal(h.learned.get('provider:giphy:gif-1').height, 270);
});

test('dimension backfills and receipts do not reconstruct media rows, content changes still do', () => {
  const h = mediaHarness();
  const first = { id: 5, attachment: { id: 20, url: '/image', width: null, height: null }, attachments: [{ id: 20, url: '/image' }] };
  const next = { ...first, attachment: { ...first.attachment, width: 800, height: 600 }, attachments: [{ ...first.attachments[0], width: 800, height: 600 }], delivered_at: 'now' };
  assert.equal(h.messageSignature(first), h.messageSignature(next));
  assert.notEqual(h.messageSignature(first), h.messageSignature({ ...next, attachment: { ...next.attachment, url: '/changed' } }));
  const gif = { media: { url: '/gif', provider_id: 'abc', width: 120, height: 90 } };
  assert.equal(h.messageSignature(gif), h.messageSignature({ media: { ...gif.media, width: 480, height: 360 } }));
});

test('reordered reply fields from history preserve the confirmed message and its animation', () => {
  const h = mediaHarness();
  const msg = {id:10,reply:{body:'Чо',id:9,media:null,sender:'Алексей'}};
  assert.equal(h.messageSignature(msg), h.messageSignature({id:10,reply:{id:9,body:'Чо',sender:'Алексей',media:null}}));
  assert.notEqual(h.messageSignature(msg), h.messageSignature({...msg,reply:{...msg.reply, quote:'Выдержка'}}));
});

test('leaving the send queue only updates the receipt, including replies', () => {
  const h = mediaHarness();
  const msg = { id: 'pending-local', body: 'Тест', pending: true, queued: true, reply: {id: 9, body:'Ответ'} };
  assert.equal(h.messageSignature(msg), h.messageSignature({...msg, queued:false}));
  assert.notEqual(h.messageSignature(msg), h.messageSignature({...msg, failed:true}));
  assert.notEqual(h.messageSignature(msg), h.messageSignature({...msg, reply:null}));
});

test('attachment upload progress updates in place without flashing its media node', () => {
  const h = mediaHarness();
  const first = {
    id: 'pending-upload', pending: true,
    attachment: { url: 'blob:stable-preview', content_type: 'image/jpeg', upload_state: 'queued', upload_progress: 0 },
    attachments: [{ url: 'blob:stable-preview', content_type: 'image/jpeg', upload_state: 'queued', upload_progress: 0 }],
  };
  const uploading = {
    ...first, upload_progress: 67,
    attachment: { ...first.attachment, upload_state: 'uploading', upload_progress: 67 },
    attachments: [{ ...first.attachments[0], upload_state: 'uploading', upload_progress: 67 }],
  };
  assert.equal(h.messageSignature(first), h.messageSignature(uploading));
  assert.notEqual(h.messageSignature(first), h.messageSignature({
    ...uploading, attachment: { ...uploading.attachment, url: '/api/attachments/42' },
  }));
});

test('a newer chat-card preview is shown immediately while the full conversation refreshes', () => {
  const context = vm.createContext({
    serverState: { current_user: { id: 7, display_name: 'Me', avatar: '/me' } },
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.mergeLatest = mergeLatestChatSummary;
    globalThis.mergePending = mergePendingMessagePreviews;
    globalThis.latestConfirmed = latestConfirmedMessageId;`, context);
  const cached = { chat: { id: 3, title: 'Old' }, messages: [{ id: 10, body: 'old' }] };
  const chat = {
    id: 3, title: 'Peer', kind: 'direct', avatar: '/peer', last_message_id: 11,
    last_message: 'already in preview', last_kind: 'text', last_sender_id: 9,
    last_sender: 'Peer', updated_at: '2026-09-09T20:00:00Z', last_attachment: null, last_media: null,
  };
  const first = context.mergeLatest(cached, chat);
  assert.equal(first.added, true);
  assert.deepEqual(Array.from(first.payload.messages, (message) => message.id), [10, 11]);
  assert.equal(first.payload.messages[1].body, 'already in preview');
  assert.equal(first.payload.messages[1].avatar, '/peer');
  const second = context.mergeLatest(first.payload, chat);
  assert.equal(second.added, false);
  assert.equal(second.payload.messages.length, 2);

  const staleRefresh = context.mergePending(first.payload, {
    chat: { id: 3, title: 'Peer' }, messages: [{ id: 10, body: 'old from response' }],
  }, 11);
  assert.deepEqual(Array.from(staleRefresh.messages, (message) => message.id), [10, 11]);
  assert.equal(staleRefresh.messages[1].body, 'already in preview');
  assert.equal(context.latestConfirmed(staleRefresh.messages), 10);

  const settledRefresh = context.mergePending(first.payload, {
    chat: { id: 3, title: 'Peer' }, messages: [{ id: 10, body: 'old' }, { id: 11, body: 'full message' }],
  }, 11);
  assert.equal(settledRefresh.messages.length, 2);
  assert.equal(settledRefresh.messages[1].body, 'full message');
  assert.equal(settledRefresh.messages[1].provisional, undefined);
  assert.equal(context.latestConfirmed(settledRefresh.messages), 11);
});

test('an incoming realtime message is rendered before the history request finishes', () => {
  let rendered;
  const staleAttachment = { id: 20, name: 'sent-photo.jpg', content_type: 'image/jpeg', url: '/api/attachments/20' };
  const staleMedia = { provider: 'giphy', provider_id: 'sent-gif', url: '/sent.gif' };
  const chat = {
    id: 3, kind: 'group', title: 'Room', last_message_id: 10,
    last_attachment: staleAttachment, last_attachment_count: 1, last_media: staleMedia,
  };
  const cache = new Map([[3, { chat, messages: [{ id: 10, body: 'old' }] }]]);
  const context = vm.createContext({
    serverState: { current_user: { id: 7 }, chats: [chat] }, conversationCache: cache,
    activeChatId: 3, renderedChatId: 3,
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
    rememberConversation: (payload) => cache.set(3, payload),
    renderMessages: (payload, preserve) => { rendered = { payload, preserve }; },
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.applyRealtime = applyRealtimeMessagePreview;`, context);
  assert.equal(context.applyRealtime({
    chat_id: 3, created_at: '2026-09-09T20:01:00Z',
    payload: { message_id: 11, sender_id: 9, sender: 'Peer', body: 'now', avatar_url: '/avatar-token' },
  }), true);
  assert.equal(rendered.payload.messages.at(-1).body, 'now');
  assert.equal(rendered.payload.messages.at(-1).avatar, '/avatar-token');
  assert.equal(rendered.payload.messages.at(-1).attachment, null);
  assert.deepEqual(Array.from(rendered.payload.messages.at(-1).attachments), []);
  assert.equal(rendered.payload.messages.at(-1).media, null);
  assert.equal(chat.last_attachment, null);
  assert.equal(chat.last_attachment_count, 0);
  assert.equal(chat.last_media, null);
  assert.equal(rendered.preserve, true);
});

test('incoming photo uses its own preview, then a text reply clears that preview immediately', () => {
  let rendered;
  const sentPhoto = { id: 20, name: 'mine.jpg', content_type: 'image/jpeg', url: '/api/attachments/20' };
  const incomingPhoto = { id: 21, name: 'theirs.jpg', content_type: 'image/jpeg', url: '/api/attachments/21' };
  const chat = { id: 3, kind: 'direct', title: 'Peer', last_message_id: 10, last_attachment: sentPhoto };
  const cache = new Map([[3, { chat, messages: [{ id: 10, body: 'mine', attachment: sentPhoto }] }]]);
  const context = vm.createContext({
    serverState: { current_user: { id: 7 }, chats: [chat] }, conversationCache: cache,
    activeChatId: 3, renderedChatId: 3,
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
    rememberConversation: (payload) => cache.set(3, payload),
    renderMessages: (payload) => { rendered = payload; },
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.applyRealtime = applyRealtimeMessagePreview;`, context);
  assert.equal(context.applyRealtime({ chat_id: 3, payload: {
    message_id: 11, sender_id: 9, sender: 'Peer', body: 'theirs.jpg',
    attachment: incomingPhoto, attachments: [incomingPhoto],
  } }), true);
  assert.equal(rendered.messages.at(-1).attachment.id, 21);
  assert.equal(chat.last_attachment.id, 21);
  assert.equal(context.applyRealtime({ chat_id: 3, payload: {
    message_id: 12, sender_id: 9, sender: 'Peer', body: 'Комментарий',
  } }), true);
  assert.equal(rendered.messages.at(-1).attachment, null);
  assert.equal(chat.last_attachment, null);
});

test('late realtime events cannot replace a newer chat summary or photo', () => {
  const newerPhoto = { id: 90, url: '/api/attachments/90', content_type: 'image/jpeg' };
  const chat = { id: 3, kind: 'direct', last_message_id: 20, last_message: 'newer.jpg', last_attachment: newerPhoto };
  const cache = new Map([[3, { chat, messages: [{ id: 17, body: 'old' }] }]]);
  let renders = 0;
  const context = vm.createContext({
    serverState: { current_user: { id: 7 }, chats: [chat] }, conversationCache: cache,
    activeChatId: 3, renderedChatId: 3,
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
    rememberConversation: (payload) => cache.set(3, payload),
    renderMessages: () => { renders++; },
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.applyRealtime = applyRealtimeMessagePreview;`, context);
  assert.equal(context.applyRealtime({ chat_id: 3, payload: {
    message_id: 18, sender_id: 9, sender: 'Peer', body: 'older.jpg',
    attachment: { id: 80, url: '/api/attachments/80', content_type: 'image/jpeg' },
  } }), false);
  assert.equal(cache.get(3).chat.last_message_id, 20);
  assert.equal(cache.get(3).chat.last_attachment.id, 90);
  assert.equal(renders, 0);
});

test('incoming two-photo message previews both of its own attachments', () => {
  let rendered;
  const photos = [{ id: 31, url: '/api/attachments/31' }, { id: 32, url: '/api/attachments/32' }];
  const chat = { id: 3, kind: 'direct', last_message_id: 10 };
  const cache = new Map([[3, { chat, messages: [{ id: 10, body: 'old' }] }]]);
  const context = vm.createContext({
    serverState: { current_user: { id: 7 }, chats: [chat] }, conversationCache: cache,
    activeChatId: 3, renderedChatId: 3,
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
    rememberConversation: (payload) => cache.set(3, payload),
    renderMessages: (payload) => { rendered = payload; },
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.applyRealtime = applyRealtimeMessagePreview;`, context);
  context.applyRealtime({ chat_id: 3, payload: { message_id: 11, sender_id: 9, sender: 'Peer',
    body: 'Two photos', attachment: photos[0], attachments: photos } });
  assert.deepEqual(Array.from(rendered.messages.at(-1).attachments, photo => photo.id), [31, 32]);
  assert.equal(chat.last_attachment_count, 2);
});

test('an incoming reply shows its quoted message in the very first paint', () => {
  let rendered;
  const quote = {
    id: 42, sender: 'Mira', body: 'Отправлю смету позже',
    attachment: null, attachments: [], media: null,
  };
  const chat = { id: 3, kind: 'group', title: 'Room', last_message_id: 10 };
  const cache = new Map([[3, { chat, messages: [{ id: 10, body: 'old' }] }]]);
  const context = vm.createContext({
    serverState: { current_user: { id: 7 }, chats: [chat] }, conversationCache: cache,
    activeChatId: 3, renderedChatId: 3,
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
    rememberConversation: (payload) => cache.set(3, payload),
    renderMessages: (payload, preserve) => { rendered = { payload, preserve }; },
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.applyRealtime = applyRealtimeMessagePreview;`, context);
  assert.equal(context.applyRealtime({
    chat_id: 3, created_at: '2026-09-09T20:01:00Z',
    payload: { message_id: 11, sender_id: 9, sender: 'Peer', body: 'Хорошо', reply_to_id: 42, reply: quote },
  }), true);
  const preview = rendered.payload.messages.at(-1);
  assert.deepEqual(preview.reply, quote);
  assert.equal(preview.reply_to_id, 42);
  assert.equal(preview.provisional, true);
  // The chat summary keeps the quote, so reopening the conversation paints it too.
  assert.deepEqual(chat.last_reply, quote);
  assert.equal(chat.last_reply_to_id, 42);
});

test('a chat summary carries the quote of its latest message when opened from the list', () => {
  const context = vm.createContext({
    serverState: { current_user: { id: 7, display_name: 'Me', avatar: '/me' } },
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
  });
  vm.runInContext(`  const getCurrentUser = () => serverState?.current_user;
${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
${initRealtimePreview}
    globalThis.mergeLatest = mergeLatestChatSummary;`, context);
  const quote = { id: 42, sender: 'Mira', body: 'Смета', attachment: null, attachments: [], media: null };
  const merged = context.mergeLatest(
    { chat: { id: 3, title: 'Peer' }, messages: [] },
    { id: 3, kind: 'direct', last_message_id: 11, last_message: 'Ок', last_sender_id: 9, last_sender: 'Peer',
      last_reply: quote, last_reply_to_id: 42, updated_at: '2026-09-09T20:00:00Z' },
  );
  assert.equal(merged.added, true);
  assert.deepEqual(merged.payload.messages[0].reply, quote);
  assert.equal(merged.payload.messages[0].reply_to_id, 42);
});

test('a successful send replaces the pending message from the response without waiting for another fetch', () => {
  let rendered;
  const cache = new Map([[3, { chat: { id: 3 }, messages: [{ id: 10, body: 'old' }] }]]);
  const context = vm.createContext({
    window: {}, conversationCache: cache, activeChatId: 3, renderedChatId: 3,
    compareMessagesChronologically: (left, right) => Number(left.id) - Number(right.id),
    rememberConversation: (payload) => cache.set(3, payload),
    renderMessages: (payload, preserve) => { rendered = { payload, preserve }; },
  });
  vm.runInContext(`${outboxMessagesSource}
    globalThis.applyConfirmed = window.TaktOutboxMessages({
      conversationCache, getState: () => null, getChatId: () => activeChatId, getRenderedChatId: () => renderedChatId,
      compareMessagesChronologically, rememberConversation, renderMessages,
    }).applyConfirmedOutboxResponse;`, context);
  const confirmed = { id: 11, chat_id: 3, client_id: 'send-1', body: 'sent' };
  assert.equal(context.applyConfirmed({ chatId: 3 }, { message: confirmed }), true);
  assert.equal(cache.get(3).messages.at(-1).body, 'sent');
  assert.equal(rendered.payload.messages.at(-1).client_id, 'send-1');
  assert.equal(rendered.preserve, true);
});

test('settling media in the background never reopens a hidden mobile conversation', () => {
  const flush = section('  async function flushOutbox()', '  const restoreOutbox =', queueSource);
  assert.match(flush, /openChat\(refreshChatId, true, app\.classList\.contains\('chat-open'\)\)/);
  assert.doesNotMatch(flush, /openChat\(activeChatId, true\)/);
  assert.match(clientLifecycleSource, /openChat\(activeChatId, true, app\.classList\.contains\('chat-open'\)\)/);
});

test('message-row replacement retains its decoded avatar node', () => {
  const currentAvatar = { dataset: { avatarValue: '/peer' }, className: '', type: '', setAttribute() {}, removeAttribute() {} };
  let retained;
  const replacement = {
    dataset: { action: 'open-peer-profile', profileMessageId: '15' }, className: 'message-author-avatar', type: 'button',
    getAttribute: () => 'Open peer', replaceWith: (node) => { retained = node; },
  };
  const context = vm.createContext({
    window: {}, tr: (ru) => ru,
    setAvatar: (node, value) => { node.nextValue = value; return node; },
  });
  vm.runInContext(`${rowModuleSource}
    globalThis.retainAvatar = window.TaktMessageRows({ setAvatar, tr }).retainMessageAvatar;`, context);
  const currentRow = { dataset: { messageAuthorKey: '9' }, querySelector: () => currentAvatar };
  const nextRow = { querySelector: () => replacement };
  context.retainAvatar(currentRow, nextRow, { sender_id: 9, sender: 'Peer', avatar: '/peer' });
  assert.equal(retained, currentAvatar);
  assert.equal(currentAvatar.nextValue, '/peer');
});

test('a reading anchor survives prepending, replaced DOM nodes and an already adjusted scrollTop', () => {
  let top = 500;
  let rows = [];
  const area = {
    get scrollTop() { return top; }, set scrollTop(value) { top = value; },
    getBoundingClientRect: () => ({ top: 80, bottom: 680 }),
    querySelectorAll: () => rows,
    querySelector: (selector) => {
      const value = selector.match(/="([^"]+)"/)?.[1];
      return selector.includes('data-outbox-client-id')
        ? rows.find((row) => row.dataset.outboxClientId === value) || null
        : rows.find((row) => row.dataset.messageId === value) || null;
    },
  };
  const makeRow = (id, position, clientId) => ({
    dataset: { messageId: id, outboxClientId: clientId },
    getBoundingClientRect: () => ({ top: 80 + position - top, bottom: 280 + position - top }),
  });
  rows = [makeRow('1', 100), makeRow('2', 470, 'client-2'), makeRow('3', 670)];
  const context = vm.createContext({ messageArea: area, CSS: { escape: (value) => String(value) } });
  context.window = {};
  vm.runInContext(windowSource, context);
  context.api = context.window.TaktConversationWindow({messageArea: area});
  const anchor = context.api.captureReadingAnchor();
  assert.equal(anchor.id, '2');
  assert.equal(anchor.offset, -30);
  rows = [makeRow('0', 0), makeRow('1', 400), makeRow('confirmed-2', 770, 'client-2'), makeRow('3', 970)];
  top = 700; // E.g. the browser already clamped/adjusted the position.
  context.api.restoreReadingAnchor(anchor, 500);
  assert.equal(top, 800);
  assert.equal(rows[2].getBoundingClientRect().top - 80, -30);
  rows = [];
  context.api.restoreReadingAnchor(anchor, 500);
  assert.equal(top, 500);
  const restoreSource = windowSource.slice(windowSource.indexOf('  const restoreReadingAnchor ='), windowSource.indexOf('  const measureConversationWindow ='));
  assert.match(restoreSource, /messageArea\.querySelector/);
  assert.doesNotMatch(restoreSource, /\[\.\.\.messageArea\.querySelectorAll/);
});

test('reading just above the end does not become auto-follow during a refresh', () => {
  const rendering = renderSource;
  assert.match(rendering, /const nearBottom = followsEnd\(\);/);
  assert.doesNotMatch(rendering, /clientHeight < 100|elementsFromPoint/);
  assert.match(rendering, /else restoreReadingAnchor\(anchor, oldTop\)/);
  assert.match(section('  const revealEarlierMessages =', '  let earlierMessagesFrame', historyControlsSource), /restoreReadingAnchor\(anchor, previousTop/);
  assert.match(css, /\.message-area \{[^}]*overflow-anchor: none/);
});

test('preview loading/error/decoded pixels cannot participate in message layout', () => {
  assert.match(css, /\.message-row\.has-media \.message-media-open > :where\(img, video\) \{\s*position: absolute;\s*inset: 0;\s*width: 100%;\s*height: 100%;/);
  assert.match(css, /\.message-row\.has-media \.message-media-open \{[^}]*aspect-ratio: var\(--media-aspect-ratio, 1\)/);
  assert.match(css, /\.message-row\.has-media \.message-media\.is-loading :is\(img, video\),/);
  assert.match(css, /\.message-row\.has-media \.attachment-video\.is-unavailable video \{ opacity: 0; \}/);
  assert.match(css, /\.media-unavailable \{ position: absolute; inset: 0;/);
  assert.doesNotMatch(css, /\.provider-media[^}]*min-height: (150|180|92)px/);
  assert.match(css, /\.message-row\.has-media \.message-media-album \.message-media-open \{ aspect-ratio: var\(--album-tile-ratio\); \}/);
  assert.match(css, /\.message-row\.has-media \.message-media-album \.message-media-open > :where\(img, video\) \{ object-fit: cover; \}/);
  assert.match(css, /\.message-media-album > \.message-media-album-item \{ grid-column: span var\(--album-item-span, 3\); \}/);
  assert.doesNotMatch(css, /\.message-media-album > :last-child:nth-child\(odd\)/);
});

test('viewer constrains media and uses a bounded transform for gesture zoom', () => {
  assert.match(css, /\.media-viewer-stage \{[^}]*grid-template-columns: minmax\(0, 1fr\); grid-template-rows: minmax\(0, 1fr\)/);
  assert.match(css, /\.media-viewer-stage img, \.media-viewer-stage video \{[^}]*grid-area: 1 \/ 1;[^}]*min-height: 0; width: 100%; height: 100%;[^}]*object-fit: contain;[^}]*--viewer-x[^}]*--viewer-scale/);
  assert.match(css, /\.media-viewer-stage\.is-video \{ grid-template-rows: minmax\(0, 1fr\); padding: 0;/);
  assert.match(css, /\.media-viewer-video-controls \{ position: absolute;[^}]*bottom: 14px;/);
  assert.match(css, /\.media-viewer-stage\.is-zoomed \{ overflow: hidden; touch-action: none; \}/);
  assert.match(css, /\.media-viewer-stage\.is-interacting > :is\(img, video\) \{[^}]*transition: none !important/);
  const classes = new Set();
  const stage = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }),
    classList: {
      toggle: (name, force) => { if (force) classes.add(name); else classes.delete(name); return force; },
      remove: (name) => classes.delete(name),
    },
  };
  const attributes = {};
  const styles = {};
  const image = {
    getAnimations: () => [], hidden: false,
    style: { setProperty: (name, value) => { styles[name] = value; } },
    setAttribute: (name, value) => { attributes[name] = value; },
  };
  const events = {};
  const imageWithEvents = { ...image, addEventListener: (name, handler) => { events[name] = handler; } };
  const window = {};
  vm.runInNewContext(viewerGestureSource, { window });
  window.TaktMediaViewerGestures({
    mediaViewer: { addEventListener() {} },
    mediaViewerStage: stage, mediaViewerImage: imageWithEvents,
    mediaViewerVideo: { hidden: true, addEventListener() {}, style: { setProperty() {} } },
    tr: (ru) => ru,
  });
  events.keydown({ key: 'Enter', preventDefault() {} });
  assert.equal(styles['--viewer-scale'], '2');
  assert.equal(classes.has('is-zoomed'), true);
  assert.equal(attributes['aria-pressed'], 'true');
});

test('macOS native video uses a complete authenticated blob while other clients keep streaming', () => {
  const source = nativeVideoSource;
  assert.match(source, /if \(!packagedMac \|\| !isNativeApiResource\(item\.url\)\) return streamNativeVideoSource\(item\.url\)/);
  assert.match(source, /url\.searchParams\.set\('__takt_native_complete', '1'\)/);
  assert.match(source, /fetch\(url, \{ credentials: 'same-origin', cache: 'no-store', signal \}\)/);
  assert.match(source, /URL\.createObjectURL\(await response\.blob\(\)\)/);
  assert.match(section('  const renderMediaViewer =', '  const { downloadViewerMedia,', viewerSource), /prepareViewerVideoSource\(\{ \.\.\.item, url \}, token, signal\)/);
  assert.match(readFileSync(new URL('../src-tauri/src/native_api/transport.rs', import.meta.url), 'utf8'),
    /let cache_identity = if complete_media \{\s*None\s*\} else \{/);
});

test('macOS desktop video replaces its preview in place without an intermediate fullscreen viewer', () => {
  const player = inlineSource;
  const click = section("    const mediaTrigger = event.target.closest('[data-open-media]');", "    const summarySource = event.target.closest('[data-summary-message-id]');", interactionsSource);
  assert.match(click, /mediaKind === 'video'[\s\S]*?!mobileLayoutPreference\.matches\)/);
  assert.doesNotMatch(click, /!mobileLayoutPreference\.matches && !packagedMac/);
  assert.match(player, /requiresMacVideoBlob = nativeVideo && packagedMac && isNativeApiResource\(url\.href\)/);
  assert.match(player, /if \(!nativeVideo\) frame\.src = youtubeEmbedUrl\(url\)/);
  assert.match(player, /source = await fetchMacVideoBlobSource\(sourceUrl, controller\.signal\)/);
  assert.match(player, /inlineVideoAbortController\?\.abort\(\)/);
  assert.match(player, /URL\.revokeObjectURL\(inlineVideoBlobUrl\)/);
  assert.match(click, /const url = safeInlineVideoUrl\(new URL\(mediaTrigger\.dataset\.mediaUrl, window\.location\.href\)\.href\)/);
});

test('packaged desktop accepts only its protected attachment URL for inline video', () => {
  const evaluate = (packagedDesktop) => {
    const context = { URL, window: {}, packagedDesktop,
      isNativeApiResource: (value) => /^(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost)\/api\//i.test(String(value || '')) };
    vm.runInNewContext(linksSource + 'globalThis.safeInline = window.TaktMessageLinks(globalThis).safeInlineVideoUrl;', context);
    return context.safeInline;
  };
  const native = evaluate(true);
  assert.equal(native('takt-api://localhost/api/attachments/7?playback=1').pathname, '/api/attachments/7');
  assert.equal(native('https://takt-api.localhost/api/attachments/8?playback=1').pathname, '/api/attachments/8');
  assert.equal(native('takt-api://localhost/api/users/1/avatar'), null);
  assert.equal(native('takt-api://evil.test/api/attachments/7'), null);
  assert.equal(evaluate(false)('takt-api://localhost/api/attachments/7'), null);
  assert.equal(native('https://example.test/video.mp4').href, 'https://example.test/video.mp4');
});

test('only the Android app hides gallery arrows and keeps swipe navigation', () => {
  assert.match(nativeTransport, /dataset\.nativePlatform = \/Android\/i\.test\(navigator\.userAgent\) \? 'android'/);
  assert.match(css, /html\[data-native-platform="android"\] \.media-viewer-nav \{ display: none; \}/);
  assert.doesNotMatch(css, /html\[data-app-shell="native"\] \.media-viewer-nav \{ display: none; \}/);
  assert.match(viewerGestureSource, /navigateMediaViewer\(dx < 0 \? 1 : -1\)/);
});

function viewerHarness({ mobile = false, frameScheduler = {} } = {}) {
  const listeners = new Map();
  let controlsShown = 0;
  const counts = { closed: 0, zoomed: 0, played: 0, navigated: 0 };
  const classes = new Set();
  const imageStyles = new Map();
  const node = (name) => ({
    name, closest: () => null, addEventListener: (event, callback) => listeners.set(`${name}:${event}`, callback),
    setPointerCapture: () => {}, releasePointerCapture: () => {},
  });
  const viewer = node('viewer'); viewer.open = true;
  viewer.classList = { contains: (value) => classes.has(value), add: (value) => classes.add(value), remove: (value) => classes.delete(value) };
  const image = { ...node('image'), naturalWidth: 600, naturalHeight: 1200,
    hidden: false, getAnimations: () => [], setAttribute: (name, value) => {
      if (name === 'aria-pressed' && value === 'true') counts.zoomed += 1;
    }, style: { setProperty: (name, value) => imageStyles.set(name, value) },
    getBoundingClientRect: () => ({ left: 100, top: 80, width: 1000, height: 600 }) };
  const video = { ...node('video'), videoWidth: 1920, videoHeight: 1080, duration: 100,
    hidden: true, getAnimations: () => [], style: { setProperty: () => {} },
    getBoundingClientRect: () => ({ left: 100, top: 80, width: 600, height: 600 }) };
  const stage = { ...node('stage'), classList: {
    contains: (value) => classes.has(value),
    add: (value) => classes.add(value), remove: (value) => classes.delete(value),
    toggle: (value, force) => { if (force) classes.add(value); else classes.delete(value); return force; },
  }, getBoundingClientRect: () => ({ left: 100, top: 80, width: 1000, height: 600 }),
    contains: (target) => [image, video, stage].includes(target) };
  const context = vm.createContext({
    mediaViewer: viewer, mediaViewerImage: image, mediaViewerVideo: video, mediaViewerStage: stage,
    mediaViewerVideoProgress: node('progress'),
    mediaViewerVideoSpeed: node('speed'),
    mediaViewerVideoQuality: node('quality'),
    mediaViewerVideoControls: { ...node('controls'), dataset: {} },
    mediaViewerVideoNotice: { ...node('notice'), hidden: true },
    document: { addEventListener: (event, callback) => listeners.set(`document:${event}`, callback) },
    closeMediaViewer: () => { counts.closed += 1; },
    toggleViewerVideoPlayback: () => { counts.played += 1; }, navigateMediaViewer: () => { counts.navigated += 1; },
    openViewerVideoFullscreen: () => {}, syncViewerVideoControls: () => {},
    showViewerVideoControls: () => { controlsShown += 1; classes.delete('video-controls-hidden'); }, mobileLayoutPreference: { matches: mobile },
    window: frameScheduler, tr: (ru) => ru, performance: { now: () => 1000 },
  });
  vm.runInContext(viewerGestureSource, context);
  const gestures = context.window.TaktMediaViewerGestures(context);
  const emit = (name, target, x, y, extra = {}) => listeners.get(`viewer:${name}`)?.({
    target, clientX: x, clientY: y, detail: 1, pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true,
    preventDefault: () => {}, ...extra,
  });
  const setZoom = () => listeners.get('image:keydown')({ key: 'Enter', preventDefault() {} });
  return { image, video, stage, counts, classes, emit, hit: gestures.viewerPointHitsMedia, setZoom, imageStyles,
    reset: gestures.resetViewerTransform, controlsShown: () => controlsShown };
}

test('portrait image letterboxing closes the viewer, actual pixels still zoom', () => {
  const h = viewerHarness();
  h.emit('click', h.image, 200, 300); // Inside <img>, outside its 300px-wide painted content.
  assert.equal(h.counts.closed, 1);
  h.emit('click', h.image, 600, 300);
  assert.equal(h.counts.zoomed, 1);
  h.emit('click', h.stage, 110, 100);
  assert.equal(h.counts.closed, 2);
});

test('captured image clicks still zoom instead of dismissing the viewer', () => {
  const h = viewerHarness();
  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointerup', h.image, 600, 300);
  h.emit('click', { closest: () => null }, 600, 300);
  assert.equal(h.counts.zoomed, 1);
  assert.equal(h.counts.closed, 0);
});

test('landscape video letterboxing closes without starting playback', () => {
  const h = viewerHarness();
  h.emit('click', h.video, 400, 100);
  assert.equal(h.counts.closed, 1);
  assert.equal(h.counts.played, 0);
  h.emit('click', h.video, 400, 380);
  assert.equal(h.counts.played, 1);
});

test('viewer hit testing handles mobile layouts, unloaded media and keyboard activation', () => {
  const h = viewerHarness();
  h.image.getBoundingClientRect = () => ({ left: 52, top: 66, width: 286, height: 650 });
  assert.equal(h.hit({ detail: 1, clientX: 195, clientY: 70 }, h.image), false);
  assert.equal(h.hit({ detail: 1, clientX: 195, clientY: 390 }, h.image), true);
  assert.equal(h.hit({ type: 'click', detail: 0, clientX: 0, clientY: 0 }, h.image), true);
  assert.equal(h.hit({ type: 'pointermove', detail: 0, clientX: 0, clientY: 0 }, h.image), false);
  h.image.naturalWidth = 0;
  assert.equal(h.hit({ detail: 1, clientX: 195, clientY: 390 }, h.image), false);
});

test('viewer buttons and video sliders do not dismiss or start swipe gestures', () => {
  const h = viewerHarness();
  const control = { closest: () => ({ control: true }) };
  h.emit('pointerdown', control, 200, 300);
  h.emit('pointerup', control, 500, 300);
  h.emit('click', control, 500, 300);
  assert.deepEqual(h.counts, { closed: 0, zoomed: 0, played: 0, navigated: 0 });
  h.emit('pointerdown', control, 200, 300);
  h.emit('pointerup', h.stage, 500, 300);
  h.emit('click', h.stage, 500, 300);
  assert.equal(h.counts.closed, 0, 'A drag from a control onto the backdrop is not a dismissal');
});

test('panning zoomed media, even back to the starting point, suppresses the following click', () => {
  const h = viewerHarness();
  h.setZoom();
  h.counts.zoomed = 0;
  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointermove', h.image, 700, 310);
  h.emit('pointerup', h.image, 600, 300);
  h.emit('click', h.image, 600, 300);
  assert.equal(h.classes.has('is-zoomed'), true);
  assert.deepEqual({ closed: h.counts.closed, played: h.counts.played, navigated: h.counts.navigated }, { closed: 0, played: 0, navigated: 0 });
  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointerup', h.image, 600, 300);
  h.emit('click', h.image, 600, 300);
  assert.equal(h.classes.has('is-zoomed'), false);
});

test('swipe navigation and cancelled pointers cannot accidentally dismiss or zoom media', () => {
  const h = viewerHarness();
  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointerup', h.image, 400, 300);
  h.emit('click', h.image, 400, 300);
  assert.equal(h.counts.navigated, 1);
  assert.equal(h.counts.closed, 0);
  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointercancel', h.image, 600, 300);
  h.emit('click', h.image, 600, 300);
  assert.equal(h.counts.zoomed, 0);
});

test('two touch pointers pinch media without triggering navigation or dismissal', () => {
  const h = viewerHarness();
  h.emit('pointerdown', h.image, 500, 300, { pointerId: 1, pointerType: 'touch' });
  h.emit('pointerdown', h.image, 600, 300, { pointerId: 2, pointerType: 'touch', isPrimary: false });
  h.emit('pointermove', h.image, 700, 300, { pointerId: 2, pointerType: 'touch', isPrimary: false });
  assert.equal(h.classes.has('is-zoomed'), true);
  h.emit('pointerup', h.image, 700, 300, { pointerId: 2, pointerType: 'touch', isPrimary: false });
  h.emit('pointerup', h.image, 500, 300, { pointerId: 1, pointerType: 'touch' });
  assert.deepEqual({ closed: h.counts.closed, played: h.counts.played, navigated: h.counts.navigated }, { closed: 0, played: 0, navigated: 0 });
});

test('viewer pans once per animation frame and flushes the last position before pointer release', () => {
  const frames = new Map();
  let id = 0;
  const h = viewerHarness({ frameScheduler: {
    requestAnimationFrame(handler) { frames.set(++id, handler); return id; },
    cancelAnimationFrame(frame) { frames.delete(frame); },
  } });
  h.setZoom();
  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointermove', h.image, 640, 300);
  h.emit('pointermove', h.image, 675, 300);
  assert.equal(h.imageStyles.get('--viewer-x'), '0px');
  assert.equal(frames.size, 1);
  h.emit('pointerup', h.image, 675, 300);
  assert.equal(frames.size, 0);
  assert.equal(h.imageStyles.get('--viewer-x'), '75px');

  h.emit('pointerdown', h.image, 600, 300);
  h.emit('pointermove', h.image, 640, 300);
  h.reset();
  assert.equal(frames.size, 0);
  assert.equal(h.imageStyles.get('--viewer-x'), '0px');
  assert.equal(h.imageStyles.get('--viewer-scale'), '1');
});

function cosmosHarness({ width = 1440, height = 900, ratio = 2, theme = 'cosmos' } = {}) {
  const counters = { arcs: 0, gradients: 0, bitmaps: 0, canvases: 0, clears: 0 };
  const frames = new Map(); const timers = new Map();
  let sequence = 0;
  const drawing = () => ({
    save() {}, restore() {}, setTransform() {}, beginPath() {}, fill() {}, fillRect() {},
    moveTo() {}, lineTo() {}, stroke() {},
    clearRect() { counters.clears += 1; },
    arc() { counters.arcs += 1; },
    drawImage() { counters.bitmaps += 1; },
    createRadialGradient() { counters.gradients += 1; return { addColorStop() {} }; },
  });
  const document = { hidden: false, hasFocus: () => true, transitioning:false, documentElement: { dataset: { themeVariant: theme }, classList: {contains:()=>document.transitioning} },
    createElement: () => { counters.canvases += 1; return { width: 0, height: 0, getContext: drawing }; } };
  const canvas = { width: 0, height: 0, dataset: {} };
  const motion = { matches: false }; const viewer = { open: false };
  const navigator = { connection: { saveData: false } };
  const window = { innerWidth: width, innerHeight: height, devicePixelRatio: ratio,
    requestAnimationFrame: (callback) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (callback) => { timers.set(++sequence, callback); return sequence; },
    clearTimeout: (id) => timers.delete(id),
  };
  const panoramaLayer = () => {
    const classes = new Set();
    return { style: {}, classList: { contains: (name) => classes.has(name), add: (name) => classes.add(name) } };
  };
  const panorama = panoramaLayer();
  const context = vm.createContext({ document, window, navigator, performance: { now: () => 0 },
    cosmosStarfield: canvas, cosmosContext: drawing(), cosmosPanorama: panorama, cosmosParallax: {},
    mediaViewer: viewer, motionPreference: motion,
  });
  vm.runInContext(`${cosmosSection('  let cosmosParallaxFrame =', '  const waitForCosmosImage =')}
    ${cosmosSection('  const makeCosmosRandom =', '  const setCosmosWindowFocused =')}
    globalThis.api = { resizeCosmosStarfield, drawCosmosStarfield, syncCosmosAnimation,
      resetCosmosParallax, pauseCosmosForInteraction, scheduleCosmosParallax,
      stars: () => cosmosStars.length, layer: () => cosmosStaticLayer,
      setFocused: (value) => { cosmosWindowFocused = value; },
      setCatalog: (value) => { cosmosCatalog = value; cosmosSceneDirty = true; },
    };`, context);
  return { ...context.api, counters, frames, timers, canvas, panorama, document, window, navigator, motion, viewer,
    tick: (timestamp) => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(timestamp)); },
    idle: () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((cb) => cb()); },
  };
}

test('Cosmos caches the faint starfield and all halos instead of reallocating each frame', () => {
  const h = cosmosHarness();
  h.resizeCosmosStarfield();
  h.drawCosmosStarfield(1000); // Warm caches.
  const before = { ...h.counters };
  for (let frame = 0; frame < 60; frame += 1) h.drawCosmosStarfield(1000 + frame * 34);
  assert.equal(h.stars(), 72);
  assert.ok(h.counters.arcs - before.arcs < 90 * 60, 'Bound animated paths, independent of catalogue size');
  assert.equal(h.counters.gradients, before.gradients, 'No per-frame gradient allocations');
  assert.equal(h.counters.canvases, before.canvases, 'No per-frame bitmap allocations');
  assert.ok(h.counters.bitmaps >= before.bitmaps + 60);
});

test('Cosmos budgets scale to mobile and 4K/Retina without exceeding two megapixels per layer', () => {
  for (const [width, height, ratio, stars] of [[390, 844, 3, 36], [3840, 2160, 2, 72]]) {
    const h = cosmosHarness({ width, height, ratio });
    h.resizeCosmosStarfield();
    assert.equal(h.stars(), stars);
    assert.ok(h.canvas.width * h.canvas.height <= 2005000);
    assert.ok(h.layer().width * h.layer().height <= 2005000);
    const before = { ...h.counters };
    h.resizeCosmosStarfield();
    assert.deepEqual(h.counters, before, 'Unchanged dimensions must reuse the scene');
  }
});

test('Cosmos stays bounded for a full real-star catalogue and rebuilds only when dirty', () => {
  const h = cosmosHarness();
  h.resizeCosmosStarfield();
  const oldLayer = h.layer();
  h.setCatalog(Array.from({ length: 2400 }, (_, index) => ({
    ra: index % 360, dec: (index % 180) - 90, parallax: 20, magnitude: 4 + (index % 4), colorIndex: .8,
  })));
  h.resizeCosmosStarfield();
  assert.notEqual(h.layer(), oldLayer);
  assert.equal(h.stars(), 72);
  const before = h.counters.arcs;
  h.drawCosmosStarfield(1000);
  assert.ok(h.counters.arcs - before < 90);
});

test('non-Cosmos themes do not allocate starfield textures or start an animation loop', () => {
  const h = cosmosHarness({ theme: undefined });
  h.document.documentElement.dataset.themeVariant = '';
  h.resizeCosmosStarfield(); h.syncCosmosAnimation(); h.scheduleCosmosParallax(1, 1);
  assert.equal(h.counters.canvases, 0);
  assert.equal(h.frames.size, 0);
  assert.equal(h.counters.clears, 0);
  const panoramas = [...html.matchAll(/<img class="cosmos-panorama[^"]*"[^>]+>/g)].map(([markup]) => markup);
  assert.equal(panoramas.length, 1);
  assert.doesNotMatch(panoramas[0], /\ssrc=/);
  assert.match(panoramas[0], /data-cosmos-src=/);
  assert.match(panoramas[0], /cosmos-real-sky-fast\.jpg/);
  assert.match(panoramas[0], /fetchpriority="high"/);
  assert.doesNotMatch(html, /cosmos-real-sky-preview\.jpg/);
  assert.match(html, /data-cosmos-image="[^">]+cosmos-real-sky-fast\.jpg/);
});

test('Cosmos keeps one eager full-quality panorama without swapping image sources', async () => {
  const mockImage = (source) => {
    const listeners = new Map(); const classes = new Set(); let assignments = 0;
    return {
      dataset: { cosmosSrc: source }, complete: false, naturalWidth: 0, fetchPriority: 'high', attributes: new Map([['src', source]]),
      getAttribute(name) { return this.attributes.get(name) || ''; },
      set src(value) { assignments += 1; this.attributes.set('src', value); this.complete = false; this.naturalWidth = 0; }, get src() { return this.attributes.get('src') || ''; },
      addEventListener(name, callback) { listeners.set(name, callback); },
      classList: { add: (name) => classes.add(name), contains: (name) => classes.has(name) },
      decode: async () => {},
      assignments: () => assignments,
      finish(name, width = 0) { this.complete = true; this.naturalWidth = width; listeners.get(name)?.(); },
    };
  };
  const full = mockImage('/full.jpg');
  const context = vm.createContext({ Promise, cosmosPanorama: full, mobileLayoutPreference: {matches:false} });
  vm.runInContext(`${cosmosSection('  let cosmosPanoramaPromise =', '  const makeCosmosRandom =')}
    globalThis.load = loadCosmosPanorama;`, context);
  const loading = context.load();
  assert.equal(full.src, '/full.jpg');
  assert.equal(full.assignments(), 0);
  full.finish('load', 2560);
  assert.equal(await loading, true);
  assert.equal(full.classList.contains('is-ready'), true);
});

test('Cosmos retries the full panorama after a temporary image error', async () => {
  const mockImage = (source, ready = false) => {
    const listeners = new Map(); const classes = new Set();
    return {
      dataset: { cosmosSrc: source }, complete: ready, naturalWidth: ready ? 640 : 0, fetchPriority: 'auto', attributes: new Map(ready ? [['src', source]] : []),
      getAttribute(name) { return this.attributes.get(name) || ''; },
      set src(value) { this.attributes.set('src', value); this.complete = false; this.naturalWidth = 0; },
      get src() { return this.attributes.get('src') || ''; },
      addEventListener(name, callback) { listeners.set(name, callback); },
      classList: { add: (name) => classes.add(name), contains: (name) => classes.has(name) },
      decode: async () => {},
      finish(name, width = 0) { this.complete = true; this.naturalWidth = width; listeners.get(name)?.(); },
    };
  };
  const full = mockImage('/full.jpg');
  const context = vm.createContext({ Promise, cosmosPanorama: full, mobileLayoutPreference: {matches:false} });
  vm.runInContext(`${cosmosSection('  let cosmosPanoramaPromise =', '  const makeCosmosRandom =')}
    globalThis.load = loadCosmosPanorama;`, context);
  const failed = context.load();
  await new Promise((resolve) => setImmediate(resolve));
  full.finish('error');
  assert.equal(await failed, false);
  await new Promise((resolve) => setImmediate(resolve));
  const retried = context.load();
  full.finish('load', 2560);
  assert.equal(await retried, true);
  assert.equal(full.classList.contains('is-ready'), true);
});

test('Cosmos stops painting when hidden, unfocused, covered, reduced-motion or data-saving', () => {
  const reasons = [
    (h) => { h.document.hidden = true; }, (h) => h.setFocused(false),
    (h) => { h.viewer.open = true; }, (h) => { h.motion.matches = true; },
    (h) => { h.navigator.connection.saveData = true; },
    (h) => { h.document.documentElement.dataset.themeVariant = ''; },
  ];
  for (const pause of reasons) {
    const h = cosmosHarness();
    h.syncCosmosAnimation();
    assert.equal(h.frames.size, 1);
    const before = { ...h.counters };
    pause(h); h.syncCosmosAnimation(); h.scheduleCosmosParallax(1, 1); h.tick(500);
    assert.equal(h.frames.size, 0);
    assert.deepEqual(h.counters, before);
  }
});

test('Cosmos gives scrolling and input priority, then resumes one animation loop', () => {
  const h = cosmosHarness();
  h.syncCosmosAnimation();
  h.pauseCosmosForInteraction(); h.pauseCosmosForInteraction();
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 1);
  h.idle(); h.syncCosmosAnimation();
  assert.equal(h.frames.size, 1);
  h.tick(500);
  assert.equal(h.frames.size, 1);
});

test('Cosmos yields during theme transitions and resumes a single animation loop', () => {
  const h = cosmosHarness();
  h.syncCosmosAnimation();
  assert.equal(h.frames.size, 1);
  h.document.transitioning = true;
  h.syncCosmosAnimation();
  assert.equal(h.frames.size, 0);
  h.document.transitioning = false;
  h.syncCosmosAnimation();
  h.syncCosmosAnimation();
  assert.equal(h.frames.size, 1);
});

test('Cosmos moves the cheap panorama every display frame while throttling canvas paints', () => {
  const h = cosmosHarness();
  h.syncCosmosAnimation();
  h.scheduleCosmosParallax(1, 1);
  h.tick(1000);
  const firstTransform = h.panorama.style.transform;
  const paints = h.counters.clears;
  h.tick(1016);
  assert.notEqual(h.panorama.style.transform, firstTransform);
  assert.equal(h.counters.clears, paints);
  assert.equal(h.frames.size, 1);
});

test('mobile navigation exposes only the visible panel and restores chat-card focus', () => {
  let writes = 0;
  const attributes = (panel) => ({
    inert: false,
    values: new Map(),
    getAttribute(name) { return this.values.get(name) ?? null; },
    hasAttribute(name) { return this.values.has(name); },
    toggleAttribute(name,force) { if (force) this.setAttribute(name,''); else this.removeAttribute(name); },
    setAttribute(name, value) { ++writes; this.values.set(name, value); },
    removeAttribute(name) { ++writes; this.values.delete(name); },
  });
  const navRail = attributes();
  const listPanel = attributes();
  const chatPanel = attributes();
  const preference = { matches: true };
  const classes = new Set();
  let focusCount = 0;
  const app = { classList: {
    contains: (name) => classes.has(name),
    toggle: (name, force) => { if (force) classes.add(name); else classes.delete(name); },
  } };
  const list = { querySelector: () => ({ focus: () => { focusCount += 1; } }) };
  const window = { matchMedia: () => preference, requestAnimationFrame: (callback) => callback() };
  const context = vm.createContext({ app, navRail, listPanel, chatPanel, list, window, syncNativeVisibleConversation: () => {} });
  vm.runInContext(`let mobileChatDismissed = false;
    const getChatId = () => 42;
    const mobileLayoutPreference = window.matchMedia('');
    ${section('  const syncMobilePanelAccessibility =', '  const bindMobileLayout =', mobileLayoutSource)}
    globalThis.api = { syncMobilePanelAccessibility, setChatPanelOpen };`, context);

  context.api.syncMobilePanelAccessibility();
  assert.equal(chatPanel.inert, true);
  assert.equal(chatPanel.values.get('aria-hidden'), 'true');
  context.api.setChatPanelOpen(true);
  assert.equal(navRail.inert, true);
  assert.equal(navRail.values.has('inert'), true);
  assert.equal(listPanel.inert, true);
  assert.equal(chatPanel.inert, false);
  assert.equal(chatPanel.values.get('aria-hidden'), 'false');
  writes = 0;
  context.api.setChatPanelOpen(true);
  context.api.syncMobilePanelAccessibility();
  assert.equal(writes, 0, 'Repeated active chat setup must preserve the accessibility tree');
  context.api.setChatPanelOpen(false, { restoreFocus: true, userInitiated: true });
  assert.equal(focusCount, 1);
  assert.equal(context.api.setChatPanelOpen(true), false);
  assert.equal(classes.has('chat-open'), false);
  assert.equal(context.api.setChatPanelOpen(true, { userInitiated: true }), true);
  assert.equal(classes.has('chat-open'), true);
  preference.matches = false;
  context.api.syncMobilePanelAccessibility();
  assert.equal(navRail.inert, false);
  assert.equal(navRail.values.has('inert'), false);
  assert.equal(listPanel.values.has('aria-hidden'), false);
  assert.equal(chatPanel.values.has('aria-hidden'), false);
});

test('Cosmos defers resizing behind media and restores the scene on close, including reduced motion', () => {
  const h = cosmosHarness();
  h.syncCosmosAnimation();
  h.viewer.open = true;
  h.window.innerWidth = 390;
  const before = { ...h.counters };
  h.resizeCosmosStarfield(); h.syncCosmosAnimation();
  assert.deepEqual(h.counters, before);
  h.viewer.open = false;
  h.motion.matches = true;
  h.syncCosmosAnimation();
  assert.equal(h.stars(), 36);
  assert.equal(h.frames.size, 0);
  assert.ok(h.counters.clears > before.clears);
});

test('media previews defer offscreen images and avoid preloading full video files', () => {
  const attachments = section('  const messageAttachment =', '  const retainMessageMedia =', messageMedia);
  assert.doesNotMatch(attachments, /loading = 'eager'|preload = 'auto'/);
  const previews = mediaPreviews;
  assert.match(previews, /image.loading = 'lazy'/);
  assert.match(previews, /video.preload = 'metadata'/);
  assert.match(attachments, /attachmentPreviewImage\(message.attachment, 'display'/);
  assert.match(css, /data-theme-variant="cosmos"\] \.app-shell \{[^}]*backdrop-filter: none;/);
  assert.match(css, /@media \(max-width: 520px\), \(pointer: coarse\) and \(max-height: 520px\) \{[\s\S]*?\.message-area \{ overflow-x: hidden; \}/);
  assert.match(css, /\.message-quick-actions \{ contain: layout paint; \}/);
  assert.match(css, /\.message-quick-actions button::after \{ display: none; \}/);
  assert.match(css, /\.messenger-app\.chat-open \.list-panel \{ visibility: hidden;/);
});

test('reload remains at the exact end after chrome, draft and media layout settle', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd();
  h.observeConversationGeometry();
  h.observeConversationGeometry();
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  assert.ok(h.observed().has(h.area));
  assert.ok(h.observed().has(h.row));
  h.area.clientHeight = 440; // Header/composer or multiline draft appears.
  h.emit('scroll'); // A layout-generated event must not turn end intent off.
  assert.equal(h.captureConversationViewport().atEnd, true);
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 1560);
  h.area.scrollHeight = 3500; // Image/font finishes after the initial frames.
  assert.equal(h.captureConversationViewport().atEnd, true);
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 3060);
  assert.equal(h.earlierLoads(), 0);
});

test('a wheel burst in history does not measure the end on every input or rescan saved rows', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd(); h.flush();
  h.emit('wheel', {deltaY:-80});
  h.area.scrollTop = 720; h.emit('scroll'); h.flush();
  let reads = 0, queries = 0;
  Object.defineProperty(h.area, 'scrollHeight', {get() { reads++; return 2000; }});
  const find = h.area.querySelector;
  h.area.querySelector = selector => { queries++; return find(selector); };
  for (let index = 0; index < 24; index++) h.emit('wheel', {deltaY:-6});
  assert.equal(reads, 0);
  h.emit('scroll'); h.flush();
  assert.ok(queries <= 1);
  assert.equal(h.followsEnd(), false);
});

test('manual wheel scroll preserves history instead of chasing late media', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd();
  h.emit('wheel', { deltaY: -400 });
  h.area.scrollTop = 900;
  h.emit('scroll');
  h.area.scrollHeight += 500;
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 900);
  const saved = h.captureConversationViewport();
  assert.equal(h.followsEnd(), false); // Reading is preserved until a reload.
  assert.equal(saved.atEnd, true); // Session storage only remembers the chat.
  assert.equal(saved.messageId, '');
  assert.equal(saved.offset, 0);
  assert.equal(h.jumpBottom.hidden, false);
});

for (const dx of [-70, 92]) {
  test(`horizontal ${dx < 0 ? 'reply' : 'back'} swipe keeps following incoming messages at the bottom`, () => {
    const h = viewportHarness(); h.scrollConversationToEnd(); h.flush();
    h.emit('touchstart', { touches: [{ clientX: 120, clientY: 100 }] });
    h.emit('touchmove', { touches: [{ clientX: 120 + dx, clientY: 108 }] });
    h.area.scrollHeight += 200; h.resize(); h.flush();
    assert.equal(h.followsEnd(), true);
    assert.equal(h.area.scrollTop, h.area.scrollHeight - h.area.clientHeight);
  });
}

for (const gesture of ['wheel', 'touch', 'scrollbar', 'keyboard']) {
  test(`a queued bottom scroll cannot undo ${gesture} intent to read earlier messages`, () => {
    const h = viewportHarness(); h.scrollConversationToEnd(); h.flush();
    if (gesture === 'wheel') h.emit('wheel', { deltaY: -400 });
    else if (gesture === 'touch') {
      h.emit('touchstart', { touches: [{ clientY: 100 }] });
      h.emit('touchmove', { touches: [{ clientY: 200 }] });
    } else if (gesture === 'scrollbar') h.emit('pointerdown', { target: h.area });
    else h.emit('keydown', { target: {}, key: 'PageUp' });
    // A previous programmatic/layout scroll is still queued while the input
    // event arrives, before the browser applies its default upward scrolling.
    h.emit('scroll');
    h.area.scrollTop = 700; h.emit('scroll');
    h.area.scrollHeight += 500; h.resize(); h.flush();
    assert.equal(h.area.scrollTop, 700);
    assert.equal(h.followsEnd(), false);
    assert.equal(h.jumpBottom.hidden, false);
  });
}

test('jump-to-bottom affordance appears away from the end and hides after returning', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd(); h.flush();
  assert.equal(h.jumpBottom.hidden, true);
  h.releaseConversationEnd(); h.area.scrollTop = 500; h.emit('scroll');
  h.tick(); // Visual controls are batched into the next animation frame.
  assert.equal(h.jumpBottom.hidden, false);
  h.scrollConversationToEnd(true);
  assert.equal(h.area.lastScroll.behavior, 'smooth');
  assert.equal(h.jumpBottom.hidden, true);
});

test('receipts and row resizing preserve an in-flight scroll when an incoming reply appears', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd(); h.flush();
  const smoothTargets = [];
  // Like the browser, defer the first position change until the next frame.
  h.area.scrollTo = options => smoothTargets.push(options.top);
  h.area.scrollHeight += 148;
  h.scrollConversationToEnd(true, { preserveMotion: true });
  h.resize();
  h.scrollConversationToEnd(false, { preserveMotion: true });
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  assert.deepEqual(smoothTargets, [2148]);
  assert.equal(h.jumpBottom.hidden, true);

  // Media or quote layout can extend the target during the same scroll.
  h.area.scrollHeight += 20;
  h.resize();
  assert.deepEqual(smoothTargets, [2148, 2168]);
  assert.equal(h.area.scrollTop, 1400);
  h.releaseConversationEnd();
  h.area.scrollTop = 1200;
  h.resize(); h.flush();
  assert.equal(h.area.scrollTop, 1200);
  assert.equal(h.jumpBottom.hidden, false);
});

test('a nearby return skips native animation only if the last row is still a spacer', () => {
  for (const end of [76, 80]) {
    const h = viewportHarness({ conversationWindows: new Map([[1, { end, messages: Array(80) }]]) });
    h.area.scrollTop = 800;
    h.releaseConversationEnd();
    h.scrollConversationToEnd(true);
    assert.equal(h.area.lastScroll?.behavior, end < 80 ? undefined : 'smooth');
    h.area.scrollHeight += 8;
    h.flush();
    if (end < 80) assert.equal(h.area.scrollTop, 1408);
  }
});

test('a distant jump reaches the end immediately instead of animating hundreds of messages', () => {
  const h = viewportHarness();
  h.area.scrollHeight = 12000; h.area.scrollTop = 100;
  h.releaseConversationEnd(); h.emit('scroll');
  h.scrollConversationToEnd(true); h.flush();
  assert.equal(h.area.scrollTop, 11400);
  assert.equal(h.area.lastScroll, undefined);
  assert.equal(h.jumpBottom.hidden, true);
});

test('a distant jump follows virtualized height growth to the real last message', () => {
  const h = viewportHarness();
  h.area.scrollHeight = 12000; h.area.scrollTop = 100;
  h.releaseConversationEnd(); h.emit('scroll');
  h.scrollConversationToEnd(true);
  assert.equal(h.area.scrollTop, 11400);
  h.tick();
  h.area.scrollHeight = 13800; // The latest virtual window replaces estimated spacers.
  h.flush();
  assert.equal(h.area.scrollTop, 13200);
});

test('all clients render an accessible jump-to-bottom control outside the composer', () => {
  assert.match(html, /<div class="message-stage">[\s\S]*data-conversation-jump-bottom[\s\S]*<\/div>[\s\S]*<footer class="composer">/);
  assert.match(html, /data-action="jump-to-bottom"[\s\S]*aria-label="К последнему сообщению"/);
  assert.match(css, /\.message-stage \{[^}]*position: relative;[^}]*flex: 1 1 auto/);
  assert.match(css, /\.conversation-jump-bottom \{[^}]*position: absolute;[^}]*bottom: 14px/);
  assert.match(conversationCommandsSource, /'jump-to-bottom':[\s\S]*scrollConversationToEnd\(true\)/);
});

for (const gesture of ['touch', 'scrollbar', 'keyboard']) {
  test(`${gesture} can cancel a queued end restoration`, () => {
    const h = viewportHarness();
    h.scrollConversationToEnd();
    if (gesture === 'touch') {
      h.emit('touchstart', { touches: [{ clientY: 100 }] });
      h.emit('touchmove', { touches: [{ clientY: 200 }] });
    } else if (gesture === 'scrollbar') h.emit('pointerdown', { target: h.area });
    else h.emit('keydown', { target: {}, key: 'PageUp' });
    h.area.scrollTop = 800;
    h.emit('scroll');
    h.resize();
    h.flush();
    assert.equal(h.area.scrollTop, 800);
    assert.equal(h.followsEnd(), false);
  });
}

test('selection scrolling survives resize and deselection until an explicit return to the end', () => {
  let selection;
  const h = viewportHarness({ getSelection: () => selection });
  h.scrollConversationToEnd();
  selection = {anchorNode:h.row, focusNode:h.row, isCollapsed:false};
  h.area.scrollTop = 750;
  h.emit('scroll');
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 750);
  assert.equal(h.followsEnd(), false);
  selection = null;
  h.area.scrollHeight += 320;
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 750);
  assert.equal(h.followsEnd(), false);
  h.area.scrollTop = h.area.scrollHeight;
  h.emit('scroll');
  h.flush();
  assert.equal(h.followsEnd(), true);
  h.area.scrollHeight += 80;
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 1800);
});

test('a small image resize and a requested smooth return keep following even with text selected', () => {
  const h = viewportHarness({ getSelection: () => ({anchorNode:h.row, focusNode:h.row, isCollapsed:false}) });
  h.scrollConversationToEnd();
  h.flush();
  h.area.scrollHeight += 32;
  h.emit('scroll');
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 1432);
  h.area.scrollHeight += 360;
  h.scrollConversationToEnd(true);
  h.area.scrollTop = 1500;
  h.emit('scroll');
  assert.equal(h.followsEnd(), true);
});

test('a collapsed caret, an outside selection or a detached old chat does not stop end tracking', () => {
  let selection;
  const h = viewportHarness({ getSelection: () => selection });
  h.scrollConversationToEnd();
  h.flush();
  for (selection of [
    {anchorNode:h.row, focusNode:h.row, isCollapsed:true},
    {anchorNode:h.row, focusNode:{}, isCollapsed:false},
    {anchorNode:{}, focusNode:{}, isCollapsed:false},
  ]) {
    h.area.scrollHeight += 100;
    h.emit('scroll');
    h.resize();
    h.flush();
    assert.equal(h.followsEnd(), true);
    assert.equal(h.area.scrollHeight - h.area.clientHeight, h.area.scrollTop);
  }
});

test('returning manually to the bottom resumes following', () => {
  const h = viewportHarness();
  h.releaseConversationEnd();
  h.area.scrollTop = 1400;
  h.emit('scroll');
  assert.equal(h.followsEnd(), true);
  h.area.scrollHeight += 300;
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 1700);
});

test('a legacy reading anchor never overrides the end on reload', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd();
  h.setPending({ userId: 7, chatId: 1, atEnd: false, messageId: '42', offset: -24 });
  assert.equal(h.restoreStoredConversationViewport(1), true);
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  assert.equal(h.followsEnd(), true);
  assert.equal(h.captureConversationViewport().offset, 0);
});

test('a deleted or uncached legacy anchor does not delay scrolling to the end', () => {
  const h = viewportHarness();
  h.setPending({ userId: 7, chatId: 1, atEnd: false, messageId: '99', offset: 12 });
  assert.equal(h.restoreStoredConversationViewport(1), true);
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  assert.equal(h.captureConversationViewport().messageId, '');
  // The fresh response and late attachments increase the scrollable height.
  h.area.scrollHeight = 4500;
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 3900);
});

test('unchanged scroll captures write the selected chat once and closing allows it to be saved again', () => {
  const h = viewportHarness();
  for (let index = 0; index < 30; index++) {
    h.area.scrollTop = index * 12;
    h.captureConversationViewport();
  }
  assert.equal(h.writes(), 1);
  h.clearConversationViewport();
  assert.equal(h.readConversationViewport(7), null);
  h.captureConversationViewport();
  assert.equal(h.writes(), 2);
  assert.equal(h.readConversationViewport(7).chatId, 1);
});

test('reading before pagehide then reloading restores the chat, never its old position', () => {
  const h = viewportHarness();
  h.releaseConversationEnd();
  h.area.scrollTop = 200;
  h.captureConversationViewport();
  const saved = h.readConversationViewport(7);
  assert.equal(saved.chatId, 1);
  assert.equal(saved.atEnd, true);
  assert.equal(saved.messageId, '');
  h.setPending(saved);
  h.restoreStoredConversationViewport(1);
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  assert.equal(h.earlierLoads(), 0);
});

test('old persisted offsets are discarded when reading storage after an upgrade', () => {
  const h = viewportHarness();
  h.saved.set('viewport', JSON.stringify({ version: 1, userId: 7, chatId: 1, atEnd: false, messageId: '42', offset: -24 }));
  const saved = h.readConversationViewport(7);
  assert.equal(saved.atEnd, true);
  assert.equal(saved.messageId, '');
  assert.equal(saved.offset, 0);
  h.setPending(saved);
  h.restoreStoredConversationViewport(1);
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  assert.doesNotMatch(renderSource, /storedAnchorIndex|pendingConversationViewport\.messageId/);
});

test('native restoration is disabled at startup and pageshow rechecks the end', () => {
  const window = { history: { scrollRestoration: 'auto' } };
  vm.runInNewContext(bootSource + '\nwindow.TaktBootUI({ app });', {
    window, app: { querySelector: () => null, classList: { add() {} } },
  });
  assert.equal(window.history.scrollRestoration, 'manual');
  const h = viewportHarness();
  h.scrollConversationToEnd();
  h.flush();
  h.area.scrollTop = 300;
  h.emit('window:pageshow');
  h.flush();
  assert.equal(h.area.scrollTop, 1400);
  h.releaseConversationEnd();
  h.area.scrollTop = 300;
  h.emit('window:pageshow');
  h.flush();
  assert.equal(h.area.scrollTop, 300); // Explicit scrolling still takes precedence.
});

test('the tab stays named Takt after locale changes and unread notifications clear', () => {
  assert.match(html, /<title>Такт<\/title>/);
  assert.match(html, /property="og:title" content="Такт"/);
  assert.match(html, /name="twitter:title" content="Такт"/);
  const document = { title: '' };
  let english = false;
  const serverState = { chats: [{ unread_count: 0 }] };
  const context = vm.createContext({ window: {}, document, serverState, tr: (ru, en) => english ? en : ru });
  const { syncTabNotification } = initNotificationIndicators(context);
  syncTabNotification();
  assert.equal(document.title, 'Такт');
  english = true;
  syncTabNotification();
  assert.equal(document.title, 'Такт');
  serverState.chats[0].unread_count = 2;
  syncTabNotification();
  assert.equal(document.title, '(2) new message — Такт');
  serverState.chats[0].unread_count = 0;
  syncTabNotification();
  assert.equal(document.title, 'Такт');
});

test('desktop app badges follow unread messages and clear after reading', async () => {
  const browserBadges = [];
  const nativeBadges = [];
  const context = vm.createContext({
    serverState: { chats: [{ unread_count: 2 }, { unread_count: 3 }] },
    navigator: {
      setAppBadge: async (count) => browserBadges.push(count),
      clearAppBadge: async () => browserBadges.push(0),
    },
    window: {
      __TAURI__: { core: { invoke: async (command, payload) => nativeBadges.push({ command, ...payload }) } },
    },
  });
  const { syncAppBadge } = initNotificationIndicators(context);
  await syncAppBadge();
  await syncAppBadge(0);
  assert.deepEqual(browserBadges, []);
  assert.deepEqual(nativeBadges, [
    { command: 'set_unread_badge', count: 5 },
    { command: 'set_unread_badge', count: 0 },
  ]);
  context.window.__TAURI__ = undefined;
  await syncAppBadge();
  await syncAppBadge(0);
  assert.deepEqual(browserBadges, [5, 0]);
  assert.match(section('  const syncOpenChatChrome =', '  return { formatPresence', presenceSource), /void syncAppBadge\(\);[\s\S]+syncTabNotification\(\);/);
  assert.match(conversationCommandsSource, /'mark-chat-unread':[\s\S]+void syncAppBadge\(\);[\s\S]+syncTabNotification\(\);/);
});

test('sent messages are silent while incoming tones and calls still play', () => {
  const oscillators = [];
  const gains = [];
  const filters = [];
  class AudioContext {
    constructor() { this.currentTime = 10; this.state = 'running'; this.destination = {}; }
    createOscillator() {
      const oscillator = {
        type: '', frequency: { value: 0 },
        connect: (target) => target,
        start: (at) => { oscillator.startedAt = at; },
        stop: (at) => { oscillator.stoppedAt = at; },
      };
      oscillators.push(oscillator);
      return oscillator;
    }
    createGain() {
      const ramps = [];
      const gain = {
        gain: {
          setValueAtTime: (value, at) => ramps.push({ type: 'set', value, at }),
          exponentialRampToValueAtTime: (value, at) => ramps.push({ type: 'ramp', value, at }),
        },
        connect: (target) => target,
      };
      gains.push(ramps);
      return gain;
    }
    createBiquadFilter() {
      const changes = [];
      const filter = {
        type: '', Q: { value: 0 },
        frequency: {
          setValueAtTime: (value, at) => changes.push({ type: 'set', value, at }),
          exponentialRampToValueAtTime: (value, at) => changes.push({ type: 'ramp', value, at }),
        },
        connect: (target) => target,
      };
      filters.push({ filter, changes });
      return filter;
    }
    resume() {}
  }
  const context = vm.createContext({
    window: { AudioContext },
    document: { hidden: false },
    packagedDesktop: false,
    packagedMac: false,
  });
  vm.runInContext(`
    ${soundSource}
    globalThis.playForPlatform = (...kinds) => {
      const { unlockSounds, playSound } = window.TaktChatSounds({ packagedDesktop, packagedMac, getSoundsEnabled: () => true });
      unlockSounds();
      kinds.forEach(kind => playSound(kind));
    };
    playForPlatform('sent', 'incoming');
  `, context);
  assert.deepEqual(oscillators.map((item) => item.frequency.value), [523.25, 659.25]);
  assert.deepEqual(oscillators.map((item) => item.type), ['sine', 'sine']);
  assert.deepEqual(gains.map((ramps) => Math.max(...ramps.map((item) => item.value))), [.0336, .024]);
  assert.equal(filters[0].filter.type, 'lowpass');
  assert.equal(filters[0].filter.Q.value, .55);
  assert.deepEqual(filters[0].changes.map((item) => item.value), [1850, 1050]);
  assert.ok(oscillators[1].stoppedAt - oscillators[0].startedAt >= .49);

  context.packagedDesktop = true;
  context.playForPlatform('sent', 'incoming');
  assert.equal(oscillators.length, 4);
  assert.deepEqual(gains.slice(-2).map((ramps) => Math.max(...ramps.map((item) => item.value))), [.0704, .0512]);

  context.packagedMac = true;
  context.playForPlatform('incoming', 'sent');
  assert.equal(oscillators.length, 6);
  assert.deepEqual(gains.slice(-2).map((ramps) => Math.max(...ramps.map((item) => item.value))), [.1344, .096]);

  context.packagedDesktop = false;
  context.packagedMac = false;
  context.navigator = { userAgent: 'Android' };
  context.playForPlatform('sent', 'incoming', 'call');
  assert.equal(oscillators.length, 10);
  assert.deepEqual(gains.slice(-4).map((ramps) => Math.max(...ramps.map((item) => item.value))), [.105, .075, .28, .32]);
  assert.deepEqual(oscillators.slice(-2).map((item) => item.frequency.value), [440, 587.33]);
});

test('chat and inbox refreshes reuse decoded avatar elements', () => {
  const onlineDot = { removed: false, remove() { this.removed = true; } };
  const avatar = {
    className: 'avatar avatar-blue',
    classList: { contains: (name) => name === 'avatar' },
    dataset: { avatarValue: '/api/users/5/avatar' },
    querySelector: (selector) => selector === '.online-dot' ? onlineDot : null,
  };
  const list = { querySelectorAll: () => [{ dataset: { chatId: '8' }, children: [avatar] }] };
  const context = vm.createContext({
    list,
    make: () => { throw new Error('A loaded avatar should be reused'); },
    setAvatar: (node, value) => {
      assert.equal(value, '/api/users/5/avatar');
      return node;
    },
  });
  vm.runInContext(`
    ${avatars.slice(avatars.indexOf('  const captureListAvatars ='), avatars.lastIndexOf('  return { setAvatar'))}
    const retained = captureListAvatars('.view-card');
    globalThis.result = reuseListAvatar(retained, 8, 'avatar avatar-mint is-person', '/api/users/5/avatar', 'Мария');
  `, context);
  assert.equal(context.result, avatar);
  assert.equal(avatar.className, 'avatar avatar-mint is-person');
  assert.equal(onlineDot.removed, true);

  const inboxSource = readFileSync(new URL('../static/js/inbox-list.js', import.meta.url), 'utf8');
  const listSource = readFileSync(new URL('../static/js/conversation-cards.js', import.meta.url), 'utf8');
  assert.match(listSource, /const renderSpaces = \(\) => renderChats\(true\)/);
  for (const render of [
    inboxSource,
    listSource.slice(listSource.indexOf('  const renderChats ='), listSource.indexOf('  const renderSpaces =')),
  ]) {
    assert.match(render, /captureListAvatars\('\.(?:inbox|view)-card'\)/);
    assert.match(render, /reuseListAvatar\(retainedAvatars/);
  }
});

test('native avatar resources on all platforms remain images instead of visible transport URLs', () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(`
    ${imageSources}
    const { isAvatarImage } = window.TaktImageSources;
    globalThis.results = [
      isAvatarImage('/api/users/3/avatar?v=178803'),
      isAvatarImage('blob:https://151.243.181.177/avatar'),
      isAvatarImage('data:image/png;base64,AA=='),
      isAvatarImage('takt-api://localhost/api/users/3/avatar?v=178803&__takt_native_token=secret'),
      isAvatarImage('takt-api://elsewhere/api/users/3/avatar'),
      isAvatarImage('takt-api://localhost/api/attachments/3'),
      isAvatarImage('https://takt-api.localhost/api/users/3/avatar?v=1&__takt_native_token=secret'),
      isAvatarImage('http://takt-api.localhost/api/users/3/avatar?v=1&__takt_native_token=secret'),
      isAvatarImage('https://takt-api.localhost.evil.test/api/users/3/avatar'),
      isAvatarImage('https://elsewhere/api/users/3/avatar'),
      isAvatarImage('https://takt-api.localhost/api/attachments/3'),
    ];
  `, context);
  assert.deepEqual(Array.from(context.results), [true, true, true, true, false, false, true, true, false, false, false]);
  assert.match(avatars, /image\.alt = ''/);
});

test('native images retry transient protocol errors and avoid broken-image text', async () => {
  const timers = [];
  const context = vm.createContext({
    crypto: { randomUUID: () => 'load-token' },
    window: { setTimeout: (callback) => { timers.push(callback); } },
  });
  vm.runInContext(`
    ${imageSources}
    globalThis.load = window.TaktImageSources.loadImageSource;
  `, context);
  const source = 'takt-api://localhost/api/attachments/42?__takt_native_token=secret';
  const listeners = [];
  const image = {
    dataset: {}, src: '',
    addEventListener: (name, callback) => { if (name === 'error') listeners.push(callback); },
  };
  context.load(image, source, { retries: 2 });
  assert.equal(image.src, source);
  listeners.shift()(); timers.shift()();
  assert.equal(image.src, source);
  listeners.shift()(); timers.shift()();
  assert.equal(image.src, source);
  assert.match(mediaPreviews, /image\.alt = '';/);
  assert.match(mediaPreviews, /image\.addEventListener\('load'/);
  assert.match(css, /\.attachment-image\.is-unavailable img,[^}]*opacity: 0/s);
});

test('a frame from another chat cannot move the current conversation', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd();
  h.changeChat();
  h.area.scrollTop = 300;
  h.flush();
  assert.equal(h.area.scrollTop, 300);
});

test('reduced motion and browsers without ResizeObserver retain a working fallback', () => {
  const h = viewportHarness({ reducedMotion: true, resizeObserver: false });
  h.scrollConversationToEnd(true);
  h.flush();
  assert.equal(h.area.lastScroll, undefined);
  h.area.clientHeight = 500;
  h.resize();
  h.flush();
  assert.equal(h.area.scrollTop, 1500);
});

test('session snapshots are isolated by user and invalid storage is ignored', () => {
  const h = viewportHarness();
  h.captureConversationViewport();
  assert.equal(h.readConversationViewport(8), null);
  assert.equal(h.readConversationViewport(7).chatId, 1);
  h.saved.set('viewport', '{broken');
  assert.equal(h.readConversationViewport(7), null);
});

test('chat chrome is visible before cached messages are measured', () => {
  const openChat = conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard');
  const showChrome = openChat.indexOf("chatPanel.classList.remove('has-no-chat')");
  const revealPanel = openChat.indexOf('setChatPanelOpen(true, { userInitiated })');
  assert.ok(showChrome >= 0 && showChrome < openChat.indexOf('restoreConversationView(chatId)'));
  assert.ok(showChrome < openChat.indexOf('renderMessages(visiblePayload'));
  assert.ok(revealPanel > openChat.indexOf('renderMessages(visiblePayload'));
  assert.ok(revealPanel > openChat.indexOf('renderConversationPlaceholder(chatId)'));
  assert.ok(openChat.indexOf('if (!mobileLayoutPreference.matches) focusComposer') > revealPanel);
  assert.match(openChat, /messages\$\{markRead \? '\?read=1' : '\?peek=1'\}/);
  assert.match(openChat, /if \(markRead\) manuallyUnreadChats\.delete\(chatId\)/);
});

test('profile pointer focus stays quiet and keyboard navigation restores its indicator', () => {
  const handlers = {}, trigger = { dataset: {}, addEventListener: (name, handler) => { handlers[name] = handler; } };
  vm.runInNewContext(section('  const profileTrigger =', '  const authDialog ='), {
    app: { querySelector: () => trigger }, document: { addEventListener: (name, handler) => { handlers[name] = handler; } },
  });
  handlers.pointerdown();
  assert.equal(trigger.dataset.pointerFocus, 'true');
  handlers.keydown();
  assert.equal(trigger.dataset.pointerFocus, undefined);
});

test('background tabs neither stay online nor mark a preloaded mobile chat as read', () => {
  assert.match(localPresenceSource, /const hasNativeAppStateBridge = \(\) => typeof window\.TaktNativeAppState\?\.isForeground === 'function'/);
  assert.match(localPresenceSource, /const presenceSurfaceActive = \(\) => !document\.hidden && nativeAppIsForeground\(\)[\s\S]*hasNativeAppStateBridge\(\) \|\| document\.hasFocus\(\)/);
  assert.match(localPresenceSource, /const presenceRecentlyActive = \(now = Date\.now\(\)\) => now - lastPresenceActivityAt < presenceIdleMs/);
  assert.match(localPresenceSource, /const presenceWindowActive = \(\) => presenceSurfaceActive\(\) && presenceRecentlyActive\(\)/);
  assert.match(readActivitySource, /presenceWindowActive\(\) && followsEnd\(\)/);
  assert.match(localPresenceSource, /body: JSON\.stringify\(\{ active, presence_id: presenceId \}\)/);
  assert.match(clientLifecycleSource, /\['pointerdown', 'keydown', 'wheel'\]/);
  assert.match(clientLifecycleSource, /takt-native-app-state/);
  assert.match(localPresenceSource, /wasIdle && event\?\.target\?\.closest\?\.\('\.chat-panel'\)/);
  assert.match(clientLifecycleSource, /window\.addEventListener\('blur', \(\) => suspendPresence\(\)\)/);
  assert.match(clientLifecycleSource, /suspendPresence\(true\)/);
  assert.match(clientStateSource, /const activeChatIsVisible = conversationCanMarkRead\(navigation\.activeChatId\)/);
  assert.match(conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard'), /markRead \? '\?read=1' : '\?peek=1'/);
});

test('packaged apps use native notification permission and FCM delivery outside the process', () => {
  const notificationSource = pushSource + notificationPreferencesSource + clientSessionSource + script;
  const realtimeSource = realtimeEventRouter;
  assert.match(notificationSource, /request_native_notification_permission/);
  assert.match(notificationSource, /native_notification_permission/);
  assert.match(nativeDeliverySource, /play_native_notification_sound/);
  assert.match(nativeDeliverySource, /show_native_notification/);
  assert.match(notificationSource, /takt\.native-notification-prompted/);
  assert.match(notificationSource, /notificationDevice\.channel === 'native'/);
  assert.match(notificationSource, /TaktFirebasePush/);
  assert.match(notificationSource, /native_android_enabled/);
  assert.match(notificationSource, /nativeFcmCanPost/);
  assert.match(notificationSource, /requestNativeFcmToken/);
  assert.match(notificationSource, /\/api\/push\/native/);
  assert.match(notificationSource, /rememberRegistration/);
  assert.match(notificationSource, /FCM доставит сообщение/);
  assert.match(realtimeSource, /notificationCandidates\.push\(\{ \.\.\.\(event\.payload \|\| \{\}\), chat_id: Number\(event\.chat_id \|\| 0\),/);
  assert.match(realtimeSource, /packagedDesktop \|\| !presenceSurfaceActive\(\)/);
  assert.match(realtimeSource, /showNativeNotification\(incomingNotification\.sender, messageSummaryText\(incomingNotification\), incomingNotification\.avatar_url,[\s\S]*incomingNotification\.chat_id, shouldPlayIncomingSound, deliveryAllowed\)/);
  assert.match(nativeDeliverySource, /nativeNotificationAvatar\(avatarUrl\)/);
  assert.match(nativeLib, /notification\.icon\(Path::new\(&path\), IconCrop::Circular/);
  assert.doesNotMatch(nativeLib, /notification\.image_path\(/);
  assert.match(androidPushService, /val avatar = notificationAvatar\(data\["avatar_url"\]\)/);
  assert.match(androidPushService, /NotificationVisibilityPolicy\.shouldSuppress/);
  assert.doesNotMatch(androidPushService, /if \(appForeground && !forceShow\) return/);
  assert.match(clientSessionSource, /syncPushSubscription\(promptForNativeNotifications\)/);
  assert.match(clientSessionSource, /\(nativeFcmSupported\(\) \|\| macOS\) && nativeNotificationPromptNeeded\(\)/);
  assert.match(notificationIndicatorsSource, /setVisibleConversation\(String\(userId\), String\(chatId\), visible\)/);
  assert.match(clientLifecycleSource, /consumePendingChatId/);
  assert.match(clientLifecycleSource, /takt-open-chat/);
});

test('Android message notifications show the sender avatar with a Takt app badge', () => {
  assert.match(androidPushService, /Person\.Builder\(\)\s*\.setName\(senderName\)/);
  assert.match(androidPushService, /IconCompat\.createWithAdaptiveBitmap\(portrait\)/);
  assert.match(androidPushService, /IconCompat\.createWithBitmap\(portrait\)/);
  assert.match(androidPushService, /val portrait = avatar \?: initialsIcon\(senderName\)/);
  assert.match(androidPushService, /delivery\.awaitPortrait\(\)/);
  assert.match(androidPushService, /NotificationCompat\.MessagingStyle\(localUser\)/);
  assert.match(androidPushService, /MessagingStyle\.Message\(body, postedAt, sender\)/);
  assert.match(androidPushService, /\.setGroupConversation\(group\)/);
  assert.match(androidPushService, /history\.forEach\(messageStyle::addMessage\)/);
  assert.match(androidPushService, /\.setSubText\("Такт"\)/);
  assert.match(androidPushService, /\.setSmallIcon\(R\.drawable\.ic_takt_notification\)/);
  assert.match(androidPushService, /ShortcutInfoCompat\.Builder\(this, shortcutId\)/);
  assert.match(androidPushService, /\.setActivity\(ComponentName\(this, MainActivity::class\.java\)\)/);
  assert.match(androidPushService, /\.setPerson\(sender\)/);
  assert.match(androidPushService, /\.setIsConversation\(\)/);
  assert.match(androidPushService, /ShortcutManagerCompat\.pushDynamicShortcut\(this, shortcut\)/);
  assert.match(androidPushService, /\.setShortcutInfo\(shortcut\)/);
  assert.match(androidPushService, /builder\.setLargeIcon\(portrait\)/);
  assert.doesNotMatch(androidPushService, /Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.P/);
  assert.doesNotMatch(androidPushService, /BigTextStyle\(\)\.bigText\(body\)/);
});

function nativeNotificationPreferenceHarness({ optedOut = true, permission = 'granted', requestedPermission = permission, fcm = true, canPost = true, registrationError = false, version = '0.8.5', token = '' } = {}) {
  const saved = new Map(optedOut ? [['takt.native-notifications', 'off']] : []);
  const calls = [];
  const context = vm.createContext({
    localStorage: { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    nativeNotificationsSupported: () => true,
    nativeFcmSupported: () => fcm,
    getUserId: () => 17, getSessionEpoch: () => 1,
    soundsEnabled: true,
    nativeFcmCanPost: () => canPost,
    nativeUpdateState: () => ({ installed_version: version }),
    storedNativeFcmToken: () => token,
    nativeNotificationInvoke: () => async (command) => { calls.push(command); return command === 'request_native_notification_permission' ? requestedPermission : permission; },
    syncNativeFcmSubscription: async () => { calls.push('register-fcm'); if (registrationError) throw new Error('Registration failed'); },
    waitForNotification: (operation) => operation,
    tr: (ru, en) => en,
  });
  vm.runInContext(`
    let notificationDeviceChannel = '', backgroundPushEnabled = false;
    const setDeviceChannel = value => { notificationDeviceChannel = value; };
    const setPushEnabled = value => { backgroundPushEnabled = value; };
    ${pushSection('  const nativeNotificationsOptedOut =', '  const pushKeyMatches =')}
    ${nativeDeliverySection('  const nativeNotificationAvatar =', '  const pushKeyMatches =')}
    ${pushSection('  const syncPushSubscription =', '  const disablePushSubscription =')}
    globalThis.api = { syncPushSubscription, nativeNotificationPromptNeeded, showNativeNotification,
      enabled: () => backgroundPushEnabled, channel: () => notificationDeviceChannel };
  `, context);
  return { ...context.api, saved, calls };
}

test('native notification opt-out survives automatic startup; only explicit enable re-registers', async () => {
  for (const fcm of [true, false]) {
    const harness = nativeNotificationPreferenceHarness({ fcm });
    assert.equal(harness.nativeNotificationPromptNeeded(), false);
    assert.equal(harness.saved.has('takt.native-notification-prompted'), false);
    assert.equal(await harness.syncPushSubscription(false), false);
    assert.deepEqual(harness.calls, []);
    assert.equal(harness.saved.get('takt.native-notifications'), 'off');
    assert.equal(await harness.syncPushSubscription(true), true);
    assert.equal(harness.saved.get('takt.native-notifications'), 'on');
    assert.equal(harness.enabled(), true);
    assert.equal(harness.channel(), fcm ? 'fcm' : 'native');
    assert.deepEqual(harness.calls, ['native_notification_permission', ...(fcm ? ['register-fcm'] : [])]);
  }
});

test('native notification permission denial preserves opt-out and fresh installs prompt once', async () => {
  const denied = nativeNotificationPreferenceHarness({ permission: 'denied' });
  await assert.rejects(denied.syncPushSubscription(true), /permission was not granted/);
  assert.equal(denied.saved.get('takt.native-notifications'), 'off');
  assert.equal(denied.enabled(), false);
  assert.deepEqual(denied.calls, ['native_notification_permission', 'request_native_notification_permission']);
  const fresh = nativeNotificationPreferenceHarness({ optedOut: false });
  assert.equal(fresh.nativeNotificationPromptNeeded(), true);
  assert.equal(fresh.nativeNotificationPromptNeeded(), false);
  assert.equal(await fresh.syncPushSubscription(false), true);
  const firstPermission = nativeNotificationPreferenceHarness({ permission: 'prompt', requestedPermission: 'granted' });
  assert.equal(await firstPermission.syncPushSubscription(true), true);
  assert.deepEqual(firstPermission.calls, ['native_notification_permission', 'request_native_notification_permission', 'register-fcm']);
});

test('a blocked Android notification channel is never reported as registered', async () => {
  const blocked = nativeNotificationPreferenceHarness({ optedOut: false, canPost: false });
  await assert.rejects(blocked.syncPushSubscription(true), /blocked in Android settings/);
  assert.equal(blocked.enabled(), false);
  assert.equal(blocked.saved.get('takt.native-notifications'), undefined);
  assert.deepEqual(blocked.calls, ['native_notification_permission']);
});

test('enable-disable-enable completes when Android never answers a redundant permission request', { timeout: 1000 }, async () => {
  const storage = new Map();
  const calls = [];
  let token = '';
  const context = vm.createContext({
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    nativeNotificationsSupported: () => true, nativeFcmSupported: () => true, nativeFcmCanPost: () => true,
    getUserId: () => 17, getSessionEpoch: () => 1,
    nativeUpdateState: () => ({ installed_version: '0.8.5' }),
    storedNativeFcmToken: () => token, setStoredNativeFcmToken: (value) => { token = value; },
    nativeFcmBridge: () => ({ clearRegistration: () => calls.push('clear') }),
    requestNotificationJson: async (_url, options) => calls.push(options.method),
    nativeNotificationInvoke: () => (command) => {
      calls.push(command);
      return command === 'native_notification_permission' ? Promise.resolve('granted') : new Promise(() => {});
    },
    syncNativeFcmSubscription: async () => { token = 'registered-token'; calls.push('register'); },
    waitForNotification: (operation) => operation, tr: (_ru, en) => en,
  });
  vm.runInContext(`
    let notificationDeviceChannel = '', backgroundPushEnabled = false;
    const setDeviceChannel = value => { notificationDeviceChannel = value; };
    const setPushEnabled = value => { backgroundPushEnabled = value; };
    ${pushSection('  const nativeNotificationsOptedOut =', '  const pushKeyMatches =')}
    ${nativeDeliverySection('  const nativeNotificationAvatar =', '  const pushKeyMatches =')}
    ${pushSection('  const syncPushSubscription =', '  return {')}
    globalThis.api = { syncPushSubscription, disablePushSubscription, enabled: () => backgroundPushEnabled };
  `, context);
  await context.api.syncPushSubscription(true);
  assert.equal(context.api.enabled(), true);
  await context.api.disablePushSubscription();
  assert.equal(context.api.enabled(), false);
  assert.equal(storage.get('takt.native-notifications'), 'off');
  assert.equal(token, '');
  await context.api.syncPushSubscription(true);
  assert.equal(context.api.enabled(), true);
  assert.equal(storage.get('takt.native-notifications'), 'on');
  assert.equal(token, 'registered-token');
  assert.deepEqual(calls, ['native_notification_permission', 'register', 'DELETE', 'clear', 'native_notification_permission', 'register']);
});

test('notification requests time out and abort even when the transport never settles', async () => {
  const timers = new Map();
  let signal;
  const context = vm.createContext({
    AbortController,
    window: { setTimeout: (fn) => { timers.set(1, fn); return 1; }, clearTimeout: (id) => timers.delete(id) },
    requestJson: (_url, options) => { signal = options.signal; return new Promise(() => {}); },
    tr: (_ru, en) => en,
  });
  vm.runInContext(`${pushSection('  const waitForNotification =', '  const pushKeyBytes =')}
    globalThis.request = requestNotificationJson;`, context);
  const pending = context.request('/api/push/native', { method: 'DELETE' });
  const rejected = assert.rejects(pending, /No response in time/);
  timers.get(1)();
  await rejected;
  assert.equal(signal.aborted, true);
});

test('a failed FCM enable preserves the previous opt-out for automatic startup', async () => {
  const harness = nativeNotificationPreferenceHarness({ registrationError: true });
  await assert.rejects(harness.syncPushSubscription(true), /Registration failed/);
  assert.equal(harness.saved.get('takt.native-notifications'), 'off');
  assert.equal(harness.enabled(), false);
  assert.equal(await harness.syncPushSubscription(false), false);
  assert.deepEqual(harness.calls, ['native_notification_permission', 'register-fcm']);
});

test('Android 0.8.4 never enters the UI-blocking native permission command', async () => {
  const old = nativeNotificationPreferenceHarness({ version: '0.8.4', optedOut: false });
  assert.equal(await old.syncPushSubscription(false), false);
  await assert.rejects(old.syncPushSubscription(true), /Update the app to 0.8.5/);
  assert.deepEqual(old.calls, []);
  assert.equal(await old.showNativeNotification('Message', 'Body'), false);
  assert.deepEqual(old.calls, []);
  const registered = nativeNotificationPreferenceHarness({ version: '0.8.4', token: 'existing-token' });
  assert.equal(await registered.syncPushSubscription(true), true);
  assert.deepEqual(registered.calls, ['register-fcm']);
});

function notificationSettingsHarness() {
  const requests = [];
  const fields = [{ disabled: false }, { disabled: false }];
  const status = {}, retry = {}, submit = {};
  const rendered = [];
  let failPush;
  const context = vm.createContext({
    profilePopover: {}, notificationToggleBusy: false, activeChatId: 7, getSessionGeneration: () => 1,
    notificationsDialog: { open: false, showModal() { this.open = true; } },
    openAppDialog: (dialog) => dialog.showModal(),
    notificationStatusCopy: {},
    notificationSettingsForm: {
      querySelector: (selector) => selector.includes('status') ? status : selector.includes('retry') ? retry : submit,
      querySelectorAll: () => fields,
    },
    requestNotificationJson: (url) => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
    refreshNotificationDeviceState: () => new Promise((_resolve, reject) => { failPush = reject; }),
    renderNotificationDeviceState: () => {},
    renderNotificationPreferences: (value) => rendered.push(value),
    tr: (_ru, en) => en,
  });
  vm.runInContext(`const getChatId = () => activeChatId;
    ${workflowSection(notificationPreferencesSource, "  let notificationSettingsRequest =", "  const testDeviceNotification =")}
    globalThis.api = { openNotificationSettings, loadNotificationPreferences, ready: () => notificationPreferencesReady };`, context);
  return { ...context.api, context, requests, fields, status, retry, submit, rendered, failPush: () => failPush(new Error('Push unavailable')) };
}

test('quiet hours load and become editable while the push permission check is stalled', async () => {
  const h = notificationSettingsHarness();
  const opening = h.openNotificationSettings();
  assert.equal(h.submit.disabled, true);
  assert.equal(h.fields.every((field) => field.disabled), true);
  assert.equal(h.requests[0].url, '/api/notifications/settings?chat_id=7');
  h.requests[0].resolve({ settings: { timezone: 'Europe/Volgograd' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.ready(), true);
  assert.equal(h.submit.disabled, false);
  assert.equal(h.fields.every((field) => !field.disabled), true);
  h.failPush();
  await opening;
  assert.equal(h.ready(), true);
  assert.equal(h.context.notificationStatusCopy.textContent, 'Push unavailable');
});

test('failed settings cannot overwrite preferences and stale responses cannot replace a retry', async () => {
  const h = notificationSettingsHarness();
  const first = h.loadNotificationPreferences();
  h.requests[0].reject(new Error('Offline'));
  await first;
  assert.equal(h.submit.disabled, true);
  assert.equal(h.ready(), false);
  assert.equal(h.retry.hidden, false);
  assert.equal(h.status.textContent, 'Offline');
  const older = h.loadNotificationPreferences();
  const newer = h.loadNotificationPreferences();
  h.requests[2].resolve({ settings: { timezone: 'Europe/Volgograd', quiet_enabled: true } });
  await newer;
  h.requests[1].resolve({ settings: { timezone: 'Europe/Volgograd', quiet_enabled: false } });
  await older;
  assert.equal(h.rendered.length, 1);
  assert.equal(h.rendered[0].settings.quiet_enabled, true);
  assert.equal(h.submit.disabled, false);
});

test('startup failures keep valid sessions and provide retry without opening the login dialog', () => {
  const children = [];
  const context = vm.createContext({
    authDialog: { open: false }, serverState: null, cachedStartupPending: false,
    beginInitialBoot: () => {}, completeInitialBoot: () => {}, showToast: () => {},
    document: { createElement: () => ({ dataset: {} }) },
    bootScreen: { replaceChildren: (...items) => children.push(...items) },
    tr: (_ru, en) => en,
  });
  vm.runInContext(`${workflowStateBindings + workflowSection(clientSessionSource, "  const handleStartupFailure =", "  const setAuthMode =")}
    handleStartupFailure(new Error('Network unavailable'));`, context);
  assert.equal(context.authDialog.open, false);
  assert.equal(children[1].dataset.action, 'retry-startup');
  context.serverState = { current_user: { id: 1 } };
  vm.runInContext("handleStartupFailure(new Error('IndexedDB unavailable'));", context);
  assert.equal(context.authDialog.open, false);
  assert.equal(children.length, 4);
});

test('stalled startup network is aborted and blocked databases close late connections', async () => {
  const timers = new Map(); let nextTimer = 0, signal;
  const requests = [];
  const context = vm.createContext({
    AbortController, DOMException, tr: (_ru, en) => en,
    window: { setTimeout: (fn) => { timers.set(++nextTimer, fn); return nextTimer; }, clearTimeout: (id) => timers.delete(id) },
    requestJson: (_url, options) => { signal = options.signal; return new Promise(() => {}); },
    indexedDB: { open: () => {
      const listeners = {};
      const request = { addEventListener: (event, fn) => { listeners[event] = fn; }, listeners };
      requests.push(request); return request;
    } },
  });
  vm.runInContext(`${workflowSection(clientStorageSource, "  const waitForClientOperation =", "  let devicePublicKey")}
    ${workflowSection(clientRequestsSource, '  const startupJsonRequests =', '  return { requestJson')}
    globalThis.api = { requestStartupJson, openClientDatabase };`, context);
  const network = context.api.requestStartupJson('/api/session');
  const networkFailure = assert.rejects(network, /Loading timed out/);
  timers.get(1)(); await networkFailure;
  assert.equal(signal.aborted, true);
  const database = context.api.openClientDatabase('test', () => {});
  const blocked = assert.rejects(database, /storage is busy/);
  requests[0].listeners.blocked(); await blocked;
  let closed = false;
  requests[0].result = { close: () => { closed = true; } };
  requests[0].listeners.success();
  assert.equal(closed, true);
  const stalled = context.api.openClientDatabase('test', () => {});
  const timedOut = assert.rejects(stalled, /storage did not respond/);
  timers.get(3)(); await timedOut;
});

test('closing a conversation captures its draft and clears the saved selection', async () => {
  const calls = [];
  let completeTransition;
  const context = vm.createContext({
    activeChatId: 7, pendingConversationViewport: { chatId: 7 }, conversationViewportStorageKey: 'selection',
    chatRequestToken: 1, historyNavigationEpoch: 1, chatPanel: {classList:{add(){},remove(){}}},
    animateConversationClose: () => null,
    mobileLayoutPreference: {matches:true}, motionPreference: {matches:false}, motionValue:()=>240,
    window: {setTimeout:fn=>{completeTransition=fn;return 1;},clearTimeout(){}},
    messageArea: {scrollTop: 175},
    cacheConversationView: (id,top)=>calls.push(['cache',id,top]),
    noteConversationClose: () => {},
    stopTyping: (id) => calls.push(['typing', id]),
    persistDraft: async (id) => calls.push(['draft', id]),
    renderNoActiveChat: options => { assert.equal(options.preserveViews,true);calls.push(['empty']); },
    clearConversationViewport: () => calls.push(['clear', 'selection']),
    syncActiveConversationCard: (id) => calls.push(['selected', id]),
    setChatPanelOpen: (open) => calls.push(['panel', open]),
  });
  vm.runInContext(`${lifecycleBindings}${conversationLifecycleSection('  const closeActiveConversation =', '  const openChat =')}
    closeActiveConversation();`, context);
  assert.equal(context.activeChatId, null);
  assert.equal(context.pendingConversationViewport, null);
  assert.deepEqual(calls, [['typing', 7], ['draft', 7], ['clear', 'selection'], ['selected', null], ['panel', false]]);
  assert.equal(context.chatRequestToken,2);
  context.messageArea.scrollTop = 0; // Hidden panel geometry is no longer authoritative.
  completeTransition();
  assert.deepEqual(calls.slice(-2),[['cache',7,175],['empty']]);
  completeTransition();
  assert.equal(calls.filter(([name])=>name==='cache').length,1);
  assert.match(conversationLifecycleSection('  const renderNoActiveChat =', '  const closeActiveConversation ='), /\+\+navigation\.chatRequestToken/);
  assert.doesNotMatch(workflowSection(clientStateSource, "  const loadState =", "  return { loadState"), /activeChatId = .*chats\[0\]|activeChatId \|\| state.chats\[0\]/);
});

test('dialog order follows opening order and reopening survives a delayed close event', () => {
  const createDialog = () => ({
    open: false, listeners: {}, showModal() { this.open = true; },
    addEventListener(event, handler) { this.listeners[event] = handler; },
  });
  const first = createDialog(), second = createDialog(), third = createDialog();
  const context = vm.createContext({ window: {}, app: { querySelectorAll: () => [third, first, second] },
    confirmDialog: createDialog(), confirmCancel: createDialog(), confirmAccept: createDialog() });
  vm.runInContext(`${appDialogsSource} globalThis.api = window.TaktAppDialogs(globalThis);`, context);
  for (const dialog of [first, second, third]) context.api.openAppDialog(dialog);
  assert.equal(context.api.topAppDialog(), third);
  third.open = false; third.listeners.close();
  assert.equal(context.api.topAppDialog(), second);
  second.open = false;
  context.api.openAppDialog(second);
  second.listeners.close();
  assert.equal(context.api.topAppDialog(), second);
  second.open = false; second.listeners.close();
  assert.equal(context.api.topAppDialog(), first);
});

test('a late chat response cannot replace text typed while it was loading', async () => {
  let finish;
  const input = { value: 'saved draft' };
  const context = vm.createContext({
    activeChatId: 7, renderedChatId: 7, chatRequestToken: 0, chatNavigationToken: 0, pendingConversationViewport: null,
    conversationCache: new Map(), serverState: { chats: [{ id: 7 }] },
    conversationCanMarkRead: () => false,
    requestStartupJson: () => new Promise((resolve) => { finish = resolve; }),
    chatPanel: { classList: { remove: () => {} } }, messageArea: { removeAttribute: () => {} },
    rememberConversation: () => {}, syncOpenChatChrome: () => {}, renderMessages: () => {},
    syncActiveConversationCard: () => {}, applyDraft: () => { input.value = 'saved draft'; },
    showToast: (message) => { throw new Error(message); },
    window: { clearTimeout() {} }, conversationWarmTimer: 0, foregroundHistoryRequests: 0,
    suspendConversationWarm() {}, scheduleConversationWarm() {}, latestConfirmedMessageId: () => 0, conversationDirty: new Set(),
  });
  vm.runInContext(`${lifecycleBindings}${conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard')}
    globalThis.openChat = openChat;`, context);
  const opening = context.openChat(7, false, false);
  input.value = 'new text typed while loading';
  finish({ chat: { id: 7 }, messages: [] });
  await opening;
  assert.equal(input.value, 'new text typed while loading');
});

test('delayed draft save remains attached to the chat where typing happened', async () => {
  let callback;
  const saved = [];
  const draft = { key: '2:7', chatId: 7, userId: 2, dirty: true, revision: 'edited' };
  const context = vm.createContext({
    draftTimer: 0, activeChatId: 7, applyingComposerDraft: false, captureLocalComposer: () => draft,
    localComposerDrafts: new Map([[draft.key, draft]]), composerRestoreToken: 1,
    getState: () => ({ current_user: { id: 2 } }),
    window: { clearTimeout: () => {}, setTimeout: (fn) => { callback = fn; return 1; } },
    persistDraft: async (chatId) => saved.push(chatId),
  });
  vm.runInContext(`${draftsSource.slice(draftsSource.indexOf('  const scheduleDraftSave ='), draftsSource.indexOf('  const applyDraft ='))} const getChatId = () => activeChatId; scheduleDraftSave();`, context);
  context.activeChatId = 8;
  callback();
  await Promise.resolve();
  assert.deepEqual(saved, [7]);
  context.getState = () => ({current_user:{id:3}});
  context.activeChatId = 7;
  callback();
  await Promise.resolve();
  assert.deepEqual(saved, [7], 'A delayed save must not run in the next account, even for a shared chat id');
});

test('service worker never falls back to an asset from a different release', async () => {
  const listeners = new Map();
  const matched = [];
  let response;
  const source = readFileSync(new URL('../static/js/service-worker.js', import.meta.url), 'utf8');
  const context = vm.createContext({
    URL, Request, AbortController, setTimeout, clearTimeout,
    self: { location: { origin: 'https://example.test' }, addEventListener: (name, fn) => listeners.set(name, fn) },
    caches: { open: async () => ({ match: async (request) => { matched.push(request.url); return undefined; } }) },
    fetch: async () => { throw new Error('Offline'); },
  });
  vm.runInContext(source, context);
  listeners.get('fetch')({
    request: new Request('https://example.test/static/js/messenger.js?v=new-release'),
    waitUntil: (promise) => { void promise; }, respondWith: (promise) => { response = promise; },
  });
  await assert.rejects(response, /Offline/);
  assert.deepEqual(matched, ['https://example.test/static/js/messenger.js?v=new-release']);
});

test('native notification commands leave the UI thread and Android persists cookies after authentication and pause', () => {
  const native = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  for (const command of ['native_notification_permission', 'request_native_notification_permission', 'play_native_notification_sound', 'show_native_notification']) {
    const start = native.indexOf(`async fn ${command}(`);
    assert.ok(start >= 0);
    assert.match(native.slice(start, native.indexOf('\n#[', start)), /spawn_blocking\(move \|\|/);
  }
  const bridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/AppStateBridge.kt', import.meta.url), 'utf8');
  assert.match(bridge, /thread\(name = "takt-cookie-flush"[\s\S]*CookieManager.getInstance\(\).flush\(\)/);
  assert.match(workflowSection(clientSessionSource, "  const hideAuth =", "  const setAuthMode ="), /persistSession/);
});

test('notification toggle always unlocks after failure, prevents duplicate clicks and retries without a status request', async () => {
  let finish;
  let calls = 0;
  const states = [];
  const errors = [];
  const context = vm.createContext({
    notificationToggle: {}, notificationDeviceRequest: 0, getSessionGeneration: () => 1,
    notificationStatusTitle: {},
    notificationStatusCopy: {},
    disablePushSubscription: () => { calls++; return new Promise((resolve, reject) => { finish = { resolve, reject }; }); },
    syncPushSubscription: async () => {},
    showToast: (message) => errors.push(message),
    tr: (_ru, en) => en,
    recordState: (state) => states.push(state),
  });
  vm.runInContext(`
    let notificationDeviceState = 'enabled';
    const renderNotificationDeviceState = (state) => {
      notificationDeviceState = state;
      notificationToggle.disabled = state === 'loading';
      recordState(state);
    };
    ${workflowSection(notificationPreferencesSource, "  let notificationOperation =", "  const refreshNotificationDeviceState =")}
    globalThis.toggle = toggleDeviceNotifications;
  `, context);
  const first = context.toggle();
  await context.toggle();
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(context.notificationToggle.disabled, true);
  finish.reject(new Error('Connection lost'));
  await first;
  assert.equal(context.notificationToggle.disabled, false);
  assert.equal(states.at(-1), 'enabled');
  assert.deepEqual(errors, ['Connection lost']);
  assert.equal(context.notificationStatusCopy.textContent, 'Connection lost');
  const retry = context.toggle();
  await Promise.resolve();
  finish.resolve();
  await retry;
  assert.equal(calls, 2);
  assert.equal(states.at(-1), 'disabled');
  assert.equal(context.notificationToggle.disabled, false);
});

test('deleted messages cannot render stale attachments, albums, voice or provider media', () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(`
    ${messageMedia}
    const { messageAttachment, messageAttachmentAlbum, providerMedia } = window.TaktMessageMedia({});
    globalThis.renderers = [messageAttachment, messageAttachmentAlbum, providerMedia];
  `, context);
  for (const kind of ['image', 'video', 'file', 'voice']) {
    const message = { deleted: true, attachment: { kind, url: '/stale' },
      attachments: [{ kind, url: '/stale' }, { kind, url: '/stale-2' }],
      media: { kind: 'gif', url: '/stale-gif' } };
    for (const render of context.renderers) assert.equal(render(message), null);
  }
});

test('optimistic deletion removes the message and deleted reply preview from local snapshots', async () => {
  const original = { id: 9, mine: true, body: 'caption', kind: 'file', attachment: { id: 1 },
    attachments: [{ id: 1 }, { id: 2 }], media: { url: '/gif' }, reply: { id: 2 },
    forward: { id: 3 }, transcript: 'voice text', reactions: [{ emoji: 'heart' }] };
  const reply = { id: 10, mine: false, body: 'reply', reply_to_id: 9, reply: { id: 9, body: 'caption' } };
  const messages = new Map([['9', original]]);
  const cache = new Map([[1, { chat: { id: 1, kind: 'direct' }, messages: [original, reply], focus_message_id: 9 }]]);
  const requests = [];
  const confirmations = [];
  let rendered; let discarded = 0;
  const context = vm.createContext({
    menuMessage: original, activeChatId: 1, tr: (ru) => ru,
    markInlineMessageDraftDeleted() {}, restoreInlineMessageDraft() {},
    requestAppConfirmation: async (options) => { confirmations.push(options); return true; },
    closeFloatingMenus: () => {}, messagesById: messages,
    conversationCache: cache, discardConversationView: () => { discarded += 1; },
    rememberConversation: (payload) => cache.set(1, payload),
    renderMessages: (payload, preserve) => { rendered = { payload, preserve }; },
    messageArea: { querySelector: () => null }, releaseObservedMedia: () => {},
    enqueueOutboxOperation: async (request) => requests.push(request),
  });
  context.window = {};
  vm.runInContext(`${initRealtimeMessages}
    ${messageActionsSource}
    globalThis.remove = window.TaktMessageActions({
      ...globalThis, removeConversationMessage, getMenuMessage: () => menuMessage,
      getState: () => ({chats: [conversationCache.get(activeChatId).chat]}),
      getChatId: () => activeChatId, getSessionGeneration: () => 1,
    }).deleteSelectedMessage;`, context);
  await context.remove();
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].tone, 'danger');
  assert.match(confirmations[0].message, /у всех участников/);
  assert.deepEqual(Array.from(cache.get(1).messages, (message) => message.id), [10]);
  assert.equal(cache.get(1).messages[0].reply, null);
  assert.equal(cache.get(1).messages[0].reply_to_id, null);
  assert.equal(cache.get(1).focus_message_id, 0);
  assert.equal(rendered.payload, cache.get(1));
  assert.equal(rendered.preserve, true);
  assert.equal(discarded, 1);
  assert.equal(original.body, 'caption');
  assert.equal(original.attachments.length, 2);
  assert.equal(requests[0].method, 'DELETE');
  assert.equal(requests[0].url, '/api/messages/9');
});

test('a delete confirmation and a pin response are discarded after an account change', async () => {
  let generation = 1;
  let confirm;
  let respond;
  const changes = [];
  const first = { id: 9, mine: true, chat_id: 1 };
  const window = {};
  vm.runInNewContext(messageActionsSource, { window });
  const { deleteSelectedMessage, updatePinnedMessage } = window.TaktMessageActions({
    getSessionGeneration: () => generation, getChatId: () => 1, getMenuMessage: () => first,
    getState: () => ({chats: [{id:1, kind:'direct'}]}),
    messagesById: new Map([['9', first]]), conversationCache: new Map([[1, {}]]),
    tr: (ru) => ru, closeFloatingMenus() {},
    requestAppConfirmation: () => new Promise((resolve) => { confirm = resolve; }),
    requestJson: () => new Promise((resolve) => { respond = resolve; }),
    removeConversationMessage: () => changes.push('delete'),
    enqueueOutboxOperation: () => changes.push('outbox'),
    rememberConversation: () => changes.push('cache'),
    syncPinnedMessages: () => changes.push('pins'), showToast: () => changes.push('toast'),
  });
  const deletion = deleteSelectedMessage();
  const pin = updatePinnedMessage(first, true);
  generation += 1;
  confirm(true);
  respond({ pinned_messages: [first] });
  await Promise.all([deletion, pin]);
  assert.deepEqual(changes, []);
});

test('a failed report does not modify a reopened form for the same message', async () => {
  const message = { id: 9, mine: false };
  const error = { hidden: true };
  const button = { disabled: false };
  let submit;
  let reject;
  const form = {
    reset() {}, querySelector: () => button,
    addEventListener: (type, listener) => { if (type === 'submit') submit = listener; },
    elements: { reason: { value: 'spam' }, details: { value: '' } },
  };
  const dialog = { open: false, close() { this.open = false; }, addEventListener() {} };
  const window = {};
  vm.runInNewContext(messageActionsSource, { window });
  const { bindMessageReport, openReportMessage, closeReportMessage } = window.TaktMessageActions({
    getMenuMessage: () => message, getSessionGeneration: () => 1, closeFloatingMenus() {},
    openAppDialog: () => { dialog.open = true; }, reportForm: form, reportError: error, reportDialog: dialog,
    requestJson: () => new Promise((_resolve, stop) => { reject = stop; }),
  });
  bindMessageReport();
  openReportMessage();
  const pending = submit({ preventDefault() {} });
  assert.equal(button.disabled, true);
  closeReportMessage();
  openReportMessage();
  reject(new Error('First request failed'));
  await pending;
  assert.equal(dialog.open, true);
  assert.equal(error.hidden, true);
  assert.equal(button.disabled, false);
});

test('message deletion uses a branded app dialog instead of a browser or WebView confirm', () => {
  assert.match(html, /<dialog class="confirm-dialog" data-confirm-dialog aria-labelledby="confirm-title" aria-describedby="confirm-message">/);
  assert.match(html, /data-confirm-cancel/);
  assert.match(html, /data-confirm-accept/);
  assert.match(css, /\.confirm-shell \{/);
  assert.match(css, /\.confirm-action\.is-danger/);
  const deletion = section('  const deleteSelectedMessage =', '  let reportingMessage', messageActionsSource);
  assert.match(deletion, /await requestAppConfirmation\(/);
  assert.doesNotMatch(deletion, /window\.confirm\(/);
});

test('rendering filters server tombstones and pending deletes from cached conversations', () => {
  const source = section('  const applyOutboxOperations =', '  const outboxMessage =', outboxMessagesSource);
  assert.match(source, /if \(item\.operation === 'delete'\) return null/);
  const render = renderSource;
  assert.match(render, /\.filter\(\(message\) => message && !message\.deleted\)/);
  assert.doesNotMatch(render, /Сообщение удалено/);
  const realtime = realtimeEventRouter;
  assert.match(realtime, /removeConversationMessage\(event\.chat_id, event\.payload\.message_id\)/);
});

test('transient outbox failures keep retrying safely after the visible retry state', () => {
  const flush = section('  async function flushOutbox()', '  const restoreOutbox =', queueSource);
  assert.match(flush, /item\.status === 'failed' && !item\.autoRetry/);
  assert.match(flush, /item\.autoRetry = retryable/);
  assert.match(flush, /if \(retryable\) scheduleOutboxFlush/);
  assert.match(flush, /clientId/);
  const cancel = section('  const cancelOutboxItem =', '  const discardOutboxItem =', queueSource);
  assert.match(cancel, /item\.autoRetry = false/);
});

test('delivery and read receipts update immediately without confusing the reader with the sender', () => {
  const receiptSource = realtimeMessages;
  const realtimeSource = realtimeEventRouter;
  assert.match(receiptSource, /event\.kind === 'delivery'/);
  assert.match(receiptSource, /payload\.last_read_message_id/);
  assert.match(receiptSource, /Number\(payload\.user_id\) === Number\(state\?\.current_user\?\.id\)/);
  assert.match(receiptSource, /read_at: payload\.read_at/);
  assert.match(realtimeSource, /if \(event\.kind === 'delivery' \|\| event\.kind === 'read'\) applyRealtimeReceipt\(event\)/);
  assert.doesNotMatch(realtimeSource, /pendingSendsByChat\.has\(activeChatId\)/);
});

test('realtime schedules ordered conversation and state refreshes without delaying notification feedback', () => {
  const realtimeSource = realtimeEventRouter;
  const schedule = realtimeSource.indexOf('scheduleRealtimeRefresh(refreshConversation, refreshState)');
  const conversationAwait = realtimeRefresh.indexOf('await openChat');
  const stateAwait = realtimeRefresh.indexOf('await loadState');
  const sound = realtimeSource.indexOf('playIncomingRealtimeSound()');
  assert.ok(schedule >= 0 && sound > schedule);
  assert.ok(conversationAwait >= 0 && stateAwait > conversationAwait);
  assert.doesNotMatch(realtimeSource, /await (?:openChat|loadState)/);
});

test('a slow history refresh never pauses the realtime message stream', async () => {
  let releaseHistory;
  let historyStarted = false;
  const context = vm.createContext({
    Map, Set, Number, Boolean, Promise,
    serverState: { current_user: { id: 1 }, chats: [{ id: 7, kind: 'direct', notification_mode: 'all' }] },
    activeChatId: 7, chatNavigationToken: 0,
    currentView: 'chats',
    latestTabSender: '',
    remoteTypingByChat: new Map(),
    conversationDirty: new Set(),
    currentCall: null,
    document: { hidden: false },
    app: { classList: { contains: () => true } },
    applyRealtimeMessagePreview() {}, invalidatePeerProfilePages() {},
    removeConversationMessage() {},
    applyRealtimeReceipt() {},
    refreshHeaderStatus() {},
    syncChatCardStatus() {},
    scheduleTypingExpiry() {},
    openChat: () => {
      historyStarted = true;
      return new Promise((resolve) => { releaseHistory = resolve; });
    },
    loadState: async () => ({}),
    pollCallSignals() {},
    nativeNotificationsSupported: () => false,
    nativeFcmSupported: () => false,
    presenceSurfaceActive: () => true,
    pinterestActive: false,
    packagedDesktop: false,
    packagedMac: false,
    playIncomingRealtimeSound() {},
    playSound() {},
    animateBrandMessage() {},
    showNativeNotification: async () => true,
  });
  vm.runInContext(`${notificationPolicyBindings + workflowSection(chatNotificationsSource, "  const syncFeedNotificationControl =", "  return { syncFeedNotificationControl")}
    ${initRefresh}
    ${initEventRouter}
    globalThis.handle = handleRealtimeEvents;`, context);
  let settled = false;
  const handling = context.handle([{ kind: 'message', chat_id: 7,
    payload: { sender_id: 2, sender: 'Peer', body: 'instant' } }]).then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  releaseHistory?.();
  assert.equal(historyStarted, true);
  assert.equal(settled, true, 'The next long poll must start without waiting for message history');
  await handling;
});

test('Desktop realtime keeps open conversations quiet and alerts other dialogs once', async () => {
  const sounds = [];
  const nativeSounds = [];
  const notifications = [];
  let surfaceActive = false;
  let chatOpen = true;
  let notificationResult = true;
  const context = vm.createContext({
    Map, Set, Number, Boolean, Promise,
    serverState: { current_user: { id: 1 }, chats: [
      { id: 7, kind: 'direct', notification_mode: 'all' }, { id: 9, kind: 'direct', notification_mode: 'all' },
    ] },
    activeChatId: 7, chatNavigationToken: 0,
    currentView: 'chats',
    latestTabSender: '',
    remoteTypingByChat: new Map(),
    conversationDirty: new Set(),
    currentCall: null,
    document: { hidden: false },
    app: { classList: { contains: (name) => name === 'chat-open' && chatOpen } },
    applyRealtimeMessagePreview() {}, invalidatePeerProfilePages() {},
    removeConversationMessage() {},
    applyRealtimeReceipt() {},
    refreshHeaderStatus() {},
    syncChatCardStatus() {},
    openChat: async () => {},
    loadState: async () => ({}),
    pollCallSignals() {},
    nativeNotificationsSupported: () => true,
    nativeFcmSupported: () => false,
    packagedDesktop: true,
    packagedMac: false,
    pinterestActive: false,
    presenceSurfaceActive: () => surfaceActive,
    playSound: (kind) => sounds.push(kind),
    playIncomingRealtimeSound: () => nativeSounds.push('standalone'),
    animateBrandMessage() {},
    messageSummaryText: message => message.body,
    showNativeNotification: async (...args) => {
      notifications.push(args);
      if (notificationResult && args[4]) nativeSounds.push('toast');
      return notificationResult;
    },
  });
  vm.runInContext(`${notificationPolicyBindings + workflowSection(chatNotificationsSource, "  const syncFeedNotificationControl =", "  return { syncFeedNotificationControl")}
    ${initRefresh}
    ${initEventRouter}
    globalThis.handle = handleRealtimeEvents;`, context);
  const message = [{ kind: 'message', chat_id: 7, payload: { sender_id: 2, sender: 'Анна', body: 'Привет' } }];

  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sounds, []);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][4], true, 'a minimized conversation keeps its sound');
  assert.deepEqual(nativeSounds, ['toast']);

  surfaceActive = true;
  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications.length, 1, 'The open active conversation must not produce a toast');
  assert.deepEqual(nativeSounds, ['toast']);
  assert.deepEqual(sounds, []);

  context.activeChatId = 9;
  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications.length, 2);
  assert.equal(notifications.at(-1)[4], true, 'another conversation remains audible');

  context.activeChatId = 7;
  chatOpen = false;
  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications.length, 2, 'Desktop visibility does not depend on the mobile chat-open class');

  chatOpen = true;
  await context.handle([{ kind: 'message', chat_id: 9, payload: { sender_id: 2, sender: 'Борис', body: 'Другое' } }, ...message]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications.length, 3);
  assert.equal(notifications.at(-1)[3], 9, 'The visible last message cannot replace an alert for another dialog');
  assert.equal(notifications.at(-1)[4], true);

  notificationResult = false;
  context.activeChatId = 9;
  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications.length, 4);
  assert.equal(nativeSounds.at(-1), 'standalone', 'A genuine posting failure preserves one audible fallback');

  notificationResult = true;
  context.packagedMac = true;
  let pulses = 0;
  context.animateBrandMessage = () => { pulses++; };
  const macSounds = nativeSounds.length;
  context.activeChatId = 7;
  context.pinterestActive = true;
  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notifications.length, 4, 'Active Mac stays quiet on Pinterest');
  context.pinterestActive = false;
  await context.handle(message);
  context.activeChatId = 9;
  await context.handle(message);
  assert.equal(notifications.length, 4, 'No foreground system or in-app alerts on Mac');
  assert.equal(nativeSounds.length, macSounds);
  assert.equal(pulses, 0);
  surfaceActive = false;
  context.activeChatId = 7;
  await context.handle(message);
  assert.equal(notifications.length, 5, 'A minimized Mac alerts even for the last selected conversation');
  assert.equal(notifications.at(-1)[5](), true);
  context.activeChatId = 9;
  surfaceActive = true;
  assert.equal(notifications.at(-1)[5](), false, 'Refocusing another chat during delivery silences the pending alert');
  assert.equal(nativeSounds.length, macSounds + 1, 'Only the background message made a sound');

  context.packagedMac = false;
  context.activeChatId = 9;
  context.quietInForeground = () => true;
  const afterMac = notifications.length;
  const quietSounds = nativeSounds.length;
  for (const desktop of [true, false]) {
    context.packagedDesktop = desktop;
    context.nativeFcmSupported = () => !desktop;
    await context.handle(message);
    assert.equal(notifications.length, afterMac, 'Optional badge-only mode silences other chats in the foreground');
    assert.equal(nativeSounds.length, quietSounds);
    assert.equal(pulses, 1, 'Only the earlier background message pulsed');
  }
  context.packagedDesktop = true;
  context.nativeFcmSupported = () => false;
  surfaceActive = false;
  await context.handle(message);
  assert.equal(notifications.length, afterMac + 1, 'Background notifications remain enabled');
  surfaceActive = true;
  assert.equal(notifications.at(-1)[5](), false, 'Re-check the setting at delivery time');
  context.quietInForeground = () => false;
  const before = nativeSounds.length;
  context.showNativeNotification = async (...args) => {
    context.activeChatId = 7;
    assert.equal(args[5](), false, 'Opening the chat during portrait/permission I/O cancels delivery');
    return false;
  };
  await context.handle(message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nativeSounds.length, before, 'Cancelled visible-chat delivery cannot start fallback audio');

});

test('native notification avatar loading has a deadline and cannot block the toast', () => {
  const notificationSource = nativeDeliverySection('  const boundedNativeNotificationAvatar =', '  const requireNotificationTestDelivery =');
  assert.match(notificationSource, /Promise\.race\(/);
  assert.match(notificationSource, /timeoutMs = 1200/);
  assert.match(nativeDeliverySource, /show_native_notification/);
  assert.match(notificationSource, /const avatar = packagedDesktop\s*\? await boundedNativeNotificationAvatar\(avatarUrl\)/);
  assert.match(notificationSource, /nativeNotificationAvatar\(avatarUrl\)\.catch/);
});

test('Desktop realtime sound falls back to WebAudio only when its native command fails', async () => {
  const sounds = [];
  let result = true;
  const context = vm.createContext({
    window: {}, desktopNativeSoundSupported: () => true,
    playNativeNotificationSound: async () => result,
    playSound: (kind) => sounds.push(kind),
  });
  vm.runInContext(`${realtimeEventRouter}
    globalThis.play = window.TaktIncomingMessageSound(globalThis);`, context);
  context.play();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sounds, []);
  result = false;
  context.play();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sounds, ['incoming']);
});

test('message links are safe and YouTube links receive an in-chat preview', () => {
  assert.match(rowModuleSource, /const messageBodyElement =/);
  assert.match(rowModuleSource, /link\.target = '_blank'/);
  assert.match(rowModuleSource, /link\.rel = 'noopener noreferrer'/);
  assert.match(linksSource, /\['http:', 'https:'\]\.includes\(parsed\.protocol\)/);
  assert.match(previewsSource, /\/api\/link-preview\/youtube\/\$\{videoId\}/);
  assert.match(previewsSource, /\/api\/link-preview\/youtube\/\$\{videoId\}\/metadata/);
  assert.match(previewsSource, /youtube-preview-title/);
  assert.match(linkInteractionsSource, /invoke\('open_external_url', \{ url: url.href \}\)/);
  assert.match(previewsSource, /YouTube Shorts/);
  assert.match(css, /\.message-link-preview \{/);
  assert.match(previewsSource, /const media = make\('span', 'youtube-preview-media'\)/);
  assert.match(previewsSource, /image\.width = 480;[\s\S]*?image\.height = 270;/);
  assert.match(previewsSource, /image\.addEventListener\('load', \(\) => media\.classList\.add\('is-ready'\)/);
  assert.match(previewsSource, /onError: \(\) => media\.classList\.add\('is-unavailable'\)/);
  assert.match(css, /\.message-bubble-line > \.message-bubble-stack:has\(\.youtube-preview\):not\(:has\(\.has-youtube-player\)\) \{[^}]*width: min\(400px, calc\(100% - 8px\)\)/);
  assert.match(css, /\.message-link-preview\.youtube-preview \{ width: 100%; min-width: 0; \}/);
  assert.match(previewsSource, /if \(videoId\) card\.prepend\(copy\);\s*else card\.append\(copy\);/);
  assert.match(css, /\.youtube-preview-media \{[^}]*width: 100%;[^}]*aspect-ratio: 16 \/ 9;[^}]*contain: layout paint;/);
  assert.match(css, /\.youtube-preview-media > img \{[^}]*position: absolute;[^}]*width: 100%;[^}]*height: 100%;[^}]*opacity: 0;/);
  assert.match(css, /\.youtube-preview-media\.is-ready > img \{ opacity: 1; \}/);
  assert.match(css, /\.youtube-preview > \.youtube-preview-play \{ grid-area: 1 \/ 1; \}/);
  assert.match(css, /\.youtube-preview-title \{[^}]*text-decoration: underline/);
});

test('native message links use the system opener and preserve browser navigation', async () => {
  const calls = [], notices = [];
  let prevented = 0;
  const link = { href: 'https://example.com/a?q=1&b=2#part', hasAttribute: () => false };
  const context = vm.createContext({ URL, Promise, window: {}, tr: (ru) => ru, showToast: (value) => notices.push(value),
    waitForClientOperation: (promise) => promise });
  vm.runInContext(`${linksSource}
    const { safeMessageUrl } = window.TaktMessageLinks(globalThis);
    ${linkInteractionsSource}
    window.TaktMessageLinkInteractions({
      ...globalThis, safeMessageUrl, app: { addEventListener(type, callback) { if (type === 'auxclick') globalThis.open = callback; } },
    }).bindMessageLinks();`, context);
  const event = (button = 0) => ({ button, target: { closest: () => link }, preventDefault() { prevented++; } });
  context.open(event()); assert.equal(prevented, 0);
  context.window.__TAURI__ = { core: { invoke: async (...args) => calls.push(args) } };
  for (const button of [0, 1]) context.open(event(button));
  context.open({ ...event(), button: undefined }); // keyboard activation
  context.open(event(2));
  context.open({ ...event(), defaultPrevented: true });
  await new Promise(setImmediate);
  assert.equal(prevented, 3); assert.equal(calls.length, 3);
  assert.ok(calls.every(([command, args]) => command === 'open_external_url' && args.url === link.href));
  assert.equal(notices.length, 0);
});

test('native links reject unsafe schemes and downloads and explain an outdated shell', async () => {
  const calls = [], notices = [];
  let prevented = 0, download = false;
  const link = { href: 'javascript:alert(1)', hasAttribute: () => download };
  const context = vm.createContext({ URL, Promise, window: { __TAURI__: { core: { invoke: async (...args) => { calls.push(args); throw new Error('Command open_external_url not found'); } } } },
    tr: (ru) => ru, showToast: (value) => notices.push(value), waitForClientOperation: (promise) => promise });
  vm.runInContext(`${linksSource}
    const { safeMessageUrl } = window.TaktMessageLinks(globalThis);
    ${linkInteractionsSource}
    window.TaktMessageLinkInteractions({
      ...globalThis, safeMessageUrl, app: { addEventListener(type, callback) { if (type === 'auxclick') globalThis.open = callback; } },
    }).bindMessageLinks();`, context);
  const event = { button: 0, target: { closest: () => link }, preventDefault() { prevented++; } };
  for (const href of ['javascript:alert(1)', 'file:///C:/Windows', 'https://user:password@example.com']) {
    link.href = href; context.open(event);
  }
  assert.equal(calls.length, 0); assert.equal(notices.length, 3);
  download = true; context.open(event); assert.equal(prevented, 3);
  download = false; link.href = 'https://example.com'; context.open(event);
  await new Promise(setImmediate);
  assert.equal(calls.length, 1); assert.match(notices.at(-1), /0\.8\.6/);
});

test('message editing stays inline and ArrowUp opens the latest editable own message', () => {
  assert.doesNotMatch(html, /data-edit-message-dialog|data-edit-message-form/);
  assert.match(inlineEditSource, /const startInlineMessageEdit =/);
  assert.match(inlineEditSource, /bodyElement\.replaceWith\(form\)/);
  const inlineEditor = inlineEditSource.slice(inlineEditSource.indexOf('  const startInlineMessageEdit ='), inlineEditSource.indexOf('  const latestEditableOwnMessage ='));
  assert.match(inlineEditor, /if \(inlineIsComposing \|\| event\.isComposing \|\| event\.keyCode === 229 \|\| compositionJustEnded\) return;/);
  assert.match(inlineEditor, /event\.key === 'Enter' && !event\.shiftKey && !mobileLayoutPreference\.matches/);
  assert.match(inlineEditor, /if \(event\.defaultPrevented\) return;[\s\S]*?\}, true\);\s*bodyElement\.replaceWith\(form\)/);
  assert.match(composerInputSource, /event\.key === 'Escape'/);
  assert.match(composerInputSource, /event\.key === 'ArrowUp'[\s\S]*latestEditableOwnMessage\(\)/);
  assert.match(composerInputSource, /window\.matchMedia\('\(pointer: fine\)'\)\.matches/);
  assert.match(inlineEditSource, /const isEditableOwnMessage = \(message\) => Boolean\([\s\S]*?message\.kind !== 'system'[\s\S]*?message\.kind !== 'voice'[\s\S]*?!Boolean\(message\.media\)/);
  assert.doesNotMatch(inlineEditSource.slice(inlineEditSource.indexOf('  const isEditableOwnMessage ='), inlineEditSource.indexOf('  const startInlineMessageEdit =')), /message\.attachment/);
  assert.match(menusSource.slice(menusSource.indexOf('  const openMessageMenu ='), menusSource.indexOf('  const closeMessageMenu =')),
    /\[data-edit-own-message\]'\)\.hidden = restricted \|\| !isEditableOwnMessage\(message\)/);
  assert.match(inlineEditor,
    /if \(!isEditableOwnMessage\(message\) && !recovery\) return false/);
  assert.match(inlineEditSource, /if \(isEditableOwnMessage\(message\)\) return message/);
  assert.match(css, /\.inline-message-editor \{/);
  assert.match(css, /\.message-row\.is-editing \.message-bubble/);
  assert.match(inlineEditor,
    /releaseConversationEnd\(\);[\s\S]*row\.scrollIntoView/);
  assert.match(inlineEditor,
    /if \(document\.activeElement !== input\) \{[\s\S]*input\.setSelectionRange/);
});

test('boot screen hides controls while floating menus preserve Cosmos attribution', () => {
  assert.match(css, /\.app-boot-screen \{[^}]*z-index: 100/);
  assert.match(css, /\.messenger-app\.is-booting \.rail-bottom \{ visibility: hidden; \}/);
  assert.match(css, /body:has\(\.messenger-app\.is-booting\) \.cosmos-credit/);
  assert.doesNotMatch(css, /body:has\(\.message-menu:not\(\[hidden\]\)\) \.cosmos-credit/);
  assert.match(bootSource, /app\.classList\.add\('is-initializing'\)/);
  assert.match(bootSource, /window\.requestAnimationFrame\(\(\) => window\.requestAnimationFrame\(\(\) => \{/);
  assert.match(motionSource, /app\.classList\.contains\('is-initializing'\) \|\| motionPreference\.matches/);
});

test('mobile chat navigation uses one horizontal transition without opening the keyboard', () => {
  assert.match(css, /\.chat-panel \{[^}]+position: fixed;[^}]+visibility: hidden;[^}]+opacity: 0;[^}]+translate3d\(28px, 0, 0\) scale\(\.992\)[^}]+var\(--ease-enter\)/);
  assert.match(css, /\.messenger-app\.chat-open \.chat-panel \{[^}]+visibility: visible;[^}]+opacity: 1;[^}]+translate3d\(0, 0, 0\) scale\(1\)/);
  assert.match(css, /\.messenger-app\.chat-open \.list-panel \{[^}]+opacity: \.28;[^}]+translate3d\(-14px, 0, 0\) scale\(\.985\)[^}]+visibility 0s var\(--motion-long\)/);
  assert.match(css, /\.messenger-app\.chat-open \.nav-rail \{[^}]+opacity: 0;[^}]+translate3d\(-4%, 0, 0\)/);
  assert.match(css, /\.messenger-app\.chat-open \.list-panel :is\(\.inbox-card, \.view-card\)\.is-active \{[^}]+border-color: transparent;[^}]+background: transparent;[^}]+transition: none/);
  assert.match(css, /\.messenger-app\.chat-open \.list-panel :is\(\.inbox-card, \.view-card\)\.is-active::before \{ opacity: 0; transition: none; \}/);
  assert.doesNotMatch(css, /\.messenger-app\.chat-open \.nav-rail \{[^}]+translateY/);
});

test('native Android back closes the top app surface before leaving the root screen', () => {
  const calls = [];
  const openDialogs = [];
  const surface = () => ({ hidden: true });
  const mediaViewer = { open: false };
  const authDialog = {};
  const mobileLayoutPreference = { matches: true };
  const app = {
    classList: { contains: (name) => name === 'chat-open' },
    querySelectorAll: () => openDialogs,
  };
  const attachmentPopover = surface(); const mediaPicker = surface(); const profilePopover = surface();
  const messageMenu = surface(); const headerMenu = surface(); const chatCardMenu = surface();
  const themeControl = { classList: { contains: () => false } };
  const listeners = new Map();
  const context = vm.createContext({
    app, mediaViewer, authDialog, mobileLayoutPreference, activeChatId: 7,
    closeInlineVideoFullscreen: () => false,
    closeActiveConversation: () => calls.push('chat:false'),
    topAppDialog: () => mediaViewer.open ? mediaViewer : openDialogs.at(-1),
    attachmentPopover, mediaPicker, profilePopover, messageMenu, headerMenu, chatCardMenu, themeControl,
    Event,
    closeMediaViewer: () => { mediaViewer.open = false; calls.push('media'); },
    hidePopover: () => {}, closeFloatingMenus: () => calls.push('menus'), setThemePickerOpen: () => {},
    setChatPanelOpen: (open) => calls.push(`chat:${open}`),
    window: { addEventListener: (name, callback) => listeners.set(name, callback) },
  });
  vm.runInContext(`${keyboardSource}
    const keyboard = window.TaktMessengerKeyboard({ ...globalThis, getChatId: () => activeChatId });
    keyboard.bindNativeBack();
    globalThis.handleNativeBack = keyboard.handleNativeBack;`, context);

  mediaViewer.open = true;
  assert.equal(context.handleNativeBack(), true);
  assert.equal(calls.pop(), 'media');
  openDialogs.push({ dispatchEvent: () => true, close: () => calls.push('dialog') });
  assert.equal(context.handleNativeBack(), true);
  assert.equal(calls.pop(), 'dialog');
  openDialogs.length = 0;
  assert.equal(context.handleNativeBack(), true);
  assert.equal(calls.pop(), 'chat:false');
  const nativeEvent = { preventDefault: () => calls.push('prevented') };
  listeners.get('takt-native-back')(nativeEvent);
  assert.equal(calls.at(-1), 'prevented');
});

test('the installable Android, Windows and macOS app keeps private API data out of Cache Storage', () => {
  const manifest = JSON.parse(readFileSync(new URL('../static/manifest.webmanifest', import.meta.url), 'utf8'));
  const serviceWorker = readFileSync(new URL('../static/js/service-worker.js', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../native-shell/native-transport.js', import.meta.url), 'utf8');
  const privateMessaging = readFileSync(new URL('../native-shell/private-messaging.js', import.meta.url), 'utf8');
  const nativeBuildScript = readFileSync(new URL('../scripts/build-native-client.mjs', import.meta.url), 'utf8');
  const capability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  const badgeCapability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/remote-unread-badge.json', import.meta.url), 'utf8'));
  const privateVaultCapability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/local-private-vault.json', import.meta.url), 'utf8'));
  const nativeTransportCapability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/local-native-transport.json', import.meta.url), 'utf8'));
  const nativeSystemCapability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/local-native-system.json', import.meta.url), 'utf8'));
  const privateRelayCapability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/local-private-relay.json', import.meta.url), 'utf8'));
  const nativeLib = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const nativeApiLib = readFileSync(new URL('../src-tauri/src/native_api/protocol.rs', import.meta.url), 'utf8');
  const nativeBuild = readFileSync(new URL('../src-tauri/build.rs', import.meta.url), 'utf8');
  const tauriConfig = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const macInfoPlist = readFileSync(new URL('../src-tauri/Info.plist', import.meta.url), 'utf8');
  const macBuildScript = readFileSync(new URL('../scripts/build-macos.sh', import.meta.url), 'utf8');
  const nsisHooks = readFileSync(new URL('../src-tauri/windows/nsis-hooks.nsh', import.meta.url), 'utf8');
  const androidActivity = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/MainActivity.kt', import.meta.url), 'utf8');
  const androidAppStateBridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/AppStateBridge.kt', import.meta.url), 'utf8');
  const androidInsetsBridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/NativeInsetsBridge.kt', import.meta.url), 'utf8');
  const androidIconBridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/LauncherIconBridge.kt', import.meta.url), 'utf8');
  const androidDownloadBridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/DownloadBridge.kt', import.meta.url), 'utf8');
  const androidManifest = readFileSync(new URL('../src-tauri/gen/android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  const androidTheme = readFileSync(new URL('../src-tauri/gen/android/app/src/main/res/values/themes.xml', import.meta.url), 'utf8');
  const androidIconBackground = readFileSync(new URL('../src-tauri/gen/android/app/src/main/res/drawable/ic_launcher_background.xml', import.meta.url), 'utf8');
  const androidIconForeground = readFileSync(new URL('../src-tauri/gen/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml', import.meta.url), 'utf8');
  const androidLauncher = readFileSync(new URL('../src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', import.meta.url));
  const androidDeepLauncher = readFileSync(new URL('../src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_deep.png', import.meta.url));
  const androidAiryLauncher = readFileSync(new URL('../src-tauri/gen/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_airy.png', import.meta.url));
  const webLauncher = readFileSync(new URL('../static/icons/app-icon-192.png', import.meta.url));
  const webDeepLauncher = readFileSync(new URL('../static/icons/app-icon-deep-192.png', import.meta.url));
  const webAiryLauncher = readFileSync(new URL('../static/icons/app-icon-airy-192.png', import.meta.url));
  const iconGenerator = readFileSync(new URL('../scripts/generate-icons.mjs', import.meta.url), 'utf8');
  const signingSetup = readFileSync(new URL('../scripts/initialize-android-signing.ps1', import.meta.url), 'utf8');
  const releaseBuild = readFileSync(new URL('../scripts/build-android-release.ps1', import.meta.url), 'utf8');
  const privateDownloadsInit = readFileSync(new URL('../scripts/initialize-private-downloads.ps1', import.meta.url), 'utf8');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable' && icon.sizes === '512x512'));
  assert.match(appChromeSource, /addEventListener\('beforeinstallprompt'/);
  assert.match(html, /data-action="install-app"/);
  assert.match(script, /ensureServiceWorker\(\)\.catch/);
  assert.match(serviceWorker, /url\.pathname\.startsWith\('\/static\/'\)/);
  assert.doesNotMatch(serviceWorker, /caches\.open[\s\S]+\/api\//);
  assert.doesNotMatch(shell, /location\.replace|151\.243\.181\.177/);
  assert.match(shell, /invoke\('native_transport_token'\)/);
  assert.match(shell, /takt-api\.localhost/);
  assert.match(shell, /X-Takt-Native-Token/);
  assert.match(shell, /__takt_native_token/);
  assert.match(shell, /const url = apiUrl\(raw, true\)/);
  assert.match(shell, /const rewritten = apiUrl\(url, true\)/);
  assert.match(shell, /await loadScript\('private-messaging\.js'\)/);
  assert.match(privateMessaging, /invoke\('private_mls_encrypt'/);
  assert.match(privateMessaging, /invoke\('private_relay_put'/);
  assert.match(privateMessaging, /invoke\('private_mls_process'/);
  assert.match(privateMessaging, /invoke\('private_mls_acknowledge'/);
  assert.match(privateMessaging, /invoke\('private_relay_delete'/);
  assert.match(privateMessaging, /paddingClasses = Object\.freeze\(\[1024, 4096, 16384, 65536, 262144, 1048576\]\)/);
  assert.match(nativeBuildScript, /templates\/messenger\.html/);
  assert.match(nativeBuildScript, /data-app-shell=\"native\"/);
  assert.match(tauriConfig.app.security.csp, /frame-src[^;]*https:\/\/151\.243\.181\.177[^;]*https:\/\/www\.youtube\.com/);
  assert.equal(tauriConfig.build.frontendDist, '../native-client-dist');
  assert.equal(tauriConfig.build.beforeBuildCommand, 'node scripts/build-native-client.mjs');
  assert.equal(capability.remote, undefined);
  assert.equal(tauriConfig.app.withGlobalTauri, true);
  assert.deepEqual(badgeCapability.remote.urls, ['https://151.243.181.177/*']);
  assert.deepEqual(badgeCapability.platforms, ['android', 'macOS', 'windows']);
  assert.deepEqual(badgeCapability.permissions, [
    'allow-set-unread-badge',
    'allow-native-notification-permission',
    'allow-request-native-notification-permission',
    'allow-play-native-notification-sound',
    'allow-show-native-notification',
    'allow-open-external-url',
  ]);
  assert.equal(privateVaultCapability.local, true);
  assert.equal(privateVaultCapability.remote, undefined);
  assert.deepEqual(privateVaultCapability.platforms, ['android', 'macOS', 'windows']);
  assert.deepEqual(privateVaultCapability.permissions, [
    'allow-unlock-private-vault',
    'allow-lock-private-vault',
    'allow-initialize-private-mls',
    'allow-private-mls-identity',
    'allow-private-mls-public-bundle',
    'allow-private-mls-create-group',
    'allow-private-mls-add-member',
    'allow-private-mls-join-group',
    'allow-private-mls-encrypt',
    'allow-private-mls-process',
    'allow-private-mls-acknowledge',
  ]);
  for (const privateCommand of privateVaultCapability.permissions) {
    assert.equal(badgeCapability.permissions.includes(privateCommand), false);
  }
  assert.equal(nativeTransportCapability.local, true);
  assert.equal(nativeTransportCapability.remote, undefined);
  assert.deepEqual(nativeTransportCapability.platforms, ['android', 'macOS', 'windows']);
  assert.deepEqual(nativeTransportCapability.permissions, ['allow-native-transport-token', 'allow-native-cache-stats', 'allow-native-download-attachment']);
  for (const permission of nativeTransportCapability.permissions) {
    assert.equal(badgeCapability.permissions.includes(permission), false);
  }
  assert.equal(nativeSystemCapability.local, true);
  assert.equal(nativeSystemCapability.remote, undefined);
  assert.deepEqual(nativeSystemCapability.platforms, ['android', 'macOS', 'windows']);
  assert.deepEqual(nativeSystemCapability.permissions, badgeCapability.permissions);
  assert.equal(privateRelayCapability.local, true);
  assert.equal(privateRelayCapability.remote, undefined);
  assert.deepEqual(privateRelayCapability.platforms, ['android', 'macOS', 'windows']);
  assert.deepEqual(privateRelayCapability.permissions, [
    'allow-private-relay-create-mailbox',
    'allow-private-relay-put',
    'allow-private-relay-get',
    'allow-private-relay-delete',
  ]);
  for (const privateCommand of privateRelayCapability.permissions) {
    assert.equal(badgeCapability.permissions.includes(privateCommand), false);
  }
  assert.match(nativeBuild, /"unlock_private_vault"/);
  assert.doesNotMatch(nativeBuild, /"(?:read|write)_private_state"/);
  assert.doesNotMatch(nativeLib, /(?:read|write)_private_state/);
  assert.match(nativeBuild, /"private_mls_encrypt"/);
  assert.match(nativeBuild, /"private_mls_process"/);
  assert.match(nativeBuild, /"private_mls_acknowledge"/);
  assert.match(nativeLib, /\.manage\(PrivateMls::default\(\)\)/);
  assert.match(nativeLib, /\.manage\(PrivateVault::default\(\)\)/);
  assert.match(nativeLib, /\.manage\(private_relay\)/);
  assert.match(nativeBuild, /"private_relay_put"/);
  assert.match(nativeBuild, /"set_unread_badge"/);
  assert.match(nativeBuild, /"play_native_notification_sound"/);
  assert.match(nativeBuild, /"show_native_notification"/);
  assert.match(nativeApiLib, /OPAQUE_WEBVIEW_ORIGIN: &str = "null"/);
  assert.match(nativeApiLib, /LOCAL_ORIGINS\.contains\(value\)[\s\S]*?OPAQUE_WEBVIEW_ORIGIN[\s\S]*?supplied_query_token/);
  assert.match(nativeLib, /fn set_unread_badge\(window: tauri::Window, count: u32\)/);
  assert.match(nativeLib, /\.set_overlay_icon\(\(count > 0\)\.then/);
  assert.match(nativeLib, /\.set_badge_count\(badge\)/);
  assert.match(nativeLib, /"9\+"\.to_string\(\)/);
  assert.match(nativeLib, /tauri_plugin_notification::init\(\)/);
  assert.match(nativeLib, /fn request_native_notification_permission/);
  assert.match(nativeLib, /fn play_native_notification_sound/);
  assert.match(nativeLib, /fn show_native_notification/);
  assert.match(clientStorageSource, /dataset\.appShell === 'native'\) return;[\s\S]*?if \(devicePublicKey \|\| !crypto\.subtle/);
  assert.match(platformSource, /const packaged = document\.documentElement\.dataset\.appShell === 'native';/);
  assert.match(platformSource, /packaged \? 'Takt'/);
  assert.match(platformSource, /return `\$\{browser\} \/ \$\{system\}`/);
  assert.match(clientSessionSource, /dataset\?\.appShell === 'native' && error instanceof Error/);
  assert.match(iconGenerator, /nativeIconOptions = \{ artScale: 1\.16 \}/);
  assert.ok(tauriConfig.bundle.icon.includes('icons/icon.icns'));
  assert.equal(tauriConfig.bundle.macOS.minimumSystemVersion, '12.0');
  assert.equal(tauriConfig.bundle.macOS.signingIdentity, '-');
  assert.match(macInfoPlist, /NSCameraUsageDescription/);
  assert.match(macInfoPlist, /NSMicrophoneUsageDescription/);
  assert.match(macBuildScript, /tauri build --bundles app,dmg/);
  assert.match(macBuildScript, /codesign --verify --deep --strict/);
  assert.match(macBuildScript, /hdiutil verify/);
  assert.equal(tauriConfig.bundle.windows.nsis.installMode, 'currentUser');
  assert.deepEqual(tauriConfig.bundle.windows.nsis.languages, ['Russian', 'English']);
  assert.match(nsisHooks, /StrCpy \$INSTDIR "\$LOCALAPPDATA\\\$\{PRODUCTNAME\}"/);
  assert.match(nsisHooks, /SetOutPath "\$INSTDIR"/);
  assert.match(nsisHooks, /Delete "\$SMPROGRAMS\\\$\{PRODUCTNAME\}\.lnk"/);
  assert.match(nsisHooks, /CreateShortcut "\$SMPROGRAMS\\\$\{PRODUCTNAME\}\.lnk" "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"/);
  assert.match(nsisHooks, /SetLnkAppUserModelId "\$SMPROGRAMS\\\$\{PRODUCTNAME\}\.lnk"/);
  assert.match(androidManifest, /android:allowBackup="false"/);
  assert.match(androidManifest, /android:roundIcon="@mipmap\/ic_launcher_round"/);
  for (const alias of ['LauncherDefault', 'LauncherDeep', 'LauncherAiry']) {
    assert.match(androidManifest, new RegExp(`android:name="\\.${alias}"[\\s\\S]*?android:targetActivity="\\.MainActivity"`));
  }
  assert.match(androidManifest, /<activity\s+[\s\S]*?android:name="\.MainActivity"\s+android:exported="true" \/>/);
  assert.deepEqual(androidLauncher, webLauncher);
  assert.deepEqual(androidDeepLauncher, webDeepLauncher);
  assert.deepEqual(androidAiryLauncher, webAiryLauncher);
  for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml', 'ic_launcher_deep.xml', 'ic_launcher_airy.xml']) {
    assert.equal(existsSync(new URL(`../src-tauri/gen/android/app/src/main/res/mipmap-anydpi-v26/${name}`, import.meta.url)), false);
  }
  assert.match(androidIconBackground, /#00000000/);
  assert.doesNotMatch(iconGenerator, /ic_launcher_background[^\n]+#16182A/);
  assert.match(androidIconForeground, /android:pathData="M7 20C7/);
  assert.match(androidIconForeground, /#B8ACFF/);
  assert.match(androidIconForeground, /#8BE9E5/);
  assert.match(iconGenerator, /ic_launcher_foreground\.png'\), png\(foregroundSize, \{ artScale: \.72 \}\)/);
  assert.match(androidActivity, /CustomEvent\('takt-native-back'/);
  assert.match(androidActivity, /getRootWindowInsets\(webView\)\?\.isVisible\(WindowInsetsCompat\.Type\.ime\(\)\)/);
  assert.match(androidActivity, /hideSoftInputFromWindow\(webView\.windowToken, 0\)/);
  assert.match(composerControlsSource, /sendButton\.addEventListener\('pointerdown',[\s\S]*?document\.activeElement === messageInput\) event\.preventDefault\(\)/);
  assert.match(androidActivity, /WindowInsetsCompat\.Type\.systemBars\(\) or WindowInsetsCompat\.Type\.displayCutout\(\)/);
  assert.doesNotMatch(androidActivity, /setPadding\(/);
  assert.match(androidActivity, /nativeInsetsBridge\.update\(safeArea, resources\.displayMetrics\.density\)/);
  assert.match(androidActivity, /addJavascriptInterface\(nativeInsetsBridge, "TaktNativeInsets"\)/);
  assert.match(androidActivity, /addJavascriptInterface\(appStateBridge, "TaktNativeAppState"\)/);
  assert.match(androidActivity, /override fun onResume\(\)/);
  assert.match(androidActivity, /override fun onPause\(\)/);
  assert.match(androidActivity, /takt-native-app-state/);
  assert.match(androidAppStateBridge, /@JavascriptInterface\s+fun isForeground\(\): Boolean/);
  assert.match(androidActivity, /addJavascriptInterface\(LauncherIconBridge\(this\), "TaktLauncherIcons"\)/);
  assert.match(androidActivity, /private val downloadBridge = DownloadBridge\(this\)/);
  assert.match(androidActivity, /addJavascriptInterface\(downloadBridge, "TaktDownloads"\)/);
  assert.match(androidInsetsBridge, /@JavascriptInterface fun isReady\(\): Boolean/);
  assert.match(androidIconBridge, /PackageManager\.DONT_KILL_APP/);
  assert.match(androidDownloadBridge, /DownloadManager\.Request\(uri\)/);
  assert.match(androidDownloadBridge, /CookieManager\.getInstance\(\)\.getCookie\(url\)/);
  assert.match(androidDownloadBridge, /Environment\.DIRECTORY_DOWNLOADS/);
  assert.match(androidTheme, /android:statusBarColor">#FF111B2C/);
  assert.match(androidTheme, /android:navigationBarColor">#FF111B2C/);
  assert.match(androidIconBridge, /setAliasState\(packageManager, aliases\.getValue\(selected\), PackageManager\.COMPONENT_ENABLED_STATE_ENABLED\)/);
  assert.match(androidActivity, /\.setInsets\(WindowInsetsCompat\.Type\.systemBars\(\), Insets\.NONE\)/);
  assert.match(androidActivity, /\.setInsets\(WindowInsetsCompat\.Type\.displayCutout\(\), Insets\.NONE\)/);
  assert.match(androidActivity, /ViewCompat\.requestApplyInsets\(root\)/);
  assert.match(keyboardSource, /window\.addEventListener\('takt-native-back'/);
  assert.match(conversationLifecycleSection('  const closeActiveConversation =', '  const openChat ='), /setChatPanelOpen\(false, \{ restoreFocus: false, userInitiated: true \}\)/);
  assert.match(signingSetup, /RandomNumberGenerator\]::Create/);
  assert.match(signingSetup, /Export-Clixml/);
  assert.match(signingSetup, /Refusing to replace the app identity/);
  assert.doesNotMatch(signingSetup, /storepass\s+pass:/);
  assert.match(releaseBuild, /assembleUniversalRelease bundleUniversalRelease/);
  assert.match(releaseBuild, /GetEnvironmentVariable\('TAKT_ANDROID_KEY_PASSWORD', 'Process'\)/);
  assert.match(releaseBuild, /\$alias = \[string\]\$metadata\.alias/);
  assert.match(releaseBuild, /if \(-not \$password\) \{[\s\S]*Import-Clixml/);
  assert.doesNotMatch(releaseBuild, /Write-Host[^\n]*TAKT_ANDROID_KEY_PASSWORD/);
  for (const abi of ['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64']) assert.match(releaseBuild, new RegExp(abi));
  assert.match(releaseBuild, /apksigner\.bat'\) verify --verbose --print-certs/);
  assert.match(releaseBuild, /jarsigner\.exe'\) -verify/);
  assert.match(privateDownloadsInit, /RandomNumberGenerator\]::Create/);
  assert.match(privateDownloadsInit, /SHA256\]::Create/);
  assert.match(privateDownloadsInit, /ComputeHash/);
  assert.match(privateDownloadsInit, /private-download-link\.txt/);
  assert.doesNotMatch(privateDownloadsInit, /Write-Host \"Private link: \$privateLink/);
});

test('mobile app surfaces share one safe shell during keyboard resizing', () => {
  assert.match(css, /height: var\(--takt-viewport-height, 100dvh\);\s*padding-top: env\(safe-area-inset-top, 0px\)/);
  assert.match(css, /\.chat-panel \{\s*position: absolute;\s*inset: 0;/);
  assert.match(css, /\.nav-rail \{\s*position: absolute;\s*right: 0;\s*left: 0;/);
  assert.match(css, /\.media-viewer-shell \{\s*padding: env\(safe-area-inset-top, 0px\) env\(safe-area-inset-right, 0px\) env\(safe-area-inset-bottom, 0px\) env\(safe-area-inset-left, 0px\);/);
  assert.match(html, /<html lang="ru" data-theme="dark" data-shell-version="__RELEASE_VERSION__"__APP_SHELL_ATTRIBUTE__>/);
  assert.match(css, /--takt-native-safe-top: max\(env\(safe-area-inset-top, 0px\), 28px\)/);
  assert.match(css, /--takt-native-safe-bottom: max\(env\(safe-area-inset-bottom, 0px\), 24px\)/);
  assert.match(css, /html\[data-app-shell="native"\],\s*html\[data-app-shell="native"\] body \{ background: var\(--native-chrome-bg\); \}/);
  assert.match(css, /html\[data-app-shell="native"\] \.messenger-app \{\s*padding: var\(--takt-native-safe-top\) var\(--takt-native-safe-right\) var\(--takt-native-safe-bottom\) var\(--takt-native-safe-left\);/);
  assert.match(css, /html\[data-app-shell="native"\] \.app-shell \{ height: 100%; \}/);
  assert.match(css, /html\[data-app-shell="native"\] \.list-panel \{ padding-bottom: calc\(var\(--takt-navigation-height, 76px\) \+ 2px\); \}/);
  assert.doesNotMatch(css, /html\[data-app-shell="native"\] \.chat-panel \{/);
  assert.match(css, /html\[data-app-shell="native"\] \.composer \{ padding-bottom: 8px; \}/);
  assert.match(appChromeSource, /const syncNativeSafeArea = \(\) =>/);
  assert.match(appChromeSource, /window\.addEventListener\('takt-native-insets', syncNativeSafeArea\)/);
  assert.match(html, /interactive-widget=resizes-content/);
  const manifest = readFileSync(new URL('../src-tauri/gen/android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
});

function mobileViewportHarness() {
  let writes = 0;
  const values = new Map();
  const frames = [];
  const context = vm.createContext({
    mobileLayoutPreference: { matches: true },
    document: { documentElement: { dataset: {}, toggleAttribute(name, enabled) { if (enabled) this.dataset.composerKeyboard = ''; else delete this.dataset.composerKeyboard; }, style: {
      getPropertyValue: name => values.get(name) || '',
      setProperty: (name, value) => { writes++; values.set(name,value); },
      removeProperty: (name) => values.delete(name),
    } } },
    window: { innerWidth: 390, innerHeight: 844, visualViewport: { height: 844, offsetTop: 0, scale: 1 },
      requestAnimationFrame: (callback) => { frames.push(callback); return frames.length; } },
  });
  vm.runInContext(`${section('  let mobileViewportFrame =', '  const syncMobileNavigationHeight =', mobileLayoutSource)}
    globalThis.api = { syncMobileViewport, scheduleMobileViewport };`, context);
  return { ...context.api, values, frames, writes: () => writes, window: context.window, mobile: context.mobileLayoutPreference, document: context.document };
}

test('focus changes at a fixed viewport size keep inherited properties intact', () => {
  const h = mobileViewportHarness();
  h.syncMobileViewport();
  assert.equal(h.writes(), 4);
  h.syncMobileViewport();
  assert.equal(h.writes(), 4);
  h.window.visualViewport.height -= 200;
  h.syncMobileViewport();
  assert.equal(h.writes(), 6);
});

test('compact composer tracks browser and APK keyboards but not focus alone or rotation', () => {
  const h = mobileViewportHarness();
  h.document.activeElement = { closest: () => ({}) };
  const compact = () => Object.hasOwn(h.document.documentElement.dataset, 'composerKeyboard');
  h.syncMobileViewport(); assert.equal(compact(), false);
  h.window.visualViewport.height = 470;
  h.syncMobileViewport(); assert.equal(compact(), true);
  h.window.innerHeight = 470;
  h.syncMobileViewport(); assert.equal(compact(), true);
  h.window.visualViewport.height = h.window.innerHeight = 844;
  h.syncMobileViewport(); assert.equal(compact(), false);
  h.window.innerWidth = 844;
  h.window.visualViewport.height = h.window.innerHeight = 390;
  h.syncMobileViewport(); assert.equal(compact(), false);
});

test('keyboard opening, viewport panning and closing keep the whole mobile app visible', () => {
  const h = mobileViewportHarness();
  for (const [layout, visible, offset] of [[844, 844, 0], [844, 510, 0], [844, 510, 120], [510, 510, 0], [844, 844, 0]]) {
    h.window.innerHeight = layout;
    Object.assign(h.window.visualViewport, { height: visible, offsetTop: offset });
    h.syncMobileViewport();
    assert.equal(h.values.get('--takt-viewport-height'), `${visible}px`);
    assert.equal(h.values.get('--takt-viewport-top'), `${offset}px`);
    assert.equal(h.values.get('--takt-viewport-bottom'), `${layout - visible - offset}px`);
    assert.equal(h.values.get('--takt-wallpaper-height'), '844px');
  }
  h.window.innerWidth = 844;
  h.window.innerHeight = h.window.visualViewport.height = 390;
  h.syncMobileViewport();
  assert.equal(h.values.get('--takt-wallpaper-height'), '390px');
});

test('mobile viewport adapts to different phone sizes, rotation and split-screen', () => {
  const h = mobileViewportHarness();
  for (const height of [240, 320, 390, 568, 667, 844, 932, 1024]) {
    h.window.innerHeight = height;
    Object.assign(h.window.visualViewport, { height: height * 0.6, offsetTop: height * 0.1 });
    h.syncMobileViewport();
    const top = parseFloat(h.values.get('--takt-viewport-top'));
    const visible = parseFloat(h.values.get('--takt-viewport-height'));
    const bottom = parseFloat(h.values.get('--takt-viewport-bottom'));
    assert.ok(top >= 0 && top + visible <= height);
    assert.ok(Math.abs(top + visible + bottom - height) < 0.001);
  }
});

test('pinch zoom preserves layout and desktop mode releases mobile constraints', () => {
  const h = mobileViewportHarness();
  h.syncMobileViewport();
  h.window.visualViewport.scale = 2;
  h.window.visualViewport.height = 422;
  h.syncMobileViewport();
  assert.equal(h.values.get('--takt-viewport-height'), '844px');
  h.mobile.matches = false;
  h.syncMobileViewport();
  assert.equal(h.values.size, 0);
});

test('viewport updates coalesce and tolerate missing or transient invalid measurements', () => {
  const h = mobileViewportHarness();
  h.scheduleMobileViewport(); h.scheduleMobileViewport();
  assert.equal(h.frames.length, 1);
  h.frames.shift()();
  h.window.visualViewport = undefined;
  h.window.innerHeight = 600;
  h.syncMobileViewport();
  assert.equal(h.values.get('--takt-viewport-height'), '600px');
  h.window.visualViewport = { height: 0, offsetTop: -12, scale: 1 };
  h.syncMobileViewport();
  assert.equal(h.values.get('--takt-viewport-top'), '0px');
  h.window.visualViewport = { height: 400, offsetTop: 900, scale: 1 };
  h.syncMobileViewport();
  assert.equal(h.values.get('--takt-viewport-top'), '200px');
  assert.equal(h.values.get('--takt-viewport-bottom'), '0px');
});

test('mobile media tools never summon the keyboard without tapping a text field', () => {
  assert.match(composerControlsSource, /const dismissMobileKeyboard = \(\) => \{/);
  assert.match(section('  const openMediaPicker =', '  const sendGiphyMedia =', mediaPickerSource), /dismissMobileKeyboard\(\);[\s\S]*if \(!mobileLayoutPreference\.matches\) window\.setTimeout\(\(\) => mediaSearch\.focus\(\), 40\)/);
  assert.match(attachmentsSource, /if \(mobileLayoutPreference\.matches\) dismissMobileKeyboard\(\);\s*else focusComposer/);
  assert.match(mediaPickerSource, /if \(!mobileLayoutPreference\.matches\) messageInput\.focus\(\)/);
});

test('tapping a mobile message opens a touch-sized action sheet without stealing media controls', () => {
  const clickHandler = section("  app.addEventListener('click'", "  app.addEventListener('contextmenu'", interactionsSource);
  assert.match(shortcutSource, /event\.target\.closest\('\.message-bubble-stack'\)\?\.closest\('\.message-row\[data-message-id\]'\)/);
  assert.match(shortcutSource, /if \(!mobileLayoutPreference\.matches\) return false;[\s\S]*if \(!tappedMessage\.matches[\s\S]*!messageControl[\s\S]*window\.setTimeout\([\s\S]*openMessageMenu\(tap\.row/);
  assert.ok(clickHandler.indexOf("const mediaTrigger = event.target.closest('[data-open-media]')") < clickHandler.indexOf('if (handleMessageTap(event)) return;'));
  assert.match(css, /@media \(max-width: 820px\), \(pointer: coarse\) and \(max-height: 520px\) \{[\s\S]*?\.message-menu \{\s*top: auto !important;[\s\S]*?max-height: min\(72dvh, 520px\);/);
  assert.match(css, /\.message-menu > button \{ min-height: 48px;/);
  assert.match(html, /class="message-menu" role="menu" aria-label="Действия с сообщением"/);
  assert.match(linkInteractionsSource, /const clearMobileMessageSelection = \(\) => \{[\s\S]*?selection\.removeAllRanges\(\)/);
  const context = section("  app.addEventListener('contextmenu'", "  app.addEventListener('keydown'", interactionsSource);
  assert.match(context, /mobileLayoutPreference\.matches && selectedReplyFragment[\s\S]*return;/);
  assert.match(context, /event\.preventDefault\(\);[\s\S]*?openMessageMenu\(message/);
  assert.match(menusSource.slice(menusSource.indexOf('  const openMessageMenu ='), menusSource.indexOf('  const closeMessageMenu =')), /menuReplySelection = selectedReplyFragment\(message\);[\s\S]*clearMobileMessageSelection\(\)/);
  assert.match(css, /\.message-row:not\(\.is-editing\) \.message-body \{ user-select: text;/);
  assert.match(css, /@media \(hover: none\) \{[\s\S]*?\.message-row:not\(\.is-editing\)[\s\S]*?-webkit-user-select: none;[\s\S]*?-webkit-touch-callout: none;/);
});

test('right click always opens Takt message actions, including selected text and links', () => {
  const contextHandler = section("  app.addEventListener('contextmenu'", "  app.addEventListener('keydown'", interactionsSource);
  assert.match(contextHandler, /const message = event\.target\.closest\('\.message-row\[data-message-id\]'\)/);
  assert.match(contextHandler, /event\.preventDefault\(\);[\s\S]*?openMessageMenu\(message, \{ x: event\.clientX, y: event\.clientY \}\)/);
  assert.doesNotMatch(contextHandler, /hasSelectedTextWithin\(message\)/);
  assert.doesNotMatch(contextHandler, /messageSelectionContextRow/);
  assert.doesNotMatch(contextHandler, /closest\('button, a,/);
});

test('outgoing delivery receipts stay legible on every chosen message color', () => {
  assert.match(css, /:root \{[^}]*--message-receipt-sent: #315da8;[^}]*--message-receipt-read: #087a6d;[^}]*--message-receipt-box: 16px;[^}]*--message-receipt-icon: 15px;/);
  assert.match(css, /html\[data-theme="dark"\] \{ --message-receipt-sent: #8fc5ff; --message-receipt-read: #65ead6;/);
  assert.match(css, /\.message-receipt\[data-status="sent"\],\s*\.message-receipt\[data-status="delivered"\] \{ color: var\(--message-receipt-sent\); \}/);
  assert.match(css, /\.message-receipt\[data-status="read"\] \{ color: var\(--message-receipt-read\); \}/);
  assert.match(css, /\.message-receipt \{[^}]*width: var\(--message-receipt-box\);[^}]*height: var\(--message-receipt-box\);/);
  assert.match(css, /\.message-receipt \.ui-icon \{[^}]*width: var\(--message-receipt-icon\);[^}]*height: var\(--message-receipt-icon\);[^}]*stroke-width: 2\.25;/);
  assert.doesNotMatch(css, /\.message-receipt\[data-status="sent"\][^}]*opacity: \.72/);
  assert.match(rowModuleSource, /receiptStatus === 'sent' \|\| receiptStatus === 'delivered'[^;]*iconMarkup\('mail'\)/);
  assert.match(rowModuleSource, /receiptStatus === 'read'[^;]*iconMarkup\('mail-open'\)/);
});

test('delivery receipt geometry stays fixed while themes change', () => {
  assert.match(css, /\.message-receipt \{[^}]*flex: 0 0 var\(--message-receipt-box\);[^}]*transition: none !important;[^}]*transform: none !important;/);
  assert.match(css, /\.message-receipt \.ui-icon \{[^}]*animation: none !important;[^}]*transition: none !important;[^}]*transform: none !important;/);
  assert.doesNotMatch(css, /\.message-receipt\[data-status="read"\] \.ui-icon \{ animation: reveal-down/);
  assert.doesNotMatch(css, /data-theme-variant="cosmos"\] \.messenger-app \{ padding-bottom: max\(16px/);
});

test('unread badges remain vivid without changing their established geometry', () => {
  for (const selector of ['.rail-button b', '.view-card-count', '.important-shortcut b']) {
    const rule = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] || '';
    assert.match(rule, /background: linear-gradient\(135deg, #4562e8, #7449df\)/);
    assert.match(rule, /color: #fff/);
    assert.match(rule, /box-shadow: [^;]*rgba\(72,74,224,/);
    assert.match(rule, /font-weight: 850/);
  }
  assert.match(css, /\.view-card-count \{[^}]*min-width: 20px;[^}]*height: 20px;[^}]*border-radius: 10px;/);
});

test('phone list keeps a branded header and settings use the full safe dialog width', () => {
  assert.match(html, /class="mobile-list-brand"[\s\S]*?takt-mark-mobile-header-0[\s\S]*?<strong>Такт<\/strong>/);
  assert.match(html, /class="list-header-copy">[\s\S]*?data-view-title/);
  assert.match(css, /\.mobile-list-brand \{ display: none; \}/);
  assert.match(css, /\.list-header\[data-list-view="chats"\] \{[\s\S]*?grid-template: "brand actions"/);
  assert.match(css, /@media \(max-width: 520px\) \{[\s\S]*?\.list-header\[data-list-view="chats"\] \.mobile-list-brand \{[\s\S]*?display: inline-flex;/);
  const compactLayoutStart = css.indexOf('@media (max-width: 520px), (pointer: coarse) and (max-height: 520px) {');
  const phoneBrandStart = css.indexOf('@media (max-width: 520px) {', compactLayoutStart + 1);
  assert.ok(compactLayoutStart >= 0 && phoneBrandStart > compactLayoutStart);
  assert.doesNotMatch(css.slice(compactLayoutStart, phoneBrandStart), /\.mobile-list-brand \{[\s\S]*?display: inline-flex;/);
  assert.match(css, /dialog\[data-settings-dialog\] \{ width: auto; max-width: none; margin: 0;/);
  assert.match(css, /\.settings-shell > \.dialog-header \{[\s\S]*?top: -16px;[\s\S]*?margin: -16px -16px 14px;/);
});

test('media downloads use Android DownloadManager and force attachment responses', () => {
  assert.match(downloadSource, /window\.TaktDownloads\?\.download\?\./);
  assert.match(downloadSource, /navigator\.canShare\(\{ files: \[file\] \}\)/);
  assert.match(downloadSource, /URL\.revokeObjectURL\(objectUrl\), 60000/);
  assert.match(messageMedia, /url\.searchParams\.set\('download', '1'\)/);
});

test('phone chats keep compact headers and align outgoing messages opposite incoming ones', () => {
  assert.match(css, /@media \(max-width: 520px\), \(pointer: coarse\) and \(max-height: 520px\) \{[\s\S]*?\.chat-header \{ min-height: 64px; padding: 8px 10px; \}/);
  assert.match(css, /\.message-content \{ grid-column: 2;[^}]*justify-items: start;/);
  assert.match(css, /\.message-row\.outgoing \.message-bubble-line \{ justify-content: flex-end; \}/);
  assert.match(css, /\.message-row > :is\(\.message-author-avatar, \.message-author-spacer\) \{ display: none; \}/);
  assert.match(css, /\.message-row > \.message-content \{ grid-column: 1; \}/);
  assert.match(css, /\.composer :is\(textarea, \[data-rich-editor\]\) \{ min-height: 42px;[^}]*font-size: 16px;/);
});

test('phone navigation opens the dedicated settings dialog with an inline theme picker', () => {
  assert.match(html, /class="rail-button mobile-settings-button"[^>]*data-action="settings"[^>]*aria-label="Настройки"/);
  assert.match(html, /class="header-menu"[\s\S]*data-action="settings">Настройки<\/button>/);
  assert.match(html, /data-settings-dialog[\s\S]*data-action="switch-account"[\s\S]*Сменить аккаунт[\s\S]*data-action="logout"[\s\S]*Выйти/);
  assert.match(html, /data-profile-popover[\s\S]*data-action="switch-account"[\s\S]*data-action="logout"/);
  assert.match(html, /class="mobile-theme-options" role="radiogroup" aria-label="Оформление"/);
  for (const theme of ['dark', 'graphite', 'cosmos', 'light']) assert.match(html, new RegExp(`data-mobile-theme-choice="${theme}"`));
  assert.match(css, /\.mobile-settings-button \{ display: grid; \}/);
  assert.match(css, /\.profile-popover \{\s*top: calc\(var\(--takt-viewport-top, 0px\) \+ env\(safe-area-inset-top, 0px\)\);[\s\S]*?bottom: calc\(var\(--takt-viewport-bottom, 0px\) \+ var\(--takt-navigation-height, calc\(76px \+ env\(safe-area-inset-bottom, 0px\)\)\)\);[\s\S]*?max-height: calc\(var\(--takt-viewport-height, 100dvh\) - var\(--takt-navigation-height/);
  assert.match(css, /html\[data-app-shell="native"\] \.profile-popover \{\s*top: calc\(var\(--takt-viewport-top, 0px\) \+ var\(--takt-native-safe-top\)\);[\s\S]*?bottom: calc\(var\(--takt-viewport-bottom, 0px\) \+ var\(--takt-navigation-height, 76px\) \+ var\(--takt-native-safe-bottom\)\);[\s\S]*?max-height: calc\(var\(--takt-viewport-height, 100dvh\) - var\(--takt-navigation-height, 76px\)/);
  assert.match(css, /data-theme-variant="cosmos"\] \.profile-popover \{ background: #1b0c32; box-shadow: none; \}/);
  assert.match(script, /const mobileThemeChoices = \[\.\.\.app\.querySelectorAll\('\[data-mobile-theme-choice\]'\)\];/);
  assert.match(settingsCommandsSource, /setTheme\(target\.dataset\.themeChoice \|\| target\.dataset\.mobileThemeChoice\)/);
  assert.match(html, /data-launcher-icon-settings/);
  for (const icon of ['default', 'deep', 'airy']) assert.match(html, new RegExp(`data-launcher-icon-choice="${icon}"`));
  assert.match(appChromeSource, /window\.TaktLauncherIcons/);
  assert.match(appChromeSource, /bridge\.setCurrent\(icon\)/);
});

test('phone settings stay fixed horizontally while retaining vertical scrolling', () => {
  assert.match(css, /dialog\[data-settings-dialog\] \{[^}]*overflow: hidden;[^}]*overscroll-behavior-x: none;/);
  assert.match(css, /\.settings-shell \{[^}]*width: 100%;[^}]*max-width: 100%;[^}]*overflow-x: hidden;[^}]*overflow-y: auto;[^}]*touch-action: pan-y;/);
});

test('phone profile and settings open with stable symmetric chrome', () => {
  const settingsHeader = html.match(/class="dialog-header settings-dialog-header"[^]*?<\/header>/)[0];
  assert.equal((settingsHeader.match(/data-action="close-settings"/g) || []).length, 1);
  assert.doesNotMatch(settingsHeader, /aria-label="Назад"/);
  assert.match(settingsHeader, /class="settings-header-mark"/);
  assert.match(css, /\.settings-header-leading,[\s\S]*?\.settings-header-mark \{ display: none; \}/);
  assert.match(css, /\.settings-shell > \.settings-dialog-header \{[^}]*position: relative;[^}]*top: auto;[^}]*display: flex;[^}]*justify-content: center;/);
  assert.match(css, /\.settings-dialog-header \.settings-header-leading \{[^}]*position: absolute;[^}]*left: 12px;[^}]*display: flex;/);
  assert.match(css, /\.settings-dialog-header \.settings-back,[\s\S]*?\.settings-dialog-header \.settings-header-mark \{[^}]*display: grid;[^}]*width: 44px;[^}]*height: 44px;/);
  assert.match(css, /\.settings-dialog-header \.settings-dialog-copy \{ width: 100%; text-align: center; pointer-events: none; \}/);
  assert.match(css, /\.settings-dialog-header \.settings-dialog-copy \.eyebrow \{ display: none; \}/);
  assert.match(css, /\.settings-dialog-header > button \{ position: absolute; right: 12px; top: 50%; transform: translateY\(-50%\); \}/);
  assert.match(css, /dialog:not\(\.media-viewer\):where\(:not\(\.is-app-fullscreen\)\) \.dialog-shell:not\(\.settings-shell\) > \.dialog-header \{[^}]*position: sticky;/);
  assert.doesNotMatch(css, /dialog:not\(\.media-viewer\) \.dialog-shell > \.dialog-header \{[^}]*position: sticky;/);
  assert.match(css, /@media \(max-width: 360px\) \{[\s\S]*?\.settings-dialog-header \.settings-header-mark \{ display: none; \}/);
  assert.match(css, /dialog\.peer-profile-dialog \{ overflow: hidden; \}/);
  assert.match(css, /\.peer-profile-dialog > \.peer-profile-shell \{[^}]*overflow-y: auto;[^}]*scrollbar-width: none;[^}]*scrollbar-gutter: auto;/);
  assert.match(css, /\.peer-profile-dialog > \.peer-profile-shell::\-webkit-scrollbar \{ display: none; \}/);
});

test('privacy opens a real security dialog and links to active sessions', () => {
  assert.match(html, /data-privacy-dialog aria-labelledby="privacy-title"/);
  assert.match(html, /class="privacy-status-list"[\s\S]*?Защита доступа[\s\S]*?Ключ устройства[\s\S]*?Шифрование переписки/);
  assert.match(settingsCommandsSource, /'privacy': \([^)]*\) => \{ openAppDialog\(privacyDialog\); \}/);
  assert.match(settingsCommandsSource, /'privacy-sessions': \([^)]*\) => \{ privacyDialog\.close\(\); void openSessions\(\); \}/);
});

test('theme changes keep the diagonal reveal without forcing viewport geometry', () => {
  const source = appearanceControls;
  assert.match(source, /document\.startViewTransition\(applyTheme\)/);
  assert.match(source, /activeThemeTransition\?\.skipTransition\?\.\(\)/);
  assert.match(source, /if \(transitionToken !== themeTransitionToken\) return;[\s\S]*?applyThemeAttributes\(nextTheme\)/);
  assert.doesNotMatch(source, /offsetWidth/);
  assert.match(css, /animation: theme-diagonal-reveal 460ms cubic-bezier\(\.22, \.7, \.18, 1\) both/);
  const transitionCss = css.slice(css.indexOf('@supports (view-transition-name: root)'), css.indexOf('@media (max-width: 820px)', css.indexOf('@supports (view-transition-name: root)')));
  assert.ok(transitionCss.length > 0);
  assert.doesNotMatch(transitionCss, /object-fit|width: 100%|height: 100%|inset: 0/);
});

test('choosing themes keeps the picker open for rapid comparisons', () => {
  const source = section("    'set-theme':", "    'set-message-color':", settingsCommandsSource);
  assert.match(source, /setTheme\(target\.dataset\.themeChoice \|\| target\.dataset\.mobileThemeChoice\)/);
  assert.doesNotMatch(source, /setThemePickerOpen\(false/);
  assert.doesNotMatch(source, /profilePopover\.hidden = true/);
});

test('sent and delivered unread receipts have one visual color', () => {
  assert.match(css, /\.message-receipt\[data-status="sent"\],\s*\.message-receipt\[data-status="delivered"\] \{ color: var\(--message-receipt-sent\); \}/);
  assert.doesNotMatch(css, /#dbe4ff|opacity: \.94/);
});

test('phone video taps alternate control visibility without changing playback', () => {
  const h = viewerHarness({ mobile: true });
  h.classes.add('video-controls-hidden');
  h.emit('pointermove', h.video, 400, 380, { pointerType: 'touch' });
  assert.equal(h.controlsShown(), 0);
  h.emit('click', h.video, 400, 380, { pointerType: 'touch' });
  assert.equal(h.controlsShown(), 1);
  assert.equal(h.classes.has('video-controls-hidden'), false);
  assert.equal(h.counts.played, 0);
  h.emit('click', h.video, 400, 380, { pointerType: 'touch' });
  assert.equal(h.controlsShown(), 1);
  assert.equal(h.classes.has('video-controls-hidden'), true);
  assert.equal(h.counts.played, 0);
  assert.match(viewerSource, /mediaViewer\.addEventListener\('pointermove', \(event\) => \{\s*\/\/[\s\S]*?if \(event\.pointerType === 'touch'\) return;/);
});

test('graphite is a complete persisted theme on desktop and mobile', () => {
  assert.match(appearanceControls, /const themeSequence = \['dark', 'graphite', 'cosmos', 'kda-firestar', 'aurora', 'aestryon', 'light'\]/);
  assert.match(appearanceControls, /graphite: tr\('Графит', 'Graphite'\)/);
  assert.match(appearanceControls, /\['cosmos', 'graphite', 'kda-firestar', 'aurora', 'aestryon'\]\.includes\(theme\)/);
  assert.match(html, /data-theme-choice="graphite"/);
  assert.match(html, /data-mobile-theme-choice="graphite"/);
  assert.match(css, /data-theme-variant="graphite"\] \{[\s\S]*?--bg: #090a0c;[\s\S]*?--surface-solid: #171a1f;/);
  for (const surface of ['app-shell', 'nav-rail', 'list-panel', 'chat-panel', 'message-area', 'composer-row', 'dialog-shell', 'auth-shell', 'profile-popover', 'chat-card-menu', 'header-menu', 'message-menu', 'media-picker']) {
    assert.match(css, new RegExp(`data-theme-variant="graphite"[^}]+\\.${surface}`));
  }
  assert.match(css, /mobile-theme-options > div \{ display: grid; grid-template-columns: minmax\(0, 1fr\)/);
});

test('message color setting updates every outgoing bubble and persists', () => {
  const values = ['auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite'];
  for (const value of values) assert.match(html, new RegExp(`data-message-color-choice="${value}"`));
  assert.match(html, /class="message-color-options" role="radiogroup" aria-label="Цвет моих сообщений"/);
  assert.match(appearanceControls, /localStorage\.getItem\('takt\.message-color'\)/);
  assert.match(appearanceControls, /localStorage\.setItem\('takt\.message-color', color\)/);
  assert.match(appearanceSync, /requestJson\('\/api\/preferences\/appearance', \{/);
  assert.match(clientStateSource, /syncAppearanceFromState\(nextState\.appearance\)/);
  assert.match(appearanceSync, /setTheme\(remoteTheme, \{ animate: false, persist: true, sync: false \}\)/);
  assert.match(appearanceSync, /setMessageColor\(remoteColor, \{ persist: true, sync: false \}\)/);
  assert.match(appearanceControls, /if \(normalized === 'auto'\) delete document\.documentElement\.dataset\.messageColor/);
  assert.match(settingsCommandsSource, /'set-message-color': \([^)]*\) => \{ setMessageColor\(target\.dataset\.messageColorChoice\)/);
  assert.match(css, /html\[data-theme\]\[data-message-color\] \.message-row\.outgoing:not\(\.is-failed, \.is-single-emoji, \.is-hero-sticker\) \.message-bubble/);
  for (const value of values.slice(1)) {
    assert.match(css, new RegExp(`html\\[data-message-color="${value}"\\] \\{[^}]*--chosen-message-accent:`));
  }
  assert.match(css, /html\[data-theme="light"\]\[data-message-color\] \{[^}]*--chosen-message-background:[^}]*--chosen-message-foreground:[^}]*--chosen-message-shadow:/);
  assert.match(css, /html\[data-theme="light"\]\[data-message-color\] \{[^}]*--chosen-message-foreground: var\(--text\);[^}]*--chosen-message-meta: var\(--muted\);[^}]*--chosen-message-link: var\(--primary\);/);
  assert.match(css, /html\[data-theme="dark"\]\[data-message-color\] \{[^}]*--chosen-message-background:[^}]*--chosen-message-foreground:[^}]*--chosen-message-shadow:/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="cosmos"\]\[data-message-color\] \{[^}]*--chosen-message-background:/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="graphite"\]\[data-message-color\] \{[^}]*--chosen-message-background:/);
  assert.match(css, /color: var\(--chosen-message-foreground\);[\s\S]*?box-shadow: var\(--chosen-message-shadow\);/);
  assert.match(css, /\.message-row\.outgoing:not\(\.is-failed\) \.message-link \{ color: var\(--chosen-message-link\);/);

  let choiceUpdates = 0;
  const choices = values.map((value) => ({
    dataset: { messageColorChoice: value },
    classList: { active: false, toggle(_name, active) { this.active = active; } },
    getAttribute(name) { return this[name]; },
    setAttribute(name, value) { this[name] = value; choiceUpdates++; },
  }));
  const writes = [];
  const context = {
    document: { documentElement: { dataset: {} } },
    window: {}, themeChoices: [], mobileThemeChoices: [], messageColorChoices: choices,
    localStorage: { setItem: (...args) => writes.push(args) },
    normalizeMessageColor: (value) => values.includes(value) ? value : 'auto',
  };
  context.applyMessageColorAttribute = (value) => {
    const normalized = context.normalizeMessageColor(value);
    if (normalized === 'auto') delete context.document.documentElement.dataset.messageColor;
    else context.document.documentElement.dataset.messageColor = normalized;
    return normalized;
  };
  vm.runInNewContext(appearanceControls + 'globalThis.setMessageColorForTest = window.TaktAppearanceControls(globalThis).setMessageColor;', context);
  context.setMessageColorForTest('violet', { sync: false });
  assert.equal(context.document.documentElement.dataset.messageColor, 'violet');
  assert.deepEqual([...writes[0]], ['takt.message-color', 'violet']);
  assert.equal(choices.find((choice) => choice.dataset.messageColorChoice === 'violet').classList.active, true);
  const initialUpdates = choiceUpdates;
  context.setMessageColorForTest('violet', { sync: false });
  assert.equal(choiceUpdates, initialUpdates, 'An unchanged scheme must not rewrite accessibility attributes');
  context.setMessageColorForTest('auto', { sync: false });
  assert.equal(context.document.documentElement.dataset.messageColor, undefined);
});

test('media favorites update in place without confirmation noise or closing the picker', () => {
  const favoriteMutation = section('  const toggleMediaFavorite = async', '  const loadGiphyResults = async', mediaPickerSource);
  const favoriteLoad = section('  const loadFavoriteMedia =', '  const renderFavoriteResults =', mediaPickerSource);
  const outsideClick = popoversSource;
  assert.doesNotMatch(favoriteMutation, /Убрано из избранного|Сохранено в избранное|Removed from favorites|Added to favorites/);
  assert.match(favoriteMutation, /if \(mediaTab === 'favorite' && mediaPicker && !mediaPicker\.hidden\) renderFavoriteResults\(\)/);
  assert.match(favoriteLoad, /new Set\(\[\.\.\.app\.querySelectorAll\('\[data-favorite-id\]'\)\]/);
  assert.match(favoriteLoad, /visibleFavoriteIds\.forEach\(syncFavoriteButtons\)/);
  assert.match(outsideClick, /const path = typeof event\.composedPath === 'function' \? event\.composedPath\(\) : \[\]/);
  assert.match(script, /\[mediaPicker, '\[data-media-picker\], \[data-action="emoji"\], \[data-action="media-picker"\]'/);
  assert.match(css, /\.media-picker-tabs \{ display: flex; flex: 0 0 auto;/);
  assert.match(css, /\.media-picker-tabs button \{[^}]*padding: 0 4px;[^}]*text-overflow: clip;/);
});

test('GIF favorite action appears on tile hover while remaining available on touch', () => {
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{[^}]*\.giphy-favorite \{[^}]*opacity: 0;[^}]*pointer-events: none;/s);
  assert.match(css, /\.giphy-tile:hover \.giphy-favorite,[\s\S]*\.giphy-tile:focus-within \.giphy-favorite \{[^}]*opacity: 1;[^}]*pointer-events: auto;/);
  assert.doesNotMatch(css, /@media \(hover: none\)[\s\S]{0,500}\.giphy-favorite\s*\{[^}]*opacity:\s*0/);
});

test('native settings report current site data and bounded media-cache use', async () => {
  const hint = { textContent: '' };
  const current = { textContent: '' };
  const context = vm.createContext({
    app: { dataset: { appShell: 'native' }, querySelector: (selector) => selector === '[data-cache-current]' ? current : hint },
    navigator: { storage: { estimate: async () => ({ usage: 20 * 1024 * 1024 }) } },
    window: { __TAURI__: { core: { invoke: async (command) => {
      assert.equal(command, 'native_cache_stats');
      return { diskBytes: 12 * 1024 * 1024, diskLimitBytes: 128 * 1024 * 1024 };
    } } } },
    tr: (ru) => ru,
    formatSize: (bytes) => `${bytes / 1024 / 1024} МБ`,
    getMediaPreviewBytes: () => 3 * 1024 * 1024,
  });
  vm.runInContext(`${cacheSettingsSource}
    globalThis.refreshCacheSettingsHint = window.TaktCacheSettings(globalThis).refreshCacheSettingsHint;`, context);
  await context.refreshCacheSettingsHint();
  assert.equal(current.textContent, '15 МБ');
  assert.match(hint.textContent, /Данные сайта сейчас: 20 МБ/);
  assert.match(hint.textContent, /Нативный медиакэш сейчас: 12 МБ/);
  assert.match(hint.textContent, /128 МБ на диске/);
  assert.match(hint.textContent, /Очистка сохраняет сообщения и черновики/);
});

test('sent GIF messages expose a hover favorite action without affecting other media', () => {
  const providerMedia = section('  const providerMedia = (message) => {', '  const retainMessageMedia =', messageMedia);
  const favoriteClick = section("    const favoriteButton = event.target.closest('.giphy-favorite[data-favorite-id]');", "    const mediaTrigger = event.target.closest('[data-open-media]');", interactionsSource);
  assert.match(providerMedia, /\(message\.media\.kind \|\| 'gif'\) === 'gif' && message\.media\.provider_id/);
  assert.match(providerMedia, /make\('button', 'message-gif-favorite giphy-favorite'\)/);
  assert.match(providerMedia, /favorite\.dataset\.favoriteId = String\(message\.media\.provider_id\)/);
  assert.match(providerMedia, /figure\.append\(open, favorite\)/);
  assert.match(favoriteClick, /favoriteItemFromControl\(favoriteButton\)/);
  assert.match(favoriteClick, /if \(item\) void toggleMediaFavorite\(item\);\s*return;/);
  assert.match(css, /\.message-gif-favorite \{[^}]*display: none;/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{[\s\S]*\.message-gif-favorite \{[^}]*display: grid;/);
  assert.match(css, /\.provider-media\.is-gif:hover > \.message-gif-favorite,[\s\S]*\.provider-media\.is-gif:focus-within > \.message-gif-favorite \{[^}]*opacity: 1;[^}]*pointer-events: auto;/);
});

test('video thumbnails capture a bounded frame and release the native preview player', () => {
  const listeners = {}, replacements = [], removed = [];
  const video = { src: '/video.mp4', style: {}, readyState: 2, videoWidth: 1920, videoHeight: 1080,
    duration: 10, isConnected: true, seeking: false,
    addEventListener: (name, callback) => { listeners[name] = callback; },
    replaceWith: (image) => replacements.push(image), pause() {}, load() {},
    removeAttribute: (name) => removed.push(name), closest: () => ({ classList: { remove() {} } }),
  };
  const canvas = { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,frame' };
  const context = { document: { createElement: (tag) => tag === 'canvas' ? canvas : {} }, window: { queueMicrotask } };
  vm.runInNewContext(`${mediaPreviews}; globalThis.prepare = window.TaktMediaPreviews({}).prepareVideoThumbnail;`, context);
  context.prepare(video);
  assert.equal(video.style.opacity, '0');
  listeners.loadedmetadata();
  assert.equal(video.currentTime, .4);
  listeners.seeked();
  assert.equal(canvas.width, 640); assert.equal(canvas.height, 360);
  assert.equal(replacements[0].src, 'data:image/jpeg;base64,frame');
  assert.deepEqual(removed, ['src']);
  listeners.loadeddata(); assert.equal(replacements.length, 1);
});

test('inline video actions live in an overlay menu and the player expands its message', () => {
  const playerSource = inlineSource;
  assert.match(playerSource, /const actionMenu = make\('details', 'message-video-menu'\)/);
  assert.match(playerSource, /player\.append\(ambient, frame, actionMenu, status, retry\)/);
  assert.doesNotMatch(playerSource, /video-player-brand|playerBrand/);
  assert.match(playerSource, /player\.classList\.add\('is-loading'\)/);
  assert.match(playerSource, /player\.classList\.toggle\('is-mobile-inline', mobileInlinePlayer\)/);
  assert.match(playerSource, /if \(mobileInlinePlayer\) enterAppFullscreen\(\)/);
  assert.match(playerSource, /if \(!mobileInlinePlayer\) player\.scrollIntoView/);
  assert.match(css, /\.message-video-ambient \{ position: absolute;/);
  assert.doesNotMatch(playerSource, /player\.append\(frame, actions/);
  assert.match(css, /message-bubble-stack:has\(\.has-youtube-player\) \{ width: 680px/);
  assert.match(css, /\.message-video-menu \{ position: absolute; top: 10px; right: 10px/);
  assert.match(css, /\.message-youtube-actions \{ position: absolute; top: 0; right: 46px; display: grid/);
  assert.match(css, /\.message-row\.has-media \.message-bubble-line > \.message-bubble-stack:has\(\.has-youtube-player\) \{[\s\S]*?inline-size: 100%/);
  assert.match(css, /\.message-row\.has-media \.message-bubble\.has-youtube-player \{ max-width: 100%; \}/);
  assert.match(playerSource, /fullscreen\.innerHTML = `\$\{iconMarkup\('expand'\)\}<span>/);
  assert.match(playerSource, /const previewRect = nativeVideo \? card\.getBoundingClientRect/);
  assert.match(playerSource, /player\.style\.setProperty\('--inline-player-width'/);
  assert.match(playerSource, /player\.style\.setProperty\('--inline-player-height'/);
  assert.match(playerSource, /const requiresMacVideoBlob = nativeVideo && packagedMac/);
  assert.match(playerSource, /if \(!requiresMacVideoBlob\) return streamNativeVideoSource\(sourceUrl\)/);
  assert.match(playerSource, /fetchMacVideoBlobSource\(sourceUrl, controller.signal\)/);
  assert.match(playerSource, /bubble\?\.classList\.toggle\('has-native-video-player', nativeVideo\)/);
  assert.match(playerSource, /const enterAppFullscreen = \(\) =>/);
  assert.match(playerSource, /player\.classList\.add\('is-app-fullscreen'\)/);
  assert.match(playerSource, /typeof frame\.webkitEnterFullscreen === 'function'/);
  assert.match(css, /\.message-youtube-player\.is-mobile-inline\.is-short:not\(\.has-preserved-size\) \{ height: clamp\(300px, 48dvh, 460px\)/);
  assert.match(css, /\.message-youtube-player\.is-mobile-inline\.has-preserved-size > :is\(video, iframe\) \{[\s\S]*?height: 100%;[\s\S]*?aspect-ratio: auto;/);
  assert.match(css, /\.message-youtube-player\.is-app-fullscreen \{[\s\S]*?position: fixed !important;[\s\S]*?height: 100dvh !important;/);
  assert.match(css, /\.message-bubble-line > \.message-bubble-stack:has\(\.has-native-video-player\) \{ width: min\(var\(--inline-player-width/);
  assert.doesNotMatch(css, /\.message-bubble\.has-youtube-player > \.message-quick-actions \{ display: none; \}/);
  assert.match(css, /@media \(hover: none\) \{[\s\S]*?\.message-quick-actions \{ display: none; \}/);
  assert.doesNotMatch(css, /\.message-bubble\.has-youtube-player \.message-video-menu \{ right: 50px; \}/);
});

test('phone attachment videos open the fullscreen viewer with compact playback controls', () => {
  const clickSource = section("    const mediaTrigger = event.target.closest('[data-open-media]');", "    const summarySource = event.target.closest('[data-summary-message-id]');", interactionsSource);
  assert.match(clickSource, /mediaKind === 'video'[\s\S]*?!mobileLayoutPreference\.matches/);
  assert.match(clickSource, /else openMediaViewer\(mediaTrigger\)/);
  assert.match(viewerSource, /if \(mediaViewerVideo\.paused\) viewerVideoPlayback\?\.play\(\)/);
  assert.match(viewerSource, /createViewerVideoControls\(\{/);
  assert.match(videoPlayback, /autohideTimer = window\.setTimeout/);
  assert.match(html, /data-viewer-video-speed/);
  assert.match(html, /data-viewer-video-download/);
  assert.match(css, /\.media-viewer\.is-video-viewer \.media-viewer-shell \{[\s\S]*?grid-template: minmax\(0, 1fr\) \/ minmax\(0, 1fr\)/);
  assert.match(gallerySource, /const poster = kind === 'video' \? trigger\.querySelector\('img\.video-thumbnail'\)/);
  assert.match(gallerySource, /posterUrl: poster\?\.currentSrc \|\| poster\?\.src/);
  assert.match(viewerSource, /mediaViewerVideo\.poster = item\.posterUrl \|\| ''/);
  assert.match(viewerSource, /mediaViewerVideo\.hidden = !isVideo;\s*mediaViewerVideoControls\.hidden = true;\s*mediaViewerVideoPlay\.hidden = true;/);
  assert.match(viewerSource, /if \(isVideo\) \{\s*mediaViewerVideo\.hidden = false;\s*mediaViewerImage\.hidden = true;\s*mediaViewerVideoControls\.hidden = false;/);
  assert.match(css, /\.media-viewer\.is-video-viewer\[open\] > \.media-viewer-shell \{ animation: none; \}/);
  assert.match(css, /\.media-viewer\.video-controls-hidden \.media-viewer-video-controls \{ opacity: 0; pointer-events: none;/);
  assert.match(html, /data-action="viewer-toggle-play" data-viewer-video-play[\s\S]*?data-viewer-center-play-icon/);
  assert.match(videoPlayback, /centerIcon\.setAttribute\('href', playbackIcon\)/);
  assert.match(videoPlayback, /centerButton\.classList\.toggle\('shows-play', paused\)/);
  assert.match(css, /\.media-viewer-video-play \{[^}]*border: 2px solid rgba\(255,255,255,\.7\);[^}]*background: rgba\(5,9,16,\.32\);/);
  assert.doesNotMatch(html, /class="(?:media|video)-viewer-brand"|class="video-player-brand"/);
});

test('Android back exits the in-app video fullscreen surface first', () => {
  const source = keyboardSource;
  assert.match(source, /if \(closeInlineVideoFullscreen\(\)\) return true;/);
});

test('the interface polish package keeps status and controls attached to their surfaces', () => {
  assert.match(html, /<dialog data-settings-dialog aria-labelledby="settings-title">/);
  assert.match(html, /class="profile-popover profile-popover-compact"/);
  assert.match(html, /data-action="settings"[^>]*>[\s\S]*?Все настройки/);
  assert.match(settingsCommandsSource, /'settings': \([^)]*\) => \{[\s\S]*?closeFloatingMenus\(\); openAppDialog\(settingsDialog\);\s*\}/);
  assert.match(localizationSource, /\['Мой профиль', 'My profile'\], \['Все настройки', 'All settings'\]/);
  assert.match(css, /\.settings-shell \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(html, /class="profile-popover-close"[^>]*data-action="close-profile-popover"/);
  assert.match(html, /class="settings-section-label">Аккаунт</);
  assert.match(settingsCommandsSource, /'close-profile-popover': \([^)]*\) => \{ profilePopover\.hidden = true/);
  assert.match(css, /\.message-quick-actions \{ position: absolute; z-index: 4; left: calc\(100% \+ 6px\); top: 50%;/);
  assert.match(css, /\.connection-notice \{ position: relative;[^}]*width: 100%;/);
  assert.doesNotMatch(css, /\.connection-notice\.is-compact/);
  assert.match(css, /\.message-video-menu\[open\] \.message-youtube-actions \{[\s\S]*?grid-template-columns: repeat\(2/);
  assert.match(css, /@media \(min-width: 600px\) and \(max-height: 520px\) \{[\s\S]*?grid-template-columns: minmax\(200px/);
});

test('phone chat list removes redundant headings and uses compact conversation rows', () => {
  assert.match(css, /\.list-header\[data-list-view="chats"\] > \.list-header-copy \{ display: none; \}/);
  assert.match(css, /\.list-header:is\(\[data-list-view="chats"\], \[data-list-view="spaces"\]\) ~ \.inbox-list \.view-card \{[\s\S]*?min-height: 64px;[\s\S]*?padding: 8px 9px;/);
  assert.match(css, /\.list-header:is\(\[data-list-view="chats"\], \[data-list-view="spaces"\]\) ~ \.inbox-list \.view-card \.avatar \{ width: 38px; height: 38px; \}/);
});

test('conversation date dividers fit their text without measuring the history', () => {
  const dateSource = readFileSync(new URL('../static/js/conversation-dates.js', import.meta.url), 'utf8');
  assert.match(html, /class="date-scroll-indicator" data-date-scroll-indicator hidden aria-hidden="true"/);
  assert.match(css, /\.date-divider, \.date-scroll-indicator \{[^}]*inline-size: max-content;[^}]*max-inline-size: calc\(100% - 32px\);[^}]*padding: 4px 13px;/);
  assert.doesNotMatch(dateSource, /measureText|scrollWidth|--date-divider-inline-size/);
  assert.match(dateSource, /const syncConversationDateIndicator = \(\) => \{[\s\S]*?dateScrollIndicator\.textContent = activeDivider\.textContent;[\s\S]*?dateScrollIndicator\.hidden = false;/);
  assert.match(historyControlsSource, /messageArea\.addEventListener\('scroll',[\s\S]*?syncConversationDateIndicator\(\);[\s\S]*?dateScrollIndicator\.hidden = true;[\s\S]*?\}, 650\);/);
});

test('responsive audit fixes keep tablet chrome clear and mobile controls usable', () => {
  assert.match(css, /@media \(max-width: 820px\), \(pointer: coarse\) and \(max-height: 520px\) \{[\s\S]*?\.messenger-app\.chat-open \.nav-rail \{ visibility: hidden; opacity: 0; pointer-events: none; \}/);
  assert.match(css, /@media \(max-width: 520px\), \(pointer: coarse\) and \(max-height: 520px\) \{[\s\S]*?\.auth-language-toggle \{ min-height: 44px; \}[\s\S]*?\.view-card-menu-button \{ width: 40px; height: 40px; right: 2px; \}[\s\S]*?\.message-quick-actions \{ display: none; \}/);
  assert.match(css, /\.auth-tabs button \{ min-height: 44px;/);
  assert.match(css, /\.mobile-back \{ flex: 0 0 44px; margin-right: 6px; \}[\s\S]*?\.chat-profile-trigger \{ min-height: 44px; \}[\s\S]*?\.message-author-avatar, \.message-author-spacer \{ width: 42px; height: 42px; \}[\s\S]*?button\.message-author \{ min-height: 40px;/);
  assert.match(css, /\.search-field \{ min-height: 52px; padding-block: 4px; \}[\s\S]*?\.search-hints button \{ min-height: 40px; \}[\s\S]*?\.quiet-hours input, \.chat-notification-settings select \{ height: 44px; \}/);
  assert.match(css, /@media \(min-width: 600px\) and \(max-height: 520px\) \{[\s\S]*?\.auth-shell \{[\s\S]*?padding: 14px 20px;[\s\S]*?align-content: start;[\s\S]*?\.auth-shell \.form-field \{ gap: 4px; margin-top: 8px; \}[\s\S]*?\.auth-language-toggle \{ top: 14px; right: auto; left: 20px; \}[\s\S]*?\.auth-hint \{ display: none; \}/);
  assert.match(css, /\.settings-shell \.message-color-options button \{ flex: 0 0 44px; width: 44px; height: 44px; aspect-ratio: auto; \}/);
  assert.match(css, /\.settings-shell \.mobile-theme-options button \{[^}]*min-height: 48px;[^}]*border-radius: 11px;/);
  assert.match(css, /dialog:focus \{ outline: none; \}/);
  assert.match(appDialogsSource, /globalThis\.requestAnimationFrame\?\.\(\(\) => \{/);
  assert.match(appDialogsSource, /document\.activeElement !== dialog && dialog\.contains\(document\.activeElement\)/);
});

test('authentication mode and compact close controls keep their visible meaning', () => {
  const authSource = workflowSection(clientSessionSource, "  const setAuthMode =", "  const establishFrontendSession =");
  assert.match(authSource, /mode === 'register' \? tr\('Создать аккаунт', 'Create account'\)/);
  assert.match(authSource, /authForm\.scrollTop = 0/);
  assert.match(html, /data-action="cancel-reply" aria-label="Отменить ответ"><svg class="ui-icon"><use href="#icon-close"\/>/);
  assert.match(html, /data-action="close-native-update" aria-label="Закрыть"><svg class="ui-icon"><use href="#icon-close"\/>/);
  assert.doesNotMatch(html, /data-action="(?:cancel-reply|close-native-update)"[^>]*>×<\/button>/);
});

test('a shorter refreshed history never leaves the visible conversation window empty', () => {
  const context = vm.createContext({ conversationRenderChunkSize: 18 });
  context.window = {};
  vm.runInContext(windowSource, context);
  context.normalize = context.window.TaktConversationWindow({conversationRenderChunkSize: 18}).normalizeConversationWindowStart;
  assert.equal(context.normalize(120, 80), 62);
  assert.equal(context.normalize(80, 80), 62);
  assert.equal(context.normalize(45, 80), 45);
  assert.equal(context.normalize(undefined, 80), 62);
  assert.equal(context.normalize(0, 0), 0);
  const render = renderSource;
  assert.match(render, /windowStart = normalizeConversationWindowStart\(windowStart, combinedMessages\.length\)/);
  assert.match(render, /Math\.max\(conversationRenderChunkSize,/);
  assert.match(render, /remaining < minLiveRows/);
});

test('message backgrounds stay translucent in every theme and selected color', () => {
  assert.match(css, /\.message-bubble \{[^}]*background: rgba\(255,255,255,\.78\)/);
  assert.match(css, /\.outgoing \.message-bubble \{[^}]*background: rgba\(233,240,255,\.78\)/);
  assert.match(css, /html\[data-theme="dark"\] \.message-bubble \{ background: rgba\(24,35,56,\.78\); \}/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="cosmos"\] \.message-bubble \{ background: rgba\(31,25,51,\.72\); \}/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="graphite"\] \.message-bubble \{ background: rgba\(26,29,34,\.78\); \}/);
  for (const theme of ['light', 'dark']) {
    assert.match(css, new RegExp(`html\\[data-theme="${theme}"\\]\\[data-message-color\\] \\{[^}]*--chosen-message-background:[^}]*transparent`));
  }
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="cosmos"\]\[data-message-color\] \{[^}]*--chosen-message-background:[^}]*transparent/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="graphite"\]\[data-message-color\] \{[^}]*--chosen-message-background:[^}]*transparent/);
  assert.match(css, /\.message-row\.is-failed \.message-bubble \{[^}]*background: rgba\(255,242,244,\.88\)/);
  assert.match(css, /html \.message-row\.is-single-emoji:not\(\.is-editing\):not\(\.is-failed\) \.message-bubble \{ background:transparent;/);
});

test('sent quotes are fully visible and composer expansion retains the jump action', () => {
  const longText = `${'Длинное сообщение с подробностями. '.repeat(9)}\nПоследняя строка.`;
  const strong = { textContent: '' };
  const small = { textContent: '', replaceChildren() { this.textContent = ''; } };
  const expand = { hidden: true, textContent: '', attrs: {}, setAttribute(key, value) { this.attrs[key] = value; } };
  const preview = { hidden: true, replaceChildren() {} };
  const classes = new Set();
  const replying = {
    hidden: true,
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name),
      toggle(name) { if (classes.has(name)) { classes.delete(name); return false; } classes.add(name); return true; } },
    querySelector(selector) { return ({ strong, small, '[data-replying-media]': preview,
      '[data-action="toggle-reply-preview"]': expand })[selector]; },
  };
  const context = vm.createContext({ replying, replyTarget: null, compactMediaPreview: () => null,
    appendHotsText: (node, text) => { node.textContent += text; }, syncComposerState() {},
    serverState: { chats: [{ id: 7 }] }, activeChatId: 7,
    tr: (ru) => ru, messageInput: { focus() {} }, scheduleDraftSave() {} });
  context.window = {};
  vm.runInContext(`${messagePreviewsSource}
    const { compactMessagePreviewText, quoteNeedsExpansion } = window.TaktMessagePreviews(globalThis);
    ${composerReplySource}
    globalThis.reply = window.TaktComposerReply({
      ...globalThis, compactMessagePreviewText, quoteNeedsExpansion, getState: () => serverState,
      getChatId: () => activeChatId, setReplyTarget: (reply) => { replyTarget = reply; },
    });`, context);
  context.reply.showReplyTarget({ id: 19, body: longText, sender: 'Собеседник' }, false);
  assert.equal(small.textContent, longText);
  assert.equal(expand.hidden, false);
  assert.equal(expand.attrs['aria-expanded'], 'false');
  assert.match(html, /data-action="toggle-reply-preview" aria-expanded="false" hidden/);
  assert.match(css, /\.replying\.is-expanded small \{[^}]*max-height: min\(180px, 28vh\);[^}]*overflow: auto;/);
  assert.doesNotMatch(script, /message-quote-full|toggle-message-quote/);
  assert.match(css, /\.message-quote-copy > span \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere/);
  assert.match(rowModuleSource, /quote\.dataset\.action = 'jump-reply'/);

  context.reply.toggleReplyPreview(expand);
  assert.equal(expand.attrs['aria-expanded'], 'true');
  assert.ok(classes.has('is-expanded'));

});

test('phone Cosmos uses one shared portrait photograph behind both transparent panels', () => {
  assert.match(css, /@media \(max-width: 820px\), \(pointer: coarse\) and \(max-height: 520px\) \{[\s\S]*?data-theme-variant="cosmos"\] \.cosmos-panorama \{ display: none; \}/);
  assert.match(css, /\.cosmos-parallax \{[^}]*url\('\.\.\/images\/cosmos-mobile-nebula\.png'\) center \/ cover no-repeat/);
  assert.match(css, /data-theme-variant="cosmos"\] :is\(\.chat-panel, \.message-area\) \{ background: transparent;/);
  assert.match(css, /data-theme-variant="cosmos"\] \.cosmos-starfield \{ opacity: \.32; \}/);
  assert.match(appearanceControls, /if \(!mobileLayoutPreference\.matches\) void loadCosmosPanorama\(\)/);
});

test('private app downloads exchange a URL fragment for a no-store session', () => {
  assert.match(downloadsHtml, /name="robots" content="noindex,nofollow,noarchive"/);
  assert.match(downloadsHtml, /data-download-list hidden/);
  assert.match(downloadsScript, /location\.hash\.slice\(1\)/);
  assert.match(downloadsScript, /history\.replaceState\(null, '', location\.pathname\)/);
  assert.match(downloadsScript, /fetch\('\/api\/downloads\/session'/);
  assert.match(downloadsScript, /credentials: 'same-origin', cache: 'no-store'/);
  assert.doesNotMatch(downloadsScript, /innerHTML/);
});

test('composer previews cluster without figure margins and albums form a compact mosaic', () => {
  assert.match(css, /\.composer-attachments \{[^}]*justify-content: flex-start;[^}]*gap: 6px;/);
  assert.match(css, /\.composer-attachment \{[^}]*margin: 0;/);
  assert.match(css, /\.message-media-album \{[^}]*gap: 2px;/);
  assert.match(css, /\.message-row\.has-media \.message-bubble\.has-media-album \{ --media-inset: 3px; padding-bottom: 5px; \}/);
  assert.match(messageMedia, /media-count-\$\{message\.attachments\.length\}/);
  assert.match(rowModuleSource, /attachment\.matches\?\.\('\.message-media-album'\)\) bubble\.classList\.add\('has-media-album'\)/);
  assert.match(uploadSource, /body: messageContext\.body \|\|/);
  assert.match(uploadSource, /reply: messageContext\.reply \|\| null/);
  assert.match(uploadSource, /`Медиа · \$\{attachments\.length\}`/);
  assert.match(messagePreviewsSource, /const isGeneratedAlbumBody = \(message, body\) => \{/);
  assert.match(messagePreviewsSource, /return \/\^\(\?:Медиа\|Media\)\(\?: · \\d\+\)\?\$\/\.test\(normalized\)/);
  assert.match(rowModuleSource, /isGeneratedAlbumBody\(message, visibleBody\)/);
  assert.doesNotMatch(script, /visibleBody === tr\('Медиа', 'Media'\)/);
  assert.doesNotMatch(css, /chat-open \.list-panel \{[^}]*transition-delay/);
});

test('all uploads share a practical 100 MB per-file limit', () => {
  assert.match(uploadSource, /const uploadLimit = 100 \* 1024 \* 1024/);
  assert.match(attachmentsSource, /return file\.size > 100 \* 1024 \* 1024/);
  assert.match(uploadSource, /Файл больше 100 МБ/);
  assert.match(html, /До 100 МБ на файл/);
});

test('message reactions sit below regular bubbles while a standalone emoji keeps its upper corner', () => {
  const rowSource = rowModuleSource;
  assert.match(rowSource, /footer\.append\(reactions\)/);
  assert.match(rowSource, /footer\.prepend\(nextReactions\)/);
  assert.match(rowSource, /bubble\.insertBefore\(meta, bubble\.querySelector\('\.message-quick-actions'\)\)/);
  // Narrow-photo wrapping and wide-photo alignment are exercised with actual
  // browser geometry by audit-media-albums; do not require the broken grid.
  assert.match(css, /\.message-footer \{[^}]*order: -1;[^}]*contain: inline-size;/);
  assert.match(css, /\.message-row:not\(\.is-single-emoji\) \.message-footer \{[^}]*order: 1;/);
  assert.match(css, /\.message-reactions \{[^}]*padding: 0;/);
  assert.match(css, /\.message-reaction \{[^}]*min-height: 30px;[^}]*border-radius: 999px;/);
  assert.doesNotMatch(css, /\.message-reactions \{[^}]*padding: 4px 8px 8px;/);
});

test('message actions appear after an optimistic send settles and menus stay inside the viewport', () => {
  const rowSource = rowModuleSource;
  assert.match(rowSource, /const available = !message\.pending && !message\.failed && !message\.deleted/);
  assert.match(rowSource, /syncMessageQuickActions\(bubble, message\)/);
  assert.match(rowSource, /bubble\.append\(actions\)/);
  assert.match(menusSource, /const height = Math\.min\(headerMenu\.offsetHeight \|\| menuRect\.height \|\| 280, window\.innerHeight - 16\)/);
  assert.match(css, /\.header-menu, \.message-menu \{[^}]*max-height: calc\(100dvh - 16px\);[^}]*overflow-y: auto/);
});

test('update notice lives outside the scrolling chat list with an accessible refresh button', () => {
  const listPanel = html.match(/<section class="list-panel"[\s\S]*?<\/section>/)?.[0];
  assert.ok(listPanel);
  assert.match(listPanel, /data-mobile-update-slot/);
  assert.match(html, /class="rail-bottom">\s*<div class="update-banner" data-update-banner hidden/);
  assert.match(html, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(html, /<button[^>]+data-action="reload-app"[^>]*title="Доступно обновление"[^>]*>[\s\S]*?<\/button>/);
  assert.doesNotMatch(html, /data-update-indicator/);
  assert.match(css, /\.update-banner \{ position: static; flex: 0 0 auto;[^}]*padding: 0/);
  assert.match(css, /\.update-banner\[hidden\] \{ display: none/);
  assert.match(css, /\.update-banner button \{[^}]*min-height: 44px/);
  assert.match(css, /\.list-panel \{ padding-bottom: calc\(72px \+ env\(safe-area-inset-bottom\)\)/);
  assert.doesNotMatch(script, /list\.addEventListener\(['"](?:wheel|touchmove)/);
  assert.match(css, /\[data-mobile-update-slot\] \{ display: contents;/);
  assert.doesNotMatch(css, /\[data-mobile-update-slot\][^{]*\{[^}]*--takt-navigation-height/);
  const chatPanel = html.slice(html.indexOf('<main class="chat-panel'), html.indexOf('</main>'));
  assert.doesNotMatch(chatPanel, /data-update-banner/);
  assert.doesNotMatch(css, /update-banner-chat/);
});

test('the update remains a single accessible action styled for light and dark themes', () => {
  const banners = [...html.matchAll(/<div class="update-banner[^\"]*"[^>]*>[\s\S]*?<\/div>/g)].map(([markup]) => markup);
  assert.equal(banners.length, 1);
  for (const banner of banners) {
    assert.match(banner, /aria-label="Доступно обновление — обновить страницу"/);
    assert.match(banner, /<svg[^>]*aria-hidden="true"[^>]*><use href="#icon-download"\/>/);
    assert.equal(banner.replace(/<[^>]+>/g, '').trim(), '');
    assert.doesNotMatch(banner, /<strong>|update-banner-copy/);
  }
  assert.match(css, /--update-accent: #176d57/);
  assert.match(css, /html\[data-theme="dark"\] \.update-banner \{ --update-accent: #9aefd0/);
  assert.match(css, /\.update-banner button::before \{[^}]*inset: 4px/);
  assert.match(css, /\.update-banner button:focus-visible \{ outline: 2px solid var\(--update-accent\)/);
  assert.doesNotMatch(css, /has-update|update-ready-frame|update-banner-copy/);
  assert.doesNotMatch(script, /classList\.add\('has-update'\)/);
});

test('native update actions follow download, verification, permission and install states', () => {
  const context = vm.createContext({ tr: (ru, en) => en });
  vm.runInContext(`${section('  const nativeUpdatePresentation =', '  const syncNativeUpdateUI =', updaterSource)}
    globalThis.present = nativeUpdatePresentation;`, context);
  context.packagedDesktop = false;
  const state = { installed_version: '0.8.4', version: '0.8.5' };
  const available = context.present({ ...state, status: 'available' });
  assert.equal(available.action, 'download');
  assert.equal(available.busy, false);
  for (const status of ['checking', 'downloading', 'verifying', 'installing']) {
    assert.equal(context.present({ ...state, status }).busy, true);
  }
  for (const status of ['ready', 'permission']) {
    assert.equal(context.present({ ...state, status }).action, 'install');
  }
  for (const error of ['cancelled', 'interrupted']) {
    const retry=context.present({...state,status:'ready',error,apk_ready:true});
    assert.equal(retry.action,'install');assert.equal(retry.busy,false);
    assert.match(retry.message,/no new download/);
    assert.equal(retry.label,'Retry installation');
  }
  assert.equal(context.present({ ...state, status: 'current' }).offered, false);
  assert.equal(context.present({ ...state, status: 'error', error: 'invalid' }).action, 'download');
  assert.equal(context.present({ ...state, status: 'error', error: 'auth' }).action, 'check');
  for (const error of ['storage', 'network']) {
    assert.equal(context.present({ ...state, status: 'error', error, apk_ready: true }).action, 'install');
    assert.equal(context.present({ ...state, status: 'error', error, apk_ready: false }).action, 'download');
  }
  assert.equal(context.present({ ...state, status: 'error', error: 'blocked', apk_ready: true }).action, 'install');
  assert.equal(context.present({ ...state, status: 'error', error: 'incompatible', apk_ready: true }).action, 'check');
  assert.match(context.present({ ...state, status: 'downloading', progress: 1000 }).message, /100%/);
});

test('native updates preserve the bottom button without automatically opening a dialog', () => {
  const button = {dataset:{}, setAttribute() {}}, banner = {hidden:true, querySelector:()=>button};
  const context = vm.createContext({tr:ru=>ru, state:{status:'available',version:'0.8.27',installed_version:'0.8.26'},
    nativeUpdateSettings:{}, nativeUpdateVersion:{}, nativeUpdateStatus:{}, nativeUpdateApply:{dataset:{}}, nativeUpdateProgress:{removeAttribute(){}},
    updateBanners:[banner], webUpdateAvailable:false,
    openNativeUpdate:()=>{throw Error('Must wait for a click');}, queueMicrotask:()=>{throw Error('Must not schedule a dialog');}});
  vm.runInContext(`const packagedDesktop=true; const nativeUpdateState=()=>state;
    ${section('  const nativeUpdatePresentation =', '  const checkNativeAppUpdate =', updaterSource)}
    globalThis.refresh=syncNativeUpdateUI;`, context);
  context.refresh();
  assert.equal(banner.hidden,false); assert.equal(button.dataset.action,'native-update');
  for (const status of ['downloading','verifying','installing']) {
    context.state.status=status;context.refresh();assert.equal(banner.hidden,true);
  }
  context.state.status='ready';context.refresh();
  assert.equal(banner.hidden,false);assert.equal(button.dataset.action,'apply-native-update');
  context.state={status:'current',version:'',installed_version:'0.8.26'};context.refresh();assert.equal(banner.hidden,true);
  context.webUpdateAvailable=true;context.refresh();assert.equal(banner.hidden,false);assert.equal(button.dataset.action,'reload-app');
});

test('photo spoilers use a strong image blur without animated decorative backgrounds', () => {
  assert.match(css, /\.message-media\.is-spoiler \.message-media-open\s*\{[^}]*filter:\s*blur\(32px\)/);
  assert.match(section('  const applyMediaSpoiler =', '  const appendMediaRetry =', messageMedia), /make\('span', 'media-spoiler-label'\)/);
  assert.match(css, /\.media-spoiler-label \{[^}]*background:#110d1c78;[^}]*opacity:\.8;/);
  assert.doesNotMatch(css, /@keyframes spoiler-(?:drift|sheen)/);
  const spoiler = section('  const applyMediaSpoiler =', '  const appendMediaRetry =', messageMedia);
  assert.match(spoiler, /open\.disabled = true/);
  assert.match(spoiler, /open\.disabled = false/);
  assert.match(spoiler, /cover\.setAttribute\('aria-label'/);
  assert.match(spoiler, /revealedSpoilers\.add/);
});

test('native updater uses a narrow provider and verifies APKs before installation', () => {
  const root = '../src-tauri/gen/android/app/src/main/';
  const bridge = readFileSync(new URL(root + 'java/chat/meguneri/takt/AppUpdateBridge.kt', import.meta.url), 'utf8');
  const paths = readFileSync(new URL(root + 'res/xml/update_file_paths.xml', import.meta.url), 'utf8');
  assert.match(paths, /path="app-updates\/"/);
  assert.doesNotMatch(paths, /path="\."|external-path|root-path/);
  assert.match(bridge, /instanceFollowRedirects = false/);
  assert.match(bridge, /verify\(partial, update\)/);
  assert.match(bridge, /verify\(apk, update\)/);
  assert.match(bridge, /AppUpdatePolicy\.canInstall/);
  assert.match(bridge, /Intent\.FLAG_GRANT_READ_URI_PERMISSION/);
  assert.match(bridge, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  const install = bridge.slice(bridge.indexOf('  private fun showInstaller()'), bridge.indexOf('  fun onResume()'));
  // A generic file viewer can resolve to a browser/APK manager on an OEM
  // device. Self-updates must request installation of the verified local URI.
  assert.match(install, /Intent\(Intent\.ACTION_INSTALL_PACKAGE\)\.setDataAndType\(uri, "application\/vnd\.android\.package-archive"\)/);
  assert.doesNotMatch(install, /Intent\.ACTION_VIEW|https?:\/\//);
  assert.match(install, /FileProvider\.getUriForFile/);
  assert.match(install, /putExtra\(Intent\.EXTRA_RETURN_RESULT, true\)/);
  assert.match(install, /clipData = ClipData\.newRawUri/);
  assert.match(install, /verify\(apk, update\)[\s\S]*installer\.prefersCompatibility\(update\.code\)/);
  const installer = readFileSync(new URL(root + 'java/chat/meguneri/takt/AppUpdateInstaller.kt', import.meta.url), 'utf8');
  const manifest = readFileSync(new URL(root + 'AndroidManifest.xml', import.meta.url), 'utf8');
  assert.match(install, /verify\(apk, update\)[\s\S]*installer\.start\(apk, update\.version, update\.code\)/);
  assert.match(installer, /setAppPackageName\(context\.packageName\)/);
  assert.match(installer, /if \(Build\.VERSION\.SDK_INT >= 31\) setRequireUserAction\(PackageInstaller\.SessionParams\.USER_ACTION_NOT_REQUIRED\)/);
  assert.match(manifest, /<uses-permission android:name="android\.permission\.UPDATE_PACKAGES_WITHOUT_USER_ACTION"\s*\/>/);
  assert.doesNotMatch(manifest, /android:name="android\.permission\.INSTALL_PACKAGES"/);
  assert.match(installer, /PackageInstaller\.STATUS_PENDING_USER_ACTION/);
  assert.match(manifest, /receiver android:name="\.AppUpdateInstallReceiver" android:exported="false"/);
  assert.match(installer, /Intent\(context, AppUpdateInstallReceiver::class\.java\)/);
  assert.match(installer, /AppUpdatePolicy\.validSessionCallback/);
  assert.match(installer, /session\.fsync\(output\)/);
  assert.match(bridge, /"takt\.app-update\.permission", activity/);
  assert.match(bridge, /"takt\.app-update\.install", activity/);
  assert.doesNotMatch(bridge, /activity\.registerForActivityResult/);
  const returned = installer.slice(installer.indexOf('  fun promptReturned()'), installer.indexOf('  fun promptFailed()'));
  assert.doesNotMatch(returned, /abandonRecorded\(|setStatus\("ready"/);
  assert.match(updaterSource, /window\.addEventListener\('takt-native-update', syncNativeUpdateUI\)/);
});

function updateHarness(clientRelease = 'current', appShell = 'browser') {
  const banners = [{ hidden: true }, { hidden: true }];
  const timers = new Map();
  const listeners = new Map();
  const requests = [];
  let timerId = 0;
  let response = { release: 'current' };
  let ok = true;
  let fetchOverride;
  const document = {
    hidden: false,
    documentElement: { dataset: { appShell } },
    addEventListener: (event, callback) => listeners.set(event, callback),
  };
  const context = vm.createContext({
    clientRelease,
    AbortController, document,
    app: { querySelector: () => ({}), querySelectorAll: () => banners },
    window: {
      clearTimeout: (id) => timers.delete(id),
      setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
      addEventListener: (event, callback) => listeners.set(event, callback),
    },
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      if (fetchOverride) return fetchOverride(url, options);
      if (response instanceof Error) throw response;
      return { ok, json: async () => response };
    },
  });
  vm.runInContext(`${updaterSource}
    const { checkForUpdate, bindUpdateEvents } = window.TaktAppUpdateUI({ app, clientRelease, getCurrentUser: () => null });
    bindUpdateEvents();
    globalThis.check = checkForUpdate;`, context);
  return {
    check: context.check, banners, timers, requests, document,
    respond: (data, success = true) => { response = data; ok = success; },
    useFetch: (implementation) => { fetchOverride = implementation; },
    emit: (event) => listeners.get(event)(),
    settle: () => new Promise(setImmediate),
  };
}

test('packaged macOS UI ignores unrelated web releases instead of offering a restart loop', async () => {
  const h = updateHarness('0.8.19', 'native');
  h.respond({ release: '2026-09-07T08:00:00.000Z' });
  await h.check();
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 0);
  assert.ok(h.banners.every((banner) => banner.hidden));
});

test('version checks reveal both notices only for a new release and retry network errors', async () => {
  const h = updateHarness();
  for (const response of [{ release: 'current' }, new Error('offline'), {}, { release: 123 }]) {
    h.respond(response);
    await h.check();
    assert.ok(h.banners.every((banner) => banner.hidden));
    assert.deepEqual([...h.timers.values()].map((timer) => timer.delay), [45000]);
  }
  h.respond({ release: 'new' }, false);
  await h.check();
  assert.ok(h.banners.every((banner) => banner.hidden));
  h.respond({ release: 'new' });
  await h.check();
  assert.ok(h.banners.every((banner) => !banner.hidden));
  h.respond(new Error('offline'));
  await h.check();
  assert.ok(h.banners.every((banner) => !banner.hidden), 'A network failure must not erase a known update');
  h.respond({ release: 'current' });
  await h.check();
  assert.ok(h.banners.every((banner) => banner.hidden), 'A rollback to the loaded build clears both notices');
  h.respond({ release: 'later' });
  await h.check();
  assert.ok(h.banners.every((banner) => !banner.hidden), 'Another release shows both notices again');
  assert.ok(h.requests.every((request) => request.cache === 'no-store' && request.credentials === 'same-origin'));
});

test('legacy version checks trust only the explicit anonymous shell and reuse the check timeout', async () => {
  const headers = {'X-Takt-Offline-Shell':'release-2', 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'public, no-cache'};
  const h = updateHarness();
  for (const status of [404,405]) {
    h.useFetch((url)=>url.startsWith('/api/') ? {status} : new Response(null,{headers}));
    await h.check();
    assert.ok(h.banners.every(banner=>!banner.hidden));
    const [version,shell] = h.requests.slice(-2);
    assert.equal(shell.url,'/?source=offline-shell');
    assert.equal(shell.method,'HEAD');
    assert.equal(shell.credentials,'omit');
    assert.equal(shell.cache,'no-store');
    assert.equal(shell.redirect,'error');
    assert.equal(shell.signal,version.signal);
  }
  for (const override of [{'Content-Type':'application/json'}, {'Cache-Control':'private'}, {'X-Takt-Offline-Shell':''}]) {
    h.useFetch(url=>url.startsWith('/api/') ? {status:404} : new Response(null,{
      headers:{...headers,'X-Takt-Offline-Shell':'current',...override},
    }));
    await h.check();
    assert.ok(h.banners.every(banner=>!banner.hidden),'unverified shell must not dismiss an update');
  }
  h.useFetch(()=>({status:503}));
  const before = h.requests.length;
  await h.check();
  assert.equal(h.requests.length,before+1);
});

test('returning to the app or reconnecting checks for updates without parallel requests', async () => {
  const h = updateHarness();
  h.document.hidden = true;
  h.emit('visibilitychange');
  assert.equal(h.requests.length, 0);
  h.document.hidden = false;
  for (const event of ['visibilitychange', 'focus', 'pageshow', 'online']) {
    const previous = h.requests.length;
    h.emit(event);
    h.emit('focus'); // A single foreground transition often fires multiple events.
    assert.equal(h.requests.length, previous + 1);
    await h.settle();
    assert.deepEqual([...h.timers.values()].map((timer) => timer.delay), [45000]);
  }
  h.respond({ release: 'new' });
  h.emit('focus');
  await h.settle();
  assert.ok(h.banners.every((banner) => !banner.hidden));
});

test('a stalled version request is aborted and the next scheduled check can show the update', async () => {
  const h = updateHarness();
  h.useFetch((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('timeout')));
  }));
  const pending = h.check();
  await h.check();
  assert.equal(h.requests.length, 1);
  const [id, timeout] = [...h.timers].find(([, timer]) => timer.delay === 10000);
  h.timers.delete(id);
  timeout.callback();
  await pending;
  assert.equal(h.requests[0].signal.aborted, true);
  assert.deepEqual([...h.timers.values()].map((timer) => timer.delay), [45000]);
  h.useFetch(null);
  h.respond({ release: 'new' });
  await [...h.timers.values()][0].callback();
  assert.ok(h.banners.every((banner) => !banner.hidden));
});

test('development placeholders never cause an update loop', async () => {
  const h = updateHarness('dev');
  h.respond({ release: 'new' });
  await h.check();
  assert.ok(h.banners.every((banner) => banner.hidden));
});


test('settings download link keeps the current updater and opens the production download page', () => {
  assert.match(html, /class="settings-download-link" href="https:\/\/151\.243\.181\.177\/downloads\/access" target="_blank" rel="noopener noreferrer"/);
  assert.match(linkInteractionsSource, /a\.settings-download-link/);
  assert.match(linkInteractionsSource, /requestJson\('\/api\/downloads\/link'/);
  assert.match(html, /data-native-update-settings hidden/);
  assert.match(html, /data-action="native-update" data-native-update-settings hidden[^>]*>[\s\S]*?Проверить обновления <b data-native-update-version>/);
  assert.match(html, /data-shell-version="__RELEASE_VERSION__"/);
  assert.match(updaterSource, /api\/app-updates\/windows/);
  assert.match(updaterSource, /nativeUpdateVersion\.textContent = `\$\{tr\('Версия', 'Version'\)\} \$\{packagedVersion\}`/);
});

test('desktop settings detect the installed shell and keep the current version visible', () => {
  assert.match(platformSource, /const nativeShellDetected = [\s\S]*window\.__TAURI_INTERNALS__\?\.invoke/);
  assert.match(updaterSource, /nativeUpdateSettings\.hidden = !state && !packagedDesktop/);
  assert.match(updaterSource, /nativeUpdateVersion\.textContent = `\$\{tr\('Версия', 'Version'\)\} \$\{packagedVersion\}`/);
});

test('uploaded videos use a compatible playback stream while downloads keep the original', () => {
  assert.match(imageSources, /const attachmentPlaybackUrl =/);
  assert.match(imageSources, /url\.searchParams\.set\('playback', '1'\)/);
  assert.match(messageMedia, /open\.dataset\.mediaUrl = attachmentPlaybackUrl\(message\.attachment\)/);
  assert.match(messageMedia, /open\.dataset\.mediaOriginalUrl = message\.attachment\.url/);
  assert.match(downloadSource, /new URL\(item\.originalUrl \|\| item\.url, location\.href\)/);
  assert.match(inlineSource, /const mediaTrigger = card\.matches\?\.\('\[data-open-media\]'\) \? card : card\.querySelector\?\.\('\[data-open-media\]'\)/);
  assert.match(inlineSource, /safeMessageUrl\(new URL\(mediaTrigger\.dataset\.mediaOriginalUrl, window\.location\.href\)\.href\) \|\| url/);
  assert.match(inlineSource, /let selectedQuality = initialPlaybackState\?\.quality \|\| 'original'/);
  assert.match(inlineSource, /void inlinePlayback.select\(selectedQuality\)/);
  assert.match(viewerSource, /void viewerVideoPlayback.select\(item\.playbackState\?\.quality \|\| 'original'\)/);
});

test('short native update dialog does not create a transient mobile scroll container', () => {
  assert.match(css, /dialog:not\(\.media-viewer\) \{[^}]*--dialog-available-height:[^}]*max-height: var\(--dialog-available-height\);[^}]*overflow: hidden;[^}]*overflow: clip;/);
  assert.match(css, /dialog:not\(\.media-viewer\) > :is\(\.dialog-shell, \.auth-shell, \.call-shell\) \{[^}]*overflow-y: auto;/);
  const responsiveAudit = readFileSync(new URL('../scripts/audit-responsive.mjs', import.meta.url), 'utf8');
  assert.match(responsiveAudit, /maxDialogScrollTop[\s\S]*?transientDialogScroll/);
  assert.match(responsiveAudit, /longContentShellScrollTop[\s\S]*?longDialogScrollOwnership/);
});

test('native settings download stops a late grant and reports grant failures accurately', async () => {
  const notices = [], calls = [], pending = {};
  const link = { href: 'https://151.243.181.177/downloads/access', hasAttribute: () => false,
    matches: (selector) => selector === 'a.settings-download-link' };
  const context = vm.createContext({ URL, Promise, AbortController,
    window: { __TAURI__: { core: { invoke: async (...args) => calls.push(args) } } },
    tr: (ru) => ru, showToast: (value) => notices.push(value),
    requestJson: (_url, options) => { pending.signal = options.signal; return new Promise(() => {}); },
    waitForClientOperation: (_promise, _timeout, cancel) => { cancel(); return Promise.reject(new Error('timeout')); } });
  vm.runInContext(`${linksSource}
    const { safeMessageUrl } = window.TaktMessageLinks(globalThis);
    ${linkInteractionsSource}
    window.TaktMessageLinkInteractions({
      ...globalThis, safeMessageUrl, app: { addEventListener(type, callback) { if (type === 'auxclick') globalThis.open = callback; } },
    }).bindMessageLinks();`, context);
  context.open({ button: 0, target: { closest: () => link }, preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(pending.signal.aborted, true);
  assert.equal(calls.length, 0);
  assert.match(notices[0], /страницу скачивания/);
});

test('reading a chat clears only Android notifications through the read watermark', () => {
  assert.match(pushSource, /supportsReadSync\?\.\(\) === true/);
  assert.match(pushSource, /read_sync: readSync/);
  assert.match(notificationIndicatorsSource, /const clearNativeReadNotifications =/);
  assert.match(notificationIndicatorsSource, /bridge\.clearReadNotifications\(String\(userId\), String\(chatId\), String\(readThrough\), -1\)/);
  assert.match(conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard'), /if \(markRead\) acknowledgeConversationRead\(chatId, readStartedThrough, readUserId\)/);
  assert.match(readActivitySource, /clearNativeReadNotifications\(chatId, through\)/);
  assert.match(androidPushService, /data\["type"\] == "read_sync"/);
  assert.match(androidPushService, /NotificationReadState\.clear\(this, user, chat, through/);
  assert.match(androidPushService, /NotificationReadState\.alreadyRead/);
  assert.match(androidPushService, /putLong\(NotificationReadState\.MESSAGE, messageId/);
  assert.match(androidPushBridge, /fun clearReadNotifications/);
  assert.doesNotMatch(readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/NotificationReadState.kt', import.meta.url), 'utf8'), /unreadTotal == 0/);
});

test('global history search has an accessible name independent of its placeholder', () => {
  assert.match(html, /<input type="search"[^>]*aria-label="Поиск по вашей истории"[^>]*data-global-search>/);
});

test('Ctrl+F and Command+F open message search in the active chat on every client', () => {
  const context = vm.createContext({ Number });
  vm.runInContext(`${section('  const isMessageSearchShortcut =', '  return { openSearch, closeSearch', messageSearchModule)}
    globalThis.isShortcut = isMessageSearchShortcut;
    globalThis.scope = messageSearchChatScope;`, context);
  assert.equal(context.isShortcut({ key: 'f', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }), true);
  assert.equal(context.isShortcut({ key: 'F', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }), true);
  assert.equal(context.isShortcut({ key: 'f', ctrlKey: true, metaKey: false, altKey: true, shiftKey: false }), false);
  assert.equal(context.isShortcut({ key: 'f', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }), false);
  assert.equal(context.isShortcut({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }), false);
  assert.equal(context.isShortcut({ key: 'а', code: 'KeyF', ctrlKey: true }), true);
  assert.equal(context.isShortcut({ key: 'а', ctrlKey: true }), true);
  assert.equal(context.isShortcut({ key: 'f', ctrlKey: true, isComposing: true }), false);
  assert.match(keyboardSource, /window\.addEventListener\('takt:search-current-chat',[\s\S]*?openSearch\(messageSearchChatScope\(getChatId\(\)\)\)/);
  assert.equal(context.scope('42'), 42);
  assert.equal(context.scope(null), null);
  const keyHandler = keyboardSource;
  assert.match(keyHandler, /isMessageSearchShortcut\(event\)[\s\S]*?event\.preventDefault\(\);[\s\S]*?openSearch\(messageSearchChatScope\(getChatId\(\)\)\);[\s\S]*?return;/);
  assert.match(html, /data-action="search"[^>]*aria-keyshortcuts="Control\+F Meta\+F"/);
  assert.match(localizationSource, /\['Поиск \(Ctrl\/⌘\+F\)', 'Search \(Ctrl\/⌘\+F\)'\]/);
});

test('the floating conversation date is contained by the message stage instead of covering the header', () => {
  assert.match(html, /<div class="message-stage">\s*<time class="date-scroll-indicator"[\s\S]*?<section class="message-area"/);
  assert.match(css, /\.date-scroll-indicator \{[^}]*top: 8px;/);
  assert.doesNotMatch(script, /--date-scroll-indicator-top/);
});

test('settings show an explicit current cache size in browser and packaged clients', () => {
  assert.match(html, /data-cache-current[^>]*>Считаем…</);
  assert.match(cacheSettingsSource, /const measureStaticCacheBytes = async/);
  assert.match(cacheSettingsSource, /readyMediaPreviewBytes/);
  assert.match(cacheSettingsSource, /nativeStats\?\.diskBytes/);
  assert.match(cacheSettingsSource, /cacheCurrent\.textContent = formatSize\(totalBytes\)/);
  assert.match(cacheSettingsSource, /cacheCurrent\.textContent = tr\('Недоступно', 'Unavailable'\)/);
});

test('message search uses a spacious responsive shell and structured result cards', () => {
  assert.match(css, /\.search-shell \{[^}]*width: min\(780px,/);
  assert.match(css, /\.search-source \{[^}]*display: grid;[^}]*grid-template-columns:/);
  assert.match(css, /@media \(max-width: 520px\)[\s\S]*?\.search-shell \{/);
  assert.match(messageSearch, /search-source-heading/);
  assert.match(messageSearch, /search-source-chat/);
});

test('every member can pin messages and the shared compact banner follows realtime changes', () => {
  assert.match(html, /data-pinned-message[^>]*hidden/);
  assert.match(html, /data-action="menu-pin"[^>]*data-menu-pin-label/);
  const pins = readFileSync(new URL('../static/js/pinned-messages.js', import.meta.url), 'utf8');
  assert.match(pins, /const syncPinnedMessages = \(pinnedMessages = \[\]\)/);
  assert.match(html, /data-pinned-list-dialog/);
  assert.match(html, /data-action="open-pinned-list"/);
  assert.match(conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard'), /syncPinnedMessages\(cachedPins\)/);
  assert.match(conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard'), /requestJson\(`\/api\/chats\/\$\{chatId\}\/pinned`/);
  assert.match(conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard'), /if \(requestToken !== navigation\.chatRequestToken \|\| pinnedHistorySettled/);
  assert.match(conversationCommandsSource, /'jump-pinned-message':/);
  assert.match(menusSource, /pinnedMessageIds\.has\(String\(message\.id\)\)/);
  assert.match(messageActionsSource, /url: `\/api\/messages\/\$\{messageId\}\/pin`/);
  assert.match(realtimeEventRouter, /\['message-pinned', 'message-unpinned'\]\.includes\(event\.payload\?\.action\)/);
  assert.match(css, /\.pinned-message-bar \{[^}]*min-height:/);
});

test('attachment staging silently persists drafts and preserves save failure reporting', () => {
  const staging = attachmentsSource;
  assert.match(staging, /persistDraft\(chatId\)/);
  assert.doesNotMatch(staging, /status\.hidden = false|Saving attachments on this device/);
  assert.match(draftsSource, /const showComposerSaveError =/);
});


test('retrying learned media dimensions sends one new report without repeating the local write', async () => {
  const writes = [];
  const reports = [];
  const window = {};
  vm.runInNewContext(mediaDimensionsSource, { window });
  const dimensions = window.TaktMediaDimensions({
    mediaDimensionCache: new Map(), mediaDimensionCacheLimit: 4,
    persistMediaDimensions: async (...entry) => { writes.push(entry); },
    deletePersistedMediaDimensions: async () => {},
    requestJson: (url) => new Promise((resolve, reject) => reports.push({ url, resolve, reject })),
  });
  const message = { attachment: { id: 12 } };
  dimensions.learnMediaDimensions(message, 1024, 768);
  dimensions.learnMediaDimensions(message, 1024, 768);
  assert.equal(reports.length, 1);
  reports[0].reject(new Error('Offline'));
  await new Promise(setImmediate);
  dimensions.learnMediaDimensions(message, 1024, 768);
  assert.deepEqual(writes, [['attachment:12', 1024, 768]]);
  assert.equal(reports.length, 2);
  assert.equal(reports[1].url, '/api/attachments/12/dimensions');
  reports[1].resolve({});
});

test('Cosmos leaves time for input after a missed frame and recovers at display speed', () => {
  const h = cosmosHarness();
  h.syncCosmosAnimation();
  h.scheduleCosmosParallax(1, 1);
  h.tick(1000);
  const initial = h.panorama.style.transform;
  h.tick(1070);
  assert.equal(h.panorama.style.transform, initial);
  h.tick(1110);
  assert.notEqual(h.panorama.style.transform, initial);
  for (let t = 1126; t <= 2200; t += 16) h.tick(t);
  const recovered = h.panorama.style.transform;
  h.tick(2214);
  assert.notEqual(h.panorama.style.transform, recovered);
});
