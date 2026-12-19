export function createMessageFanout({
  messageSql, messageJson, messagePreviewSlice, providerMediaFromBody, systemEventLabel, chatEventStatements,
}) {
  async function notifyMembers(db, chatId, messageId, senderId, createdAt) {
    // The trigger creates one pending marker per message. Every write below
    // checks that marker, and the same D1 batch consumes it after publishing.
    const inboxStatement = db.prepare(`
      INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at)
      SELECT cm.user_id, ?, ?, 'reply', 'active', ?
      FROM chat_members cm
      JOIN chats c ON c.id = cm.chat_id
      JOIN users recipient ON recipient.id = cm.user_id
      JOIN messages incoming ON incoming.id = ?
      LEFT JOIN messages quoted ON quoted.id = incoming.reply_to_id
      WHERE cm.chat_id = ? AND cm.user_id != ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
        AND EXISTS (SELECT 1 FROM message_fanout_pending WHERE message_id = ?)
        AND NOT EXISTS (
          SELECT 1 FROM chat_read_state read_state
          WHERE read_state.chat_id = cm.chat_id AND read_state.user_id = cm.user_id
            AND read_state.last_read_message_id >= ?
        )
        AND (
          c.feed_key IS NULL AND (c.kind = 'direct'
            OR quoted.sender_id = cm.user_id
            OR instr(lower(incoming.body), '@' || lower(recipient.username)) > 0)
        )
      ON CONFLICT(user_id, chat_id) WHERE status = 'active' AND kind <> 'reminder'
      DO UPDATE SET message_id = excluded.message_id, kind = excluded.kind,
                    created_at = excluded.created_at, remind_at = NULL, note = ''
    `).bind(chatId, messageId, createdAt, messageId, chatId, senderId, messageId, messageId);
    const message = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
    const serialized = message ? messageJson(message, senderId) : null;
    const media = serialized?.media || providerMediaFromBody(message?.body || '');
    const messageLabel = systemEventLabel(message?.body || '');
    const events = await chatEventStatements(db, chatId, 'message', {
      message_id: messageId,
      sender_id: senderId,
      client_id: serialized?.client_id || null,
      sender: message?.display_name || '',
      body: messageLabel || (media ? (media.kind === 'sticker' ? 'Стикер' : 'GIF') : messagePreviewSlice(message?.body)),
      kind: serialized?.kind || 'text',
      avatar: serialized?.avatar || '',
      attachment: serialized?.attachment || null,
      attachments: serialized?.attachments || [],
      media,
      ...(serialized?.reply ? { reply_to_id: serialized.reply.id, reply: {
        id: serialized.reply.id, sender: String(serialized.reply.sender || ''),
        quote: String(serialized.reply.quote || ''),
        body: messagePreviewSlice(serialized.reply.body),
        attachment: serialized.reply.attachment, attachments: serialized.reply.attachments || [],
        media: serialized.reply.media,
      } } : {}),
    }, null, messageId, String(message?.body || ''));
    await db.batch([
      inboxStatement,
      ...events,
      db.prepare('DELETE FROM message_fanout_pending WHERE message_id = ?').bind(messageId),
    ]);
  }

  async function repairPendingMessageFanout(db, message) {
    if (!message) return false;
    const pending = await db.prepare('SELECT created_at FROM message_fanout_pending WHERE message_id = ?').bind(message.id).first();
    if (!pending) return false;
    await notifyMembers(db, message.chat_id, message.id, message.sender_id, pending.created_at);
    return true;
  }

  return { notifyMembers, repairPendingMessageFanout };
}
