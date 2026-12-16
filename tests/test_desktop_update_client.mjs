import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../native-shell/app-updates.js', import.meta.url), 'utf8');

const tick = () => new Promise((resolve) => setImmediate(resolve));

const harness = ({ userAgent = 'Takt Windows', checkResult = null, checkError = null, installError = null } = {}) => {
  const calls = [];
  class Channel { onmessage = null; }
  const listeners = new Map();
  const context = vm.createContext({
    navigator: { userAgent },
    document: { hidden: false, documentElement: { dataset: { shellVersion: '0.8.39' } } },
    window: {
      __TAURI__: { core: {
        Channel,
        invoke: async (command, payload = {}) => {
          calls.push({ command, payload });
          if (command === 'desktop_update_check') {
            if (checkError) throw new Error(checkError);
            if (!checkResult) return null;
            payload.onEvent.onmessage({ event: 'started', data: { contentLength: 100 } });
            payload.onEvent.onmessage({ event: 'progress', data: { chunkLength: 25 } });
            payload.onEvent.onmessage({ event: 'progress', data: { chunkLength: 75 } });
            payload.onEvent.onmessage({ event: 'finished' });
            return checkResult;
          }
          if (command === 'desktop_update_install') {
            if (installError) throw new Error(installError);
          }
        },
      } },
      dispatchEvent: (event) => listeners.get(event.type)?.forEach((listener) => listener(event)),
      addEventListener: (type, listener) => listeners.set(type, [...(listeners.get(type) || []), listener]),
      setTimeout,
    },
    Event,
    JSON,
  });
  vm.runInContext(source, context);
  return { bridge: context.window.TaktAppUpdates, calls, tick, document: context.document };
};

test('desktop updater checks through native code and exposes no package URL to JavaScript', async () => {
  const h = harness({ checkResult: { version: '0.8.40', currentVersion: '0.8.39' } });
  assert.ok(h.bridge);
  h.bridge.checkForUpdate(true);
  await tick();
  assert.deepEqual(h.calls.map((call) => call.command), ['desktop_update_check']);
  assert.deepEqual(JSON.parse(h.bridge.getState()), {
    status: 'ready', error: '', progress: 100, installed_version: '0.8.39', version: '0.8.40',
  });
  assert.equal('url' in JSON.parse(h.bridge.getState()), false);
});

test('desktop updater reports bounded progress and delegates installation to the signed native updater', async () => {
  const h = harness({ checkResult: { version: '0.8.40', currentVersion: '0.8.39' } });
  h.bridge.checkForUpdate(true); await tick();
  h.bridge.checkForUpdate(true);
  h.calls[0].payload.onEvent.onmessage({ event:'progress', data:{chunkLength:1} });
  assert.equal(JSON.parse(h.bridge.getState()).status, 'ready');
  assert.equal(h.calls.length, 1);
  h.bridge.installUpdate(); h.bridge.installUpdate(); await tick();
  assert.equal(h.calls[1].payload.version, '0.8.40');
  assert.deepEqual(h.calls.map((call) => call.command), ['desktop_update_check', 'desktop_update_install']);
  const state = JSON.parse(h.bridge.getState());
  assert.equal(state.progress, 100);
  assert.equal(state.status, 'installing');
});

test('desktop updater is absent on Android so its existing verified APK bridge remains authoritative', () => {
  const h = harness({ userAgent: 'Android' });
  assert.equal(h.bridge, undefined);
  assert.deepEqual(h.calls, []);
});

test('desktop updater surfaces authentication and signature failures without retaining an unverified version', async () => {
  const auth = harness({ checkError: 'Authentication is required for updates' });
  auth.bridge.checkForUpdate(true); await tick();
  assert.equal(JSON.parse(auth.bridge.getState()).error, 'auth');

  const invalid = harness({ checkResult: { version: '0.8.40', currentVersion: '0.8.39' }, checkError: 'Signature verification failed' });
  invalid.bridge.checkForUpdate(true); await tick();
  invalid.bridge.installUpdate(); await tick();
  assert.equal(invalid.calls.length, 1);
  assert.deepEqual(JSON.parse(invalid.bridge.getState()), {
    status: 'error', error: 'invalid', progress: 0, installed_version: '0.8.39', version: '',
  });
});

test('failed restart can reuse the verified package without another download', async () => {
  const h = harness({checkResult:{version:'1.0.1'},installError:'installer failed'});
  h.bridge.checkForUpdate(); await tick();
  h.bridge.installUpdate(); await tick();
  assert.equal(JSON.parse(h.bridge.getState()).status, 'ready');
  h.bridge.installUpdate(); await tick();
  assert.deepEqual(h.calls.map(c=>c.command), ['desktop_update_check','desktop_update_install','desktop_update_install']);
});

test('background check keeps the restart action locked until signature verification resolves', async () => {
  let verify;
  const h = harness({checkResult: new Promise(resolve => { verify = resolve; })});
  h.document.hidden = true;
  h.bridge.checkForUpdate();
  assert.equal(JSON.parse(h.bridge.getState()).status, 'verifying');
  h.bridge.installUpdate();
  h.bridge.checkForUpdate(true);
  assert.equal(h.calls.length, 1);
  verify({version:'0.8.40'});
  await tick();
  assert.equal(JSON.parse(h.bridge.getState()).status, 'ready');
  assert.equal(h.calls.length, 1);
});
