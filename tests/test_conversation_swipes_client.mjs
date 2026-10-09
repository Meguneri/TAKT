import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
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
        add: name => names.add(name), remove: name => names.delete(name), contains: name => names.has(name),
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
    messageArea: area, app: element('main', ['chat-open']), chatPanel: element('section'),
    mobileLayoutPreference: { matches: mobile }, activeChatId: 7,
    serverState: { chats: [{ id: 7, read_only: readOnly }] },
    conversationSwipeGesture: null, messagePointerGesture: null,
    messagesById: new Map([['42', message]]), window: { innerWidth: mobile ? 390 : 1280 },
    showReplyTarget: target => replied.push(target), closeActiveConversation: offset => closed.push(offset),
    releaseConversationEnd() {}, cancelPendingMobileMessageTap() {},
    make: (tag, name) => element(tag, [name]), iconMarkup: () => '',
    jumpToReplySource: (id, target) => jumped.push({ id, target }),
  });
  vm.runInContext(section('  const isSwipeGeneratedPreviewClick =', "  app.addEventListener('click', (event) => {"), context);
  vm.runInContext(section('  const blockingConversationSwipeControl =', "  messageArea.addEventListener('keydown'"), context);
  vm.runInContext(`globalThis.clickQuote = (target) => { const action = target.dataset.action;
    ${section("    if (action === 'jump-reply') {", "    if (action === 'toggle-reply-preview') {")}
  };`, context);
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
  assert.ok(h.context.conversationSwipeGesture, 'The nested quote button must not block the message swipe');
  h.emit('pointermove', h.quoteText, { clientX: 110, clientY: 183 });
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

