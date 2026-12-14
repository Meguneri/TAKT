// Run with node --expose-gc scripts/benchmark-history.mjs.
// Deliberately excludes network, storage and browser layout from the timings.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';

if (!global.gc) throw new Error('Use node --expose-gc scripts/benchmark-history.mjs');
globalThis.window = {matchMedia: () => ({matches: true})};
await import('../static/js/conversation-history.js');
await import('../static/js/conversation-cache.js');
await import('../static/js/conversation-window.js');

const history = window.TaktConversationHistory({compareMessagesChronologically: (a, b) => a.id - b.id});
const conversationCache = new Map();
const conversationWindows = new Map();
const {rememberConversation} = window.TaktConversationCache({
  conversationCache, conversationWindows, conversationCacheLimit: 12, conversationDirty: new Set(),
});
const display = window.TaktConversationWindow({
  messageArea: {clientWidth: 360, querySelectorAll: () => [], insertBefore() {}},
  conversationWindows, make: () => ({style: {}, setAttribute() {}}),
});

function page(start) {
  // Round-trip through JSON so repeated fields have the same representation
  // as data in independent responses. No messages come from a real account.
  const messages = Array.from({length: 80}, (_, i) => ({
    id: start + i, mine: i % 2 === 0, sender: i % 2 === 0 ? 'Анна Петрова' : 'Иван Иванов',
    avatar: '/api/users/' + (i % 2 + 1) + '/avatar?v=1738499292',
    body: 'Тестовая история чата, сообщение ' + (start + i), created_at: '2026-12-13T11:05:06Z',
    read_at: '2026-12-13T11:05:08Z', delivered_at: '2026-12-13T11:05:07Z',
    attachments: [], reactions: [], media: null, reply: null, kind: 'text', deleted: false, provisional: false,
  }));
  return JSON.parse(JSON.stringify({chat: {id: 7}, next_before: start, messages}));
}

const fetchPage = history.historyRequest(page);
global.gc();
const initial = process.memoryUsage().heapUsed;
for (let i = 375; i > 0; i--) {
  const input = await fetchPage((i - 1) * 80 + 1);
  rememberConversation(history.mergeHistoryPage(conversationCache.get(7), input), {persist: false});
}
const {messages} = conversationCache.get(7);
assert.equal(messages.length, 30000);
messages.forEach((message, i) => assert.equal(message.id, i + 1));
const state = {messages, visibleIndexes: [15001], start: 15001, end: 15002, width: 360, heights: new Map()};
conversationWindows.set(7, state);
display.measureConversationWindow(7);
display.syncConversationWindowSpacers(state);
global.gc();
const heap = (process.memoryUsage().heapUsed - initial) / 2 ** 20;
const times = [];
for (let i = 0; i < 120; i++) {
  state.visibleIndexes = [15002 + i];
  const start = performance.now();
  display.syncConversationWindowSpacers(state);
  if (i >= 20) times.push(performance.now() - start);
}
times.sort((a, b) => a - b);
console.log({messages: messages.length, heapMiB: heap.toFixed(2), medianSpacersMs: ((times[49] + times[50]) / 2).toFixed(4)});
