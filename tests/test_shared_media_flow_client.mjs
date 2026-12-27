import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { clientStateSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import {createMediaContext} from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = messengerAssemblySource;
const peerProfile = readFileSync(new URL('../static/js/peer-profile.js', import.meta.url), 'utf8');
const shared = readFileSync(new URL('../static/js/shared-materials.js', import.meta.url), 'utf8');
const sharedSection = (start, end) => shared.slice(shared.indexOf(start), shared.indexOf(end, shared.indexOf(start)));
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const tick = () => new Promise(setImmediate);

function flowHarness() {
  const requests = [], frames = [], listeners = {}, dialogListeners = {};
  const shell = {scrollTop: 0, scrollHeight: 300, clientHeight: 200, addEventListener(name, fn) {listeners[name] = fn;}};
  const results = {items: [], classList: {toggle() {}}, setAttribute() {}, removeAttribute() {},
    replaceChildren() {this.items = [];}, append(...items) {this.items.push(...items);},
    get childElementCount() {return this.items.length;}};
  const context = createMediaContext({
    AbortController, sharedResults: results, sharedStatus: {}, sharedMore: {dataset: {}},
    sharedDialog: {open: true, addEventListener(name, fn) {dialogListeners[name] = fn;}, querySelector: () => shell},
    sharedRequestToken: 0, sharedController: null, sharedChatId: 7, sharedKind: 'media', sharedBefore: null,
    serverState: {current_user: {id: 1}}, resetPeerProfilePreview() {}, invalidatePeerProfilePages() {}, clearSearchFocus() {}, setSourceResultsContext() {}, app: {querySelector() {}},
    window: {setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame(fn) {frames.push(fn); return frames.length;}, cancelAnimationFrame() {}},
    tr: ru => ru, renderSharedItems: (message, kind, chatId) => [{...message, kind, chatId}],
    renderSharedMessage: (message, kind, chatId) => ({...message, kind, chatId}),
    requestJson: (url, options) => new Promise((resolve, reject) => requests.push({url, options, resolve, reject})),
  });
  context.getState = () => context.serverState;
  vm.runInContext(`${sharedSection('  const loadShared =', '  const openShared =')}
    globalThis.load = loadShared; globalThis.resetSharedMaterials = resetSharedMaterials;`, context);
  return {context, requests, frames, listeners, dialogListeners, shell, results};
}

test('shared media prefetches the following page while the first page is on screen', async () => {
  const {context, requests, frames, results} = flowHarness();
  const first = context.load();
  requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  assert.ok(frames.length, 'a completed page schedules viewport prefetch');
  frames.shift()(); await tick();
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /before=40$/);
  requests[1].resolve({messages: [{id: 30}], next_before: null}); await tick();
  assert.deepEqual(results.items.map(item => item.id), [40, 30]);
});

test('shared next-page requests are deduplicated and do not abort the page already loading', async () => {
  const {context, requests} = flowHarness();
  const first = context.load();
  requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  const next = context.load(true);
  const duplicate = context.load(true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].options.signal.aborted, false);
  requests[1].resolve({messages: [{id: 30}], next_before: null}); await Promise.all([next, duplicate]);
});

test('shared append does not insert a loading banner above the existing media grid', async () => {
  const {context, requests} = flowHarness();
  const first = context.load(); requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  assert.equal(context.sharedStatus.textContent, '');
  const next = context.load(true);
  assert.equal(context.sharedStatus.textContent, '', 'prefetch must not move existing media by adding a status row');
  requests[1].resolve({messages: [{id: 30}], next_before: null}); await next;
});

test('shared prefetch pauses after a failure and preserves explicit retry with the same cursor', async () => {
  const {context, requests, frames, listeners, results} = flowHarness();
  const first = context.load(); requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  const next = context.load(true); requests[1].reject(new TypeError('offline')); await next;
  for (const frame of frames.splice(0)) frame();
  listeners.scroll?.({target: {scrollTop: 200}}); await tick();
  assert.equal(requests.length, 2, 'scroll events must not spin on an offline endpoint');
  const retry = context.load(true); assert.equal(requests[2].url, requests[1].url);
  requests[2].resolve({messages: [{id: 30}], next_before: null}); await retry;
  assert.deepEqual(results.items.map(item => item.id), [40, 30]);
});

