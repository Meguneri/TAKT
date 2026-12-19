export function createConversationReads({
  json, isMember, messageSql, messageJson, extractMessageLinks, heroStickerSql, chatEventStatements,
  recordDeliveryLatencyBatch, chatForUser, pinnedMessagesForChat,
}) {
  async function sharedMessages(db, chatId, user, params) {
    if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    const kind = params.get('kind') || 'media';
    const before = Number(params.get('before') || 0);
    const limit = Number(params.get('limit') || 30);
    if (!['media', 'photos', 'videos', 'gifs', 'stickers', 'files', 'links'].includes(kind) || !Number.isSafeInteger(before) || before < 0
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) return json({ error: 'Некорректные параметры раздела' }, 400);
    let category;
    if (kind === 'links') {
      category = "(m.body LIKE '%.%' OR lower(m.body) LIKE '%http://%' OR lower(m.body) LIKE '%https://%') AND substr(m.body, 1, 15) != '__TAKT_GIPHY__:'";
    } else {
      const visual = ({photos:"(shared.content_type LIKE 'image/%' AND shared.content_type != 'image/gif')",
        videos:"shared.content_type LIKE 'video/%'", gifs:"shared.content_type = 'image/gif'", stickers:'0'})[kind]
        || "(shared.content_type LIKE 'image/%' OR shared.content_type LIKE 'video/%')";
      category = `EXISTS (SELECT 1 FROM attachments shared WHERE
        (shared.id = m.attachment_id OR shared.id IN (SELECT attachment_id FROM message_attachments WHERE message_id = m.id))
        AND ${kind === 'files' ? 'NOT ' : ''}${visual})`;
      if (kind === 'media') category = `(${category} OR substr(m.body, 1, 15) = '__TAKT_GIPHY__:')`;
      else if (kind === 'gifs' || kind === 'stickers') {
        const providerKind = `CASE
          WHEN substr(m.body, 1, 17) = '__TAKT_GIPHY__:2:' AND json_valid(substr(m.body, 18))
            THEN json_extract(substr(m.body, 18), '$.kind')
          WHEN substr(m.body, 1, 21) = '__TAKT_GIPHY__:1:gif:' THEN 'gif'
          WHEN substr(m.body, 1, 25) = '__TAKT_GIPHY__:1:sticker:' THEN 'sticker'
          ELSE '' END`;
        category = `(${category} OR (substr(m.body, 1, 15) = '__TAKT_GIPHY__:' AND (${providerKind}) = '${kind === 'gifs' ? 'gif' : 'sticker'}'))`;
      }
    }
    if (['media', 'stickers'].includes(kind)) category = `(${category} OR ${heroStickerSql})`;
    const bounds = "m.chat_id = ? AND m.deleted_at IS NULL" + (before ? " AND m.id < ?" : "");
    const bindings = before ? [chatId, before] : [chatId];
    const where = `${bounds} AND ${category}`;
    if (kind === 'links') {
      const { results: candidates } = await db.prepare(`SELECT m.id, m.body FROM messages m INDEXED BY idx_messages_chat_id JOIN users u ON u.id = m.sender_id
        WHERE ${where} ORDER BY m.id DESC LIMIT 501`).bind(...bindings).all();
      const ids = []; let examined = 0;
      for (const candidate of candidates.slice(0, 500)) {
        examined++;
        if (extractMessageLinks(candidate.body, 1).length) {
          ids.push(candidate.id);
          if (ids.length >= limit) break;
        }
      }
      const page = ids.length ? (await db.prepare(`${messageSql(`${bounds} AND m.id IN (${ids.map(() => '?').join(', ')})`)} ORDER BY m.id DESC`)
        .bind(...bindings, ...ids).all()).results : [];
      return json({
        messages: page.map(row => messageJson(row, user.id)),
        next_before: examined < candidates.length ? candidates[examined - 1].id : null,
      });
    }
    const rows = await db.prepare(`${messageSql(where)} ORDER BY m.id DESC LIMIT ?`).bind(...bindings, limit + 1).all();
    const page = rows.results.slice(0, limit);
    return json({ messages: page.map((row) => messageJson(row, user.id)), next_before: rows.results.length > limit ? page.at(-1).id : null });
  }

  async function messages(db, chatId, user, markRead = false, focusId = 0, beforeId = 0, throughId = null, pageLimit = 500, afterId = 0, completeOnly = false, ackOnly = false) {
    if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    if (!Number.isSafeInteger(focusId) || focusId < 0 || !Number.isSafeInteger(beforeId) || beforeId < 0
      || !Number.isSafeInteger(afterId) || afterId < 0 || [focusId, beforeId, afterId].filter(Boolean).length > 1
      || (throughId !== null && (!Number.isSafeInteger(throughId) || throughId < 0))
      || !Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 500) return json({ error: 'Некорректное сообщение' }, 400);
    if (focusId && !await db.prepare('SELECT 1 FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL').bind(focusId, chatId).first()) {
      return json({ error: 'Сообщение больше недоступно' }, 404);
    }
    if (markRead && !focusId && !beforeId) {
      const readAt = new Date().toISOString();
      const previousRead = await db.prepare('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = ?')
        .bind(user.id, chatId).first();
      const latest = await db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE chat_id = ?').bind(chatId).first();
      const readThrough = throughId === null ? Number(latest?.id || 0) : Math.min(throughId, Number(latest?.id || 0));
      const newlyDelivered = await db.prepare(
        'SELECT created_at FROM messages INDEXED BY idx_messages_chat_id WHERE chat_id = ? AND id <= ? AND sender_id != ? AND delivered_at IS NULL'
      ).bind(chatId, readThrough, user.id).all();
      const readEvents = readThrough > Number(previousRead?.last_read_message_id || 0)
        ? await chatEventStatements(db, chatId, 'read', {
          user_id: user.id, last_read_message_id: readThrough, read_at: readAt,
        }) : [];
      await db.batch([
        db.prepare('UPDATE messages INDEXED BY idx_messages_chat_id SET delivered_at = COALESCE(delivered_at, ?), read_at = COALESCE(read_at, ?) WHERE chat_id = ? AND id <= ? AND sender_id != ? AND read_at IS NULL')
          .bind(readAt, readAt, chatId, readThrough, user.id),
        db.prepare(`
          INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, chat_id) DO UPDATE SET
            last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
            updated_at = excluded.updated_at
        `).bind(user.id, chatId, readThrough, readAt),
        db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE user_id = ? AND chat_id = ? AND status = 'active' AND kind <> 'reminder' AND (message_id IS NULL OR message_id <= ?)")
          .bind(user.id, chatId, readThrough),
        ...readEvents,
      ]);
      await recordDeliveryLatencyBatch(db, newlyDelivered.results, readAt);
      if (ackOnly && throughId !== null && !afterId) return json({ok: true});
    }
    // An indexed existence check here keeps empty pin lists from adding a
    // separate trip to D1. The hint is internal, not part of the chat API.
    const chat = await db.prepare(`SELECT id, title, kind, avatar, accent, muted, saved_owner_id, feed_key,
      EXISTS(SELECT 1 FROM chat_pinned_messages pin WHERE pin.chat_id = chats.id) AS has_pins
      FROM chats WHERE id = ?`).bind(chatId).first();
    if (!chat) return json({ error: 'Диалог не найден' }, 404);
    const { has_pins, ...rawChat } = chat;
    const bounds = 'm.chat_id = ? AND m.deleted_at IS NULL';
    let rows, nextBefore = null, nextAfter = null;
    if (focusId) {
      const older = await db.prepare(`${messageSql(`${bounds} AND m.id <= ?`)} ORDER BY m.id DESC LIMIT 32`).bind(chatId, focusId).all();
      const newer = await db.prepare(`${messageSql(`${bounds} AND m.id > ?`)} ORDER BY m.id LIMIT 31`).bind(chatId, focusId).all();
      rows = [...older.results.slice(0, 31).reverse(), ...newer.results.slice(0, 30)];
      if (older.results.length > 31) nextBefore = rows[0].id;
      if (newer.results.length > 30) nextAfter = rows.at(-1).id;
    } else if (afterId) {
      if (completeOnly) {
        const available = await db.prepare('SELECT id FROM messages INDEXED BY idx_messages_chat_id WHERE chat_id = ? AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT ?')
          .bind(chatId, afterId, pageLimit + 1).all();
        if (available.results.length > pageLimit) {
          rows = [];
          nextAfter = available.results[pageLimit - 1].id;
        }
      }
      if (!rows) {
        const forward = await db.prepare(`${messageSql(`${bounds} AND m.id > ?`)} ORDER BY m.id LIMIT ?`)
          .bind(chatId, afterId, pageLimit + 1).all();
        const more = forward.results.length > pageLimit;
        rows = completeOnly && more ? [] : forward.results.slice(0, pageLimit);
        if (more) nextAfter = forward.results[pageLimit - 1].id;
      }
      if (rows.length && await db.prepare('SELECT 1 FROM messages INDEXED BY idx_messages_chat_id WHERE chat_id = ? AND deleted_at IS NULL AND id < ? LIMIT 1')
        .bind(chatId, rows[0].id).first()) nextBefore = rows[0].id;
    } else {
      const where = beforeId ? `${bounds} AND m.id < ?` : bounds;
      const bindings = beforeId ? [chatId, beforeId, pageLimit + 1] : [chatId, pageLimit + 1];
      const latest = await db.prepare(`${messageSql(where)} ORDER BY m.id DESC LIMIT ?`).bind(...bindings).all();
      rows = latest.results.slice(0, pageLimit).reverse();
      if (latest.results.length > pageLimit) nextBefore = rows[0].id;
    }
    return json({
      chat: await chatForUser(db, rawChat, user.id),
      messages: rows.map((row) => messageJson(row, user.id)),
      pinned_messages: has_pins ? await pinnedMessagesForChat(db, chatId, user.id) : [],
      focus_message_id: focusId,
      next_before: nextBefore,
      next_after: nextAfter,
    });
  }

  async function chatSummary(db, chatId, user) {
    if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    // Summaries need only excerpt fields. Avoid presence, reactions, album,
    // and reply lookups for each of the last 120 visible messages.
    const { results } = await db.prepare(`
      SELECT m.id, m.body, m.transcript, m.attachment_id, m.created_at, u.display_name, a.original_name
      FROM messages m JOIN users u ON u.id = m.sender_id
      LEFT JOIN attachments a ON a.id = m.attachment_id
      WHERE m.chat_id = ? AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 120
    `).bind(chatId).all();
    const decisions = [], actions = [], files = [];
    const selected = new Set();
    for (const row of results) {
      if (decisions.length === 4 && actions.length === 4 && files.length === 4) break;
      const text = `${row.body || ''} ${row.transcript || ''}`;
      const decision = decisions.length < 4 && /решил|договор|перенос|утверд|выбра|итог|будет/i.test(text);
      const action = actions.length < 4 && /\?|нужно|пожалуйста|пришл|проверь|ответ|подтверд|сдела/i.test(text);
      const file = files.length < 4 && row.attachment_id;
      if (!decision && !action && !file) continue;
      const item = { message_id: row.id, text: String(row.transcript || row.body || row.original_name || '').slice(0, 240),
        sender: row.display_name, created_at: row.created_at };
      if (decision) decisions.push(item);
      if (action) actions.push(item);
      if (file) files.push(item);
      selected.add(row.id);
    }
    return json({
      generated_at: new Date().toISOString(),
      source_count: results.length,
      decisions: decisions.reverse(),
      actions: actions.reverse(),
      files: files.reverse(),
      other_count: results.length - selected.size,
      method: 'extractive',
    });
  }
  return { messages, sharedMessages, chatSummary };
}
