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

test('selection guard cannot abort a touch gesture when a browser range is stale', () => {
  const context = vm.createContext({
    window: { getSelection: () => ({ isCollapsed: false, toString: () => 'stale', rangeCount: 1, getRangeAt: () => { throw new Error('detached range'); } }) },
  });
  vm.runInContext(`${section('  const hasSelectedTextWithin =', '  const clearMobileMessageSelection =')}
    globalThis.hasSelection = hasSelectedTextWithin;`, context);

  assert.equal(context.hasSelection({}), false);
});

test('mobile conversation gestures preserve controls and dispatch immediate actions', () => {
  const handlers = section("  messageArea.addEventListener('pointerdown'", "  document.addEventListener('paste'");
  assert.match(handlers, /pointerType !== 'touch'/);
  assert.match(handlers, /button, a, input, textarea, select, video, audio/);
  assert.match(handlers, /\? row : null/);
  assert.match(handlers, /gesture\.dx < 0 && gesture\.mode === 'message'/);
  assert.match(handlers, /mode: replyRow && !fromEdge \? 'message' : 'back'/);
  assert.match(handlers, /messageArea\.addEventListener\('pointerup'/);
  assert.match(handlers, /showReplyTarget\(message/);
  assert.match(handlers, /closeActiveConversation\(\)/);
  assert.match(stylesheet, /\.message-area \{[^}]*touch-action: pan-y/);
  assert.match(stylesheet, /\.message-row\.is-reply-swiping \.message-bubble-stack/);
  assert.match(stylesheet, /\.messenger-app\.chat-open\.is-chat-back-swiping \.chat-panel/);
});
