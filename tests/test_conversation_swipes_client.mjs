import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { conversationLifecycleSection, lifecycleBindings } from './helpers/conversation-lifecycle-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = messengerAssemblySource;
const motionSource = readFileSync(new URL('../static/js/messenger-motion.js', import.meta.url), 'utf8');
const linkInteractionsSource = readFileSync(new URL('../static/js/message-link-interactions.js', import.meta.url), 'utf8');
const composerReplySource = readFileSync(new URL('../static/js/composer-reply.js', import.meta.url), 'utf8');
const gestures = readFileSync(new URL('../static/js/conversation-gestures.js', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const section = (start, end) => {
  const from = script.indexOf(start);
  const to = script.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing section ${start}`);
  return script.slice(from, to);
};

function conversationGestureHarness({ mobile = true, rowClasses = [], readOnly = false } = {}) {
  const handlers = new Map();
  const replied = [], closed = [], jumped = [];
  const element = (tag, classes = [], attributes = {}) => {
    const names = new Set(classes), styles = new Map();
    const node = {
      tag, parent: null, children: [], attributes,
      dataset: Object.fromEntries(Object.entries(attributes).filter(([key]) => key.startsWith('data-'))
        .map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase()), value])),
      classList: {
        add: (...values) => values.forEach(name => names.add(name)),
        remove: (...values) => values.forEach(name => names.delete(name)), contains: name => names.has(name),
        toggle(name, force) { if (force ?? !names.has(name)) names.add(name); else names.delete(name); },
      },
      style: { setProperty: (name, value) => styles.set(name, value), removeProperty: name => styles.delete(name) },
      matches(selector) {
        return selector.split(',').some(candidate => {
          const part = candidate.trim();
          const tagName = part.match(/^[a-z]+/)?.[0];
          if (tagName && tagName !== tag) return false;
          if ([...part.matchAll(/\.([\w-]+)/g)].some(match => !names.has(match[1]))) return false;
          return [...part.matchAll(/\[([\w-]+)(?:="([^"]+)")?\]/g)]
            .every(match => match[1] in attributes && (match[2] === undefined || attributes[match[1]] === match[2]));
        });
      },
      closest(selector) { for (let current = this; current; current = current.parent) if (current.matches(selector)) return current; return null; },
      append(child) { child.parent = this; this.children.push(child); },
      setAttribute(name, value) { attributes[name] = value; },
      querySelector(selector) {
        for (const child of this.children) {
          if (child.matches(selector)) return child;
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
        return null;
      },
      addEventListener(type, handler, options) {
        if (!handlers.has(type)) handlers.set(type, []);
        handlers.get(type).push({ handler, capture: options === true || options?.capture });
      },
      setPointerCapture() {}, releasePointerCapture() {},
    };
    return node;
  };
  const area = element('section');
  const row = element('article', ['message-row', ...rowClasses], { 'data-message-id': '42' });
  const stack = element('div', ['message-bubble-stack']);
  const quote = element('button', ['message-quote'], { 'data-reply-id': '17', 'data-action': 'jump-reply' });
  const quoteCopy = element('span', ['message-quote-copy']);
  const quoteText = element('span');
  area.append(row); row.append(stack); stack.append(quote); quote.append(quoteCopy); quoteCopy.append(quoteText);
  const message = { id: 42, body: 'Reply to the source', reply: { id: 17, body: 'Earlier message' } };
  const context = vm.createContext({
    messageArea: area, app: element('main', ['chat-open']), chatPanel: element('section'), listPanel: element('section'),
    mobileLayoutPreference: { matches: mobile }, getActiveChatId: () => 7,
    canReplyInChat: () => !readOnly, window: { innerWidth: mobile ? 390 : 1280 },
    replyToRow: row => { if (row?.dataset.messageId === '42') replied.push(message); },
    closeActiveConversation: offset => closed.push(offset),
    releaseConversationEnd() {}, cancelPendingMobileMessageTap() {}, pressMobileMessage() {},
    make: (tag, name) => element(tag, [name]), iconMarkup: () => '',
    jumpToReplySource: (id, target) => jumped.push({ id, target }),
  });
  vm.runInContext(`${gestures}
    globalThis.gestures = window.TaktConversationGestures(globalThis);
    globalThis.gestures.bindConversationGestures();`, context);
  vm.runInContext(`${composerReplySource}
    globalThis.clickQuote = window.TaktComposerReply({ jumpToReplySource }).jumpToQuotedMessage;`, context);
  const emit = (type, target = quoteText, options = {}) => {
    const event = { target, clientX: 180, clientY: 180, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, detail: 1,
      defaultPrevented: false, stopped: false, immediateStopped: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; this.immediateStopped = true; }, ...options };
    for (const { handler } of handlers.get(type) || []) {
      handler(event);
      if (event.immediateStopped) break;
    }
    if (type === 'click' && !event.stopped) {
      const targetQuote = target.closest('.message-quote[data-reply-id]');
      if (targetQuote) context.clickQuote(targetQuote);
    }
    return event;
  };
  return { context, emit, row, quote, quoteText, message, element, stack, replied, closed, jumped, handlers };
}

test('a swipe starting on nested reply quote text replies to the containing message', () => {
  const h = conversationGestureHarness();
  h.emit('pointerdown');
  h.emit('pointermove', h.quoteText, { clientX: 110, clientY: 183 });
  assert.equal(h.row.classList.contains('is-reply-swiping'), true, 'The nested quote button must not block the message swipe');
  h.emit('pointerup', h.quoteText, { clientX: 110, clientY: 183 });
  assert.deepEqual(h.replied, [h.message], 'Reply to message 42, not its quoted source 17');
  assert.deepEqual(h.closed, []);
});

test('reply quote images and passive video thumbnails are swipe surfaces but real controls stay protected', () => {
  for (const tag of ['img', 'video', 'i']) {
    const h = conversationGestureHarness();
    const preview = h.element('span', ['message-quote-preview']);
    const target = h.element(tag);
    h.quote.append(preview); preview.append(target);
    h.emit('pointerdown', target); h.emit('pointermove', target, { clientX: 110 }); h.emit('pointerup', target);
    assert.deepEqual(h.replied, [h.message], `The ${tag} quote preview must reply to its containing message`);
  }
  for (const tag of ['button', 'a', 'input', 'textarea', 'select', 'audio', 'video']) {
    const h = conversationGestureHarness();
    const preview = h.element('span', ['message-quote-preview']);
    const target = h.element(tag);
    if (tag === 'video') target.controls = true;
    h.quote.append(preview); preview.append(target);
    h.emit('pointerdown', target); h.emit('pointermove', target, { clientX: 110 }); h.emit('pointerup', target);
    assert.deepEqual(h.replied, [], `The nested ${tag} control must remain interactive`);
    assert.deepEqual(h.closed, []);
  }
});

test('reply quote tap and keyboard activation jump while the swipe compatibility click does not', () => {
  const h = conversationGestureHarness();
  h.emit('pointerdown'); h.emit('pointerup'); h.emit('click');
  assert.equal(h.jumped.length, 1);
  assert.equal(h.jumped[0].id, '17');
  h.emit('pointerdown');
  h.emit('pointermove', h.quoteText, { clientX: 110, clientY: 183 });
  h.emit('pointerup', h.quoteText, { clientX: 110, clientY: 183 });
  const compatibilityClick = h.emit('click');
  assert.equal(compatibilityClick.defaultPrevented, true);
  assert.equal(h.jumped.length, 1, 'A reply swipe must not also navigate to its quote source');
  const keyboardClick = h.emit('click', h.quoteText, { detail: 0 });
  assert.equal(keyboardClick.defaultPrevented, false);
  assert.equal(h.jumped.length, 2);
});

test('reply quote swipe keeps back navigation, vertical scrolling and non-replyable rows', () => {
  const back = conversationGestureHarness();
  back.emit('pointerdown'); back.emit('pointermove', back.quoteText, { clientX: 280, clientY: 183 }); back.emit('pointerup');
  assert.deepEqual(back.closed, [100]);
  assert.deepEqual(back.replied, []);
  const vertical = conversationGestureHarness();
  vertical.emit('pointerdown');
  const move = vertical.emit('pointermove', vertical.quoteText, { clientX: 160, clientY: 250 });
  vertical.emit('pointerup');
  assert.equal(move.defaultPrevented, false);
  assert.deepEqual(vertical.replied, []);
  assert.deepEqual(vertical.closed, []);
  for (const rowClass of ['is-system', 'is-deleted', 'is-pending', 'is-failed', 'is-editing']) {
    const h = conversationGestureHarness({ rowClasses: [rowClass] });
    h.emit('pointerdown'); h.emit('pointermove', h.quoteText, { clientX: 110 }); h.emit('pointerup');
    assert.deepEqual(h.replied, [], `${rowClass} must remain unavailable for reply`);
    assert.deepEqual(h.closed, []);
  }
});

test('read-only feeds prevent reply swipes while retaining back navigation and scrolling', () => {
  const left = conversationGestureHarness({ readOnly: true });
  left.emit('pointerdown');
  const leftMove = left.emit('pointermove', left.quoteText, { clientX: 100 });
  left.emit('pointerup');
  assert.equal(leftMove.defaultPrevented, false);
  assert.deepEqual(left.replied, []);
  assert.deepEqual(left.closed, []);
  assert.equal(left.row.classList.contains('is-reply-swiping'), false);
  const back = conversationGestureHarness({ readOnly: true });
  back.emit('pointerdown'); back.emit('pointermove', back.quoteText, { clientX: 280 }); back.emit('pointerup');
  assert.deepEqual(back.closed, [100]);
  assert.deepEqual(back.replied, []);
  const vertical = conversationGestureHarness({ readOnly: true });
  vertical.emit('pointerdown');
  const verticalMove = vertical.emit('pointermove', vertical.quoteText, { clientY: 260 });
  vertical.emit('pointerup');
  assert.equal(verticalMove.defaultPrevented, false);
  assert.deepEqual(vertical.closed, []);
});

test('a back swipe from the screen edge can start over an interactive control', () => {
  const h = conversationGestureHarness();
  const control = h.element('button');
  h.stack.append(control);
  h.emit('pointerdown', control, { clientX: 20 });
  h.emit('pointermove', control, { clientX: 120 });
  h.emit('pointerup', control, { clientX: 120 });
  assert.deepEqual(h.closed, [100]);
  assert.deepEqual(h.replied, []);
});

test('back swipes coalesce samples after immediate reveal and never paint a cancelled or released frame', () => {
  const { context, emit, row, closed } = conversationGestureHarness();
  const { window, listPanel, app } = context;
  const frames = new Map(), progress = [];
  let next = 0;
  window.requestAnimationFrame = callback => { frames.set(next, callback); return next++; };
  window.cancelAnimationFrame = id => frames.delete(id);
  listPanel.style.setProperty = (name, value) => {
    assert.equal(name, '--chat-back-progress');
    progress.push(Number(value));
  };
  app.style.setProperty = () => assert.fail('Back progress must not invalidate the entire app');
  const start = () => emit('pointerdown', row, {clientX: 10});
  const move = dx => emit('pointermove', row, {clientX: 10 + dx});
  start();
  move(20);
  move(75);
  move(100);
  assert.deepEqual(progress, [20 / 390]);
  assert.equal(frames.size, 1);
  emit('pointercancel');
  assert.equal(frames.size, 0);
  start();
  move(24);
  move(50);
  move(143);
  assert.equal(frames.size, 1);
  for (const callback of frames.values()) callback();
  frames.clear();
  assert.deepEqual(progress, [20 / 390, 24 / 390, 143 / 390]);
  move(28);
  emit('pointerup');
  assert.equal(frames.size, 0);
  assert.deepEqual(closed, [], 'Reversing before release cancels the back action');
  start();
  move(20);
  move(370);
  emit('pointerup');
  assert.equal(frames.size, 0);
  assert.deepEqual(closed, [390 * .72]);
  assert.equal(app.classList.contains('is-chat-back-swiping'), false);
});

test('short or cancelled reply quote swipes restore the row without triggering an action', () => {
  for (const cancelled of [false, true]) {
    const h = conversationGestureHarness();
    h.emit('pointerdown');
    h.emit('pointermove', h.quoteText, { clientX: cancelled ? 110 : 148, clientY: 183 });
    assert.equal(h.row.classList.contains('is-reply-swiping'), true);
    h.emit(cancelled ? 'pointercancel' : 'pointerup');
    assert.equal(h.row.classList.contains('is-reply-swiping'), false);
    assert.equal(h.row.classList.contains('is-reply-ready'), false);
    assert.deepEqual(h.replied, []);
    assert.deepEqual(h.closed, []);
  }
});

test('reply quote mouse clicks and desktop touch keep their established behavior', () => {
  for (const mobile of [true, false]) {
    const h = conversationGestureHarness({ mobile });
    h.emit('pointerdown', h.quoteText, { pointerType: 'mouse' });
    h.emit('pointermove', h.quoteText, { pointerType: 'mouse', clientX: 110 });
    h.emit('pointerup', h.quoteText, { pointerType: 'mouse' });
    const click = h.emit('click', h.quoteText, { pointerType: 'mouse' });
    assert.equal(click.defaultPrevented, false);
    assert.deepEqual(h.replied, []);
    assert.equal(h.jumped.length, 1);
  }
  const desktop = conversationGestureHarness({ mobile: false });
  desktop.emit('pointerdown'); desktop.emit('pointermove', desktop.quoteText, { clientX: 110 }); desktop.emit('pointerup');
  assert.deepEqual(desktop.replied, []);
});

test('conversation swipe classifier keeps vertical reading and separates back from reply', () => {
  for (const [readOnly, dx, dy, expected] of [
    [true, 92, 18, 'back'], [true, -120, 4, null], [true, 50, 4, null],
    [false, 92, 12, 'back'], [false, -62, 12, 'reply'], [false, 50, 4, null],
    [false, -50, 4, null], [false, -90, 82, null],
  ]) {
    const h = conversationGestureHarness({ readOnly });
    h.emit('pointerdown');
    h.emit('pointermove', h.quoteText, { clientX: 180 + dx, clientY: 180 + dy });
    h.emit('pointerup');
    assert.equal(h.closed.length ? 'back' : h.replied.length ? 'reply' : null, expected);
  }
});

test('media preview is a full swipe surface while nested message controls stay protected', () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(gestures.replace('window.TaktConversationGestures =', 'globalThis.blockingControl = blockingConversationSwipeControl; window.TaktConversationGestures ='), context);
  const row = {};
  const mediaButton = { matches: selector => selector === '[data-open-media]', closest: () => row };
  const youtubeCard = { matches: selector => selector === 'a.message-link-preview', closest: () => row };
  const previewVideo = { matches: selector => selector === 'video' };
  const retryButton = { matches: () => false };
  assert.equal(context.blockingControl({ closest: () => null }), null);
  assert.equal(context.blockingControl({ closest: () => mediaButton }), null,
    'The image/video preview must allow reply swipe from its entire area');
  assert.equal(context.blockingControl({ closest: () => youtubeCard }), null,
    'YouTube cards must be swipeable without making their links inert on tap');
  assert.equal(context.blockingControl({ closest: selector => selector.startsWith('button,') ? previewVideo : mediaButton }), null,
    'A loaded video thumbnail inside the media opener is still a swipe surface');
  assert.equal(context.blockingControl({ closest: selector => selector.startsWith('button,') ? retryButton : null }), retryButton,
    'Retry, download, audio, and other controls must keep their interaction');
});

test('selection guard cannot abort a touch gesture when a browser range is stale', () => {
  const context = vm.createContext({
    window: { getSelection: () => ({ isCollapsed: false, toString: () => 'stale', rangeCount: 1, getRangeAt: () => { throw new Error('detached range'); } }) },
  });
  vm.runInContext(`${linkInteractionsSource}
    globalThis.hasSelection = window.TaktMessageLinkInteractions(globalThis).hasSelectedTextWithin;`, context);

  assert.equal(context.hasSelection({}), false);
});

test('reply swipe suppresses its own preview click but not later keyboard activation', () => {
  const h = conversationGestureHarness();
  const suppress = h.context.gestures.isSwipeGeneratedPreviewClick;
  h.emit('pointerdown');
  assert.equal(h.context.gestures.allowsMobileMessageTap(h.row), true);
  h.emit('pointermove', h.quoteText, { clientX: 110 });
  assert.equal(h.context.gestures.allowsMobileMessageTap(h.row), false);
  assert.equal(suppress({ detail: 1 }, h.row), true, 'the synthetic click after a touch swipe stays blocked');
  assert.equal(suppress({ detail: 0 }, h.row), false, 'Enter must open the still-focused media or link');
  assert.equal(suppress({ detail: 1 }, {}), false, 'a different message remains interactive');
  h.emit('pointerup');
  h.emit('pointerdown');
  assert.equal(suppress({ detail: 1 }, h.row), false, 'a normal tap still opens media');
});

test('mobile conversation gestures preserve controls and dispatch immediate actions', () => {
  const handlers = gestures;
  assert.match(handlers, /pointerType !== 'touch'/);
  assert.match(handlers, /swipeControlSelector = 'button, a, input, textarea, select, video, audio/);
  assert.match(handlers, /\? row : null/);
  assert.match(handlers, /gesture\.dx < 0 && gesture\.mode === 'message'/);
  assert.match(handlers, /availableRow && !fromEdge && canReplyInChat\(chatId\)/);
  assert.match(handlers, /mode: canReply \? 'message' : 'back'/);
  assert.match(handlers, /messageArea\.addEventListener\('pointerup'/);
  assert.match(handlers, /replyToRow\(row\)/);
  assert.match(handlers, /closeActiveConversation\(Math.min\(gesture.dx/);
  assert.match(stylesheet, /\.message-area \{[^}]*touch-action: pan-y/);
  assert.match(stylesheet, /\.message-row\.is-reply-swiping \.message-bubble-stack/);
  assert.match(stylesheet, /\.messenger-app\.chat-open\.is-chat-back-swiping \.chat-panel/);
  const clickHandlers = readFileSync(new URL('../static/js/messenger-interactions.js', import.meta.url), 'utf8');
  assert.match(clickHandlers, /mediaTrigger = event\.target\.closest\('\[data-open-media\]'\)/);
  assert.match(clickHandlers, /swipedPreview = mediaTrigger \|\| event\.target\.closest\('a\.message-link-preview'\)/);
  assert.match(clickHandlers, /isSwipeGeneratedPreviewClick\(event, swipedPreview\.closest\('\.message-row\[data-message-id\]'\)\)[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopImmediatePropagation\(\)/);
});

test('the first distinct chat-card tap after swipe-close opens on pointerup', () => {
  const callbacks = new Map(), navigation = [];
  const eventTarget = name => ({
    addEventListener(type, callback, options) { callbacks.set(`${name}:${type}`, { callback, options }); },
  });
  const card = { dataset: { chatId: '7' }, classList: { add() {}, remove() {} } };
  const event = { isPrimary: true, button: 0, pointerType: 'touch', clientX: 80, clientY: 90,
    target: { closest: selector => selector.startsWith('.inbox-card') ? card : null },
    preventDefault() { this.prevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
  };
  card.matches = () => false;
  let now = 100;
  const context = vm.createContext({
    app: eventTarget('app'), list: eventTarget('list'), document: eventTarget('document'),
    window: { clearTimeout() {} }, Date: { now: () => now },
    mobileLayoutPreference: { matches: true }, navigateToChat: id => navigation.push(id),
  });
  vm.runInContext(`${gestures}
    globalThis.noteClose = window.TaktChatCardGestures(globalThis).noteConversationClose;`, context);
  const emit = (type, detail = event) => callbacks.get(type).callback(detail);
  emit('list:pointerdown'); emit('list:pointerup'); emit('document:pointerup');
  assert.deepEqual(navigation, [], 'ordinary taps still use their click event');
  context.noteClose(128);
  emit('list:pointerdown'); emit('list:pointerup'); emit('document:pointerup');
  assert.deepEqual(navigation, [7]);
  assert.equal(callbacks.get('app:click').options, true);
  const followupClick = { ...event };
  emit('app:click', followupClick);
  assert.ok(followupClick.prevented && followupClick.stopped, 'consume the compatibility click once');
  const nextClick = { ...event };
  emit('app:click', nextClick);
  assert.equal(nextClick.prevented, undefined, 'the next click is independent');
  context.noteClose(128);
  now += 1001;
  emit('list:pointerdown'); emit('list:pointerup');
  assert.deepEqual(navigation, [7], 'the early activation expires');
  assert.match(conversationLifecycleSection('  const closeActiveConversation =', '  const openChat ='), /noteConversationClose\(swipeOffset\)/);
  assert.match(stylesheet, /\.list-panel :is\(\.inbox-card, \.view-card\) \{[^}]*touch-action: manipulation/);
});

test('mobile close continues as one compositor slide instead of morphing the whole chat', () => {
  const motions = [], reveals = [], cancellations = [];
  const pane = {
    get offsetLeft() {
      assert.equal(motions.length,reveals.length,'read reveal geometry before starting panel animations');
      return 0;
    },
    animate(keyframes, options) {
      const reveal = { keyframes, options, cancelled: false };
      reveals.push(reveal);
      return { cancel: () => { reveal.cancelled = true; } };
    },
  };
  const context = vm.createContext({
    mobileLayoutPreference: { matches: true }, motionPreference: { matches: false },
    document: { hidden: false },
    chatPanel: { parentElement: { querySelectorAll: () => [pane] }, getBoundingClientRect: () => ({ width: 400, height: 800 }) },
    motionValue: (name, fallback) => name === '--motion-surface' ? 300 : fallback,
    easingValue: (name, fallback) => name === '--ease-panel-exit' ? 'smooth-panel-exit' : fallback,
    playMotion: (_element, keyframes, options) => {
      motions.push({ keyframes, options });
      return { addEventListener: (type, fn) => { if (type === 'cancel') cancellations.push(fn); } };
    },
  });
  vm.runInContext(`${motionSource.slice(motionSource.indexOf('  const animateConversationClose ='), motionSource.indexOf('  const animateMessage ='))}
    globalThis.closeMotion = animateConversationClose;`, context);

  context.closeMotion(7, 0);
  context.closeMotion(7, 200);
  const buttonMotion = JSON.parse(JSON.stringify(motions[0]));
  const swipeMotion = JSON.parse(JSON.stringify(motions[1]));
  assert.deepEqual(buttonMotion.keyframes, [
    { transform: 'translate3d(0px, 0, 0)', opacity: 1 },
    { transform: 'translate3d(416px, 0, 0)', opacity: 1 },
  ]);
  assert.equal(buttonMotion.options.duration, 300);
  assert.equal(buttonMotion.options.easing, 'smooth-panel-exit');
  assert.equal(swipeMotion.keyframes[0].transform, 'translate3d(200px, 0, 0)');
  assert.equal(reveals[0].keyframes[0].clipPath, 'inset(0 calc(100% - 0px) 0 0)');
  assert.equal(reveals[1].keyframes[0].clipPath, 'inset(0 calc(100% - 200px) 0 0)');
  assert.equal(reveals[1].options.duration, swipeMotion.options.duration);
  assert.equal(reveals[1].options.easing, swipeMotion.options.easing);
  cancellations[1]();
  assert.ok(reveals[1].cancelled, 'new navigation must also stop revealing the previous list');
  assert.ok(swipeMotion.options.duration < buttonMotion.options.duration);
  assert.doesNotMatch(JSON.stringify(motions), /scale|borderRadius|target/);
  assert.match(stylesheet, /--ease-panel-exit: cubic-bezier\(\.32, 0, \.2, 1\)/);
});

test('a new navigation cancels collapse and its stale completion cannot hide the new chat', () => {
  const timers = [], calls = [], classes = new Set();
  let onFinish;
  const context = vm.createContext({
    activeChatId: 7, pendingConversationViewport: null,
    messageArea:{scrollTop: 80},
    chatRequestToken: 1, historyNavigationEpoch: 1,
    chatPanel: {classList:{add:name=>classes.add(name),remove:name=>classes.delete(name)}},
    mobileLayoutPreference:{matches:true},motionPreference:{matches:false},motionValue:()=>{
      assert.equal(calls.includes(false),false,'read transition durations before changing panel classes');
      return 320;
    },
    animateConversationClose: () => {
      assert.equal(calls.includes(false),false,'read panel geometry before toggling inert and chat-open');
      return {cancel:()=>calls.push('cancel'),addEventListener:(_,fn)=>{onFinish=fn;}};
    },
    window:{setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){}},
    noteConversationClose(){},stopTyping(){},persistDraft:async()=>{},clearConversationViewport(){},syncActiveConversationCard(){},
    setChatPanelOpen:open=>calls.push(open),cacheConversationView:(_,top)=>{assert.equal(top,80);calls.push('cache');},
    renderNoActiveChat:()=>calls.push('empty'),
  });
  vm.runInContext(`${lifecycleBindings}${conversationLifecycleSection('  const closeActiveConversation =', '  const openChat =')}
    closeActiveConversation();`, context);
  assert.equal(context.activeChatId,null);
  assert.deepEqual(calls,[false], 'Navigation must be released before animation completes');
  assert.equal(classes.has('is-collapsing'),true);
  context.chatPanel.finishClose(); // openChat flushes this synchronously before revealing the new chat.
  assert.equal(classes.has('is-collapsing'),false);
  assert.deepEqual(calls,[false,'cancel','cache','empty']);
  context.activeChatId=8;
  onFinish(); timers[0]();
  assert.equal(context.activeChatId,8);
  assert.deepEqual(calls,[false,'cancel','cache','empty']);
});