test('short or cancelled reply quote swipes restore the row without triggering an action', () => {
  for (const cancelled of [false, true]) {
    const h = conversationGestureHarness();
    h.emit('pointerdown');
    h.emit('pointermove', h.quoteText, { clientX: cancelled ? 110 : 148, clientY: 183 });
    assert.equal(h.row.classList.contains('is-reply-swiping'), true);
    h.emit(cancelled ? 'pointercancel' : 'pointerup');
    assert.equal(h.context.conversationSwipeGesture, null);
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
  const context = vm.createContext({});
  vm.runInContext(`${section('  const classifyConversationSwipe =', '  const resetConversationSwipe =')}
    globalThis.classify = classifyConversationSwipe;`, context);

  assert.equal(context.classify({ mode: 'back', dx: 92, dy: 18 }), 'back');
  assert.equal(context.classify({ mode: 'back', dx: -120, dy: 4 }), null);
  assert.equal(context.classify({ mode: 'back', dx: 50, dy: 4 }), null);
  assert.equal(context.classify({ mode: 'message', dx: 92, dy: 12 }), 'back');
  assert.equal(context.classify({ mode: 'message', dx: -62, dy: 12 }), 'reply');
  assert.equal(context.classify({ mode: 'message', dx: 50, dy: 4 }), null);
  assert.equal(context.classify({ mode: 'message', dx: -50, dy: 4 }), null);
  assert.equal(context.classify({ mode: 'message', dx: -90, dy: 82 }), null);
});

test('media preview is a full swipe surface while nested message controls stay protected', () => {
  const context = vm.createContext({});
  vm.runInContext(`${section('  const blockingConversationSwipeControl =', '  const classifyConversationSwipe =')}
    globalThis.blockingControl = blockingConversationSwipeControl;`, context);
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
  vm.runInContext(`${section('  const hasSelectedTextWithin =', '  const clearMobileMessageSelection =')}
    globalThis.hasSelection = hasSelectedTextWithin;`, context);

  assert.equal(context.hasSelection({}), false);
});

test('reply swipe suppresses its own preview click but not later keyboard activation', () => {
  const row = {};
  const context = vm.createContext({
    mobileLayoutPreference: { matches: true },
    messagePointerGesture: { row, moved: true },
  });
  vm.runInContext(`${section('  const isSwipeGeneratedPreviewClick =', "  app.addEventListener('click', (event) => {")}
    globalThis.suppress = isSwipeGeneratedPreviewClick;`, context);
  assert.equal(context.suppress({ detail: 1 }, row), true, 'the synthetic click after a touch swipe stays blocked');
  assert.equal(context.suppress({ detail: 0 }, row), false, 'Enter must open the still-focused media or link');
  assert.equal(context.suppress({ detail: 1 }, {}), false, 'a different message remains interactive');
  context.messagePointerGesture.moved = false;
  assert.equal(context.suppress({ detail: 1 }, row), false, 'a normal tap still opens media');
});

test('mobile conversation gestures preserve controls and dispatch immediate actions', () => {
  const handlers = section("  messageArea.addEventListener('pointerdown'", "  document.addEventListener('paste'");
  assert.match(handlers, /pointerType !== 'touch'/);
  assert.match(script, /blockingConversationSwipeControl[\s\S]*button, a, input, textarea, select, video, audio/);
  assert.match(handlers, /\? row : null/);
  assert.match(handlers, /gesture\.dx < 0 && gesture\.mode === 'message'/);
  assert.match(handlers, /mode: replyRow && !fromEdge && canReply \? 'message' : 'back'/);
  assert.match(handlers, /messageArea\.addEventListener\('pointerup'/);
  assert.match(handlers, /showReplyTarget\(message/);
  assert.match(handlers, /closeActiveConversation\(Math.min\(gesture.dx/);
  assert.match(stylesheet, /\.message-area \{[^}]*touch-action: pan-y/);
  assert.match(stylesheet, /\.message-row\.is-reply-swiping \.message-bubble-stack/);
  assert.match(stylesheet, /\.messenger-app\.chat-open\.is-chat-back-swiping \.chat-panel/);
  const clickHandlers = section("  app.addEventListener('click'", "  let pressedChatCard = null;");
  assert.match(clickHandlers, /mediaTrigger\.closest\('\.message-row\[data-message-id\]'\)/);
  assert.match(clickHandlers, /isSwipeGeneratedPreviewClick\(event, mediaRow\)[\s\S]*event\.preventDefault\(\)/);
  assert.match(clickHandlers, /swipedPreview = event\.target\.closest\('\[data-open-media\], a\.message-link-preview'\)/);
  assert.match(clickHandlers, /isSwipeGeneratedPreviewClick\(event, swipedPreviewRow\)[\s\S]*event\.stopImmediatePropagation\(\)/);
});

test('the first distinct chat-card tap after swipe-close opens on pointerup', () => {
  const cardHandlers = section('  let pressedChatCard = null;', '  const placeUpdateIndicator =');
  assert.match(cardHandlers, /list\.addEventListener\('pointerup'/);
  assert.match(cardHandlers, /Date\.now\(\) > swipeCloseInteractionDeadline/);
  assert.match(cardHandlers, /void navigateToChat\(chatId\)/);
  assert.match(cardHandlers, /fastActivatedChatCard = \{ chatId, x: event\.clientX, y: event\.clientY, until:/);
  assert.match(cardHandlers, /app\.addEventListener\('click',[\s\S]*Math\.hypot\(event\.clientX - activation\.x, event\.clientY - activation\.y\)[\s\S]*event\.stopImmediatePropagation\(\);[\s\S]*\}, true\)/);
  assert.match(script, /swipeCloseInteractionDeadline = Number\(swipeOffset\) > 0 \? Date\.now\(\) \+ 1000 : 0/);
  assert.match(stylesheet, /\.list-panel :is\(\.inbox-card, \.view-card\) \{[^}]*touch-action: manipulation/);
});

test('mobile close continues as one compositor slide instead of morphing the whole chat', () => {
  const motions = [];
  const context = vm.createContext({
    mobileLayoutPreference: { matches: true }, motionPreference: { matches: false },
    document: { hidden: false },
    chatPanel: { getBoundingClientRect: () => ({ width: 400, height: 800 }) },
    motionValue: (name, fallback) => name === '--motion-surface' ? 300 : fallback,
    easingValue: (name, fallback) => name === '--ease-panel-exit' ? 'smooth-panel-exit' : fallback,
    playMotion: (_element, keyframes, options) => { motions.push({ keyframes, options }); return {}; },
  });
  vm.runInContext(`${section('  const animateConversationClose =', '  const animateMessage =')}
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
  assert.ok(swipeMotion.options.duration < buttonMotion.options.duration);
  assert.doesNotMatch(JSON.stringify(motions), /scale|borderRadius|target/);
  assert.match(stylesheet, /--ease-panel-exit: cubic-bezier\(\.32, 0, \.2, 1\)/);
});

test('a new navigation cancels collapse and its stale completion cannot hide the new chat', () => {
  const timers = [], calls = [], classes = new Set();
  let onFinish;
  const context = vm.createContext({
    activeChatId: 7, pendingConversationViewport: null, conversationViewportStorageKey: 'selection',
    chatRequestToken: 1, historyNavigationEpoch: 1,
    chatPanel: {classList:{add:name=>classes.add(name),remove:name=>classes.delete(name)}},
    mobileLayoutPreference:{matches:true},motionPreference:{matches:false},motionValue:()=>320,
    animateConversationClose: () => ({cancel:()=>calls.push('cancel'),addEventListener:(_,fn)=>{onFinish=fn;}}),
    window:{setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){}},
    stopTyping(){},persistDraft:async()=>{},sessionStorage:{removeItem(){}},syncActiveConversationCard(){},
    setChatPanelOpen:open=>calls.push(open),cacheConversationView:()=>calls.push('cache'),
    renderNoActiveChat:()=>calls.push('empty'),
  });
  vm.runInContext(`${section('  const closeActiveConversation =', '  const openChat =')}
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
