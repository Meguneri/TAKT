const page = __PAGE_JSON__;
const pageHeaders = __HEADERS_JSON__;
const stylesheet = __STYLESHEET_JSON__;
const clientScript = __CLIENT_SCRIPT_JSON__;
const favicon = __FAVICON_JSON__;
const manifest = __MANIFEST_JSON__;
const appIcon180 = __APP_ICON_180_JSON__;
const appIcon192 = __APP_ICON_192_JSON__;
const appIcon512 = __APP_ICON_512_JSON__;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

const png = (base64) => new Response(Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)), {
  headers: {
    'content-type': 'image/png',
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  }
});

const avatarFor = (name) => name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join('') || 'Т';
const normalizeUsername = (value) => String(value || '').trim().toLowerCase().replace(/^@/, '');
const validUsername = (value) => /^[\p{L}\p{N}_]{3,32}$/u.test(value);
const NEXT_SESSION_REMINDER_PREFIX = 'next-session:';
const TEST_COMPANION_PLATFORM_ID = 'takt:test-companion';
const TEST_COMPANION_USERNAME = 'takt_test_companion';
const TEST_COMPANION_NAME = 'Мира · тест';
const TEST_COMPANION_GREETING = 'Привет! Я Мира, тестовый собеседник Такта. Напиши мне — я прочитаю сообщение и сразу отвечу.';
const ALLOWED_REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);
const PROVIDER_MEDIA_PREFIX = '__TAKT_GIPHY__:1:';
const PROVIDER_MEDIA_V2_PREFIX = '__TAKT_GIPHY__:2:';

const validGiphyUrl = (value) => {
  const mediaUrl = String(value || '').trim();
  if (!mediaUrl || mediaUrl.length > 3000) return null;
  let parsed;
  try { parsed = new URL(mediaUrl); } catch { return null; }
  const hostname = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || !(hostname === 'giphy.com' || hostname.endsWith('.giphy.com'))) return null;
  return mediaUrl;
};

