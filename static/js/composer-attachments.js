(() => {
'use strict';

window.TaktComposerAttachments = ({
  app, composerAttachments, composerAttachmentCount, composerAttachmentDrafts, composerPreparationStates, localComposerDrafts,
  composerImagePreparations, preparedComposerUploadBlobs, composerDraftAttachments, composerKey, messageInput,
  tr, getLocale, getChatId, getCompression, make, iconMarkup, showToast, normalizedImageFile, mediaAlbumLayout, formatSize, messageArea,
  prepareVideoThumbnail, syncComposerState, syncComposerFeedback, persistDraft, durableBlobCopy, durableAttachmentCopy, attachmentStorageUnavailable,
  canCompressImage, prepareAttachmentForUpload, androidBlobStorage, mobileLayoutPreference, dismissMobileKeyboard, focusComposer, openStandaloneMedia,
}) => {
  let composerImagePreparationQueue = Promise.resolve();
  let composerAttachmentLimitError = '';

  const releaseComposerAttachment = (attachment) => {
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  };

  const warmComposerImages = (chatId, attachments) => {
    const owner = composerKey(chatId);
    for (const attachment of attachments) {
      if (attachment.kind !== 'image') continue;
      const compression = attachment.compression ?? getCompression();
      const existing = composerImagePreparations.get(attachment.file);
      if (existing && existing.compression === compression && !existing.skipped) continue;
      if (existing && !existing.skipped && !existing.failed && !canCompressImage(normalizedImageFile(attachment.file))) {
        // Both settings yield the exact same bytes. Reuse in-flight work too.
        existing.compression = compression;
        continue;
      }
      // Start detaching picker bytes before the draft is saved. Prepare one
      // display image at a time to bound the number of decoded bitmaps.
      const source = durableBlobCopy(attachment.file).catch((error) =>
        attachmentStorageUnavailable(error) ? attachment.file : null);
      const preparation = { compression, pending: true, failed: false };
      composerImagePreparations.set(attachment.file, preparation);
      const notify = () => {
        if (composerImagePreparations.get(attachment.file) !== preparation || owner !== composerKey(getChatId())) return;
        if (preparation.skipped) composerImagePreparations.delete(attachment.file);
        syncComposerAttachmentCount(chatId, composerDraftAttachments(chatId));
      };
      composerImagePreparationQueue = composerImagePreparationQueue.then(async () => {
        const file = await source;
        // Do not spend memory decoding an album at a preset the user has replaced.
        if (!file) return null;
        if (composerImagePreparations.get(attachment.file) !== preparation
          || owner !== composerKey(chatId)
          || !composerDraftAttachments(chatId).some(item => item.file === attachment.file)) {
          preparation.skipped = true;
          return null;
        }
        return prepareAttachmentForUpload(file, 'image', '', compression, { quiet: true });
      }).catch(() => null);
      // Android's byte-copy queue may still be reading the rest of the album.
      // Let the next decode start, but keep send waiting for its durable files.
      preparation.promise = composerImagePreparationQueue.then(async prepared => {
        if (!prepared) return null;
        if (androidBlobStorage) {
          preparation.result = prepared;
          notify();
          try { prepared = await durableAttachmentCopy(prepared); }
          catch (error) { if (!attachmentStorageUnavailable(error)) throw error; }
        }
        if (prepared.file !== attachment.file) preparedComposerUploadBlobs.add(prepared.file);
        if (prepared.preview) preparedComposerUploadBlobs.add(prepared.preview);
        if (prepared.thumbnail) preparedComposerUploadBlobs.add(prepared.thumbnail);
        return prepared;
      }).catch(() => null).then((prepared) => {
        preparation.pending = false;
        preparation.failed = !prepared && !preparation.skipped;
        preparation.result = prepared;
        notify();
        return prepared;
      });
    }
  };

  const syncComposerAttachmentCount = (chatId, attachments) => {
    if (!composerAttachmentCount) return;
    const key = composerKey(chatId);
    if (composerAttachmentLimitError === key && attachments.length < composerAttachmentLimit) composerAttachmentLimitError = '';
    const limitError = composerAttachmentLimitError === key;
    let images = 0, pending = 0, failed = 0;
    for (const { kind, file } of attachments) {
      if (kind !== 'image' && !file?.type?.startsWith('image/')) continue;
      images++;
      const preparation = composerImagePreparations.get(file);
      if (preparation?.pending) pending++;
      if (preparation?.failed) failed++;
    }
    const usage = `${attachments.length} / ${composerAttachmentLimit}`;
    const label = images === attachments.length
      ? `${tr('Фото', 'Photos')}: ${usage}`
      : `${images ? `${tr('Фото', 'Photos')}: ${images} · ` : ''}${tr('Вложения', 'Attachments')}: ${usage}`;
    let text = attachments.length ? label : '';
    if (limitError) text += ` · ${tr('Лишние файлы не добавлены', 'Extra files were not attached')}`;
    else if (pending) text += ` · ${tr('Подготовка', 'Preparing')}: ${pending}`;
    else if (failed) text += ` · ${tr('Не удалось подготовить', 'Could not prepare')}: ${failed}`;
    composerAttachmentCount.hidden = !attachments.length;
    composerAttachmentCount.classList.toggle('is-error', limitError || Boolean(failed && !pending));
    if (composerAttachmentCount.textContent !== text) composerAttachmentCount.textContent = text;
    photoComposer?.queueRefresh(key, limitError);
  };

  let mountedPreviews = new Map();
  let mountedPreviewLocale;

  const createAttachmentPreview = (attachment, retainedImage) => {
    const preview = make('figure', `composer-attachment${attachment.previewUrl ? '' : ' composer-attachment-file'}`);
    if (attachment.previewUrl) {
      const visual = retainedImage || document.createElement(attachment.kind === 'video' ? 'video' : 'img');
      if (visual.src !== attachment.previewUrl) visual.src = attachment.previewUrl;
      if (visual instanceof HTMLVideoElement) { visual.muted = true; visual.playsInline = true; visual.preload = 'metadata'; }
      else visual.alt = attachment.file.name || tr('Вставленное изображение', 'Pasted image');
      if (attachment.kind === 'image') {
        const open = make('button', 'composer-attachment-preview');
        open.type = 'button'; open.dataset.previewComposerAttachment = attachment.id;
        open.setAttribute('aria-label', `${tr('Посмотреть изображение', 'Preview image')}: ${visual.alt}`);
        open.append(visual); preview.append(open);
      } else preview.append(visual);
      if (visual instanceof HTMLVideoElement) prepareVideoThumbnail(visual);
    } else {
      preview.innerHTML = `${iconMarkup('file')}<small></small>`;
      preview.querySelector('small').textContent = attachment.file.name || tr('Файл', 'File');
    }
    const remove = make('button', 'composer-attachment-remove');
    remove.innerHTML = iconMarkup('close');
    remove.type = 'button'; remove.dataset.removeComposerAttachment = attachment.id;
    remove.setAttribute('aria-label', tr('Убрать вложение', 'Remove attachment'));
    preview.title = attachment.file.name;
    let spoiler = null;
    if (attachment.kind === 'image') {
      spoiler = make('button', 'composer-spoiler-toggle', tr('Спойлер', 'Spoiler'));
      spoiler.type = 'button'; spoiler.dataset.toggleSpoiler = attachment.id;
      preview.append(spoiler);
    }
    preview.append(remove);
    return { preview, remove, spoiler, file: attachment.file, url: attachment.previewUrl, kind: attachment.kind, id: attachment.id };
  };

  const openPhoto = (attachment, trigger) => {
    const url = URL.createObjectURL(attachment.file);
    openStandaloneMedia({ trigger, url, title: attachment.file.name || tr('Изображение', 'Image'), download: attachment.file.name, ownsUrl: true });
  };
  const mountPhotoComposer = () => window.TaktPhotoComposer({
    host: composerAttachments, messageArea, layout: mediaAlbumLayout, release: releaseComposerAttachment,
    tr, getLocale, getCompression, formatSize, limit: composerAttachmentLimit,
    getPreparation: item => composerImagePreparations.get(item.file),
    currentKey: () => composerKey(getChatId()), openPhoto, dismissMobileKeyboard,
    onPick: () => app.querySelector('[data-attachment="photo"]')?.click(),
    onChange: (owner, items) => {
      const chatId = Number(getChatId());
      if (owner !== composerKey(chatId) || !chatId || messageInput.disabled || attachmentsFrozen(chatId)) return false;
      if (items.length) composerAttachmentDrafts.set(chatId, items);
      else composerAttachmentDrafts.delete(chatId);
      renderComposerAttachments(chatId);
      void persistDraft(chatId).catch(() => {});
      return true;
    },
    onClose: () => renderComposerAttachments(),
  });

  const renderComposerAttachments = (chatId = getChatId()) => {
    const attachments = chatId ? composerDraftAttachments(chatId) : [];
    syncComposerFeedback?.(composerKey(chatId), attachments);
    const owner = composerKey(chatId);
    const album = mobileLayoutPreference.matches && mediaAlbumLayout && window.TaktPhotoComposer
      && (attachments.length || photoComposer?.hasSelection(owner))
      && attachments.every(item => item.kind === 'image');
    let retainedImages;
    if (!album && photoComposer) {
      retainedImages = new Map(attachments.filter(item=>item.kind==='image').map(item=>[item,photoComposer.takePreview(item)]));
      photoComposer.destroy();
      photoComposer = null;
    }
    composerAttachments.hidden = !attachments.length && !album;
    warmComposerImages(chatId, attachments);
    syncComposerAttachmentCount(chatId, attachments);
    const preparation = composerPreparationStates.get(composerKey(chatId));
    const frozen = attachmentsFrozen(chatId);
    const locale = getLocale();
    if (album) {
      if (!photoComposer) {
        mountedPreviews.clear();
        composerAttachments.replaceChildren();
        photoComposer = mountPhotoComposer();
      }
      photoComposer.render({owner, items:attachments, locked:frozen, preparation, limitError:composerAttachmentLimitError === owner});
      syncComposerState();
      return;
    }
    if (mountedPreviewLocale !== locale) mountedPreviews.clear();
    mountedPreviewLocale = locale;
    const children = [];
    if (preparation) {
      const summary = make('div', 'composer-attachments-summary');
      const count = attachments.length;
      summary.append(
        make('strong', '', locale === 'en' ? `${count} file${count === 1 ? '' : 's'}` : `Файлов: ${count}`),
        make('small', '', `${tr('Подготовка', 'Preparing')} ${Math.max(1, preparation.index)}/${preparation.total}`),
      );
      const cancel = make('button', '', tr('Отменить', 'Cancel'));
      cancel.type = 'button'; cancel.dataset.cancelComposerPreparation = '';
      cancel.disabled = preparation.cancelled;
      summary.append(cancel);
      children.push(summary);
    }
    const nextPreviews = new Map();
    attachments.forEach((attachment, index) => {
      let entry = mountedPreviews.get(attachment);
      if (!entry || entry.file !== attachment.file || entry.url !== attachment.previewUrl || entry.kind !== attachment.kind || entry.id !== attachment.id) {
        entry = createAttachmentPreview(attachment,retainedImages?.get(attachment));
      }
      nextPreviews.set(attachment, entry);
      const { preview, spoiler } = entry;
      entry.remove.disabled = frozen;
      preview.classList.toggle('is-preparing', Boolean(preparation && preparation.index === index + 1));
      preview.classList.toggle('is-prepared', Boolean(preparation && preparation.completed > index));
      if (spoiler) {
        const concealed = Boolean(attachment.spoiler);
        const pressed = String(concealed);
        if (spoiler.getAttribute('aria-pressed') !== pressed) spoiler.setAttribute('aria-pressed', pressed);
        spoiler.disabled = frozen;
        preview.classList.toggle('has-spoiler', concealed);
      }
      children.push(preview);
    });
    mountedPreviews = nextPreviews;
    const retained = new Set(children);
    for (const node of [...composerAttachments.children]) if (!retained.has(node)) node.remove();
    children.forEach((node, index) => {
      if (composerAttachments.children[index] !== node) composerAttachments.insertBefore(node, composerAttachments.children[index] || null);
    });
    syncComposerState();
  };

  const clearComposerAttachments = (chatId = getChatId()) => {
    const key = Number(chatId);
    if (key === Number(getChatId())) photoComposer?.reset();
    const attachments = composerAttachmentDrafts.get(key) || [];
    attachments.forEach(releaseComposerAttachment);
    composerAttachmentDrafts.delete(key);
    if (key === Number(getChatId())) renderComposerAttachments(key);
  };

  const composerAttachmentLimit = 20;
  let photoComposer = null;
  // Once the transfer intent exists, retry will reuse its exact bytes and IDs.
  // An edit at that point could silently send a photo the user just removed.
  const attachmentsFrozen = chatId => {
    const key = composerKey(chatId);
    return composerPreparationStates.has(key) || Boolean(localComposerDrafts?.get(key)?.pendingItems);
  };
  const stageComposerFiles = (files, { asFile = false, compression } = {}) => {
    // A drop on the explicit compression target remembers the chosen preset.
    if (compression === true) compression = getCompression(true);
    const chatId = Number(getChatId());
    if (!chatId || messageInput.disabled) return false;
    if (attachmentsFrozen(chatId)) {
      showToast(tr('Сначала завершите предыдущую отправку.', 'Finish the previous send first.'));
      return false;
    }
    const current = composerDraftAttachments(chatId);
    const available = Math.max(0, composerAttachmentLimit - current.length);
    const picked = [...files].filter(file => file instanceof File);
    if (!asFile && picked.some(file => !file.size && (/^image\//i.test(file.type) || /\.(?:jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.name)))) {
      showToast(tr('Не удалось прочитать фото. Выберите его заново.', 'Couldn’t read the photo. Select it again.'), {tone:'error'});
    }
    const candidates = picked.filter(file => file.size > 0).map(normalizedImageFile);
    const oversized = candidates.filter((file) => {
      const type = String(file.type || '').toLowerCase();
      if (!asFile && type.startsWith('image/')) return false; // Images can fit after compression.
      return file.size > 100 * 1024 * 1024;
    });
    if (oversized.length) showToast(`${tr('Не добавлены слишком большие файлы', 'Files exceed the size limit')}: ${oversized.map((file) => file.name).join(', ')}. ${tr('До 100 МБ на файл.', 'Up to 100 MB per file.')}`);
    const oversizedFiles = new Set(oversized);
    const eligible = candidates.filter((file) => !oversizedFiles.has(file));
    const accepted = eligible.slice(0, available);
    if (eligible.length > accepted.length) {
      composerAttachmentLimitError = composerKey(chatId);
      showToast(tr(
        `Лимит — ${composerAttachmentLimit} вложений. Лишние файлы не добавлены.`,
        `The limit is ${composerAttachmentLimit} attachments. Extra files were not attached.`,
      ), { tone: 'error' });
      if (!accepted.length) syncComposerAttachmentCount(chatId, current);
    }
    if (!accepted.length) return false;
    const additions = accepted.map((file) => {
      const type = String(file.type || '').toLowerCase();
      const kind = asFile ? 'file' : type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'file';
      // Start copying picker-backed bytes before draft database I/O or preview decoding.
      if (androidBlobStorage) void durableBlobCopy(file).catch(() => {});
      return {
        id: crypto.randomUUID(), file, kind,
        compression: kind === 'image' ? compression ?? photoComposer?.quality(composerKey(chatId)) : compression,
        previewUrl: kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : '',
      };
    });
    composerAttachmentDrafts.set(chatId, [...current, ...additions]);
    renderComposerAttachments(chatId);
    void persistDraft(chatId).catch(() => {});
    if (mobileLayoutPreference.matches) dismissMobileKeyboard();
    else focusComposer({ force: true, immediate: true });
    return true;
  };

  const attachmentControlSelector = [
    '[data-cancel-composer-preparation]', '[data-move-composer-attachment]', '[data-preview-composer-attachment]',
    '[data-toggle-spoiler]', '[data-remove-composer-attachment]',
  ].join(', ');

  const handleComposerAttachmentClick = (event) => {
    const button = event.target.closest(attachmentControlSelector);
    if (!button) return false;
    const chatId = Number(getChatId());
    const control = button.dataset;
    if ('cancelComposerPreparation' in control) {
      const preparation = composerPreparationStates.get(composerKey(chatId));
      if (preparation) {
        preparation.cancelled = true;
        button.disabled = true;
        button.textContent = tr('Отменяем…', 'Cancelling…');
      }
      return true;
    }

    const attachments = composerDraftAttachments(chatId);
    if ('previewComposerAttachment' in control) {
      const attachment = attachments.find(item => item.id === control.previewComposerAttachment);
      if (attachment?.kind === 'image') openPhoto(attachment, button);
      return true;
    }
    if (messageInput.disabled || attachmentsFrozen(chatId)) return true;
    if ('moveComposerAttachment' in control) {
      const from = attachments.findIndex(item => item.id === control.moveComposerAttachment);
      const to = from + Number(control.direction);
      if (from >= 0 && to >= 0 && to < attachments.length) {
        const reordered = [...attachments];
        [reordered[from], reordered[to]] = [reordered[to], reordered[from]];
        composerAttachmentDrafts.set(chatId, reordered);
        renderComposerAttachments(chatId);
        void persistDraft(chatId).catch(() => {});
        const moved = [...composerAttachments.querySelectorAll('[data-move-composer-attachment]')]
          .find(candidate => candidate.dataset.moveComposerAttachment === control.moveComposerAttachment && !candidate.disabled);
        moved?.focus({ preventScroll: true });
      }
      return true;
    }
    if ('toggleSpoiler' in control) {
      const attachment = attachments.find(item => item.id === control.toggleSpoiler);
      if (attachment) {
        attachment.spoiler = !attachment.spoiler;
        renderComposerAttachments(chatId);
        void persistDraft(chatId).catch(() => {});
      }
      return true;
    }
    const index = attachments.findIndex(item => item.id === control.removeComposerAttachment);
    if (index < 0) return true;
    releaseComposerAttachment(attachments[index]);
    const remaining = attachments.filter((_attachment, position) => position !== index);
    if (remaining.length) composerAttachmentDrafts.set(chatId, remaining);
    else composerAttachmentDrafts.delete(chatId);
    renderComposerAttachments(chatId);
    void persistDraft(chatId).catch(() => {});
    return true;
  };

  mobileLayoutPreference.addEventListener?.('change', () => renderComposerAttachments());
  return { handleComposerAttachmentClick, releaseComposerAttachment, renderComposerAttachments, clearComposerAttachments, stageComposerFiles,
    warmComposerImages, syncComposerAttachmentCount, capturePhotoMotion: clientId => photoComposer?.captureSendMotion(clientId) };
};
})();
