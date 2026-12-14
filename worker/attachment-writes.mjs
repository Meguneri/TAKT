import { exceedsMessageLimit, replyError } from './message-content.mjs';

export async function validatedPreview(file) {
  if (!(file instanceof File) || file.size < 25 || file.size > 512 * 1024) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const tag = (at, count) => String.fromCharCode(...bytes.subarray(at, at + count));
  let width = 0, height = 0, contentType;
  if (bytes[0] === 137 && tag(1, 7) === 'PNG\r\n\x1a\n' && tag(12, 4) === 'IHDR') {
    width = view.getUint32(16); height = view.getUint32(20); contentType = 'image/png';
  } else if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') {
    contentType = 'image/webp';
    if (tag(12, 4) === 'VP8X' && bytes.length >= 30) {
      width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
      height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
    } else if (tag(12, 4) === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
      width = view.getUint16(26, true) & 0x3fff; height = view.getUint16(28, true) & 0x3fff;
    } else if (tag(12, 4) === 'VP8L' && bytes[20] === 0x2f) {
      const size = view.getUint32(21, true);
      width = 1 + (size & 0x3fff); height = 1 + ((size >>> 14) & 0x3fff);
    }
  }
  return width > 0 && height > 0 && width * height <= 1600 * 1600 ? { bytes, contentType } : null;
}

