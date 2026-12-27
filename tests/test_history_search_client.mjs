import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const conversationCommandsSource = readFileSync(new URL('../static/js/conversation-commands.js', import.meta.url), 'utf8');
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const historySource = readFileSync(new URL('../static/js/conversation-history.js', import.meta.url), 'utf8');
const paginationSource = readFileSync(new URL('../static/js/conversation-pagination.js', import.meta.url), 'utf8');
const dateSource = readFileSync(new URL('../static/js/date-formatting.js', import.meta.url), 'utf8');
const searchSource = readFileSync(new URL('../static/js/message-search.js', import.meta.url), 'utf8');
const dateHarness = () => {
  const context = vm.createContext({ currentLocale: 'ru', tr: (ru) => ru, Intl, Date });
  context.window = context;
  vm.runInContext(dateSource, context);
  context.dates = context.TaktDateFormatting({getLocale: () => context.currentLocale, tr: context.tr});
  return context;
};
const stylesheet = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const historyControlsSource = readFileSync(new URL('../static/js/conversation-history-controls.js', import.meta.url), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const payload = (ids, next_before = null, focus_message_id = 0) => ({ chat: { id: 7 }, messages: ids.map((id) => ({ id, created_at: String(id).padStart(8, '0') })), next_before, focus_message_id });

test('conversation dates use compact relative labels and stable local calendar keys', () => {
  const context = dateHarness();
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const old = new Date(today); old.setFullYear(old.getFullYear() - 1);
  assert.equal(context.dates.formatConversationDate(today), 'Сегодня');
  assert.equal(context.dates.formatConversationDate(yesterday), 'Вчера');
  assert.match(context.dates.calendarDateKey(today), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(context.dates.formatConversationDate(old), /\d{4}/);
  assert.equal(context.dates.calendarDateKey('broken'), '');
});

test('time formatting preserves invalid input, formatter reuse and live language changes', () => {
  const context = dateHarness();
  const value = new Date(2026, 1, 4, 17, 35);
  const format = context.dates.formatTime;
  assert.equal(format('broken'), '');
  assert.equal(format(null), '');
  assert.equal(format(value), new Intl.DateTimeFormat('ru', {hour:'2-digit',minute:'2-digit'}).format(value));
  const cached = format.formatter;
  format(value);
  assert.equal(format.formatter, cached);
  context.currentLocale = 'en';
  assert.equal(format(value), new Intl.DateTimeFormat('en', {hour:'2-digit',minute:'2-digit'}).format(value));
  assert.notEqual(format.formatter, cached);
  assert.equal(context.dates.formatConversationDate('broken'), '');
});

test('conversation dates use one separate scrolling indicator and compact glass labels', () => {
  assert.match(stylesheet, /\.date-divider\s*\{[^}]*position:\s*relative/);
  assert.doesNotMatch(stylesheet, /\.message-area\.is-scrolling \.date-divider/);
  assert.match(stylesheet, /\.date-scroll-indicator\s*\{[^}]*position:\s*absolute/);
  assert.match(stylesheet, /\.date-divider, \.date-scroll-indicator \{[^}]*inline-size: max-content;[^}]*max-inline-size: calc\(100% - 32px\);[^}]*background: var\(--surface-solid\)/);
  assert.match(stylesheet, /\.date-scroll-indicator \{[^}]*--date-opacity: 86%/);
});

function historyHarness() {
  const requests = [], renders = [], restored = [];
  const cache = new Map([[7, payload([10, 11], 10)]]);
  const context = vm.createContext({
    activeChatId: 7, historyNavigationEpoch: 1, conversationCache: cache,
    conversationRenderStart: new Map([[7, 0]]), conversationRenderChunkSize: 18,
    historyPageRequests: new Map(), laterHistoryPageRequests: new Map(), historyLoadErrors: new Set(), laterHistoryLoadErrors: new Set(), loadingEarlierMessages: false,
    syncEarlierMessagesControl() {}, syncLaterMessagesControl() {}, requestStartupJson: (url) => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
    compareMessagesChronologically: (a, b) => a.id - b.id,
    anchorPosition: 1, messageArea: { scrollTop: 20 },
    captureReadingAnchor: () => ({ position: context.anchorPosition }),
    restoreReadingAnchor: (anchor) => restored.push(anchor),
    rememberConversation: (value) => cache.set(7, value), renderMessages: (value) => renders.push(value),
    tr: (ru) => ru, showToast() {},
  });
  context.getNavigationEpoch = () => context.historyNavigationEpoch;
  context.getActiveChatId = () => context.activeChatId;
  context.setLoadingEarlier = value => { context.loadingEarlierMessages = value; };
  vm.runInContext(`${historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.lastIndexOf('\n  return {'))}
    ${paginationSource.slice(paginationSource.indexOf('  const loadEarlierHistory ='), paginationSource.lastIndexOf('\n  return {'))} globalThis.api = { mergeHistoryPage, mergeFocusedHistoryPage, loadEarlierHistory, loadLaterHistory };`, context);
  return { context, cache, requests, renders, restored };
}

