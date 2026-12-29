(() => {
'use strict';

window.TaktOutboxTransport = ({
  tr, requestJson, waitForClientOperation, retryAfterSeconds, activeUploadRequests, cancelledUploadIds,
  deviceId, deviceLabel, getUploadCredentials, getUserId, isSessionPaused, renderOutboxItem, putOutboxItem,
}) => {
  const appleWebKitUpload = /(?:Macintosh|iPhone|iPad|iPod)/i.test(navigator.userAgent);
  const androidWebViewUpload = /Android/i.test(navigator.userAgent);
  const preparedComposerUploadBlobs = new WeakSet();
  const materializeUploadBlob = async (value, fileName = '') => {
    if (!(value instanceof Blob)
      || preparedComposerUploadBlobs.has(value)
      || (!appleWebKitUpload && !(androidWebViewUpload && value.size <= 16 * 1024 * 1024))) return value;
    // WebViews can restore a File with valid metadata but an unreadable backing
    // store. Verify and detach ordinary photos just before multipart encoding;
    // avoid another full in-memory copy for large videos and files.
    let bytes;
    try { bytes = await value.arrayBuffer(); }
    catch {
      const error = new Error(tr('Устройство не смогло прочитать файл. Удалите неотправленное вложение и выберите его заново.', 'The device could not read this file. Remove the unsent attachment and select it again.'));
      error.status = 422; error.code = 'LOCAL_FILE_UNREADABLE'; throw error;
    }
    if (bytes.byteLength !== value.size) {
      const error = new Error(tr('Не удалось восстановить файл для отправки. Выберите его заново.', 'The file could not be restored for upload. Select it again.'));
      error.status = 422; error.code = 'LOCAL_FILE_UNREADABLE'; throw error;
    }
    const options = { type: value.type || 'application/octet-stream' };
    return fileName
      ? new File([bytes], fileName, { ...options, lastModified: Number(value.lastModified) || Date.now() })
      : new Blob([bytes], options);
  };

  const uploadOutboxAttachment = async (item, onProgress, attachment = item, position = 0, total = 1, requireOwner) => {
    if (cancelledUploadIds.has(item.clientId)) { const error = new Error('Upload cancelled'); error.cancelled = true; throw error; }
    const uploadFile = await materializeUploadBlob(attachment.file, attachment.fileName);
    if (attachment.kind === 'image' && (!(uploadFile instanceof Blob) || !uploadFile.size)) {
      throw Object.assign(new Error('Missing photo'), { status: 422, code: 'LOCAL_FILE_UNREADABLE' });
    }
    // Only the original is required. A restored WebView can lose one of the
    // generated previews independently of the selected file.
    const optional = async value => {
      if (!value) return null;
      try { return await materializeUploadBlob(value); }
      catch (error) {
        if (error.code === 'LOCAL_FILE_UNREADABLE') return null;
        throw error;
      }
    };
    const uploadPreview = await optional(attachment.preview);
    const uploadThumbnail = await optional(attachment.thumbnail);
    // File reads can outlive a logout. Never borrow the next session's
    // credentials for a file that started preparing in an earlier one.
    requireOwner?.();
    if (cancelledUploadIds.has(item.clientId)) { const error = new Error('Upload cancelled'); error.cancelled = true; throw error; }
    const post = (preview, thumbnail) => new Promise((resolve, reject) => {
      if (cancelledUploadIds.has(item.clientId)) { const error = new Error('Upload cancelled'); error.cancelled = true; reject(error); return; }
      const request = new XMLHttpRequest();
      let stalled = false;
      let idleTimer;
      const resetIdleTimer = () => {
        window.clearTimeout(idleTimer);
        idleTimer = window.setTimeout(() => { stalled = true; request.abort(); }, 45000);
      };
      request.addEventListener('loadend', () => window.clearTimeout(idleTimer));
      activeUploadRequests.set(item.clientId, request);
      const admission = item.eventsAfter == null ? '' : '?events_after=' + Number(item.eventsAfter);
      request.open('POST', `/api/chats/${item.chatId}/attachments` + admission);
      request.responseType = 'json'; request.withCredentials = true;
      const { csrfToken, devicePublicKey } = getUploadCredentials();
      if (csrfToken) request.setRequestHeader('X-CSRF-Token', csrfToken);
      request.setRequestHeader('X-Takt-Device-Id', deviceId);
      request.setRequestHeader('X-Takt-Device-Label', deviceLabel);
      if (devicePublicKey) request.setRequestHeader('X-Takt-Device-Key', devicePublicKey);
      let lastReportedProgress;
      request.upload.addEventListener('progress', (event) => {
        resetIdleTimer();
        if (!event.lengthComputable || event.total <= 0) return;
        const progress = Math.min(99, Math.round((event.loaded / event.total) * 100));
        if (progress === lastReportedProgress) return;
        lastReportedProgress = progress;
        onProgress(progress);
      });
      request.addEventListener('load', () => {
        activeUploadRequests.delete(item.clientId);
        const data = request.response || {};
        if (request.status >= 200 && request.status < 300) resolve(data);
        else {
          const error = new Error(data.error || tr('Не удалось загрузить файл', 'The file could not be uploaded'));
          if (typeof data.error === 'string') error.serverReason = data.error;
          error.status = request.status;
          error.code = data.code || '';
          error.retryAfter = retryAfterSeconds(data.retry_after ?? request.getResponseHeader('Retry-After'));
          reject(error);
        }
      });
      request.addEventListener('error', () => {
        activeUploadRequests.delete(item.clientId);
        const unreadable = request.taktTransportFailureCode === 'UPLOAD_BODY_READ';
        const error = new TypeError(unreadable
          ? tr('Устройство не смогло прочитать файл. Удалите неотправленное вложение и выберите его заново.', 'The device could not read the file. Remove the unsent attachment and select it again.')
          : tr('Сбой сети при отправке файла. Такт повторит попытку.', 'Network error while sending the file. Takt will retry.'));
        if (unreadable) { error.status = 422; error.code = 'LOCAL_FILE_UNREADABLE'; error.uploadBodyRead = true; }
        reject(error);
      });
      request.addEventListener('abort', () => {
        activeUploadRequests.delete(item.clientId);
        const error = new Error(stalled ? tr('Сервер не отвечает на загрузку. Повторим отправку.', 'Upload stalled. Sending will be retried.') : tr('Загрузка отменена', 'Upload cancelled'));
        if (stalled) error.status = 408; else error.cancelled = true;
        reject(error);
      });
      const form = new FormData();
      form.append('file', uploadFile, attachment.fileName);
      if (preview) form.append('preview', preview, 'preview.webp');
      if (thumbnail) form.append('thumbnail', thumbnail, 'thumbnail.webp');
      form.append('kind', attachment.kind);
      if (attachment.spoiler) form.append('spoiler', '1');
      form.append('client_id', attachment.clientId || item.clientId);
      form.append('message_client_id', item.clientId);
      form.append('position', String(position));
      form.append('total', String(total));
      if (position === 0 && item.body) form.append('body', item.body);
      if (position === 0 && item.reply?.id) form.append('reply_to_id', String(item.reply.id));
      if (position === 0 && item.reply?.quote) form.append('reply_quote', item.reply.quote);
      if (attachment.width) form.append('width', String(attachment.width));
      if (attachment.height) form.append('height', String(attachment.height));
      if (attachment.transcript) form.append('transcript', attachment.transcript);
      resetIdleTimer();
      try { request.send(form); } catch (error) { window.clearTimeout(idleTimer); activeUploadRequests.delete(item.clientId); reject(error); }
    });
    return post(uploadPreview, uploadThumbnail).catch(error => {
      // Android's UPLOAD_BODY_READ happens before the bridge starts a request.
      // Isolate a broken derivative just once. Ordinary network errors, owner
      // changes and user cancellations must go back to the queue unchanged.
      if (!error.uploadBodyRead || !(uploadPreview || uploadThumbnail)) throw error;
      requireOwner?.();
      return post(null, null);
    });
  };

  const requestOutboxJson = (url, options) => {
    const controller = new AbortController();
    return waitForClientOperation(requestJson(url, { ...options, signal: controller.signal }), 20000, () => controller.abort());
  };
  const albumUploadProgress = (attachments) => {
    let total = 0, uploaded = 0;
    for (const attachment of attachments) {
      const bytes = Math.max(1, Number(attachment.fileSize || attachment.file?.size) || 1);
      const progress = attachment.uploadState === 'sent' ? 100 : Math.max(0, Math.min(99, Number(attachment.uploadProgress) || 0));
      total += bytes; uploaded += bytes * progress;
    }
    return total ? Math.min(99, Math.round(uploaded / total)) : 0;
  };
  const photoUploadError = (error, position, total) => {
    // Earlier files are staged, never sent as individual messages. Only
    // point to a particular photo when fixing that file could help.
    const last = position === total - 1;
    const unconfirmed = tr('Сервер не подтвердил отправку.', 'The server did not confirm delivery.');
    if (!error) return new TypeError(last ? unconfirmed
      : tr('Сервер не подтвердил загрузку фото.', 'The server did not confirm the upload.'));
    const status = error.status;
    // Prefer a short API explanation, excluding raw gateway pages, common
    // credential/path markers and unrelated draft errors.
    const reason = error.serverReason?.trim() || '';
    const safe = reason.length <= 180 && !/[<>\r\n\\]|:\/\/|(?:^|\s)\/\S|token|password|cookie|authorization|bearer|черновик|\bdraft\b/i.test(reason)
      ? reason.replace(/[.!]+$/, '') : '';
    const fileProblem = status === 413 || status === 415 || status === 422 || error.code === 'LOCAL_FILE_UNREADABLE';
    let subject = total === 1 ? tr('Не удалось загрузить фото. ', 'Could not upload photo. ')
      : fileProblem ? tr(`Фото №${position + 1}. `, `Photo #${position + 1}. `) : '';
    let detail;
    if (error.code === 'LOCAL_FILE_UNREADABLE' && !safe) {
      detail = tr('Устройство не смогло прочитать файл. Выберите фото заново.', 'The file could not be read. Select the photo again.');
    } else if (status === 413) {
      detail = (safe || tr('Лимит на файл — 100 МБ', 'The limit is 100 MB per file'))
        + tr('. Уменьшите размер или выберите другое фото.', '. Reduce the size or select another photo.');
    } else if (!status || status === 408 || status === 425 || status === 429 || status >= 500) {
      // The final upload might have committed before the response was lost.
      subject = last && (!status || status === 408 || status >= 500) ? unconfirmed + ' ' : '';
      const fallback = !status ? tr('Прервалась связь', 'Connection lost')
        : status === 408 ? tr('Сервер не ответил вовремя', 'The server did not respond in time')
        : status === 429 ? tr('Слишком много запросов', 'Too many requests')
        : tr('Сервер временно недоступен', 'The server is temporarily unavailable');
      detail = (safe || fallback) + '.';
    } else {
      detail = safe ? safe + '.' : tr('Сервер отклонил файл. Проверьте доступ к чату и формат фото.', 'The server rejected the file. Check your chat access and photo format.');
    }
    return Object.assign(new Error(subject + detail), { status, code: error.code, retryAfter: error.retryAfter });
  };
  const confirmsUpload = response => Number.isSafeInteger(response?.message?.id) && response.message.id > 0;
  const sendOutboxItem = async (item, ownsItem = () => true) => {
    const ownsSession = () => ownsItem() && !isSessionPaused() && Number(item.userId) === Number(getUserId());
    const target = url => item.eventsAfter == null ? url
      : url + (url.includes('?') ? '&' : '?') + 'events_after=' + Number(item.eventsAfter);
    const requireOwner = () => {
      if (!ownsSession()) { const error = new Error('Outbox session changed'); error.cancelled = true; throw error; }
    };
    requireOwner();
    if (item.type === 'operation') {
      return requestOutboxJson(target(item.url), {
        method: item.method,
        body: item.payload === undefined ? undefined : JSON.stringify(item.payload),
      });
    }
    const sendPart = async (attachment, position, total, onProgress) => {
      try {
        return await uploadOutboxAttachment(item, onProgress, attachment, position, total, requireOwner);
      } catch (error) {
        if (error?.cancelled || attachment.kind !== 'image') throw error;
        throw photoUploadError(error, position, total);
      }
    };
    if (item.type === 'attachment') {
      item.uploadState = 'uploading';
      renderOutboxItem(item);
      const response = await sendPart(item, 0, 1, (progress) => {
        if (!ownsSession()) return;
        item.progress = progress; item.uploadProgress = progress; renderOutboxItem(item);
      });
      requireOwner();
      if (item.kind === 'image' && !confirmsUpload(response)) throw photoUploadError(null, 0, 1);
      return response;
    }
    if (item.type === 'album') {
      let response = null;
      const total = item.attachments.length;
      for (const [position, attachment] of item.attachments.entries()) {
        requireOwner();
        // Recheck the final position if the app stopped after publication but
        // before removing the album from the durable outbox.
        if (attachment.uploadState === 'sent' && position < total - 1) continue;
        item.uploadIndex = position + 1;
        item.attachments.forEach((candidate, index) => {
          if (candidate.uploadState === 'sent') return;
          candidate.uploadState = index === position ? 'uploading' : 'queued';
        });
        renderOutboxItem(item);
        response = await sendPart(attachment, position, total, (progress) => {
          if (!ownsSession()) return;
          attachment.uploadProgress = progress;
          item.progress = albumUploadProgress(item.attachments);
          renderOutboxItem(item);
        });
        requireOwner();
        if (attachment.kind === 'image' && position < total - 1 && response?.staged !== true && !confirmsUpload(response)) {
          throw photoUploadError(null, position, total);
        }
        if (position === total - 1 && !confirmsUpload(response)) {
          // A restored server may have lost staged positions that were saved
          // by this device. Replay the same IDs to deduplicate surviving parts.
          for (const candidate of item.attachments) {
            candidate.uploadState = 'queued';
            candidate.uploadProgress = 0;
          }
          if (attachment.kind === 'image') throw photoUploadError(null, position, total);
          throw new TypeError(tr('Сервер не подтвердил отправку.', 'The server did not confirm delivery.'));
        }
        attachment.uploadState = 'sent'; attachment.uploadProgress = 100;
        item.progress = albumUploadProgress(item.attachments); renderOutboxItem(item);
        // Keep the confirmed positions across an app restart without re-uploading
        // them (which can consume the mobile upload rate-limit again).
        await putOutboxItem(item, false);
      }
      return response;
    }
    const endpoint = item.type === 'media' ? 'media' : 'messages';
    const body = item.type === 'media'
      ? { ...item.mediaPayload, client_id: item.clientId }
      : { body: item.body, reply_to_id: item.reply?.id || null, reply_quote: item.reply?.quote || '', client_id: item.clientId };
    return requestOutboxJson(target(`/api/chats/${item.chatId}/${endpoint}`), { method: 'POST', body: JSON.stringify(body) });
  };

  return { preparedComposerUploadBlobs, requestOutboxJson, sendOutboxItem };
};
})();
