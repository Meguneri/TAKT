/* Shared media, files and links. The chat supplies navigation and media helpers. */
(() => {
'use strict';

window.TaktSharedMaterials = ({
  app, getState, getLocale, getActiveChatId, make, tr, iconMarkup, requestJson, openAppDialog, closeFloatingMenus,
  attachmentPreviewUrl, attachmentPreviewImage, attachmentPreviewLabel, previewableAttachmentKind,
  attachmentPlaybackUrl, attachmentViewUrl, imageAttachmentType, mediaFavoriteKey,
  loadImageSource, applyMediaSpoiler, formatSize, extractMessageLinks, downloadViewerMedia, navigateToSource,
}) => {
  const sharedDialog = app.querySelector('[data-shared-dialog]');
  const sharedResults = app.querySelector('[data-shared-results]');
  const sharedStatus = app.querySelector('[data-shared-status]');
  const sharedMore = app.querySelector('[data-shared-more]');
  let sharedChatId = null;
  let sharedKind = 'media';
  let sharedBefore = null;
  let sharedRequestToken = 0;
  let sharedController = null;

  const sharedAttachments = (message, kind) => (message.attachments || (message.attachment ? [message.attachment] : []))
    .filter((attachment) => {
      const mime = String(attachment.content_type || '').toLowerCase();
      if (kind === 'photos') return mime.startsWith('image/') && mime !== 'image/gif';
      if (kind === 'videos') return mime.startsWith('video/');
      if (kind === 'gifs') return mime === 'image/gif';
      if (kind === 'stickers' || kind === 'links') return false;
      return /^(image|video)\//.test(mime) === (kind === 'media');
    });

  const renderSharedMessage = (message, kind, chatId, {compact = false, eager = false, sourceAction = false} = {}) => {
    const card = make('article', 'shared-card');
    const attachments = sharedAttachments(message, kind);
    card.dataset.sharedPreviewKey = JSON.stringify([chatId, message.id, kind, attachments, message.media, message.body]);
    if (!['files', 'links'].includes(kind)) {
      const mediaItems = attachments.length ? attachments.map((attachment) => ({
        attachment, url: attachment.url, previewUrl: attachmentPreviewUrl(attachment),
        kind: String(attachment.content_type || '').toLowerCase() === 'image/gif' ? 'gif' : previewableAttachmentKind(attachment.content_type) || 'image',
        title: attachment.name || attachmentPreviewLabel(attachment), download: attachment.name || '', mime: imageAttachmentType(attachment),
      })) : message.media ? [{
        url: message.media.url, previewUrl: message.media.preview_url || message.media.url,
        kind: message.media.kind === 'sticker' ? 'sticker' : 'gif', title: message.media.title || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF'),
        providerId: mediaFavoriteKey(message.media), width: message.media.width, height: message.media.height,
      }] : [];
      const gallery = make('div', `shared-preview-grid count-${Math.min(mediaItems.length, 4)}`);
      mediaItems.slice(0, 4).forEach((item, index) => {
        const preview = make('button', 'shared-preview'); preview.type = 'button';
        preview.dataset.openMedia = ''; preview.dataset.mediaUrl = item.attachment ? (item.kind === 'video' ? attachmentPlaybackUrl(item.attachment) : attachmentViewUrl(item.attachment)) : item.url;
        if (item.attachment) preview.dataset.mediaOriginalUrl = item.url;
        preview.dataset.mediaPreviewUrl = item.previewUrl || item.url; preview.dataset.mediaKind = item.kind;
        preview.dataset.mediaTitle = item.title || ''; preview.dataset.mediaDownload = item.download || '';
        preview.dataset.mediaMime = item.mime || ''; preview.dataset.providerId = item.providerId || '';
        if (item.width) preview.dataset.mediaWidth = item.width; if (item.height) preview.dataset.mediaHeight = item.height;
        preview.setAttribute('aria-label', tr(`Открыть ${item.title || 'медиа'}`, `Open ${item.title || 'media'}`));
        if (item.attachment) {
          const image = attachmentPreviewImage(item.attachment, 'thumb');
          if (eager) image.loading = 'eager';
          preview.append(image);
          if (item.kind === 'video') preview.append(make('span', 'video-play-indicator'));
        } else if (item.kind === 'video') {
          const image = make('img', 'video-thumbnail'); image.alt = ''; image.loading = eager ? 'eager' : 'lazy'; image.decoding = 'async';
          loadImageSource(image, item.previewUrl || item.url); preview.append(image, make('span', 'video-play-indicator'));
        } else if (item.previewUrl || item.url) {
          const image = make('img'); image.alt = ''; image.loading = eager ? 'eager' : 'lazy'; image.decoding = 'async';
          loadImageSource(image, item.previewUrl || item.url); preview.append(image);
        } else preview.innerHTML = iconMarkup('file');
        const typeLabel = item.kind === 'video' ? tr('Видео', 'Video') : item.kind === 'gif' ? 'GIF' : item.kind === 'sticker' ? tr('Стикер', 'Sticker') : tr('Фото', 'Photo');
        const badge = make('span', compact ? 'shared-media-kind' : 'shared-media-type', compact ? '' : typeLabel);
        if (compact) { if (item.kind === 'gif') badge.textContent = 'GIF'; else badge.innerHTML = iconMarkup(item.kind === 'video' ? 'play' : 'image'); badge.title = typeLabel; }
        preview.append(badge);
        if (index === 3 && mediaItems.length > 4) preview.append(make('span', 'shared-preview-more', `+${mediaItems.length - 3}`));
        if (item.attachment?.spoiler) {
          const frame = make('div', 'shared-spoiler-frame'); frame.append(preview);
          gallery.append(applyMediaSpoiler(frame, item.attachment));
        } else gallery.append(preview);
      });
      card.append(gallery);
    }
    const label = kind === 'links' ? message.body : (attachments.map((item) => item.name).join(', ') || message.media?.title || (message.media ? (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF') : message.body) || '');
    card.append(make('strong', '', label.length > 180 ? `${label.slice(0, 180)}…` : label));
    const date = new Date(message.created_at).toLocaleString(getLocale() === 'en' ? 'en-GB' : 'ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
    card.append(make('small', '', `${message.sender} · ${date}${attachments.length > 1 ? ` · ${attachments.length} ${tr('вложения', 'attachments')}` : ''}`));
    if (kind === 'files') {
      const links = make('div', 'shared-links');
      attachments.forEach((attachment) => {
        const button = make('button', 'shared-download'); button.type = 'button'; button.dataset.sharedDownload = '';
        button.dataset.downloadUrl = attachment.url; button.dataset.downloadName = attachment.name || '';
        button.dataset.downloadMime = attachment.content_type || '';
        const icon = make('span', 'shared-download-icon'); icon.innerHTML = iconMarkup(String(attachment.content_type || '').startsWith('audio/') ? 'mic' : 'file');
        const copy = make('span'); copy.append(make('strong', '', attachment.name || tr('Файл', 'File')), make('small', '', formatSize(Number(attachment.size))));
        const action = make('span', 'shared-download-action'); action.innerHTML = iconMarkup('download');
        button.append(icon, copy, action); links.append(button);
      });
      card.append(links);
    }
    if (kind === 'links') {
      const links = make('div', 'shared-links');
      const seen = new Set();
      for (const match of extractMessageLinks(message.body)) {
        if (seen.has(match.href)) continue;
        seen.add(match.href);
        const link = make('a', '', match.text); link.href = match.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; links.append(link);
      }
      card.append(links);
    }
    if (!compact || sourceAction) {
      const source = make('button', `shared-source${compact ? ' is-overlay' : ''}`, compact ? '' : tr('К сообщению', 'Go to message'));
      if (compact) { source.innerHTML = iconMarkup('reply'); source.title = tr('К сообщению', 'Go to message'); source.setAttribute('aria-label', source.title); }
      source.type = 'button'; source.dataset.sharedMessageId = message.id; source.dataset.sharedChatId = chatId;
      card.append(source);
    }
    return card;
  };

  const renderSharedItems = (message, kind, chatId, options = {}) => {
    if (['files', 'links'].includes(kind)) return [renderSharedMessage(message, kind, chatId, options)];
    const attachments = sharedAttachments(message, kind);
    if (!attachments.length && !message.media) return [];
    const items = attachments.length
      ? attachments.map((attachment) => ({ ...message, attachments: [attachment], attachment, media: null }))
      : [message];
    return items.map((item) => {
      const card = renderSharedMessage(item, kind, chatId, options);
      card.classList.add('shared-media-card');
      return card;
    });
  };

  const loadShared = async (append = false) => {
    // Scroll and the accessible manual control can both request the same page.
    // A tab switch still cancels the old category; an append never cancels itself.
    if (append && (sharedController || !sharedBefore)) return;
    const userId = Number(getState()?.current_user?.id);
    if (append && sharedOwnerUserId !== userId) return;
    const requestToken = ++sharedRequestToken;
    sharedController?.abort();
    const controller = new AbortController(); sharedController = controller;
    const chatId = sharedChatId;
    const kind = sharedKind;
    const before = append ? sharedBefore : null;
    sharedOwnerUserId = userId;
    sharedLoadFailed = false; sharedAutoPaused = false;
    if (!append) {
      sharedResults.replaceChildren(); sharedBefore = null; sharedSeenMessages.clear(); sharedScrollTop = 0;
      sharedDialog.querySelector('.dialog-shell').scrollTop = 0;
    }
    sharedResults.classList.toggle('is-media', !['files', 'links'].includes(kind));
    sharedResults.setAttribute('aria-busy', 'true');
    sharedMore.hidden = true; sharedMore.disabled = true;
    sharedStatus.textContent = append ? '' : tr('Загружаем материалы…', 'Loading shared items…');
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      let cursor = before, payload;
      for (let page = 0; page < 3; page += 1) {
        payload = await requestJson(`/api/chats/${chatId}/shared?kind=${kind}${cursor ? `&before=${cursor}` : ''}`, { signal: controller.signal });
        if (requestToken !== sharedRequestToken || !sharedDialog.open || Number(getState()?.current_user?.id) !== userId) return;
        if (payload.messages.length || !payload.next_before || payload.next_before === cursor) break;
        cursor = payload.next_before;
      }
      let appendedItems = 0;
      payload.messages.forEach((message) => {
        if (sharedSeenMessages.has(Number(message.id))) return;
        sharedSeenMessages.add(Number(message.id));
        const items = renderSharedItems(message, kind, chatId, {compact: !['files', 'links'].includes(kind), sourceAction: true});
        appendedItems += items.length;
        sharedResults.append(...items);
      });
      // Sparse links and malformed historical provider entries can yield an
      // empty batch. Keep its cursor for the manual control, without an idle crawl.
      sharedAutoPaused = !appendedItems;
      sharedBefore = payload.next_before === before ? null : payload.next_before;
      sharedMore.dataset.append = 'true';
      sharedMore.hidden = !sharedBefore;
      sharedMore.textContent = tr('Показать ещё', 'Show more');
      sharedStatus.textContent = sharedResults.childElementCount ? '' : sharedBefore
        ? tr('В этой части истории ничего не найдено. Можно продолжить поиск.', 'Nothing found in this part of the history. You can keep looking.')
        : tr('Здесь пока ничего нет.', 'Nothing shared here yet.');
    } catch (error) {
      if (requestToken !== sharedRequestToken || !sharedDialog.open || Number(getState()?.current_user?.id) !== userId) return;
      sharedLoadFailed = true;
      sharedStatus.textContent = tr('Не удалось загрузить материалы. Попробуйте ещё раз.', 'Could not load shared items. Please try again.');
      sharedMore.dataset.append = String(append);
      sharedMore.hidden = false; sharedMore.textContent = tr('Повторить', 'Retry');
    } finally {
      window.clearTimeout(timeout);
      if (requestToken === sharedRequestToken) {
        sharedMore.disabled = false; sharedResults.removeAttribute('aria-busy'); sharedController = null;
        if (!sharedLoadFailed && !sharedAutoPaused) scheduleSharedMore();
      }
    }
  };

  let sharedLoadFailed = false;
  let sharedAutoPaused = false;
  let sharedOwnerUserId = null;
  let sharedPrefetchFrame = 0;
  const sharedSeenMessages = new Set();
  const maybeLoadSharedMore = () => {
    if (!sharedDialog.open || sharedController || sharedLoadFailed || sharedAutoPaused || !sharedBefore) return;
    const shell = sharedDialog.querySelector('.dialog-shell');
    if (!shell.clientHeight) return;
    if (shell.scrollHeight - shell.scrollTop - shell.clientHeight <= Math.max(480, shell.clientHeight * 1.5)) {
      void loadShared(true);
    }
  };
  const scheduleSharedMore = () => {
    if (sharedPrefetchFrame || !sharedDialog.open || !window.requestAnimationFrame) return;
    sharedPrefetchFrame = window.requestAnimationFrame(() => {
      sharedPrefetchFrame = 0;
      maybeLoadSharedMore();
    });
  };

  let retainedShared = null;
  let sharedScrollTop = 0;
  sharedDialog.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed') sharedScrollTop = sharedDialog.querySelector('.dialog-shell').scrollTop;
  });
  sharedDialog.querySelector('.dialog-shell').addEventListener('scroll', (event) => {
    if (sharedDialog.open) { sharedScrollTop = event.target.scrollTop; scheduleSharedMore(); }
  }, { passive: true });
  const resetSharedMaterials = () => {
    // Auth success/renewal has its own epoch, including a login to the same user.
    // Do not let a delayed close relabel the previous user's cache as the new user.
    ++sharedRequestToken; sharedController?.abort(); sharedController = null;
    window.cancelAnimationFrame?.(sharedPrefetchFrame); sharedPrefetchFrame = 0;
    sharedChatId = null; sharedBefore = null; sharedKind = 'media'; sharedOwnerUserId = null;
    sharedLoadFailed = false; sharedAutoPaused = false; sharedSeenMessages.clear(); sharedScrollTop = 0;
    retainedShared = null; sharedResults.replaceChildren(); sharedResults.removeAttribute('aria-busy');
    sharedStatus.textContent = ''; sharedMore.hidden = true; sharedMore.disabled = false;
    sharedMore.dataset.append = 'false';
    if (sharedDialog.open) sharedDialog.close();
  };
  const openShared = (chatId = getActiveChatId()) => {
    const chat = getState()?.chats.find((item) => Number(item.id) === Number(chatId));
    if (!chat || chat.trashed_at || chat.removed_at) return;
    closeFloatingMenus();
    const reuse = retainedShared?.chatId === Number(chat.id) && retainedShared?.userId === Number(getState()?.current_user?.id);
    sharedChatId = Number(chat.id); if (!reuse) sharedKind = 'media';
    app.querySelector('[data-shared-chat-name]').textContent = chat.title || '';
    sharedDialog.querySelectorAll('[data-shared-kind]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.sharedKind === sharedKind)));
    openAppDialog(sharedDialog);
    if (reuse) {
      sharedDialog.querySelector('.dialog-shell').scrollTop = retainedShared.scroll; sharedMore.disabled = false;
      sharedMore.hidden = !sharedBefore && !sharedLoadFailed;
      if (!sharedLoadFailed) sharedStatus.textContent = sharedResults.childElementCount ? '' : tr('Здесь пока ничего нет.', 'Nothing shared here yet.');
      scheduleSharedMore();
    }
    else void loadShared();
  };

  sharedDialog.addEventListener('close', () => {
    if (sharedDialog.open) return;
    // Closing while the next page prefetches must retain the already visible list.
    retainedShared = sharedChatId && sharedOwnerUserId === Number(getState()?.current_user?.id)
      && (sharedResults.childElementCount || !sharedController)
      ? { chatId: sharedChatId, userId: sharedOwnerUserId, scroll: sharedScrollTop } : null;
    ++sharedRequestToken; sharedController?.abort(); sharedController = null;
    window.cancelAnimationFrame?.(sharedPrefetchFrame); sharedPrefetchFrame = 0;
    sharedResults.removeAttribute('aria-busy'); sharedMore.disabled = false;
  });
  sharedMore.addEventListener('click', () => { void loadShared(sharedMore.dataset.append === 'true'); });
  sharedDialog.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-shared-kind]');
    if (tab && tab.dataset.sharedKind !== sharedKind) {
      sharedKind = tab.dataset.sharedKind;
      sharedDialog.querySelectorAll('[data-shared-kind]').forEach((button) => button.setAttribute('aria-pressed', String(button === tab)));
      void loadShared();
    }
    const source = event.target.closest('[data-shared-message-id]');
    if (source) {
      const chatId = Number(source.dataset.sharedChatId);
      const messageId = Number(source.dataset.sharedMessageId);
      navigateToSource(chatId, messageId, () => sharedDialog.close());
    }
    const download = event.target.closest('[data-shared-download]');
    if (download) void downloadViewerMedia({
      url: download.dataset.downloadUrl, download: download.dataset.downloadName,
      title: download.dataset.downloadName, mime: download.dataset.downloadMime, kind: 'file',
    }, download);
  });

  return { sharedAttachments, renderSharedItems, openShared, resetSharedMaterials };
};
})();
