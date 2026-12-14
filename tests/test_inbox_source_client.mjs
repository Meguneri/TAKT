import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scripts = ['inbox-list', 'message-navigation', 'messenger-interactions', 'conversation-gestures']
  .map(name => readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8')).join('\n');
const noop = () => {};

function element(tag, className = '') {
  return {
    tag, className, dataset: {}, children: [], classList: { add: noop, remove: noop },
    attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute: noop, querySelector: () => null, querySelectorAll: () => [],
    append(...items) { for (const child of items) { child.parent = this; this.children.push(child); } },
    replaceChildren(...items) { this.children = []; this.append(...items); },
    matches(rule) {
      if (rule === '[data-action]') return Boolean(this.dataset.action);
      if (rule === '.inbox-card[data-chat-id]') return this.className.includes('inbox-card') && this.dataset.chatId;
      return rule === this.tag;
    },
    closest(selector) {
      for (let node = this; node; node = node.parent) {
        if (selector.split(',').some(rule => node.matches(rule.trim()))) return node;
      }
      return null;
    },
  };
}

function harness({ mobile = false, status = 'later', messageId = 91, openSource = () => ({}) } = {}) {
  const handlers = new Map(), opened = [], actions = [], toasts = [];
  let generation = 1;
  const surface = name => Object.assign(element('div'), {
    addEventListener(type, fn, capture) { handlers.set(name + ':' + type + (capture === true ? ':capture' : ''), fn); },
  });
  const app = surface('app'), list = surface('list');
  const item = { id: 8, chat_id: 7, message_id: messageId, kind: 'reply', status, body: 'Post' };
  const inbox = [item];
  const ctx = vm.createContext({
    window: { clearTimeout: noop }, app, list, document: surface('document'), mobileLayoutPreference: { matches: mobile },
    attention: element('div'), filterRow: {}, caughtUp: {}, getState: () => ({ inbox }),
    getInboxFilter: () => status === 'later' ? 'later' : 'all', getActiveChatId: () => 7, getSessionGeneration: () => generation,
    make: element, tr: ru => ru, formatTime: noop, formatReminder: noop, messageSummaryText: i => i.body,
    captureListAvatars: noop, reuseListAvatar: () => element('span'), syncAttentionIndicator: noop,
    handleComposerAttachmentClick: () => false, handleMessageTap: () => false, handleMediaPickerKey: () => false,
    handleMediaPickerClick: noop, handleAction: action => { if (action) actions.push(action); }, closeSearch: noop,
    isPinterestActive: () => false, showToast: text => toasts.push(text),
    openChat(chatId, preserve, reveal, manual, focus) {
      opened.push([chatId, focus]);
      return focus ? openSource() : {};
    },
  });
  vm.runInContext(scripts, ctx);
  Object.assign(ctx, ctx.window.TaktMessageNavigation(ctx));
  const interactions = ctx.window.TaktMessengerInteractions(ctx);
  const gestures = ctx.window.TaktChatCardGestures({ ...ctx, openInboxSource: interactions.openInboxSource });
  interactions.bindMessengerInteractions();
  const { renderInbox } = ctx.window.TaktInboxList(ctx);
  renderInbox();
  const card = list.children[0];
  const emit = (name, target = card, key) => {
    const event = { target, key, clientX: 48, clientY: 88, pointerType: 'touch', button: 0, isPrimary: true,
      preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    handlers.get(name + ':capture')?.(event);
    if (!event.stopped) handlers.get(name)(event);
    return event;
  };
  return { card, opened, actions, toasts, ctx, inbox, list, renderInbox, emit, swipe: () => gestures.noteConversationClose(80),
    changeAccount: () => { generation++; } };
}

for (const mobile of [false, true]) {
  const layout = mobile ? 'mobile' : 'desktop';
  test(layout + ': active cards still open the conversation and quick actions never navigate', () => {
    const active = harness({ mobile, status: 'active' });
    active.emit('app:click', active.card.children[1].children[0]);
    assert.deepEqual(active.opened, [[7, undefined]]);
    const later = harness({ mobile });
    for (const button of later.card.children[1].children.at(-1).children) {
      later.swipe();
      later.emit('list:pointerdown', button);
      later.emit('list:pointerup', button);
      later.emit('app:keydown', button, 'Enter');
      later.emit('app:click', button);
    }
    assert.deepEqual(later.actions, ['restore', 'done']);
    assert.deepEqual(later.opened, []);
  });

  test(layout + ': missing or invalid reminder targets open the chat normally', () => {
    for (const messageId of [null, 0, -1, 'oops', 2 ** 53]) {
      const h = harness({ mobile, messageId });
      h.emit('app:click');
      assert.deepEqual(h.opened, [[7, undefined]]);
    }
  });

  test(layout + ': a reminder opens the original post by mouse, touch or keyboard', () => {
    for (const key of [undefined, 'Enter', ' ']) {
      const h = harness({ mobile });
      if (key) assert.ok(h.emit('app:keydown', h.card, key).defaultPrevented);
      else h.emit('app:click', h.card.children[1].children[1]);
      assert.deepEqual(h.opened, [[7, 91]]);
      assert.equal(h.card.dataset.messageId, undefined, 'not a message row');
    }
  });
}

test('mobile: only the first distinct tap after a swipe opens the source, exactly once', () => {
  const h = harness({ mobile: true });
  h.swipe();
  h.emit('list:pointerdown');
  h.emit('list:pointerup');
  assert.deepEqual(h.opened, [[7, 91]]);
  assert.ok(h.emit('app:click').stopped);
  assert.deepEqual(h.opened, [[7, 91]]);
});

test('two reminders in one chat only mark the opened message as current after a list refresh', () => {
  const h = harness();
  h.inbox.push({ ...h.inbox[0], id: 9, message_id: 128 });
  h.renderInbox();
  h.emit('app:click', h.list.children[1]);
  assert.deepEqual(h.opened, [[7, 128]]);
  h.renderInbox();
  const [first, second] = h.list.children;
  assert.ok(second.className.includes('is-active'));
  assert.equal(second.attributes['aria-current'], 'true');
  assert.ok(!first.className.includes('is-active'));
  assert.equal(first.attributes['aria-current'], undefined);
});

test('an unavailable source only falls back in the same conversation and session', async () => {
  for (const action of ['stay', 'leave', 'change-account', 'superseded']) {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const h = harness({ openSource: () => pending });
    h.emit('app:click');
    if (action === 'leave') h.ctx.navigateToChat(9);
    if (action === 'change-account') h.changeAccount();
    finish(action === 'superseded' ? undefined : null);
    await new Promise(resolve => setImmediate(resolve));
    const expected = [[7, 91]];
    if (action === 'leave') expected.push([9, undefined]);
    if (action === 'stay') expected.push([7, undefined]);
    assert.deepEqual(h.opened, expected);
    assert.equal(h.toasts.length, action === 'stay' ? 1 : 0);
  }
});