test('shared prefetch does not crawl a distant history and resumes near the visible list end', async () => {
  const {context, requests, frames, listeners, shell} = flowHarness();
  shell.scrollHeight = 4000;
  const first = context.load(); requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  frames.shift()(); await tick(); assert.equal(requests.length, 1);
  shell.scrollTop = 3400; listeners.scroll({target: shell}); frames.shift()(); await tick();
  assert.equal(requests.length, 2);
  requests[1].resolve({messages: [{id: 30}], next_before: null}); await tick();
});

test('shared prefetch stops after a bounded empty batch instead of crawling the whole history while idle', async () => {
  const {context, requests, frames, listeners, results} = flowHarness();
  context.sharedKind = 'links';
  const first = context.load();
  for (let i = 0; i < 3; i++) {
    requests[i].resolve({messages: [], next_before: 2000 - i * 500}); await tick();
  }
  await first;
  for (let idleFrame = 0; idleFrame < 10; idleFrame++) {
    listeners.scroll({target: {scrollTop: 0}});
    for (const frame of frames.splice(0)) frame(); await tick();
  }
  assert.equal(requests.length, 3, 'an empty viewport must not produce an unbounded request loop');
  assert.equal(results.items.length, 0);
  assert.equal(context.sharedMore.hidden, false);
  const more = context.load(true);
  assert.match(requests[3].url, /before=1000$/);
  requests[3].resolve({messages: [{id: 20}], next_before: null}); await more;
  assert.equal(results.items[0].id, 20);
});

test('shared pages from a previous account cannot appear after an account switch', async () => {
  const {context, requests, results} = flowHarness();
  const first = context.load(); context.serverState.current_user.id = 2;
  requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  assert.deepEqual(results.items, []);
});

for (const nextUserId of [1, 2]) {
  test(`an authentication boundary clears shared rows and rejects the old request when the next user is ${nextUserId}`, async () => {
    const {context, requests, results} = flowHarness();
    const first = context.load(); requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
    const pending = context.load(true);
    const entry = {hidden: false, dataset: {sharedChatId: '7'}};
    let closedMedia = 0, closedPinterest = 0;
    Object.assign(context, {startupViewGeneration: 0, recordingOwnerEpoch: 0, recorder: null, cancelVoiceRecording() {}, realtimeCursor: 91,
      catchupNotification: {body: 'private old account'}, catchupNotificationTimer: 1,
      remoteTypingByChat: new Map(), resetReadActivity() {},
      resetPinterestSession() { closedPinterest++; },
      typingIndicatorLabel: {textContent: ''}, chatPanel: {classList: {remove() {}}},
      peerProfileUser: {id: 3}, peerProfileDialog: {open: true, close() {this.open = false;}, querySelector: () => entry},
      mediaViewer: {open: true}, getViewerSource: () => ({closest: () => true}), closeMediaViewer() {closedMedia++;},
    });
    vm.runInContext(peerProfile.slice(peerProfile.indexOf('  const resetPeerProfile ='), peerProfile.indexOf('  const getPeerAvatarDetails =')) +
      'globalThis.resetPeerProfile = resetPeerProfile;', context);
    context.sharedDialog.close = function () {this.open = false;};
    context.realtime = context;
    vm.runInContext(`${section('  const resetSharedContext =', '  const { openSearch, closeSearch')}
      ${workflowStateBindings + workflowSection(clientStateSource, "  let stateRequestSequence =", "  const loadState =")} globalThis.reset = resetStateSynchronization;`, context);
    context.reset(); context.serverState.current_user.id = nextUserId;
    assert.equal(requests[1].options.signal.aborted, true);
    assert.equal(context.sharedDialog.open, false); assert.equal(context.peerProfileDialog.open, false);
    assert.equal(closedPinterest, 1);
    assert.equal(closedMedia, 1); assert.equal(entry.hidden, true); assert.equal(entry.dataset.sharedChatId, '');
    assert.deepEqual(results.items, []); assert.equal(context.sharedBefore, null);
    requests[1].resolve({messages: [{id: 30}], next_before: null}); await pending;
    assert.deepEqual(results.items, []);
    vm.runInContext(`globalThis.closed = () => {${sharedSection("  sharedDialog.addEventListener('close', () => {", "  sharedMore.addEventListener('click'").slice("  sharedDialog.addEventListener('close', () => {".length).replace(/\}\);\s*$/, '')}};`, context);
    context.closed();
    assert.equal(vm.runInContext('retainedShared', context), null, 'a deferred close cannot assign the old cache to the next user');
  });
}

