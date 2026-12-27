import {createMessageFanout} from '../worker/message-fanout.mjs';
import {createMessageActions} from '../worker/message-actions.mjs';
import {createMessageRecords, messageSql} from '../worker/message-records.mjs';
import {exceedsMessageLimit} from '../worker/message-content.mjs';
import { createRealtimePoll } from '../worker/realtime-poll.mjs';
import {createAttachmentReads} from '../worker/attachment-reads.mjs';
import { createConversationReads } from '../worker/conversation-reads.mjs';
import { messengerAssemblyFiles, messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';

import worker, { sniffRasterAttachmentType, concealMessageSpoilers, messagePreviewSlice, pushMessageText, consumeRateLimit, encryptWebPushPayload, isQuietHours, mentionsUsername, normalizeOperationalMetric, recordDeliveryLatencyBatch, recordOperationalMetric, validateAvatarImage, vapidAuthorization } from '../dist/server/index.js';

const workerSource = readFileSync(new URL('../worker/index.mjs', import.meta.url), 'utf8');
const messageRecordsSource = readFileSync(new URL('../worker/message-records.mjs', import.meta.url), 'utf8');
const publicationSource = readFileSync(new URL('../worker/message-publication.mjs', import.meta.url), 'utf8');
const actionsSource = readFileSync(new URL('../worker/message-actions.mjs', import.meta.url), 'utf8');
const uploadsSource = readFileSync(new URL('../worker/attachment-writes.mjs', import.meta.url), 'utf8');
const conversationReadsSource = readFileSync(new URL('../worker/conversation-reads.mjs', import.meta.url), 'utf8');
const attachmentReadsSource = readFileSync(new URL('../worker/attachment-reads.mjs', import.meta.url), 'utf8');
const realtimePollSource = readFileSync(new URL('../worker/realtime-poll.mjs', import.meta.url), 'utf8');
const stateRouteSource = readFileSync(new URL('../worker/state-route.mjs', import.meta.url), 'utf8');

test('uploaded raster signatures include AVIF/HEIF without confusing MP4 or active documents',()=>{
  const box=brand=>{const bytes=new Uint8Array(24);new DataView(bytes.buffer).setUint32(0,24);bytes.set(new TextEncoder().encode('ftyp'+brand+'\0\0\0\0'+brand+'mif1'),4);return bytes;};
  assert.equal(sniffRasterAttachmentType(box('avif')),'image/avif');
  assert.equal(sniffRasterAttachmentType(box('avis')),'image/avif');
  assert.equal(sniffRasterAttachmentType(box('heic')),'image/heic');
  assert.equal(sniffRasterAttachmentType(box('mp42')),null);
  for(const [header,type] of [['BM','image/bmp'],['II*\0','image/tiff'],['MM\0*','image/tiff'],['qoif','image/qoi'],['DDS ','image/vnd-ms.dds'],['8BPS','image/vnd.adobe.photoshop']]){
    const bytes=new Uint8Array(32);bytes.set(new TextEncoder().encode(header));assert.equal(sniffRasterAttachmentType(bytes),type);
  }
  for(const text of ['<svg onload="alert(1)"></svg>','<html><script>alert(1)</script></html>','%PDF-1.7'])assert.equal(sniffRasterAttachmentType(new TextEncoder().encode(text)),null);
});
test('Worker spoilers are masked before notification and preview clipping', () => {
  const source='Начало ||'+'секрет '.repeat(100)+'|| конец';
  assert.equal(messagePreviewSlice(source),'Начало Скрытый текст конец');
  assert.equal(messagePreviewSlice('||секрет||'),'||секрет||');
  assert.equal(concealMessageSpoilers('Привет ||секрет||!'),'Привет Скрытый текст!');
  for(const literal of ['`||код||`','```||код||```','\\||обычный текст','https://example.com/a||b||c'])assert.equal(concealMessageSpoilers(literal),literal);
});
const messengerSource = messengerAssemblySource;
const messengerCss = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const messengerPage = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
const databaseSchema = readFileSync(new URL('../db/schema.ts', import.meta.url), 'utf8');

test('Worker hero sticker codec accepts only bundled IDs and retains legacy GIPHY messages', () => {
  const context = vm.createContext({URL, hotsCatalog: JSON.parse(readFileSync(new URL('../static/packs/hots/catalog.json', import.meta.url), 'utf8'))});
  vm.runInContext(workerSource.slice(workerSource.indexOf('const PROVIDER_MEDIA_PREFIX ='), workerSource.indexOf('const MLS_CIPHER_SUITE ='))
    + workerSource.slice(workerSource.indexOf('const validGiphyUrl ='), workerSource.indexOf('const normalizeReminder ='))
    + ';globalThis.decode = providerMediaFromBody;', context);
  for (const hero of ['murky', 'abathur', 'lili', 'arthas', 'diablo', 'illidan']) {
    const media = context.decode('__TAKT_STICKER__:1:hots-' + hero);
    assert.equal(media.provider, 'takt'); assert.equal(media.kind, 'sticker');
    assert.equal(media.url, '/api/packs/hots/stickers-v1.svg#' + hero);
  }
  for (const id of ['hots-unknown', '../murky', 'hots-murky#diablo', 'hots-murky:evil']) assert.equal(context.decode('__TAKT_STICKER__:1:' + id), null);
  assert.equal(context.decode('__TAKT_GIPHY__:1:gif:abc:https://media.giphy.com/abc.gif').provider, 'giphy');
  assert.equal(context.decode('__TAKT_GIPHY__:2:' + JSON.stringify({kind: 'sticker', provider_id: 'abc', url: 'https://media.giphy.com/abc.gif'})).provider, 'giphy');
  assert.equal(context.decode('__TAKT_GIPHY__:1:gif:abc:https://evil.example/abc.gif'), null);
});

test('Worker serves byte-identical bundled sprites at browser and legacy native URLs', async () => {
  const expected = readFileSync(new URL('../static/packs/hots/stickers-v1.svg', import.meta.url));
  for (const prefix of ['/api/', '/static/', '/assets/']) {
    const response = await worker.fetch(new Request('https://takt.test' + prefix + 'packs/hots/stickers-v1.svg'), {});
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'image/svg+xml');
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.equal(Buffer.compare(Buffer.from(await response.arrayBuffer()), expected), 0);
  }
  const catalog = await worker.fetch(new Request('https://takt.test/assets/js/hots-catalog.js?v=test'), {});
  assert.equal(catalog.status, 200); assert.match(await catalog.text(), /window.TaktHotsCatalog/);
});

test('large Worker drafts carry a bounded refresh hint instead of a shortened body', () => {
  const start = workerSource.indexOf('const eventPayload = ');
  const end = workerSource.indexOf('async function chatEventStatements(', start);
  const context = vm.createContext({});
  vm.runInContext(`${workerSource.slice(start,end)}; globalThis.serialize = eventPayload;`,context);
  const payload = JSON.parse(context.serialize({action:'draft-changed',body:'🙂"\\'.repeat(3000),reply_to_id:8,updated_at:'2026-10-07T19:45:00Z'}));
  assert.equal(payload.requires_history,true); assert.equal(payload.action,'draft-changed');
  assert.equal(payload.body,undefined); assert.equal(payload.reply_to_id,8);
  assert.equal(payload.updated_at,'2026-10-07T19:45:00Z');
});

test('Worker realtime message includes its own photo and reply on first paint', async () => {
  const events = [];
  const photo = { id: 42, url: '/api/attachments/42', content_type: 'image/jpeg' };
  const serialized = { kind: 'text', client_id: 'outbox-photo', avatar: '/avatar', attachment: photo, attachments: [photo], media: null,
    reply: { id: 8, body: 'Earlier photo', attachment: photo, attachments: [photo] }, reply_to_id: 8 };
  const db = { async batch(statements) { events.push(...statements); }, prepare(sql) { return { bind() { return this; }, async run() {}, async first() {
    assert.doesNotMatch(sql, /SELECT display_name FROM users/);
    if (sql.includes('SELECT 1 AS ok FROM chats')) return null;
    return { body: 'Photo', display_name: 'Peer' };
  } }; } };
  const context = createMessageFanout({
    messageSql: () => 'serialized-message', messageJson: () => serialized,
    messagePreviewSlice,
    providerMediaFromBody: () => null, systemEventLabel: () => null,
    chatEventStatements: async (...args) => [args],
  });
  await context.notifyMembers(db, 3, 9, 7, '2026-09-17');
  assert.equal(events.length, 3);
  assert.equal(events[1][3].sender, 'Peer');
  assert.equal(events[1][3].attachment.id, 42);
  assert.equal(events[1][3].reply.id, 8);
  assert.equal(events[1][3].client_id, 'outbox-photo');
  assert.equal(events[1][4] ?? null, null, 'the sender must receive a silent sync on their other devices');
});

test('Worker retries a failed message fanout without duplicating inbox or events', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const appSource = readFileSync(new URL('../app.py', import.meta.url), 'utf8');
    sqlite.exec(appSource.split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`CREATE TABLE message_fanout_pending (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX idx_inbox_one_active_chat ON inbox_items(user_id, chat_id) WHERE status = 'active' AND kind <> 'reminder';
      CREATE TRIGGER trg_message_fanout_pending AFTER INSERT ON messages BEGIN
        INSERT INTO message_fanout_pending(message_id, created_at) VALUES (NEW.id, NEW.created_at); END;
      INSERT INTO users (id, username, display_name, avatar, created_at) VALUES
        (1, 'sender', 'Sender', '', '2026-09-17'), (2, 'receiver', 'Receiver', '', '2026-09-17');
      INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Chat', 'direct', '', '2026-09-17');
      INSERT INTO chat_members (chat_id, user_id) VALUES (1, 1), (1, 2);
      INSERT INTO messages (id, chat_id, sender_id, body, client_id, created_at)
        VALUES (10, 1, 1, 'Hello', 'retry-10', '2026-09-17');
      CREATE TRIGGER fail_message_event BEFORE INSERT ON realtime_events
        WHEN NEW.kind = 'message' BEGIN SELECT RAISE(FAIL, 'injected failure'); END;`);
    const db = {prepare(sql) {
      const statement = sqlite.prepare(sql);
      return {args: [], bind(...args) { this.args = args; return this; },
        async first() { return statement.get(...this.args) || null; },
        async all() { return {results: statement.all(...this.args)}; },
        async run() { return statement.run(...this.args); }};
    }, async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    }};
    const context = vm.createContext({
      mentionsUsername,
      messagePreviewSlice,
      messageSql: condition => `SELECT m.* FROM messages m WHERE ${condition}`,
      messageJson: row => ({kind: row.kind, client_id: row.client_id, avatar: '', attachment: null, attachments: []}),
      providerMediaFromBody: () => null, systemEventLabel: () => null,
    });
    const eventStart = workerSource.indexOf('const eventPayload = ');
    const eventEnd = workerSource.indexOf('async function emitDraftEvent(', eventStart);
    vm.runInContext(workerSource.slice(eventStart, eventEnd), context);
    context.api = createMessageFanout(context);
    const message = {id: 10, chat_id: 1, sender_id: 1};
    await assert.rejects(context.api.repairPendingMessageFanout(db, message), /injected failure/);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM inbox_items').get().total, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM message_fanout_pending').get().total, 1);
    sqlite.exec('DROP TRIGGER fail_message_event');
    assert.equal(await context.api.repairPendingMessageFanout(db, message), true);
    assert.equal(await context.api.repairPendingMessageFanout(db, message), false);
    await context.api.notifyMembers(db, 1, 10, 1, '2026-09-17');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM inbox_items').get().total, 1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM realtime_events WHERE kind = ?').get('message').total, 2);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM message_fanout_pending').get().total, 0);
    sqlite.exec(`INSERT INTO messages (id, chat_id, sender_id, body, client_id, created_at)
        VALUES (11, 1, 1, 'Already read', 'retry-11', '2026-09-17');
      INSERT INTO chat_read_state(user_id, chat_id, last_read_message_id, updated_at)
        VALUES (2, 1, 11, '2026-09-17');`);
    await context.api.repairPendingMessageFanout(db, {id: 11, chat_id: 1, sender_id: 1});
    assert.equal(sqlite.prepare('SELECT message_id FROM inbox_items WHERE user_id = 2 AND status = ?').get('active').message_id, 10,
      'repair after the recipient has read the message must not resurrect unread inbox state');
  } finally { sqlite.close(); }
});

test('D1 fanout migration stages each new message atomically with its insert', () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const appSource = readFileSync(new URL('../app.py', import.meta.url), 'utf8');
    sqlite.exec(appSource.split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(readFileSync(new URL('../drizzle/0031_message_fanout_pending.sql', import.meta.url), 'utf8'));
    sqlite.exec(`INSERT INTO users (id, username, display_name, avatar, created_at)
        VALUES (1, 'sender', 'Sender', '', '2026-09-17');
      INSERT INTO chats (id, title, kind, avatar, created_at)
        VALUES (1, 'Chat', 'direct', '', '2026-09-17');
      INSERT INTO messages (id, chat_id, sender_id, body, created_at)
        VALUES (1, 1, 1, 'Hello', '2026-09-17');`);
    assert.equal(sqlite.prepare('PRAGMA user_version').get().user_version, 31);
    assert.equal(sqlite.prepare('SELECT message_id FROM message_fanout_pending').get().message_id, 1);
  } finally { sqlite.close(); }
});

test('Worker oversized and legacy malformed events preserve delivery of subsequent changes', async () => {
  const context = vm.createContext({ Date, URL, json: data => data });
  const start = workerSource.indexOf('const eventPayload = ');
  const end = workerSource.indexOf('async function chatEventStatements(', start);
  vm.runInContext(`${workerSource.slice(start, end)}; globalThis.api = { eventPayload };`, context);
  const original = { message_id: 12, sender_id: 3, client_id: 'a'.repeat(80), sender: 'Sender', body: 'Photo album',
    avatar_url: '/api/users/3/avatar', attachments: Array.from({length: 8}, (_, id) => ({id, name: '"'.repeat(240), url: '/photo'})) };
  original.reply = {attachments: original.attachments, body: '"'.repeat(4000)};
  const compact = context.api.eventPayload(original);
  assert.ok(compact.length <= 12000);
  assert.deepEqual(JSON.parse(compact), {requires_history: true, message_id: 12, sender_id: 3,
    sender: 'Sender', body: 'Photo album', avatar_url: '/api/users/3/avatar', client_id: 'a'.repeat(80)});
  const { realtimeEvents } = createRealtimePoll({ json: data => data });
  for (const broken of ['{"message_id":12,"body":', '[]', 'null']) {
    const rows = [{id: 10, chat_id: 1, kind: 'message', payload: broken},
      {id: 11, chat_id: 1, kind: 'chat', payload: '{"action":"message-edited","message_id":12}'}];
    const db = { prepare() { return { bind(_userId, after) { this.after = after; return this; },
      async all() { return { results: rows.filter(row => row.id > this.after) }; },
      async first() { return { id: 11 }; } }; } };
    const result = await realtimeEvents(db, new URL('https://takt.test/api/events?after=9&wait=0'), {id: 3});
    assert.equal(result.events[0].kind, 'chat');
    assert.equal(result.events[0].payload.requires_history, true);
    assert.equal(result.events[1].payload.action, 'message-edited');
    assert.equal(result.cursor, 11);
    assert.equal(result.latest_cursor, 11);
    const next = await realtimeEvents(db, new URL('https://takt.test/api/events?after=11&wait=0'), {id: 3});
    assert.equal(next.events.length, 0);
  }
});

