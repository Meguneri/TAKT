import { initRealtime } from './helpers/realtime-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const nativeDeliverySource = readFileSync(new URL('../static/js/native-notifications.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const nativeDeliverySection = (start, end) => {
  const from = nativeDeliverySource.indexOf(start);
  const to = end === '  const pushKeyMatches =' ? nativeDeliverySource.indexOf('  return {\n', from) : nativeDeliverySource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Missing native delivery section');
  return 'var getSoundsEnabled = () => soundsEnabled;\n' + nativeDeliverySource.slice(from, to);
};
const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
const settle = () => new Promise(resolve => setImmediate(resolve));

function streamFixture() {
  let now = Date.now(), timerId = 0, receive;
  const timers = new Map(), delivered = [];
  class Clock extends Date { static now() { return now; } }
  const context = vm.createContext({ Date: Clock, AbortController,
    packagedDesktop: true, packagedMac: false, cachedStartupPending: false,
    serverState: { current_user: { id: 1 } }, realtimeRunning: false, realtimeCursor: 0,
    realtimeConnected: false, realtimeEverConnected: false, realtimeReconnectPending: false,
    realtimeRetryMs: 500, realtimeAbort: null, realtimeCatchingUp: false,
    catchupNotification: null, catchupNotificationTimer: 0,
    window: { setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, at: now + delay }); return id; }, clearTimeout: id => timers.delete(id) },
    requestJson: () => new Promise(resolve => { receive = resolve; }),
    waitForClientOperation: p => p,
    handleRealtimeEvents: async (events, { deferNotification = false, previousNotification = null } = {}) => {
      const latest = events.filter(event => event.kind === 'message').at(-1)?.payload || previousNotification;
      if (latest && !deferNotification) delivered.push(latest.body);
      return latest;
    },
    schedulePoll() {}, recordOperationalMetric() {}, navigator: { onLine: true }, wait: async () => {},
  });
  vm.runInContext(initRealtime + '\nglobalThis.start = startRealtime;', context);
  context.start();
  return { context, delivered,
    oldMessage: { kind: 'message', created_at: new Date(now - 60000).toISOString(), payload: { sender_id: 2, body: 'Missed message' } },
    async feed(events, cursor, latest_cursor = cursor) { receive({ events, cursor, latest_cursor }); await settle(); },
    async advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); } await settle(); },
  };
}

test('typing, read and empty responses cannot postpone a Windows notification indefinitely', async () => {
  const h = streamFixture();
  await h.feed([h.oldMessage], 1);
  await h.advance(900); await h.feed([{ kind: 'typing', payload: { typing: true } }], 2);
  await h.advance(900); await h.feed([{ kind: 'read', payload: {} }], 3);
  await h.advance(900); await h.feed([], 3);
  assert.deepEqual(h.delivered, ['Missed message']);
  await h.advance(5000);
  assert.deepEqual(h.delivered, ['Missed message'], 'No duplicate after the coalesced alert');
  await h.feed([{ kind: 'message', created_at: new Date().toISOString(), payload: { sender_id: 2, body: 'Fresh' } }], 4);
  assert.deepEqual(h.delivered, ['Missed message', 'Fresh']);
});

test('actual catch-up pages still coalesce without a storm of old notifications', async () => {
  const h = streamFixture();
  await h.feed([h.oldMessage], 1, 5);
  await h.advance(5000);
  assert.deepEqual(h.delivered, []);
  await h.feed([{ ...h.oldMessage, payload: { sender_id: 2, body: 'Latest missed' } }], 5);
  await h.advance(2500);
  assert.deepEqual(h.delivered, ['Latest missed']);
});

test('a newly discovered backlog cancels the pending deadline until its last page arrives', async () => {
  const h = streamFixture();
  await h.feed([h.oldMessage], 1);
  await h.advance(500);
  await h.feed([{ kind: 'typing', payload: {} }], 2, 5);
  await h.advance(3000);
  assert.deepEqual(h.delivered, []);
  await h.feed([{ ...h.oldMessage, payload: { sender_id: 2, body: 'Last page' } }], 5);
  await h.advance(2500);
  assert.deepEqual(h.delivered, ['Last page']);
});

