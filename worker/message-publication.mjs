import { exceedsMessageLimit, replyError } from './message-content.mjs';

export function createMessagePublication({
  json, isMember, blockedResponse, messageSql, messageJson, replyQuoteMatches, providerMediaBody,
  heroStickerMedia, STICKER_PREFIX, respondAsTestCompanion, notifyMembers, repairPendingMessageFanout, sendPushForMessage,
}) {
  // The client id is shared by text, media and forwards. A conflicting writer
  // may commit after the initial lookup. Always use the winner's full row to
  // recover pending fanout, including its actual chat and sender.
  async function findPublished(db, userId, clientId) {
    if (!clientId) return null;
    const row = await db.prepare(messageSql('m.sender_id = ? AND m.client_id = ?')).bind(userId, clientId).first();
    if (row) await repairPendingMessageFanout(db, row);
    return row;
  }

  function duplicateResponse(row, userId, forward = false) {
    return json({ message: messageJson(row, userId), ...(forward ? {} : {reply:null}), duplicate:true });
  }

  async function completeSend(db, userId, chatId, clientId, result, createdAt, companionText, runtime) {
    if (!result.meta.changes) return duplicateResponse(await findPublished(db, userId, clientId), userId);
    const id = result.meta.last_row_id;
    const replyId = await respondAsTestCompanion(db, chatId, userId, id, companionText);
    if (replyId === null) await notifyMembers(db, chatId, id, userId, createdAt);
    const byId = messageId => db.prepare(messageSql('m.id = ?')).bind(messageId).first();
    const [row, reply] = await Promise.all([byId(id), replyId === null ? null : byId(replyId)]);
    if (runtime?.context && runtime?.env) {
      const pushes = [sendPushForMessage(runtime.env, chatId, id, userId)];
      if (reply) pushes.push(sendPushForMessage(runtime.env, chatId, replyId, reply.sender_id));
      runtime.context.waitUntil(Promise.allSettled(pushes));
    }
    return json({ message: messageJson(row, userId), reply: reply ? messageJson(reply, userId) : null, duplicate:false }, 201);
  }

  async function sendMessage(request, db, chatId, user, runtime = null) {
    if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    const blocked = await blockedResponse(db, chatId, user.id);
    if (blocked) return blocked;
    const payload = await request.json().catch(() => ({}));
    const body = String(payload.body || '').trim();
    if (!body && !Number.isInteger(payload.reply_to_id)) return json({ error: 'Сообщение не может быть пустым' }, 400);
    if (exceedsMessageLimit(body)) return json({ error: 'Сообщение длиннее 12000 символов' }, 400);
    const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
    const existing = await findPublished(db, user.id, clientId);
    if (existing) return duplicateResponse(existing, user.id);
    const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
    const replyQuote = String(payload.reply_quote || '');
    const error = await replyError(db, chatId, replyToId, replyQuote, replyQuoteMatches);
    if (error) return json({error}, 400);
    const createdAt = new Date().toISOString();
    const result = await db.prepare("INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, reply_to_id, reply_quote, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?, ?, ?)")
      .bind(chatId, user.id, body, replyToId, replyQuote, clientId, createdAt).run();
    return completeSend(db, user.id, chatId, clientId, result, createdAt, body, runtime);
  }

  async function forwardMessage(request, db, messageId, user, runtime = null) {
    const payload = await request.json().catch(() => ({}));
    const targetChatId = Number.isInteger(payload.chat_id) ? payload.chat_id : 0;
    if (!targetChatId || !await isMember(db, targetChatId, user.id)) return json({ error: 'Чат для пересылки не найден' }, 404);
    const blocked = await blockedResponse(db, targetChatId, user.id);
    if (blocked) return blocked;
    const source = await db.prepare(`
      SELECT m.* FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id
      WHERE m.id = ? AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
        AND m.deleted_at IS NULL AND m.kind != 'system'
    `).bind(messageId, user.id).first();
    if (!source) return json({ error: 'Сообщение для пересылки не найдено' }, 404);
    const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
    const existing = await findPublished(db, user.id, clientId);
    if (existing) return duplicateResponse(existing, user.id, true);
    const createdAt = new Date().toISOString();
    // Do the Saved check and insert in one D1 statement. Ordinary forward
    // destinations are still allowed to receive the same message repeatedly.
    const savedMatch = `SELECT copy.id FROM chats saved JOIN messages copy ON copy.chat_id = saved.id
      WHERE saved.id = ? AND saved.saved_owner_id = ? AND copy.sender_id = ?
        AND copy.forwarded_from_id = ? AND copy.deleted_at IS NULL AND copy.edited_at IS NULL`;
    const match = [targetChatId, user.id, user.id, messageId];
    const result = await db.prepare(`
      INSERT OR IGNORE INTO messages
        (chat_id, sender_id, body, kind, forwarded_from_id, attachment_id, transcript, client_id, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (${savedMatch})
    `).bind(targetChatId, user.id, source.body, source.kind, messageId, source.attachment_id, source.transcript || '',
      clientId, createdAt, ...match).run();
    if (!result.meta.changes) {
      const row = await db.prepare(messageSql(`m.id = (${savedMatch} ORDER BY copy.id DESC LIMIT 1)`)).bind(...match).first()
        || await findPublished(db, user.id, clientId);
      return row ? duplicateResponse(row, user.id, true) : json({error: 'Избранное изменилось. Повторите действие.'}, 409);
    }
    const id = result.meta.last_row_id;
    await db.prepare(`
      INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position)
      SELECT ?, attachment_id, position FROM message_attachments WHERE message_id = ?
    `).bind(id, messageId).run();
    await notifyMembers(db, targetChatId, id, user.id, createdAt);
    const row = await db.prepare(messageSql('m.id = ?')).bind(id).first();
    if (runtime?.context && runtime?.env) runtime.context.waitUntil(sendPushForMessage(runtime.env, targetChatId, id, user.id));
    return json({ message: messageJson(row, user.id), duplicate:false }, 201);
  }

  async function sendProviderMedia(request, db, chatId, user, runtime = null) {
    if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    const blocked = await blockedResponse(db, chatId, user.id);
    if (blocked) return blocked;
    const payload = await request.json().catch(() => ({}));
    if (!['giphy', 'takt'].includes(payload.provider)) return json({ error: 'Неизвестный каталог медиа' }, 400);
    const body = payload.provider === 'takt'
      ? payload.kind === 'sticker' && heroStickerMedia(String(payload.provider_id || '')) ? STICKER_PREFIX + payload.provider_id : null
      : providerMediaBody(
      String(payload.kind || ''), String(payload.provider_id || ''), String(payload.url || ''),
      payload.preview_url, payload.title, payload.width, payload.height,
    );
    if (!body) return json({ error: 'Некорректная ссылка на GIF или стикер' }, 400);
    const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
    const existing = await findPublished(db, user.id, clientId);
    if (existing) return duplicateResponse(existing, user.id);
    const createdAt = new Date().toISOString();
    const result = await db.prepare("INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
      .bind(chatId, user.id, body, clientId, createdAt).run();
    return completeSend(db, user.id, chatId, clientId, result, createdAt, 'GIF', runtime);
  }

  return { sendMessage, sendProviderMedia, forwardMessage };
}
