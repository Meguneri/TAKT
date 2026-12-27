import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/push-registration.js', import.meta.url), 'utf8');

function fixture({optedOut = true, permission = 'granted', canPost = true, configured = true, remember = true, beforeReply} = {}) {
  const storage = new Map(optedOut ? [['takt.native-notifications', 'off']] : []);
  const listeners = new Map(), calls = [], remembered = [];
  const token = 'fcm:isolated-regression-token-' + 'A'.repeat(64);
  const native = {isConfigured: () => true, canPostNotifications: () => canPost,
    supportsReadSync: () => true, requestToken: () => {
      calls.push('token'); queueMicrotask(() => listeners.get('takt-fcm-token')?.({detail: {token}})); return true;
    }, rememberRegistration: (...args) => {remembered.push(args); return remember;},
    clearRegistration: () => {calls.push('clear'); remembered.length = 0;},
  };
  const window = {setTimeout, clearTimeout, addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => {if (listeners.get(name) === fn) listeners.delete(name);}, TaktFirebasePush: native,
    __TAURI__: {core: {invoke: async command => {
      calls.push(command);
      if (command === 'request_native_notification_permission') {permission = 'granted'; return 'granted';}
      return permission;
    }}},
  };
  const context = vm.createContext({window, AbortController, navigator: {}, serverState: {current_user: {id: 17}},
    recordingOwnerEpoch: 0, deviceId: 'android-regression-device-0123456789',
    localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)},
    nativeUpdateState: () => ({installed_version: '0.8.131'}), waitForNotification: operation => operation,
    packagedDesktop: false, packagedMac: false, soundsEnabled: true, tr: (_ru, en) => en,
    showToast: () => assert.fail('Registration unexpectedly displayed a popup'),
    playSound: () => assert.fail('Registration unexpectedly played a sound'),
    requestNotificationJson: async (path, options = {}) => {
      calls.push(`${options.method || 'GET'} ${path}`);
      if (beforeReply) await beforeReply(path, options);
      if (path === '/api/push/config') return {native_android_enabled: configured};
      if (options.method === 'PUT') {
        assert.deepEqual(JSON.parse(options.body), {platform: 'android', token, read_sync: true});
        return {registration_key: 'isolated-registration-key-' + 'B'.repeat(32)};
      }
      return {ok: true};
    },
  });
  // Real token event handling, permission, registration, opt-out and sync paths;
  // only the OS and HTTP boundaries are doubles. No fake `state` is supplied.
  vm.runInContext(source, context);
  let enabled = false, channel = '';
  const registration = context.window.TaktPushRegistration({
    getUserId: () => context.serverState?.current_user?.id, getSessionEpoch: () => context.recordingOwnerEpoch,
    getDeviceId: () => context.deviceId, requestJson: context.requestNotificationJson, tr: context.tr,
    nativeUpdateState: context.nativeUpdateState,
    setPushEnabled: (value) => { enabled = value; }, setDeviceChannel: (value) => { channel = value; },
  });
  context.api = {sync: registration.syncPushSubscription, disable: registration.disablePushSubscription,
    prompt: registration.nativeNotificationPromptNeeded, enabled: () => enabled, channel: () => channel};
  return {context, api: context.api, calls, storage, remembered, token};
}

test('a late FCM disable never clears a newer session on the same phone', async () => {
  for (const nextUser of [23, 17]) {
    const sent = Promise.withResolvers(), reply = Promise.withResolvers();
    const h = fixture({beforeReply: (_path, options) => {
      if (options.method === 'DELETE') { sent.resolve(); return reply.promise; }
    }});
    assert.equal(await h.api.sync(true), true);
    const pending = h.api.disable();
    await sent.promise;
    h.context.recordingOwnerEpoch++;
    h.context.serverState.current_user.id = nextUser;
    assert.equal(await h.api.sync(true), true);
    reply.resolve();
    await pending;
    assert.ok(!h.calls.includes('clear'));
    assert.equal(h.storage.get('takt.native-fcm-token'), h.token);
    assert.equal(h.storage.get('takt.native-notifications'), 'on');
    assert.equal(h.remembered.at(-1)[3], String(nextUser));
    assert.equal(h.api.enabled(), true);
  }
});