test('Worker catches up 100 messages with one atomic delivery batch and one latency update', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const schema = readFileSync(new URL('../app.py', import.meta.url), 'utf8').split('SCHEMA = """')[1].split('"""')[0];
    sqlite.exec(schema);
    sqlite.exec(`INSERT INTO users (id, username, display_name, avatar, created_at) VALUES
        (1, 'sender', 'Sender', '', '2026-09-17'), (2, 'receiver', 'Receiver', '', '2026-09-17');
      INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Chat', 'direct', '', '2026-09-17');
      INSERT INTO chat_members (chat_id,user_id) VALUES (1,1),(1,2);
      WITH RECURSIVE numbers(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM numbers WHERE id < 100)
      INSERT INTO messages (id, chat_id, sender_id, body, created_at) SELECT id, 1, 1, 'message', '2026-09-17' FROM numbers;
      INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at)
      SELECT 2, 1, 'message', json_object('message_id', id), '2026-09-17' FROM messages ORDER BY id DESC;
      CREATE TRIGGER fail_delivery BEFORE UPDATE OF delivered_at ON messages
        WHEN NEW.id = 1 BEGIN SELECT RAISE(FAIL, 'injected delivery failure'); END;`);
    const batchSizes = [];
    const metricBatches = [];
    let metadataReads = 0;
    const db = {
      prepare(sql) {
        if (sql.includes('SELECT id, sender_id, chat_id, created_at FROM messages')) metadataReads++;
        const statement = sqlite.prepare(sql);
        return {
          args: [],
          bind(...args) { this.args = args; return this; },
          async first() { return statement.get(...this.args) || null; },
          async all() { return { results: statement.all(...this.args) }; },
          async run() { return sql.includes('RETURNING') ? this.all() : statement.run(...this.args); },
        };
      },
      async batch(statements) {
        batchSizes.push(statements.length);
        sqlite.exec('BEGIN');
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run());
          sqlite.exec('COMMIT');
          return results;
        } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      },
    };
    const { realtimeEvents } = createRealtimePoll({
      json: data => data,
      recordDeliveryLatencyBatch: async (_db, rows) => metricBatches.push(rows.map(row => row.id)),
    });
    const readPage = () => realtimeEvents(db, new URL('https://takt.test/api/events?after=0&wait=0'), { id: 2 });
    await assert.rejects(readPage(), /injected delivery failure/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM realtime_events WHERE kind = 'delivery'").get().total, 0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM messages WHERE delivered_at IS NOT NULL').get().total, 0);
    sqlite.exec('DROP TRIGGER fail_delivery');
    batchSizes.length = 0;

    const expected = Array.from({ length: 100 }, (_, index) => 100 - index);
    const response = await readPage();
    assert.deepEqual(response.events.map(event => event.payload.message_id), expected);
    assert.deepEqual(batchSizes, [4]);
    assert.equal(metadataReads, 0);
    assert.equal(metricBatches.length, 1);
    assert.equal(metricBatches[0].length, expected.length);
    const receipts = () => sqlite.prepare("SELECT payload FROM realtime_events WHERE kind = 'delivery' ORDER BY id")
      .all().map(row => JSON.parse(row.payload).message_id);
    assert.deepEqual(receipts(), expected);
    assert.equal((await readPage()).events.length, 100);
    assert.equal(metricBatches.length, 1);
    assert.deepEqual(receipts(), expected);
  } finally { sqlite.close(); }
});

test('Worker message, edit, media caption and draft accept 12000 Unicode characters without truncation', () => {
  for (const char of ['a', 'я', '🙂']) {
    assert.equal(exceedsMessageLimit(char.repeat(12000)), false);
    assert.equal(exceedsMessageLimit(char.repeat(12001)), true);
  }
  assert.match(publicationSource, /if \(exceedsMessageLimit\(body\)\) return json\(\{ error: 'Сообщение длиннее 12000 символов'/);
  assert.match(uploadsSource, /if \(exceedsMessageLimit\(messageBody\)\)/);
  assert.match(actionsSource, /if \(!body \|\| exceedsMessageLimit\(body\)\)/);
  assert.match(actionsSource, /if \(exceedsMessageLimit\(body\)\) return json\(\{ error: 'Черновик длиннее 12000 символов'/);
  assert.doesNotMatch(publicationSource + actionsSource + uploadsSource, /String\(payload\.body \|\| ''\)\.slice\(0, 4000\)/);
});

test('Worker read receipt does not acknowledge messages newer than the visible one', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const appSource = readFileSync(new URL('../app.py', import.meta.url), 'utf8');
    sqlite.exec(appSource.split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`INSERT INTO users (id, username, display_name, avatar, created_at) VALUES
      (1, 'sender', 'Sender', '', '2026-09-17'), (2, 'reader', 'Reader', '', '2026-09-17');
      INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Chat', 'direct', '', '2026-09-17');
      INSERT INTO chat_members (chat_id, user_id) VALUES (1, 1), (1, 2);
      INSERT INTO messages (id, chat_id, sender_id, body, created_at) VALUES
        (10, 1, 1, 'visible', '2026-09-17'), (11, 1, 1, 'newer', '2026-09-17');
      INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at) VALUES
        (2, 1, 10, 'message', 'active', '2026-09-17'), (2, 1, 11, 'message', 'active', '2026-09-17');`);
    const db = {prepare(sql) {
      const statement = sqlite.prepare(sql);
      return {args: [], bind(...args) { this.args = args; return this; },
        async all() { return {results: statement.all(...this.args)}; },
        async first() { return statement.get(...this.args) || null; },
        async run() { const result = statement.run(...this.args); return {meta: {changes: result.changes}}; }};
    }, async batch(statements) { for (const statement of statements) await statement.run(); }};
    const events = [];
    const context = vm.createContext({json: data => ({data, status: 200}), Date,
      isMember: async () => true, messageSql: clause => `SELECT m.* FROM messages m WHERE ${clause}`,
      messageJson: row => ({id: row.id, read_at: row.read_at}), chatForUser: async (_db, chat) => chat,
      pinnedMessagesForChat: async () => [], recordDeliveryLatencyBatch: async () => {},
      chatEventStatements: async (_db, _chatId, kind, payload, excludedUserId) => [{
        run: async () => events.push({kind, payload, excludedUserId}),
      }]});
    const { messages } = createConversationReads(context);
    const response = await messages(db, 1, {id: 2}, true, 0, 0, 10);
    assert.equal(response.status, 200);
    assert.ok(sqlite.prepare('SELECT read_at FROM messages WHERE id = 10').get().read_at);
    assert.equal(sqlite.prepare('SELECT read_at FROM messages WHERE id = 11').get().read_at, null);
    assert.equal(sqlite.prepare('SELECT last_read_message_id FROM chat_read_state WHERE user_id = 2 AND chat_id = 1').get().last_read_message_id, 10);
    assert.equal(sqlite.prepare('SELECT status FROM inbox_items WHERE message_id = 11').get().status, 'active');
    assert.equal(events.find(event => event.kind === 'read')?.payload.last_read_message_id, 10);
    assert.equal(events.find(event => event.kind === 'read')?.excludedUserId, undefined,
      'another session of the reading account receives the same read event');
  } finally { sqlite.close(); }
});

test('Worker read watermark rolls back when its event cannot be written', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const appSource = readFileSync(new URL('../app.py', import.meta.url), 'utf8');
    sqlite.exec(appSource.split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`INSERT INTO users (id, username, display_name, avatar, created_at) VALUES
      (1, 'sender', 'Sender', '', '2026-09-17'), (2, 'reader', 'Reader', '', '2026-09-17');
      INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Chat', 'direct', '', '2026-09-17');
      INSERT INTO chat_members (chat_id, user_id) VALUES (1, 1), (1, 2);
      INSERT INTO messages (id, chat_id, sender_id, body, created_at) VALUES (10, 1, 1, 'text', '2026-09-17');`);
    const db = { prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { args: [], bind(...args) { this.args = args; return this; },
        async all() { return { results: statement.all(...this.args) }; },
        async first() { return statement.get(...this.args) || null; },
        async run() {
          if (sql.includes('INSERT INTO realtime_events')) throw new Error('injected event failure');
          const result = statement.run(...this.args); return { meta: { changes: result.changes } };
        } };
    }, async batch(statements) {
      sqlite.exec('BEGIN');
      try { for (const statement of statements) await statement.run(); sqlite.exec('COMMIT'); }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    } };
    const context = vm.createContext({ Date, json: data => data, eventPayload: JSON.stringify,
      isMember: async () => true, recordDeliveryLatencyBatch: async () => {},
      messageSql: clause => `SELECT m.* FROM messages m WHERE ${clause}`,
      messageJson: row => row, chatForUser: async (_db, chat) => chat,
      pinnedMessagesForChat: async () => [] });
    const eventStart = workerSource.indexOf('async function chatEventStatements(');
    const eventEnd = workerSource.indexOf('async function emitChatEvent(', eventStart);
    vm.runInContext(`${workerSource.slice(eventStart, eventEnd)} globalThis.eventStatements = chatEventStatements;`, context);
    const { messages } = createConversationReads({ ...context, chatEventStatements: context.eventStatements });
    await assert.rejects(messages(db, 1, { id: 2 }, true, 0, 0, 10), /injected event failure/);
    assert.equal(sqlite.prepare('SELECT read_at FROM messages WHERE id = 10').get().read_at, null);
    assert.equal(sqlite.prepare('SELECT last_read_message_id FROM chat_read_state WHERE user_id = 2 AND chat_id = 1').get(), undefined);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM realtime_events').get().count, 0);
  } finally { sqlite.close(); }
});

test('Sites and local deployments expose the same shared pinned-message model', () => {
  assert.match(databaseSchema, /CREATE TABLE IF NOT EXISTS chat_pinned_messages/);
  assert.match(messageRecordsSource, /async function pinnedMessagesForChat/);
  assert.match(workerSource, /async function pinnedMessages\(db, chatId, user\)/);
  assert.match(workerSource, /pinnedMatch[^\n]+\/pinned/);
  assert.match(actionsSource, /async function updatePinnedMessage/);
  assert.match(workerSource, /messagePinMatch[^\n]+\/pin/);
  assert.match(actionsSource, /emitChatEvent\(db, message\.chat_id, 'chat', \{ action, message_id: messageId \}\)/);
  assert.match(actionsSource, /DELETE FROM chat_pinned_messages WHERE message_id = \?/);
});

test('Sites lets any current chat member pin and unpin a message', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const appSource = readFileSync(new URL('../app.py', import.meta.url), 'utf8');
    sqlite.exec(appSource.split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`INSERT INTO users (id, username, display_name, avatar, created_at) VALUES
      (1, 'one', 'One', '', '2026-09-14'), (2, 'two', 'Two', '', '2026-09-14');
      INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Chat', 'direct', '', '2026-09-14');
      INSERT INTO chat_members (chat_id, user_id) VALUES (1, 1), (1, 2);
      INSERT INTO messages (id, chat_id, sender_id, body, created_at) VALUES (10, 1, 1, 'Shared', '2026-09-14');`);
    const db = { prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { args: [], bind(...args) { this.args = args; return this; },
        async first() { return statement.get(...this.args) || null; },
        async run() { const result = statement.run(...this.args); return { meta: { changes: result.changes } }; } };
    } };
    const events = [];
    const context = createMessageActions({
      json: (data, status = 200) => ({ data, status }), blockedResponse: async () => null,
      isMember: async (_db, chatId, userId) => Boolean(sqlite.prepare('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, userId)),
      emitChatEvent: async (...args) => events.push(args),
      pinnedMessagesForChat: async () => sqlite.prepare('SELECT message_id AS id FROM chat_pinned_messages ORDER BY pinned_at DESC').all(),
    });
    const pinned = await context.updatePinnedMessage({ method: 'PUT' }, db, 10, { id: 2 });
    assert.deepEqual(Array.from(pinned.data.pinned_messages, (item) => item.id), [10]);
    const unpinned = await context.updatePinnedMessage({ method: 'DELETE' }, db, 10, { id: 1 });
    assert.deepEqual(Array.from(unpinned.data.pinned_messages), []);
    assert.deepEqual(events.map((event) => event[3].action), ['message-pinned', 'message-unpinned']);
  } finally { sqlite.close(); }
});

test('Worker rejects truncated or MIME-disguised avatars and accepts a complete PNG', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  assert.equal(await validateAvatarImage(new File([png], 'avatar.png', { type: 'image/png' })), true);
  assert.equal(await validateAvatarImage(new File([png.subarray(0, 12)], 'broken.png', { type: 'image/png' })), false);
  assert.equal(await validateAvatarImage(new File([png], 'disguised.jpg', { type: 'image/jpeg' })), false);
});

test('Worker accepts animated GIF avatars and rejects incomplete, disguised and oversized GIFs', async () => {
  const gif = readFileSync(new URL('./fixtures/avatar-animated.gif', import.meta.url));
  const validate = bytes => validateAvatarImage(new File([bytes], 'avatar.gif', {type:'image/gif'}));
  assert.equal(await validate(gif), true);
  assert.equal(await validate(gif.subarray(0, -8)), false);
  assert.equal(await validate(gif.subarray(0, 6)), false);
  assert.equal(await validate(Buffer.from('GIF89anot-an-image')), false);
  assert.equal(await validateAvatarImage(new File([gif], 'avatar.png', {type:'image/png'})), false);
  const oversized = Buffer.from(gif); oversized.writeUInt16LE(9000, 6);
  assert.equal(await validate(oversized), false);
  const header = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1,0,1,0,0x80,0,0,0,0,0,255,255,255])]);
  const frame = Buffer.from([0x2c,0,0,0,0,1,0,1,0,0,2,2,0x44,1,0]);
  assert.equal(await validate(Buffer.concat([header, frame, Buffer.from([0x3b])])), true);
  assert.equal(await validate(Buffer.concat([header, ...Array(513).fill(frame), Buffer.from([0x3b])])), false);
  const pixelHeavy = Buffer.from(gif); pixelHeavy.writeUInt16LE(8192, 6); pixelHeavy.writeUInt16LE(8192, 8);
  assert.equal(await validate(pixelHeavy), false);
});

test('Worker keeps terminal calls closed and rejects late signaling', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec("CREATE TABLE calls (id TEXT PRIMARY KEY, chat_id INTEGER, initiator_id INTEGER, mode TEXT, status TEXT, ended_at TEXT); INSERT INTO calls VALUES ('one', 1, 1, 'audio', 'active', NULL);");
    const db = { prepare(sql) { const statement = sqlite.prepare(sql); return { args: [], bind(...args) { this.args = args; return this; },
      async run() { const result = statement.run(...this.args); return { meta: { changes: result.changes } }; },
      async first() { return statement.get(...this.args); } }; } };
    const events = [];
    const context = vm.createContext({ json: (data, status = 200) => ({ data, status }), isMember: async () => true, blockedResponse: async () => null,
      emitChatEvent: async (...args) => events.push(args), Date });
    const start = workerSource.indexOf('async function updateCall('), end = workerSource.indexOf('async function search(', start);
    vm.runInContext(`${workerSource.slice(start, end)}; globalThis.api = { updateCall, callSignals };`, context);
    const request = (status) => ({ json: async () => ({ status }) });
    assert.equal((await context.api.updateCall(request('ended'), db, 'one', { id: 1 })).status, 200);
    const endedAt = sqlite.prepare("SELECT ended_at FROM calls WHERE id = 'one'").get().ended_at;
    assert.equal((await context.api.updateCall(request('active'), db, 'one', { id: 1 })).status, 409);
    assert.equal((await context.api.updateCall(request('declined'), db, 'one', { id: 1 })).data.status, 'ended');
    assert.equal((await context.api.callSignals({ method: 'POST' }, db, 'one', { id: 1 })).status, 409);
    assert.equal(sqlite.prepare("SELECT ended_at FROM calls WHERE id = 'one'").get().ended_at, endedAt);
    assert.equal(events.length, 1);
  } finally { sqlite.close(); }
});

