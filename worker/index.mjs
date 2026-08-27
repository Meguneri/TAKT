const page = __PAGE_JSON__;
const pageHeaders = __HEADERS_JSON__;
const stylesheet = __STYLESHEET_JSON__;
const clientScript = __CLIENT_SCRIPT_JSON__;

const schema = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, avatar TEXT NOT NULL, password_hash TEXT, platform_user_id TEXT UNIQUE, bio TEXT NOT NULL DEFAULT '', last_seen TEXT, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS chats (id INTEGER PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')), avatar TEXT NOT NULL, accent TEXT NOT NULL DEFAULT 'blue', muted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS chat_members (chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', joined_at TEXT, PRIMARY KEY (chat_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS attachments (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, uploader_id INTEGER NOT NULL REFERENCES users(id), storage_key TEXT NOT NULL UNIQUE, original_name TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('file', 'voice')), created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, sender_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice', 'system')), reply_to_id INTEGER REFERENCES messages(id), attachment_id INTEGER REFERENCES attachments(id), created_at TEXT NOT NULL, read_at TEXT, edited_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS inbox_items (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'reply', status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'later', 'done')), remind_at TEXT, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_inbox_user_status ON inbox_items(user_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_users_search ON users(username, display_name)`,
  `CREATE INDEX IF NOT EXISTS idx_attachments_chat ON attachments(chat_id, created_at)`,
];

const migrations = [
  `ALTER TABLE users ADD COLUMN password_hash TEXT`,
  `ALTER TABLE users ADD COLUMN platform_user_id TEXT`,
  `ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN last_seen TEXT`,
  `ALTER TABLE chat_members ADD COLUMN joined_at TEXT`,
  `ALTER TABLE messages ADD COLUMN attachment_id INTEGER REFERENCES attachments(id)`,
  `ALTER TABLE messages ADD COLUMN read_at TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_platform ON users(platform_user_id) WHERE platform_user_id IS NOT NULL`,
];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

const avatarFor = (name) => name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join('') || 'Т';
const normalizeUsername = (value) => String(value || '').trim().toLowerCase().replace(/^@/, '');
const validUsername = (value) => /^[\p{L}\p{N}_]{3,32}$/u.test(value);
const NEXT_SESSION_REMINDER_PREFIX = 'next-session:';
const TEST_COMPANION_PLATFORM_ID = 'takt:test-companion';
const TEST_COMPANION_USERNAME = 'takt_test_companion';
const TEST_COMPANION_NAME = 'Мира · тест';
const TEST_COMPANION_GREETING = 'Привет! Я Мира, тестовый собеседник Такта. Напиши мне — я прочитаю сообщение и сразу отвечу.';

const normalizeReminder = (value) => {
  const raw = String(value || '').trim();
  if (raw.startsWith(NEXT_SESSION_REMINDER_PREFIX)) return raw.slice(0, 100);
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

async function ensureDatabase(db) {
  await db.batch(schema.map((statement) => db.prepare(statement)));
  for (const statement of migrations) {
    try { await db.prepare(statement).run(); }
    catch (error) {
      if (!String(error?.message || error).toLowerCase().includes('duplicate column')) throw error;
    }
  }
}

function identityFrom(request) {
  const platformId = request.headers.get('oai-authenticated-user-id');
  const email = request.headers.get('oai-authenticated-user-email') || '';
  let fullName = request.headers.get('oai-authenticated-user-full-name') || '';
  const encoding = request.headers.get('oai-authenticated-user-full-name-encoding') || '';
  if (fullName && encoding.toLowerCase().includes('percent')) {
    try { fullName = decodeURIComponent(fullName); } catch { /* keep the source value */ }
  }
  if (!platformId) return null;
  return { platformId, email, fullName: fullName.trim() || email.split('@')[0] || 'Пользователь Такта' };
}

async function currentUser(request, db) {
  const identity = identityFrom(request);
  if (!identity) return null;
  let user = await db.prepare('SELECT id, username, display_name, avatar FROM users WHERE platform_user_id = ?').bind(identity.platformId).first();
  if (user) {
    await db.prepare('UPDATE users SET display_name = ?, avatar = ?, last_seen = ? WHERE id = ?').bind(identity.fullName, avatarFor(identity.fullName), new Date().toISOString(), user.id).run();
    return { ...user, display_name: identity.fullName, avatar: avatarFor(identity.fullName) };
  }
  const emailBase = identity.email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'user';
  const suffix = identity.platformId.replace(/[^a-zA-Z0-9]/g, '').slice(-7).toLowerCase();
  let username = emailBase;
  const collision = await db.prepare('SELECT 1 AS ok FROM users WHERE username = ?').bind(username).first();
  if (collision) username = `${emailBase}_${suffix || crypto.randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();
  const result = await db.prepare('INSERT INTO users (username, display_name, avatar, platform_user_id, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(username, identity.fullName, avatarFor(identity.fullName), identity.platformId, now, now).run();
  return { id: result.meta.last_row_id, username, display_name: identity.fullName, avatar: avatarFor(identity.fullName) };
}

async function requireUser(request, db) {
  const user = await currentUser(request, db);
  return user || json({ error: 'Войдите, чтобы открыть Такт', code: 'AUTH_REQUIRED', hosted_auth: true }, 401);
}

async function chatForUser(db, row, userId) {
  const result = { ...row, test_companion: false };
  if (result.kind === 'direct') {
    const other = await db.prepare('SELECT u.display_name, u.avatar, u.platform_user_id FROM users u JOIN chat_members cm ON cm.user_id = u.id WHERE cm.chat_id = ? AND u.id != ? LIMIT 1').bind(result.id, userId).first();
    if (other) {
      result.title = other.display_name;
      result.avatar = other.avatar;
      result.test_companion = other.platform_user_id === TEST_COMPANION_PLATFORM_ID;
    }
  }
  return result;
}

const messageSql = (where) => `
  SELECT m.*, u.display_name, u.avatar, a.original_name, a.content_type,
         a.size AS attachment_size, a.kind AS attachment_kind
  FROM messages m JOIN users u ON u.id = m.sender_id
  LEFT JOIN attachments a ON a.id = m.attachment_id WHERE ${where}`;

const messageJson = (row, userId) => ({
  id: row.id,
  chat_id: row.chat_id,
  body: row.body,
  kind: row.kind,
  reply_to_id: row.reply_to_id,
  created_at: row.created_at,
  read_at: row.read_at,
  mine: row.sender_id === userId,
  sender: row.display_name,
  avatar: row.avatar,
  attachment: row.attachment_id ? {
    id: row.attachment_id,
    name: row.original_name,
    content_type: row.content_type,
    size: row.attachment_size,
    kind: row.attachment_kind,
    url: `/api/attachments/${row.attachment_id}`,
  } : null,
});

async function isMember(db, chatId, userId) {
  return Boolean(await db.prepare('SELECT 1 AS ok FROM chat_members WHERE chat_id = ? AND user_id = ?').bind(chatId, userId).first());
}

async function notifyMembers(db, chatId, messageId, senderId, createdAt) {
  await db.prepare(`
    INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at)
    SELECT user_id, ?, ?, 'reply', 'active', ? FROM chat_members WHERE chat_id = ? AND user_id != ?
  `).bind(chatId, messageId, createdAt, chatId, senderId).run();
}

async function ensureTestCompanion(db, user) {
  let companion = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(TEST_COMPANION_PLATFORM_ID).first();
  if (!companion) {
    const now = new Date().toISOString();
    await db.prepare(`
      INSERT OR IGNORE INTO users
        (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
      VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
    `).bind(TEST_COMPANION_USERNAME, TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now).run();
    companion = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(TEST_COMPANION_PLATFORM_ID).first();
    if (!companion) {
      await db.prepare(`
        INSERT INTO users
          (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
        VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
      `).bind(`${TEST_COMPANION_USERNAME}_${crypto.randomUUID().slice(0, 6)}`, TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now).run();
      companion = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(TEST_COMPANION_PLATFORM_ID).first();
    }
  }
  const existing = await db.prepare(`
    SELECT c.id FROM chats c
    JOIN chat_members viewer ON viewer.chat_id = c.id AND viewer.user_id = ?
    JOIN chat_members bot ON bot.chat_id = c.id AND bot.user_id = ?
    WHERE c.kind = 'direct'
      AND (SELECT COUNT(*) FROM chat_members WHERE chat_id = c.id) = 2
    LIMIT 1
  `).bind(user.id, companion.id).first();
  if (existing) return existing.id;

  const now = new Date().toISOString();
  const chat = await db.prepare("INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES ('Личный диалог', 'direct', 'М', 'mint', ?)").bind(now).run();
  const chatId = chat.meta.last_row_id;
  await db.batch([
    db.prepare("INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(chatId, user.id, now),
    db.prepare("INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(chatId, companion.id, now),
  ]);
  const greeting = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, created_at) VALUES (?, ?, ?, 'text', ?)")
    .bind(chatId, companion.id, TEST_COMPANION_GREETING, now).run();
  await db.prepare("INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, 'reply', 'active', ?)")
    .bind(user.id, chatId, greeting.meta.last_row_id, now).run();
  return chatId;
}

async function respondAsTestCompanion(db, chatId, senderId, messageId, body) {
  const companion = await db.prepare(`
    SELECT u.id FROM users u JOIN chat_members cm ON cm.user_id = u.id
    WHERE cm.chat_id = ? AND u.platform_user_id = ? LIMIT 1
  `).bind(chatId, TEST_COMPANION_PLATFORM_ID).first();
  if (!companion || companion.id === senderId) return false;
  const readAt = new Date().toISOString();
  await db.prepare('UPDATE messages SET read_at = ? WHERE id = ?').bind(readAt, messageId).run();
  const replyBody = String(body).includes('?')
    ? 'Прочитала вопрос. Сообщение дошло — отвечаю сразу, чтобы проверить диалог.'
    : 'Прочитала. Сообщение дошло — отвечаю сразу, чтобы проверить диалог.';
  const reply = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
    .bind(chatId, companion.id, replyBody, messageId, readAt).run();
  await notifyMembers(db, chatId, reply.meta.last_row_id, companion.id, readAt);
  return true;
}

async function reactivateDueInbox(db, userId) {
  return db.prepare(`
    UPDATE inbox_items SET status = 'active', remind_at = NULL
    WHERE user_id = ? AND status = 'later' AND remind_at IS NOT NULL
      AND remind_at NOT LIKE ? AND remind_at <= ?
  `).bind(userId, `${NEXT_SESSION_REMINDER_PREFIX}%`, new Date().toISOString()).run();
}

async function reactivateNextSessionInbox(db, userId) {
  return db.prepare(`
    UPDATE inbox_items SET status = 'active', remind_at = NULL
    WHERE user_id = ? AND status = 'later' AND remind_at LIKE ?
  `).bind(userId, `${NEXT_SESSION_REMINDER_PREFIX}%`).run();
}

async function state(db, user) {
  await ensureTestCompanion(db, user);
  await reactivateDueInbox(db, user.id);
  const chats = await db.prepare(`
    SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted,
           m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
           COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = ? AND i.status = 'active'), 0) AS attention_count
    FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
    LEFT JOIN messages m ON m.id = (SELECT id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1)
    ORDER BY COALESCE(m.created_at, c.created_at) DESC, c.id DESC
  `).bind(user.id, user.id).all();
  const inbox = await db.prepare(`
    SELECT i.id, i.chat_id, i.kind, i.status, i.remind_at, i.note,
           c.title, c.avatar, c.accent, m.body, m.created_at
    FROM inbox_items i JOIN chats c ON c.id = i.chat_id LEFT JOIN messages m ON m.id = i.message_id
    WHERE i.user_id = ? AND i.status IN ('active', 'later')
    ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
  `).bind(user.id).all();
  const chatItems = await Promise.all(chats.results.map((row) => chatForUser(db, row, user.id)));
  const inboxItems = await Promise.all(inbox.results.map(async (row) => {
    const sourceChat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    const chat = await chatForUser(db, sourceChat, user.id);
    return { ...row, title: chat.title, avatar: chat.avatar };
  }));
  return json({ current_user: user, chats: chatItems, inbox: inboxItems });
}

async function messages(db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const rawChat = await db.prepare('SELECT id, title, kind, avatar, accent, muted FROM chats WHERE id = ?').bind(chatId).first();
  const rows = await db.prepare(`${messageSql('m.chat_id = ?')} ORDER BY m.created_at, m.id LIMIT 500`).bind(chatId).all();
  return json({ chat: await chatForUser(db, rawChat, user.id), messages: rows.results.map((row) => messageJson(row, user.id)) });
}

async function sendMessage(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '').trim();
  if (!body) return json({ error: 'Сообщение не может быть пустым' }, 400);
  if (body.length > 4000) return json({ error: 'Сообщение длиннее 4000 символов' }, 400);
  const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
  if (replyToId !== null) {
    const reply = await db.prepare('SELECT chat_id FROM messages WHERE id = ?').bind(replyToId).first();
    if (!reply || reply.chat_id !== chatId) return json({ error: 'Исходное сообщение не найдено в этом чате' }, 400);
  }
  const createdAt = new Date().toISOString();
  const result = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
    .bind(chatId, user.id, body, replyToId, createdAt).run();
  if (!await respondAsTestCompanion(db, chatId, user.id, result.meta.last_row_id, body)) {
    await notifyMembers(db, chatId, result.meta.last_row_id, user.id, createdAt);
  }
  const row = await db.prepare(messageSql('m.id = ?')).bind(result.meta.last_row_id).first();
  return json({ message: messageJson(row, user.id) }, 201);
}

async function users(db, query, user) {
  const cleaned = query.trim();
  if (!cleaned) return json({ users: [] });
  const rows = await db.prepare(`
    SELECT id, username, display_name, avatar FROM users
    WHERE id != ? AND platform_user_id IS NOT NULL
      AND (lower(username) LIKE lower(?) OR lower(display_name) LIKE lower(?))
    ORDER BY display_name LIMIT 12
  `).bind(user.id, `%${cleaned}%`, `%${cleaned}%`).all();
  return json({ users: rows.results });
}

async function createChat(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const kind = String(payload.kind || 'direct');
  const raw = Array.isArray(payload.usernames) ? payload.usernames : String(payload.usernames || '').split(',');
  const usernames = [...new Set(raw.map(normalizeUsername).filter(Boolean))].sort();
  if (!['direct', 'group'].includes(kind)) return json({ error: 'Неизвестный тип чата' }, 400);
  if ((kind === 'direct' && usernames.length !== 1) || (kind === 'group' && !usernames.length)) return json({ error: 'Выберите участников чата' }, 400);
  const placeholders = usernames.map(() => '?').join(',');
  const found = await db.prepare(`SELECT id, username, display_name, avatar FROM users WHERE platform_user_id IS NOT NULL AND username IN (${placeholders})`).bind(...usernames).all();
  if (found.results.length !== usernames.length) return json({ error: 'Один или несколько пользователей не найдены' }, 404);
  if (kind === 'direct') {
    const other = found.results[0];
    const existing = await db.prepare(`
      SELECT cm.chat_id FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
      WHERE c.kind = 'direct' AND cm.user_id IN (?, ?)
      GROUP BY cm.chat_id HAVING COUNT(*) = 2 AND COUNT(DISTINCT cm.user_id) = 2 LIMIT 1
    `).bind(user.id, other.id).first();
    if (existing) {
      const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(existing.chat_id).first();
      return json({ chat: await chatForUser(db, chat, user.id), existing: true });
    }
  }
  const title = kind === 'direct' ? 'Личный диалог' : String(payload.title || '').trim();
  if (kind === 'group' && (title.length < 2 || title.length > 80)) return json({ error: 'Название группы: от 2 до 80 символов' }, 400);
  const now = new Date().toISOString();
  const insert = await db.prepare("INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES (?, ?, ?, 'blue', ?)")
    .bind(title, kind, kind === 'direct' ? found.results[0].avatar : avatarFor(title), now).run();
  const chatId = insert.meta.last_row_id;
  const memberIds = [user.id, ...found.results.map((item) => item.id)];
  await db.batch(memberIds.map((memberId) => db.prepare('INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').bind(chatId, memberId, memberId === user.id ? 'admin' : 'member', now)));
  const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(chatId).first();
  return json({ chat: await chatForUser(db, chat, user.id), existing: false }, 201);
}

async function uploadAttachment(request, env, chatId, user) {
  if (!env.FILES) return json({ error: 'Хранилище файлов не подключено' }, 503);
  if (!await isMember(env.DB, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File) || !file.name) return json({ error: 'Выберите файл' }, 400);
  if (file.size > 16 * 1024 * 1024) return json({ error: 'Файл больше 16 МБ' }, 413);
  const allowed = /^(image\/(jpeg|png|webp|gif)|audio\/(mpeg|mp4|ogg|wav|webm)|video\/(mp4|webm)|application\/(pdf|zip)|text\/plain)$/i;
  if (!allowed.test(file.type)) return json({ error: 'Этот формат файла не поддерживается' }, 415);
  const extension = file.name.match(/\.[a-z0-9]{1,10}$/i)?.[0]?.toLowerCase() || '';
  const key = `${crypto.randomUUID().replaceAll('-', '')}${extension}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  const kind = form.get('kind') === 'voice' || file.type.startsWith('audio/') ? 'voice' : 'file';
  const now = new Date().toISOString();
  const attachment = await env.DB.prepare('INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(chatId, user.id, key, file.name.slice(0, 240), file.type, file.size, kind, now).run();
  const message = await env.DB.prepare('INSERT INTO messages (chat_id, sender_id, body, kind, attachment_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(chatId, user.id, kind === 'voice' ? 'Голосовое сообщение' : file.name.slice(0, 240), kind === 'voice' ? 'voice' : 'text', attachment.meta.last_row_id, now).run();
  if (!await respondAsTestCompanion(env.DB, chatId, user.id, message.meta.last_row_id, 'вложение')) {
    await notifyMembers(env.DB, chatId, message.meta.last_row_id, user.id, now);
  }
  const row = await env.DB.prepare(messageSql('m.id = ?')).bind(message.meta.last_row_id).first();
  return json({ message: messageJson(row, user.id) }, 201);
}

async function getAttachment(env, attachmentId, user) {
  if (!env.FILES) return json({ error: 'Хранилище файлов не подключено' }, 503);
  const row = await env.DB.prepare(`
    SELECT a.* FROM attachments a JOIN chat_members cm ON cm.chat_id = a.chat_id
    WHERE a.id = ? AND cm.user_id = ?
  `).bind(attachmentId, user.id).first();
  if (!row) return json({ error: 'Файл не найден' }, 404);
  const object = await env.FILES.get(row.storage_key);
  if (!object) return json({ error: 'Файл недоступен' }, 404);
  const headers = new Headers({
    'content-type': row.content_type,
    'content-length': String(row.size),
    'cache-control': 'private, max-age=3600',
    'content-disposition': `${row.kind === 'file' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
  });
  return new Response(object.body, { headers });
}

async function updateInbox(request, db, itemId, user) {
  const payload = await request.json().catch(() => ({}));
  if (!['active', 'later', 'done'].includes(payload.status)) return json({ error: 'Неизвестный статус' }, 400);
  const remindAt = payload.status === 'later' ? normalizeReminder(payload.remind_at) : null;
  if (payload.status === 'later' && !remindAt) return json({ error: 'Выберите корректное время напоминания' }, 400);
  const result = await db.prepare('UPDATE inbox_items SET status = ?, note = ?, remind_at = ? WHERE id = ? AND user_id = ?')
    .bind(payload.status, String(payload.note || '').trim().slice(0, 500), remindAt, itemId, user.id).run();
  if (!result.meta.changes) return json({ error: 'Элемент входящих не найден' }, 404);
  return json({ ok: true, id: itemId, status: payload.status, remind_at: remindAt });
}

async function search(db, query, user) {
  const cleaned = query.trim();
  if (cleaned.length < 2) return json({ query: cleaned, results: [] });
  const tokens = cleaned.replaceAll('?', '').split(/\s+/).filter((token) => token.length > 2).slice(0, 4);
  const needle = tokens.at(-1) || cleaned;
  const rows = await db.prepare(`${messageSql('m.chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = ?) AND lower(m.body) LIKE lower(?)')} ORDER BY m.created_at DESC, m.id DESC LIMIT 30`)
    .bind(user.id, `%${needle}%`).all();
  const results = await Promise.all(rows.results.map(async (row) => {
    const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    return { ...messageJson(row, user.id), chat_title: (await chatForUser(db, chat, user.id)).title };
  }));
  return json({ query: cleaned, results });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/assets/messenger.css') return new Response(stylesheet, { headers: {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/messenger.js') return new Response(clientScript, { headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname.startsWith('/assets/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) return json({ error: 'Хранилище не подключено' }, 503);
      await ensureDatabase(env.DB);
      if (request.method === 'GET' && url.pathname === '/api/session') {
        const user = await currentUser(request, env.DB);
        if (user) await reactivateNextSessionInbox(env.DB, user.id);
        return user ? json({ authenticated: true, hosted_auth: true, demo_available: false, csrf_token: '', user }) : json({ authenticated: false, hosted_auth: true, demo_available: false });
      }
      if (url.pathname.startsWith('/api/auth/')) return json({ error: 'На опубликованном сайте вход выполняется через аккаунт площадки' }, 400);
      const userOrResponse = await requireUser(request, env.DB);
      if (userOrResponse instanceof Response) return userOrResponse;
      const user = userOrResponse;
      if (request.method === 'GET' && url.pathname === '/api/state') return state(env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/users') return users(env.DB, url.searchParams.get('q') || '', user);
      if (request.method === 'POST' && url.pathname === '/api/chats') return createChat(request, env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/search') return search(env.DB, url.searchParams.get('q') || '', user);
      const chatMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/messages$/);
      if (chatMatch && request.method === 'GET') return messages(env.DB, Number(chatMatch[1]), user);
      if (chatMatch && request.method === 'POST') return sendMessage(request, env.DB, Number(chatMatch[1]), user);
      const uploadMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/attachments$/);
      if (uploadMatch && request.method === 'POST') return uploadAttachment(request, env, Number(uploadMatch[1]), user);
      const attachmentMatch = url.pathname.match(/^\/api\/attachments\/(\d+)$/);
      if (attachmentMatch && request.method === 'GET') return getAttachment(env, Number(attachmentMatch[1]), user);
      const inboxMatch = url.pathname.match(/^\/api\/inbox\/(\d+)$/);
      if (inboxMatch && request.method === 'PATCH') return updateInbox(request, env.DB, Number(inboxMatch[1]), user);
      return json({ error: 'Маршрут не найден' }, 404);
    }
    if (url.pathname !== '/' && url.pathname !== '/messenger') return new Response('Not found', { status: 404 });
    return new Response(page, { headers: pageHeaders });
  }
};
