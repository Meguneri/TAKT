import { createStateRoute } from '../worker/state-route.mjs';
import { createConversationReads } from '../worker/conversation-reads.mjs';
import { createRealtimePoll } from '../worker/realtime-poll.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../worker/index.mjs', import.meta.url), 'utf8');
const feedSources = readFileSync(new URL('../worker/feed-sources.mjs', import.meta.url), 'utf8').split('\nexport {')[0];
const helpers = source.slice(source.indexOf('const supportsFeeds ='), source.indexOf('const callEventLabel ='));
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const schema = readFileSync(new URL('../app.py', import.meta.url), 'utf8').split('SCHEMA = """')[1].split('"""')[0];
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const newsRss = (count = 1) => `<rss><channel>${Array.from({ length: count }, (_, i) =>
  `<item><title><![CDATA[Новость ${i} &amp; факт]]></title><link>https://www.kommersant.ru/doc/${100 + i}?utm_source=rss</link>
  <pubDate>${new Date(Date.now() - i * 60000).toUTCString()}</pubDate><description><![CDATA[<p>Краткое описание</p>]]></description></item>`).join('')}</channel></rss>`;
const memeRss = (title = 'Жиза', images = 1) => `<rss><channel><item><title>${title}</title>
  <link>https://pikabu.ru/story/zhiza_14403450</link><pubDate>${new Date().toUTCString()}</pubDate>
  <description><![CDATA[${'<img src="https://cs5.pikabu.ru/s/2026/10/08/08/meme.jpg">'.repeat(images)}]]></description></item></channel></rss>`;
const memeTagPage = (properties = {}) => {
  const { title = 'Жиза', id = '14403450', linkId = id, published = new Date().toISOString(),
    imageClass = 'story-image__image', imageHost = 'cs5.pikabu.ru' } = properties;
  return `<article class="sidebar-game"><img class="story-image__image" src="https://cs5.pikabu.ru/s/sidebar.jpg"></article>
    <article class="story" data-story-id="${id}"><a href="https://pikabu.ru/story/zhiza_${linkId}" class="story__title-link">${title}</a>
    <time datetime="${published}" class="story__datetime"></time><img src="https://cs5.pikabu.ru/avatars/user.jpg">
    <img class="${imageClass}" src="https://${imageHost}/s/2026/10/08/08/meme-small.jpg"
      data-large-image="https://${imageHost}/s/2026/10/08/08/meme.jpg"></article>`;
};
const memeStory = ({ tag = 'Мемы', nsfw = false, id = '14403450', deleted = false } = {}) =>
  `<article class="story" data-story-id="${id}"><div class="story__tags"><a class="tags__tag" data-tag="${tag}">tag</a></div></article>
   <script type="application/json" class="app__config" data-entry="initParams">${JSON.stringify({
     pageName: 'story', pageRecordID: id, isNsfwStory: nsfw, isDeleted: deleted, isNsfwRestrictedCountry: false,
   })}</script>`;

