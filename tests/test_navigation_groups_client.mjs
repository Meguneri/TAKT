import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = (name) => readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8');
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const element = (_tag, _style, text = '') => ({
  textContent: text, hidden: false, dataset: {}, children: [], listeners: {},
  append(...nodes) { this.children.push(...nodes); },
  replaceChildren(...nodes) { this.children = nodes; },
  addEventListener(type, handler) { this.listeners[type] = handler; },
});

test('group member responses stay with the group that initiated the request', async () => {
  let chatId = 7;
  let epoch = 1;
  const add = { disabled: false };
  const form = { ...element(), querySelector: () => add, elements: { username: { value: '@friend' } }, reset() {} };
  const dialog = { ...element(), open: false, close() { this.open = false; this.listeners.close(); } };
  const memberList = element();
  const title = element();
  const invite = element();
  const error = element();
  const app = { querySelector: (selector) => ({ '#group-title': title, '[data-action="create-invite"]': invite, '[data-group-error]': error })[selector] };
  const requests = [];
  const notices = [];
  const window = {};
  vm.runInNewContext(read('group-members'), { window });
  const ui = window.TaktGroupMembers({
    app, groupDialog: dialog, memberList, memberAddForm: form, groupModeration: element(),
    getChatId: () => chatId, getNavigationEpoch: () => epoch, getSessionGeneration: () => 3, getUserId: () => 1,
    make: element, makeAvatar: element, tr: (ru) => ru, closeFloatingMenus() {}, loadGroupModeration() {},
    openAppDialog: (target) => { target.open = true; }, showToast: (notice) => notices.push(notice),
    requestJson: (path, options) => {
      const pending = deferred();
      requests.push({ path, options, ...pending });
      return pending.promise;
    },
  });
  const payload = (id, name) => ({
    chat: { id, title: name }, current_role: 'admin',
    members: [{ id: 2, username: 'friend', role: 'member', display_name: 'Друг' }],
  });
  ui.bindGroupMembers();
  const oldOpen = ui.openGroup();
  await ui.openGroup();
  assert.equal(requests.length, 1, 'Repeated clicks share the pending open');
  chatId = 8;
  epoch++;
  const newOpen = ui.openGroup();
  requests[1].resolve(payload(8, 'Вторая группа'));
  await newOpen;
  requests[0].resolve(payload(7, 'Первая группа'));
  await oldOpen;
  assert.equal(title.textContent, 'Вторая группа');
  assert.equal(dialog.open, true);
  assert.equal(memberList.children.length, 1);

  const remove = memberList.children[0].children.at(-1);
  const removal = ui.updateMember(remove);
  assert.equal(remove.disabled, true);
  assert.equal(requests.at(-1).path, '/api/chats/8/members/2');
  assert.equal(requests.at(-1).options.method, 'DELETE');
  dialog.close();
  chatId = 7;
  epoch++;
  requests.at(-1).resolve({});
  await removal;
  assert.equal(requests.length, 3, 'A late removal does not refetch a different open chat');
  assert.deepEqual(notices, []);
  const revokedOpen = ui.openGroup();
  await ui.syncGroupPolicy(7, 'access-revoked');
  requests.at(-1).resolve(payload(7, 'Ранее доступная группа'));
  await revokedOpen;
  assert.equal(dialog.open, false, 'Access was revoked before the member list arrived');
});

test('moderation keeps rendered content during refresh and drops a previous group response', async () => {
  const list = element();
  const count = element();
  const invites = element();
  const app = { querySelector: (selector) => ({ '[data-moderation-list]': list, '[data-moderation-count]': count, '[data-invite-list]': invites })[selector] };
  const window = {};
  let group = { chatId: 7 };
  let pending;
  vm.runInNewContext(read('group-moderation'), { window });
  const { loadGroupModeration } = window.TaktGroupModeration({
    app, groupModeration: element(), getGroupContext: () => group, tr: (ru) => ru, make: element,
    requestJson: () => { pending = deferred(); return pending.promise; },
  });
  const first = loadGroupModeration();
  assert.match(list.children[0].textContent, /Загружаем/);
  pending.resolve({ reports: [], invites: [] });
  await first;
  const rendered = list.children[0];
  const outdated = loadGroupModeration();
  const oldResponse = pending;
  assert.equal(list.children[0], rendered);
  group = { chatId: 8 };
  const next = loadGroupModeration();
  const loading = list.children[0];
  oldResponse.resolve({ reports: [], invites: [] });
  await outdated;
  assert.equal(list.children[0], loading);
  pending.resolve({ reports: [], invites: [] });
  await next;
  assert.match(list.children[0].textContent, /Новых жалоб нет/);
});

