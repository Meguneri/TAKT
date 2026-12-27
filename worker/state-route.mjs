export function createStateRoute({
  ensureSavedChat, reactivateDueInbox, appearanceForUser, chatSummaryBatch, chatForUser,
  systemEventLabel, providerMediaFromBody, feedCatalog, json,
}) {
  return async function state(db, user, feedsEnabled = false) {
    await ensureSavedChat(db, user.id);
    const cursorRow = await db.prepare('SELECT COALESCE(MAX(id), 0) AS cursor FROM realtime_events WHERE user_id = ?').bind(user.id).first();
    await reactivateDueInbox(db, user.id);
    // Resolve the list and its related rows in the same database snapshot.
    const [chats, inbox, drafts, callRows, sessions] = await db.batch([
      db.prepare(`
        SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted, c.saved_owner_id, c.feed_key,
               cm.role AS current_role,
               (SELECT COUNT(*) FROM chat_members members WHERE members.chat_id = c.id AND members.removed_at IS NULL) AS member_count,
               m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
               m.sender_id AS last_sender_id, last_sender.display_name AS last_sender,
               last_sent.id AS last_sent_message_id, last_sent.read_at AS last_sent_read_at,
               COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = ? AND i.status = 'active'), 0) AS attention_count,
               COALESCE((
                 SELECT COUNT(*) FROM messages unread INDEXED BY idx_messages_chat_id
                 WHERE unread.chat_id = c.id AND unread.sender_id != ? AND unread.deleted_at IS NULL
                   AND unread.id > COALESCE((
                     SELECT state.last_read_message_id FROM chat_read_state state
                     WHERE state.user_id = ? AND state.chat_id = c.id
                   ), 0)
               ), 0) AS unread_count
        FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
          AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
          ${feedsEnabled ? '' : 'AND c.feed_key IS NULL'}
        -- Match the history and read cursor even if timestamps arrive out of order.
        LEFT JOIN messages m ON m.id = (
          SELECT id FROM messages INDEXED BY idx_messages_chat_id
          WHERE chat_id = c.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1
        )
        LEFT JOIN messages last_sent ON last_sent.id = (
          -- Only the publisher can post to an automatic feed.
          SELECT id FROM messages INDEXED BY idx_messages_chat_id WHERE (c.feed_key IS NULL OR cm.role = 'admin')
            AND chat_id = c.id AND sender_id = ? AND deleted_at IS NULL
          ORDER BY id DESC LIMIT 1
        )
        LEFT JOIN users last_sender ON last_sender.id = m.sender_id
        ORDER BY CASE WHEN c.saved_owner_id = ? THEN 0 ELSE 1 END,
                 COALESCE(m.created_at, c.created_at) DESC, c.id DESC
      `).bind(user.id, user.id, user.id, user.id, user.id, user.id),
      db.prepare(`
        SELECT i.id, i.chat_id, i.message_id, i.kind, i.status, i.remind_at, i.note,
               c.title, c.kind AS chat_kind, c.avatar, c.accent, m.body, m.created_at,
               sender.id AS sender_id, sender.display_name AS sender
        FROM inbox_items i JOIN chats c ON c.id = i.chat_id
        JOIN chat_members cm ON cm.chat_id = i.chat_id AND cm.user_id = i.user_id
          AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
        LEFT JOIN messages m ON m.id = i.message_id AND m.chat_id = i.chat_id
        LEFT JOIN users sender ON sender.id = m.sender_id
        WHERE i.user_id = ? AND i.status IN ('active', 'later')
          ${feedsEnabled ? '' : 'AND c.feed_key IS NULL'}
        ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
      `).bind(user.id),
      db.prepare(`
        SELECT d.chat_id, d.body, d.reply_to_id, d.reply_quote, d.updated_at,
               quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
               sender.display_name AS reply_sender
        FROM drafts d
        LEFT JOIN messages quoted ON quoted.id = d.reply_to_id
        LEFT JOIN users sender ON sender.id = quoted.sender_id
        WHERE d.user_id = ? AND EXISTS (
          SELECT 1 FROM chat_members cm WHERE cm.chat_id = d.chat_id AND cm.user_id = d.user_id
            AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
        ) ${feedsEnabled ? '' : 'AND d.chat_id IN (SELECT id FROM chats WHERE feed_key IS NULL)'}
        ORDER BY d.updated_at DESC
      `).bind(user.id),
      db.prepare(`
        SELECT calls.*, chats.title, chats.kind AS chat_kind, chats.avatar, chats.accent,
               initiator.display_name AS initiator_name
        FROM calls JOIN chats ON chats.id = calls.chat_id
        JOIN chat_members membership ON membership.chat_id = calls.chat_id AND membership.user_id = ?
          AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
        JOIN users initiator ON initiator.id = calls.initiator_id
        ${feedsEnabled ? '' : 'WHERE chats.feed_key IS NULL'}
        ORDER BY calls.created_at DESC LIMIT 25
      `).bind(user.id),
      db.prepare('SELECT COUNT(*) AS total FROM app_sessions WHERE user_id = ? AND revoked_at IS NULL').bind(user.id),
    ]);
    const appearance = await appearanceForUser(db, user.id);
    const summaries = await chatSummaryBatch(db, chats.results, user.id);
    const chatItems = await Promise.all(chats.results.map((row) => chatForUser(db, row, user.id, summaries)));
    const chatsById = new Map(chatItems.map(chat => [Number(chat.id), chat]));
    const inboxItems = inbox.results.map(row => {
      const chat = chatsById.get(Number(row.chat_id));
      const item = chat ? { ...row, title: chat.title, avatar: chat.avatar } : { ...row };
      const itemLabel = systemEventLabel(item.body, user.id);
      const itemMedia = providerMediaFromBody(item.body);
      if (itemLabel) item.body = itemLabel;
      else if (itemMedia) item.body = itemMedia.kind === 'sticker' ? 'Стикер' : 'GIF';
      return item;
    });
    const callItems = callRows.results.map(row => {
      const chat = chatsById.get(Number(row.chat_id));
      return chat ? { ...row, title: chat.title, avatar: chat.avatar } : row;
    });
    const incomingCall = callItems.find((call) => call.status === 'ringing' && call.initiator_id !== user.id) || null;
    return json({
      current_user: user,
      appearance,
      chats: chatItems,
      inbox: inboxItems,
      drafts: drafts.results.map((draft) => ({ ...draft, reply: draft.reply_to_id && !draft.reply_deleted_at ? { id: draft.reply_to_id, body: draft.reply_body, quote: draft.reply_quote || '', media: providerMediaFromBody(draft.reply_body), sender: draft.reply_sender } : null })),
      calls: callItems,
      incoming_call: incomingCall,
      session_count: sessions.results[0].total,
      event_cursor: Number(cursorRow?.cursor || 0),
      ...(feedsEnabled ? { feeds: await feedCatalog(db, user.id) } : {}),
    });
  };
}
