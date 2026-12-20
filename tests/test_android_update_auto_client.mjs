import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/app-update-ui.js', import.meta.url), 'utf8');

function android({late = false, user = {id: 7}, available = false} = {}) {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {hidden: false, documentElement: {dataset: {appShell: 'native'}}});
  let now = 1000000, last = 0, id = 0;
  const timers = new Map();
  const schedule = (fn, ms, repeat) => {
    timers.set(++id, {fn, at: now + ms, repeat});
    return id;
  };
  window.setInterval = (fn, ms) => schedule(fn, ms, ms);
  window.setTimeout = (fn, ms) => schedule(fn, ms, 0);
  window.clearTimeout = window.clearInterval = key => timers.delete(key);
  const h = {
    user, checks: 0, downloads: 0, installs: 0, dialogs: 0, available,
    state: {status: 'idle', installed_version: '0.8.202'},
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const entry = [...timers].sort((a,b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > until) break;
        const [key,timer] = entry;
        now = timer.at;
        if (timer.repeat) timer.at += timer.repeat;
        else timers.delete(key);
        timer.fn();
      }
      now = until;
    },
    emit(type, detail) { window.dispatchEvent(Object.assign(new Event(type), {detail})); },
    visible(value) { document.hidden = !value; document.dispatchEvent(new Event('visibilitychange')); },
    publish(status, patch = {}) {
      h.state = {...h.state, status, error: '', ...patch};
      h.emit('takt-native-update');
    },
  };
  // Like AppUpdateBridge, a successful check stages the APK. downloadUpdate
  // would also request installation, which requires an explicit user action.
  h.attach = () => { window.TaktAppUpdates = {
    getState: () => JSON.stringify(h.state),
    checkForUpdate(force) {
      if (!force && last && now - last < 300000) return;
      last = now;
      ++h.checks;
      if (h.available) {
        ++h.downloads;
        h.publish('downloading', {version: '0.8.203', progress: 4});
      } else h.publish('current');
    },
    downloadUpdate() { ++h.installs; },
    installUpdate() { ++h.installs; },
  }; };
  if (!late) h.attach();
  const ctx = vm.createContext({window, document, Date:{now: () => now}});
  vm.runInContext(source, ctx);
  const elements = new Map();
  h.button = {
    dataset: {}, style: {setProperty() {}}, setAttribute() {}, toggleAttribute() {},
    querySelector: key => app.querySelector(key),
  };
  h.strip = {hidden: true, parentElement: {hasAttribute: () => true}, querySelector: () => h.button};
  const app = {
    querySelectorAll: () => [h.strip],
    querySelector(key) {
      if (!elements.has(key)) elements.set(key, {dataset:{}, removeAttribute() {}});
      return elements.get(key);
    },
  };
  h.ui = window.TaktAppUpdateUI({app, packagedAndroid: true, getCurrentUser: () => h.user, tr: ru => ru,
    profilePopover: {}, dismissMobileKeyboard() {}, openAppDialog() { ++h.dialogs; }});
  h.ui.bindUpdateEvents();
  h.ui.checkNativeAppUpdate(); // The confirmed /api/state response.
  return h;
}

test('Android resumes without a browser focus event and stages an APK without opening settings', () => {
  const h = android();
  assert.equal(h.checks, 1);
  h.emit('takt-native-app-state', {active: false});
  h.available = true;
  h.advance(65000);
  assert.equal(h.checks, 1);
  h.emit('takt-native-app-state', {active: true});
  assert.equal(h.downloads, 1);
  h.emit('focus'); h.visible(true); h.emit('online');
  h.advance(150000);
  h.publish('ready', {apk_ready: true});
  h.advance(310000);
  assert.deepEqual([h.checks, h.downloads, h.installs, h.dialogs], [2, 1, 0, 0]);
});

test('a release published during an open chat is downloaded automatically within a minute', () => {
  const h = android();
  h.available = true;
  for (let i = 0; i < 20; ++i) { h.advance(1000); h.ui.checkNativeAppUpdate(); }
  assert.equal(h.checks, 1);
  h.advance(40000);
  assert.deepEqual([h.downloads, h.installs, h.dialogs], [1, 0, 0]);
});

test('a late Android bridge, offline launch and network recovery do not require a manual check', () => {
  const h = android({late:true});
  h.attach();
  h.advance(10000);
  assert.equal(h.checks, 1);
  h.publish('error', {error: 'network'});
  h.available = true;
  h.emit('online');
  assert.equal(h.downloads, 1);
  assert.equal(h.installs, 0);
});

test('automatic Android checks wait for sign-in and foreground, and leave installation to the user', () => {
  const h = android({user: null});
  h.advance(90000);
  h.visible(false);
  h.user = {id: 8};
  h.ui.checkNativeAppUpdate();
  h.advance(90000);
  assert.equal(h.checks, 0);
  h.visible(true);
  assert.equal(h.checks, 1);
  for (const status of ['checking','verifying','installing','permission','ready']) {
    h.publish(status, {version:'0.8.203'});
    h.advance(90000);
    h.emit('focus');
  }
  assert.deepEqual([h.checks, h.installs, h.dialogs], [1, 0, 0]);
});

test('a signed-in launch shows transfer progress, then a single install action without opening settings', () => {
  const h = android({available:true});
  assert.equal(h.downloads, 1);
  assert.equal(h.strip.hidden, false);
  assert.equal(h.button.querySelector('.update-strip-detail').textContent, '4%');
  h.publish('ready', {apk_ready: true});
  assert.equal(h.button.dataset.action, 'apply-native-update');
  assert.deepEqual([h.installs, h.dialogs], [0, 0]);
});

test('interrupted transfers retain backoff while offline and resume once on reconnection', () => {
  const h = android({available:true});
  h.publish('error', {error:'network'});
  h.advance(240000);
  assert.equal(h.downloads, 1);
  h.emit('online'); h.emit('focus');
  assert.equal(h.downloads, 2);
  h.publish('error', {error:'invalid'});
  h.advance(360000);
  assert.deepEqual([h.downloads, h.installs], [2, 0]);
});

test('a manual check still works immediately after an automatic check', () => {
  const h = android();
  h.available = true;
  h.ui.openNativeUpdate();
  assert.deepEqual([h.checks, h.downloads, h.installs, h.dialogs], [2, 1, 0, 1]);
});
