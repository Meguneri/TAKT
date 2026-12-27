import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const window = {};
for (const name of ['message-forwarding', 'conversation-commands']) {
  vm.runInNewContext(readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8'),
    {window, crypto: {randomUUID: () => 'unique-id'}});
}

const message = {id: 31, chat_id: 5, body: 'Встречаемся у вокзала'};
function fixture(request, onSaved) {
  const state = {current_user: {id: 2}, chats: [
    {id: 3, title: 'Избранное'}, {id: 4, saved: true}, {id: 5, feed_key: 'news', read_only: true},
  ]};
  const navigation = {activeChatId: 5};
  const session = {serverState: state, startupViewGeneration: 1};
  const calls = [], notices = [], conversationDirty = new Set();
  const element = () => ({dataset: {}, append() {}, replaceChildren() {}, querySelectorAll: () => [],
    close: () => calls.push('close')});
  const api = window.TaktMessageForwarding({
    app: {querySelector: element}, getState: () => state, getActiveChatId: () => navigation.activeChatId,
    getSessionGeneration: () => session.startupViewGeneration, conversationDirty, onSaved,
    tr: ru => ru, make: element, makeAvatar: element, formatPresence: () => '',
    requestJson: async (url, options) => {
      calls.push([url, options.method, options.body ? JSON.parse(options.body) : undefined]);
      return request?.(url, options.method) ?? {message: {chat_id: 4, id: 65}};
    },
    openAppDialog: () => calls.push('open'), loadState: async render => calls.push(['load', render]),
    navigateToChat: async id => calls.push(['navigate', id]),
    showToast: (text,options) => { calls.push(text); notices.push({text,options}); },
  });
  return {...api, state, session, navigation, conversationDirty, calls, notices};
}

test('saving shows only the star and removing a copy anchors its notice to the source', async () => {
  const stars = [];
  const h = fixture(undefined, m => stars.push(m.id));
  assert.equal(await h.saveMessage(message), true);
  assert.deepEqual(stars,[message.id]);
  assert.equal(h.notices.length,0);
  assert.equal(await h.saveMessage(message), false);
  assert.deepEqual(stars,[message.id]);
  assert.equal(h.notices.length,1);
  assert.equal(h.notices[0].text,'Удалено из «Избранного»');
  assert.equal(h.notices[0].options.avoidMessageId,message.id);
});

test('only a confirmed save in the same chat can launch its star, once per request', async () => {
  let complete;
  const effects = [];
  const h = fixture(() => new Promise(resolve => {complete = resolve;}), m => effects.push(m.id));
  const send = h.saveMessage(message);
  await h.saveMessage(message);
  assert.deepEqual(effects, []);
  complete(); await send;
  assert.deepEqual(effects, [31]);
  const late = h.saveMessage(message);
  h.navigation.activeChatId = 3;
  complete(); await late;
  assert.deepEqual(effects, [31]);
  assert.equal(h.conversationDirty.has(4), true);
  const offline = fixture(() => {throw Error('offline');}, () => effects.push('offline'));
  await offline.saveMessage(message);
  assert.deepEqual(effects, [31]);
});

test('regular forwarding still opens the chosen destination, even when explicitly forwarding to Saved', async () => {
  for (const chat of [3, 4]) {
    const h = fixture();
    h.openForwardDialog(message);
    await h.forwardToChat(chat);
    assert.deepEqual(h.calls, ['open', ['/api/messages/31/forward', 'POST', {chat_id: chat, client_id: 'unique-id'}],
      'close', ['load', true], ['navigate', chat], 'Сообщение переслано']);
  }
});

test('save a post to the owner chat in place, ignoring double activation and lookalike chat names', async () => {
  const h = fixture();
  await Promise.all([h.saveMessage(message), h.saveMessage(message)]);
  assert.deepEqual(h.calls, [['/api/messages/31/forward', 'POST', {chat_id: 4, client_id: 'unique-id'}]]);
  assert.deepEqual([...h.conversationDirty], [4]);
  assert.equal(h.navigation.activeChatId, 5);
  h.navigation.activeChatId = 3;
  assert.equal(h.canSaveMessage({...message, chat_id: 3, attachment: {id: 8}}), true);
});

test('the message menu names the destination and keeps the separate media collection command', () => {
  const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
  assert.match(html, /data-action="menu-save"[^>]*>Добавить в избранное<\/button>/);
  assert.match(html, /data-action="menu-favorite"[^>]*data-media-message/);
});

test('the same action saves text, attachments, voice, GIFs and stickers as messages even when favorited in the picker', async () => {
  for (const content of [
    {kind: 'text'}, {attachment: {id: 17}}, {kind: 'voice', attachment: {kind: 'voice', id: 14}},
    {media: {kind: 'gif', provider: 'giphy', provider_id: 'gif-1'}},
    {media: {kind: 'sticker', provider: 'takt', provider_id: 'hots-arthas'}},
  ]) {
    const h = fixture();
    const source = {...message, ...content};
    assert.equal(h.canSaveMessage(source), true);
    await h.saveMessage(source);
    assert.deepEqual(h.calls[0], ['/api/messages/31/forward', 'POST', {chat_id: 4, client_id: 'unique-id'}]);
    assert.equal(h.navigation.activeChatId, 5);
  }
});

test('save is unavailable inside Saved and on stale or local messages', async () => {
  const h = fixture();
  for (const change of [{deleted: true}, {pending: true}, {failed: true}, {kind: 'system'}, {id: -2},
    {provisional: true}, {chat_id: 3}]) {
    assert.equal(h.canSaveMessage({...message, ...change}), false);
    await h.saveMessage({...message, ...change});
  }
  h.navigation.activeChatId = 4;
  await h.saveMessage({...message, chat_id: 4});
  h.navigation.activeChatId = 5;
  h.state.chats.splice(1, 1);
  await h.saveMessage(message);
  assert.deepEqual(h.calls, []);
});