const providerMediaFromBody = (body) => {
  const value = String(body || '');
  let kind;
  let providerId;
  let mediaUrl;
  let previewUrl = null;
  let title = '';
  let width = null;
  let height = null;
  if (value.startsWith(PROVIDER_MEDIA_V2_PREFIX)) {
    let payload;
    try { payload = JSON.parse(value.slice(PROVIDER_MEDIA_V2_PREFIX.length)); } catch { return null; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    kind = String(payload.kind || '');
    providerId = String(payload.provider_id || '');
    mediaUrl = String(payload.url || '');
    previewUrl = validGiphyUrl(payload.preview_url);
    if (payload.preview_url && !previewUrl) return null;
    title = String(payload.title || '').trim().slice(0, 160);
    const normalizeDimension = (input) => {
      if (input === null || input === undefined || input === '') return null;
      const number = Number(input);
      return Number.isInteger(number) && number >= 1 && number <= 8192 ? number : NaN;
    };
    width = normalizeDimension(payload.width);
    height = normalizeDimension(payload.height);
    if (Number.isNaN(width) || Number.isNaN(height)) return null;
  } else if (value.startsWith(PROVIDER_MEDIA_PREFIX)) {
    const remainder = value.slice(PROVIDER_MEDIA_PREFIX.length);
    const firstSeparator = remainder.indexOf(':');
    const secondSeparator = remainder.indexOf(':', firstSeparator + 1);
    if (firstSeparator < 1 || secondSeparator < 2) return null;
    kind = remainder.slice(0, firstSeparator);
    providerId = remainder.slice(firstSeparator + 1, secondSeparator);
    mediaUrl = remainder.slice(secondSeparator + 1);
  } else return null;
  if (!['gif', 'sticker'].includes(kind) || !/^[A-Za-z0-9_-]{1,80}$/.test(providerId)) return null;
  const validatedUrl = validGiphyUrl(mediaUrl);
  return validatedUrl ? {
    provider: 'giphy', provider_id: providerId, kind, url: validatedUrl,
    preview_url: previewUrl || validatedUrl, title, width, height,
  } : null;
};

const providerMediaBody = (kind, providerId, mediaUrl, previewUrl = null, title = '', width = null, height = null) => {
  const body = `${PROVIDER_MEDIA_V2_PREFIX}${JSON.stringify({
    kind, provider_id: providerId, url: mediaUrl, preview_url: previewUrl || mediaUrl,
    title: String(title || '').trim().slice(0, 160), width, height,
  })}`;
  return providerMediaFromBody(body) ? body : null;
};

const normalizeReminder = (value) => {
  const raw = String(value || '').trim();
  if (raw.startsWith(NEXT_SESSION_REMINDER_PREFIX)) return raw.slice(0, 100);
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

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
    const avatar = avatarFor(identity.fullName);
    if (user.display_name !== identity.fullName || user.avatar !== avatar) {
      await db.prepare('UPDATE users SET display_name = ?, avatar = ? WHERE id = ?').bind(identity.fullName, avatar, user.id).run();
    }
    return { ...user, display_name: identity.fullName, avatar };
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
  if (!user) return json({ error: 'Войдите, чтобы открыть Такт', code: 'AUTH_REQUIRED', hosted_auth: true }, 401);
  const deviceId = String(request.headers.get('x-takt-device-id') || '');
  if (deviceId) {
    const session = await db.prepare('SELECT revoked_at FROM app_sessions WHERE id = ? AND user_id = ?').bind(deviceId, user.id).first();
    if (session?.revoked_at) return json({ error: 'Этот сеанс завершён', code: 'SESSION_REVOKED', hosted_auth: true }, 401);
    await touchSession(request, db, user);
  }
  return user;
}

const validDeviceId = (value) => /^[a-zA-Z0-9_-]{16,80}$/.test(value);

async function touchSession(request, db, user, renew = false) {
  const id = String(request.headers.get('x-takt-device-id') || '');
  if (!validDeviceId(id)) return null;
  const now = new Date().toISOString();
  const label = String(request.headers.get('x-takt-device-label') || 'Браузер').trim().slice(0, 80) || 'Браузер';
  const publicKey = String(request.headers.get('x-takt-device-key') || '').trim().slice(0, 2000);
  const existing = await db.prepare('SELECT revoked_at FROM app_sessions WHERE id = ? AND user_id = ?').bind(id, user.id).first();
  if (existing?.revoked_at && !renew) return { id, revoked: true };
  await db.prepare(`
    INSERT INTO app_sessions (id, user_id, label, public_key, created_at, last_seen, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(id) DO UPDATE SET label = excluded.label, public_key = excluded.public_key,
      last_seen = excluded.last_seen, revoked_at = NULL
  `).bind(id, user.id, label, publicKey, now, now).run();
  return { id, revoked: false };
}

async function chatForUser(db, row, userId) {
  const result = { ...row, test_companion: false };
  const previewMedia = providerMediaFromBody(result.last_message);
  if (previewMedia) result.last_message = previewMedia.kind === 'sticker' ? 'Стикер' : 'GIF';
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
         a.size AS attachment_size, a.kind AS attachment_kind,
         quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
         quoted_sender.display_name AS reply_sender,
         COALESCE((SELECT json_group_array(json_object('emoji', r.emoji, 'user_id', r.user_id))
                   FROM message_reactions r WHERE r.message_id = m.id), '[]') AS reactions_json
  FROM messages m JOIN users u ON u.id = m.sender_id
  LEFT JOIN attachments a ON a.id = m.attachment_id
  LEFT JOIN messages quoted ON quoted.id = m.reply_to_id
  LEFT JOIN users quoted_sender ON quoted_sender.id = quoted.sender_id
  WHERE ${where}`;

const messageJson = (row, userId) => {
  let rawReactions = [];
  try { rawReactions = JSON.parse(row.reactions_json || '[]'); } catch { rawReactions = []; }
  const reactionMap = new Map();
  rawReactions.forEach((reaction) => {
    const current = reactionMap.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false };
    current.count += 1;
    current.mine ||= reaction.user_id === userId;
    reactionMap.set(reaction.emoji, current);
  });
  const media = row.deleted_at ? null : providerMediaFromBody(row.body);
  const replyMedia = row.reply_to_id && !row.reply_deleted_at ? providerMediaFromBody(row.reply_body) : null;
  return ({
  id: row.id,
  chat_id: row.chat_id,
  body: row.deleted_at ? 'Сообщение удалено' : (media ? (media.kind === 'sticker' ? 'Стикер' : 'GIF') : row.body),
  kind: row.kind,
  reply_to_id: row.reply_to_id,
  created_at: row.created_at,
  read_at: row.read_at,
  edited_at: row.edited_at,
  deleted_at: row.deleted_at,
  deleted: Boolean(row.deleted_at),
  transcript: row.deleted_at ? '' : (row.transcript || ''),
  mine: row.sender_id === userId,
  sender: row.display_name,
  avatar: row.avatar,
  client_id: row.client_id || null,
  reply: row.reply_to_id ? { id: row.reply_to_id, body: row.reply_deleted_at ? 'Сообщение удалено' : (replyMedia ? (replyMedia.kind === 'sticker' ? 'Стикер' : 'GIF') : row.reply_body), sender: row.reply_sender } : null,
  media,
  attachment: row.attachment_id && !row.deleted_at ? {
    id: row.attachment_id,
    name: row.original_name,
    content_type: row.content_type,
    size: row.attachment_size,
    kind: row.attachment_kind,
    url: `/api/attachments/${row.attachment_id}`,
  } : null,
  reactions: [...reactionMap.values()],
  });
};

async function isMember(db, chatId, userId) {
  return Boolean(await db.prepare('SELECT 1 AS ok FROM chat_members WHERE chat_id = ? AND user_id = ?').bind(chatId, userId).first());
}

async function memberRole(db, chatId, userId) {
  return db.prepare('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?').bind(chatId, userId).first();
}

async function notifyMembers(db, chatId, messageId, senderId, createdAt) {
  await db.prepare(`
    INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at)
    SELECT cm.user_id, ?, ?, 'reply', 'active', ?
    FROM chat_members cm
    JOIN chats c ON c.id = cm.chat_id
    JOIN users recipient ON recipient.id = cm.user_id
    JOIN messages incoming ON incoming.id = ?
    LEFT JOIN messages quoted ON quoted.id = incoming.reply_to_id
    WHERE cm.chat_id = ? AND cm.user_id != ?
      AND (
        c.kind = 'direct'
        OR quoted.sender_id = cm.user_id
        OR instr(lower(incoming.body), '@' || lower(recipient.username)) > 0
      )
    ON CONFLICT(user_id, chat_id) WHERE status = 'active'
    DO UPDATE SET message_id = excluded.message_id, kind = excluded.kind,
                  created_at = excluded.created_at, remind_at = NULL, note = ''
  `).bind(chatId, messageId, createdAt, messageId, chatId, senderId).run();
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
  if (!companion || companion.id === senderId) return null;
  const readAt = new Date().toISOString();
  await db.prepare('UPDATE messages SET read_at = ? WHERE id = ?').bind(readAt, messageId).run();
  const replyBody = String(body).includes('?')
    ? 'Прочитала вопрос. Сообщение дошло — отвечаю сразу, чтобы проверить диалог.'
    : 'Прочитала. Сообщение дошло — отвечаю сразу, чтобы проверить диалог.';
  const reply = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
    .bind(chatId, companion.id, replyBody, messageId, readAt).run();
  await notifyMembers(db, chatId, reply.meta.last_row_id, companion.id, readAt);
  return reply.meta.last_row_id;
}

async function reactivateDueInbox(db, userId) {
  const prefix = `${NEXT_SESSION_REMINDER_PREFIX}%`;
  const now = new Date().toISOString();
  return db.batch([
    db.prepare(`
      UPDATE inbox_items AS postponed SET status = 'done', remind_at = NULL
      WHERE postponed.user_id = ? AND postponed.status = 'later' AND postponed.remind_at IS NOT NULL
        AND postponed.remind_at NOT LIKE ? AND postponed.remind_at <= ?
        AND EXISTS (SELECT 1 FROM inbox_items active WHERE active.user_id = postponed.user_id
          AND active.chat_id = postponed.chat_id AND active.status = 'active')
    `).bind(userId, prefix, now),
    db.prepare(`
      UPDATE inbox_items SET status = 'active', remind_at = NULL
      WHERE user_id = ? AND status = 'later' AND remind_at IS NOT NULL
        AND remind_at NOT LIKE ? AND remind_at <= ?
    `).bind(userId, prefix, now),
  ]);
}

async function reactivateNextSessionInbox(db, userId) {
  const prefix = `${NEXT_SESSION_REMINDER_PREFIX}%`;
  return db.batch([
    db.prepare(`
      UPDATE inbox_items AS postponed SET status = 'done', remind_at = NULL
      WHERE postponed.user_id = ? AND postponed.status = 'later' AND postponed.remind_at LIKE ?
        AND EXISTS (SELECT 1 FROM inbox_items active WHERE active.user_id = postponed.user_id
          AND active.chat_id = postponed.chat_id AND active.status = 'active')
    `).bind(userId, prefix),
    db.prepare(`
      UPDATE inbox_items SET status = 'active', remind_at = NULL
      WHERE user_id = ? AND status = 'later' AND remind_at LIKE ?
    `).bind(userId, prefix),
  ]);
}

async function state(db, user) {
  await ensureTestCompanion(db, user);
  await reactivateDueInbox(db, user.id);
  const chats = await db.prepare(`
    SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted,
           cm.role AS current_role,
           (SELECT COUNT(*) FROM chat_members members WHERE members.chat_id = c.id) AS member_count,
           m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
           m.sender_id AS last_sender_id, last_sender.display_name AS last_sender,
           (SELECT id FROM messages WHERE chat_id = c.id AND sender_id = ? ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sent_message_id,
           (SELECT read_at FROM messages WHERE chat_id = c.id AND sender_id = ? ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sent_read_at,
           COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = ? AND i.status = 'active'), 0) AS attention_count,
           COALESCE((
             SELECT COUNT(*) FROM messages unread
             WHERE unread.chat_id = c.id AND unread.sender_id != ?
               AND unread.id > COALESCE((
                 SELECT state.last_read_message_id FROM chat_read_state state
                 WHERE state.user_id = ? AND state.chat_id = c.id
               ), 0)
           ), 0) AS unread_count
    FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
    LEFT JOIN messages m ON m.id = (SELECT id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1)
    LEFT JOIN users last_sender ON last_sender.id = m.sender_id
    ORDER BY COALESCE(m.created_at, c.created_at) DESC, c.id DESC
  `).bind(user.id, user.id, user.id, user.id, user.id, user.id).all();
  const inbox = await db.prepare(`
    SELECT i.id, i.chat_id, i.message_id, i.kind, i.status, i.remind_at, i.note,
           c.title, c.avatar, c.accent, m.body, m.created_at
    FROM inbox_items i JOIN chats c ON c.id = i.chat_id LEFT JOIN messages m ON m.id = i.message_id
    WHERE i.user_id = ? AND i.status IN ('active', 'later')
    ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
  `).bind(user.id).all();
  const drafts = await db.prepare(`
    SELECT d.chat_id, d.body, d.reply_to_id, d.updated_at,
           quoted.body AS reply_body, sender.display_name AS reply_sender
    FROM drafts d
    LEFT JOIN messages quoted ON quoted.id = d.reply_to_id
    LEFT JOIN users sender ON sender.id = quoted.sender_id
    WHERE d.user_id = ? ORDER BY d.updated_at DESC
  `).bind(user.id).all();
  const callRows = await db.prepare(`
    SELECT calls.*, chats.title, chats.kind AS chat_kind, chats.avatar, chats.accent,
           initiator.display_name AS initiator_name
    FROM calls JOIN chats ON chats.id = calls.chat_id
    JOIN chat_members membership ON membership.chat_id = calls.chat_id AND membership.user_id = ?
    JOIN users initiator ON initiator.id = calls.initiator_id
    ORDER BY calls.created_at DESC LIMIT 25
  `).bind(user.id).all();
  const sessionCount = await db.prepare('SELECT COUNT(*) AS total FROM app_sessions WHERE user_id = ? AND revoked_at IS NULL').bind(user.id).first();
  const chatItems = await Promise.all(chats.results.map((row) => chatForUser(db, row, user.id)));
  const inboxItems = await Promise.all(inbox.results.map(async (row) => {
    const sourceChat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    const chat = await chatForUser(db, sourceChat, user.id);
    const item = { ...row, title: chat.title, avatar: chat.avatar };
    const itemMedia = providerMediaFromBody(item.body);
    if (itemMedia) item.body = itemMedia.kind === 'sticker' ? 'Стикер' : 'GIF';
    return item;
  }));
  const callItems = await Promise.all(callRows.results.map(async (row) => {
    const sourceChat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    const chat = await chatForUser(db, sourceChat, user.id);
    return { ...row, title: chat.title, avatar: chat.avatar };
  }));
  const incomingCall = callItems.find((call) => call.status === 'ringing' && call.initiator_id !== user.id) || null;
  return json({
    current_user: user,
    chats: chatItems,
    inbox: inboxItems,
    drafts: drafts.results.map((draft) => ({ ...draft, reply: draft.reply_to_id ? { id: draft.reply_to_id, body: draft.reply_body, sender: draft.reply_sender } : null })),
    calls: callItems,
    incoming_call: incomingCall,
    session_count: sessionCount.total,
  });
}

async function messages(db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const readAt = new Date().toISOString();
  await db.batch([
    db.prepare('UPDATE messages SET read_at = COALESCE(read_at, ?) WHERE chat_id = ? AND sender_id != ? AND read_at IS NULL')
      .bind(readAt, chatId, user.id),
    db.prepare(`
      INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
      SELECT ?, ?, COALESCE(MAX(id), 0), ? FROM messages WHERE chat_id = ?
      ON CONFLICT(user_id, chat_id) DO UPDATE SET
        last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
        updated_at = excluded.updated_at
    `).bind(user.id, chatId, readAt, chatId),
  ]);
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
  const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
  if (clientId) {
    const existing = await db.prepare(messageSql('m.sender_id = ? AND m.client_id = ?')).bind(user.id, clientId).first();
    if (existing) return json({ message: messageJson(existing, user.id), reply: null, duplicate: true });
  }
  const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
  if (replyToId !== null) {
    const reply = await db.prepare('SELECT chat_id FROM messages WHERE id = ?').bind(replyToId).first();
    if (!reply || reply.chat_id !== chatId) return json({ error: 'Исходное сообщение не найдено в этом чате' }, 400);
  }
  const createdAt = new Date().toISOString();
  const result = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?, ?)")
    .bind(chatId, user.id, body, replyToId, clientId, createdAt).run();
  const companionReplyId = await respondAsTestCompanion(db, chatId, user.id, result.meta.last_row_id, body);
  if (companionReplyId === null) {
    await notifyMembers(db, chatId, result.meta.last_row_id, user.id, createdAt);
  }
  const row = await db.prepare(messageSql('m.id = ?')).bind(result.meta.last_row_id).first();
  const replyRow = companionReplyId === null
    ? null
    : await db.prepare(messageSql('m.id = ?')).bind(companionReplyId).first();
  return json({ message: messageJson(row, user.id), reply: replyRow ? messageJson(replyRow, user.id) : null }, 201);
}

async function sendProviderMedia(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const payload = await request.json().catch(() => ({}));
  if (payload.provider !== 'giphy') return json({ error: 'Неизвестный каталог медиа' }, 400);
  const body = providerMediaBody(
    String(payload.kind || ''), String(payload.provider_id || ''), String(payload.url || ''),
    payload.preview_url, payload.title, payload.width, payload.height,
  );
  if (!body) return json({ error: 'Некорректная ссылка на GIF или стикер' }, 400);
  const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
  if (clientId) {
    const existing = await db.prepare(messageSql('m.sender_id = ? AND m.client_id = ?')).bind(user.id, clientId).first();
    if (existing) return json({ message: messageJson(existing, user.id), reply: null, duplicate: true });
  }
  const createdAt = new Date().toISOString();
  const result = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
    .bind(chatId, user.id, body, clientId, createdAt).run();
  const companionReplyId = await respondAsTestCompanion(db, chatId, user.id, result.meta.last_row_id, 'GIF');
  if (companionReplyId === null) await notifyMembers(db, chatId, result.meta.last_row_id, user.id, createdAt);
  const row = await db.prepare(messageSql('m.id = ?')).bind(result.meta.last_row_id).first();
  const replyRow = companionReplyId === null ? null : await db.prepare(messageSql('m.id = ?')).bind(companionReplyId).first();
  return json({ message: messageJson(row, user.id), reply: replyRow ? messageJson(replyRow, user.id) : null }, 201);
}

async function mediaFavorites(db, url, user) {
  const kind = String(url.searchParams.get('kind') || '').trim();
  if (kind && !['gif', 'sticker'].includes(kind)) return json({ error: 'Неизвестный тип медиа' }, 400);
  const query = kind
    ? db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND kind = ? ORDER BY created_at DESC").bind(user.id, kind)
    : db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? ORDER BY created_at DESC").bind(user.id);
  const rows = await query.all();
  return json({ favorites: rows.results });
}

async function updateMediaFavorite(request, db, providerId, user) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(providerId)) return json({ error: 'Некорректный идентификатор медиа' }, 400);
  if (request.method === 'DELETE') {
    const result = await db.prepare("DELETE FROM media_favorites WHERE user_id = ? AND provider = 'giphy' AND provider_id = ?").bind(user.id, providerId).run();
    return json({ ok: true, deleted: Boolean(result.meta.changes) });
  }

  const payload = await request.json().catch(() => ({}));
  const kind = String(payload.kind || '');
  const mediaUrl = validGiphyUrl(payload.url);
  const previewUrl = validGiphyUrl(payload.preview_url || mediaUrl);
  const title = String(payload.title || '').trim();
  if (!['gif', 'sticker'].includes(kind) || !mediaUrl || !previewUrl) return json({ error: 'Некорректные данные GIF или стикера' }, 400);
  if (title.length > 160) return json({ error: 'Название медиа слишком длинное' }, 400);
  const dimension = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 1 && number <= 4096 ? number : Number.NaN;
  };
  const width = dimension(payload.width);
  const height = dimension(payload.height);
  if (Number.isNaN(width) || Number.isNaN(height)) return json({ error: 'Некорректный размер медиа' }, 400);
  const createdAt = new Date().toISOString();
  await db.prepare(`
    INSERT INTO media_favorites
      (user_id, provider, provider_id, kind, url, preview_url, title, width, height, created_at)
    VALUES (?, 'giphy', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider, provider_id) DO UPDATE SET
      kind = excluded.kind, url = excluded.url, preview_url = excluded.preview_url,
      title = excluded.title, width = excluded.width, height = excluded.height,
      created_at = excluded.created_at
  `).bind(user.id, providerId, kind, mediaUrl, previewUrl, title, width, height, createdAt).run();
  const favorite = await db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND provider = 'giphy' AND provider_id = ?").bind(user.id, providerId).first();
  return json({ favorite });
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
  const transcript = kind === 'voice' ? String(form.get('transcript') || '').trim().slice(0, 8000) : '';
  const now = new Date().toISOString();
  const attachment = await env.DB.prepare('INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(chatId, user.id, key, file.name.slice(0, 240), file.type, file.size, kind, now).run();
  const message = await env.DB.prepare('INSERT INTO messages (chat_id, sender_id, body, kind, attachment_id, transcript, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(chatId, user.id, kind === 'voice' ? 'Голосовое сообщение' : file.name.slice(0, 240), kind === 'voice' ? 'voice' : 'text', attachment.meta.last_row_id, transcript, now).run();
  if (await respondAsTestCompanion(env.DB, chatId, user.id, message.meta.last_row_id, 'вложение') === null) {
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
    'content-disposition': `${row.kind === 'voice' || String(row.content_type).startsWith('image/') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
  });
  return new Response(object.body, { headers });
}

