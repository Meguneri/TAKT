(() => {
'use strict';

window.TaktMessageMedia = ({
  make, tr, iconMarkup, getLocale, formatSize, mediaPreviewLayoutCache, revealedSpoilers,
  mediaDimensionKey, knownMediaDimensions, learnMediaDimensions, previewableAttachmentKind,
  attachmentViewUrl, attachmentPreviewUrl, attachmentPlaybackUrl, imageAttachmentType, attachmentPreviewImage,
  mediaFullObserver, loadFullMediaImage, releaseObservedMedia, motionPreference, mediaFavoriteKey, syncFavoriteButtons,
  downloadViewerMedia, messageAuthorKey,
}) => {
  const applyAdaptiveMediaSize = (figure, rawWidth, rawHeight, { sticker = false } = {}) => {
    if (figure.dataset.mediaSized === 'true') return;
    const width = Number(rawWidth);
    const height = Number(rawHeight);
    const hasNaturalSize = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
    const image = !sticker && figure.classList.contains('attachment-image');
    const maxPreviewWidth = sticker ? 240 : image && hasNaturalSize ? 380 : 340;
    const maxPreviewHeight = sticker ? 280 : image && hasNaturalSize ? 380 : 420;
    const previewScale = hasNaturalSize
      ? Math.min(1, maxPreviewWidth / width, maxPreviewHeight / height)
      : 1;
    const fallbackRatio = figure.classList.contains('attachment-video') ? 16 / 9 : 1;
    // Keep fractional pixels: rounding a narrow panorama to 1px must not turn
    // its reserved height into thousands of pixels through the natural ratio.
    const previewWidth = hasNaturalSize ? Math.max(1, width * previewScale) : maxPreviewWidth;
    const previewHeight = hasNaturalSize ? Math.max(1, height * previewScale) : maxPreviewWidth / fallbackRatio;
    const previewRatio = previewWidth / previewHeight;
    figure.style.setProperty('--media-preview-width', `${previewWidth}px`);
    figure.dataset.mediaPreviewWidth = String(previewWidth);
    const bubbleStack = figure.closest('.message-bubble-stack');
    if (!figure.closest('.message-media-album')) bubbleStack?.style.setProperty('--media-preview-width', `${previewWidth}px`);
    figure.style.setProperty('--media-aspect-ratio', String(previewRatio));
    figure.dataset.mediaAspectRatio = String(previewRatio);
    if (hasNaturalSize) {
      figure.dataset.mediaNaturalWidth = String(width);
      figure.dataset.mediaNaturalHeight = String(height);
    }
    figure.dataset.mediaSized = 'true';
  };

  const prepareAdaptiveMedia = (figure, message, options = {}) => {
    const key = mediaDimensionKey(message);
    const cached = mediaPreviewLayoutCache.get(key);
    if (cached) {
      figure.style.setProperty('--media-preview-width', `${cached.width}px`);
      figure.style.setProperty('--media-aspect-ratio', String(cached.ratio));
      figure.dataset.mediaPreviewWidth = String(cached.width);
      figure.dataset.mediaAspectRatio = String(cached.ratio);
      figure.dataset.mediaSized = 'true';
      return;
    }
    const dimensions = knownMediaDimensions(message);
    applyAdaptiveMediaSize(figure, dimensions?.width, dimensions?.height, options);
    if (key) mediaPreviewLayoutCache.set(key, {
      width: Number(figure.dataset.mediaPreviewWidth), ratio: Number(figure.dataset.mediaAspectRatio),
    });
  };

  const discoverAdaptiveMedia = (figure, message, rawWidth, rawHeight, options = {}) => {
    // A low-resolution provider thumbnail is not the size of the original.
    if (!options.preview) learnMediaDimensions(message, rawWidth, rawHeight);
    figure.dataset.mediaDiscovered = 'true';
  };

  const attachmentDownloadUrl = (value) => {
    const url = new URL(value, location.href);
    if (url.origin === location.origin || (url.protocol === 'takt-api:' && url.hostname === 'localhost')
      || (['http:', 'https:'].includes(url.protocol) && url.hostname === 'takt-api.localhost')) url.searchParams.set('download', '1');
    return url.href;
  };

  const attachmentUploadState = (attachment) => {
    const state = String(attachment?.upload_state || '');
    if (!['queued', 'uploading', 'sent', 'failed'].includes(state)) return null;
    const progress = Math.max(0, Math.min(99, Number(attachment.upload_progress || 0)));
    const label = state === 'sent' ? tr('Загружено', 'Uploaded')
      : state === 'failed' ? tr('Ошибка загрузки', 'Upload failed')
        : state === 'queued' ? tr('Ожидает загрузки', 'Waiting to upload')
          : `${tr('Загрузка', 'Uploading')} · ${progress}%`;
    const badge = make('span', `message-attachment-upload-state is-${state}`, state === 'sent' ? '✓' : state === 'failed' ? '!' : state === 'queued' ? '…' : `${progress}%`);
    badge.dataset.attachmentUploadState = '';
    badge.setAttribute('aria-label', label); badge.title = label;
    return badge;
  };

  const appendAttachmentUploadState = (element, attachment) => {
    const badge = attachmentUploadState(attachment);
    if (badge) element.append(badge);
    return element;
  };

  const spoilerKey = (attachment) => String(attachment.id || attachment.url || '');
  const concealedSpoiler = (attachment) => Boolean(attachment?.spoiler && !revealedSpoilers.has(spoilerKey(attachment)));
  const applyMediaSpoiler = (figure, attachment) => {
    if (!concealedSpoiler(attachment)) return figure;
    figure.classList.add('is-spoiler');
    const open = figure.querySelector('.message-media-open, .shared-preview');
    if (open) open.disabled = true;
    const cover = make('button', 'media-spoiler-cover');
    cover.type = 'button';
    cover.setAttribute('aria-label', tr('Спойлер. Показать фото', 'Spoiler. Reveal photo'));
    const label = make('span', 'media-spoiler-label');
    label.innerHTML = iconMarkup('shield');
    label.append(make('span', '', tr('Спойлер', 'Spoiler')));
    cover.append(label);
    cover.addEventListener('click', (event) => {
      event.stopPropagation();
      revealedSpoilers.add(spoilerKey(attachment));
      if (revealedSpoilers.size > 2048) revealedSpoilers.delete(revealedSpoilers.values().next().value);
      figure.classList.remove('is-spoiler');
      if (open) open.disabled = false;
      figure.classList.add('is-spoiler-revealing');
      cover.remove();
      figure.querySelector('.message-media-open, .shared-preview')?.focus({ preventScroll: true });
    });
    figure.append(cover);
    return figure;
  };

  const appendMediaRetry = (figure, message) => {
    const retry = make('button', 'media-load-retry', tr('Повторить загрузку', 'Retry loading'));
    retry.type = 'button';
    retry.addEventListener('click', (event) => {
      event.stopPropagation();
      if (figure.classList.contains('is-preview-retry')) {
        const image = figure.querySelector('img[data-preview-quality="thumb"]');
        if (image?.retryClearPreview) {
          figure.classList.remove('is-preview-retry');
          image.retryClearPreview();
          return;
        }
      }
      releaseObservedMedia(figure);
      figure.querySelectorAll('video').forEach((video) => { video.pause(); video.removeAttribute('src'); video.load(); });
      const replacement = messageAttachment(message);
      if (figure.classList.contains('message-media-album-item')) {
        replacement.classList.add('message-media-album-item');
        replacement.dataset.albumPosition = figure.dataset.albumPosition;
        for (const name of ['--album-item-span', '--album-tile-ratio']) {
          const value = figure.style?.getPropertyValue(name);
          if (value) replacement.style.setProperty(name, value);
        }
      }
      figure.replaceWith(replacement);
    });
    figure.append(retry);
    return figure;
  };

  const messageAttachment = (message) => {
    if (message.deleted || !message.attachment) return null;
    if (message.attachment.kind === 'voice') {
      const player = make('div', 'native-voice');
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = message.attachment.url;
      player.append(audio);
      return appendAttachmentUploadState(player, message.attachment);
    }
    const previewKind = previewableAttachmentKind(message.attachment?.content_type);
    if (previewKind === 'image') {
      const figure = make('figure', 'message-media attachment-image is-loading');
      const open = make('button', 'message-media-open');
      open.type = 'button'; open.dataset.openMedia = ''; open.dataset.mediaUrl = attachmentViewUrl(message.attachment);
      open.dataset.mediaOriginalUrl = message.attachment.url; open.dataset.mediaMime = imageAttachmentType(message.attachment);
      open.dataset.mediaPreviewUrl = attachmentPreviewUrl(message.attachment); open.dataset.mediaKind = 'image';
      open.dataset.mediaTitle = message.attachment.name || tr('Изображение', 'Image');
      open.dataset.mediaDownload = message.attachment.name || 'takt-media';
      open.setAttribute('aria-label', tr('Открыть изображение', 'Open image'));
      const image = attachmentPreviewImage(message.attachment, 'display', (image) => {
        figure.classList.remove('is-loading', 'is-unavailable');
        discoverAdaptiveMedia(figure, message, image.naturalWidth, image.naturalHeight, { preview: true });
      }, (partial) => {
        figure.classList.remove('is-loading');
        figure.classList.add(partial === true ? 'is-preview-retry' : 'is-unavailable');
      });
      if (message.attachment.content_type === 'image/gif') {
        image.dataset.fullMediaUrl = message.attachment.url;
        image.dataset.previewMediaUrl = attachmentPreviewUrl(message.attachment);
        if (!mediaFullObserver) { image.dataset.fullMediaVisible = 'true'; loadFullMediaImage(image); }
        else mediaFullObserver.observe(image);
      }
      prepareAdaptiveMedia(figure, message);
      open.append(image); figure.append(open);
      return appendAttachmentUploadState(appendMediaRetry(applyMediaSpoiler(figure, message.attachment), message), message.attachment);
    }
    if (previewKind === 'video') {
      const figure = make('figure', 'message-media attachment-video is-loading');
      const open = make('button', 'message-media-open');
      open.type = 'button'; open.dataset.openMedia = ''; open.dataset.mediaUrl = attachmentPlaybackUrl(message.attachment);
      open.dataset.mediaOriginalUrl = message.attachment.url;
      open.dataset.mediaPreviewUrl = attachmentPreviewUrl(message.attachment); open.dataset.mediaKind = 'video';
      open.dataset.mediaTitle = message.attachment.name || tr('Видео', 'Video');
      open.dataset.mediaDownload = message.attachment.name || 'takt-video';
      open.dataset.mediaMime = message.attachment.content_type || '';
      open.setAttribute('aria-label', tr('Открыть видео', 'Open video'));
      const image = attachmentPreviewImage(message.attachment, 'display', () => {
        figure.classList.remove('is-loading', 'is-unavailable');
      }, (partial) => {
        figure.classList.remove('is-loading');
        figure.classList.add(partial === true ? 'is-preview-retry' : 'is-unavailable');
      }, (video) => video.addEventListener('loadedmetadata', () =>
        discoverAdaptiveMedia(figure, message, video.videoWidth, video.videoHeight), { once: true }));
      prepareAdaptiveMedia(figure, message);
      const play = make('span', 'video-play-indicator'); play.setAttribute('aria-hidden', 'true');
      const caption = make('span', 'video-preview-meta');
      caption.append(make('span', 'video-preview-type', `${tr('Видео', 'Video')} · `), formatSize(message.attachment.size));
      caption.title = message.attachment.name || tr('Видео', 'Video');
      const details = make('span', 'video-preview-details');
      details.append(caption);
      appendAttachmentUploadState(details, message.attachment);
      open.append(image, play);
      figure.append(open, details);
      return appendMediaRetry(applyMediaSpoiler(figure, message.attachment), message);
    }
    const link = make('a', 'file-card');
    link.href = attachmentDownloadUrl(message.attachment.url);
    link.download = message.attachment.name || '';
    link.addEventListener('click', (event) => {
      if (!window.TaktNativeDownloads || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void downloadViewerMedia({ url: message.attachment.url, download: message.attachment.name,
        mime: message.attachment.content_type, kind: 'file' }, link);
    });
    link.innerHTML = `<span>${iconMarkup('file')}</span>`;
    const copy = make('div');
    copy.append(make('strong', '', message.attachment.name), make('small', '', formatSize(message.attachment.size)));
    link.append(copy);
    return appendAttachmentUploadState(link, message.attachment);
  };

  const mediaAlbumLayout = (attachments) => {
    const count = attachments.length;
    const rows = Math.ceil(count / (count === 4 ? 2 : 3));
    const perRow = Math.floor(count / rows);
    const extra = count % rows;
    const layout = [];
    const fallback = count === 2 ? .8 : count === 3 ? .76 : count === 4 ? 1.12 : .88;
    let offset = 0;
    for (let row = 0; row < rows; row++) {
      const size = perRow + (row < extra ? 1 : 0);
      const end = offset + size;
      let ratioSum = 0;
      let ratioCount = 0;
      for (; offset < end; offset++) {
        const { width, height } = attachments[offset];
        const ratio = Number(width) / Number(height);
        if (Number.isFinite(ratio) && ratio > 0) {
          ratioSum += ratio;
          ratioCount++;
        }
      }
      const ratio = ratioCount ? Math.max(.68, Math.min(1.7, ratioSum / ratioCount)) : fallback;
      for (let item = 0; item < size; item++) layout.push({ span: 6 / size, ratio });
    }
    return layout;
  };

  const messageAttachmentAlbum = (message) => {
    if (message.deleted || !Array.isArray(message.attachments) || message.attachments.length < 2) return null;
    const album = make('div', `message-media-album media-count-${message.attachments.length}`);
    const layout = mediaAlbumLayout(message.attachments);
    album.classList.toggle('has-video', message.attachments.some(attachment => previewableAttachmentKind(attachment.content_type) === 'video'));
    album.setAttribute('aria-label', getLocale() === 'en'
      ? `${message.attachments.length} media attachments`
      : `Медиагруппа: ${message.attachments.length}`);
    message.attachments.forEach((attachment, index) => {
      const item = messageAttachment({ ...message, attachment, attachments: [] });
      if (!item) return;
      item.classList.add('message-media-album-item');
      item.dataset.albumPosition = String(index);
      item.style.setProperty('--album-item-span', String(layout[index].span));
      item.style.setProperty('--album-tile-ratio', String(layout[index].ratio));
      album.append(item);
    });
    return album.children.length > 1 ? album : null;
  };

  const providerMedia = (message) => {
    if (message.deleted || !message.media?.url) return null;
    const figure = make('figure', `message-media provider-media is-${message.media.kind || 'gif'} is-loading`);
    const open = make('button', 'message-media-open');
    open.type = 'button'; open.dataset.openMedia = ''; open.dataset.mediaUrl = message.media.url;
    open.dataset.mediaPreviewUrl = message.media.preview_url || message.media.url;
    open.dataset.mediaKind = message.media.kind || 'gif'; open.dataset.providerId = mediaFavoriteKey(message.media);
    open.dataset.mediaTitle = message.media.title || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF');
    if (message.media.width) open.dataset.mediaWidth = message.media.width;
    if (message.media.height) open.dataset.mediaHeight = message.media.height;
    open.setAttribute('aria-label', message.media.kind === 'sticker' ? tr('Открыть стикер', 'Open sticker') : tr('Открыть GIF', 'Open GIF'));
    const image = document.createElement('img');
    const previewUrl = message.media.preview_url || '';
    const initialUrl = previewUrl || message.media.url;
    image.alt = message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF';
    image.loading = 'lazy'; image.decoding = 'async'; image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => {
      figure.classList.remove('is-loading', 'is-unavailable');
      image.hidden = false;
      figure.querySelector('.media-unavailable')?.remove();
      discoverAdaptiveMedia(figure, message, image.naturalWidth, image.naturalHeight, {
        preview: Boolean(previewUrl && image.getAttribute('src') !== message.media.url),
      });
    });
    image.addEventListener('error', () => {
      figure.classList.remove('is-loading');
      figure.classList.add('is-unavailable');
      image.hidden = true;
      if (!figure.querySelector('.media-unavailable')) figure.append(make('span', 'media-unavailable', message.media.kind === 'sticker'
        ? tr('Стикер пока не загрузился', 'Sticker is not available yet') : tr('GIF пока не загрузилась', 'GIF is not available yet')));
    });
    image.src = initialUrl;
    prepareAdaptiveMedia(figure, message, { sticker: message.media.kind === 'sticker' });
    open.append(image);
    if ((message.media.kind || 'gif') === 'gif' && message.media.provider_id) {
      const favorite = make('button', 'message-gif-favorite giphy-favorite');
      favorite.type = 'button'; favorite.dataset.favoriteId = String(message.media.provider_id);
      favorite.innerHTML = iconMarkup('star');
      figure.append(open, favorite); syncFavoriteButtons(message.media.provider_id);
    } else figure.append(open);
    if (previewUrl && previewUrl !== message.media.url) {
      image.dataset.fullMediaUrl = message.media.url;
      image.dataset.previewMediaUrl = previewUrl;
      if (!motionPreference.matches) {
        if (message.pending || !mediaFullObserver) { image.dataset.fullMediaVisible = 'true'; loadFullMediaImage(image); }
        else mediaFullObserver.observe(image);
      }
    }
    return figure;
  };

  const retainMessageMedia = (currentRow, nextRow, message) => {
    const sameClient = Boolean(message.client_id && currentRow?.dataset.outboxClientId === message.client_id);
    if (!currentRow || currentRow.dataset.messageAuthorKey !== messageAuthorKey(message)
      || (currentRow.dataset.messageId !== String(message.id) && !sameClient)) return;
    const previous = currentRow.querySelectorAll('.message-media > .message-media-open');
    if (!previous.length) return;
    const replacements = nextRow.querySelectorAll('.message-media > .message-media-open');
    if (previous.length !== replacements.length) return;
    replacements.forEach((button, index) => {
      const old = previous[index], figure = button.parentElement;
      if (old.dataset.mediaKind !== button.dataset.mediaKind
        || old.parentElement.classList.contains('is-spoiler') !== figure.classList.contains('is-spoiler')
        // Upload names are limited to 240 characters by the server. The same
        // confirmed client/album position must keep its local frame even when
        // that harmless normalization changes the displayed title.
        || (old.dataset.mediaUrl !== button.dataset.mediaUrl && (!sameClient
          || String(old.dataset.mediaTitle || '').slice(0, 240) !== String(button.dataset.mediaTitle || '').slice(0, 240)))) return;
      const frame = old.querySelector('.attachment-preview-retained')
        || old.querySelector('img.attachment-preview-upgrade') || old.querySelector('img');
      const image = button.querySelector('img');
      if (!image || !frame?.complete || !frame.naturalWidth) return;
      // Move the decoded node itself: its local Blob URL may be revoked as soon
      // as the send is acknowledged. Never reuse it for another message/author.
      mediaFullObserver?.unobserve(frame);
      delete frame.dataset.fullMediaUrl; delete frame.dataset.fullMediaVisible;
      frame.classList.remove('attachment-preview-upgrade'); frame.classList.add('attachment-preview-retained');
      frame.style.opacity = '1'; frame.setAttribute('aria-hidden', 'true'); button.append(frame);
      figure.classList.remove('is-loading', 'is-unavailable');
      const retire = async () => {
        const ready = button.querySelector('img:not(.attachment-preview-retained):not(.attachment-preview-upgrade)');
        if (!ready) return;
        // The chat summary and its first live row may share the very same
        // poster. Release that duplicate after decode even on a slow network.
        // A sharper local frame must survive until a real display frame loads.
        if (ready.dataset.previewQuality === 'thumb' && ready.dataset.fullMediaVisible !== 'true'
            && (frame.dataset.previewQuality !== 'thumb' || !ready.currentSrc
                || ready.currentSrc !== frame.currentSrc)) return;
        try { await ready.decode?.(); } catch { return; }
        if (frame.parentElement !== button || ready.parentElement !== button || !ready.naturalWidth) return;
        image.removeEventListener('load', retire);
        button.removeEventListener('takt-preview-ready', retire);
        frame.style.opacity = '0';
        window.setTimeout(() => { if (frame.parentElement === button) frame.remove(); },
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
      };
      image.addEventListener('load', retire);
      button.addEventListener('takt-preview-ready', retire);
      if (image.complete && image.naturalWidth) void retire();
    });
  };

  return { attachmentUploadState, concealedSpoiler, applyMediaSpoiler, messageAttachment,
    mediaAlbumLayout, messageAttachmentAlbum, providerMedia, retainMessageMedia };
};
})();
