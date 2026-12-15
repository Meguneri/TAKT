import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const window = { matchMedia: () => ({ matches: false }) };
const context = vm.createContext({ window, navigator: { locks: { request: (_, __, run) => run({}) } } });
for (const name of ['conversation-cache', 'realtime-messages', 'outbox-messages', 'outbox-queue']) {
  vm.runInContext(readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8'), context);
}

const reaction = { emoji: '❤️', count: 1, mine: true, users: [{ id: 3 }] };
const row = id => ({ id, chat_id: 7, body: 'before', mine: true, reactions: [], read_at: 'read', delivered_at: 'delivered' });
function harness(operation, response, { active = 7, focus = 0, switchAccount = false } = {}) {
  const item = { type: 'operation', chatId: 7, userId: 3, operation, clientId: 'first', status: 'queued',
    url: '/api/messages/50' + (operation === 'reaction' ? '/reactions' : ''), createdAt: '2026-12-01T10:00:00Z',
    payload: operation === 'reaction' ? { emoji: reaction.emoji, active: true } : { body: 'edited' } };
  const original = { chat: { id: 7 }, messages: Array.from({ length: 200 }, (_, i) => row(i + 1)),
    focus_message_id: focus, next_before: 1, next_after: focus ? 200 : null, pinned_messages: [row(50)] };
  original.messages[51].reply = { id: 50, body: 'before', quote: 'before' };
  const conversationCache = new Map([[7, original]]), stored = new Map([[item.clientId, item]]);
  const rendered = [], discarded = [], persisted = [];
  let userId = 3;
  const deps = {
    compareMessagesChronologically: (a,b) => a.id - b.id, conversationCache, conversationDirty: new Set(), conversationCacheLimit: 12,
    getState: () => ({ current_user: { id: userId } }), getChatId: () => active, getRenderedChatId: () => active,
    optimisticMessagesByChat: new Map(), failedSendsByChat: new Map(), outboxOperationsByChat: new Map(),
    persistConversationSnapshot: async page => persisted.push(page),
    discardConversationView: id => discarded.push(id), markInlineMessageDraftDeleted() {},
    renderMessages: (page, preserve) => rendered.push({ page, preserve }),
  };
  const { rememberConversation } = window.TaktConversationCache(deps);
  const { removeConversationMessage } = window.TaktRealtimeMessages({ ...deps, rememberConversation });
  const outbox = window.TaktOutboxMessages({ ...deps, rememberConversation, removeConversationMessage });
  outbox.registerOutboxOperation(item);
  const queue = window.TaktOutboxQueue({
    ...deps, ...outbox, app: { classList: { contains: () => true } },
    isPaused: () => false, canReachServer: () => true, pendingSendsByChat: new Map(), cancelledUploadIds: new Set(),
    listOutboxItems: async () => [...stored.values()], putOutboxItem: async () => {},
    sendOutboxItem: async () => response,
    deleteOutboxItem: async item => {
      stored.delete(item.clientId);
      if (switchAccount) userId = 4;
    },
    markComposerDraftSynced() {}, releaseOutboxPreview() {}, loadState: async () => {},
    // A normal refresh can only fetch IDs 121..200. It cannot repair row 50.
    openChat: async () => {},
  });
  return { ...deps, ...outbox, ...queue, original, item, rendered, discarded, persisted, current: () => conversationCache.get(7) };
}

test('an acknowledged reaction outside the latest page survives a repaint and a newer tap wins', async () => {
  const h = harness('reaction', { message: { ...row(50), reactions: [reaction], read_at: null, delivered_at: null } });
  h.original.messages[49].body = 'edited on another device';
  h.conversationDirty.add(7);
  h.registerOutboxOperation({ ...h.item, clientId: 'second', createdAt: '2026-12-01T10:00:01Z',
    payload: { emoji: reaction.emoji, active: false } });
  await h.flushOutbox();
  const current = h.current().messages[49];
  assert.equal(current.reactions[0]?.mine, true);
  assert.equal(current.read_at, 'read');
  assert.equal(current.body, 'edited on another device');
  assert.equal(h.applyOutboxOperations(current, 7).reactions.length, 0);
  assert.equal(h.original.messages[49].reactions.length, 0);
  assert.equal(h.original.messages[48], h.current().messages[48]);
  assert.equal(h.persisted.at(-1), h.current());
  assert.equal(h.rendered.at(-1)?.preserve, true);
  assert.ok(h.conversationDirty.has(7));
});

test('an edit updates an inactive conversation without opening it or replacing newer reactions', async () => {
  const h = harness('edit', { message: { ...row(50), body: 'edited', edited_at: '2026-12-01T10:00:00Z' } }, { active: 8 });
  h.original.messages[49].reactions = [reaction];
  await h.flushOutbox();
  assert.equal(h.current().messages[49].body, 'edited');
  assert.equal(h.current().messages[49].reactions[0], reaction);
  assert.equal(h.current().pinned_messages[0].body, 'edited');
  assert.equal(h.current().messages[51].reply.body, 'edited');
  assert.equal(h.current().messages[51].reply.quote, 'before');
  assert.deepEqual(h.discarded, [7]);
  assert.equal(h.rendered.length, 0);
});

test('a confirmed deletion removes a stale row restored during the request, its pin and reply preview', async () => {
  const h = harness('delete', { ok: true, id: 50 }, { focus: 50 });
  await h.flushOutbox();
  assert.equal(h.current().messages.some(m => m.id === 50), false);
  assert.equal(h.current().messages.find(m => m.id === 52).reply, null);
  assert.equal(h.current().pinned_messages.length, 0);
  assert.equal(h.current().focus_message_id, 0);
});

test('operation acknowledgements never insert missing rows or overwrite a different chat or ID', async () => {
  for (const message of [row(50), { ...row(50), chat_id: 9 }, row(60)]) {
    const h = harness('reaction', { message: { ...message, reactions: [reaction] } }, { focus: 170 });
    if (message.chat_id === 7 && message.id === 50) h.original.messages = h.original.messages.slice(120);
    await h.flushOutbox();
    assert.equal(h.current(), h.original);
    assert.equal(h.rendered.length, 0);
    assert.equal(h.persisted.length, 0);
  }
});

test('a late edit cannot overwrite a newer edit or a different account after durable storage resolves', async () => {
  for (const switchAccount of [false, true]) {
    const h = harness('edit', { message: { ...row(50), body: 'edited', edited_at: '2026-12-01T10:00:00Z' } }, { switchAccount });
    if (!switchAccount) h.original.messages[49].edited_at = '2026-12-01T10:00:01Z';
    await h.flushOutbox();
    assert.equal(h.current(), h.original);
    assert.equal(h.rendered.length, 0);
    assert.equal(h.persisted.length, 0);
  }
});

test('a hidden chat discards the pending view and repaints an acknowledgement received during closing', () => {
  const h = harness('reaction', {}, { active: null });
  assert.equal(h.applyConfirmedOutboxResponse({chatId:7,type:'attachment'}, {message:row(201)}),true);
  assert.equal(h.current().messages.at(-1).id,201);
  assert.deepEqual(h.discarded,[7]);
  assert.ok(h.conversationDirty.has(7));
  assert.equal(h.rendered.length,0);
});