test('older page preserves the reading position at response time and prevents duplicate requests', async () => {
  const { context, cache, requests, restored } = historyHarness();
  const load = context.api.loadEarlierHistory(7);
  await context.api.loadEarlierHistory(7);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /peek=1&before=10&limit=80$/);
  context.anchorPosition = 42;
  requests[0].resolve(payload([8, 9])); await load;
  assert.deepEqual(Array.from(cache.get(7).messages, (message) => message.id), [8, 9, 10, 11]);
  assert.equal(cache.get(7).next_before, null);
  assert.equal(restored[0].position, 42);
  assert.equal(context.historyPageRequests.size, 0);
});

test('history retry retains the cursor and loaded conversation after a network failure', async () => {
  const { context, cache, requests } = historyHarness();
  const load = context.api.loadEarlierHistory(7);
  requests[0].reject(new TypeError('offline')); await load;
  assert.equal(cache.get(7).next_before, 10);
  assert.equal(context.historyLoadErrors.has(7), true);
  const retry = context.api.loadEarlierHistory(7);
  assert.equal(requests[1].url, requests[0].url);
  requests[1].resolve(payload([8, 9])); await retry;
  assert.equal(context.historyLoadErrors.has(7), false);
});

test('a history page arriving after navigation cannot change the conversation', async () => {
  const { context, cache, requests, renders } = historyHarness();
  const load = context.api.loadEarlierHistory(7);
  context.historyNavigationEpoch += 1;
  requests[0].resolve(payload([8, 9])); await load;
  assert.equal(renders.length, 0);
  assert.deepEqual(cache.get(7).messages.map((message) => message.id), [10, 11]);
});

test('source history continues downward in bounded pages without losing the focused context', async () => {
  const { context, cache, requests, renders } = historyHarness();
  cache.set(7, { ...payload([50, 51, 52], 50, 51), next_after: 52 });
  const load = context.api.loadLaterHistory(7);
  await context.api.loadLaterHistory(7);
  assert.equal(requests.length, 1, 'a scroll burst must not duplicate the page request');
  assert.match(requests[0].url, /peek=1&after=52&limit=80$/);
  requests[0].resolve({ ...payload([53, 54]), next_after: 54 }); await load;
  assert.deepEqual(Array.from(cache.get(7).messages, (message) => message.id), [50, 51, 52, 53, 54]);
  assert.equal(cache.get(7).focus_message_id, 51);
  assert.equal(cache.get(7).next_before, 50);
  assert.equal(cache.get(7).next_after, 54);
  assert.equal(renders.length, 1);
  const refreshed = context.api.mergeFocusedHistoryPage(cache.get(7), { ...payload([50, 51, 52], 50, 51), next_after: 52 });
  assert.deepEqual(Array.from(refreshed.messages, (message) => message.id), [50, 51, 52, 53, 54]);
  assert.equal(refreshed.next_after, 54, 'a background refresh must not forget pages loaded below the source');
  const next = context.api.loadLaterHistory(7);
  requests[1].resolve({ ...payload([55]), next_after: null }); await next;
  assert.equal(cache.get(7).next_after, null);
});

test('a late downward history page cannot replace a different navigation', async () => {
  const { context, cache, requests, renders } = historyHarness();
  cache.set(7, { ...payload([50, 51], null, 50), next_after: 51 });
  const load = context.api.loadLaterHistory(7);
  context.historyNavigationEpoch += 1;
  requests[0].resolve({ ...payload([52]), next_after: null }); await load;
  assert.deepEqual(Array.from(cache.get(7).messages, (message) => message.id), [50, 51]);
  assert.equal(renders.length, 0);
});