async function updateInbox(request, db, itemId, user) {
  const payload = await request.json().catch(() => ({}));
  if (!['active', 'later', 'done'].includes(payload.status)) return json({ error: 'Неизвестный статус' }, 400);
  const remindAt = payload.status === 'later' ? normalizeReminder(payload.remind_at) : null;
  if (payload.status === 'later' && !remindAt) return json({ error: 'Выберите корректное время напоминания' }, 400);
  const currentItem = await db.prepare('SELECT id, chat_id, note FROM inbox_items WHERE id = ? AND user_id = ?').bind(itemId, user.id).first();
  if (!currentItem) return json({ error: 'Элемент входящих не найден' }, 404);
  const note = String(payload.note || '').trim().slice(0, 500);
  if (payload.status === 'active') {
    const activeItem = await db.prepare("SELECT id, note FROM inbox_items WHERE user_id = ? AND chat_id = ? AND status = 'active' AND id != ? LIMIT 1")
      .bind(user.id, currentItem.chat_id, itemId).first();
    if (activeItem) {
      const mergedNote = note || currentItem.note || activeItem.note || '';
      await db.batch([
        db.prepare('UPDATE inbox_items SET note = ? WHERE id = ?').bind(mergedNote, activeItem.id),
        db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE id = ?").bind(itemId),
      ]);
      return json({ ok: true, id: activeItem.id, status: 'active', remind_at: null });
    }
  }
  const result = await db.prepare('UPDATE inbox_items SET status = ?, note = ?, remind_at = ? WHERE id = ? AND user_id = ?')
    .bind(payload.status, note, remindAt, itemId, user.id).run();
  if (!result.meta.changes) return json({ error: 'Элемент входящих не найден' }, 404);
  return json({ ok: true, id: itemId, status: payload.status, remind_at: remindAt });
}