test('closing shared media while prefetching keeps the visible page and cancels the pending response', async () => {
  const {context, requests, frames, shell, results} = flowHarness();
  const first = context.load(); requests[0].resolve({messages: [{id: 40}], next_before: 40}); await first;
  shell.scrollTop = 70;
  const next = context.load(true);
  context.sharedDialog.open = false;
  vm.runInContext(`globalThis.close = () => {${sharedSection("  sharedDialog.addEventListener('close', () => {", "  sharedMore.addEventListener('click'").slice("  sharedDialog.addEventListener('close', () => {".length).replace(/\}\);\s*$/, '')}};`, context);
  context.close();
  assert.equal(requests[1].options.signal.aborted, true);
  requests[1].resolve({messages: [{id: 30}], next_before: null}); await next;
  for (const frame of frames.splice(0)) frame();
  assert.deepEqual(results.items.map(item => item.id), [40]);
  assert.equal(context.sharedBefore, 40);
  assert.equal(requests.length, 2);
  const retained = vm.runInContext('retainedShared', context);
  assert.equal(retained.chatId, 7); assert.equal(retained.userId, 1);
});

test('shared media lists every attachment of an album and keeps each source and video download', () => {
  const make = (tag, className = '', textContent = '') => ({tag, className, textContent, dataset: {}, children: [],
    append(...children) {this.children.push(...children);}, setAttribute() {}, classList: {add() {}}});
  const context = createMediaContext({make, tr: ru => ru, getLocale: () => 'ru',
    attachmentPreviewUrl: item => item.url + '?preview=1', attachmentPlaybackUrl: item => item.url + '?playback=1',
    attachmentPreviewImage: () => make('img'), loadImageSource(image, url) {image.src = url;},
    previewableAttachmentKind: mime => mime.startsWith('video/') ? 'video' : 'image', attachmentPreviewLabel: () => 'Фото'});
  vm.runInContext(`${sharedSection('  const sharedAttachments =', '  const loadShared =')}
    globalThis.renderItems = typeof renderSharedItems === 'function' ? renderSharedItems : null;`, context);
  assert.equal(typeof context.renderItems, 'function');
  const attachments = Array.from({length: 9}, (_, i) => ({id: i + 1, name: `${i + 1}.png`, url: `/api/attachments/${i + 1}`, content_type: i === 8 ? 'video/mp4' : 'image/png'}));
  const cards = context.renderItems({id: 70, sender: 'Анна', created_at: '2026-10-12', attachments}, 'media', 7);
  assert.equal(cards.length, 9, 'no +N placeholder may hide the album tail');
  const previews = cards.map(card => card.children[0].children[0]);
  assert.deepEqual(Array.from(previews, item => item.dataset.mediaDownload), attachments.map(item => item.name));
  assert.equal(previews.at(-1).dataset.mediaUrl, '/api/attachments/9?playback=1');
  assert.equal(previews.at(-1).dataset.mediaOriginalUrl, '/api/attachments/9');
  assert.deepEqual(Array.from(cards, card => card.children.at(-1).dataset.sharedMessageId), Array(9).fill(70));
});