function notificationFixture({ error = false, hidden = false, permission = 'granted', optedOut = false, responses = [] } = {}) {
  const banners = [], calls = [], sounds = [];
  const context = vm.createContext({ soundsEnabled: true, packagedDesktop: true, packagedMac: false,
    nativeUpdateState: () => ({ installed_version: '0.8.138' }), nativeFcmSupported: () => false,
    nativeNotificationInvoke: () => async (...args) => {
      calls.push(args); if (error) throw new Error('Transient Windows failure');
      const response = responses.length ? responses.shift() : false;
      if (response instanceof Error) throw response;
      return response;
    },
    nativeNotificationsOptedOut: () => optedOut, nativeNotificationPermission: async () => permission,
    nativeNotificationAvatar: async () => '', waitForNotification: p => p, tr: ru => ru,
    document: { hidden, hasFocus: () => false }, showToast: text => banners.push(text), playSound: sound => sounds.push(sound), window: { setTimeout, clearTimeout },
  });
  vm.runInContext(nativeDeliverySection('  const boundedNativeNotificationAvatar =', '  const pushKeyMatches =') + '\nglobalThis.show = showNativeNotification;', context);
  return { ...context, context, banners, calls, sounds };
}

test('a confirmed Windows post failure is retried, including in a hidden window', async () => {
  for (const hidden of [false, true]) {
    const h = notificationFixture({ hidden, responses: [new Error('notification-show-failed: unavailable'), { systemPopup: true, soundFailed: false }] });
    assert.equal(await h.show('Peer', 'Message'), true);
    assert.equal(h.calls.length, 2);
    assert.deepEqual(h.banners, []);
  }
});

test('retry is bounded and cancelled when the account or notification setting changes', async () => {
  const h = notificationFixture({ responses: Array.from({ length: 3 }, () => new Error('notification-show-failed: unavailable')) });
  await assert.rejects(h.show('Peer', 'Message'), /notification-show-failed/);
  assert.equal(h.calls.length, 3); assert.deepEqual(h.banners, ['Peer: Message']);
  let allowed = true;
  const cancelled = notificationFixture({ responses: [new Error('notification-show-failed: unavailable')] });
  const pending = cancelled.show('Peer', 'Message', '', 1, true, () => allowed);
  await settle(); allowed = false;
  assert.equal(await pending, false); assert.equal(cancelled.calls.length, 1);
  assert.deepEqual(cancelled.banners, []);
});

test('a sound failure after successful posting never retries or duplicates the Windows toast', async () => {
  for (const systemPopup of [true, false]) {
    const h = notificationFixture({ responses: [{ systemPopup, soundFailed: true }] });
    assert.equal(await h.show('Peer', 'Message'), true);
    assert.equal(h.calls.length, 1); assert.deepEqual(h.sounds, ['incoming']);
    assert.deepEqual(h.banners, systemPopup ? [] : ['Peer: Message']);
  }
  const silent = notificationFixture({ responses: [{ systemPopup: true, soundFailed: true }] });
  await silent.show('Peer', 'Message', '', 1, false);
  assert.deepEqual(silent.sounds, []);
});

test('an unavailable portrait cannot block the Windows notification', async () => {
  const h = notificationFixture();
  h.context.nativeNotificationAvatar = () => new Promise(() => {});
  h.context.window.setTimeout = (fn, ms) => { assert.equal(ms, 1200); return setTimeout(fn, 1); };
  assert.equal(await h.show('Peer', 'Message', '/unavailable.webp'), true);
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0][1].avatar, '');
});

test('notification text cannot split an emoji into invalid native JSON at the length limit', async () => {
  const h = notificationFixture();
  await h.show('x'.repeat(119) + '🙂tail', 'y'.repeat(499) + '🚀tail');
  assert.equal(h.calls[0][1].title, 'x'.repeat(119) + '🙂');
  assert.equal(h.calls[0][1].body, 'y'.repeat(499) + '🚀');
  assert.doesNotMatch(h.calls[0][1].title, /[\ud800-\udfff]/u);
  assert.doesNotMatch(h.calls[0][1].body, /[\ud800-\udfff]/u);
  await h.show('Broken \ud800', 'Broken \udfff');
  assert.doesNotMatch(h.calls[1][1].title, /[\ud800-\udfff]/u);
  assert.doesNotMatch(h.calls[1][1].body, /[\ud800-\udfff]/u);
});