async function updateMessage(request, db, messageId, user) {
  const current = await db.prepare('SELECT chat_id, sender_id, body, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!current || current.sender_id !== user.id || !await isMember(db, current.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  if (current.deleted_at) return json({ error: 'Удалённое сообщение нельзя изменить' }, 409);
  if (providerMediaFromBody(current.body)) return json({ error: 'GIF и стикеры нельзя изменить как текст' }, 409);
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '').trim();
  if (!body || body.length > 4000) return json({ error: 'Текст должен содержать от 1 до 4000 символов' }, 400);
  const editedAt = new Date().toISOString();
  await db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ? AND sender_id = ?').bind(body, editedAt, messageId, user.id).run();
  const row = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
  return json({ message: messageJson(row, user.id) });
}

async function deleteMessage(db, messageId, user) {
  const current = await db.prepare('SELECT chat_id, sender_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!current || current.sender_id !== user.id || !await isMember(db, current.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  if (!current.deleted_at) {
    const deletedAt = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE messages SET body = '', transcript = '', deleted_at = ?, edited_at = NULL WHERE id = ?").bind(deletedAt, messageId),
      db.prepare('DELETE FROM message_reactions WHERE message_id = ?').bind(messageId),
      db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id = ?").bind(messageId),
    ]);
  }
  return json({ ok: true, id: messageId });
}

