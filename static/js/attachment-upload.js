(() => {
'use strict';

window.TaktAttachmentUpload = ({
  normalizedImageFile, enqueueOutboxItem, tr, showToast, formatSize, getCompression, getChatId, getUserId, getRecordingEpoch,
}) => {
  // The composer also uses this rule to keep previews across SD/HD changes.
  // Drawing WebP/APNG/AVIF onto canvas could silently flatten their animation.
  const canCompressImage = file => file?.size >= 1024 * 1024 &&
    ['image/jpeg', 'image/jpg', 'image/heic', 'image/heif'].includes(String(file.type || '').toLowerCase());
  const compressImageForUpload = async (file, enabled = getCompression()) => {
    if (!enabled || !canCompressImage(file)) return file;
    const [maxSide, quality] = enabled === 'detail' ? [4096, .95]
      : enabled === 'compact' ? [1920, .82] : [3072, .90];
    let bitmap, canvas;
    try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch {
      try { bitmap = await createImageBitmap(file); }
      catch { return file; }
    }
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = Math.min(1, maxSide / Math.max(1, longest));
      canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d', { alpha: true });
      if (!context) return file;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
      // WebViews without a WebP encoder can silently return PNG from toBlob.
      if (!blob?.size || blob.type !== 'image/webp' || blob.size >= file.size * .92) return file;
      const baseName = String(file.name || `image-${Date.now()}`).replace(/\.[^.]+$/, '').slice(0, 190) || `image-${Date.now()}`;
      return new File([blob], `${baseName}.webp`, { type: 'image/webp', lastModified: file.lastModified || Date.now() });
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
      bitmap.close?.();
    }
  };

  const encodeUploadPreviews = async (source, width, height) => {
    const result = {};
    const canvas = document.createElement('canvas');
    try {
      for (const [name, size, quality] of [['preview', 1280, .88], ['thumbnail', 160, .76]]) {
        const scale = Math.min(1, size / Math.max(width, height));
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d');
        if (!context) continue;
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
        if (blob?.size <= 512 * 1024) result[name] = blob;
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
    return result;
  };
  const readUploadMediaDimensions = async (file) => {
    const type = String(file?.type || '').toLowerCase();
    if (type.startsWith('image/') && type !== 'image/svg+xml') {
      let bitmap;
      try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch {
        try { bitmap = await createImageBitmap(file); }
        catch { return null; }
      }
      const dimensions = { width: bitmap.width, height: bitmap.height };
      try { Object.assign(dimensions, await encodeUploadPreviews(bitmap, bitmap.width, bitmap.height)); }
      catch { /* A preview must never prevent sending the original. */ }
      finally { bitmap.close?.(); }
      return dimensions;
    }
    if (!type.startsWith('video/')) return null;
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve) => {
        const video = document.createElement('video');
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          video.pause(); video.removeAttribute('src'); video.load();
          resolve(value);
        };
        const dimensions = () => video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : null;
        const timer = window.setTimeout(() => finish(dimensions()), 4000);
        video.preload = 'auto'; video.muted = true; video.playsInline = true;
        let triedLater = false;
        const capture = async () => {
          if (settled) return;
          const later = !triedLater && window.TaktImageSources.laterPosterTime(video);
          if (later) {
            triedLater = true;
            video.addEventListener('seeked', capture, { once: true });
            try { video.currentTime = later; return; }
            catch { video.removeEventListener('seeked', capture); }
          }
          const size = dimensions();
          try { finish({ ...size, ...await encodeUploadPreviews(video, size.width, size.height) }); }
          catch { finish(size); }
        };
        video.addEventListener('loadeddata', () => {
          if (settled) return;
          // The very first frame is often a black fade-in. Seek within the clip
          // before making the bounded poster; the original upload is unchanged.
          const seek = Number.isFinite(video.duration) ? Math.min(.5, video.duration / 4) : 0;
          if (seek > 0) {
            video.addEventListener('seeked', () => { void capture(); }, { once: true });
            try { video.currentTime = seek; return; } catch { /* Capture the first available frame. */ }
          }
          void capture();
        }, { once: true });
        video.addEventListener('error', () => finish(null), { once: true });
        video.src = url;
      });
    } finally { URL.revokeObjectURL(url); }
  };

  const prepareAttachmentForUpload = async (file, kind = 'file', transcript = '', compression, { quiet = false } = {}) => {
    if (!file) return null;
    file = normalizedImageFile(file);
    let uploadFile = file;
    if (kind === 'image') {
      try { uploadFile = await compressImageForUpload(file, compression); }
      catch { uploadFile = file; }
    }
    const uploadLimit = 100 * 1024 * 1024;
    if (uploadFile.size > uploadLimit) {
      if (!quiet) showToast(tr('Файл больше 100 МБ', 'The file is larger than 100 MB'));
      return null;
    }
    if (!quiet && uploadFile !== file) {
      showToast(`${tr('Изображение сжато', 'Image compressed')}: ${formatSize(file.size)} → ${formatSize(uploadFile.size)}`, { tone: 'success' });
    }
    const dimensions = kind === 'voice' ? null : await readUploadMediaDimensions(uploadFile);
    const fileName = uploadFile.name || `voice-${Date.now()}.webm`;
    return {
      clientId: crypto.randomUUID(), file: uploadFile, fileName,
      fileType: uploadFile.type || 'application/octet-stream', fileSize: uploadFile.size,
      width: dimensions?.width || null, height: dimensions?.height || null,
      preview: dimensions?.preview || null, thumbnail: dimensions?.thumbnail || null,
      kind, transcript,
    };
  };

  const uploadAttachment = async (file, kind = 'file', transcript = '', targetChatId = getChatId(), messageContext = {}) => {
    const chatId = Number(targetChatId);
    const userId = Number(messageContext.userId || getUserId());
    if (!file || !chatId || !userId || Number(getUserId()) !== userId) return false;
    const prepared = await prepareAttachmentForUpload(file, kind, transcript, messageContext.compression);
    if (!prepared || Number(getUserId()) !== userId
      || messageContext.cancelled?.()
      || (messageContext.recordingEpoch != null && messageContext.recordingEpoch !== getRecordingEpoch())) return false;
    await enqueueOutboxItem({
      ...prepared, userId, chatId, type: 'attachment',
      body: messageContext.body || (kind === 'voice' ? tr('Голосовое сообщение', 'Voice message') : prepared.fileName),
      reply: messageContext.reply || null,
      createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
    });
    return true;
  };

  const uploadAttachmentAlbum = async (stagedAttachments, targetChatId = getChatId(), messageContext = {}) => {
    const chatId = Number(targetChatId);
    const userId = Number(getUserId());
    if (!chatId || !userId || stagedAttachments.length < 2) return false;
    const attachments = [];
    for (const attachment of stagedAttachments) {
      const prepared = await prepareAttachmentForUpload(attachment.file, attachment.kind, '', attachment.compression);
      if (prepared) attachments.push({ ...prepared, spoiler: Boolean(attachment.spoiler) });
    }
    if (Number(getUserId()) !== userId) return false;
    if (attachments.length < 2) {
      if (attachments[0]) await enqueueOutboxItem({
        ...attachments[0], userId, chatId, type: 'attachment',
        body: messageContext.body || attachments[0].fileName, reply: messageContext.reply || null,
        createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
      });
      return Boolean(attachments[0]);
    }
    await enqueueOutboxItem({
      clientId: crypto.randomUUID(), userId, chatId, type: 'album',
      body: messageContext.body || tr(`Медиа · ${attachments.length}`, `Media · ${attachments.length}`),
      reply: messageContext.reply || null,
      attachments, createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
    });
    return true;
  };

  return { canCompressImage, prepareAttachmentForUpload, uploadAttachment, uploadAttachmentAlbum };
};
})();
