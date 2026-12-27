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

function inboxClearHarness(items, onWrite, confirm = async () => true) {
  const source = readFileSync(new URL('../static/js/inbox-actions.js', import.meta.url), 'utf8');
  const context = vm.createContext({window:{}});
  vm.runInContext(source,context);
  let owner = 1;
  const touched = [], notices = [], calls = [], prompts = [];
  const cards = items.map(item => ({
    dataset: {inboxId:String(item.id), status:item.status, inboxRevision:String(item.message_id ?? '')},
    classList: {add:()=>touched.push(item.id),remove:()=>touched.push(-item.id)},
  }));
  const api = context.window.TaktInboxActions({
    app:{querySelectorAll:()=>[]},list:{querySelectorAll:()=>cards},tr:ru=>ru,
    getState:()=>({inbox:items}),getSessionGeneration:()=>owner,showToast:label=>notices.push(label),
    requestAppConfirmation:async options=>{prompts.push(options);return confirm();},
    requestJson:async (path,{body})=>{calls.push([path,JSON.parse(body)]);return onWrite(path);},
    loadState:async()=>calls.push('reload'),
  });
  return {api,cards,touched,notices,calls,prompts,switchAccount:()=>++owner};
}

test('bulk dismissal protects snoozed and replaced messages, snapshots the confirmation and coalesces repeat clicks', async () => {
  const items=[{id:2,message_id:42,status:'active'},{id:3,message_id:43,status:'later'},{id:4,message_id:null,status:'active'}];
  let accept;
  const t=inboxClearHarness(items, path=>{
    if (path==='/api/inbox/2') throw Object.assign(Error('moved'),{status:409,code:'INBOX_STATUS_CHANGED'});
  },()=>new Promise(resolve=>{accept=resolve;}));
  const first=t.api.clearInbox();
  const again=t.api.clearInbox();
  assert.equal(t.prompts.length,1);
  assert.match(t.prompts[0].message,/Отложенные/);
  assert.deepEqual(t.calls,[]);
  items[0].message_id=44;
  items.push({id:5,status:'active',message_id:99});
  accept(true);
  await Promise.all([first,again]);
  assert.deepEqual(t.calls,[
    ['/api/inbox/2',{status:'done',expected_status:'active',expected_message_id:42}],
    ['/api/inbox/4',{status:'done',expected_status:'active',expected_message_id:null}],
    'reload',
  ]);
  assert.ok(!t.touched.includes(3));
  assert.ok(t.touched.includes(4));
  assert.equal(t.notices.length,1);
  assert.match(t.notices[0],/измен|новые/i);
});

test('a declined or stale inbox confirmation does not write, and a new owner can still use the same control', async () => {
  let ok=false;
  const t=inboxClearHarness([{id:1,status:'active',message_id:4}],noop,async()=>ok);
  await t.api.clearInbox();
  ok=true;
  const old=t.api.clearInbox();
  t.switchAccount();
  await old;
  assert.deepEqual(t.calls,[]);
  assert.deepEqual(t.notices,[]);
  await t.api.clearInbox();
  assert.equal(t.calls.length,2);
});

test('a partial failure reconciles completed writes and leaves active cards usable', async () => {
  const rows=Array.from({length:8},(_,index)=>({id:index+1,message_id:index+6,status:'active'}));
  let active=0,peak=0;
  const t=inboxClearHarness(rows,async path=>{
    active++;peak=Math.max(peak,active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    if (path==='/api/inbox/2') throw Error('Недоступно');
  });
  await t.api.clearInbox();
  assert.ok(peak>0 && peak<=4);
  assert.equal(active,0);
  assert.equal(t.calls.at(-1),'reload');
  assert.deepEqual(t.notices,['Недоступно']);
  assert.equal(t.touched.reduce((sum,id)=>sum+id,0),0);
});

test('a single active card carries its rendered message ID, an explicit reminder cancellation remains available', async () => {
  const items=[{id:3,status:'active',message_id:91},{id:5,status:'later',message_id:66}];
  const t=inboxClearHarness(items,path=>{
    if(path==='/api/inbox/3') throw Object.assign(Error('moved'),{status:409,code:'INBOX_STATUS_CHANGED'});
  });
  items[0].message_id=92;
  await t.api.markDone({closest:()=>t.cards[0]});
  assert.deepEqual(t.calls[0],['/api/inbox/3',{status:'done',expected_status:'active',expected_message_id:91}]);
  assert.equal(t.calls[1],'reload');
  assert.match(t.notices[0],/измен|новые/i);
  await t.api.markDone({closest:()=>t.cards[1]});
  assert.equal(t.calls[2][1].status,'done');
  assert.ok(!('expected_status' in t.calls[2][1]));
  assert.match(t.notices[1],/отменено/i);
});