function fixture(extra = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema);
  for (const migration of ['0031_message_fanout_pending.sql', '0032_security_quotas.sql']) {
    sqlite.exec(readFileSync(new URL(`../drizzle/${migration}`, import.meta.url), 'utf8'));
  }
  if (!sqlite.prepare('PRAGMA table_info(chats)').all().some((row) => row.name === 'feed_key')) {
    sqlite.exec(readFileSync(new URL('../drizzle/0033_automatic_feeds.sql', import.meta.url), 'utf8'));
  } else {
    sqlite.exec(readFileSync(new URL('../drizzle/0033_automatic_feeds.sql', import.meta.url), 'utf8')
      .replace('ALTER TABLE chats ADD COLUMN feed_key TEXT;', ''));
  }
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client ON messages(sender_id,client_id) WHERE client_id IS NOT NULL;
    INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'reader','Reader','','2026-10-08');
    CREATE TABLE test_fanout(message_id INTEGER PRIMARY KEY);`);
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { args: [], bind(...args) { this.args = args; return this; },
        async first() { return statement.get(...this.args) || null; },
        async all() { return { results: statement.all(...this.args) }; },
        async run() { if (/^\s*SELECT\b/i.test(sql) || sql.includes('RETURNING')) return this.all(); const result = statement.run(...this.args); return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; } };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const ctx = vm.createContext({ crypto: webcrypto, URL, URLSearchParams, Response, Request, TextDecoder, TextEncoder, AbortSignal, Date, json,
    textEncoder: new TextEncoder(),
    sha256Hex: async (bytes) => Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex'),
    emitChatEvent: async () => {}, chatForUser: async (_db, row) => row,
    createStateRoute, ensureSavedChat: async () => {}, reactivateDueInbox: async () => {}, appearanceForUser: async () => ({}),
    chatSummaryBatch: async () => new Map(), systemEventLabel: () => null, providerMediaFromBody: () => null,
    realtimeEvents: createRealtimePoll({ json, recordDeliveryLatencyBatch: async () => {} }).realtimeEvents,
    recordDeliveryLatencyBatch: async () => {},
    isMember: async (_db, chatId, userId) => Boolean(sqlite.prepare('SELECT 1 FROM chat_members WHERE chat_id=? AND user_id=? AND trashed_at IS NULL AND removed_at IS NULL').get(chatId, userId)),
    messageSql: (where) => `SELECT m.*, u.username, u.display_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE ${where}`,
    messageJson: (row) => row, extractMessageLinks: () => [],
    fetch: async () => { throw new Error('unexpected network'); },
    repairPendingMessageFanout: async (_db, message) => {
      if (sqlite.prepare('SELECT 1 FROM message_fanout_pending WHERE message_id=?').get(message.id)) {
        sqlite.prepare('INSERT OR IGNORE INTO test_fanout VALUES(?)').run(message.id);
        sqlite.prepare('DELETE FROM message_fanout_pending WHERE message_id=?').run(message.id);
      }
    }, ...extra });
  vm.runInContext(`${feedSources}
    ${helpers}
    ${section('const eventPayload = ', 'const { boundedRealtimeEvents } =')}
    const state = createStateRoute({ ensureSavedChat, reactivateDueInbox, appearanceForUser, chatSummaryBatch, chatForUser,
      systemEventLabel, providerMediaFromBody, feedCatalog, json });
    ${section('async function trashedChats(', 'async function trashChat(')}
    ${section('async function search(', 'async function handleRequest(')}
    globalThis.api = { ensureFeedChats, feedCatalog, subscribeFeed, supportsFeeds, state, realtimeEvents, trashedChats, search,
    parseFeedRss, parseMemeTagPage, isSafeMemeStory, safeFeedImageUrl, decodeFeedDocument, boundedFeedFetch,
    feedImageType, refreshAutomaticFeed, feedMutationGuard };`, ctx);
  return { sqlite, db, ctx, api: ctx.api, close: () => sqlite.close() };
}

test('state and trash follow visible message IDs even when timestamps go backwards', async () => {
  const f = fixture();
  try {
    f.sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(2,'peer','Peer','','now');
      INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(10,'Chat','direct','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(10,1),(10,2);
      INSERT INTO messages(id,chat_id,sender_id,body,created_at,read_at,deleted_at) VALUES
        (21,10,1,'first','2099',NULL,NULL),(22,10,1,'second','2098','seen',NULL),
        (23,10,2,'third','2097',NULL,NULL),(24,10,1,'deleted','2100',NULL,'2101');`);
    const user = {id:1};
    const chat = (await (await f.api.state(f.db, user)).json()).chats[0];
    assert.equal(chat.last_message_id, 23);
    assert.equal(chat.last_sender_id, 2);
    assert.equal(chat.last_sent_message_id, 22);
    assert.equal(chat.last_sent_read_at, 'seen');
    f.sqlite.exec("UPDATE chat_members SET trashed_at='now' WHERE user_id=1 AND chat_id=10");
    const trash = (await (await f.api.trashedChats(f.db, user)).json()).chats[0];
    assert.equal(trash.last_message_id, 23);
    assert.equal(trash.last_message, 'third');
  } finally { f.close(); }
});