test('a failed newer page remains retryable without discarding the source', async () => {
  const { context, cache, requests } = historyHarness();
  cache.set(7, { ...payload([50, 51], null, 50), next_after: 51 });
  const first = context.api.loadLaterHistory(7);
  requests[0].reject(new TypeError('offline')); await first;
  assert.equal(context.laterHistoryLoadErrors.has(7), true);
  assert.equal(cache.get(7).next_after, 51);
  const retry = context.api.loadLaterHistory(7);
  assert.equal(requests[1].url, requests[0].url);
  requests[1].resolve({ ...payload([52]), next_after: null }); await retry;
  assert.equal(context.laterHistoryLoadErrors.has(7), false);
  assert.equal(cache.get(7).next_after, null);
});

test('scrolling toward the end of focused history fetches more without marking a partial page as the end', () => {
  assert.match(historyControlsSource, /syncConversationScrollIntent\(remaining, focusedCursor\)/);
  const viewport = readFileSync(new URL('../static/js/conversation-viewport.js', import.meta.url), 'utf8');
  assert.match(viewport, /!focusedCursor && remaining <= 2\) setFollowsEnd\(true\)/);
  assert.match(historyControlsSource, /focusedCursor && remaining <= 180\) void loadLaterHistory\(chatId\)/);
  assert.match(conversationCommandsSource, /'load-later-messages': \(\) => \{ void loadLaterHistory\(Number\(navigation\.activeChatId\)\); return; \}/);
});

test('background refresh keeps loaded history, updates overlapping messages and retains its cursor', () => {
  const { context } = historyHarness();
  const current = payload([1, 2, 3, 4], 1);
  const latest = payload([3, 4, 5], 3);
  latest.messages[0].body = 'edited';
  const merged = context.api.mergeHistoryPage(current, latest);
  assert.deepEqual(Array.from(merged.messages, (message) => message.id), [1, 2, 3, 4, 5]);
  assert.equal(merged.messages[2].body, 'edited');
  assert.equal(merged.next_before, 1);
  assert.equal(context.api.mergeHistoryPage(current, payload([30], null, 30)).messages.length, 1);
});

function node() {
  return { children: [], dataset: {}, textContent: '',
    setAttribute(key, value) { this[key] = value; },
    classList: { add() {}, remove() {} },
    append(...items) { this.children.push(...items); }, replaceChildren() { this.children = []; },
    get childElementCount() { return this.children.length; } };
}
function searchHarness() {
  const requests = [];
  const fields = Object.entries({ chat_id: '', sender: '', from: '', to: '', kind: 'all' }).map(([name, value]) => ({ dataset: { searchFilter: name }, value }));
  const results = node();
  const context = vm.createContext({
    AbortController, URLSearchParams, searchFilters: fields, searchResults: results,
    searchStatus: node(), searchMore: node(), searchController: null, searchCursor: null, searchSpecKey: '', searchRequestToken: 0,
    searchDialog: { open: true }, searchTimer: 0, searchingChats: false, tr: (ru) => ru, getLocale: () => 'ru',
    make: (_tag, _class, text) => ({ ...node(), textContent: text }), makeAvatar: node,
    compactMediaPreview: (result) => result.attachment ? { ...node(), kind: 'preview' } : null,
    attachmentPreviewLabel: (attachment, count) => count > 1 ? `Медиа · ${count}` : attachment ? 'Файл' : 'Вложение',
    waitForClientOperation: (promise) => promise,
    requestJson: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })),
  });
  const from = searchSource.indexOf('  const searchParameters =');
  vm.runInContext(`${searchSource.slice(from, searchSource.indexOf('  const scheduleSearch =', from))}
    globalThis.api = { searchParameters, renderSearch, searchExcerptParts };`, context);
  return { context, fields, results, requests };
}

