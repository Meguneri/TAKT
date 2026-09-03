import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');

// Execute the production functions, not a duplicate of the scrolling algorithm.
// The geometry model reproduces clamped scrollTop and delayed layout changes
// without requiring a browser or introducing a frontend test dependency.
const section = (start, end) => {
  const from = script.indexOf(start);
  const to = script.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing client section: ${start}`);
  return script.slice(from, to);
};

function viewportHarness({ reducedMotion = false, resizeObserver = true } = {}) {
  const frames = new Map();
  const listeners = new Map();
  const saved = new Map();
  const rows = [];
  let frameId = 0;
  let top = 0;
  let observer;
  let earlierLoads = 0;
  const area = {
    scrollHeight: 2000,
    clientHeight: 600,
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
    scrollTo(options) { this.lastScroll = options; this.scrollTop = options.top; },
    getBoundingClientRect: () => ({ top: 80 }),
    get children() { return rows; },
    querySelector: (selector) => selector === '.earlier-messages' ? { control: true } : rows[0],
    querySelectorAll: () => rows,
    addEventListener: (name, callback) => listeners.set(name, callback),
  };
  const row = { dataset: { messageId: '42' }, isConnected: true, layoutTop: 1000 };
  row.getBoundingClientRect = () => ({ top: 80 + row.layoutTop - top, bottom: 180 + row.layoutTop - top });
  rows.push(row);
  const context = vm.createContext({
    messageArea: area,
    sessionStorage: { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    window: {
      requestAnimationFrame: (callback) => { frames.set(++frameId, callback); return frameId; },
      cancelAnimationFrame: (id) => frames.delete(id),
      addEventListener: (name, callback) => listeners.set(`window:${name}`, callback),
    },
    ResizeObserver: resizeObserver ? class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); observer = this; }
      observe(target) { this.targets.add(target); }
      disconnect() { this.targets.clear(); }
    } : undefined,
    motionPreference: { matches: reducedMotion },
    revealEarlierMessages: () => { earlierLoads += 1; },
  });
  vm.runInContext(`
    let activeChatId = 1, renderedChatId = 1;
    let serverState = { current_user: { id: 7 } };
    const conversationViewportStorageKey = 'viewport';
    let pendingConversationViewport = null;
    let conversationEndFrame = 0, conversationViewportFrame = 0;
    let conversationFollowsEnd = true, conversationTouchY = null;
    let loadingEarlierMessages = false, earlierMessagesFrame = 0;
    ${section('  const readConversationViewport =', '  const showPopover =')}
    ${section("  messageArea.addEventListener('wheel'", "  document.addEventListener('paste'")}
    globalThis.api = {
      scrollConversationToEnd, stabilizeConversationEnd, captureConversationViewport,
      restoreStoredConversationViewport, observeConversationGeometry, readConversationViewport,
      releaseConversationEnd,
      setPending: (value) => { pendingConversationViewport = value; },
      changeChat: () => { activeChatId = 2; renderedChatId = 2; },
      followsEnd: () => conversationFollowsEnd,
    };
  `, context);
  return {
    ...context.api, area, row, saved,
    emit: (name, event = {}) => listeners.get(name)?.(event),
    resize: () => observer ? observer.callback() : listeners.get('window:resize')(),
    observed: () => observer?.targets,
    earlierLoads: () => earlierLoads,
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

test('reload remains at the exact end after chrome, draft and media layout settle', () => {
  const h = viewportHarness();
  h.scrollConversationToEnd();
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
  assert.doesNotMatch(section('  const renderMessages =', '  const revealEarlierMessages ='), /storedAnchorIndex|pendingConversationViewport\.messageId/);
});

test('native restoration is disabled at startup and pageshow rechecks the end', () => {
  const window = { history: { scrollRestoration: 'auto' } };
  const startup = section('  const app =', '  const themeSequence =');
  vm.runInNewContext(`(() => { ${startup} })();`, { window, document: { querySelector: () => ({}) } });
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
  const context = vm.createContext({ document, serverState, tr: (ru, en) => english ? en : ru });
  vm.runInContext(`let latestTabSender = '';
    ${section('  const syncTabNotification =', '  const prepareDeviceKey =')}
    globalThis.sync = syncTabNotification;`, context);
  context.sync();
  assert.equal(document.title, 'Такт');
  english = true;
  context.sync();
  assert.equal(document.title, 'Такт');
  serverState.chats[0].unread_count = 2;
  context.sync();
  assert.equal(document.title, '(2) new message — Такт');
  serverState.chats[0].unread_count = 0;
  context.sync();
  assert.equal(document.title, 'Такт');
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
  const openChat = section('  const openChat =', '  const syncCurrentUserUI =');
  const showChrome = openChat.indexOf("chatPanel.classList.remove('has-no-chat')");
  assert.ok(showChrome >= 0 && showChrome < openChat.indexOf('restoreConversationView(chatId)'));
  assert.ok(showChrome < openChat.indexOf('renderMessages(visiblePayload'));
});

test('update notice lives outside the scrolling chat list with an accessible refresh button', () => {
  const listPanel = html.match(/<section class="list-panel"[\s\S]*?<\/section>/)?.[0];
  assert.ok(listPanel);
  assert.match(listPanel, /data-inbox-list[^>]*><\/div>[\s\S]*data-update-banner hidden/);
  assert.match(listPanel, /role="status" aria-live="polite" aria-atomic="true"/);
  assert.match(listPanel, /<button[^>]+data-action="reload-app"[^>]*>[\s\S]*?<span>Обновить<\/span>\s*<\/button>/);
  assert.doesNotMatch(html, /data-update-indicator/);
  assert.match(css, /\.update-banner \{ position: static; flex: 0 0 auto;[^}]*padding: 0/);
  assert.match(css, /\.update-banner\[hidden\] \{ display: none/);
  assert.match(css, /\.update-banner button \{[^}]*min-height: 44px/);
  assert.match(css, /\.list-panel \{ padding-bottom: calc\(72px \+ env\(safe-area-inset-bottom\)\)/);
  assert.doesNotMatch(script, /list\.addEventListener\(['"](?:wheel|touchmove)/);
  const chatPanel = html.slice(html.indexOf('<main class="chat-panel'));
  assert.match(chatPanel, /<\/header>[\s\S]*?class="update-banner update-banner-chat"[^>]*data-update-banner hidden[\s\S]*?<section class="message-area"/);
  assert.match(css, /\.update-banner-chat \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 820px\) \{[^}]*\}[\s\S]*?\.update-banner-chat:not\(\[hidden\]\) \{ display: flex; \}/);
});

test('the update is a compact green check-and-label row without an app-wide glow', () => {
  const banners = [...html.matchAll(/<div class="update-banner[^\"]*"[^>]*>[\s\S]*?<\/div>/g)].map(([markup]) => markup);
  assert.equal(banners.length, 2);
  for (const banner of banners) {
    assert.match(banner, /aria-label="Доступно обновление — обновить страницу"/);
    assert.match(banner, /<svg[^>]*aria-hidden="true"[^>]*><use href="#icon-check"\/>/);
    assert.equal(banner.replace(/<[^>]+>/g, '').trim(), 'Обновить');
    assert.doesNotMatch(banner, /<strong>|update-banner-copy/);
  }
  assert.match(css, /--update-accent: #18733d/);
  assert.match(css, /html\[data-theme="dark"\] \.update-banner \{ --update-accent: #80dfa3/);
  assert.match(css, /\.update-banner button::before \{[^}]*inset: 6px 0/);
  assert.match(css, /\.update-banner button:focus-visible \{ outline: 2px solid var\(--update-accent\)/);
  assert.doesNotMatch(css, /has-update|update-ready-frame|update-banner-copy/);
  assert.doesNotMatch(script, /classList\.add\('has-update'\)/);
});

function updateHarness(clientRelease = 'current') {
  const banners = [{ hidden: true }, { hidden: true }];
  const timers = new Map();
  const listeners = new Map();
  const requests = [];
  let timerId = 0;
  let response = { release: 'current' };
  let ok = true;
  let fetchOverride;
  const document = { hidden: false, addEventListener: (event, callback) => listeners.set(event, callback) };
  const context = vm.createContext({
    updateBanners: banners, clientRelease, versionTimer: 0, versionCheckBusy: false,
    AbortController, document,
    app: { classList: { add() {} } },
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
  vm.runInContext(`${section('  const checkForUpdate =', '  const openOutboxDatabase =')}
    globalThis.check = checkForUpdate;`, context);
  return {
    check: context.check, banners, timers, requests, document,
    respond: (data, success = true) => { response = data; ok = success; },
    useFetch: (implementation) => { fetchOverride = implementation; },
    emit: (event) => listeners.get(event)(),
    settle: () => new Promise(setImmediate),
  };
}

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
  assert.ok(h.banners.every((banner) => !banner.hidden), 'The notice persists until a manual refresh');
  assert.ok(h.requests.every((request) => request.cache === 'no-store' && request.credentials === 'same-origin'));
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