test('state reuses one chat summary for inbox reminders and call history', async () => {
  const enriched = [];
  const f = fixture({
    chatForUser: async (_db, row) => {
      enriched.push(row.id);
      return { ...row, title: 'Enriched title', avatar: 'Profile avatar' };
    },
  });
  try {
    f.sqlite.exec(`INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(10,'Raw title','direct','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(10,1);
      INSERT INTO messages(id,chat_id,sender_id,body,created_at,read_at) VALUES
        (21,10,1,'first','now',NULL),(22,10,1,'second','now','read-latest');
      WITH RECURSIVE items(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM items WHERE id < 20)
      INSERT INTO inbox_items(user_id,chat_id,message_id,kind,status,created_at)
      SELECT 1,10,21,'later','later','now' FROM items;
      WITH RECURSIVE items(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM items WHERE id < 8)
      INSERT INTO calls(id,chat_id,initiator_id,mode,status,created_at)
      SELECT 'call-' || id,10,1,'audio','ended','now' FROM items;`);
    const prepared = [], batchSizes = [];
    const prepare = f.db.prepare;
    f.db.prepare = sql => { prepared.push(sql); return prepare(sql); };
    const batch = f.db.batch;
    f.db.batch = statements => { batchSizes.push(statements.length); return batch(statements); };
    const state = await (await f.api.state(f.db, { id: 1 })).json();
    assert.deepEqual(enriched, [10]);
    assert.deepEqual(batchSizes, [5]);
    assert.equal(state.chats[0].last_sent_message_id, 22);
    assert.equal(state.chats[0].last_sent_read_at, 'read-latest');
    assert.equal(state.inbox.length, 20);
    assert.ok(state.inbox.every(item => item.sender === 'Reader' && item.chat_kind === 'direct'));
    assert.equal(state.calls.length, 8);
    assert.ok([...state.inbox, ...state.calls].every(item => item.title === 'Enriched title' && item.avatar === 'Profile avatar'));
    assert.ok(prepared.every(sql => !sql.includes('SELECT * FROM chats WHERE id = ?')));
  } finally { f.close(); }
});

test('feed capability is an exact feature token and old state keeps ordinary chats while hiding feed data', async () => {
  const f = fixture();
  try {
    const capability = (value) => f.api.supportsFeeds(new Request('https://takt.test/api/state', { headers: { 'X-Takt-Features': value } }));
    assert.equal(capability(''), false); assert.equal(capability('feeds-v10'), false);
    assert.equal(capability('other, Feeds-V1 , another'), true);
    assert.equal(f.api.supportsFeeds(new Request('https://takt.test/api/state')), false);
    await f.api.ensureFeedChats(f.db); await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    const feedId = f.sqlite.prepare("SELECT id FROM chats WHERE feed_key='news'").get().id;
    f.sqlite.exec(`DELETE FROM realtime_events;
      INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(50,'peer','Peer','','now');
      INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(100,'Normal','group','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(100,1);
      INSERT INTO inbox_items(user_id,chat_id,note,created_at) VALUES(1,100,'normal','now'),(1,${feedId},'feed','now');
      INSERT INTO drafts(user_id,chat_id,body,updated_at) VALUES(1,100,'normal','now'),(1,${feedId},'feed','now');
      INSERT INTO calls(id,chat_id,initiator_id,mode,status,created_at) VALUES
        ('normal',100,50,'audio','ringing','now'),('feed',${feedId},50,'audio','ringing','now');
      INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(1,${feedId},'chat','{}','now');`);
    const oldState = await (await f.api.state(f.db, { id: 1 })).json();
    assert.deepEqual(oldState.chats.map((chat) => chat.id), [100]);
    assert.equal(Object.hasOwn(oldState, 'feeds'), false);
    assert.deepEqual(oldState.inbox.map((item) => item.chat_id), [100]);
    assert.deepEqual(oldState.drafts.map((draft) => draft.chat_id), [100]);
    assert.deepEqual(oldState.calls.map((call) => call.id), ['normal']);
    assert.equal(oldState.incoming_call.id, 'normal'); assert.equal(oldState.event_cursor, 1);
    const newState = await (await f.api.state(f.db, { id: 1 }, capability('feeds-v1'))).json();
    assert.equal(newState.chats.length, 2); assert.equal(newState.feeds.length, 2);
    assert.equal(newState.feeds[0].subscribed, true);
    for (const key of ['inbox', 'drafts', 'calls']) assert.equal(newState[key].length, 2);
    assert.match(source, /state\(env\.DB, user, supportsFeeds\(request\)\)/);
    assert.match(source, /boundedRealtimeEvents\(env\.DB, url, user, supportsFeeds\(request\), request\.headers\.get\('x-takt-device-id'\)\)/);
  } finally { f.close(); }
});