test('cache settings share an in-flight scan, count legacy entries and ignore stale results after clearing', async () => {
  const hint = element();
  const bytes = element();
  const notices = [];
  let scans = 0;
  let entries = ['legacy', 'recorded'];
  const stale = deferred();
  const result = element();
  const app = { dataset: {}, querySelector: selector => ({
    '[data-cache-current]':bytes, '[data-cache-settings-hint]':hint, '[data-cache-result]':result,
  }[selector]) };
  const window = { caches: {
    async keys() { return ['takt-static-v1', 'unrelated']; },
    async open() {
      scans++;
      const keys = entries;
      return {
        keys: async () => keys,
        match: async (key) => key === 'legacy' ? {
          headers: { get: () => null }, blob: () => stale.promise,
        } : {
          headers: { get: () => '7' }, blob() { assert.fail('known-size assets do not read their bodies'); },
        },
      };
    },
    async delete(name) { assert.equal(name, 'takt-static-v1'); entries = []; },
  } };
  vm.runInNewContext(read('cache-settings'), { window, navigator: { storage: { estimate: async () => ({ usage: 30 }) } } });
  const settings = window.TaktCacheSettings({
    app, tr: (ru) => ru, formatSize: String, getMediaPreviewBytes: () => 5,
    clearReadyMediaPreviews() {}, clearVideoThumbnails() {},
    requestOutboxJson: async (path) => { assert.equal(path, '/api/cache/clear'); },
    showToast: (notice) => notices.push(notice),
  });
  const old = settings.refreshCacheSettingsHint();
  assert.equal(settings.refreshCacheSettingsHint(), old);
  await new Promise(setImmediate);
  assert.equal(scans, 1);
  const button = { disabled: false };
  await settings.clearCache(button);
  assert.equal(scans, 2);
  assert.equal(bytes.textContent, '5');
  assert.equal(button.disabled, false);
  stale.resolve({ size: 19 });
  await old;
  assert.equal(bytes.textContent, '5', 'Old measurement cannot overwrite post-clear values');
  assert.match(hint.textContent, /Служебный кэш: 0/);
  assert.match(result.textContent, /Кэш очищен/);
  assert.equal(notices.length, 1);

  entries = ['legacy', 'recorded'];
  await settings.refreshCacheSettingsHint();
  assert.equal(bytes.textContent, '31', 'Legacy size, recorded size and previews all count');
});

test('mobile navigation keeps visual and accessible selection aligned without replaying the transition', () => {
  const navButton = (view) => {
    const attributes = new Map();
    const classes = new Map();
    return { dataset: { view }, setAttribute: (key, value) => attributes.set(key, value), removeAttribute: (key) => attributes.delete(key),
      classList: { toggle: (key, value) => classes.set(key, value) }, attributes, classes };
  };
  const chats = navButton('chats');
  const feeds = navButton('feeds');
  const settings = navButton();
  const pinterest = navButton();
  const panel = navButton();
  const app = { querySelectorAll: () => [chats, feeds], querySelector: (selector) => selector === '.list-panel' ? panel : settings };
  const profilePopover = { hidden: true };
  const settingsDialog = { open: false };
  const window = {};
  let view = 'chats', renders = 0, transitions = 0;
  vm.runInNewContext(read('view-navigation'), { window });
  const navigation = window.TaktViewNavigation({
    app, list: {}, listHeader: { dataset: {} }, title: {}, eyebrow: {}, attention: {}, filterRow: {}, caughtUp: {},
    settingsDialog, profilePopover, pinterestEntry: pinterest, mobileLayoutPreference: { matches: true },
    getView: () => view, setView: (value) => { view = value; }, isPinterestActive: () => false,
    renderFeeds: () => { renders++; }, animateCollection: () => { transitions++; }, playMotion() {}, tr: (ru) => ru,
  });
  navigation.switchView('feeds');
  navigation.switchView('feeds');
  assert.equal(renders, 2);
  assert.equal(transitions, 1);
  assert.equal(feeds.attributes.get('aria-current'), 'page');
  settingsDialog.open = true;
  navigation.syncNavigationSemantics();
  assert.equal(settings.attributes.get('aria-current'), 'page');
  assert.equal(feeds.attributes.has('aria-current'), false);
  assert.equal(feeds.classes.get('is-active'), false);
  settingsDialog.open = false;
  navigation.syncNavigationSemantics();
  assert.equal(feeds.attributes.get('aria-current'), 'page');
});