test('a malformed provider message does not create a blank shared media tile', () => {
  const context = createMediaContext({sharedAttachments: () => [], renderSharedMessage() {throw new Error('An empty preview must not render');}});
  vm.runInContext(`${sharedSection('  const renderSharedItems =', '  const loadShared =')} globalThis.render = renderSharedItems;`, context);
  assert.equal(context.render({id: 70, body: '__TAKT_GIPHY__:2:{invalid-json'}, 'media', 7).length, 0);
});

test('the shared profile entry opens the profile source chat even when a different chat is active', () => {
  const opened = [], names = {};
  const context = createMediaContext({activeChatId: 8, retainedShared: null, sharedKind: 'media', sharedChatId: null,
    serverState: {current_user: {id: 1}, chats: [{id: 7, title: 'Анна'}, {id: 8, title: 'Борис'}]},
    app: {querySelector: () => names}, sharedDialog: {querySelectorAll: () => [], querySelector: () => ({}), open: true},
    closeFloatingMenus() {}, openAppDialog() {}, loadShared() {opened.push(context.sharedChatId);},
    scheduleSharedMore() {}, sharedMore: {}, sharedStatus: {}, sharedResults: {childElementCount: 0},
  });
  context.getState = () => context.serverState;
  vm.runInContext(`${sharedSection('  const openShared =', "  sharedDialog.addEventListener('close'")} globalThis.open = openShared;`, context);
  context.open(7);
  assert.equal(context.sharedChatId, 7);
  assert.equal(names.textContent, 'Анна');
  assert.deepEqual(opened, [7]);
});

test('a peer profile keeps avatar, blocking and presence while exposing its own media entry', () => {
  const label = {}, entry = {dataset: {}, querySelector: () => label};
  const context = createMediaContext({activeChatId: 8, serverState: {chats: [], current_user: {id: 1}},
    peerProfileDialog: {querySelector: () => entry}, peerProfileAvatar: {}, peerProfileName: {},
    peerProfileDisplayName: {}, peerProfileUsername: {}, peerProfilePresence: {}, peerProfileBio: {},
    peerProfileUser: null, peerBlockButton: {classList: {toggle() {}}},
    positionPeerProfilePanel() {}, startPeerProfilePreview() {},
    tr: ru => ru, showToast() {}, setAvatar() {}, formatPresence: () => 'в сети', openAppDialog() {},
  });
  context.getState = () => context.serverState;
  context.getActiveChatId = () => context.activeChatId;
  const opening = peerProfile.slice(peerProfile.indexOf('  const openPeerProfile ='), peerProfile.indexOf('  const togglePeerBlock ='));
  vm.runInContext(opening + 'globalThis.open = openPeerProfile;', context);
  context.open(null, {id: 7, kind: 'direct', peer_user_id: 3, title: 'Анна', peer_username: 'anna', peer_bio: 'Привет', blocked_by_me: true});
  assert.equal(entry.hidden, false); assert.equal(entry.dataset.sharedChatId, '7');
  assert.equal(context.peerProfileUsername.textContent, '@anna');
  assert.equal(context.peerProfileBio.textContent, 'Привет');
  assert.equal(context.peerBlockButton.textContent, 'Разблокировать');
  assert.equal(context.peerProfilePresence.textContent, 'Вы заблокировали этого пользователя');
  assert.equal(label.textContent, 'Медиа, файлы и ссылки');
  context.tr = (_ru, en) => en;
  context.open(null, {id: 7, kind: 'direct', peer_user_id: 3, title: 'Анна'});
  assert.equal(label.textContent, 'Media, files and links');
  context.open({sender_id: 4, mine: false, sender: 'Сергей'}, {id: 7, kind: 'direct', peer_user_id: 3, title: 'Анна'});
  assert.equal(entry.hidden, true); assert.equal(entry.dataset.sharedChatId, '');
  context.open(null, {id: 7, kind: 'direct', peer_user_id: 1, title: 'Избранное'});
  assert.equal(entry.hidden, true);
});