test('old realtime skips feed events but advances raw cursors and preserves ordinary delivery', async () => {
  const f = fixture();
  try {
    await f.api.ensureFeedChats(f.db); await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    const feedId = f.sqlite.prepare("SELECT id FROM chats WHERE feed_key='news'").get().id;
    f.sqlite.exec(`DELETE FROM realtime_events;
      INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(50,'peer','Peer','','now');
      INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(100,'Normal','group','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(100,1);
      INSERT INTO messages(id,chat_id,sender_id,body,created_at) VALUES(1000,100,50,'normal','now'),(1001,${feedId},50,'feed','now');`);
    const insert = f.sqlite.prepare('INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(1,?,?,?,?)');
    for (let id = 0; id < 100; id++) insert.run(feedId, 'message', '{"message_id":1001}', 'now');
    insert.run(100, 'message', '{"message_id":1000}', 'now');
    insert.run(feedId, 'chat', '{broken', 'now');
    const events = async (after, enabled = false) => (await f.api.realtimeEvents(f.db,
      new URL(`https://takt.test/api/events?after=${after}&wait=0`), { id: 1 }, enabled)).json();
    const hiddenPage = await events(0);
    assert.equal(hiddenPage.events.length, 0); assert.equal(hiddenPage.cursor, 100);
    assert.equal(hiddenPage.latest_cursor, 102); assert.equal(hiddenPage.connected, true);
    assert.equal(f.sqlite.prepare('SELECT delivered_at FROM messages WHERE id=1001').get().delivered_at, null);
    const ordinaryPage = await events(hiddenPage.cursor);
    assert.deepEqual(ordinaryPage.events.map((event) => event.id), [101]); assert.equal(ordinaryPage.cursor, 102);
    assert.ok(f.sqlite.prepare('SELECT delivered_at FROM messages WHERE id=1000').get().delivered_at);
    assert.equal((await events(ordinaryPage.cursor)).events.length, 0);
    const capablePage = await events(100, true);
    assert.deepEqual(capablePage.events.map((event) => event.id), [101, 102]);
    assert.equal(capablePage.events[1].payload.requires_history, true);
  } finally { f.close(); }
});

test('old global search and trash hide feeds while explicit feed history search stays accessible', async () => {
  const f = fixture();
  try {
    await f.api.ensureFeedChats(f.db); await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    const feedId = f.sqlite.prepare("SELECT id FROM chats WHERE feed_key='news'").get().id;
    f.sqlite.exec(`INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(100,'Normal','group','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(100,1);
      INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(100,1,'needle normal','now'),(${feedId},1,'needle feed','now');`);
    const oldResults = await (await f.api.search(f.db, 'needle', { id: 1 })).json();
    assert.deepEqual(oldResults.results.map((item) => item.chat_id), [100]);
    const capableResults = await (await f.api.search(f.db, 'needle', { id: 1 }, new URLSearchParams(), true)).json();
    assert.equal(capableResults.results.length, 2);
    const scoped = await (await f.api.search(f.db, 'needle', { id: 1 }, new URLSearchParams({ chat_id: String(feedId) }))).json();
    assert.deepEqual(scoped.results.map((item) => item.chat_id), [feedId]);
    f.sqlite.prepare("UPDATE chat_members SET trashed_at='now' WHERE user_id=1").run();
    assert.deepEqual((await (await f.api.trashedChats(f.db, { id: 1 })).json()).chats.map((chat) => chat.id), [100]);
    assert.equal((await (await f.api.trashedChats(f.db, { id: 1 }, true)).json()).chats.length, 2);
  } finally { f.close(); }
});

test('feed catalog is opt-in, and repeated subscriptions preserve mute preferences and chat identity', async () => {
  const f = fixture();
  try {
    await f.api.ensureFeedChats(f.db); await f.api.ensureFeedChats(f.db);
    const catalog = await f.api.feedCatalog(f.db, 1);
    assert.equal(catalog.length, 2); assert.ok(catalog.every((feed) => feed.chat_id && !feed.subscribed));
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_members WHERE user_id=1').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM chats').get().n, 2);
    const chat = (await (await f.api.subscribeFeed(f.db, 'news', { id: 1 })).json()).chat;
    assert.equal(chat.feed_key, 'news');
    const { messages } = createConversationReads({ ...f.ctx, pinnedMessagesForChat: () => [] });
    const history = await (await messages(f.db, chat.id, {id: 1})).json();
    assert.equal(history.chat.feed_key, 'news', 'opening history keeps the read-only source identity');
    assert.equal(f.sqlite.prepare('SELECT mode FROM chat_notification_settings WHERE user_id=1').get().mode, 'muted');
    f.sqlite.prepare("UPDATE chat_notification_settings SET mode='all' WHERE user_id=1").run();
    f.sqlite.prepare('UPDATE chat_read_state SET last_read_message_id=99 WHERE user_id=1').run();
    const repeated = (await (await f.api.subscribeFeed(f.db, 'news', { id: 1 })).json()).chat;
    assert.equal(repeated.id, chat.id);
    assert.equal(f.sqlite.prepare('SELECT mode FROM chat_notification_settings WHERE user_id=1').get().mode, 'all');
    assert.equal(f.sqlite.prepare('SELECT last_read_message_id FROM chat_read_state WHERE user_id=1').get().last_read_message_id, 99);
    f.sqlite.prepare("UPDATE chat_members SET trashed_at='now' WHERE user_id=1").run();
    await f.api.ensureFeedChats(f.db);
    assert.equal((await f.api.feedCatalog(f.db, 1))[0].subscribed, false);
    assert.equal(f.sqlite.prepare('SELECT trashed_at FROM chat_members WHERE user_id=1').get().trashed_at, 'now');
    assert.equal((await f.api.subscribeFeed(f.db, 'unknown', { id: 1 })).status, 404);
  } finally { f.close(); }
});

