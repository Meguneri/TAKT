(() => {
'use strict';

window.TaktMediaGallery = ({
  messageArea, getMessages, tr, previewableAttachmentKind, concealedSpoiler,
  attachmentPlaybackUrl, attachmentViewUrl, attachmentPreviewUrl, imageAttachmentType, mediaFavoriteKey,
}) => {
  const mediaItemsIn = (container) => {
    const items = [];
    for (const trigger of container.querySelectorAll('[data-open-media]')) {
      const data = trigger.dataset;
      const url = data.mediaUrl;
      if (!url || trigger.closest('.is-spoiler')) continue;
      const kind = data.mediaKind || 'image';
      const poster = kind === 'video' ? trigger.querySelector('img.video-thumbnail') : null;
      items.push({ trigger, url, originalUrl: data.mediaOriginalUrl || url, previewUrl: data.mediaPreviewUrl || url,
        posterUrl: poster?.currentSrc || poster?.src || '', kind,
        title: data.mediaTitle || tr('Медиа', 'Media'), providerId: data.providerId || '',
        width: Number(data.mediaWidth) || null, height: Number(data.mediaHeight) || null,
        download: data.mediaDownload || '', mime: data.mediaMime || '' });
    }
    return items;
  };

  const mediaItemsInConversation = () => {
    const visible = mediaItemsIn(messageArea);
    const messages = getMessages();
    if (!messages) return visible;
    const visibleByMessage = new Map();
    for (const item of visible) {
      const messageId = item.trigger.closest('.message-row')?.dataset.messageId;
      if (!messageId) continue;
      let byUrl = visibleByMessage.get(messageId);
      if (!byUrl) { byUrl = new Map(); visibleByMessage.set(messageId, byUrl); }
      if (!byUrl.has(item.url)) byUrl.set(item.url, item);
    }
    const items = [];
    for (const message of messages) {
      if (message.deleted) continue;
      const byUrl = visibleByMessage.get(String(message.id));
      const attachments = message.attachments?.length ? message.attachments : message.attachment ? [message.attachment] : [];
      for (const attachment of attachments) {
        const kind = previewableAttachmentKind(attachment.content_type);
        if (!kind || concealedSpoiler(attachment)) continue;
        const url = kind === 'video' ? attachmentPlaybackUrl(attachment) : attachmentViewUrl(attachment);
        const shown = byUrl?.get(url);
        if (shown) { items.push({ ...shown, message }); continue; }
        const previewUrl = attachmentPreviewUrl(attachment);
        items.push({ message, url, originalUrl: attachment.url, previewUrl, posterUrl: kind === 'video' ? previewUrl : '',
          kind, title: attachment.name || tr('Медиа', 'Media'), width: attachment.width, height: attachment.height,
          mime: imageAttachmentType(attachment), download: attachment.name || '' });
      }
      const media = message.media;
      if (media) items.push(byUrl?.get(media.url) || { url: media.url, previewUrl: media.preview_url || media.url,
        kind: media.kind, title: media.title || 'GIF', providerId: mediaFavoriteKey(media), width: media.width, height: media.height, download: '' });
    }
    return items;
  };

  return { mediaItemsIn, mediaItemsInConversation };
};
})();