async function toggleReaction(request, db, messageId, user) {
  const message = await db.prepare('SELECT chat_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!message || message.deleted_at || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  const payload = await request.json().catch(() => ({}));
  const emoji = String(payload.emoji || '');
  if (!ALLOWED_REACTIONS.has(emoji)) return json({ error: 'Эта реакция недоступна' }, 400);
  const existing = await db.prepare('SELECT 1 AS ok FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').bind(messageId, user.id, emoji).first();
  if (existing) await db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').bind(messageId, user.id, emoji).run();
  else await db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').bind(messageId, user.id, emoji, new Date().toISOString()).run();
  const row = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
  return json({ message: messageJson(row, user.id) });
}

async function postponeMessage(request, db, messageId, user) {
  const message = await db.prepare('SELECT chat_id FROM messages WHERE id = ? AND deleted_at IS NULL').bind(messageId).first();
  if (!message || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  const payload = await request.json().catch(() => ({}));
  const remindAt = normalizeReminder(payload.remind_at);
  if (!remindAt) return json({ error: 'Выберите корректное время напоминания' }, 400);
  const note = String(payload.note || '').trim().slice(0, 500);
  const existing = await db.prepare("SELECT id FROM inbox_items WHERE user_id = ? AND chat_id = ? AND status = 'active' LIMIT 1").bind(user.id, message.chat_id).first();
  if (existing) {
    await db.prepare("UPDATE inbox_items SET message_id = ?, status = 'later', remind_at = ?, note = ? WHERE id = ?").bind(messageId, remindAt, note, existing.id).run();
    return json({ ok: true, id: existing.id, status: 'later', remind_at: remindAt });
  }
  const now = new Date().toISOString();
  const result = await db.prepare("INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, remind_at, note, created_at) VALUES (?, ?, ?, 'reply', 'later', ?, ?, ?)")
    .bind(user.id, message.chat_id, messageId, remindAt, note, now).run();
  return json({ ok: true, id: result.meta.last_row_id, status: 'later', remind_at: remindAt }, 201);
}

async function saveDraft(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '').slice(0, 4000);
  const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
  if (replyToId) {
    const reply = await db.prepare('SELECT chat_id FROM messages WHERE id = ?').bind(replyToId).first();
    if (!reply || reply.chat_id !== chatId) return json({ error: 'Исходное сообщение не найдено' }, 400);
  }
  if (!body.trim() && !replyToId) {
    await db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(user.id, chatId).run();
    return json({ ok: true, deleted: true });
  }
  const updatedAt = new Date().toISOString();
  await db.prepare(`
    INSERT INTO drafts (user_id, chat_id, body, reply_to_id, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, chat_id) DO UPDATE SET body = excluded.body,
      reply_to_id = excluded.reply_to_id, updated_at = excluded.updated_at
  `).bind(user.id, chatId, body, replyToId, updatedAt).run();
  return json({ ok: true, chat_id: chatId, updated_at: updatedAt });
}

async function deleteDraft(db, chatId, user) {
  await db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(user.id, chatId).run();
  return json({ ok: true });
}

async function chatMembers(db, chatId, user) {
  const role = await memberRole(db, chatId, user.id);
  if (!role) return json({ error: 'Диалог не найден' }, 404);
  const chat = await db.prepare('SELECT id, title, kind FROM chats WHERE id = ?').bind(chatId).first();
  const rows = await db.prepare(`
    SELECT users.id, users.username, users.display_name, users.avatar, chat_members.role, chat_members.joined_at
    FROM chat_members JOIN users ON users.id = chat_members.user_id
    WHERE chat_members.chat_id = ? ORDER BY chat_members.role = 'admin' DESC, users.display_name
  `).bind(chatId).all();
  return json({ chat, current_role: role.role, members: rows.results });
}

async function addChatMember(request, db, chatId, user) {
  const role = await memberRole(db, chatId, user.id);
  const chat = await db.prepare('SELECT kind FROM chats WHERE id = ?').bind(chatId).first();
  if (!role || role.role !== 'admin' || chat?.kind !== 'group') return json({ error: 'Добавлять участников может администратор группы' }, 403);
  const payload = await request.json().catch(() => ({}));
  const username = normalizeUsername(payload.username);
  const member = await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (!member) return json({ error: 'Пользователь не найден' }, 404);
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?').bind(chatId).first();
  if (count.total >= 100) return json({ error: 'В группе уже 100 участников' }, 409);
  await db.prepare("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(chatId, member.id, new Date().toISOString()).run();
  return chatMembers(db, chatId, user);
}

async function updateChatMember(request, db, chatId, memberId, user) {
  const actor = await memberRole(db, chatId, user.id);
  if (!actor || actor.role !== 'admin') return json({ error: 'Изменять роли может администратор группы' }, 403);
  const payload = await request.json().catch(() => ({}));
  const role = String(payload.role || '');
  if (!['admin', 'member'].includes(role)) return json({ error: 'Неизвестная роль' }, 400);
  if (memberId === user.id && role !== 'admin') {
    const admins = await db.prepare("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND role = 'admin'").bind(chatId).first();
    if (admins.total <= 1) return json({ error: 'Назначьте другого администратора перед понижением роли' }, 409);
  }
  const result = await db.prepare('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?').bind(role, chatId, memberId).run();
  if (!result.meta.changes) return json({ error: 'Участник не найден' }, 404);
  return chatMembers(db, chatId, user);
}

async function removeChatMember(db, chatId, memberId, user) {
  const actor = await memberRole(db, chatId, user.id);
  const chat = await db.prepare('SELECT kind FROM chats WHERE id = ?').bind(chatId).first();
  if (!actor || chat?.kind !== 'group') return json({ error: 'Группа не найдена' }, 404);
  if (memberId !== user.id && actor.role !== 'admin') return json({ error: 'Удалять участников может администратор группы' }, 403);
  const target = await memberRole(db, chatId, memberId);
  if (!target) return json({ error: 'Участник не найден' }, 404);
  if (target.role === 'admin') {
    const admins = await db.prepare("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND role = 'admin'").bind(chatId).first();
    const members = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?').bind(chatId).first();
    if (admins.total <= 1 && members.total > 1) return json({ error: 'Перед выходом назначьте другого администратора' }, 409);
  }
  await db.batch([
    db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare('DELETE FROM inbox_items WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare('DELETE FROM chat_read_state WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?').bind(chatId, memberId),
  ]);
  return json({ ok: true, left: memberId === user.id });
}

async function createInvite(db, chatId, user) {
  const role = await memberRole(db, chatId, user.id);
  const chat = await db.prepare('SELECT kind FROM chats WHERE id = ?').bind(chatId).first();
  if (!role || role.role !== 'admin' || chat?.kind !== 'group') return json({ error: 'Создать приглашение может администратор группы' }, 403);
  const token = crypto.randomUUID().replaceAll('-', '');
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 86400000).toISOString();
  await db.prepare('INSERT INTO chat_invites (token, chat_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, chatId, user.id, expires, now.toISOString()).run();
  return json({ token, url: `/#invite=${token}`, expires_at: expires }, 201);
}

async function joinInvite(db, token, user) {
  const invite = await db.prepare('SELECT chat_id, expires_at FROM chat_invites WHERE token = ?').bind(token).first();
  if (!invite || invite.expires_at < new Date().toISOString()) return json({ error: 'Приглашение недействительно или устарело' }, 404);
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?').bind(invite.chat_id).first();
  if (count.total >= 100) return json({ error: 'В группе уже 100 участников' }, 409);
  await db.prepare("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(invite.chat_id, user.id, new Date().toISOString()).run();
  const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(invite.chat_id).first();
  return json({ chat: await chatForUser(db, chat, user.id) });
}

async function sessions(request, db, user) {
  await touchSession(request, db, user);
  const currentId = String(request.headers.get('x-takt-device-id') || '');
  const rows = await db.prepare('SELECT id, label, public_key, created_at, last_seen, revoked_at FROM app_sessions WHERE user_id = ? ORDER BY last_seen DESC').bind(user.id).all();
  return json({ sessions: rows.results.map((item) => ({ ...item, current: item.id === currentId })) });
}

async function revokeSession(db, sessionId, user) {
  const result = await db.prepare('UPDATE app_sessions SET revoked_at = ? WHERE id = ? AND user_id = ?').bind(new Date().toISOString(), sessionId, user.id).run();
  if (!result.meta.changes) return json({ error: 'Сеанс не найден' }, 404);
  return json({ ok: true });
}

async function exportUserData(db, user) {
  const chats = await db.prepare('SELECT chats.* FROM chats JOIN chat_members ON chat_members.chat_id = chats.id WHERE chat_members.user_id = ? ORDER BY chats.id').bind(user.id).all();
  const messages = await db.prepare(`${messageSql('m.chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = ?)')} ORDER BY m.id`).bind(user.id).all();
  const inbox = await db.prepare('SELECT * FROM inbox_items WHERE user_id = ? ORDER BY id').bind(user.id).all();
  const drafts = await db.prepare('SELECT * FROM drafts WHERE user_id = ? ORDER BY updated_at').bind(user.id).all();
  const favorites = await db.prepare('SELECT * FROM media_favorites WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
  return json({ exported_at: new Date().toISOString(), user, chats: chats.results, messages: messages.results.map((row) => messageJson(row, user.id)), inbox: inbox.results, drafts: drafts.results, media_favorites: favorites.results });
}

const summaryItem = (row) => ({ message_id: row.id, text: String(row.transcript || row.body || row.original_name || '').slice(0, 240), sender: row.display_name, created_at: row.created_at });

async function chatSummary(db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const rows = await db.prepare(`${messageSql('m.chat_id = ? AND m.deleted_at IS NULL')} ORDER BY m.id DESC LIMIT 120`).bind(chatId).all();
  const ordered = [...rows.results].reverse();
  const decisions = ordered.filter((row) => /решил|договор|перенос|утверд|выбра|итог|будет/i.test(`${row.body || ''} ${row.transcript || ''}`)).slice(-4).map(summaryItem);
  const actions = ordered.filter((row) => /\?|нужно|пожалуйста|пришл|проверь|ответ|подтверд|сдела/i.test(`${row.body || ''} ${row.transcript || ''}`)).slice(-4).map(summaryItem);
  const files = ordered.filter((row) => row.attachment_id).slice(-4).map(summaryItem);
  return json({
    generated_at: new Date().toISOString(),
    source_count: ordered.length,
    decisions,
    actions,
    files,
    other_count: Math.max(0, ordered.length - new Set([...decisions, ...actions, ...files].map((item) => item.message_id)).size),
    method: 'extractive',
  });
}

async function createCall(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?').bind(chatId).first();
  if (count.total !== 2) return json({ error: 'В beta звонки доступны в личных чатах' }, 409);
  const payload = await request.json().catch(() => ({}));
  const mode = payload.mode === 'video' ? 'video' : 'audio';
  const now = new Date().toISOString();
  await db.prepare("UPDATE calls SET status = 'ended', ended_at = ? WHERE chat_id = ? AND status IN ('ringing', 'active')").bind(now, chatId).run();
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO calls (id, chat_id, initiator_id, mode, status, created_at) VALUES (?, ?, ?, ?, 'ringing', ?)").bind(id, chatId, user.id, mode, now).run();
  return json({ call: { id, chat_id: chatId, initiator_id: user.id, mode, status: 'ringing', created_at: now } }, 201);
}

async function callState(db, callId, user) {
  const call = await db.prepare(`
    SELECT calls.*, users.display_name AS initiator_name FROM calls
    JOIN users ON users.id = calls.initiator_id
    JOIN chat_members ON chat_members.chat_id = calls.chat_id AND chat_members.user_id = ?
    WHERE calls.id = ?
  `).bind(user.id, callId).first();
  return call ? json({ call }) : json({ error: 'Звонок не найден' }, 404);
}

async function updateCall(request, db, callId, user) {
  const call = await db.prepare('SELECT chat_id FROM calls WHERE id = ?').bind(callId).first();
  if (!call || !await isMember(db, call.chat_id, user.id)) return json({ error: 'Звонок не найден' }, 404);
  const payload = await request.json().catch(() => ({}));
  const status = String(payload.status || '');
  if (!['active', 'declined', 'ended'].includes(status)) return json({ error: 'Неизвестный статус звонка' }, 400);
  const endedAt = ['declined', 'ended'].includes(status) ? new Date().toISOString() : null;
  await db.prepare('UPDATE calls SET status = ?, ended_at = ? WHERE id = ?').bind(status, endedAt, callId).run();
  return json({ ok: true, status });
}

async function callSignals(request, db, callId, user, url) {
  const call = await db.prepare('SELECT chat_id FROM calls WHERE id = ?').bind(callId).first();
  if (!call || !await isMember(db, call.chat_id, user.id)) return json({ error: 'Звонок не найден' }, 404);
  if (request.method === 'GET') {
    const after = Math.max(0, Number(url.searchParams.get('after') || 0));
    const rows = await db.prepare('SELECT id, sender_id, payload, created_at FROM call_signals WHERE call_id = ? AND id > ? AND sender_id != ? ORDER BY id LIMIT 100').bind(callId, after, user.id).all();
    return json({ signals: rows.results.map((row) => ({ ...row, payload: JSON.parse(row.payload) })) });
  }
  const payload = await request.json().catch(() => ({}));
  const serialized = JSON.stringify(payload);
  if (serialized.length > 24000) return json({ error: 'Сигнал слишком большой' }, 413);
  const result = await db.prepare('INSERT INTO call_signals (call_id, sender_id, payload, created_at) VALUES (?, ?, ?, ?)').bind(callId, user.id, serialized, new Date().toISOString()).run();
  return json({ id: result.meta.last_row_id }, 201);
}

async function search(db, query, user) {
  const cleaned = query.trim();
  if (cleaned.length < 2) return json({ query: cleaned, results: [] });
  const normalized = cleaned.toLocaleLowerCase('ru').replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
  const tokens = normalized.split(/\s+/).filter((token) => token.length > 2).slice(0, 8);
  const rows = await db.prepare(`${messageSql('m.chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = ?) AND m.deleted_at IS NULL')} ORDER BY m.created_at DESC, m.id DESC LIMIT 400`)
    .bind(user.id).all();
  const ranked = rows.results.map((row) => {
    const haystack = `${row.body || ''} ${row.transcript || ''} ${row.original_name || ''} ${row.display_name || ''}`.toLocaleLowerCase('ru');
    let score = haystack.includes(normalized) ? 10 : 0;
    tokens.forEach((token) => {
      if (haystack.includes(token)) score += 3;
      else if (token.length >= 5 && haystack.includes(token.slice(0, 4))) score += 1;
    });
    return { row, score };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || b.row.id - a.row.id).slice(0, 30);
  const results = await Promise.all(ranked.map(async ({ row, score }) => {
    const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    return { ...messageJson(row, user.id), score, chat_title: (await chatForUser(db, chat, user.id)).title };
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
    if (url.pathname === '/assets/favicon.svg') return new Response(favicon, { headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/manifest.webmanifest') return new Response(manifest, { headers: {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/icons/app-icon-180.png') return png(appIcon180);
    if (url.pathname === '/assets/icons/app-icon-192.png') return png(appIcon192);
    if (url.pathname === '/assets/icons/app-icon-512.png') return png(appIcon512);
    if (url.pathname.startsWith('/assets/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) return json({ error: 'Хранилище не подключено' }, 503);
      if (request.method === 'GET' && url.pathname === '/api/session') {
        const user = await currentUser(request, env.DB);
        const device = user ? await touchSession(request, env.DB, user) : null;
        if (user && !device?.revoked) await reactivateNextSessionInbox(env.DB, user.id);
        return user && !device?.revoked
          ? json({ authenticated: true, hosted_auth: true, demo_available: false, csrf_token: '', user, session_id: device?.id || null })
          : json({ authenticated: false, hosted_auth: true, demo_available: false, session_revoked: Boolean(device?.revoked) });
      }
      if (request.method === 'POST' && url.pathname === '/api/sessions/renew') {
        const user = await currentUser(request, env.DB);
        if (!user) return json({ error: 'Войдите, чтобы открыть Такт', code: 'AUTH_REQUIRED' }, 401);
        const device = await touchSession(request, env.DB, user, true);
        return json({ authenticated: true, hosted_auth: true, session_id: device?.id || null, user });
      }
      if (url.pathname.startsWith('/api/auth/')) return json({ error: 'На опубликованном сайте вход выполняется через аккаунт площадки' }, 400);
      const userOrResponse = await requireUser(request, env.DB);
      if (userOrResponse instanceof Response) return userOrResponse;
      const user = userOrResponse;
      if (request.method === 'GET' && url.pathname === '/api/media/config') {
        const apiKey = String(env.GIPHY_API_KEY || '').trim();
        return json({ provider: 'giphy', enabled: Boolean(apiKey), api_key: apiKey, rating: 'g', limit: 18 });
      }
      if (request.method === 'GET' && url.pathname === '/api/media/favorites') return mediaFavorites(env.DB, url, user);
      if (request.method === 'GET' && url.pathname === '/api/state') return state(env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/users') return users(env.DB, url.searchParams.get('q') || '', user);
      if (request.method === 'POST' && url.pathname === '/api/chats') return createChat(request, env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/search') return search(env.DB, url.searchParams.get('q') || '', user);
      if (request.method === 'GET' && url.pathname === '/api/sessions') return sessions(request, env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/export') return exportUserData(env.DB, user);
      const mediaFavoriteMatch = url.pathname.match(/^\/api\/media\/favorites\/giphy\/([a-zA-Z0-9_-]+)$/);
      if (mediaFavoriteMatch && ['PUT', 'DELETE'].includes(request.method)) return updateMediaFavorite(request, env.DB, mediaFavoriteMatch[1], user);
      const sessionMatch = url.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)$/);
      if (sessionMatch && request.method === 'DELETE') return revokeSession(env.DB, sessionMatch[1], user);
      const inviteJoinMatch = url.pathname.match(/^\/api\/invites\/([a-zA-Z0-9]+)\/join$/);
      if (inviteJoinMatch && request.method === 'POST') return joinInvite(env.DB, inviteJoinMatch[1], user);
      const messageMatch = url.pathname.match(/^\/api\/messages\/(\d+)$/);
      if (messageMatch && request.method === 'PATCH') return updateMessage(request, env.DB, Number(messageMatch[1]), user);
      if (messageMatch && request.method === 'DELETE') return deleteMessage(env.DB, Number(messageMatch[1]), user);
      const reactionMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/reactions$/);
      if (reactionMatch && request.method === 'PUT') return toggleReaction(request, env.DB, Number(reactionMatch[1]), user);
      const postponeMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/later$/);
      if (postponeMatch && request.method === 'POST') return postponeMessage(request, env.DB, Number(postponeMatch[1]), user);
      const chatMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/messages$/);
      if (chatMatch && request.method === 'GET') return messages(env.DB, Number(chatMatch[1]), user);
      if (chatMatch && request.method === 'POST') return sendMessage(request, env.DB, Number(chatMatch[1]), user);
      const mediaMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/media$/);
      if (mediaMatch && request.method === 'POST') return sendProviderMedia(request, env.DB, Number(mediaMatch[1]), user);
      const draftMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/draft$/);
      if (draftMatch && request.method === 'PUT') return saveDraft(request, env.DB, Number(draftMatch[1]), user);
      if (draftMatch && request.method === 'DELETE') return deleteDraft(env.DB, Number(draftMatch[1]), user);
      const membersMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/members$/);
      if (membersMatch && request.method === 'GET') return chatMembers(env.DB, Number(membersMatch[1]), user);
      if (membersMatch && request.method === 'POST') return addChatMember(request, env.DB, Number(membersMatch[1]), user);
      const memberMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/members\/(\d+)$/);
      if (memberMatch && request.method === 'PATCH') return updateChatMember(request, env.DB, Number(memberMatch[1]), Number(memberMatch[2]), user);
      if (memberMatch && request.method === 'DELETE') return removeChatMember(env.DB, Number(memberMatch[1]), Number(memberMatch[2]), user);
      const inviteMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/invites$/);
      if (inviteMatch && request.method === 'POST') return createInvite(env.DB, Number(inviteMatch[1]), user);
      const summaryMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/summary$/);
      if (summaryMatch && request.method === 'GET') return chatSummary(env.DB, Number(summaryMatch[1]), user);
      const createCallMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/calls$/);
      if (createCallMatch && request.method === 'POST') return createCall(request, env.DB, Number(createCallMatch[1]), user);
      const callMatch = url.pathname.match(/^\/api\/calls\/([a-f0-9-]+)$/i);
      if (callMatch && request.method === 'GET') return callState(env.DB, callMatch[1], user);
      if (callMatch && request.method === 'PATCH') return updateCall(request, env.DB, callMatch[1], user);
      const signalMatch = url.pathname.match(/^\/api\/calls\/([a-f0-9-]+)\/signals$/i);
      if (signalMatch && ['GET', 'POST'].includes(request.method)) return callSignals(request, env.DB, signalMatch[1], user, url);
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