test('an existing user with a publisher-like username never blocks or becomes the feed publisher', async () => {
  const f = fixture();
  try {
    f.sqlite.exec("UPDATE users SET username='takt_feed_news' WHERE id=1");
    await f.api.ensureFeedChats(f.db);
    const bot = f.sqlite.prepare("SELECT * FROM users WHERE platform_user_id='takt:feed:news'").get();
    assert.notEqual(bot.id, 1); assert.ok(bot.username.startsWith('takt_feed_news_'));
    const publisher = f.sqlite.prepare("SELECT cm.user_id FROM chat_members cm JOIN chats c ON c.id=cm.chat_id WHERE c.feed_key='news'").get();
    assert.equal(publisher.user_id, bot.id);
  } finally { f.close(); }
});

test('per-user notification modes reach feed and ordinary chat summaries and settings changes stay private', async () => {
  const f = fixture({ presenceNow: () => 1800000000, validQuietTime: value => /^\d\d:\d\d$/.test(value),
    validTimezone: value => value === 'UTC', validNotificationModes: new Set(['all', 'mentions', 'muted']) });
  try {
    vm.runInContext(section('async function chatSummaryBatch(', 'const { messageJson, pinnedMessagesForChat } =')
      + section('async function notificationSettings(', 'async function appearanceForUser(')
      + section('async function updateNotificationSettings(', 'async function savePushSubscription(')
      + 'globalThis.notifications = { chatForUser, chatSummaryBatch, notificationSettings, updateNotificationSettings };', f.ctx);
    await f.api.ensureFeedChats(f.db);
    await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    const feedId = f.sqlite.prepare("SELECT id FROM chats WHERE feed_key='news'").get().id;
    f.sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(50,'peer','Peer','','now');
      INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(100,'Normal','group','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(100,1);`);
    await f.api.subscribeFeed(f.db, 'news', { id: 50 });
    f.sqlite.prepare("UPDATE chat_notification_settings SET mode='mentions' WHERE user_id=50").run();
    const rows = f.sqlite.prepare('SELECT * FROM chats WHERE id IN (?,100) ORDER BY id').all(feedId);
    const api = f.ctx.notifications;
    const direct = await Promise.all(rows.map(row => api.chatForUser(f.db, row, 1)));
    const summaries = await api.chatSummaryBatch(f.db, rows, 1);
    const batched = await Promise.all(rows.map(row => api.chatForUser(f.db, row, 1, summaries)));
    assert.deepEqual(batched, direct);
    assert.equal(direct.find(chat => chat.id === feedId).notification_mode, 'muted');
    assert.equal(direct.find(chat => chat.id === 100).notification_mode, 'all');
    assert.equal((await api.chatForUser(f.db, rows.find(row => row.id === feedId), 50)).notification_mode, 'mentions');
    f.sqlite.prepare('DELETE FROM chat_notification_settings WHERE user_id=1 AND chat_id=?').run(feedId);
    assert.equal((await api.chatForUser(f.db, rows[0], 1)).notification_mode, 'muted');
    assert.equal((await api.chatForUser(f.db, rows[0], 1, await api.chatSummaryBatch(f.db, rows, 1))).notification_mode, 'muted');
    const settingsUrl = new URL(`https://takt.test/api/notification-settings?chat_id=${feedId}`);
    assert.equal((await (await api.notificationSettings(f.db, settingsUrl, { id: 1 })).json()).chat.mode, 'muted');
    f.sqlite.exec('DELETE FROM realtime_events');
    const request = new Request(settingsUrl, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: feedId, chat_mode: 'all', quiet_enabled: true, quiet_start: '23:00', quiet_end: '07:00', timezone: 'UTC' }) });
    const saved = await api.updateNotificationSettings(request, f.db, { id: 1 });
    assert.equal(saved.status, 200, 'Read-only publishing does not block a reader notification preference.');
    const savedSettings = await saved.json();
    assert.equal(savedSettings.chat.mode, 'all');
    assert.equal(f.sqlite.prepare('SELECT mode FROM chat_notification_settings WHERE user_id=50').get().mode, 'mentions');
    const events = f.sqlite.prepare('SELECT * FROM realtime_events').all();
    assert.equal(events.length, 1); assert.equal(events[0].user_id, 1); assert.equal(events[0].chat_id, feedId);
    assert.equal(savedSettings.event_cursor, events[0].id, 'The acknowledgement fences only its own committed setting event.');
    assert.deepEqual(JSON.parse(events[0].payload), { action: 'notification-settings-changed', mode: 'all' });
    assert.equal(f.sqlite.prepare('SELECT quiet_start FROM notification_settings WHERE user_id=1').get().quiet_start, '23:00');
    await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    assert.equal(f.sqlite.prepare('SELECT mode FROM chat_notification_settings WHERE user_id=1').get().mode, 'all');
  } finally { f.close(); }
});

