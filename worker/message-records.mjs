export const messageSql = (where, chatPage = false) => `
  SELECT m.*, u.username, u.display_name, u.avatar, u.bio, u.last_seen, u.platform_user_id AS sender_platform_user_id,
         EXISTS(SELECT 1 FROM user_presence_sessions presence WHERE presence.user_id = u.id AND presence.active_until > CAST(strftime('%s', 'now') AS INTEGER)) AS sender_online,
         a.original_name, a.content_type,
         a.size AS attachment_size, a.kind AS attachment_kind,
         a.width AS attachment_width, a.height AS attachment_height, a.spoiler AS attachment_spoiler,
         quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
         quoted_sender.display_name AS reply_sender,
         quoted.attachment_id AS reply_attachment_id,
         quoted_attachment.original_name AS reply_original_name,
         quoted_attachment.content_type AS reply_content_type,
         quoted_attachment.size AS reply_attachment_size,
         quoted_attachment.kind AS reply_attachment_kind,
         quoted_attachment.width AS reply_attachment_width,
         quoted_attachment.height AS reply_attachment_height, quoted_attachment.spoiler AS reply_attachment_spoiler,
         forwarded_sender.display_name AS forwarded_sender,
         CASE WHEN m.forwarded_from_id IS NOT NULL AND m.deleted_at IS NULL AND forwarded.deleted_at IS NULL
              AND EXISTS (
                SELECT 1 FROM chats saved
                JOIN chat_members origin ON origin.user_id = saved.saved_owner_id AND origin.chat_id = forwarded.chat_id
                WHERE saved.id = m.chat_id AND saved.saved_owner_id = m.sender_id
                  AND origin.trashed_at IS NULL AND origin.removed_at IS NULL
              ) THEN forwarded.chat_id END AS saved_source_chat_id,
         COALESCE((
           SELECT json_group_array(json_object(
             'id', grouped.id, 'name', grouped.original_name,
             'content_type', grouped.content_type, 'size', grouped.size,
             'kind', grouped.kind, 'width', grouped.width, 'height', grouped.height, 'spoiler', grouped.spoiler
           ))
           FROM (
             SELECT grouped_attachment.*
             FROM message_attachments grouped_link
             JOIN attachments grouped_attachment ON grouped_attachment.id = grouped_link.attachment_id
             WHERE grouped_link.message_id = m.id
             ORDER BY grouped_link.position, grouped_attachment.id
           ) AS grouped
         ), '[]') AS attachments_json,
         CASE WHEN quoted.id IS NULL OR quoted.deleted_at IS NOT NULL THEN '[]' ELSE COALESCE((
           SELECT json_group_array(json_object(
             'id', grouped.id, 'name', grouped.original_name,
             'content_type', grouped.content_type, 'size', grouped.size,
             'kind', grouped.kind, 'width', grouped.width, 'height', grouped.height, 'spoiler', grouped.spoiler
           ))
           FROM (
             SELECT grouped_attachment.*
             FROM message_attachments grouped_link
             JOIN attachments grouped_attachment ON grouped_attachment.id = grouped_link.attachment_id
             WHERE grouped_link.message_id = quoted.id
             ORDER BY grouped_link.position, grouped_attachment.id
           ) AS grouped
         ), '[]') END AS reply_attachments_json,
         COALESCE((SELECT json_group_array(json_object('emoji', r.emoji, 'user_id', r.user_id, 'display_name', reactor.display_name, 'avatar', reactor.avatar))
                   FROM message_reactions r JOIN users reactor ON reactor.id = r.user_id WHERE r.message_id = m.id), '[]') AS reactions_json
  FROM messages m ${chatPage ? 'INDEXED BY idx_messages_chat_id' : ''} JOIN users u ON u.id = m.sender_id
  LEFT JOIN attachments a ON a.id = m.attachment_id
  LEFT JOIN messages quoted ON quoted.id = m.reply_to_id
  LEFT JOIN users quoted_sender ON quoted_sender.id = quoted.sender_id
  LEFT JOIN attachments quoted_attachment ON quoted_attachment.id = quoted.attachment_id
  LEFT JOIN messages forwarded ON forwarded.id = m.forwarded_from_id
  LEFT JOIN users forwarded_sender ON forwarded_sender.id = forwarded.sender_id
  WHERE ${where}`;