test('a permission or config response from the last session cannot start token registration', async () => {
  for (const stage of ['permission', 'config']) {
    const active = Promise.withResolvers(), requested = Promise.withResolvers();
    const h = fixture({beforeReply: path => {
      if (stage === 'config' && path === '/api/push/config') { requested.resolve(); return active.promise; }
    }});
    if (stage === 'permission') h.context.window.__TAURI__.core.invoke = () => {
      requested.resolve(); return active.promise;
    };
    const pending = h.api.sync(true);
    await requested.promise;
    h.context.serverState.current_user.id = 23;
    h.context.recordingOwnerEpoch++;
    active.resolve('granted');
    assert.equal(await pending, false);
    assert.deepEqual(h.calls, stage === 'permission' ? [] : ['native_notification_permission','GET /api/push/config']);
    assert.deepEqual(h.remembered, []);
    assert.equal(h.storage.get('takt.native-notifications'), 'off');
  }
});

test('Mac requests once on first use and respects both system denial and app opt-out', async () => {
  const mac = (permission, optedOut = false) => {
    const h = fixture({permission, optedOut});
    delete h.context.window.TaktFirebasePush;
    h.context.document = {documentElement: {dataset: {nativePlatform: 'macos'}}};
    return h;
  };
  const fresh = mac('default');
  assert.equal(await fresh.api.sync(fresh.api.prompt()), true);
  assert.equal(fresh.api.channel(), 'native');
  assert.equal(await fresh.api.sync(fresh.api.prompt()), true);
  assert.deepEqual(fresh.calls, ['native_notification_permission', 'request_native_notification_permission', 'native_notification_permission']);
  const denied = mac('denied');
  assert.equal(await denied.api.sync(false), false);
  await assert.rejects(denied.api.sync(true), /macOS/);
  assert.equal(denied.calls.includes('request_native_notification_permission'), false);
  assert.equal(denied.api.enabled(), false);
  const off = mac('granted', true);
  assert.equal(await off.api.sync(off.api.prompt()), false);
  assert.deepEqual(off.calls, []);
});

test('real Android registration path enables, disables and re-enables without changing the OS permission', async () => {
  const h = fixture();
  assert.equal(await h.api.sync(false), false); assert.deepEqual(h.calls, []);
  assert.equal(await h.api.sync(true), true);
  assert.equal(h.api.enabled(), true); assert.equal(h.api.channel(), 'fcm');
  assert.equal(h.storage.get('takt.native-fcm-token'), h.token);
  assert.equal(h.remembered[0][3], '17'); assert.equal(h.storage.get('takt.native-notifications'), 'on');
  await h.api.disable();
  assert.equal(h.api.enabled(), false); assert.equal(h.storage.has('takt.native-fcm-token'), false);
  assert.equal(h.storage.get('takt.native-notifications'), 'off'); assert.deepEqual(h.remembered, []);
  assert.equal(await h.api.sync(false), false);
  assert.equal(await h.api.sync(true), true);
  assert.equal(h.api.enabled(), true); assert.equal(h.remembered[0][3], '17');
  assert.equal(h.calls.filter(command => command === 'request_native_notification_permission').length, 0);
  assert.equal(h.calls.filter(command => command === 'PUT /api/push/native').length, 2);
  assert.equal(h.calls.filter(command => command === 'DELETE /api/push/native').length, 1);
});

test('fresh Android install requests system permission once and automatically refreshes its existing registration', async () => {
  const h = fixture({optedOut: false, permission: 'prompt'});
  assert.equal(h.api.prompt(), true); assert.equal(h.api.prompt(), false);
  assert.equal(await h.api.sync(true), true);
  assert.equal(await h.api.sync(false), true);
  assert.equal(h.calls.filter(command => command === 'request_native_notification_permission').length, 1);
  assert.equal(h.calls.filter(command => command === 'PUT /api/push/native').length, 2);
  assert.equal(h.api.enabled(), true);
});

test('unconfigured FCM or an OS-blocked channel never stores a successful registration', async () => {
  for (const options of [{configured: false}, {canPost: false}]) {
    const h = fixture(options);
    await assert.rejects(h.api.sync(true), /not configured|blocked in Android settings/);
    assert.equal(h.api.enabled(), false); assert.equal(h.storage.get('takt.native-notifications'), 'off');
    assert.equal(h.calls.includes('token'), false); assert.deepEqual(h.remembered, []);
  }
});

test('native storage rejection preserves opt-out instead of reporting background delivery enabled', async () => {
  const h = fixture({remember: false});
  await assert.rejects(h.api.sync(true), /Could not save the FCM registration/);
  assert.equal(h.api.enabled(), false); assert.equal(h.storage.get('takt.native-notifications'), 'off');
  assert.equal(h.storage.has('takt.native-fcm-token'), false);
});