test('RSS parsing retains Russian text, source attribution, newest-eight limit and safe images', () => {
  const f = fixture();
  try {
    const parsed = f.api.parseFeedRss(newsRss(15), 'news');
    assert.equal(parsed.length, 8); assert.equal(parsed[0].title, 'Новость 0 & факт');
    assert.equal(parsed[0].source_url, 'https://www.kommersant.ru/doc/100');
    assert.match(parsed[0].body, /Источник: Коммерсантъ\nhttps:\/\/www\.kommersant\.ru\/doc\/100$/);
    assert.equal(f.api.parseFeedRss(memeRss(), 'memes').length, 1);
    assert.equal(f.api.parseFeedRss(memeRss('Фотоальбом', 2), 'memes').length, 0);
    for (const value of ['https://127.0.0.1/s/a.jpg', 'https://cs5.pikabu.ru.evil.test/s/a.jpg',
      'https://cs5.pikabu.ru:8443/s/a.jpg', 'https://user@cs5.pikabu.ru/s/a.jpg', 'https://cs5.pikabu.ru/other/a.jpg']) {
      assert.equal(f.api.safeFeedImageUrl(value), null);
    }
    assert.throws(() => f.api.parseFeedRss('<!DOCTYPE rss><rss/>', 'news'), /invalid feed/);
    const cp1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
    assert.equal(f.api.decodeFeedDocument(cp1251, new Headers({ 'content-type': 'text/html; charset=windows-1251' })), 'Привет');
  } finally { f.close(); }
});

test('RSS keeps the newest duplicate before applying the result limit', () => {
  const f = fixture();
  try {
    const feed = newsRss(16)
      .replace('/doc/101?', '/doc/100?')
      .replace('/doc/103?', '/doc/102?');
    const result = f.api.parseFeedRss(feed, 'news');
    assert.equal(result.length, 8);
    assert.deepEqual(Array.from(result, item => item.source_url.match(/\d+$/)[0]),
      ['100', '102', '104', '105', '106', '107', '108', '109']);
    assert.match(result[0].title, /0 &/);
    assert.match(result[1].title, /2 &/);
  } finally { f.close(); }
});

