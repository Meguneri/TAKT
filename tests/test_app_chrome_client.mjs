import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { initNotificationIndicators } from './helpers/client-workflows.mjs';

function loadModule(name, globals) {
  vm.runInNewContext(readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8'), globals);
  return globals.window;
}

test('only the most recent pending badge is sent after a delayed update, and rejected values can be retried', async () => {
  let completeFirst;
  let rejectNext = false;
  const writes = [];
  const invoke = async (_command, { count }) => {
    writes.push(count);
    if (writes.length === 1) await new Promise(resolve => { completeFirst = resolve; });
    if (rejectNext) throw Error('temporary bridge failure');
  };
  const context = vm.createContext({ window: { __TAURI__: { core: { invoke } } }, serverState: null });
  const { syncAppBadge } = initNotificationIndicators(context);
  const first = syncAppBadge(4);
  await Promise.resolve();
  assert.deepEqual(writes, [4]);
  const second = syncAppBadge(9);
  const clear = syncAppBadge(0);
  completeFirst();
  await Promise.all([first, second, clear]);
  await syncAppBadge(0);
  assert.deepEqual(writes, [4, 0]);
  rejectNext = true;
  await syncAppBadge(2);
  rejectNext = false;
  await syncAppBadge(2);
  assert.deepEqual(writes, [4, 0, 2, 2]);
});

test('tab title writes once per change and drops the previous account sender', () => {
  const titles = [];
  const document = { get title() { return titles.at(-1); }, set title(value) { titles.push(value); } };
  const serverState = { current_user: { id: 1 }, chats: [{ unread_count: 1 }] };
  const context = vm.createContext({ window: {}, document, serverState, tr: (_ru, en) => en });
  const { setLatestTabSender, syncTabNotification } = initNotificationIndicators(context);
  setLatestTabSender('Alice');
  syncTabNotification();
  syncTabNotification();
  serverState.current_user = { id: 2 };
  syncTabNotification();
  syncTabNotification();
  assert.deepEqual(titles, ['(1) Alice · new message — Такт', '(1) new message — Такт']);
});

function chromeHarness() {
  const writes = [], moves = [], toasts = [];
  const windowEvents = new Map(), layoutEvents = new Map();
  const indicator = {};
  const desktop = { prepend(node) { node.parentElement = this; moves.push('desktop'); } };
  const mobile = { prepend(node) { node.parentElement = this; moves.push('mobile'); } };
  indicator.parentElement = desktop;
  const elements = new Map([
    ['.rail-bottom', desktop], ['[data-mobile-update-slot]', mobile], ['[data-update-banner]', indicator],
  ]);
  const insets = { top: 30, bottom: 24, left: 0, right: 0 };
  const mobileLayoutPreference = {
    matches: false,
    addEventListener: (name, callback) => layoutEvents.set(name, callback),
  };
  const document = { documentElement: { style: { setProperty: (key, value) => writes.push([key, value]) } } };
  const window = loadModule('app-chrome', {
    document,
    window: {
      navigator: {},
      matchMedia: () => ({ matches: false }),
      addEventListener: (name, callback) => windowEvents.set(name, callback),
      TaktNativeInsets: {
        isReady: () => true,
        getTop: () => insets.top, getBottom: () => insets.bottom,
        getLeft: () => insets.left, getRight: () => insets.right,
      },
    },
  });
  const profilePopover = { hidden: false }, installAppButton = { hidden: true };
  const chrome = window.TaktAppChrome({
    app: { querySelector: selector => elements.get(selector) }, profilePopover, installAppButton,
    launcherIconChoices: [], mobileLayoutPreference, tr: (_ru, en) => en, showToast: text => toasts.push(text),
  });
  chrome.bindAppChrome();
  return { ...chrome, insets, writes, moves, toasts, windowEvents, layoutEvents, mobileLayoutPreference, profilePopover, installAppButton };
}

test('native safe area updates only changed edges and the same banner follows desktop and mobile layouts', () => {
  const h = chromeHarness();
  assert.equal(h.writes.length, 4);
  h.windowEvents.get('resize')();
  assert.equal(h.writes.length, 4);
  h.insets.bottom = 0;
  h.windowEvents.get('takt-native-insets')();
  assert.deepEqual(h.writes.slice(4), [['--takt-native-safe-bottom', '0px']]);
  h.insets.top = -1;
  h.windowEvents.get('resize')();
  assert.equal(h.writes.length, 5);
  h.mobileLayoutPreference.matches = true;
  h.layoutEvents.get('change')();
  h.layoutEvents.get('change')();
  h.mobileLayoutPreference.matches = false;
  h.layoutEvents.get('change')();
  assert.deepEqual(h.moves, ['mobile', 'desktop']);
});

test('the web installation button consumes one prompt and hides until a new prompt is available', async () => {
  const h = chromeHarness();
  let prompted = 0;
  const showPrompt = h.windowEvents.get('beforeinstallprompt');
  showPrompt({
    preventDefault() {},
    prompt: async () => { prompted++; },
    userChoice: Promise.resolve({ outcome: 'accepted' }),
  });
  assert.equal(h.installAppButton.hidden, false);
  await Promise.all([h.installApp(), h.installApp()]);
  assert.equal(prompted, 1);
  assert.equal(h.profilePopover.hidden, true);
  assert.equal(h.installAppButton.hidden, true);
  assert.deepEqual(h.toasts, ['App installed']);
  showPrompt({ preventDefault() {}, prompt: async () => { throw Error('prompt unavailable'); } });
  await h.installApp();
  assert.equal(h.toasts.at(-1), 'Could not open the app installer');
});
