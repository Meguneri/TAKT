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
  assert.match(handlers, /mode: replyRow && !fromEdge \? 'message' : 'back'/);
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