test('message events retain a per-recipient exact mention signal from the full body after compaction', async () => {
  const f = fixture();
  try {
    vm.runInContext(section('const mentionsUsername =', 'async function youtubeLinkPreview(')
      + 'globalThis.eventStatements = chatEventStatements;', f.ctx);
    f.sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(50,'peer','Peer','','now');
      INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(100,'Normal','group','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(100,1),(100,50);`);
    const raw = 'Long body '.repeat(2000) + '@reader! @peer2';
    const statements = await f.ctx.eventStatements(f.db, 100, 'message', { message_id: 1000,
      body: raw, attachments: [] }, null, null, raw);
    await f.db.batch(statements);
    const rows = f.sqlite.prepare('SELECT user_id,payload FROM realtime_events ORDER BY user_id').all();
    assert.equal(rows.length, 2);
    assert.equal(JSON.parse(rows[0].payload).mentioned, true);
    assert.equal(JSON.parse(rows[1].payload).mentioned, false);
    assert.equal(JSON.parse(rows[0].payload).requires_history, true);
    assert.ok(rows.every(row => JSON.parse(row.payload).body.length <= 200));
  } finally { f.close(); }
});

test('memes require the exact source story, meme tag and explicit safe content flags', () => {
  const f = fixture(); const url = 'https://pikabu.ru/story/zhiza_14403450';
  try {
    assert.equal(f.api.isSafeMemeStory(memeStory(), url), true);
    for (const properties of [{ tag: 'Фотография' }, { tag: 'Не мемы' }, { nsfw: true }, { deleted: true }, { id: '98765' }]) {
      assert.equal(f.api.isSafeMemeStory(memeStory(properties), url), false);
    }
    assert.equal(f.api.isSafeMemeStory(memeStory().replace('data-entry="initParams"', 'data-entry="other"'), url), false);
  } finally { f.close(); }
});

test('Pikabu meme tag candidates preserve date and title and ignore avatars, ads and unknown markup', () => {
  const f = fixture();
  try {
    const published = new Date(Date.now() - 60000).toISOString();
    const parsed = f.api.parseMemeTagPage(memeTagPage({ title: 'Кот &amp; жизнь', published }));
    assert.equal(parsed.length, 1); assert.equal(parsed[0].title, 'Кот & жизнь');
    assert.equal(parsed[0].published_at, published);
    assert.equal(parsed[0].image_url, 'https://cs5.pikabu.ru/s/2026/10/08/08/meme.jpg');
    assert.match(parsed[0].body, /Источник: Пикабу\nhttps:\/\/pikabu\.ru\/story\/zhiza_14403450$/);
    for (const options of [{ imageClass: 'avatar' }, { imageHost: 'evil.test' }, { linkId: '999' },
      { published: 'invalid' }, { published: new Date(Date.now() - 8 * 86400000).toISOString() }]) {
      assert.equal(f.api.parseMemeTagPage(memeTagPage(options)).length, 0);
    }
    assert.equal(f.api.parseMemeTagPage('<html><p>unknown source layout</p></html>').length, 0);
    const many = Array.from({ length: 30 }, (_, id) => memeTagPage({ id: String(1000 + id), published: new Date(Date.now() - id * 1000).toISOString() })).join('');
    assert.equal(f.api.parseMemeTagPage(many).length, 24);
  } finally { f.close(); }
});

test('feed updates deduplicate source posts, share a database lease and retain history on upstream failures', async () => {
  let fetches = 0;
  const f = fixture({ fetch: async () => { fetches++; return new Response(newsRss(2), { headers: { etag: 'v1' } }); } });
  try {
    await f.api.ensureFeedChats(f.db);
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), true);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM feed_items').get().n, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM test_fanout').get().n, 2);
    await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    assert.equal(f.sqlite.prepare('SELECT last_read_message_id FROM chat_read_state WHERE user_id=1').get().last_read_message_id,
      f.sqlite.prepare('SELECT MAX(id) AS id FROM messages').get().id, 'joining a cached feed starts from its current read watermark');
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), false); assert.equal(fetches, 1);
    f.sqlite.exec("UPDATE feed_poll_state SET next_poll_at=0 WHERE feed_key='news'");
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), true);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 2);
    f.ctx.fetch = async () => { throw new Error('temporary upstream outage'); };
    f.sqlite.exec("UPDATE feed_poll_state SET next_poll_at=0 WHERE feed_key='news'");
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), false);
    const state = f.sqlite.prepare("SELECT * FROM feed_poll_state WHERE feed_key='news'").get();
    assert.equal(state.lease_until, 0); assert.ok(state.next_poll_at > Date.now() / 1000);
    assert.equal(state.last_error, 'Источник временно недоступен');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 2);
  } finally { f.close(); }
});

test('two simultaneous feed polls issue only one upstream request', async () => {
  let release; let fetches = 0;
  const f = fixture({ fetch: async () => { fetches++; return new Promise((resolve) => { release = () => resolve(new Response(newsRss())); }); } });
  try {
    await f.api.ensureFeedChats(f.db);
    const first = f.api.refreshAutomaticFeed({ DB: f.db }, 'news');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), false);
    release(); assert.equal(await first, true); assert.equal(fetches, 1);
  } finally { f.close(); }
});