test('date filters include the entire selected local day and reject reversed ranges', () => {
  const { context, fields } = searchHarness();
  fields.find((field) => field.dataset.searchFilter === 'from').value = '2026-01-31';
  fields.find((field) => field.dataset.searchFilter === 'to').value = '2026-01-31';
  const params = context.api.searchParameters('');
  assert.equal(params.get('from'), new Date('2026-01-31T00:00:00').toISOString());
  assert.equal(params.get('until'), new Date('2026-02-01T00:00:00').toISOString());
  fields.find((field) => field.dataset.searchFilter === 'from').value = '2026-02-02';
  assert.throws(() => context.api.searchParameters(''), /дата/);
});

test('older WebViews can search by text and by filter without URLSearchParams.size or replaceAll', async () => {
  const { context, fields, requests, results } = searchHarness();
  context.URLSearchParams = class extends URLSearchParams { get size() { return undefined; } };
  vm.runInContext('delete String.prototype.replaceAll; delete Intl.Segmenter;', context);
  await context.api.renderSearch('  ');
  assert.equal(requests.length, 0);
  const search = context.api.renderSearch('елка');
  assert.equal(requests.length, 1);
  requests[0].resolve({ results: [{ id: 8, chat_id: 7, created_at: '2026-09-05', body: 'Ёлка и ёлка' }] });
  await search;
  assert.equal(results.childElementCount, 1);
  const excerpt = context.api.searchExcerptParts({ body: 'Ёлка и ёлка' }, 'елка');
  assert.deepEqual(Array.from(excerpt.parts.filter(part => part.match), part => part.text), ['Ёлка', 'ёлка']);
  fields.find(field => field.dataset.searchFilter === 'kind').value = 'files';
  const filtered = context.api.renderSearch('');
  assert.equal(requests[1].url, '/api/search?kind=files');
  requests[1].resolve({ results: [] });
  await filtered;
  assert.equal(results.childElementCount, 0);
});

test('long plain excerpts keep local highlights and skip per-character segmentation', () => {
  const { context } = searchHarness();
  let segmenters = 0;
  context.Intl = { Segmenter: class extends Intl.Segmenter {
    constructor(...args) { super(...args); segmenters++; }
  }};
  const body = 'a'.repeat(3000) + 'Ёлка и ёлка ' + 'z'.repeat(3000);
  const { parts } = context.api.searchExcerptParts({ body }, 'елка');
  assert.equal(parts.map(part => part.text).join(''), '…' + body.slice(2945, 3165) + '…');
  assert.deepEqual(Array.from(parts.filter(part => part.match), part => part.text), ['Ёлка', 'ёлка']);
  assert.equal(segmenters, 0);
  for (const text of ['Café', 'ﬁle']) {
    const unicode = context.api.searchExcerptParts({ body: text }, 'café file');
    assert.equal(unicode.parts.find(part => part.match).text, text);
  }
  assert.equal(segmenters, 1);
});

test('changing search filters aborts and ignores the previous response', async () => {
  const { context, fields, results, requests } = searchHarness();
  const old = context.api.renderSearch('смета');
  fields.find((field) => field.dataset.searchFilter === 'kind').value = 'files';
  const latest = context.api.renderSearch('смета');
  assert.equal(requests[0].options.signal.aborted, true);
  assert.equal(new URL(requests[1].url, 'https://takt.test').searchParams.get('kind'), 'files');
  requests[1].resolve({ results: [{ id: 20, chat_id: 7, created_at: '2026-09-05' }], next_before: null }); await latest;
  requests[0].resolve({ results: [{ id: 10, chat_id: 7 }], next_before: 10 }); await old;
  assert.equal(results.children.length, 1);
  assert.equal(results.children[0].dataset.searchMessageId, 20);
});

test('search automatically crosses empty scan pages until an old match', async () => {
  const { context, requests, results } = searchHarness();
  const search = context.api.renderSearch('редкость');
  for (let i = 0; i < 8; i += 1) {
    requests[i].resolve({ results: [], next_before: 1000 - i }); await tick();
    assert.match(context.searchStatus.textContent, /Ищем/);
  }
  assert.equal(requests.length, 9);
  assert.match(requests[8].url, /before=993/);
  requests[8].resolve({ results: [{ id: 900, chat_id: 7, created_at: '2026-09-05' }], next_before: null }); await search;
  assert.equal(results.childElementCount, 1);
  assert.equal(context.searchMore.hidden, true);
});