test('shared Worker queries paginate mixed albums and authorize historical context on SQLite', async () => {
  const sourceSection = (start, end) => workerSource.slice(workerSource.indexOf(start), workerSource.indexOf(end, workerSource.indexOf(start)));
  const sqlite = new DatabaseSync(':memory:');
  try {
    const appSource = readFileSync(new URL('../app.py', import.meta.url), 'utf8');
    sqlite.exec(appSource.split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (1, 'test', 'Test', '', '2026-09-05');
      INSERT INTO chats (id, title, kind, avatar, created_at) VALUES (1, 'Chat', 'group', '', '2026-09-05');
      INSERT INTO chat_members (chat_id, user_id) VALUES (1, 1);`);
    const insert = sqlite.prepare("INSERT INTO messages (id, chat_id, sender_id, body, created_at) VALUES (?, 1, 1, ?, '2026-09-05')");
    for (let id = 1; id <= 620; id += 1) insert.run(id, `https://example.com/${id}`);
    sqlite.exec(`INSERT INTO attachments (id, chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at)
      VALUES (1, 1, 1, 'file', 'notes.txt', 'text/plain', 10, 'file', '2026-09-05'),
             (2, 1, 1, 'photo', 'photo.png', 'image/png', 10, 'file', '2026-09-05');
      UPDATE messages SET attachment_id = 1 WHERE id = 620;
      INSERT INTO message_attachments (message_id, attachment_id, position) VALUES (620, 1, 0), (620, 2, 1);
      UPDATE messages SET deleted_at = '2026-09-05' WHERE id = 619;`);
    const queries = [];
    const db = { prepare(sql) {
      queries.push(sql);
      const statement = sqlite.prepare(sql);
      return { args: [], bind(...args) { this.args = args; return this; },
        async all() { return { results: statement.all(...this.args) }; },
        async first() { return statement.get(...this.args) || null; } };
    } };
    const context = vm.createContext({
      createConversationReads, messageSql,
      json: (data, status = 200) => ({ data, status }),
      messageJson: (row) => ({ id: row.id, attachments: JSON.parse(row.attachments_json) }),
      chatForUser: async (_db, row) => row, URL, chatSummaryBatch: async () => ({}),
      pinnedMessagesForChat: async () => [],
    });
    vm.runInContext(`const hotsCatalog = ${readFileSync(new URL('../static/packs/hots/catalog.json', import.meta.url), 'utf8')};
      ${sourceSection('const STICKER_PREFIX =', 'const MLS_CIPHER_SUITE =')}
      ${sourceSection('async function isMember(', 'async function blockState(')}
      ${sourceSection('  const trimMessageUrl =', 'const { messages, sharedMessages, chatSummary } =')}
      ${sourceSection('async function search(', 'async function handleRequest(')}
      globalThis.api = { ...createConversationReads({ json, isMember, messageSql, messageJson, extractMessageLinks,
        heroStickerSql, chatForUser, pinnedMessagesForChat }), search };`, context);
    const first = await context.api.sharedMessages(db, 1, { id: 1 }, new URLSearchParams('kind=links&limit=2'));
    assert.deepEqual(Array.from(first.data.messages, (item) => item.id), [620, 618]);
    const scans = queries.filter(sql => sql.includes('LIMIT 501'));
    assert.equal(scans.length, 1);
    assert.match(scans[0], /SELECT m\.id, m\.body FROM messages/);
    assert.doesNotMatch(scans[0], /attachments_json|json_group_array/);
    const hydrated = queries.filter(sql => sql.includes('attachments_json'));
    assert.equal(hydrated.length, 1);
    assert.match(hydrated[0], /m\.id IN \(\?, \?\)/);
    const second = await context.api.sharedMessages(db, 1, { id: 1 }, new URLSearchParams(`kind=links&limit=2&before=${first.data.next_before}`));
    assert.deepEqual(Array.from(second.data.messages, (item) => item.id), [617, 616]);
    for (const kind of ['media', 'files']) {
      const result = await context.api.sharedMessages(db, 1, { id: 1 }, new URLSearchParams(`kind=${kind}`));
      assert.deepEqual(Array.from(result.data.messages, (item) => item.id), [620]);
      assert.equal(result.data.messages[0].attachments.length, 2);
    }
    const photos = await context.api.sharedMessages(db, 1, {id: 1}, new URLSearchParams('kind=photos'));
    assert.deepEqual(Array.from(photos.data.messages, item => item.id), [620]);
    for (const kind of ['videos', 'gifs', 'stickers']) {
      const empty = await context.api.sharedMessages(db, 1, {id: 1}, new URLSearchParams(`kind=${kind}`));
      assert.equal(empty.data.messages.length, 0);
    }
    insert.run(621, '__TAKT_GIPHY__:2:{"kind":"gif"}');
    insert.run(622, '__TAKT_GIPHY__:1:sticker:abc:https://media.giphy.com/media/abc/giphy.gif');
    insert.run(623, '__TAKT_GIPHY__:2:{malformed');
    const gifs = await context.api.sharedMessages(db, 1, {id: 1}, new URLSearchParams('kind=gifs'));
    const stickers = await context.api.sharedMessages(db, 1, {id: 1}, new URLSearchParams('kind=stickers'));
    assert.deepEqual(Array.from(gifs.data.messages, item => item.id), [621]);
    assert.deepEqual(Array.from(stickers.data.messages, item => item.id), [622]);
    insert.run(624, '__TAKT_STICKER__:1:hots-murky');
    const heroes = await context.api.sharedMessages(db, 1, {id: 1}, new URLSearchParams('kind=stickers'));
    assert.deepEqual(Array.from(heroes.data.messages, item => item.id), [624, 622]);
    const mediaSearch = await context.api.search(db, '', {id: 1}, new URLSearchParams('kind=media&chat_id=1'));
    assert.ok(mediaSearch.data.results.some(item => item.id === 624));
    sqlite.exec('DELETE FROM messages WHERE id > 620');
    const latest = await context.api.messages(db, 1, { id: 1 });
    assert.equal(latest.data.messages.length, 500);
    assert.equal(latest.data.messages.at(-1).id, 620);
    const recent = await context.api.messages(db, 1, { id: 1 }, false, 0, 0, null, 40);
    assert.equal(recent.data.messages.length, 40);
    assert.equal(recent.data.messages.at(-1).id, 620);
    const older = await context.api.messages(db, 1, { id: 1 }, false, 0, recent.data.next_before, null, 40);
    assert.equal(older.data.messages.length, 40);
    assert.equal(older.data.messages.at(-1).id + 1, recent.data.messages[0].id);
    const forward = await context.api.messages(db, 1, { id: 1 }, false, 0, 0, null, 40, 580);
    assert.deepEqual(Array.from(forward.data.messages, item => item.id),
      Array.from({ length: 39 }, (_, index) => index + 581).filter(id => id !== 619).concat(620));
    assert.equal(forward.data.next_after, null);
    const truncated = await context.api.messages(db, 1, { id: 1 }, false, 0, 0, null, 40, 5, true);
    assert.equal(truncated.data.messages.length, 0);
    assert.ok(truncated.data.next_after);
    const complete = await context.api.messages(db, 1, { id: 1 }, false, 0, 0, null, 40, 580, true);
    assert.deepEqual(Array.from(complete.data.messages, item => item.id), Array.from(forward.data.messages, item => item.id));
    assert.equal((await context.api.messages(db, 1, { id: 1 }, false, 0, 20, null, 40, 10)).status, 400);
    assert.equal((await context.api.messages(db, 1, { id: 1 }, false, 0, 0, null, 0)).status, 400);
    const previous = await context.api.messages(db, 1, { id: 1 }, true, 0, latest.data.next_before);
    assert.equal(previous.data.next_before, null);
    assert.equal(previous.data.messages.length + latest.data.messages.length, 619);
    assert.equal(previous.data.messages.at(-1).id + 1, latest.data.messages[0].id);
    assert.equal((await context.api.messages(db, 1, { id: 1 }, false, 50, 40)).status, 400);
    for (const kind of ['media', 'files']) {
      const found = await context.api.search(db, 'notes', { id: 1 }, new URLSearchParams(`kind=${kind}&chat_id=1`));
      assert.deepEqual(Array.from(found.data.results, (item) => item.id), [620]);
    }
    const single = await context.api.search(db, '7', { id: 1 }, new URLSearchParams());
    assert.ok(single.data.results.length > 0);
    assert.ok(single.data.results.every(item => String(item.id).includes('7')));
    sqlite.exec("UPDATE messages SET body = 'Уникальный протокол' WHERE id = 1; UPDATE users SET display_name = 'ИвАн' WHERE id = 1");
    const scanned = await context.api.search(db, 'уникальный', { id: 1 }, new URLSearchParams('sender=иван'));
    assert.equal(scanned.data.results.length, 0);
    assert.ok(scanned.data.next_before);
    const foundOld = await context.api.search(db, 'уникальный', { id: 1 }, new URLSearchParams(`sender=иван&before=${scanned.data.next_before}`));
    assert.deepEqual(Array.from(foundOld.data.results, (item) => item.id), [1]);
    const dateFiltered = await context.api.search(db, '', { id: 1 }, new URLSearchParams('from=2026-09-05T00:00:00.000Z&until=2026-09-06T00:00:00.000Z'));
    assert.equal(dateFiltered.data.results.length, 30);
    assert.equal((await context.api.search(db, '', { id: 1 }, new URLSearchParams('from=2026-02-30T00:00:00.000Z'))).status, 400);
    sqlite.exec("UPDATE messages SET body = 'Отчёт за май 2026' WHERE id = 620; UPDATE messages SET body = 'Отчёт за март 2026' WHERE id = 618;");
    for (const [query, expected] of [['ОТЧЕТ май', [620]], ['отчет март', [618]], ['отчет май 2027', []], ['отчетность', []], ['иван', []]]) {
      const result = await context.api.search(db, query, { id: 1 }, new URLSearchParams('chat_id=1'));
      assert.deepEqual(Array.from(result.data.results, item => item.id), expected);
    }
    const history = await context.api.messages(db, 1, { id: 1 }, true, 50);
    assert.equal(history.data.focus_message_id, 50);
    assert.deepEqual(Array.from(history.data.messages, (item) => item.id), Array.from({ length: 61 }, (_, index) => index + 20));
    assert.equal(history.data.next_after, 80);
    assert.equal((await context.api.messages(db, 1, { id: 1 }, false, 619)).status, 404);
    assert.equal((await context.api.sharedMessages(db, 1, { id: 2 }, new URLSearchParams())).status, 404);
    assert.equal((await context.api.sharedMessages(db, 1, { id: 1 }, new URLSearchParams('limit=51'))).status, 400);
    sqlite.exec("UPDATE messages SET body = 'user@example.com report.pdf 0.8.6'; UPDATE messages SET body = 'пример.рф/страница' WHERE id = 1; UPDATE messages SET body = 'example.com/path' WHERE id = 2;");
    for (const [method, field] of [['sharedMessages', 'messages'], ['search', 'results']]) {
      const fetch = (params) => method === 'sharedMessages'
        ? context.api.sharedMessages(db, 1, { id: 1 }, params)
        : context.api.search(db, '', { id: 1 }, params);
      const sparse = await fetch(new URLSearchParams('kind=links&chat_id=1'));
      assert.equal(sparse.data[field].length, 0);
      assert.ok(sparse.data.next_before);
      const older = await fetch(new URLSearchParams(`kind=links&chat_id=1&before=${sparse.data.next_before}`));
      assert.deepEqual(Array.from(older.data[field], (item) => item.id), [2, 1]);
      assert.equal(older.data.next_before, null);
    }
    sqlite.exec("UPDATE chat_members SET removed_at = '2026-09-05' WHERE user_id = 1");
    assert.equal((await context.api.sharedMessages(db, 1, { id: 1 }, new URLSearchParams())).status, 404);
    assert.equal((await context.api.messages(db, 1, { id: 1 }, false, 50)).status, 404);
    assert.equal((await context.api.search(db, 'notes', { id: 1 }, new URLSearchParams('chat_id=1'))).status, 404);
    assert.equal((await context.api.search(db, 'notes', { id: 1 }, new URLSearchParams())).data.results.length, 0);
  } finally { sqlite.close(); }
});


class MemoryD1 {
  constructor() {
    this.users = [];
    this.favorites = [];
    this.emojiFavorites = [];
    this.emojiFavorites = [];
    this.rateLimits = [];
    this.operationalMetrics = [];
    this.nextUserId = 1;
  }

  prepare(source) {
    const sql = source.replace(/\s+/g, ' ').trim();
    const database = this;
    return {
      args: [],
      bind(...args) {
        this.args = args;
        return this;
      },
      async first() {
        if (sql.startsWith('INSERT INTO api_rate_limits')) {
          const [scope, subjectHash, bucketStart] = this.args;
          let row = database.rateLimits.find((item) => item.scope === scope && item.subject_hash === subjectHash && item.bucket_start === bucketStart);
          if (row) row.count += 1;
          else {
            row = { scope, subject_hash: subjectHash, bucket_start: bucketStart, count: 1 };
            database.rateLimits.push(row);
          }
          return { count: row.count };
        }
        if (sql.includes('FROM users WHERE platform_user_id = ?')) {
          const user = database.users.find((item) => item.platform_user_id === this.args[0]);
          return user ? {
            id: user.id,
            username: user.username,
            display_name: user.display_name,
            avatar: user.avatar,
            bio: user.bio || '',
          } : null;
        }
        if (sql.includes('FROM users WHERE username = ?')) {
          return database.users.some((item) => item.username === this.args[0]) ? { ok: 1 } : null;
        }
        if (/FROM media_favorites WHERE user_id = \? AND provider = '(giphy|takt)' AND provider_id = \?/.test(sql)) {
          const [userId, providerId] = this.args;
          const provider = sql.includes("provider = 'takt'") ? 'takt' : 'giphy';
          return database.favorites.find((item) => item.user_id === userId && item.provider === provider && item.provider_id === providerId) || null;
        }
        throw new Error(`Unsupported MemoryD1 first(): ${sql}`);
      },
      async all() {
        if (sql.includes('FROM emoji_favorites WHERE user_id = ?')) {
          return {results:database.emojiFavorites.filter(item=>item.user_id===this.args[0]).map(({emoji,created_at})=>({emoji,created_at}))};
        }
        if (sql.includes('FROM emoji_favorites WHERE user_id = ?')) {
          return {results:database.emojiFavorites.filter(item=>item.user_id===this.args[0]).map(({emoji,created_at})=>({emoji,created_at}))};
        }
        if (sql.includes('FROM media_favorites WHERE user_id = ?')) {
          const [userId, kind] = this.args;
          const favorites = database.favorites
            .filter((item) => item.user_id === userId && (!sql.includes('AND kind = ?') || item.kind === kind))
            .sort((left, right) => sql.includes('DESC')
              ? right.created_at.localeCompare(left.created_at)
              : left.created_at.localeCompare(right.created_at));
          return { results: favorites.map(({ user_id: _userId, ...item }) => ({ ...item })) };
        }
        if (sql.startsWith('SELECT chats.* FROM chats')) return { results: [] };
        if (sql.startsWith('SELECT m.*')) return { results: [] };
        if (sql.startsWith('SELECT * FROM inbox_items')) return { results: [] };
        if (sql.startsWith('SELECT * FROM drafts')) return { results: [] };
        if (sql.startsWith('SELECT pinned.* FROM chat_pinned_messages')) return { results: [] };
        throw new Error(`Unsupported MemoryD1 all(): ${sql}`);
      },
      async run() {
        if (sql.startsWith('INSERT INTO emoji_favorites')) {
          const [user_id,emoji,created_at]=this.args;
          database.emojiFavorites=database.emojiFavorites.filter(item=>!(item.user_id===user_id&&item.emoji===emoji));
          database.emojiFavorites.push({user_id,emoji,created_at});return {meta:{changes:1}};
        }
        if (sql.startsWith('DELETE FROM emoji_favorites')) {
          const [user_id,emoji]=this.args, before=database.emojiFavorites.length;
          database.emojiFavorites=database.emojiFavorites.filter(item=>!(item.user_id===user_id&&item.emoji===emoji));
          return {meta:{changes:before-database.emojiFavorites.length}};
        }
        if (sql.startsWith('INSERT INTO emoji_favorites')) {
          const [user_id,emoji,created_at]=this.args;
          database.emojiFavorites=database.emojiFavorites.filter(item=>!(item.user_id===user_id&&item.emoji===emoji));
          database.emojiFavorites.push({user_id,emoji,created_at});return {meta:{changes:1}};
        }
        if (sql.startsWith('DELETE FROM emoji_favorites')) {
          const [user_id,emoji]=this.args, before=database.emojiFavorites.length;
          database.emojiFavorites=database.emojiFavorites.filter(item=>!(item.user_id===user_id&&item.emoji===emoji));
          return {meta:{changes:before-database.emojiFavorites.length}};
        }
        if (sql.startsWith('DELETE FROM api_rate_limits')) {
          const [scope, subjectHash, cutoff] = this.args;
          const previousLength = database.rateLimits.length;
          database.rateLimits = database.rateLimits.filter((item) => !(
            item.scope === scope && item.subject_hash === subjectHash && item.bucket_start < cutoff
          ));
          return { meta: { changes: previousLength - database.rateLimits.length } };
        }
        if (sql.startsWith('DELETE FROM operational_metrics')) {
          const [cutoff] = this.args;
          const previousLength = database.operationalMetrics.length;
          database.operationalMetrics = database.operationalMetrics.filter((item) => item.bucket_start >= cutoff);
          return { meta: { changes: previousLength - database.operationalMetrics.length } };
        }
        if (sql.startsWith('INSERT INTO operational_metrics')) {
          const [bucketStart, metric, dimension, valueTotal, valueMax] = this.args;
          const existing = database.operationalMetrics.find((item) => (
            item.bucket_start === bucketStart && item.metric === metric && item.dimension === dimension
          ));
          if (existing) {
            existing.sample_count += 1;
            existing.value_total += valueTotal;
            existing.value_max = Math.max(existing.value_max, valueMax);
          } else {
            database.operationalMetrics.push({
              bucket_start: bucketStart, metric, dimension, sample_count: 1,
              value_total: valueTotal, value_max: valueMax,
            });
          }
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith('INSERT INTO users ')) {
          const [username, displayName, avatar, platformUserId, lastSeen, createdAt] = this.args;
          const id = database.nextUserId++;
          database.users.push({
            id,
            username,
            display_name: displayName,
            avatar,
            platform_user_id: platformUserId,
            last_seen: lastSeen,
            created_at: createdAt,
          });
          return { meta: { last_row_id: id, changes: 1 } };
        }
        if (sql.startsWith('UPDATE users SET display_name')) {
          const [displayName, bio, avatar, id] = this.args.length === 4
            ? this.args : [this.args[0], '', this.args[1], this.args[2]];
          const user = database.users.find((item) => item.id === id);
          if (user) Object.assign(user, { display_name: displayName, bio, avatar });
          return { meta: { changes: user ? 1 : 0 } };
        }
        if (sql.startsWith('INSERT INTO media_favorites')) {
          const [userId, providerId, kind, url, previewUrl, title, width, height, createdAt] = this.args;
          const provider = sql.includes("VALUES (?, 'takt'") ? 'takt' : 'giphy';
          const existing = database.favorites.find((item) => item.user_id === userId && item.provider === provider && item.provider_id === providerId);
          const favorite = {
            user_id: userId,
            provider,
            provider_id: providerId,
            kind,
            url,
            preview_url: previewUrl,
            title,
            width,
            height,
            created_at: createdAt,
          };
          if (existing) Object.assign(existing, favorite);
          else database.favorites.push(favorite);
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith('DELETE FROM media_favorites')) {
          const [userId, providerId] = this.args;
          const provider = sql.includes("provider = 'takt'") ? 'takt' : 'giphy';
          const previousLength = database.favorites.length;
          database.favorites = database.favorites.filter((item) => !(item.user_id === userId && item.provider === provider && item.provider_id === providerId));
          return { meta: { changes: previousLength - database.favorites.length } };
        }
        throw new Error(`Unsupported MemoryD1 run(): ${sql}`);
      },
    };
  }
}


test('built Sites worker serves the app with security headers', async () => {
  const response = await worker.fetch(new Request('https://takt.test/'), {});
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(response.headers.get('content-security-policy'), /api\.giphy\.com/);
    assert.match(response.headers.get('content-security-policy'), /frame-src https:\/\/www\.youtube\.com;/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('permissions-policy'), /camera=\(self\)/);
  assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(html, /<title>Такт<\/title>/);
  assert.doesNotMatch(html, /\{\{\s*url_for/);
  assert.match(html, /data-later-minutes="30"/);
  assert.match(html, /data-view="chats"/);
  assert.match(html, /<small>Группы<\/small>/);
  assert.doesNotMatch(html, /Пространств/);
  assert.match(html, /data-view="inbox" aria-label="Входящие"/);
  assert.doesNotMatch(html, /<small>Входящие<\/small>/);
  assert.doesNotMatch(html, /class="detail-panel"/);
  assert.doesNotMatch(html, /class="privacy-note"/);
  assert.doesNotMatch(html, /data-action="info"/);
  assert.match(html, /data-message-menu/);
  assert.match(html, /data-call-dialog/);
  assert.match(html, /data-sessions-dialog/);
  assert.match(html, /data-language-toggle/);
  assert.match(html, /data-language-label/);
  assert.match(html, /data-media-picker/);
  assert.match(html, /data-media-tab="favorite"/);
  assert.match(html, /data-media-viewer/);
  assert.match(html, /data-cosmos-image="\/assets\/images\/cosmos-real-sky-fast\.jpg\?v=20260903r"/);
  assert.match(html, /data-cosmos-src="\/assets\/images\/cosmos-real-sky-fast\.jpg\?v=20260903r"/);
  assert.doesNotMatch(html, /cosmos-real-sky-preview\.jpg/);
  assert.match(html, /data-notifications-dialog/);
  assert.match(html, /data-notification-settings-form/);
  assert.match(html, /data-profile-form/);
  assert.match(html, /data-profile-avatar-input/);
  assert.match(html, /data-avatar-crop-dialog/);
  assert.match(html, /data-avatar-crop-zoom/);
  assert.match(html, /data-chat-card-menu/);
  assert.match(html, /data-trash-dialog/);
  assert.match(html, /data-peer-profile-dialog/);
  assert.match(html, /data-peer-block-action/);
  assert.match(html, /data-forward-dialog/);
  assert.match(html, /data-update-banner/);
  assert.doesNotMatch(html, /data-update-indicator/);
  assert.match(html, /id="icon-check"/);
  assert.match(html, /data-action="trash-chat"/);
  const trashModule = await worker.fetch(new Request('https://takt.test/assets/js/chat-trash.js'), {});
  assert.equal(trashModule.status, 200);
  assert.match(await trashModule.text(), /dataset\.action = 'restore-chat'/);
  assert.match(html, /class="online-dot" aria-hidden="true" hidden/);
  assert.match(html, /class="messenger-app is-booting"/);
  assert.match(html, /data-boot-screen/);
  assert.match(html, /data-inbox-list aria-busy="true"><\/div>/);
  assert.match(html, /class="message-area" aria-live="polite" aria-busy="true"><\/section>/);
  assert.match(html, /data-attention-badge hidden>0<\/b>/);
  assert.doesNotMatch(html, /<strong>Антон<\/strong>|<strong>Рабочая группа<\/strong>|<strong>Мама<\/strong>|Сможешь сегодня прислать итоговую таблицу/);
  assert.match(html, /Powered by <strong>GIPHY<\/strong>/);
  assert.match(html, /id="icon-mail-open"/);
  assert.doesNotMatch(html, /✓✓/);
  assert.doesNotMatch(html, /<div class="date-divider"/);
});

test('built Sites worker serves the constrained native YouTube embed document', async () => {
  const response = await worker.fetch(new Request('https://takt.test/embed/youtube/M7lc1UVf-VE?start=90'), {});
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /frame-src https:\/\/www\.youtube\.com/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors http:\/\/tauri\.localhost https:\/\/tauri\.localhost tauri:/);
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(html, /referrerpolicy="strict-origin-when-cross-origin"/);
  assert.match(html, /https:\/\/www\.youtube\.com\/embed\/M7lc1UVf-VE\?/);
  assert.match(html, /start=90/);
  assert.match(html, /origin=https%3A%2F%2Ftakt\.test/);
  assert.match(html, /widget_referrer=https%3A%2F%2Fchat\.meguneri\.takt/);
  assert.equal((await worker.fetch(new Request('https://takt.test/embed/youtube/abcde'), {})).status, 404);
});

test('Sites worker includes private chat trash lifecycle and visibility guards', () => {
  assert.match(workerSource, /cm\.trashed_at IS NULL AND cm\.removed_at IS NULL/);
  assert.match(workerSource, /async function trashedChats/);
  assert.match(workerSource, /async function trashChat/);
  assert.match(workerSource, /async function restoreChat/);
  assert.match(workerSource, /async function permanentlyDeleteChat/);
  assert.match(workerSource, /\/api\/chats\/trash/);
  assert.match(workerSource, /chatTrashMatch/);
  assert.match(workerSource, /chatRestoreMatch/);
  assert.match(workerSource, /chatDeleteMatch/);
});

test('Sites worker keeps delivery distinct from read and proxies bounded YouTube previews', () => {
  assert.match(realtimePollSource, /SELECT m\.sender_id, m\.chat_id, 'delivery'/);
  assert.match(conversationReadsSource, /const readEvents = readThrough > [\s\S]*chatEventStatements\(db, chatId, 'read'/);
  assert.match(conversationReadsSource, /db\.prepare\("UPDATE inbox_items[\s\S]*\.bind\(user\.id, chatId, readThrough\),\s*\.\.\.readEvents,/);
  assert.match(workerSource, /async function youtubeLinkPreview/);
  assert.match(workerSource, /https:\/\/i\.ytimg\.com\/vi\/\$\{videoId\}\/hqdefault\.jpg/);
  assert.match(workerSource, /content\.byteLength > 2 \* 1024 \* 1024/);
  assert.match(workerSource, /youtubePreviewMatch/);
  assert.match(workerSource, /async function youtubeLinkPreviewMetadata/);
  assert.match(workerSource, /www\.youtube\.com\/oembed/);
  assert.match(workerSource, /youtubeMetadataMatch/);
});

test('Sites worker persists account appearance and wakes other sessions', () => {
  assert.match(workerSource, /async function appearanceForUser/);
  assert.match(workerSource, /async function updateAppearance/);
  assert.match(workerSource, /INSERT INTO user_appearance_settings/);
  assert.match(workerSource, /eventPayload\(\{ appearance \}\)/);
  assert.match(workerSource, /url\.pathname === '\/api\/preferences\/appearance'/);
  assert.match(stateRouteSource, /appearance,\s*chats: chatItems/);
});

test('Sites worker includes message reports, group moderation, and revocable invites', () => {
  assert.match(actionsSource, /async function reportMessage/);
  assert.match(workerSource, /async function chatModeration/);
  assert.match(workerSource, /async function reviewReport/);
  assert.match(workerSource, /async function revokeInvite/);
  assert.match(workerSource, /scope = 'report'; limit = 12; windowSeconds = 3600/);
  assert.match(workerSource, /messageReportMatch/);
  assert.match(workerSource, /reportReviewMatch/);
  assert.match(workerSource, /moderationMatch/);
  assert.match(workerSource, /inviteRevokeMatch/);
});

test('Sites worker includes forwarding, missed calls, version notices, and mutual blocking', () => {
  assert.match(publicationSource, /async function forwardMessage/);
  assert.match(workerSource, /CALL_EVENT_PREFIX.*missed/);
  assert.match(workerSource, /async function updateUserBlock/);
  assert.match(workerSource, /blockedResponse/);
  assert.match(workerSource, /\/api\/version/);
  assert.match(messengerSource, /pasteClipboardFiles/);
  assert.match(messengerSource, /stageComposerFiles/);
  assert.match(messengerSource, /composerAttachmentDrafts/);
  assert.match(messengerPage, /data-composer-attachments/);
  assert.match(messengerPage, /data-media-viewer-video-controls/);
  const viewerModule = readFileSync(new URL('../static/js/media-viewer.js', import.meta.url), 'utf8');
  assert.match(viewerModule, /syncViewerVideoControls/);
  const lifecycle = readFileSync(new URL('../static/js/conversation-lifecycle.js', import.meta.url), 'utf8');
  assert.match(lifecycle, /has-message-content/);
  const messageRows = readFileSync(new URL('../static/js/message-rows.js', import.meta.url), 'utf8');
  assert.match(messageRows, /message-quick-actions/);
  assert.match(messageRows, /message-bubble-line/);
  const conversationCache = readFileSync(new URL('../static/js/conversation-cache.js', import.meta.url), 'utf8');
  assert.match(conversationCache, /conversationViewCache/);
  assert.match(lifecycle, /cacheConversationView\(navigation\.renderedChatId\)/);
  assert.match(lifecycle, /restoreConversationView\(chatId\)/);
  const pickerSource = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
  assert.match(pickerSource, /image\.loading = 'lazy'/);
  assert.match(messageRows, /dataset\.tooltip = menuLabel/);
  assert.doesNotMatch(messageRows, /dataset\.action = 'quick-reply'/);
  assert.doesNotMatch(messageRows, /dataset\.action = 'quick-forward'/);
  const interactionsSource = readFileSync(new URL('../static/js/messenger-interactions.js', import.meta.url), 'utf8');
  assert.match(interactionsSource, /openMessageMenu\(message, \{ x: event\.clientX, y: event\.clientY \}\)/);
  assert.match(messageRows, /bubble\.append\(actions\)/);
  assert.match(messengerSource, /openPeerProfile/);
  assert.match(messengerSource, /togglePeerBlock/);
  assert.match(messengerSource, /checkForUpdate/);
  const updater = readFileSync(new URL('../static/js/app-update-ui.js', import.meta.url), 'utf8');
  assert.match(updater, /webUpdateAvailable = data\.release !== clientRelease;/);
  assert.match(updater, /updateBanners\.forEach\(\(banner\) => \{ banner\.hidden = !webUpdateAvailable;/);
  assert.doesNotMatch(updater, /app\.classList\.add\('has-update'\)/);
  assert.doesNotMatch(messengerCss, /has-update|update-ready-frame/);
  assert.match(messengerCss, /\.update-banner \{ position: static; flex: 0 0 auto/);
  assert.match(messengerSource, /syncTabNotification/);
  const chatSoundsSource = readFileSync(new URL('../static/js/chat-sounds.js', import.meta.url), 'utf8');
  assert.match(chatSoundsSource, /if \(kind !== 'incoming' && kind !== 'call'\) return;/);
  assert.match(chatSoundsSource, /packagedMac \? \[\.42, \.30\] : packagedDesktop \? \[\.22, \.16\] : \[\.105, \.075\]/);
  assert.match(chatSoundsSource, /\[\[523\.25, 0, \.32, incomingVolumes\[0\]\], \[659\.25, \.085, \.38, incomingVolumes\[1\]\]\]/);
  assert.match(chatSoundsSource, /toneFilter\.type = 'lowpass'/);
  assert.match(readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8'), /uploadAttachmentAlbum/);
  assert.match(messengerSource, /messageAttachmentAlbum/);
  const outboxTransportSource = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
  assert.match(outboxTransportSource, /form\.append\('message_client_id', item\.clientId\)/);
  assert.match(outboxTransportSource, /form\.append\('body', item\.body\)/);
  assert.match(outboxTransportSource, /form\.append\('reply_to_id', String\(item\.reply\.id\)\)/);
  assert.match(uploadsSource, /const messageBody = String\(form\.get\('body'\)/);
  assert.match(uploadsSource, /reply_to_id, reply_quote, client_id, created_at/);
  assert.match(messengerCss, /\.message-media-album/);
  assert.match(messengerCss, /--scrollbar-thumb-hover/);
  assert.match(messengerCss, /\*::-webkit-scrollbar-thumb:hover/);
  assert.match(messengerCss, /--font-ui: clamp\(\.9375rem/);
  assert.match(messengerCss, /--font-micro: clamp\(\.75rem/);
  assert.match(messengerCss, /text-size-adjust: 100%/);
  assert.match(messengerCss, /button, textarea, input, select \{ font: inherit; \}/);
  assert.match(messengerCss, /\.chat-card-menu button \{ min-height: 40px; font-size: var\(--font-supporting\)/);
  assert.match(messengerCss, /\.profile-popover > button \{ min-height: 44px; \}/);
  assert.match(uploadsSource, /message_attachments/);
  assert.match(messageRecordsSource, /attachments_json/);
  assert.match(workerSource, /user_presence_sessions/);
  assert.match(workerSource, /payload\.active !== false/);
  assert.match(workerSource, /updatePresence\(request, env\.DB, user\)/);
  assert.match(workerSource, /url\.searchParams\.get\('read'\) === '1'/);
  assert.match(messengerSource, /focusComposer/);
  const keyboard = readFileSync(new URL('../static/js/messenger-keyboard.js', import.meta.url), 'utf8');
  assert.match(keyboard, /messageInput\.setRangeText\(event\.key/);
});

test('D1 mutation rate limit is atomic and returns a bounded retry window', async () => {
  const database = new MemoryD1();
  const first = await consumeRateLimit(database, 'test', 'user:1', 2, 60, 12_345);
  const second = await consumeRateLimit(database, 'test', 'user:1', 2, 60, 12_346);
  const blocked = await consumeRateLimit(database, 'test', 'user:1', 2, 60, 13_347);
  const otherUser = await consumeRateLimit(database, 'test', 'user:2', 2, 60, 13_347);

  assert.deepEqual(first, { allowed: true, limit: 2, remaining: 1, retryAfter: 48 });
  assert.equal(second.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.retryAfter, 47);
  assert.equal(otherUser.allowed, true);
});

test('operational metrics are allowlisted, bounded, and aggregated without identifiers', async () => {
  const database = new MemoryD1();
  const now = 1_800_123_456_789;
  assert.deepEqual(normalizeOperationalMetric({ metric: 'upload_error', dimension: 'network', value: 9 }, true), {
    metric: 'upload_error', dimension: 'network', value: 1,
  });
  assert.equal(normalizeOperationalMetric({ metric: 'delivery_latency_ms', dimension: 'realtime', value: 25 }, true), null);
  assert.deepEqual(normalizeOperationalMetric({ metric: 'chat_open_ms', dimension: 'history', value: 2300 }, true), {
    metric: 'chat_open_ms', dimension: 'history', value: 2300,
  });
  assert.equal(normalizeOperationalMetric({ metric: 'upload_error', dimension: 'message-text', value: 1 }, true), null);
  await recordOperationalMetric(database, 'delivery_latency_ms', 'realtime', 125, now);
  await recordOperationalMetric(database, 'delivery_latency_ms', 'realtime', 275, now);
  assert.deepEqual(database.operationalMetrics, [{
    bucket_start: Math.floor(now / 3600000) * 3600,
    metric: 'delivery_latency_ms', dimension: 'realtime', sample_count: 2,
    value_total: 400, value_max: 275,
  }]);
});

test('Worker aggregates an offline delivery backlog with one metrics write', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`CREATE TABLE operational_metrics (
      bucket_start INTEGER NOT NULL, metric TEXT NOT NULL, dimension TEXT NOT NULL,
      sample_count INTEGER NOT NULL, value_total INTEGER NOT NULL, value_max INTEGER NOT NULL,
      PRIMARY KEY(bucket_start, metric, dimension));`);
    let metricWrites = 0;
    const db = {prepare(sql) {const statement = sqlite.prepare(sql); return {args: [], bind(...args) {this.args = args; return this;},
      async run() {if (sql.includes('INSERT INTO operational_metrics')) metricWrites++;
        return statement.run(...this.args);}};}};
    const deliveredAt = '2026-09-17T12:00:00.000Z';
    const backlog = Array.from({length: 240}, () => ({created_at: '2026-09-17T11:59:59.000Z'}));
    assert.equal(await recordDeliveryLatencyBatch(db, backlog, deliveredAt), 240);
    assert.equal(metricWrites, 1);
    const metric = sqlite.prepare("SELECT sample_count, value_total, value_max FROM operational_metrics WHERE metric = 'delivery_latency_ms'").get();
    assert.deepEqual({...metric}, {sample_count: 240, value_total: 240000, value_max: 1000});
    assert.match(conversationReadsSource, /recordDeliveryLatencyBatch\(db, newlyDelivered\.results, readAt\)/);
  } finally {sqlite.close();}
});

test('published Worker rejects an abusive mutation burst with retry headers', async () => {
  const database = new MemoryD1();
  const headers = {
    'content-type': 'application/json',
    'oai-authenticated-user-id': 'rate-limit-user',
    'oai-authenticated-user-email': 'rate@example.test',
    'oai-authenticated-user-full-name': 'Rate Limit',
  };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await worker.fetch(new Request('https://takt.test/api/push/test', {
      method: 'POST', headers, body: '{}',
    }), { DB: database });
    assert.equal(response.status, 503);
  }
  const blocked = await worker.fetch(new Request('https://takt.test/api/push/test', {
    method: 'POST', headers, body: '{}',
  }), { DB: database });
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).code, 'RATE_LIMITED');
  assert.equal(blocked.headers.get('ratelimit-limit'), '5');
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
});

test('built Sites worker serves its static assets without an asset binding', async () => {
  const pageResponse = await worker.fetch(new Request('https://takt.test/'), {});
  const cssResponse = await worker.fetch(new Request('https://takt.test/assets/messenger.css?v=release-test'), {});
  const scriptResponse = await worker.fetch(new Request('https://takt.test/assets/messenger.js?v=release-test'), {});
  const serviceWorkerResponse = await worker.fetch(new Request('https://takt.test/service-worker.js'), {});
  const fontResponse = await worker.fetch(new Request('https://takt.test/assets/fonts/onest/onest-cyrillic.woff2'), {});
  const faviconResponse = await worker.fetch(new Request('https://takt.test/assets/favicon.svg?v=20260902m'), {});
  const manifestResponse = await worker.fetch(new Request('https://takt.test/assets/manifest.webmanifest?v=20260902m'), {});
  const appIconResponse = await worker.fetch(new Request('https://takt.test/assets/icons/app-icon-192.png?v=20260902m'), {});
  const deepIconResponse = await worker.fetch(new Request('https://takt.test/assets/icons/app-icon-deep-192.png?v=release-test'), {});
  const airyIconResponse = await worker.fetch(new Request('https://takt.test/assets/icons/app-icon-airy-192.png?v=release-test'), {});
  const cosmosSkyResponse = await worker.fetch(new Request('https://takt.test/assets/images/cosmos-real-sky-fast.jpg?v=20260903r'), {});
  for(const [name,type] of [['cosmos-real-sky.jpg','image/jpeg'],['cosmos-real-sky-6000.webp','image/webp'],['cosmos-mobile-nebula.png','image/png'],...['evelynn','kaisa','ahri','akali'].flatMap(name=>[[`wallpaper-${name}.png`,'image/png'],[`kda-desktop-${name}.${['kaisa','akali'].includes(name)?'jpg':'webp'}`, ['kaisa','akali'].includes(name)?'image/jpeg':'image/webp']])]) {
    const response=await worker.fetch(new Request(`https://takt.test/assets/images/${name}?v=20261026`),{});
    assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),type);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),readFileSync(new URL(`../static/images/${name}`,import.meta.url)));
  }
  const wallpaperScript = await worker.fetch(new Request('https://takt.test/assets/js/wallpaper-preferences.js'), {});
  assert.equal(wallpaperScript.status, 200);
  assert.match(wallpaperScript.headers.get('content-type'), /javascript/);
  assert.equal(await wallpaperScript.text(), readFileSync(new URL('../static/js/wallpaper-preferences.js', import.meta.url), 'utf8'));
  const customAppearanceScript = await worker.fetch(new Request('https://takt.test/assets/js/custom-appearance.js'), {});
  assert.equal(customAppearanceScript.status, 200);
  assert.match(customAppearanceScript.headers.get('content-type'), /javascript/);
  assert.equal(await customAppearanceScript.text(), readFileSync(new URL('../static/js/custom-appearance.js', import.meta.url), 'utf8'));
  const mobileSkyResponse = await worker.fetch(new Request('https://takt.test/assets/images/cosmos-mobile.svg'), {});
  assert.equal(mobileSkyResponse.status, 200);
  assert.equal(mobileSkyResponse.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await mobileSkyResponse.text(), readFileSync(new URL('../static/images/cosmos-mobile.svg', import.meta.url), 'utf8'));
  const gaiaCatalogResponse = await worker.fetch(new Request('https://takt.test/assets/data/gaia-nearby-stars.csv?v=20260830m'), {});
  const page = await pageResponse.text();
  const previewUrl = page.match(/property="og:image" content="([^"]+)"/)?.[1];
  assert.equal(previewUrl, 'https://takt-messenger.meguneri.chatgpt.site/assets/images/og.png');
  assert.match(page, /name="twitter:image" content="https:\/\/takt-messenger\.meguneri\.chatgpt\.site\/assets\/images\/og.png"/);
  const previewResponse = await worker.fetch(new Request(previewUrl), {});
  assert.equal(previewResponse.status, 200);
  assert.equal(previewResponse.headers.get('content-type'), 'image/png');
  const preview = Buffer.from(await previewResponse.arrayBuffer());
  assert.equal(preview.subarray(1, 4).toString(), 'PNG');
  assert.equal(preview.readUInt32BE(16), 1731);
  assert.equal(preview.readUInt32BE(20), 909);

  assert.equal(cssResponse.status, 200);
  assert.equal(cssResponse.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(cssResponse.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(scriptResponse.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(serviceWorkerResponse.headers.get('cache-control'), 'no-cache');
  for (const iconResponse of [appIconResponse, deepIconResponse, airyIconResponse]) {
    assert.equal(iconResponse.status, 200);
    assert.equal(iconResponse.headers.get('content-type'), 'image/png');
  }
  const css = await cssResponse.text();
  assert.match(css, /\.messenger-app/);
  assert.match(css, /\.messenger-app\.is-booting \.app-boot-screen/);
  assert.match(css, /data-theme-variant="cosmos"\] \.app-boot-screen \{ background: #17122a; \}/);
  assert.match(css, /\.media-viewer/);
  assert.match(css, /--viewer-backdrop/);
  assert.match(css, /background: var\(--viewer-shell\)/);
  assert.match(css, /\.theme-control > \.quiet-mode:hover/);
  assert.match(css, /transform: translateX\(-4px\)/);
  assert.doesNotMatch(css, /translateX\(-5px\) scale\(\.98\)/);
  assert.match(css, /\.notification-status/);
  assert.match(css, /var\(--motion-panel\)/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /theme-diagonal-reveal/);
  assert.match(css, /animation: theme-diagonal-reveal 460ms cubic-bezier\(\.22, \.7, \.18, 1\) both/);
  assert.doesNotMatch(css, /view-transition-name: takt-theme-icon/);
  assert.doesNotMatch(css, /theme-control-fade-in/);
  assert.match(css, /html\[data-theme="dark"\] \.profile-popover header \.user-avatar/);
  assert.match(css, /html\[data-theme="dark"\]\[data-theme-variant="cosmos"\]/);
  assert.match(css, /\.theme-control\.is-open \.theme-picker/);
  assert.doesNotMatch(css, /\.theme-control:hover \.theme-picker/);
  assert.match(css, /\.theme-swatch-cosmos/);
  assert.match(css, /\.cosmos-starfield/);
  assert.doesNotMatch(css, /\.messenger-app \{ padding-bottom: max\(16px, 1\.4vh, env\(safe-area-inset-bottom\)\); \}/);
  assert.match(css, /\.cosmos-credit \{ display: none; \}/);
  assert.match(css, /\.cosmos-panorama/);
  assert.match(css, /object-fit: cover/);
  assert.match(css, /\.cosmos-credit/);
  assert.doesNotMatch(css, /cosmos-stars-v3\.png|cosmos-sky-v2\.png/);
  assert.match(css, /data-theme-variant="cosmos"\] \.app-shell \{[^}]*backdrop-filter: none;/);
  assert.match(css, /background: rgba\(9, 7, 20, \.18\)/);
  assert.match(css, /filter: brightness\(\.78\) contrast\(\.92\)/);
  assert.doesNotMatch(css, /\.cosmos-panorama[^}]+blur\(/);
  assert.match(css, /\.cosmos-starfield[^}]+opacity: \.42/);
  assert.match(css, /radial-gradient\(circle at 50% 0, rgba\(117,151,242,.14\), transparent 26%\)/);
  assert.match(css, /html\[data-theme="dark"\] \.nav-rail \{ color: #dbe5ff/);
  assert.match(css, /\.brand-name/);
  assert.match(css, /\.brand-mark \.takt-brand \{ display: block; width: 100%; height: 100%; \}/);
  assert.match(css, /\.brand-name \{ font-size: 10\.5px; font-weight: 800/);
  assert.match(css, /\.brand-name \{ font-size: 13\.5px; \}/);
  assert.match(css, /\.view-card \.avatar \{ width: 35px; height: 35px; border-radius: 50%; \}/);
  assert.match(css, /\.view-card \.avatar\.is-group \{ border-radius: 11px; \}/);
  assert.match(css, /\.chat-header \.avatar\.is-group \{ border-radius: 11px; \}/);
  assert.match(css, /grid-template-columns: 68px var\(--takt-chat-list-width, minmax\(276px, 304px\)\) minmax\(500px, 1fr\)/);
  assert.match(css, /width: min\(2360px, 92\.2vw\)/);
  assert.match(css, /grid-template-columns: clamp\(84px, 3\.8vw, 96px\) var\(--takt-chat-list-width, clamp\(340px, 16\.5vw, 420px\)\)/);
  assert.match(css, /\.message-bubble p \{ font-size: 16px/);
  assert.match(css, /width: min\(100%, 760px\)/);
  assert.match(css, /margin-inline: 0 auto/);
  assert.match(css, /\.message-author-avatar/);
  assert.match(css, /--message-author: #e2d8f3/);
  assert.match(css, /\.message-author strong \{ font: inherit; \}/);
  assert.match(css, /"Segoe UI Variable Text"/);
  assert.match(css, /grid-template-columns: 36px minmax\(0, 1fr\)/);
  assert.match(css, /\.profile-avatar-editor/);
  assert.match(css, /\.avatar-crop-viewport/);
  assert.match(css, /right: max\(18px, calc\(\(100vw - 1680px\) \/ 2 \+ 18px\)\); bottom: 78px/);
  assert.match(css, /text-transform: none/);
  assert.match(css, /html\[data-theme="dark"\] \.brand-icon \{ background: transparent; \}/);
  assert.match(css, /\.rail-nav, html\[data-theme="dark"\] \.rail-bottom/);
  assert.doesNotMatch(css, /rotate\(12deg\) scale\(1\.08\)/);
  assert.equal(scriptResponse.status, 200);
  assert.equal(scriptResponse.headers.get('content-type'), 'application/javascript; charset=utf-8');
  const entry = await scriptResponse.text();
  assert.match(entry, /runtime\.bindings\.start\(\)/);
  const assemblyModules = messengerAssemblyFiles.filter((name) => name !== 'messenger');
  const assembled = await Promise.all(assemblyModules.map(async (name) => {
    const response = await worker.fetch(new Request('https://takt.test/assets/js/' + name + '.js'), {});
    assert.equal(response.status, 200, name);
    return response.text();
  }));
  const script = assembled.join('\n') + '\n' + entry;
  const stateAsset = await worker.fetch(new Request('https://takt.test/assets/js/client-state.js'), {});
  const clientStateSource = await stateAsset.text();
  assert.match(clientStateSource, /const nextState = await requestStartupJson/);
  assert.doesNotMatch(script, /Messages, important items, and files/);
  const appearanceResponse = await worker.fetch(new Request('https://takt.test/assets/js/appearance-controls.js'), {});
  const appearanceScript = await appearanceResponse.text();
  assert.match(appearanceScript, /localStorage\.getItem\('takt\.theme'\) \|\| 'dark'/);
  assert.match(appearanceScript, /const themeSequence = \['dark', 'graphite', 'cosmos', 'kda-firestar', 'aurora', 'aestryon', 'light'\]/);
  assert.match(script, /setThemePickerOpen/);
  const presenceAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-presence.js'), {});
  const presenceSource = await presenceAsset.text();
  assert.match(presenceSource, /chat\.kind === 'group' \? 'is-group' : 'is-person'/);
  const settingsCommandsAsset = await worker.fetch(new Request('https://takt.test/assets/js/settings-commands.js'), {});
  assert.match(await settingsCommandsAsset.text(), /'set-theme':/);
  assert.match(script, /TaktCosmosBackground/);
  const cosmosResponse = await worker.fetch(new Request('https://takt.test/assets/js/cosmos-background.js'), {});
  assert.equal(cosmosResponse.status, 200);
  assert.match(cosmosResponse.headers.get('content-type'), /javascript/);
  const cosmos = await cosmosResponse.text();
  assert.equal(cosmos, readFileSync(new URL('../static/js/cosmos-background.js', import.meta.url), 'utf8'));
  assert.match(cosmos, /scheduleCosmosParallax/);
  assert.match(cosmos, /buildCosmosStars/);
  assert.match(cosmos, /drawCosmosStarfield/);
  assert.match(cosmos, /buildCosmosLuminaries/);
  assert.match(cosmos, /drawCosmosLuminaries/);
  assert.match(cosmos, /globalCompositeOperation = 'screen'/);
  assert.match(cosmos, /companionDistance/);
  assert.match(script, /syncCosmosAnimation/);
  assert.match(cosmos, /twinkleSpeed/);
  assert.match(cosmos, /twinkleDepth/);
  assert.match(cosmos, /flareStrength/);
  assert.match(cosmos, /flarePeriod/);
  assert.match(cosmos, /Math\.pow\(flareWave, 7\)/);
  assert.match(script, /loadCosmosCatalog/);
  assert.match(cosmos, /passiveX \* 31 \+ cosmosPointerX \* 34/);
  assert.match(cosmos, /wanderRadius/);
  assert.match(cosmos, /fadeDepth/);
  assert.match(cosmos, /Math\.pow\(flareWave, 12\)/);
  assert.match(script, /prefers-reduced-motion: reduce/);
  assert.match(cosmos, /star\.parallax/);
  assert.match(cosmos, /cosmosWidth \* cosmosHeight \/ 1500/);
  assert.match(cosmos, /clusterCenters/);
  assert.match(cosmos, /createRadialGradient/);
  assert.match(cosmos, /timestamp - cosmosLastDrawTime >= 32/);
  assert.match(cosmos, /document\.addEventListener\('visibilitychange', syncCosmosAnimation\)/);
  assert.match(cosmos, /getContext\('2d', \{ alpha: true \}\)/);
  assert.match(cosmos, /Math\.min\(1\.5, Math\.max\(1, window\.devicePixelRatio \|\| 1\), Math\.sqrt\(2000000/);
  assert.match(cosmos, /window\.addEventListener\('pointermove', updateCosmosParallax/);
  assert.doesNotMatch(script, /action === 'theme-menu'/);
  assert.match(cosmos, /dataset\.themeVariant === 'cosmos'/);
  assert.match(appearanceScript, /cosmos: tr\('Космос', 'Cosmos'\)/);
  assert.match(script, /completeInitialBoot/);
  const bootAsset = await worker.fetch(new Request('https://takt.test/assets/js/boot-ui.js'), {});
  assert.match(await bootAsset.text(), /app\.classList\.remove\('is-booting'\)/);
  const lifecycleAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-lifecycle.js'), {});
  const lifecycleSource = await lifecycleAsset.text();
  assert.match(lifecycleSource, /messageArea\.removeAttribute\('aria-busy'\)/);
  assert.equal(cosmosSkyResponse.status, 200);
  assert.equal(cosmosSkyResponse.headers.get('content-type'), 'image/jpeg');
  assert.ok((await cosmosSkyResponse.arrayBuffer()).byteLength < 600_000);
  assert.equal(gaiaCatalogResponse.status, 200);
  assert.equal(gaiaCatalogResponse.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(await gaiaCatalogResponse.text(), /^ra,dec,parallax,phot_g_mean_mag,bp_rp/m);
  const messageRowsAsset = await worker.fetch(new Request('https://takt.test/assets/js/message-rows.js'), {});
  const messageRowsSource = await messageRowsAsset.text();
  assert.match(messageRowsSource, /message\.queued \? 'queued'/);
  assert.match(messageRowsSource, /message\.delivered_at \? 'delivered' : 'sent'/);
  assert.match(messageRowsSource, /iconMarkup\('mail-open'\)/);
  assert.match(messageRowsSource, /isCompactMessage/);
  assert.match(script, /pendingSendsByChat/);
  assert.match(script, /failedSendsByChat/);
  const commandsAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-commands.js'), {});
  const commandsSource = await commandsAsset.text();
  assert.match(commandsSource, /retry-message/);
  assert.match(script, /const navigation = \{[\s\S]*?currentView: 'chats'/);
  assert.match(readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8'), /reply_to_id: item\.reply\?\.id/);
  assert.match(commandsSource, /reply-message/);
  assert.match(commandsSource, /jump-reply/);
  assert.match(messageRowsSource, /message-quote-icon/);
  const refreshAsset = await worker.fetch(new Request('https://takt.test/assets/js/client-refresh.js'), {});
  assert.match(await refreshAsset.text(), /realtimeConnected \? \(document\.hidden \? 60000 : 15000\)/);
  const realtimeAsset = await worker.fetch(new Request('https://takt.test/assets/js/realtime-transport.js'), {});
  assert.match(await realtimeAsset.text(), /\/api\/events\?after=/);
  assert.match(script, /scheduleTyping/);
  assert.match(script, /syncPushSubscription/);
  assert.match(script, /disablePushSubscription/);
  assert.match(script, /syncAppBadge/);
  const notificationPreferencesAsset = await worker.fetch(new Request('https://takt.test/assets/js/notification-preferences.js'), {});
  assert.match(await notificationPreferencesAsset.text(), /\/api\/notifications\/settings/);
  assert.match(clientStateSource, /activeChatIsVisible/);
  assert.match(clientStateSource, /visibleChat\.unread_count = 0/);
  assert.match(presenceSource, /closeReadInboxItems\(Number\(chat\.id\), readThrough\)/);
  assert.match(conversationReadsSource, /status = 'done', remind_at = NULL WHERE user_id = \? AND chat_id = \? AND status = 'active'/);
  const themeAsset = await worker.fetch(new Request('https://takt.test/assets/js/appearance-controls.js'), {});
  const themeSource = await themeAsset.text();
  assert.match(themeSource, /document\.startViewTransition\(applyTheme\)/);
  assert.doesNotMatch(themeSource, /offsetWidth/);
  assert.doesNotMatch(script, /Тёмная тема включена|Светлая тема включена/);
  assert.match(script, /TaktCallController/);
  const bundleTags = [...page.matchAll(/<script defer src="(\/assets\/js\/bundle-[^"]+\.js\?v=[a-f0-9]{64})"><\/script>/g)];
  assert.ok(bundleTags.length > 0 && bundleTags.length <= 9);
  const scripts = [];
  for (const tag of bundleTags) {
    assert.ok(tag.index < page.indexOf('<script defer src="/assets/messenger.js?v='));
    const response = await worker.fetch(new Request('https://takt.test' + tag[1]), {});
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /immutable/);
    const body = await response.text();
    assert.equal(body, readFileSync(new URL('../dist' + tag[1].split('?')[0], import.meta.url), 'utf8'));
    new vm.Script(body);
    scripts.push(body);
    const stale = await worker.fetch(new Request('https://takt.test' + tag[1] + '0'), {});
    assert.equal(stale.status, 404);
    assert.equal(stale.headers.get('cache-control'), 'no-store');
  }
  const deferred = scripts.join('\n;\n');
  for (const name of [...assemblyModules, 'call-controller', 'video-playback', 'date-formatting', 'shared-materials', 'appearance-sync', 'message-search', 'native-notifications', 'push-registration', 'chat-sounds',
    'chat-trash', 'people-picker', 'group-moderation', 'chat-summary', 'account-sessions', 'peer-profile', 'message-forwarding', 'avatar-crop', 'inbox-list', 'conversation-cards', 'conversation-list',
    'conversation-viewport', 'conversation-storage', 'conversation-history', 'conversation-pagination', 'conversation-history-controls', 'conversation-cache',
    'message-order', 'conversation-dates', 'conversation-window', 'conversation-render',
    'message-navigation', 'inline-message-edit', 'conversation-menus', 'pinned-messages', 'outbox-storage', 'outbox-transport', 'image-sources', 'media-previews', 'avatars', 'composer-storage', 'composer-drafts', 'composer-send', 'realtime-messages', 'realtime-refresh', 'realtime-transport', 'media-gallery', 'media-preview-runtime', 'media-download', 'native-video-source', 'viewer-fullscreen', 'message-links', 'link-previews', 'inline-video', 'attachment-upload', 'composer-attachments', 'composer-sizing', 'composer-controls', 'mobile-layout', 'conversation-presence', 'voice-recording', 'attachment-intake', 'appearance-controls', 'localization', 'message-media', 'media-catalog', 'media-favorite-gestures', 'media-picker', 'media-viewer-gestures', 'media-viewer', 'dispute-privacy', 'dispute-ui', 'message-rows', 'message-reactions', 'local-presence', 'read-activity', 'profile-settings', 'outbox-messages', 'app-update-ui', 'messenger-motion', 'client-connection', 'select-dialog', 'outbox-queue', 'realtime-message-effects', 'realtime-event-router', 'conversation-lifecycle', 'client-storage', 'client-requests', 'client-metrics', 'client-state', 'client-session', 'client-refresh', 'account-actions', 'chat-notifications', 'notification-preferences', 'composer-input', 'messenger-keyboard', 'composer-reply', 'message-actions', 'inbox-actions', 'message-shortcuts', 'view-navigation', 'message-link-interactions', 'group-members', 'cache-settings', 'app-dialogs', 'popovers', 'status-toast', 'client-lifecycle', 'pinterest-space', 'message-previews', 'media-dimensions', 'account-security-workflow', 'settings-commands', 'conversation-commands', 'messenger-interactions', 'boot-ui', 'client-platform', 'notification-indicators', 'app-chrome', 'message-delivery', 'conversation-timeline', 'realtime-sync', 'messenger-media']) {
    const assetPath = `/assets/js/${name}.js`;
    const response = await worker.fetch(new Request(`https://takt.test${assetPath}`), {});
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    const moduleSource = await response.text();
    assert.ok(deferred.includes(moduleSource), name);
    assert.equal(moduleSource, readFileSync(new URL(`../static/js/${name}.js`, import.meta.url), 'utf8'));
    if (name === 'inbox-list' || name === 'conversation-list' || name === 'conversation-cards') assert.match(moduleSource, /list\.removeAttribute\('aria-busy'\)/);
  }
  assert.match(script, /prepareDeviceKey/);
  const composerDraftsAsset = await worker.fetch(new Request('https://takt.test/assets/js/composer-drafts.js'), {});
  assert.match(await composerDraftsAsset.text(), /\/draft/);
  assert.match(script, /toggleReaction/);
  const localeAsset = await worker.fetch(new Request('https://takt.test/assets/js/localization.js'), {});
  const localeSource = await localeAsset.text();
  assert.match(localeSource, /takt\.locale/);
  assert.match(localeSource, /English interface enabled/);
  const viewerAsset = await worker.fetch(new Request('https://takt.test/assets/js/media-viewer.js'), {});
  const viewerSource = await viewerAsset.text();
  const mediaPickerAsset = await worker.fetch(new Request('https://takt.test/assets/js/media-picker.js'), {});
  const mediaPicker = await mediaPickerAsset.text();
  const catalogAsset = await worker.fetch(new Request('https://takt.test/assets/js/media-catalog.js'), {});
  assert.match(await catalogAsset.text(), /\/api\/media\/giphy\?/);
  assert.match(mediaPicker, /takt\.emoji\.recent/);
  assert.match(mediaPicker, /sendGiphyMedia/);
  assert.match(mediaPicker, /\/api\/media\/favorites/);
  assert.match(mediaPicker, /favoriteMedia/);
  const profileSettingsAsset = await worker.fetch(new Request('https://takt.test/assets/js/profile-settings.js'), {});
  const profileSettingsSource = await profileSettingsAsset.text();
  assert.match(profileSettingsSource, /\/api\/profile\/avatar/);
  assert.match(profileSettingsSource, /saveProfileSettings/);
  assert.match(script, /isMessageGroupStart/);
  assert.match(script, /messageAuthorKey/);
  assert.doesNotMatch(script, /divider\.append\(make\('span', '', tr\('Переписка'/);
  assert.match(presenceSource, /syncHeaderPresence/);
  assert.match(presenceSource, /dot\.hidden = !isOnline/);
  const avatarModule = await worker.fetch(new Request('https://takt.test/assets/js/avatars.js'), {});
  assert.match(await avatarModule.text(), /node\.classList\.add\('has-avatar-image'\)/);
  assert.match(css, /\.chat-header \.avatar \{ width: 36px; height: 36px; border-radius: 50%; font-size: 16px; \}/);
  const appDialogsAsset = await worker.fetch(new Request('https://takt.test/assets/js/app-dialogs.js'), {});
  const appDialogsScript = await appDialogsAsset.text();
  assert.match(appDialogsScript, /backdropDismissibleDialogs/);
  assert.match(appDialogsScript, /backdropPointer !== null && event\.target === dialog && dialog\.open/);
  assert.match(appDialogsScript, /dialog:not\(\[data-auth-dialog\]\):not\(\[data-call-dialog\]\):not\(\[data-media-viewer\]\)/);
  assert.match(profileSettingsSource, /pendingProfileAvatarFile/);
  assert.match(script, /applyAvatarCrop/);
  const avatarCrop = await worker.fetch(new Request('https://takt.test/assets/js/avatar-crop.js'), {});
  assert.match(await avatarCrop.text(), /canvas\.toBlob/);
  assert.match(script, /openMediaViewer/);
  assert.equal(fontResponse.status, 200);
  assert.equal(fontResponse.headers.get('content-type'), 'font/woff2');
  assert.equal(Buffer.from(await fontResponse.arrayBuffer()).subarray(0, 4).toString('ascii'), 'wOF2');
  assert.match(script, /closeMediaViewer/);
  const editorAsset = await worker.fetch(new Request('https://takt.test/assets/js/inline-message-edit.js'), {});
  assert.match(await editorAsset.text(), /Boolean\(message\.media\)/);
  assert.match(commandsSource, /menuMessage\.media/);
  assert.match(mediaPicker, /type: 'media'/);
  assert.match(mediaPicker, /preview_url: item\.previewUrl/);
  assert.match(mediaPicker, /image\.loading = 'lazy'/);
  assert.match(script, /optimisticMessagesByChat/);
  assert.match(script, /syncMessageRowState/);
  assert.match(script, /downloadViewerMedia/);
  const viewerGestures = await worker.fetch(new Request('https://takt.test/assets/js/media-viewer-gestures.js'), {});
  assert.match(await viewerGestures.text(), /event\.target === mediaViewerImage/);
  assert.match(viewerSource, /const shell = mediaViewer\.querySelector\('\.media-viewer-shell'\)/);
  const fullscreenAsset = await worker.fetch(new Request('https://takt.test/assets/js/viewer-fullscreen.js'), {});
  const fullscreenScript = await fullscreenAsset.text();
  assert.match(fullscreenScript, /shell\.requestFullscreen \|\| shell\.webkitRequestFullscreen/);
  assert.doesNotMatch(fullscreenScript, /mediaViewerVideo\.requestFullscreen/);
  const messageMediaAsset = await worker.fetch(new Request('https://takt.test/assets/js/message-media.js'), {});
  const messageMedia = await messageMediaAsset.text();
  assert.match(messageMedia, /attachment-video/);
  assert.doesNotMatch(script, /Отправляем GIF/);
  const outboxStorageAsset = await worker.fetch(new Request('https://takt.test/assets/js/outbox-storage.js'), {});
  assert.match(await outboxStorageAsset.text(), /openClientDatabase\('takt-outbox'/);
  const deliveryAsset = await worker.fetch(new Request('https://takt.test/assets/js/message-delivery.js'), {});
  assert.match(await deliveryAsset.text(), /BroadcastChannel\('takt-outbox-v1'\)/);
  const queueAsset = await worker.fetch(new Request('https://takt.test/assets/js/outbox-queue.js'), {});
  assert.match(await queueAsset.text(), /navigator\.locks\.request\('takt-outbox-flush'/);
  const outboxTransportAsset = await worker.fetch(new Request('https://takt.test/assets/js/outbox-transport.js'), {});
  const outboxTransportScript = await outboxTransportAsset.text();
  assert.match(outboxTransportScript, /request\.upload\.addEventListener\('progress'/);
  const uploadAsset = await worker.fetch(new Request('https://takt.test/assets/js/attachment-upload.js'), {});
  const uploadScript = await uploadAsset.text();
  assert.match(uploadScript, /compressImageForUpload/);
  const intakeAsset = await worker.fetch(new Request('https://takt.test/assets/js/attachment-intake.js'), {});
  const intakeScript = await intakeAsset.text();
  assert.match(intakeScript, /const fileDropSurface = document/);
  assert.match(intakeScript, /fileDropSurface\.addEventListener\('drop'/);
  assert.match(page, /data-attachment-drop-zone/);
  assert.doesNotMatch(script, /upload_progress: message\.upload_progress/);
  assert.match(commandsSource, /cancel-outbox/);
  assert.match(commandsSource, /discard-failed-message/);
  assert.match(script, /compareMessagesChronologically/);
  assert.match(script, /previewableAttachmentKind/);
  assert.match(messageMedia, /applyAdaptiveMediaSize/);
  assert.match(script, /conversationCache/);
  assert.match(script, /rememberConversation/);
  const conversationStoreAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-storage.js'), {});
  assert.match(await conversationStoreAsset.text(), /openClientDatabase\('takt-conversations'/);
  assert.match(script, /hydrateConversationCache/);
  const paginationAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-pagination.js'), {});
  assert.match(await paginationAsset.text(), /messages\?peek=1&before=/);
  assert.match(lifecycleSource, /renderConversationPlaceholder/);
  assert.match(messageMedia, /discoverAdaptiveMedia/);
  const timelineAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-timeline.js'), {});
  const timelineSource = await timelineAsset.text();
  assert.match(timelineSource, /conversationRenderChunkSize = 18/);
  assert.match(script, /conversationRenderStart/);
  const viewportAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-viewport.js'), {});
  const viewport = await viewportAsset.text();
  assert.match(viewport, /conversationViewportStorageKey/);
  assert.match(script, /restoreStoredConversationViewport/);
  assert.match(viewport, /messageArea\.scrollTop = messageArea\.scrollHeight/);
  assert.match(viewport, /sessionStorage\.setItem\(conversationViewportStorageKey/);
  assert.match(timelineSource, /syncEarlierMessagesControl/);
  assert.match(script, /revealEarlierMessages/);
  const conversationRenderAsset = await worker.fetch(new Request('https://takt.test/assets/js/conversation-render.js'), {});
  assert.match(await conversationRenderAsset.text(), /windowState\.visibleIndexes\.map\(\(index\) => combinedMessages\[index\]\)/);
  const mediaPreviewsAsset = await worker.fetch(new Request('https://takt.test/assets/js/media-previews.js'), {});
  assert.match(await mediaPreviewsAsset.text(), /video\.preload = 'metadata'/);
  assert.match(messageMedia, /Math\.min\(1, maxPreviewWidth \/ width, maxPreviewHeight \/ height\)/);
  const mediaCoordinator = await worker.fetch(new Request('https://takt.test/assets/js/messenger-media.js'), {});
  assert.match(await mediaCoordinator.text(), /mediaPreviewLayoutCache/);
  assert.match(messageMedia, /if \(figure\.dataset\.mediaSized === 'true'\) return/);
  assert.doesNotMatch(messageMedia, /applyAdaptiveMediaSize\(figure, rawWidth, rawHeight, options\)/);
  assert.match(css, /\.message-row\.has-media \.message-media-open > :where\(img, video\)[\s\S]+?object-fit: contain;/);
  assert.match(uploadScript, /readUploadMediaDimensions/);
  assert.match(outboxTransportScript, /form\.append\('width'/);
  const peerProfileAsset = await worker.fetch(new Request('https://takt.test/assets/js/peer-profile.js'), {});
  assert.match(await peerProfileAsset.text(), /chat\?\.kind === 'direct'.+chat\.avatar/);
  assert.match(css, /\.message-area\.has-message-content::before/);
  assert.match(css, /var\(--media-preview-width, 340px\)/);
  assert.match(css, /--media-preview-max-width: 260px/);
  // Three shared preview bounds plus the shared caption card's minimum width. Actual
  // image dimensions and caption layouts are covered by audit-media-captions.
  assert.equal((css.match(/calc\(var\(--media-preview-max-width\) \+ 14px\)/g) || []).length, 4);
  assert.doesNotMatch(css, /inline-size: min\(calc\(var\(--media-preview-width, 340px\) \+ 14px\), (?:100%|calc\(100% - 40px\)|88%)\)/);
  assert.match(css, /\.message-row\.has-media \.message-bubble-line \{ width: 100%/);
  assert.match(css, /\.earlier-messages/);
  assert.match(css, /inline-size: 100%/);
  assert.match(css, /\.message-row\.has-media \.message-media-open > :where\(img, video\) \{\s*position: absolute;/);
  assert.match(css, /\.message-footer \{[^}]+order: -1;[^}]+contain: inline-size;/);
  assert.match(css, /\.message-reactions \{[^}]+padding: 0/);
  assert.match(css, /\.message-reactions \{[^}]+border: 0;[^}]+background: transparent;[^}]+box-shadow: none/);
  assert.match(css, /\.message-reaction \{[^}]+min-height: 30px/);
  assert.match(css, /\.message-reaction \{[^}]+border: 2px solid var\(--surface-solid\)/);
  assert.doesNotMatch(css, /\.message-reactions \{[^}]+position: absolute/);
  assert.doesNotMatch(css, /\.message-row\.is-compact \.message-quick-actions/);
  assert.match(css, /\.message-quick-actions \{[^}]*left: calc\(100% \+ 6px\)/);
  assert.match(css, /\.message-row\.outgoing \.message-quick-actions \{ left: auto; right: calc\(100% \+ 6px\)/);
  const scene = await worker.fetch(new Request('https://takt.test/assets/js/aurora-scene.js'), {});
  assert.equal(scene.status, 200);
  assert.match(scene.headers.get('content-type'), /javascript/);
  assert.match(await scene.text(), /globalThis\.TaktAurora = \{mount, paintStill\}/);
  assert.match(messageRowsSource, /footer\.append\(reactions\);\s+bubbleStack\.append\(footer\)/);
  assert.match(css, /@media \(hover: none\) \{[\s\S]+\.message-quick-actions \{ display: none; \}/);
  const interactionsAsset = await worker.fetch(new Request('https://takt.test/assets/js/messenger-interactions.js'), {});
  assert.match(await interactionsAsset.text(), /event\.target\.closest\('\.message-row\[data-message-id\]'/);
  assert.match(css, /\.chat-panel::after \{ content: none; \}/);
  assert.match(css, /\.view-card-menu-button \{[\s\S]+position: absolute/);
  assert.match(messageRecordsSource, /attachment_width/);
  assert.match(workerSource, /private, no-cache, max-age=0, must-revalidate/);
  assert.match(attachmentReadsSource, /private, no-cache, max-age=0, must-revalidate/);
  assert.doesNotMatch(attachmentReadsSource, /stale-while-revalidate/);
  assert.match(script, /openStandaloneMedia/);
  assert.match(page, /data-action="open-card-profile"/);
  assert.match(page, /data-action="view-peer-avatar"/);
  assert.match(page, /data-action="view-profile-avatar"/);
  assert.doesNotMatch(page, /data-file-input[^>]+accept=/);
  assert.match(script, /enqueueOutboxOperation/);
  assert.match(script, /applyOutboxOperations/);
  assert.match(workerSource, /registerE2eeDevice/);
  assert.match(workerSource, /approveE2eeDevice/);
  assert.match(workerSource, /claimE2eeKeyPackages/);
  assert.match(workerSource, /UPDATE mls_key_packages SET claimed_at/);
  assert.match(attachmentReadsSource, /accept-ranges/);
  assert.match(attachmentReadsSource, /content-range/);
  assert.match(workerSource, /attachmentMatch && \['GET', 'HEAD'\]/);
  assert.match(uploadsSource, /application\/octet-stream/);
  assert.match(attachmentReadsSource, /inlineTypes\.has/);
  assert.match(attachmentReadsSource, /params\.get\('download'\) === '1'/);
  assert.match(workerSource, /RETURNING reference, key_package, expires_at/);
  assert.equal(serviceWorkerResponse.status, 200);
  assert.equal(serviceWorkerResponse.headers.get('service-worker-allowed'), '/');
  assert.match(await serviceWorkerResponse.text(), /showNotification/);
  assert.match(await (await worker.fetch(new Request('https:\/\/takt.test\/service-worker.js'), {})).text(), /setAppBadge/);
  assert.equal(faviconResponse.status, 200);
  assert.equal(faviconResponse.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  const favicon = await faviconResponse.text();
  assert.match(favicon, /<svg[^>]+viewBox="0 0 64 64"/);
  assert.match(favicon, /data-takt-icon="meeting"/);
  assert.match(favicon, /linearGradient id="takt-meeting-0"/);
  assert.match(favicon, /M7 20C7 12\.27/);
  assert.doesNotMatch(favicon, /#2E9EFF|#0C79D8|#68C4FF/);
  assert.equal(manifestResponse.status, 200);
  assert.equal(manifestResponse.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
  const manifest = await manifestResponse.text();
  assert.match(manifest, /favicon\.svg\?v=20260905meeting/);
  assert.match(manifest, /icons\/app-icon-512\.png/);
  assert.equal(appIconResponse.status, 200);
  assert.equal(appIconResponse.headers.get('content-type'), 'image/png');
  const appIcon = Buffer.from(await appIconResponse.arrayBuffer());
  assert.equal(appIcon.subarray(1, 4).toString(), 'PNG');
  const idat = [];
  for (let offset = 8; offset < appIcon.length;) {
    const length = appIcon.readUInt32BE(offset);
    const type = appIcon.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') idat.push(appIcon.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  assert.equal(appIcon[25], 6);
  assert.equal(inflateSync(Buffer.concat(idat))[4], 0);
});

test('built Sites worker serves local spelling scripts and dictionaries with no asset binding', async () => {
  for (const [url, file, type] of [
    ['spelling.js', 'js/spelling.js', 'application/javascript; charset=utf-8'],
    ['spelling-worker.js', 'js/spelling-worker.js', 'application/javascript; charset=utf-8'],
    ['data/spelling/ru.bin', 'data/spelling/ru.bin', 'application/octet-stream'],
    ['data/spelling/en.bin', 'data/spelling/en.bin', 'application/octet-stream'],
    ['data/spelling/LICENSE-ru.txt', 'data/spelling/LICENSE-ru.txt', 'text/plain; charset=utf-8'],
    ['data/spelling/LICENSE-en.txt', 'data/spelling/LICENSE-en.txt', 'text/plain; charset=utf-8'],
  ]) {
    const response = await worker.fetch(new Request(`https://takt.test/assets/${url}?v=spelling-test`), {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), type);
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(new URL(`../static/${file}`, import.meta.url)));
  }
  const response = await worker.fetch(new Request('https://takt.test/'), {});
  const page = await response.text();
  assert.match(page, /src="\/assets\/spelling\.js\?v=/);
  assert.match(page, /data-spelling-worker="\/assets\/spelling-worker\.js\?v=/);
  assert.doesNotMatch(page, /\{\{ url_for/);
});


test('built Sites worker fails closed without configured storage', async () => {
  const response = await worker.fetch(new Request('https://takt.test/api/state', {
    headers: { 'x-request-id': '3123456789abcdef' },
  }), {});
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.equal(payload.error, 'Хранилище не подключено');
  assert.equal(payload.code, 'SERVICE_UNAVAILABLE');
  assert.equal(payload.request_id, '3123456789abcdef');
  assert.equal(response.headers.get('x-request-id'), '3123456789abcdef');
});


test('built Sites worker reports unexpected failures without private request or exception data', async () => {
  const originalConsoleError = console.error;
  const logged = [];
  console.error = (value) => logged.push(String(value));
  try {
    const response = await worker.fetch(new Request('https://takt.test/api/state?message=private-conversation', {
      headers: {
        'x-request-id': '4123456789abcdef',
        'oai-authenticated-user-id': 'private-user-id',
        authorization: 'Bearer private-token',
      },
    }), {
      DB: { prepare() { throw new Error('private conversation must not leak'); } },
    });
    const payload = await response.json();

    assert.equal(response.status, 500);
    assert.equal(response.headers.get('x-request-id'), '4123456789abcdef');
    assert.equal(payload.code, 'INTERNAL_ERROR');
    assert.equal(payload.request_id, '4123456789abcdef');
    assert.equal(logged.length, 1);
    const event = JSON.parse(logged[0]);
    assert.equal(event.route, '/api/state');
    assert.equal(event.error_type, 'Error');
    assert.equal(event.request_id, '4123456789abcdef');
    assert.doesNotMatch(logged[0], /private-conversation|private-user-id|private-token/);
  } finally {
    console.error = originalConsoleError;
  }
});


test('Worker stores complete Unicode initials for a display name beginning with emoji', async () => {
  const database = new MemoryD1();
  const response = await worker.fetch(new Request('https://takt.test/api/media/favorites', { headers: {
    'oai-authenticated-user-id':'avatar-unicode',
    'oai-authenticated-user-email':'avatar@example.test',
    'oai-authenticated-user-full-name':encodeURIComponent('🌴Следопыт за облаками🌴'),
    'oai-authenticated-user-full-name-encoding':'percent',
  }}), {DB:database});
  assert.equal(response.status, 200);
  assert.equal(database.users[0].avatar, '🌴З');
});

test('built Sites worker persists media favorites with D1 user scoping and idempotency', async () => {
  const database = new MemoryD1();
  const request = (path, { method = 'GET', body, userId = 'platform-alexey', fullName = 'Алексей Соколов' } = {}) => {
    const headers = new Headers({
      'oai-authenticated-user-id': userId,
      'oai-authenticated-user-email': `${userId}@example.test`,
      'oai-authenticated-user-full-name': encodeURIComponent(fullName),
      'oai-authenticated-user-full-name-encoding': 'percent',
    });
    if (body !== undefined) headers.set('content-type', 'application/json');
    return worker.fetch(new Request(`https://takt.test${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { DB: database });
  };
  const gifId = 'xT9IgG50Fb7Mi0prBC';
  const favoritePath = `/api/media/favorites/giphy/${gifId}`;
  const payload = {
    kind: 'gif',
    url: `https://media3.giphy.com/media/${gifId}/giphy.gif`,
    preview_url: `https://media3.giphy.com/media/${gifId}/200w.gif`,
    title: 'Favorite GIF',
    width: 320,
    height: 180,
  };

  const created = await request(favoritePath, { method: 'PUT', body: payload });
  assert.equal(created.status, 200);
  assert.equal((await created.json()).favorite.provider_id, gifId);

  const updated = await request(favoritePath, { method: 'PUT', body: { ...payload, title: 'Updated', width: 360 } });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).favorite.title, 'Updated');
  const aliceFavorites = await (await request('/api/media/favorites')).json();
  assert.equal(aliceFavorites.favorites.length, 1);
  assert.equal(aliceFavorites.favorites[0].width, 360);

  const bobFavorites = await (await request('/api/media/favorites', {
    userId: 'platform-anton',
    fullName: 'Антон Петров',
  })).json();
  assert.deepEqual(bobFavorites.favorites, []);
  const bobDelete = await request(favoritePath, {
    method: 'DELETE',
    userId: 'platform-anton',
    fullName: 'Антон Петров',
  });
  assert.deepEqual(await bobDelete.json(), { ok: true, deleted: false });
  assert.equal((await (await request('/api/media/favorites')).json()).favorites.length, 1);

  const invalidUrl = await request('/api/media/favorites/giphy/invalid_url', {
    method: 'PUT',
    body: { ...payload, url: 'https://example.com/not-giphy.gif' },
  });
  assert.equal(invalidUrl.status, 400);
  const invalidId = await request('/api/media/favorites/giphy/bad.id', { method: 'PUT', body: payload });
  assert.ok(invalidId.status >= 400);

  const exported = await (await request('/api/export')).json();
  assert.deepEqual(exported.media_favorites.map((item) => item.provider_id), [gifId]);

  const removed = await request(favoritePath, { method: 'DELETE' });
  assert.deepEqual(await removed.json(), { ok: true, deleted: true });
  const removedAgain = await request(favoritePath, { method: 'DELETE' });
  assert.deepEqual(await removedAgain.json(), { ok: true, deleted: false });
});


test('Worker HoTS favorites persist beside GIPHY, trust only the catalog and remain private', async () => {
  const database = new MemoryD1();
  const request = (path, method = 'GET', body, user = 'hero-owner') => worker.fetch(new Request(`https://takt.test${path}`, {
    method, headers: {'oai-authenticated-user-id': user, 'oai-authenticated-user-email': `${user}@example.test`,
      'oai-authenticated-user-full-name': user, 'content-type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), {DB: database});
  const path = '/api/media/favorites/takt/hots-arthas';
  const payload = {kind: 'sticker', url: 'https://evil.example/x.svg', width: -1, title: 'wrong'};
  for (let index = 0; index < 2; index++) {
    const response = await request(path, 'PUT', payload);
    assert.equal(response.status, 200);
    const favorite = (await response.json()).favorite;
    assert.equal(favorite.provider, 'takt'); assert.equal(favorite.width, 512);
    assert.equal(favorite.url, '/api/packs/hots/stickers-v1.svg#arthas');
    assert.notEqual(favorite.title, 'wrong');
  }
  assert.equal((await request('/api/media/favorites/giphy/hots-arthas', 'PUT', {
    kind: 'sticker', url: 'https://media.giphy.com/media/hots-arthas/giphy.gif',
  })).status, 200);
  assert.equal((await (await request('/api/media/favorites?include=takt')).json()).favorites.length, 2);
  assert.deepEqual((await (await request('/api/media/favorites')).json()).favorites.map(item => item.provider), ['giphy']);
  assert.deepEqual((await (await request('/api/media/favorites?include=takt', 'GET', undefined, 'other-owner')).json()).favorites, []);
  assert.deepEqual(await (await request(path, 'DELETE', undefined, 'other-owner')).json(), {ok: true, deleted: false});
  assert.equal((await request('/api/media/favorites/takt/hots-unknown', 'PUT', payload)).status, 400);
  assert.equal((await request(path, 'PUT', {kind: 'gif'})).status, 400);
  assert.equal((await request('/api/media/favorites/giphy/hots-arthas', 'PUT', payload)).status, 400);
  assert.deepEqual(await (await request(path, 'DELETE')).json(), {ok: true, deleted: true});
  assert.deepEqual(await (await request(path, 'DELETE')).json(), {ok: true, deleted: false});
  assert.deepEqual((await (await request('/api/media/favorites')).json()).favorites.map(item => item.provider), ['giphy']);
});

test('Worker emoji favorites are canonical, idempotent, private and opt-in for older clients',async()=>{
  const database=new MemoryD1();
  const request=(path,method='GET',body,user='emoji-owner')=>worker.fetch(new Request(`https://takt.test${path}`,{
    method,headers:{'oai-authenticated-user-id':user,'oai-authenticated-user-email':`${user}@example.test`,
      'oai-authenticated-user-full-name':user,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),
  }),{DB:database});
  const packs=JSON.parse(readFileSync(new URL('../static/packs/takt/catalog.json',import.meta.url),'utf8'));
  const accepted=['❤️',':hots_fenix_happy:'];
  for(const pack of packs) {
    const path='packs/takt/'+pack.id+'-v1.svg';
    const response=await worker.fetch(new Request('https://takt.test/static/'+path),{});
    assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/svg+xml');
    assert.match(response.headers.get('cache-control'),/immutable/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),readFileSync(new URL('../static/'+path,import.meta.url)));
    const token=`:takt_${pack.id}_${pack.items[0][0]}:`;
    assert.equal(pushMessageText(`Привет ${token} ||${token}||`),`Привет ${pack.items[0][4]} Скрытый текст`);
    accepted.push(token);
  }
  assert.equal(pushMessageText(':takt_fake_wave: :hots_fenix_happy:'),':takt_fake_wave: :hots_fenix_happy:');
  for(const emoji of accepted) for(let i=0;i<2;i++) {
    const response=await request('/api/emoji/favorites','PUT',{emoji,title:'untrusted',url:'https://evil.example'});
    assert.equal(response.status,200);const item=(await response.json()).favorite;
    assert.equal(item.provider_id,emoji);assert.equal(item.provider,'emoji');assert.equal(item.kind,'emoji');assert.notEqual(item.title,'untrusted');
  }
  assert.deepEqual((await(await request('/api/media/favorites?include=takt')).json()).favorites,[]);
  assert.deepEqual(new Set((await(await request('/api/media/favorites?include=takt&emoji=1')).json()).favorites.map(item=>item.provider_id)),new Set(accepted));
  assert.deepEqual((await(await request('/api/media/favorites?emoji=1','GET',undefined,'other-emoji-owner')).json()).favorites,[]);
  assert.equal((await(await request('/api/export')).json()).emoji_favorites.length,accepted.length);
  for(const emoji of ['text',':hots_unknown_happy:',':hots_fenix_unknown:',':takt_fake_wave:',':takt_panda_unknown:',null,{},[]]) assert.equal((await request('/api/emoji/favorites','PUT',{emoji})).status,400);
  assert.deepEqual(await(await request('/api/emoji/favorites','DELETE',{emoji:'❤️'},'other-emoji-owner')).json(),{ok:true,deleted:false});
  assert.deepEqual(await(await request('/api/emoji/favorites','DELETE',{emoji:'❤️'})).json(),{ok:true,deleted:true});
  assert.deepEqual(await(await request('/api/emoji/favorites','DELETE',{emoji:'❤️'})).json(),{ok:true,deleted:false});
  const pack=await worker.fetch(new Request('https://takt.test/api/packs/hots/stickers-heroes-v2-01.svg'),{});
  assert.equal(pack.status,200);assert.ok((await pack.text()).includes('id="fenix"'));
});

test('built Sites worker returns 404 for unknown browser routes', async () => {
  const response = await worker.fetch(new Request('https://takt.test/unknown'), {});
  assert.equal(response.status, 404);
});

test('Web Push payload encryption and VAPID authorization use valid P-256 material', async () => {
  const receiver = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const receiverPublic = new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const encoded = (bytes) => Buffer.from(bytes).toString('base64url');
  const encrypted = await encryptWebPushPayload({
    p256dh: encoded(receiverPublic),
    auth: encoded(auth),
  }, { title: 'Такт', body: 'Новое сообщение', chat_id: 1 });
  assert.equal(encrypted.length > 16 + 5 + 65 + 16, true);
  assert.equal(new DataView(encrypted.buffer, encrypted.byteOffset + 16, 4).getUint32(0), 4096);
  assert.equal(encrypted[20], 65);
  assert.equal(encrypted[21], 4);

  const vapidKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', vapidKeys.publicKey));
  const privateJwk = await crypto.subtle.exportKey('jwk', vapidKeys.privateKey);
  const authorization = await vapidAuthorization({
    VAPID_PUBLIC_KEY: encoded(publicRaw),
    VAPID_PRIVATE_KEY: privateJwk.d,
    VAPID_SUBJECT: 'mailto:test@example.test',
  }, 'https://push.example.test/subscription/1');
  const match = authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(match);
  const unsigned = match[1] + '.' + match[2];
  const signature = Buffer.from(match[3], 'base64url');
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapidKeys.publicKey, signature, new TextEncoder().encode(unsigned)), true);
  const claims = JSON.parse(Buffer.from(match[2], 'base64url').toString());
  assert.equal(claims.aud, 'https://push.example.test');
});

test('notification rules respect quiet hours and exact mentions', () => {
  const settings = { quiet_enabled: 1, quiet_start: '22:00', quiet_end: '08:00', timezone: 'UTC' };
  assert.equal(isQuietHours(settings, new Date('2026-08-29T23:15:00Z')), true);
  assert.equal(isQuietHours(settings, new Date('2026-08-29T08:00:00Z')), false);
  assert.equal(isQuietHours(settings, new Date('2026-08-29T14:00:00Z')), false);
  assert.equal(isQuietHours({ ...settings, quiet_enabled: 0 }, new Date('2026-08-29T23:15:00Z')), false);
  assert.equal(mentionsUsername('Привет, @meguneri!', 'meguneri'), true);
  assert.equal(mentionsUsername('Привет, @meguneri_team', 'meguneri'), false);
  assert.equal(mentionsUsername('Обычное сообщение', 'meguneri'), false);
});

test('Worker draft acknowledgements identify the exact emitted event for save and clear', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(`CREATE TABLE drafts (user_id INTEGER, chat_id INTEGER, body TEXT, reply_to_id INTEGER, reply_quote TEXT NOT NULL DEFAULT '', updated_at TEXT, PRIMARY KEY(user_id,chat_id));
      CREATE TABLE realtime_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, chat_id INTEGER, kind TEXT, payload TEXT, created_at TEXT);`);
    const db = { prepare(sql) { const statement = sqlite.prepare(sql); return { args: [], bind(...args) { this.args=args; return this; },
      async run() { const result=statement.run(...this.args); return { meta: { last_row_id:Number(result.lastInsertRowid) } }; } }; } };
    const context=vm.createContext({ Date, json:data=>data, isMember:async()=>true, eventPayload:JSON.stringify });
    const emit=workerSource.slice(workerSource.indexOf('async function emitDraftEvent'),workerSource.indexOf('async function emitPresenceEvent'));
    vm.runInContext(emit, context);
    context.api = createMessageActions(context);
    const saved=await context.api.saveDraft({json:async()=>({body:'Черновик'})},db,7,{id:1});
    const cleared=await context.api.deleteDraft(db,7,{id:1});
    assert.ok(cleared.event_cursor>saved.event_cursor);
    assert.equal(JSON.parse(sqlite.prepare('SELECT payload FROM realtime_events WHERE id=?').get(saved.event_cursor).payload).body,'Черновик');
    assert.equal(JSON.parse(sqlite.prepare('SELECT payload FROM realtime_events WHERE id=?').get(cleared.event_cursor).payload).body,'');
    const empty=await context.api.saveDraft({json:async()=>({body:''})},db,7,{id:1});
    assert.ok(empty.event_cursor>cleared.event_cursor);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM drafts').get().n,0);
  } finally { sqlite.close(); }
});

test('Worker preparation status never labels the original as converted and requires access', async()=>{
  let authorized=true, reads=0;
  const { getAttachment } = createAttachmentReads({ json: body => new Response(JSON.stringify(body)) });
  const env={FILES:{get:async()=>{reads++;throw new Error('must not fetch file for status');}},DB:{prepare:()=>({bind(){return this;},first:async()=>authorized?{storage_key:'private',content_type:'video/mp4'}:null})}};
  const request=new Request('https://takt.test/api/attachments/7?playback=compat&playback_status=1');
  assert.deepEqual(await (await getAttachment(request,env,7,{id:1})).json(),{state:'unavailable'});
  const options=new Request('https://takt.test/api/attachments/7?playback_options=1');
  assert.deepEqual((await (await getAttachment(options,env,7,{id:1})).json()).qualities.map(q=>q.id),['original']);
  authorized=false;assert.deepEqual(await (await getAttachment(request,env,7,{id:1})).json(),{error:'Файл не найден'});
  assert.equal(reads,0);
});

test('published Worker dispatches HEAD for previews without streaming the file or adding an error body', async () => {
  const database = new MemoryD1();
  const prepare = database.prepare.bind(database);
  database.prepare = sql => {
    if (!sql.includes('SELECT a.* FROM attachments a WHERE')) return prepare(sql);
    return {
      bind(id) {
        return { first: async () => id === 7 ? { storage_key: 'file', content_type: 'image/png' } : null };
      },
    };
  };
  const checks = [];
  const env = { DB: database, FILES: {
    async head(key) { checks.push(key); return key.endsWith('-display') ? { size: 19 } : null; },
    async get() { assert.fail('HEAD requests must use metadata only'); },
  } };
  const probe = variant => worker.fetch(new Request('https://takt.test/api/attachments/7?preview=' + variant, {
    method: 'HEAD',
    headers: { 'oai-authenticated-user-id': 'preview-probe', 'oai-authenticated-user-email': 'probe@example.test' },
  }), env);
  const available = await probe('display');
  assert.equal(available.status, 200);
  assert.equal(available.headers.get('content-length'), '19');
  assert.equal(await available.text(), '');
  const pending = await probe('thumb');
  assert.equal(pending.status, 503);
  assert.equal(await pending.text(), '');
  assert.deepEqual(checks, ['file.preview-display', 'file.preview-thumb']);
});