test('a committed feed post repairs failed realtime fanout without publishing a duplicate', async () => {
  const f = fixture({ fetch: async () => new Response(newsRss()) });
  try {
    await f.api.ensureFeedChats(f.db);
    const repair = f.ctx.repairPendingMessageFanout;
    f.ctx.repairPendingMessageFanout = async () => { throw new Error('injected fanout failure'); };
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), false);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_fanout_pending').get().n, 1);
    f.ctx.repairPendingMessageFanout = repair;
    f.sqlite.exec("UPDATE feed_poll_state SET next_poll_at=0 WHERE feed_key='news'");
    assert.equal(await f.api.refreshAutomaticFeed({ DB: f.db }, 'news'), true);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM test_fanout').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_fanout_pending').get().n, 0);
  } finally { f.close(); }
});

test('approved memes store a local attachment and rejected stories stay cached', async () => {
  let storyFetches = 0; const objects = new Map();
  const image = new Uint8Array(32); image.set([0xff, 0xd8, 0xff]);
  const f = fixture({ fetch: async (url) => {
    if (url.includes('/tag/')) return new Response(memeTagPage());
    if (url.includes('/story/')) { storyFetches++; return new Response(memeStory()); }
    return new Response(image, { headers: { 'content-type': 'image/jpeg' } });
  } });
  try {
    await f.api.ensureFeedChats(f.db);
    const env = { DB: f.db, FILES: { async put(key, bytes, options) { objects.set(key, { bytes, options }); } } };
    assert.equal(await f.api.refreshAutomaticFeed(env, 'memes'), true);
    const message = f.sqlite.prepare('SELECT * FROM messages').get(); assert.ok(message.attachment_id);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM message_attachments').get().n, 1);
    assert.equal(objects.size, 1); assert.equal([...objects.values()][0].options.httpMetadata.contentType, 'image/jpeg');
    f.sqlite.exec("UPDATE feed_poll_state SET next_poll_at=0 WHERE feed_key='memes'");
    await f.api.refreshAutomaticFeed(env, 'memes'); assert.equal(storyFetches, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 1);
    assert.equal(f.api.feedImageType(new TextEncoder().encode('<svg><script>danger</script></svg>')), null);
  } finally { f.close(); }
});

test('feed write guards preserve ordinary chats, reactions, source forwarding and leaving subscriptions', async () => {
  const f = fixture();
  try {
    await f.api.ensureFeedChats(f.db); await f.api.subscribeFeed(f.db, 'news', { id: 1 });
    const id = f.sqlite.prepare("SELECT id FROM chats WHERE feed_key='news'").get().id;
    f.sqlite.exec(`INSERT INTO chats(id,title,kind,avatar,created_at) VALUES(100,'Normal','group','','now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(100,1);
      INSERT INTO messages(id,chat_id,sender_id,body,created_at) VALUES(1000,${id},1,'Source','now');`);
    const guard = (path, method = 'POST', body) => {
      const request = new Request(`https://takt.test${path}`, { method, body: body ? JSON.stringify(body) : undefined });
      return f.api.feedMutationGuard(request, f.db, { id: 1 }, new URL(request.url));
    };
    for (const suffix of ['messages', 'attachments', 'media', 'typing', 'calls', 'members', 'invites']) {
      assert.equal((await guard(`/api/chats/${id}/${suffix}`)).status, 403);
    }
    assert.equal((await guard(`/api/chats/${id}/draft`, 'PUT')).status, 403);
    assert.equal((await guard('/api/messages/1000/forward', 'POST', { chat_id: id })).status, 403);
    assert.equal((await guard('/api/messages/1000/pin', 'PUT')).status, 403);
    assert.equal(await guard('/api/chats/100/messages'), null);
    assert.equal(await guard('/api/messages/1000/forward', 'POST', { chat_id: 100 }), null);
    assert.equal(await guard('/api/messages/1000/reactions', 'PUT', { emoji: '😂' }), null);
    assert.equal(await guard(`/api/chats/${id}/members/1`, 'DELETE'), null);
    assert.equal(await guard(`/api/chats/${id}/draft`, 'DELETE'), null);
    assert.match(source, /const feedGuard = await feedMutationGuard\(request, env\.DB, user, url\)/);
    assert.match(source, /context\.waitUntil\(refreshAutomaticFeeds\(env\)\)/);
  } finally { f.close(); }
});

test('upstream byte limits and redirects fail closed', async () => {
  let options;
  const f = fixture({ fetch: async (_url, init) => { options = init; return new Response(new Uint8Array(50)); } });
  try {
    await assert.rejects(f.api.boundedFeedFetch('https://pikabu.ru/test', 25), /source too large/);
    assert.equal(options.redirect, 'error'); assert.ok(options.signal);
  } finally { f.close(); }
});
