import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scripts = ['inbox-list', 'message-navigation', 'messenger-interactions', 'conversation-gestures']
  .map(name => readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8')).join('\n');
const noop = () => {};

function element(tag, className = '', text = '') {
  return {
    tag, className, text, dataset: {}, children: [], classList: { add: noop, remove: noop },
    attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute: noop, querySelector: () => null, querySelectorAll: () => [],
    append(...items) { for (const child of items) { child.parent = this; this.children.push(child); } },
    replaceChildren(...items) { this.children = []; this.append(...items); },
    matches(rule) {
      if (rule === '[data-action]') return Boolean(this.dataset.action);
      if (rule === '.inbox-card') return this.className.includes('inbox-card');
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

test('the reply filter is offered only for a meaningful subset, and reminders stay reachable', () => {
  const h = harness({status:'active'});
  const tabs = ['all','reply','later'].map(filter => ({
    ...element('button'), dataset:{filter}, classList:{toggle:noop},
  }));
  h.ctx.app.querySelectorAll = selector => selector === '[data-filter]' ? tabs : [];
  h.renderInbox();
  assert.equal(tabs[1].hidden,true);
  assert.equal(tabs[2].hidden,false);
  const actions = h.list.children[0].children[1].children.at(-1).children;
  assert.deepEqual(actions.map(b => b.dataset.action), ['reply','later','done']);
  assert.match(actions[2].title,/останется в чате/);
  h.inbox.push({...h.inbox[0], id:11, kind:'info', chat_id:9});
  h.renderInbox();
  assert.equal(tabs[1].hidden,false);
  h.inbox.length = 0;
  h.ctx.iconMarkup = noop;
  h.ctx.window.TaktInboxList(h.ctx).renderInbox();
  assert.equal(h.ctx.filterRow.hidden,false);
  assert.equal(tabs[1].hidden,true);
});

test('Inbox names the group author and does not claim dismissed messages were read', async () => {
  const h = harness({status:'active'});
  const entry = h.inbox[0];
  Object.assign(entry,{chat_kind:'group',title:'Команда',sender:'Вера',body:'Сверим план?'});
  h.ctx.make = (tag,name,text) => Object.assign(element(tag,name),{text});
  h.ctx.iconMarkup = noop;
  const { renderInbox } = h.ctx.window.TaktInboxList(h.ctx);
  renderInbox();
  const preview = () => h.list.children[0].children[1].children[1].text;
  assert.equal(preview(),'Вера · Сверим план?');

  const source = readFileSync(new URL('../static/js/composer-reply.js', import.meta.url),'utf8');
  vm.runInContext(source, h.ctx);
  let target;
  const { replyFromInbox } = h.ctx.window.TaktComposerReply({
    ...h.ctx, navigateToChat:async () => {}, getChatId:()=>7, setReplyTarget:m=>{target=m;},
    getState:()=>({inbox:h.inbox,current_user:{id:15}}),
    replying:{classList:{remove:noop},querySelector:sel=>['strong','small'].includes(sel) ? element(sel) : null},
    compactMessagePreviewText:x=>x.body, selectedReplyFragment:noop, compactMediaPreview:noop,
    appendHotsText:noop, syncComposerState:noop, messageInput:{focus:noop}, scheduleDraftSave:noop,
  });
  await replyFromInbox(h.list.children[0]);
  assert.equal(target.sender,'Вера');
  assert.equal(target.id,91);
  Object.assign(entry,{chat_kind:'direct',title:'Вера из офиса'});
  renderInbox();
  assert.equal(preview(),'Сверим план?');
  await replyFromInbox(h.list.children[0]);
  assert.equal(target.sender,'Вера из офиса');
  Object.assign(entry,{kind:'reminder',sender_id:15});
  await replyFromInbox(h.list.children[0]);
  assert.equal(target.sender,'Вы');
  h.inbox.length = 0;
  renderInbox();
  assert.equal(h.list.children[0].children[1].text,'Во входящих пока пусто');
});

test('reminder options show the local delivery date before scheduling and confirm the same time', async () => {
  const source = readFileSync(new URL('../static/js/inbox-actions.js', import.meta.url), 'utf8');
  const now = new Date(2026, 11, 19, 23, 45);
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
  }
  const context = vm.createContext({window:{}, Date:FixedDate});
  vm.runInContext(source, context);
  const options = [{laterMinutes:'30'}, {laterTime:'evening'}, {laterTime:'tomorrow'}, {laterNextSession:'true'}].map(dataset => {
    const time = {textContent:''};
    return {dataset,time,querySelector: name => name === 'small' ? time : null};
  });
  const writes = [], messages = [];
  const dialog = {querySelectorAll: () => options, close:noop};
  const {openLater, saveReminder, formatReminder} = context.window.TaktInboxActions({
    app:{querySelectorAll:()=>[],querySelector:()=>({value:''})}, laterDialog:dialog,
    tr:ru=>ru, getState:()=>({inbox:[]}), getMenuMessage:()=>({id:318}),
    getLocale:()=>'ru-RU', getSessionGeneration:()=>1, openAppDialog:noop, loadState:noop,
    requestJson:async (path, {body})=>writes.push([path, JSON.parse(body).remind_at]),
    showToast:label=>messages.push(label),
  });
  const times = [new Date(2026,11,20,0,15), new Date(2026,11,20,19,0), new Date(2026,11,20,9,0)];
  for (const [i, option] of options.entries()) {
    openLater({closest:()=>null});
    const reminder = i < times.length ? times[i].toISOString() : 'next-session:' + now.toISOString();
    if (i < times.length) assert.equal(option.time.textContent, formatReminder(reminder));
    saveReminder(option);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(writes[i], ['/api/messages/318/later', reminder]);
    assert.ok(messages[i].includes(formatReminder(reminder)), messages[i]);
  }
});

for (const mobile of [false,true]) {
  test((mobile ? 'mobile' : 'desktop') + ': a private reminder note opens in place and retains its precise message target', () => {
    for (const status of ['later','active']) {
      const h = harness({mobile,status});
      Object.assign(h.inbox[0],{note:'Личная <пометка>',kind:'reminder'});
      h.renderInbox();
      const card = h.list.children[0], note = card.children[1].children.find(x=>x.tag==='details');
      assert.ok(note && !note.open);
      assert.equal(note.children[1].text,'Личная <пометка>');
      assert.equal(card.dataset.inboxMessageId,'91');
      for(const target of note.children) {
        h.swipe();
        h.emit('list:pointerdown',target);
        h.emit('list:pointerup',target);
        h.emit('app:keydown',target,'Enter');
        h.emit('app:click',target);
      }
      assert.deepEqual(h.opened,[]);
      h.emit('app:click',card);
      assert.deepEqual(h.opened,[[7,91]]);
    }
  });
}