export function createAttachmentWrites({
  json, isMember, blockedResponse, messageSql, messageJson, replyQuoteMatches, sniffRasterAttachmentType,
  notifyMembers, repairPendingMessageFanout, emitChatEvent, respondAsTestCompanion, sendPushForMessage,
}) {
  async function uploadAttachment(request, env, chatId, user, context = null) {
    if (!env.FILES) return json({ error: 'Хранилище файлов не подключено' }, 503);
    if (!await isMember(env.DB, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
    const blocked = await blockedResponse(env.DB, chatId, user.id);
    if (blocked) return blocked;
    const form = await request.formData();
    const clientId = String(form.get('client_id') || '').trim().slice(0, 80) || null;
    const messageClientId = String(form.get('message_client_id') || '').trim().slice(0, 80) || clientId;
    const messageBody = String(form.get('body') || '').trim();
    if (exceedsMessageLimit(messageBody)) return json({ error: 'Сообщение длиннее 12000 символов' }, 400);
    const replyValue = String(form.get('reply_to_id') || '').trim();
    const replyQuote = String(form.get('reply_quote') || '');
    const replyToId = replyValue && /^\d+$/.test(replyValue) ? Number(replyValue) : null;
    if (replyValue && !replyToId) return json({ error: 'Некорректное исходное сообщение' }, 400);
    const error = await replyError(env.DB, chatId, replyToId, replyQuote, replyQuoteMatches);
    if (error) return json({error}, 400);
    const position = Number(form.get('position') || 0);
    const total = Number(form.get('total') || 1);
    const maxMediaGroupAttachments = 20;
    if (!Number.isInteger(position) || !Number.isInteger(total)
      || position < 0 || position >= total || total > maxMediaGroupAttachments || (total > 1 && !clientId)) {
      return json({ error: 'Некорректная медиагруппа' }, 400);
    }
    const groupConflict = () => json({ error: 'Параметры медиагруппы изменились', code: 'MEDIA_GROUP_CONFLICT' }, 409);
    const groupState = () => messageClientId ? env.DB.prepare(`
      SELECT p.chat_id, p.total, p.position, a.client_id AS attachment_client_id
      FROM media_group_parts p JOIN attachments a ON a.id=p.attachment_id
      WHERE p.sender_id=? AND p.client_id=? ORDER BY (p.position=?) DESC LIMIT 1
    `).bind(user.id, messageClientId, position).first() : null;
    let group = await groupState();
    const conflictsWithGroup = () => group && (Number(group.chat_id) !== Number(chatId) || Number(group.total) !== total
      || (Number(group.position) === position && group.attachment_client_id !== clientId));
    if (conflictsWithGroup()) return groupConflict();
    if (clientId && !group) {
      const existingAttachment = await env.DB.prepare('SELECT id FROM attachments WHERE uploader_id = ? AND client_id = ?').bind(user.id, clientId).first();
      if (existingAttachment) {
        const existing = await env.DB.prepare(messageSql('m.id = (SELECT message_id FROM message_attachments WHERE attachment_id = ? LIMIT 1)')).bind(existingAttachment.id).first();
        if (existing) {
          if (Number(existing.chat_id) !== Number(chatId) || existing.client_id !== messageClientId) return groupConflict();
          await repairPendingMessageFanout(env.DB, existing);
          return json({ message: messageJson(existing, user.id), duplicate: true });
        }
      }
    }
    const priorMessage = messageClientId ? await env.DB.prepare('SELECT chat_id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, messageClientId).first() : null;
    if (priorMessage && Number(priorMessage.chat_id) !== Number(chatId)) return json({error: 'Идентификатор медиагруппы уже используется'}, 409);
    const file = form.get('file');
    if (!(file instanceof File) || !file.name) return json({ error: 'Выберите файл' }, 400);
    const candidateContentType = String(file.type || '').toLowerCase().trim();
    let contentType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(candidateContentType)
      ? candidateContentType
      : 'application/octet-stream';
    const uploadLimit = 100 * 1024 * 1024;
    if (file.size > uploadLimit) {
      return json({ error: 'Файл больше 100 МБ' }, 413);
    }
    contentType = sniffRasterAttachmentType(new Uint8Array(await file.slice(0, 65536).arrayBuffer())) || contentType;
    const extension = file.name.match(/\.[a-z0-9]{1,10}$/i)?.[0]?.toLowerCase() || '';
    // Attempts own immutable objects; the unique DB client_id selects the winner.
    // A delayed retry can never replace bytes already published by another attempt.
    const keySeed = crypto.randomUUID().replaceAll('-', '');
    const key = `${keySeed}${extension}`;
    await env.DB.prepare('INSERT OR IGNORE INTO attachment_storage_reservations(storage_key, user_id, size, created_at) VALUES (?, ?, ?, ?)')
      .bind(key, user.id, file.size, new Date().toISOString()).run();
    const reserved = await env.DB.prepare('SELECT size FROM attachment_storage_reservations WHERE storage_key = ?').bind(key).first();
    if (!reserved || Number(reserved.size) !== file.size) return json({error: 'Повторная загрузка содержит другой файл', code: 'UPLOAD_RETRY_CONFLICT'}, 409);
    const uploadedObject = await env.FILES.put(key, file.stream(), { httpMetadata: { contentType } });
    if (/^(image|video)\//.test(contentType)) {
      // At most two independent optional objects, each bounded to 512 KiB.
      await Promise.all([['preview', 'display'], ['thumbnail', 'thumb']].map(async ([field, variant]) => {
        try {
          const preview = await validatedPreview(form.get(field));
          if (preview) await env.FILES.put(`${key}.preview-${variant}`, preview.bytes, { httpMetadata: { contentType: preview.contentType } });
        } catch {
          // The original is already stored. Optional variants must not prevent delivery;
          // getAttachment and the client retain the original-media fallback.
        }
      }));
    }
    const kind = form.get('kind') === 'voice' || contentType.startsWith('audio/') ? 'voice' : 'file';
    const mediaDimension = (name) => {
      const value = Number(form.get(name));
      return Number.isInteger(value) && value >= 1 && value <= 8192 ? value : null;
    };
    const mediaWidth = mediaDimension('width');
    const mediaHeight = mediaDimension('height');
    const transcript = kind === 'voice' ? String(form.get('transcript') || '').trim().slice(0, 8000) : '';
    const now = new Date().toISOString();
    const attachment = await env.DB.prepare('INSERT OR IGNORE INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, width, height, kind, client_id, created_at, spoiler) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(chatId, user.id, key, file.name.slice(0, 240), contentType, file.size, mediaWidth, mediaHeight, kind, clientId, now, Number(form.get('spoiler') === '1' && contentType.startsWith('image/'))).run();
    const storedAttachment = attachment.meta.changes
      ? { id: attachment.meta.last_row_id }
      : await env.DB.prepare('SELECT id, chat_id, storage_key, content_type, size FROM attachments WHERE uploader_id = ? AND client_id = ?').bind(user.id, clientId).first();
    if (!attachment.meta.changes) {
      const published = await env.FILES.head(storedAttachment.storage_key);
      const checksum = (object) => object?.checksums?.md5
        ? [...new Uint8Array(object.checksums.md5)].map((byte) => byte.toString(16).padStart(2, '0')).join('') : null;
      const uploadedChecksum = checksum(uploadedObject);
      const identical = Number(storedAttachment.chat_id) === Number(chatId)
        && Number(storedAttachment.size) === file.size && storedAttachment.content_type === contentType
        && uploadedChecksum !== null && uploadedChecksum === checksum(published);
      // These exact keys belong only to this losing attempt, never to the winner.
      try {
        await env.FILES.delete([key, `${key}.preview-display`, `${key}.preview-thumb`]);
        await env.DB.prepare('DELETE FROM attachment_storage_reservations WHERE storage_key = ?').bind(key).run();
      } catch { /* Retain the reservation if orphan cleanup fails; do not undercount storage. */ }
      if (!identical) return json({error: 'Повторная загрузка содержит другой файл', code: 'UPLOAD_RETRY_CONFLICT'}, 409);
    }
    let storedMessage = messageClientId
      ? await env.DB.prepare('SELECT id, chat_id, sender_id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, messageClientId).first()
      : null;
    if (storedMessage && Number(storedMessage.chat_id) !== Number(chatId)) return json({ error: 'Идентификатор медиагруппы уже используется' }, 409);
    group = await groupState();
    if (conflictsWithGroup()) return groupConflict();
    if (total > 1 && (group || !storedMessage)) {
      const staged = await env.DB.prepare(`
        INSERT INTO media_group_parts
          (sender_id, client_id, chat_id, position, total, attachment_id, body, kind,
           transcript, reply_to_id, reply_quote, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM media_group_parts
          WHERE (sender_id=? AND client_id=? AND (chat_id!=? OR total!=? OR position=?)) OR attachment_id=?)
          AND NOT EXISTS (SELECT 1 FROM messages WHERE sender_id=? AND client_id=?)
          AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id=?)
      `).bind(user.id, messageClientId, chatId, position, total, storedAttachment.id,
        messageBody || `Медиа · ${total}`, kind === 'voice' ? 'voice' : 'text', transcript, replyToId, replyQuote, now,
        user.id, messageClientId, chatId, total, position, storedAttachment.id, user.id, messageClientId, storedAttachment.id).run();
      const part = await env.DB.prepare(`
        SELECT attachment_id, published_here FROM media_group_parts WHERE sender_id=? AND client_id=? AND position=?
      `).bind(user.id, messageClientId, position).first();
      if (!part || Number(part.attachment_id) !== Number(storedAttachment.id)) return groupConflict();
      const row = await env.DB.prepare(messageSql('m.sender_id=? AND m.client_id=?')).bind(user.id, messageClientId).first();
      const messageCreated = Boolean(staged.meta.changes && part.published_here);
      if (messageCreated && await respondAsTestCompanion(env.DB, chatId, user.id, row.id, 'вложение') === null) {
        await notifyMembers(env.DB, chatId, row.id, user.id, now);
      } else if (!messageCreated && row) {
        await repairPendingMessageFanout(env.DB, row);
      }
      if (context && messageCreated) context.waitUntil(sendPushForMessage(env, chatId, row.id, user.id));
      return json({ message: row ? messageJson(row, user.id) : null, staged: !row,
        duplicate: !staged.meta.changes }, staged.meta.changes ? 201 : 200);
    }
    let messageCreated = !storedMessage;
    if (messageCreated) {
      const body = messageBody || (kind === 'voice' ? 'Голосовое сообщение' : (total > 1 ? `Медиа · ${total}` : file.name.slice(0, 240)));
      const message = await env.DB.prepare('INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, attachment_id, transcript, reply_to_id, reply_quote, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(chatId, user.id, body, kind === 'voice' ? 'voice' : 'text', storedAttachment.id, transcript, replyToId, replyQuote, messageClientId, now).run();
      storedMessage = message.meta.changes
        ? { id: message.meta.last_row_id, chat_id: chatId }
        : await env.DB.prepare('SELECT id, chat_id, sender_id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, messageClientId).first();
      if (!storedMessage || Number(storedMessage.chat_id) !== Number(chatId)) return groupConflict();
      messageCreated = Boolean(message.meta.changes);
    }
    const link = await env.DB.prepare(`
      INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position) SELECT ?, ?, ?
      WHERE ?=1 OR NOT EXISTS (SELECT 1 FROM message_attachments WHERE message_id=? AND position=? AND attachment_id!=?)
    `).bind(storedMessage.id, storedAttachment.id, position, total, storedMessage.id, position, storedAttachment.id).run();
    if (total > 1 && !link.meta.changes) {
      const existingLink = await env.DB.prepare('SELECT 1 FROM message_attachments WHERE message_id=? AND attachment_id=? AND position=?')
        .bind(storedMessage.id, storedAttachment.id, position).first();
      if (!existingLink) return groupConflict();
    }
    if (!messageCreated) await repairPendingMessageFanout(env.DB, storedMessage);
    if (messageCreated && await respondAsTestCompanion(env.DB, chatId, user.id, storedMessage.id, 'вложение') === null) {
      await notifyMembers(env.DB, chatId, storedMessage.id, user.id, now);
    } else if (!messageCreated && attachment.meta.changes) {
      await emitChatEvent(env.DB, chatId, 'chat', { message_id: storedMessage.id, attachments_updated: true });
    }
    const row = await env.DB.prepare(messageSql('m.id = ?')).bind(storedMessage.id).first();
    if (context && messageCreated) context.waitUntil(sendPushForMessage(env, chatId, storedMessage.id, user.id));
    return json({ message: messageJson(row, user.id), duplicate: !attachment.meta.changes }, attachment.meta.changes ? 201 : 200);
  }

  return { uploadAttachment };
}
