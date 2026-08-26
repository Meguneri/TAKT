const page = __PAGE_JSON__;
const pageHeaders = __HEADERS_JSON__;

const schema = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, avatar TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS chats (id INTEGER PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')), avatar TEXT NOT NULL, accent TEXT NOT NULL DEFAULT 'blue', muted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS chat_members (chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', PRIMARY KEY (chat_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, sender_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'voice', 'system')), reply_to_id INTEGER REFERENCES messages(id), created_at TEXT NOT NULL, edited_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS inbox_items (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'reply', status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'later', 'done')), remind_at TEXT, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_chat_created ON messages(chat_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_inbox_user_status ON inbox_items(user_id, status)`,
];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

const messageJson = (row) => ({
  id: row.id,
  chat_id: row.chat_id,
  body: row.body,
  kind: row.kind,
  reply_to_id: row.reply_to_id,
  created_at: row.created_at,
  mine: row.sender_id === 1,
  sender: row.display_name,
  avatar: row.avatar,
});

async function ensureDatabase(db) {
  await db.batch(schema.map((statement) => db.prepare(statement)));
  const existing = await db.prepare('SELECT id FROM users LIMIT 1').first();
  if (existing) return;
  const now = new Date().toISOString();
  const statements = [
    db.prepare('INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?)').bind(1, 'alexey', 'Алексей Соколов', 'АС', now),
    db.prepare('INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?)').bind(2, 'anton', 'Антон', 'А', now),
    db.prepare('INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?)').bind(3, 'mama', 'Мама', 'М', now),
    db.prepare('INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?)').bind(4, 'sergey', 'Сергей', 'С', now),
    db.prepare('INSERT INTO users (id, username, display_name, avatar, created_at) VALUES (?, ?, ?, ?, ?)').bind(5, 'andrey', 'Андрей', 'А', now),
    db.prepare('INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(1, 'Антон', 'direct', 'А', 'blue', now),
    db.prepare('INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(2, 'Семья', 'group', 'С', 'peach', now),
    db.prepare('INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(3, 'Рабочая группа', 'group', 'РГ', 'lilac', now),
    db.prepare('INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(4, 'Дизайн‑проект', 'group', 'ДП', 'mint', now),
    db.prepare('INSERT INTO chats (id, title, kind, avatar, accent, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(5, 'Маркетинг', 'group', 'М', 'blue', now),
  ];
  [[1,1],[1,2],[2,1],[2,3],[3,1],[3,2],[3,4],[4,1],[4,5],[5,1],[5,4]].forEach(([chatId, userId]) => {
    statements.push(db.prepare('INSERT INTO chat_members (chat_id, user_id, role) VALUES (?, ?, ?)').bind(chatId, userId, userId === 4 && chatId === 3 ? 'admin' : 'member'));
  });
  [
    [1, 1, 2, 'Доброе утро! Я сверил цифры по августу. Сможешь сегодня прислать итоговую таблицу?', 'text', null],
    [2, 1, 1, 'Да, отправлю после финальной сверки.', 'text', 1],
    [3, 1, 2, 'Проверь, пожалуйста, ещё вкладку с расходами. Если всё сходится, отправь финальную версию до пяти.', 'voice', null],
    [4, 2, 3, 'Окей, тогда собираемся завтра в 19:00.', 'text', null],
    [5, 3, 4, 'Встречу перенесли на четверг, 16:30. Финальный макет лежит в файлах.', 'text', null],
    [6, 4, 5, 'Согласен с правками. Обновлю макет после обеда.', 'text', null],
    [7, 5, 4, 'План встречи готов, приглашения отправлены.', 'text', null],
  ].forEach(([id, chatId, senderId, body, kind, replyTo]) => {
    statements.push(db.prepare('INSERT INTO messages (id, chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, chatId, senderId, body, kind, replyTo, now));
  });
  [[1,1,1,1,'reply'],[2,1,3,5,'summary'],[3,1,2,4,'call'],[4,1,4,6,'later']].forEach(([id,userId,chatId,messageId,kind]) => {
    statements.push(db.prepare("INSERT INTO inbox_items (id, user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)").bind(id, userId, chatId, messageId, kind, now));
  });
  await db.batch(statements);
}

async function state(db) {
  const user = await db.prepare('SELECT id, username, display_name, avatar FROM users WHERE id = 1').first();
  const chats = await db.prepare(`
    SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted,
           m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
           COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = 1 AND i.status = 'active'), 0) AS attention_count
    FROM chats c
    JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = 1
    LEFT JOIN messages m ON m.id = (SELECT id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1)
    ORDER BY COALESCE(m.created_at, c.created_at) DESC, c.id
  `).all();
  const inbox = await db.prepare(`
    SELECT i.id, i.chat_id, i.kind, i.status, i.remind_at, i.note,
           c.title, c.avatar, c.accent, m.body, m.created_at
    FROM inbox_items i
    JOIN chats c ON c.id = i.chat_id
    LEFT JOIN messages m ON m.id = i.message_id
    WHERE i.user_id = 1 AND i.status = 'active'
    ORDER BY i.created_at DESC, i.id DESC
  `).all();
  return json({ current_user: user, chats: chats.results, inbox: inbox.results });
}

async function messages(db, chatId) {
  const chat = await db.prepare('SELECT c.* FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = 1 WHERE c.id = ?').bind(chatId).first();
  if (!chat) return json({ error: 'Диалог не найден' }, 404);
  const rows = await db.prepare(`SELECT m.*, u.display_name, u.avatar FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.chat_id = ? ORDER BY m.created_at, m.id LIMIT 300`).bind(chatId).all();
  return json({ chat, messages: rows.results.map(messageJson) });
}

async function sendMessage(request, db, chatId) {
  const member = await db.prepare('SELECT 1 AS ok FROM chat_members WHERE chat_id = ? AND user_id = 1').bind(chatId).first();
  if (!member) return json({ error: 'Диалог не найден' }, 404);
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '').trim();
  if (!body) return json({ error: 'Сообщение не может быть пустым' }, 400);
  if (body.length > 4000) return json({ error: 'Сообщение длиннее 4000 символов' }, 400);
  const createdAt = new Date().toISOString();
  const result = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, 1, ?, 'text', ?, ?)").bind(chatId, body, Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null, createdAt).run();
  const row = await db.prepare('SELECT m.*, u.display_name, u.avatar FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?').bind(result.meta.last_row_id).first();
  return json({ message: messageJson(row) }, 201);
}

async function updateInbox(request, db, itemId) {
  const payload = await request.json().catch(() => ({}));
  if (!['active', 'later', 'done'].includes(payload.status)) return json({ error: 'Неизвестный статус' }, 400);
  const note = String(payload.note || '').trim().slice(0, 500);
  const remindAt = String(payload.remind_at || '').trim().slice(0, 100) || null;
  const result = await db.prepare('UPDATE inbox_items SET status = ?, note = ?, remind_at = ? WHERE id = ? AND user_id = 1').bind(payload.status, note, remindAt, itemId).run();
  if (!result.meta.changes) return json({ error: 'Элемент входящих не найден' }, 404);
  return json({ ok: true, id: itemId, status: payload.status });
}

async function search(db, query) {
  const cleaned = query.trim();
  if (cleaned.length < 2) return json({ query: cleaned, results: [] });
  const tokens = cleaned.replaceAll('?', '').split(/\s+/).filter((token) => token.length > 2).slice(0, 4);
  const needle = tokens.at(-1) || cleaned;
  const rows = await db.prepare(`
    SELECT m.*, u.display_name, u.avatar, c.title AS chat_title
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    JOIN chats c ON c.id = m.chat_id
    JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = 1
    WHERE lower(m.body) LIKE lower(?)
    ORDER BY m.created_at DESC, m.id DESC LIMIT 20
  `).bind(`%${needle}%`).all();
  return json({ query: cleaned, results: rows.results.map((row) => ({ ...messageJson(row), chat_title: row.chat_title })) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/assets/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }
    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) return json({ error: 'Хранилище не подключено' }, 503);
      await ensureDatabase(env.DB);
      if (request.method === 'GET' && url.pathname === '/api/state') return state(env.DB);
      if (request.method === 'GET' && url.pathname === '/api/search') return search(env.DB, url.searchParams.get('q') || '');
      const chatMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/messages$/);
      if (chatMatch && request.method === 'GET') return messages(env.DB, Number(chatMatch[1]));
      if (chatMatch && request.method === 'POST') return sendMessage(request, env.DB, Number(chatMatch[1]));
      const inboxMatch = url.pathname.match(/^\/api\/inbox\/(\d+)$/);
      if (inboxMatch && request.method === 'PATCH') return updateInbox(request, env.DB, Number(inboxMatch[1]));
      return json({ error: 'Маршрут не найден' }, 404);
    }
    if (url.pathname !== '/' && url.pathname !== '/messenger') return new Response('Not found', { status: 404 });
    return new Response(page, { headers: pageHeaders });
  }
};