// Most rows have no attachments, reactions or reply. Keep that path free
// of JSON parsing and allocate a lookup table only for actual reactions.
function readList(source) {
  if (!source || source === '[]') return [];
  try {
    const list = JSON.parse(source);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function reactionsFor(source, userId) {
  const reactions = readList(source);
  if (!reactions.length) return [];
  const grouped = new Map();
  for (const reaction of reactions) {
    let current = grouped.get(reaction.emoji);
    if (!current) {
      current = { emoji: reaction.emoji, count: 0, mine: false, users: [] };
      grouped.set(reaction.emoji, current);
    }
    current.users.push({ id: Number(reaction.user_id), display_name: reaction.display_name || '', avatar: reaction.avatar || '' });
    current.count++;
    current.mine ||= reaction.user_id === userId;
  }
  return [...grouped.values()];
}

function attachmentList(source) {
  const files = [];
  for (const file of readList(source)) {
    if (!file?.id) continue;
    files.push({
      id: file.id,
      name: file.name || 'Вложение',
      content_type: file.content_type || 'application/octet-stream',
      size: file.size || 0,
      kind: file.kind || 'file',
      width: file.width || null,
      height: file.height || null,
      spoiler: Boolean(file.spoiler),
      url: '/api/attachments/' + file.id,
    });
  }
  return files;
}

export function createMessageRecords({
  TEST_COMPANION_PLATFORM_ID, providerMediaFromBody,
}) {
  function messageJson(row, userId) {
    const media = row.deleted_at ? null : providerMediaFromBody(row.body);
    const hasReply = row.reply_to_id && !row.reply_deleted_at;
    const replyMedia = hasReply ? providerMediaFromBody(row.reply_body) : null;
    // Older rows use a single attachment FK. Prefer ordered album links when present.
    const attachments = row.deleted_at ? [] : attachmentList(row.attachments_json);
    if (!row.deleted_at && !attachments.length && row.attachment_id) attachments.push({
      id: row.attachment_id,
      name: row.original_name,
      content_type: row.content_type,
      size: row.attachment_size,
      kind: row.attachment_kind,
      width: row.attachment_width || null,
      height: row.attachment_height || null, spoiler: Boolean(row.attachment_spoiler),
      url: `/api/attachments/${row.attachment_id}`,
    });
    const replyAttachments = hasReply ? attachmentList(row.reply_attachments_json) : [];
    if (hasReply && !replyAttachments.length && row.reply_attachment_id) replyAttachments.push({
      id: row.reply_attachment_id,
      name: row.reply_original_name || 'Вложение',
      content_type: row.reply_content_type || 'application/octet-stream',
      size: row.reply_attachment_size || 0,
      kind: row.reply_attachment_kind || 'file',
      width: row.reply_attachment_width || null,
      height: row.reply_attachment_height || null, spoiler: Boolean(row.reply_attachment_spoiler),
      url: `/api/attachments/${row.reply_attachment_id}`,
    });
    return {
      id: row.id,
      chat_id: row.chat_id,
      body: row.deleted_at ? '' : (media ? (media.kind === 'sticker' ? 'Стикер' : 'GIF') : row.body),
      kind: row.kind,
      reply_to_id: row.reply_to_id,
      created_at: row.created_at,
      delivered_at: row.delivered_at,
      read_at: row.read_at,
      edited_at: row.edited_at,
      deleted_at: row.deleted_at,
      deleted: Boolean(row.deleted_at),
      transcript: row.deleted_at ? '' : (row.transcript || ''),
      mine: row.sender_id === userId,
      sender_id: row.sender_id,
      sender: row.display_name,
      username: row.username,
      bio: row.bio || '',
      last_seen: row.last_seen || null,
      online: row.sender_platform_user_id === TEST_COMPANION_PLATFORM_ID || Boolean(row.sender_online),
      avatar: row.avatar,
      client_id: row.client_id || null,
      forward: row.forwarded_from_id ? {
        id: row.forwarded_from_id, sender: row.forwarded_sender,
        ...(row.sender_id === userId && row.saved_source_chat_id != null ? { chat_id: row.saved_source_chat_id } : {}),
      } : null,
      reply: hasReply ? {
        id: row.reply_to_id,
        ...(row.reply_quote ? {quote: row.reply_quote} : {}),
        body: replyMedia ? (replyMedia.kind === 'sticker' ? 'Стикер' : 'GIF') : row.reply_body,
        sender: row.reply_sender,
        attachment: replyAttachments[0] || null,
        attachments: replyAttachments,
        media: replyMedia,
      } : null,
      media,
      attachment: attachments[0] || null,
      attachments,
      reactions: reactionsFor(row.reactions_json, userId),
    };
  }

  async function pinnedMessagesForChat(db, chatId, userId) {
    // Read pins and message contents in one snapshot, with one D1 round trip.
    const { results } = await db.prepare(`SELECT item.*, pin.pinned_by, pin.pinned_at
      FROM chat_pinned_messages pin
      JOIN (${messageSql('m.deleted_at IS NULL')}) item ON item.id = pin.message_id AND item.chat_id = pin.chat_id
      WHERE pin.chat_id = ?
      ORDER BY pin.pinned_at DESC, pin.message_id DESC LIMIT 50`).bind(chatId).all();
    return results.map(row => ({ ...messageJson(row, userId), pinned_by: row.pinned_by, pinned_at: row.pinned_at }));
  }

  return { messageJson, pinnedMessagesForChat };
}