test('Windows-requested foreground fallback survives a stale WebView focus flag', async () => {
  const h = notificationFixture();
  assert.equal(await h.show('Peer', 'Message'), true);
  assert.deepEqual(h.banners, ['Peer: Message']);
  assert.equal(h.calls.length, 1, 'Fallback must not issue a second system notification');
});

test('a failed Windows notification leaves a visible fallback without hiding the native error', async () => {
  const h = notificationFixture({ error: true });
  await assert.rejects(h.show('Peer', 'Message'), /Transient Windows failure/);
  assert.deepEqual(h.banners, ['Peer: Message']);
  assert.equal(h.calls.length, 1);
});

test('fallback respects hidden windows, disabled notifications, permission and account guards', async () => {
  for (const options of [{ hidden: true }, { permission: 'denied' }, { optedOut: true }]) {
    const h = notificationFixture(options);
    await h.show('Peer', 'Message');
    assert.deepEqual(h.banners, []);
  }
  const h = notificationFixture();
  await h.show('Peer', 'Message', '', 1, true, () => false);
  assert.deepEqual(h.banners, []); assert.deepEqual(h.calls, []);
});

test('Windows converts WebP portraits to PNG while retaining supported images and Android originals', async () => {
  let mime = 'image/webp', fetches = 0;
  const draws = [];
  class Reader { readAsDataURL() { this.result = `data:${mime};base64,cG9ydHJhaXQ=`; this.onload(); } }
  class Picture { set src(value) { this.naturalWidth = 400; this.naturalHeight = 200; this.onload(); } }
  const context = vm.createContext({ packagedMac: false, packagedDesktop: true,
    fetch: async () => { fetches++; return { ok: true, blob: async () => ({ type: mime, size: 1024 }) }; },
    FileReader: Reader, Image: Picture,
    document: { createElement: () => ({ getContext: () => ({ drawImage: (...args) => draws.push(args) }),
      toDataURL: () => 'data:image/png;base64,cG5n' }) },
  });
  vm.runInContext(nativeDeliverySection('  const nativeNotificationAvatar =', '  const desktopNativeSoundSupported =') + '\nglobalThis.avatar = nativeNotificationAvatar;', context);
  assert.equal(await context.avatar('/portrait.webp'), 'data:image/png;base64,cG5n');
  assert.deepEqual(draws[0].slice(1), [100, 0, 200, 200, 0, 0, 192, 192]);
  assert.equal(await context.avatar('/portrait.webp'), 'data:image/png;base64,cG5n');
  assert.equal(fetches, 1, 'Converted avatar remains cached');
  mime = 'image/jpeg';
  assert.equal(await context.avatar('/portrait.jpg'), 'data:image/jpeg;base64,cG9ydHJhaXQ=');
  context.packagedDesktop = false; mime = 'image/webp';
  assert.equal(await context.avatar('/android.webp'), 'data:image/webp;base64,cG9ydHJhaXQ=');
});

test('Windows reuses an already decoded avatar without waiting for the network', async () => {
 let fetches=0;
 const image={complete:true,naturalWidth:200,naturalHeight:200};
 const context=vm.createContext({packagedMac:false,packagedDesktop:true,
  fetch:async()=>{fetches++;throw new Error('Network must not be needed');},
  document:{querySelectorAll:()=>[{dataset:{avatarValue:'/avatar/7?v=2',avatarState:'visible'},querySelector:()=>image}],
   createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/png;base64,cG5n'})}});
 vm.runInContext(nativeDeliverySection('  const nativeNotificationAvatar =', '  const desktopNativeSoundSupported =')+'\nglobalThis.avatar=nativeNotificationAvatar;',context);
 assert.equal(await context.avatar('/avatar/7?v=2'),'data:image/png;base64,cG5n');
 assert.equal(fetches,0);
});