test('a non-progressing search cursor stops with retry instead of looping', async () => {
  const { context, requests } = searchHarness();
  const search = context.api.renderSearch('редкость');
  requests[0].resolve({ results: [], next_before: 100 }); await tick();
  requests[1].resolve({ results: [], next_before: 100 }); await search;
  assert.equal(requests.length, 2);
  assert.match(context.searchStatus.textContent, /не продвинулся/);
  assert.equal(context.searchMore.textContent, 'Повторить');
});


test('search pagination retry preserves results and uses the same cursor', async () => {
  const { context, requests, results } = searchHarness();
  const first = context.api.renderSearch('смета');
  requests[0].resolve({ results: [{ id: 500, chat_id: 7, created_at: '2026-09-05' }], next_before: 500 }); await first;
  const failed = context.api.renderSearch('смета', true); requests[1].reject(new Error('offline')); await failed;
  assert.equal(results.childElementCount, 1);
  assert.equal(context.searchMore.disabled, false);
  const retry = context.api.renderSearch('смета', true);
  assert.equal(requests[2].url, requests[1].url);
  requests[2].resolve({ results: [], next_before: null }); await retry;
  assert.equal(results.childElementCount, 1);
});

test('search results show attachment context when the message has no caption', async () => {
  const { context, requests, results } = searchHarness();
  const search = context.api.renderSearch('документ');
  requests[0].resolve({ results: [{ id: 5, chat_id: 7, chat_title: 'Проект', sender: 'Анна', created_at: '2026-09-05', body: '', attachment: { name: 'план.pdf' } }], next_before: null });
  await search;
  const card = results.children[0];
  assert.equal(card.children.some((child) => child.kind === 'preview'), true);
  const excerpt = card.children.find((child) => child.children?.length)?.children.at(-1);
  assert.equal(excerpt.children.map(child => child.textContent).join(''), 'Имя файла: план.pdf');
});


test('single-character queries remain actual queries in both chat and global search', () => {
  const { context, fields } = searchHarness();
  assert.equal(context.api.searchParameters('7').get('q'), '7');
  fields[0].value = '7';
  assert.equal(context.api.searchParameters('я').get('q'), 'я');
});

test('search excerpts reveal late matches and preserve Unicode text safely', () => {
  const { context } = searchHarness();
  const excerpt = context.api.searchExcerptParts({ body: 'Начало. '.repeat(70) + 'Отчёт ﬁle <script> конец' }, 'отчет file');
  assert.equal(excerpt.parts[0].text, '…');
  assert.ok(excerpt.parts.some(part => part.match && part.text === 'Отчёт'));
  assert.ok(excerpt.parts.some(part => part.match && part.text === 'ﬁle'));
  assert.ok(excerpt.parts.map(part => part.text).join('').includes('<script>'));
  const combined = context.api.searchExcerptParts({ body: 'Café встреча' }, 'café');
  assert.equal(combined.parts.find(part => part.match).text, 'Café');
});

test('search excerpts explain matches in transcript and attachment names', () => {
  const { context } = searchHarness();
  const voice = context.api.searchExcerptParts({ body: 'Голосовое сообщение', transcript: 'Смета готова' }, 'смета');
  assert.equal(voice.label, 'Расшифровка');
  assert.equal(voice.parts.find(part => part.match).text, 'Смета');
  const file = context.api.searchExcerptParts({ body: 'Держи', attachments: [{name:'договор.pdf'}] }, 'договор');
  assert.equal(file.label, 'Имя файла');
  assert.equal(file.parts.find(part => part.match).text, 'договор');
});

