(() => {
'use strict';

window.TaktMessagePreviews = ({ tr, make, previewableAttachmentKind, compactMediaPreview, getUserId }) => {
  const attachmentPreviewLabel = (attachment, count = 1) => {
    if (count > 1) return `${tr('Медиа', 'Media')} · ${count}`;
    if (!attachment) return tr('Вложение', 'Attachment');
    const kind = previewableAttachmentKind(attachment.content_type);
    if (kind === 'image') return tr('Фото', 'Photo');
    if (kind === 'video') return tr('Видео', 'Video');
    if (attachment.kind === 'voice') return tr('Голосовое сообщение', 'Voice message');
    if (String(attachment.content_type || '').startsWith('audio/')) return tr('Аудио', 'Audio');
    return tr('Файл', 'File');
  };
  const plainOptions = () => ({ hideSpoilers: true, hiddenLabel: tr('Скрытый текст', 'Hidden text') });
  const previewTextFor = (message, body) => {
    const attachments = message?.attachments || (message?.attachment ? [message.attachment] : []);
    const attachment = message?.attachment || attachments[0] || null;
    const attachmentCount = Number(message?.attachment_count || attachments.length || (attachment ? 1 : 0));
    const generatedAttachmentText = attachment && (
      body === attachment.name || (attachment.name?.length > 240 && body === attachment.name.slice(0, 240))
      || /^Медиа · \d+$/.test(body) || /^Media · \d+$/.test(body)
    );
    if (attachment && (!body || generatedAttachmentText)) return attachmentPreviewLabel(attachment, attachmentCount || 1);
    if (message?.media && (!body || body === 'GIF' || body === 'Стикер')) return body || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF');
    if (!body && message?.reply) return `${tr('Ответ', 'Reply')}: ${compactMessagePreviewText({...message.reply, body: message.reply.quote || message.reply.body})}`;
    if (!body && message?.reply_to_id) return tr('Ответ на сообщение', 'Reply to a message');
    return body || (message?.id ? tr('Сообщение', 'Message') : tr('Вложение', 'Attachment'));
  };

  const compactMessagePreviewText = (message) => {
    const raw = String(message?.body || '');
    const formatting = globalThis.TaktTextFormatting;
    const body = raw && formatting ? formatting.plain(formatting.parse(raw), plainOptions()) : raw;
    return previewTextFor(message, body);
  };

  const quoteNeedsExpansion = (text) => String(text || '').length > 100 || /\r|\n/.test(String(text || ''));

  // Only summaries use this plain-text label. Message bodies and full quotes
  // retain the original tokens so the pack renderer can display the artwork.
  const hotsToken = /:hots_[a-z0-9_-]+:/g;
  const replaceEmoji = (text) => {
    if (text.includes(':takt_')) text = text.replace(/(?:https?:\/\/|mailto:)[^\s<>]+|:takt_[a-z]+_[a-z]+:/g,
      token => globalThis.TaktEmojiPacks?.byToken.get(token)?.fallback || token);
    return text.replace(hotsToken, tr('Эмодзи', 'Emoji'));
  };
  const summaryLabel = (text) => {
    if (!text.includes(':hots_') && !text.includes(':takt_')) return text;
    if (!text.replace(hotsToken, '').trim()) return tr('Эмодзи', 'Emoji');
    return replaceEmoji(text);
  };
  const messageSummaryText = (message) => summaryLabel(compactMessagePreviewText(message));

  const isGeneratedAlbumBody = (message, body) => {
    const attachmentCount = Number(message?.attachments?.length || 0);
    if (attachmentCount < 2) return false;
    const normalized = String(body || '').trim();
    return /^(?:Медиа|Media)(?: · \d+)?$/.test(normalized);
  };
  const chatCardMediaPreview = (chat, emptyText) => {
    const senderPrefix = !(chat.last_message || chat.last_message_id)
      ? ''
      : chat.last_sender_id === getUserId() ? `${tr('Вы', 'You')}: `
        : chat.kind === 'group' && chat.last_sender ? `${chat.last_sender}: ` : '';
    const rawPreview = chat.last_message || '';
    const formatting = globalThis.TaktTextFormatting;
    const parsed = rawPreview && formatting ? formatting.parse(rawPreview) : null;
    const options = parsed ? plainOptions() : null;
    const plainBody = parsed ? formatting.plain(parsed, options) : rawPreview;
    const previewText = rawPreview || chat.last_attachment || chat.last_media || chat.last_message_id
      ? summaryLabel(previewTextFor({
          attachment: chat.last_attachment, id: chat.last_message_id, reply: chat.last_reply, reply_to_id: chat.last_reply_to_id,
          attachment_count: Number(chat.last_attachment_count || 1), media: chat.last_media,
        }, plainBody)) : '';
    const hasMedia = Boolean(chat.last_attachment || chat.last_media);
    const preview = make('span', `chat-card-preview${hasMedia ? ' has-media-preview' : ''}`);
    const mediaThumb = compactMediaPreview(hasMedia ? { attachment: chat.last_attachment, media: chat.last_media } : null, 'chat-card-media-thumb');
    if (mediaThumb) preview.append(mediaThumb);
    const copy = make('span', 'chat-card-preview-copy');
    if (parsed && previewText === replaceEmoji(plainBody)) {
      copy.append(document.createTextNode(senderPrefix));
      formatting.renderParsed(copy, parsed, (node, text) => node.append(document.createTextNode(replaceEmoji(text))),
        { summary: true, hiddenLabel: options.hiddenLabel });
    } else copy.textContent = previewText ? `${senderPrefix}${previewText}` : emptyText;
    preview.append(copy);
    return preview;
  };

  return { attachmentPreviewLabel, compactMessagePreviewText, quoteNeedsExpansion, messageSummaryText,
    isGeneratedAlbumBody, chatCardMediaPreview };
};
})();