test('save failures allow retry and an old response cannot affect a new account', async () => {
  let reject = true;
  const h = fixture(() => { if (reject) throw new Error('Нет связи'); });
  await h.saveMessage(message);
  assert.equal(h.calls.at(-1), 'Нет связи');
  assert.equal(h.conversationDirty.size, 0);
  reject = false;
  const retry = h.saveMessage(message);
  h.session.startupViewGeneration++;
  await retry;
  assert.equal(h.calls.length, 3);
  assert.equal(h.conversationDirty.size, 0);
});

test('only copies in Saved can open the exact source and missing membership leaves the copy open', () => {
  const h = fixture();
  const saved = {id: 65, chat_id: 4, forward: {id: 31, chat_id: 5}};
  const commands = window.TaktConversationCommands({
    ...h, messagesById: new Map([['65', saved]]), tr: ru => ru, closeFloatingMenus() {},
    navigateToSource: (kind, chat, id) => h.calls.push([kind, chat, id]), showToast: text => h.calls.push(text),
  });
  const target = {closest: () => ({dataset: {messageId: '65'}})};
  commands['open-saved-source'](target);
  assert.deepEqual(h.calls, []);
  h.navigation.activeChatId = 4;
  commands['open-saved-source'](target);
  assert.deepEqual(h.calls, [['saved', 5, 31]]);
  h.state.chats.pop();
  commands['open-saved-source'](target);
  assert.equal(h.calls.at(-1), 'Оригинал недоступен');
});

test('if an original disappears after rendering Saved, recover the copy unless another action superseded the jump', async () => {
  for (const superseded of [false, true]) {
    const h = fixture();
    const copy = {id: 65, chat_id: 4, forward: {id: 31, chat_id: 5}};
    h.navigation.activeChatId = 4;
    h.navigation.historyNavigationEpoch = 0;
    const commands = window.TaktConversationCommands({
      ...h, messagesById: new Map([['65', copy]]), tr: ru => ru, closeFloatingMenus() {},
      navigateToSource: async (kind, chat, id) => {
        h.navigation.activeChatId = chat;
        h.navigation.historyNavigationEpoch++;
        h.calls.push([chat, id]);
        return chat === 5 ? null : {chat: {id: chat}};
      },
      showToast: text => h.calls.push(text),
    });
    const result = commands['open-saved-source']({closest: () => ({dataset: {messageId: '65'}})});
    if (superseded) h.navigation.historyNavigationEpoch++;
    await result;
    assert.deepEqual(h.calls, superseded ? [[5, 31]] : [[5, 31], [4, 65], 'Оригинал недоступен']);
  }
});

function control() {
  const classes = new Set();
  return {labels:{}, classList: {toggle: (name, on) => on ? classes.add(name) : classes.delete(name), contains: name => classes.has(name)},
    setAttribute(name, val) {this.labels[name] = val;}};
}

test('a saved post can be removed from its source menu, then saved again without moving the reader', async () => {
  const h = fixture((_url, method) => method === 'GET' ? {copy_id: 65} : undefined);
  const button = control();
  await h.syncSavedAction(message, button);
  assert.equal(button.textContent, 'Удалить из избранного');
  await h.saveMessage(message);
  assert.deepEqual(h.calls[1].slice(0,2), ['/api/messages/31/saved?copy_id=65', 'DELETE']);
  assert.equal(button.textContent, 'Добавить в избранное');
  await h.saveMessage(message);
  assert.equal(button.textContent, 'Удалить из избранного');
  assert.equal(h.navigation.activeChatId, 5);
  assert.deepEqual([...h.conversationDirty], [4]);
});

test('late private lookup cannot repurpose the photo button for the next photo', async () => {
  let resolve;
  const h = fixture(url => url.includes('/31/') ? new Promise(done => {resolve=done;}) : {copy_id:null});
  const button = control();
  const first = h.syncSavedAction(message, button, true);
  await h.syncSavedAction({...message,id:32}, button, true);
  resolve({copy_id:65}); await first;
  assert.equal(button.labels['aria-label'], 'Добавить в избранное');
  assert.equal(button.classList.contains('is-saved'), false);
  assert.equal(button.disabled, false);
});

test('an open viewer recovers from a save made on a second device without deleting it', async () => {
  let current = 65;
  const h = fixture((url, method) => {
    if (method === 'GET') return {copy_id:current};
    if (url.endsWith('=65')) throw Object.assign(new Error('Избранное изменилось'), {status:409});
  });
  const button = control();
  await h.syncSavedAction(message, button, true);
  current = 92;
  await h.saveMessage(message);
  assert.equal(h.calls.filter(c => c[1] === 'DELETE').length, 1);
  assert.equal(button.labels['aria-pressed'], 'true');
  assert.equal(button.disabled, false);
  await h.saveMessage(message);
  assert.ok(h.calls.some(c => c[0] === '/api/messages/31/saved?copy_id=92' && c[1] === 'DELETE'));
  assert.equal(button.labels['aria-pressed'], 'false');
});

test('a forward uses the target group admission shown in the selection dialog', async () => {
  const h = fixture();
  h.state.chats.push({ id: 9, kind: 'group', events_after: 40 });
  h.openForwardDialog(message);
  h.state.chats.at(-1).events_after = 53;
  await h.forwardToChat(9);
  assert.ok(h.calls.some(call => call[0] === '/api/messages/31/forward?events_after=40' && call[2]?.chat_id === 9));
});