test('search jumps to a mounted result without fetching and removes its highlight after one second', () => {
  const actions = {hidden: false, toggleAttribute(_, value) { this.hidden = value; }};
  const returnButton = {hidden: false, toggleAttribute(_, value) { this.hidden = value; }};
  const styles = new Set(), moves = [], timers = new Map(), requests = [];
  let timerId = 0, mounted = true, closed = 0;
  const window = {
    setTimeout(fn, delay) { timers.set(++timerId, {fn, delay}); return timerId; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(readFileSync(new URL('../static/js/message-navigation.js', import.meta.url), 'utf8'), {window});
  const row = {classList: {add: key => styles.add(key), remove: key => styles.delete(key)},
    scrollIntoView: options => moves.push(options)};
  const navigation = window.TaktMessageNavigation({
    app: {querySelector: selector => selector === '[data-history-actions]' ? actions : returnButton},
    messageArea: {querySelector: () => mounted ? row : null},
    motionPreference: {matches: false}, releaseConversationEnd() {},
    getActiveChatId: () => 7, getRenderedChatId: () => 7, getCachedFocus: () => null, isNavigating: () => false,
    openChat: (...args) => requests.push(args), tr: ru => ru,
  });
  const close = () => closed++;
  navigation.navigateToSource('search', 7, 42, close);
  assert.equal(closed, 1);
  assert.equal(requests.length, 0);
  assert.equal(moves[0].block, 'center');
  assert.ok(styles.has('is-search-focus'));
  assert.ok(actions.hidden && returnButton.hidden);
  const timeout = timers.values().next().value;
  assert.equal(timeout.delay, 1000);
  timeout.fn();
  assert.equal(styles.size, 0);

  mounted = false;
  navigation.navigateToSource('search', 7, 41, close);
  assert.deepEqual(requests.at(-1), [7, false, true, true, 41]);
  assert.equal(navigation.isSearchSource(7, 41), true);
  navigation.syncHistoryActions(7, 41);
  assert.ok(actions.hidden && returnButton.hidden);

  navigation.navigateToSource('shared', 7, 41, close);
  navigation.syncHistoryActions(7, 41);
  assert.equal(actions.hidden, false);
  assert.equal(returnButton.hidden, false);
  assert.equal(navigation.isSearchSource(7, 41), false);
});


test('queued history scrolling neither repeats work per frame nor changes a newly opened chat', () => {
  const frames = [];
  const requests = [];
  let epoch = 0;
  let chatId = 7;
  let listener;
  const window = { requestAnimationFrame: (callback) => frames.push(callback) };
  const noop = () => {};
  vm.runInNewContext(historyControlsSource, { window });
  const { bindHistoryScroll } = window.TaktConversationHistoryControls({
    getChatId: () => chatId, getNavigationEpoch: () => epoch, followsEnd: () => false,
    messageArea: {
      scrollHeight: 1000, scrollTop: 20, clientHeight: 500,
      addEventListener: (_type, callback) => { listener = callback; },
      querySelector: () => ({ disabled: false, dataset: {} }),
    },
    dateScrollIndicator: {}, conversationCache: new Map([[7, {}], [8, {}]]),
    conversationRenderStart: new Map([[7, 0], [8, 0]]), isLoadingEarlier: () => false,
    loadEarlierHistory: (id) => requests.push(id),
    scheduleConversationWindow: noop, syncConversationScrollIntent: noop, scheduleConversationViewportCapture: noop,
    syncConversationJumpBottom: noop, syncConversationDateIndicator: noop,
  });
  bindHistoryScroll();
  listener();
  listener();
  assert.equal(frames.length, 2, 'one date update and one history reveal are queued');
  const oldReveal = frames.pop();
  chatId = 8;
  epoch += 1;
  oldReveal();
  assert.deepEqual(requests, []);
  listener();
  frames.pop()();
  assert.deepEqual(requests, [8]);
});

test('search shortcuts use native focus, leave caret editing and IME untouched, and include pagination', () => {
  const window = {};
  vm.runInNewContext(searchSource, {window});
  let focused = null;
  const control = () => ({ focus() { focused = this; } });
  const input = control(), first = control(), last = control(), more = control();
  const results = {querySelectorAll: () => [first, last]};
  const move = (target, key, overrides = {}, expected = true) => {
    let prevented = false;
    const event = {target, key, preventDefault() { prevented = true; }, ...overrides};
    assert.equal(window.TaktSearchKeys(event, input, results, more), expected);
    assert.equal(prevented, expected);
    return focused;
  };
  assert.equal(move(input, 'ArrowDown'), first);
  assert.equal(move(first, 'ArrowDown'), last);
  assert.equal(move(last, 'End'), more);
  assert.equal(move(more, 'Home'), first);
  assert.equal(move(first, 'ArrowUp'), input);
  more.hidden = true;
  assert.equal(move(input, 'ArrowUp'), last);
  assert.equal(move(last, 'ArrowDown'), last);
  for (const key of ['Home', 'End', 'Tab', 'ArrowLeft']) move(input, key, {}, false);
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing', 'defaultPrevented']) {
    move(input, 'ArrowDown', {[modifier]: true}, false);
  }
  move(last, 'Enter', {}, false);
  move(control(), 'ArrowDown', {}, false);
});

test('local chat search matches folded names and logins without sending a query or exposing hidden chats', async () => {
  const {context, results, requests} = searchHarness();
  context.getState = () => ({chats: [
    {id: 8, kind: 'group', title: 'Счёт на встрече'},
    {id: 9, title: 'Елена', peer_username: 'lenaProject'},
    {id: 10, title: 'Счёт', removed_at: 'yesterday'},
    {id: 11, title: 'Счёт', trashed_at: 'today'},
  ]});
  context.searchingChats = true;
  await context.api.renderSearch('СЧЕТ');
  assert.deepEqual(results.children.map(button => button.dataset.searchConversation), [8]);
  assert.equal(results.children[0].children[0]['aria-hidden'], 'true');
  await context.api.renderSearch('елена @LENAPROJECT');
  assert.deepEqual(results.children.map(button => button.dataset.searchConversation), [9]);
  await context.api.renderSearch('нет такого чата');
  assert.equal(results.childElementCount, 0);
  assert.equal(requests.length, 0);
  assert.equal(context.searchMore.hidden, true);
});

test('revocation invalidates a pending result even after search reopens for the same chat', async () => {
  const element = () => ({
    ...node(), value: '', listeners: {},
    addEventListener(name, callback) { this.listeners[name] = callback; },
    setAttribute() {}, focus() {}, select() {},
    replaceChildren(...items) { this.children = items; },
  });
  const shell = element(), scope = element(), chats = element(), filters = element(), query = element();
  const results = element(), status = element(), more = element(), label = element();
  const dialog = {
    ...element(), open: false, querySelectorAll: () => [],
    close() { this.open = false; this.listeners.close(); },
    querySelector: name => ({'.dialog-shell': shell, '.search-scope': scope, '.search-filters': filters,
      '[data-search-chats]': chats, '[data-search-scope-label]': label}[name] || element()),
  };
  const chat = {...element(), dataset: { searchFilter: 'chat_id' },
    get options() { return this.children; },
    get selectedOptions() { return this.children.filter(o => o.value === this.value); }};
  const kind = {...element(), dataset: { searchFilter: 'kind' }, value: 'all'};
  const app = {...element(), querySelectorAll: () => [chat, kind],
    querySelector: name => ({'[data-search-dialog]': dialog, '[data-global-search]': query,
      '[data-search-results]': results, '[data-search-status]': status, '[data-search-more]': more}[name] || element())};
  const state = {current_user:{id:1}, chats:[{id:7, title:'old group', events_after:0}]};
  const requests = [];
  const window = { clearTimeout() {} };
  vm.runInNewContext(searchSource, {window, AbortController, URLSearchParams,
    Option: class { constructor(text, value) { this.textContent = text; this.value = value; } }});
  const api = window.TaktMessageSearch({
    app, getState: () => state, getActiveChatId: () => 7, closeFloatingMenus() {},
    tr: text => text, openAppDialog: value => { value.open = true; },
    waitForClientOperation: promise => promise,
    requestJson: (_, options) => new Promise(resolve => requests.push({resolve, signal: options.signal})),
  });
  query.value = 'sensitive';
  api.openSearch(7);
  assert.equal(requests.length, 1);
  api.revokeSearchAccess(7);
  assert.ok(requests[0].signal.aborted);
  assert.equal(dialog.open, false);
  assert.equal(label.textContent, '');
  assert.equal(query.value, '');
  assert.equal(chat.options.length, 0);
  state.chats[0] = {id:7, title:'new group', events_after:82};
  api.openSearch(7);
  assert.equal(label.textContent, 'new group');
  requests[0].resolve({results:[{id: 37, chat_id:7, body: 'old content'}]});
  await tick();
  assert.equal(results.childElementCount, 0);
  assert.equal(more.hidden, true);
  assert.match(status.textContent, /Ищем/);
  requests[1].resolve({results: [], next_before:null});
  await tick();
  assert.match(status.textContent, /ничего не найдено/);
  api.resetSearch();
});
