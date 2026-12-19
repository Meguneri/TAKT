import { exceedsMessageLimit, replyError } from './message-content.mjs';

export function createMessageActions({
  json, isMember, blockedResponse, messageSql, messageJson, pinnedMessagesForChat, replyQuoteMatches,
  providerMediaFromBody, ALLOWED_REACTIONS, normalizeReminder, emitChatEvent, emitDraftEvent,
}) {
  async function updateMessage(request, db, messageId, user) {
    const current = await db.prepare('SELECT chat_id, sender_id, body, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
    if (!current || current.sender_id !== user.id || !await isMember(db, current.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
    if (current.deleted_at) return json({ error: 'Удалённое сообщение нельзя изменить' }, 409);
    if (providerMediaFromBody(current.body)) return json({ error: 'GIF и стикеры нельзя изменить как текст' }, 409);
    const payload = await request.json().catch(() => ({}));
    const body = String(payload.body || '').trim();
    if (!body || exceedsMessageLimit(body)) return json({ error: 'Текст должен содержать от 1 до 12000 символов' }, 400);
    const editedAt = new Date().toISOString();
    await db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ? AND sender_id = ?').bind(body, editedAt, messageId, user.id).run();
    await emitChatEvent(db, current.chat_id, 'chat', { action: 'message-edited', message_id: messageId });
    const row = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
    return json({ message: messageJson(row, user.id) });
  }

  async function updatePinnedMessage(request, db, messageId, user) {
    const message = await db.prepare('SELECT id, chat_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
    if (!message || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
    const blocked = await blockedResponse(db, message.chat_id, user.id);
    if (blocked) return blocked;
    if (message.deleted_at) return json({ error: 'Удалённое сообщение нельзя закрепить' }, 409);
    let changed = 0;
    const action = request.method === 'PUT' ? 'message-pinned' : 'message-unpinned';
    if (request.method === 'PUT') {
      // Count and insert in the same statement so two simultaneous pins
      // cannot exceed the cap. Re-pinning an existing message is idempotent.
      const result = await db.prepare(`INSERT OR IGNORE INTO chat_pinned_messages
        (chat_id, message_id, pinned_by, pinned_at)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM chat_pinned_messages WHERE chat_id = ?) < 50`)
        .bind(message.chat_id, messageId, user.id, new Date().toISOString(), message.chat_id).run();
      changed = result.meta.changes;
      if (!changed) {
        const existing = await db.prepare('SELECT 1 AS ok FROM chat_pinned_messages WHERE chat_id = ? AND message_id = ?')
          .bind(message.chat_id, messageId).first();
        if (!existing) return json({ error: 'В чате уже закреплено максимальное число сообщений' }, 409);
      }
    } else {
      const result = await db.prepare('DELETE FROM chat_pinned_messages WHERE chat_id = ? AND message_id = ?')
        .bind(message.chat_id, messageId).run();
      changed = result.meta.changes;
    }
    if (changed) await emitChatEvent(db, message.chat_id, 'chat', { action, message_id: messageId });
    return json({
      ok: true,
      pinned: request.method === 'PUT',
      pinned_messages: await pinnedMessagesForChat(db, message.chat_id, user.id),
    });
  }

  async function deleteMessage(db, messageId, user) {
    const current = await db.prepare('SELECT chat_id, sender_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
    if (!current || current.sender_id !== user.id || !await isMember(db, current.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
    if (!current.deleted_at) {
      const deletedAt = new Date().toISOString();
      await db.batch([
        db.prepare("UPDATE messages SET body = '', transcript = '', deleted_at = ?, edited_at = NULL WHERE id = ?").bind(deletedAt, messageId),
        db.prepare('DELETE FROM message_reactions WHERE message_id = ?').bind(messageId),
        db.prepare('DELETE FROM chat_pinned_messages WHERE message_id = ?').bind(messageId),
        db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id = ?").bind(messageId),
      ]);
      await emitChatEvent(db, current.chat_id, 'chat', { action: 'message-deleted', message_id: messageId });
    }
    return json({ ok: true, id: messageId });
  }

  // Resolve bookmarks privately, outside shared history and realtime events.
  async function savedMessage(db, messageId, user, expectedCopy) {
    const remove = expectedCopy !== undefined;
    const lookup = `SELECT copy.id FROM chats saved
      JOIN chat_members member ON member.chat_id = saved.id AND member.user_id = saved.saved_owner_id
      JOIN messages copy ON copy.chat_id = saved.id AND copy.sender_id = saved.saved_owner_id
      WHERE saved.saved_owner_id = ? AND member.removed_at IS NULL AND member.trashed_at IS NULL
        AND copy.forwarded_from_id = ? AND copy.deleted_at IS NULL AND copy.edited_at IS NULL`;
    const row = await db.prepare(`${lookup} ORDER BY copy.id DESC LIMIT 1`).bind(user.id, messageId).first();
    const latest = row?.id ?? null;
    if (!remove || !row) return json({copy_id: latest}, 200, {'Cache-Control': 'private, no-store'});
    if (latest !== expectedCopy) return json({error: 'Избранное изменилось. Откройте меню ещё раз.', copy_id: latest}, 409);
    // One D1 transaction regardless of the number of legacy duplicates.
    // Recheck ownership and edits inside the batch. Newer bookmarks and
    // personal notes are never targets of a stale remove action.
    const ids = `(${lookup} AND copy.id <= ?)`;
    const args = [user.id, messageId, expectedCopy];
    const now = new Date().toISOString();
    await db.batch([
      db.prepare(`DELETE FROM message_reactions WHERE message_id IN ${ids}`).bind(...args),
      db.prepare(`DELETE FROM chat_pinned_messages WHERE message_id IN ${ids}`).bind(...args),
      db.prepare(`UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id IN ${ids}`).bind(...args),
      db.prepare(`INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at)
        SELECT ?, chat_id, 'chat', json_object('action','message-deleted','message_id',id), ?
        FROM messages WHERE id IN ${ids}`).bind(user.id, now, ...args),
      db.prepare(`UPDATE messages SET body = '', transcript = '', deleted_at = ? WHERE id IN ${ids}`).bind(now, ...args),
    ]);
    return json({copy_id: null});
  }

  async function reportMessage(request, db, messageId, user) {
    const message = await db.prepare(`
      SELECT messages.id, messages.chat_id, messages.sender_id, messages.body,
             messages.kind, messages.deleted_at
      FROM messages JOIN chat_members membership ON membership.chat_id = messages.chat_id
      WHERE messages.id = ? AND membership.user_id = ?
        AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
    `).bind(messageId, user.id).first();
    if (!message || message.deleted_at) return json({ error: 'Сообщение не найдено' }, 404);
    if (Number(message.sender_id) === Number(user.id) || message.kind === 'system') {
      return json({ error: 'На это сообщение нельзя пожаловаться' }, 409);
    }
    const payload = await request.json().catch(() => ({}));
    const reason = String(payload.reason || '').trim().toLowerCase();
    const details = String(payload.details || '').trim();
    if (!['spam', 'scam', 'harassment', 'other'].includes(reason)) return json({ error: 'Выберите причину жалобы' }, 400);
    if (details.length > 500) return json({ error: 'Комментарий должен быть не длиннее 500 символов' }, 400);
    const existing = await db.prepare("SELECT id FROM abuse_reports WHERE reporter_id = ? AND message_id = ? AND status = 'open'")
      .bind(user.id, messageId).first();
    if (existing) return json({ ok: true, report_id: existing.id, status: 'open', duplicate: true });
    const excerpt = String(message.body || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const result = await db.prepare(`
      INSERT INTO abuse_reports
        (reporter_id, chat_id, message_id, subject_user_id, message_excerpt,
         reason, details, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `).bind(user.id, message.chat_id, messageId, message.sender_id, excerpt, reason, details, new Date().toISOString()).run();
    return json({ ok: true, report_id: result.meta.last_row_id, status: 'open', duplicate: false }, 201);
  }

  async function toggleReaction(request, db, messageId, user) {
    const message = await db.prepare('SELECT chat_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
    if (!message || message.deleted_at || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
    const blocked = await blockedResponse(db, message.chat_id, user.id);
    if (blocked) return blocked;
    const payload = await request.json().catch(() => ({}));
    const emoji = String(payload.emoji || '');
    if (!ALLOWED_REACTIONS.has(emoji)) return json({ error: 'Эта реакция недоступна' }, 400);
    const existing = await db.prepare('SELECT 1 AS ok FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').bind(messageId, user.id, emoji).first();
    const desired = typeof payload.active === 'boolean' ? payload.active : !existing;
    if (!desired && existing) await db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').bind(messageId, user.id, emoji).run();
    if (desired && !existing) await db.prepare('INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').bind(messageId, user.id, emoji, new Date().toISOString()).run();
    await emitChatEvent(db, message.chat_id, 'chat', { action: 'reaction', message_id: messageId });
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
    // Scope to the selected message. Concurrent clients cannot consume a
    // different pending reminder or create two new copies of this one.
    const match = `SELECT id FROM inbox_items WHERE user_id=? AND chat_id=? AND message_id=?
      AND status IN ('active','later') ORDER BY id DESC LIMIT 1`;
    const keys = [user.id, message.chat_id, messageId];
    const added = await db.prepare(`
      INSERT INTO inbox_items(user_id, chat_id, message_id, kind, status, remind_at, note, created_at)
      SELECT ?, ?, ?, 'reply', 'later', ?, ?, ? WHERE NOT EXISTS (${match}) RETURNING id
    `).bind(...keys, remindAt, note, new Date().toISOString(), ...keys).first();
    const item = added || await db.prepare(`
      UPDATE inbox_items SET status='later', remind_at=?, note=? WHERE id=(${match}) RETURNING id
    `).bind(remindAt, note, ...keys).first();
    if (!item) return json({ error: 'Напоминание изменилось. Повторите действие.' }, 409);
    return json({ ok: true, id: item.id, status: 'later', remind_at: remindAt }, added ? 201 : 200);
  }

  async function saveDraft(request, db, chatId, user) {
    if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    const payload = await request.json().catch(() => ({}));
    const body = String(payload.body || '');
    if (exceedsMessageLimit(body)) return json({ error: 'Черновик длиннее 12000 символов' }, 400);
    const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
    const replyQuote = String(payload.reply_quote || '');
    const error = await replyError(db, chatId, replyToId || null, replyQuote, replyQuoteMatches, 'Исходное сообщение не найдено');
    if (error) return json({error}, 400);
    if (!body.trim() && !replyToId) {
      await db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(user.id, chatId).run();
      const eventCursor = await emitDraftEvent(db, chatId, user.id);
      return json({ ok: true, deleted: true, event_cursor: eventCursor });
    }
    const updatedAt = new Date().toISOString();
    await db.prepare(`
      INSERT INTO drafts (user_id, chat_id, body, reply_to_id, reply_quote, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, chat_id) DO UPDATE SET body = excluded.body,
        reply_to_id = excluded.reply_to_id, reply_quote = excluded.reply_quote, updated_at = excluded.updated_at
    `).bind(user.id, chatId, body, replyToId, replyQuote, updatedAt).run();
    const eventCursor = await emitDraftEvent(db, chatId, user.id, body, replyToId, replyQuote);
    return json({ ok: true, chat_id: chatId, updated_at: updatedAt, event_cursor: eventCursor });
  }

  async function deleteDraft(db, chatId, user) {
    await db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(user.id, chatId).run();
    const eventCursor = await emitDraftEvent(db, chatId, user.id);
    return json({ ok: true, event_cursor: eventCursor });
  }

  return { updateMessage, updatePinnedMessage, deleteMessage, savedMessage, reportMessage, toggleReaction, postponeMessage, saveDraft, deleteDraft };
}
