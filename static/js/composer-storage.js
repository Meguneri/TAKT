(() => {
'use strict';

window.TaktComposerStorage = ({
  tr, openClientDatabase, waitForClientOperation,
}) => {
  const composerWriteChains = new Map();
  const queuedPhotoEdits = new WeakMap();

  const invalidBlobStorageError = (error) => /(?:InvalidBlob|write blobs)/i.test(`${error?.name || ''} ${error?.message || ''}`);
  const quotaStorageError = (error) => error?.name === 'QuotaExceededError'
    || /(?:quota|disk is full|not enough space|insufficient storage)/i.test(String(error?.message || ''));
  const attachmentStorageUnavailable = (error) => error?.code === 'LOCAL_BLOB_STAGING_FAILED'
    || invalidBlobStorageError(error) || quotaStorageError(error);
  const composerStorageErrorCopy = (error) => error?.code === 'INVALID_LOCAL_FILE'
    ? tr('Не удалось прочитать выбранный файл. Уберите его из черновика и прикрепите локальную копию. Текст сохранён.', 'Could not read the selected file. Remove it from the draft and attach a local copy. Your text is retained.')
    : quotaStorageError(error) || quotaStorageError(error?.cause)
      ? tr('Недостаточно места для сохранения файла. Очистите кэш или освободите место и повторите.', 'Not enough space to save the file. Clear the cache or free some space and retry.')
      : tr('Черновик не сохранён на устройстве. Нажмите «Повторить».', 'Draft not saved on this device. Press Retry.');
  const androidBlobStorage = /Android/i.test(navigator.userAgent || '');
  const durableBlobCopies = new WeakMap();
  const durableBlobChunkSize = 1024 * 1024;
  let durableBlobCopyChain = Promise.resolve();
  // WebViews may drop a connection while suspended. A normal close() does
  // not dispatch "close", so also handle rejection at transaction creation.
  const fileStore = (name, connect, unavailable) => {
    let pending;
    const open = () => {
      if (pending) return pending;
      const forget = () => { if (pending === opening) pending = null; };
      const opening = connect().then(database => {
        database?.addEventListener?.('close', forget, { once: true });
        database?.addEventListener?.('versionchange', forget, { once: true });
        return database;
      }, error => { forget(); throw error; });
      pending = opening;
      return opening;
    };
    const run = async (mode, operation) => {
      for (let attempt = 0; ; attempt++) {
        const opening = open();
        const database = await opening;
        if (!database) throw new Error(unavailable);
        let transaction;
        try { transaction = database.transaction(name, mode); }
        catch (error) {
          if (error?.name !== 'InvalidStateError') throw error;
          if (pending === opening) pending = null;
          if (attempt) throw error;
          continue;
        }
        return operation(transaction);
      }
    };
    return { open, run, reset: () => { pending = null; } };
  };
  // On a bubbling request error, transaction.error may still be null.
  const requestError = event => event?.target?.error || event?.currentTarget?.error || new Error('File storage request failed');
  const staging = fileStore('chunks', () => openClientDatabase('takt-blob-staging', (database) => {
      database.createObjectStore('chunks', { keyPath: 'key' });
    }).then(async (database) => {
      if (!database) return database;
      // A terminated tab can leave its current scratch chunk behind. These
      // records never contain the only saved draft/outbox copy.
      const tx = database.transaction('chunks', 'readwrite');
      const complete = new Promise((resolve, reject) => {
        const request = tx.objectStore('chunks').openCursor();
        request.addEventListener('success', () => {
          const cursor = request.result;
          if (!cursor) return;
          if (Number(cursor.value.createdAt || 0) < Date.now() - 86400000) cursor.delete();
          cursor.continue();
        });
        tx.addEventListener('complete', resolve);
        tx.addEventListener('abort', () => reject(tx.error || new Error('File scratch cleanup aborted')));
        tx.addEventListener('error', event => reject(requestError(event)));
      });
      await waitForClientOperation(complete, 12000, () => { try { tx.abort(); } catch {} });
      return database;
    }), 'Local file storage unavailable');
  const durableBlobChunk = async (bytes) => {
    const key = crypto.randomUUID();
    const transaction = (mode, operation) => staging.run(mode, tx => {
      const complete = new Promise((resolve, reject) => {
        let request;
        try { request = operation(tx.objectStore('chunks')); }
        catch (error) { tx.abort(); reject(error); return; }
        tx.addEventListener('complete', () => resolve(request?.result));
        tx.addEventListener('abort', () => reject(tx.error || new Error('File copy aborted')));
        tx.addEventListener('error', event => reject(requestError(event)));
      });
      return waitForClientOperation(complete, 12000, () => { try { tx.abort(); } catch {} });
    });
    try {
      // Commit first, then obtain an immutable storage-backed Blob. The final
      // File joins these Blob handles, never a whole album of ArrayBuffers.
      await transaction('readwrite', (store) => store.put({ key, createdAt: Date.now(), blob: new Blob([bytes]) }));
      const stored = await transaction('readonly', (store) => store.get(key));
      if (!(stored?.blob instanceof Blob) || stored.blob.size !== bytes.byteLength) throw new Error('InvalidBlob chunk mismatch');
      return stored.blob;
    } finally {
      // A retrieved Blob is an independent immutable snapshot. Deleting this
      // scratch record cannot invalidate it or the target draft/outbox copy.
      await transaction('readwrite', (store) => store.delete(key)).catch(() => {});
    }
  };
  const durableBlobCopy = async (value, fileName = '') => {
    if (typeof Blob === 'undefined' || !(value instanceof Blob)) return value;
    let copy = durableBlobCopies.get(value);
    if (!copy) {
      // This queue is shared by all chats and composer/outbox writes. Even
      // simultaneous snapshots allocate at most one 1 MiB input byte buffer.
      copy = durableBlobCopyChain.then(async () => {
        const parts = [];
        const read = async (blob) => {
          try {
            let bytes;
            try {
              bytes = await waitForClientOperation(blob.arrayBuffer(), 8000);
              if (bytes?.byteLength !== blob.size) throw new Error('Incomplete picker read');
            }
            catch (error) {
              if (typeof FileReader !== 'function') throw error;
              const reader = new FileReader();
              bytes = await waitForClientOperation(new Promise((resolve, reject) => {
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(reader.error || error);
                reader.onabort = () => reject(error);
                reader.readAsArrayBuffer(blob);
              }), 8000, () => reader.abort());
            }
            if (bytes?.byteLength !== blob.size) throw new Error('Source file size changed');
            return bytes;
          } catch (cause) {
            const error = new Error(composerStorageErrorCopy({ code: 'INVALID_LOCAL_FILE' }), { cause });
            error.code = 'INVALID_LOCAL_FILE';
            throw error;
          }
        };
        if (value.size <= durableBlobChunkSize) parts.push(await read(value));
        else {
          for (let offset = 0; offset < value.size; offset += durableBlobChunkSize) {
            const chunk = value.slice(offset, Math.min(value.size, offset + durableBlobChunkSize));
            const bytes = await read(chunk);
            try { parts.push(await durableBlobChunk(bytes)); }
            catch (cause) {
              const error = new Error('Local attachment staging failed', { cause });
              error.code = 'LOCAL_BLOB_STAGING_FAILED';
              throw error;
            }
          }
        }
        const options = { type: value.type || 'application/octet-stream' };
        const detached = typeof File === 'function' && (fileName || value instanceof File)
          ? new File(parts, fileName || value.name, { ...options, lastModified: Number(value.lastModified) || Date.now() })
          : new Blob(parts, options);
        durableBlobCopies.set(detached, Promise.resolve(detached));
        return detached;
      }).catch((error) => {
        durableBlobCopies.delete(value);
        throw error;
      });
      durableBlobCopyChain = copy.then(() => undefined, () => undefined);
      durableBlobCopies.set(value, copy);
    }
    return copy;
  };
  const durableAttachmentCopy = async (attachment, copyBlob = durableBlobCopy) => {
    if (!attachment) return attachment;
    const copyPreview = async (blob) => {
      try { return await copyBlob(blob); }
      catch (error) {
        if (error?.code !== 'INVALID_LOCAL_FILE') throw error;
        return null;
      }
    };
    return {
      ...attachment,
      file: await copyBlob(attachment.file, attachment.fileName || attachment.file?.name || ''),
      preview: await copyPreview(attachment.preview),
      thumbnail: await copyPreview(attachment.thumbnail),
    };
  };
  const durableOutboxCopy = async (item, copyBlob = durableBlobCopy) => item?.type === 'album'
    ? { ...item, attachments: await Promise.all((item.attachments || []).map((attachment) => durableAttachmentCopy(attachment, copyBlob))) }
    : durableAttachmentCopy(item, copyBlob);
  const durableComposerSnapshot = async (snapshot) => ({
    ...snapshot,
    attachments: await Promise.all((snapshot.attachments || []).map(async (attachment, index) => {
      try { return await durableAttachmentCopy(attachment); }
      catch (cause) {
        if (cause?.code !== 'INVALID_LOCAL_FILE') throw cause;
        // The same read can belong to two different album orders. Keep the
        // position on this snapshot's error, never on the shared read.
        throw Object.assign(new Error('Unreadable attachment', {cause}), {code:cause.code, attachmentIndex:index + 1});
      }
    })),
    pendingItems: snapshot.pendingItems
      ? await Promise.all(snapshot.pendingItems.map((item) => durableOutboxCopy(item)))
      : snapshot.pendingItems,
  });
  const drafts = fileStore('drafts', () => openClientDatabase('takt-composer', (database) => {
    database.createObjectStore('drafts', { keyPath: 'key' }).createIndex('userId', 'userId');
  }), 'Local draft storage unavailable');
  const openComposerDatabase = drafts.open;
  const writeComposerRecord = (snapshot) => {
    const previous = composerWriteChains.get(snapshot.key) || Promise.resolve();
    // Keep only the newest selection behind a slow write. Every caller waits
    // for the same commit. A send intent, cleanup or admission change is a barrier.
    const photoEdit = snapshot.dirty && !snapshot.pendingItems && !snapshot.retired
      && snapshot.attachments?.length && snapshot.attachments.every(item => item.kind === 'image');
    const queued = photoEdit && queuedPhotoEdits.get(previous);
    if (queued && queued.updatedAt <= snapshot.updatedAt
        && Number(queued.eventsAfter || 0) === Number(snapshot.eventsAfter || 0)) {
      queuedPhotoEdits.set(previous, snapshot);
      return previous;
    }
    const pending = previous.catch(() => {}).then(async () => {
      if (photoEdit) {
        snapshot = queuedPhotoEdits.get(pending);
        queuedPhotoEdits.delete(pending);
      }
      const write = record => drafts.run('readwrite', transaction => {
        const complete = new Promise((resolve, reject) => {
          transaction.addEventListener('complete', resolve, { once: true });
          transaction.addEventListener('abort', () => reject(transaction.error || new Error('Draft write aborted')), { once: true });
          transaction.addEventListener('error', event => reject(requestError(event)), { once: true });
          const store = transaction.objectStore('drafts');
          const read = store.get(record.key);
          read.addEventListener('success', () => {
            try {
              const prior = read.result;
              if (prior && record.retired && Number(record.eventsAfter || 0) !== Number(prior.eventsAfter || 0)) return;
              if (!prior || record.updatedAt >= prior.updatedAt) store.put(record);
            }
            catch (error) { transaction.abort(); reject(error); }
          });
        });
        return waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
      });
      const record = androidBlobStorage ? await durableComposerSnapshot(snapshot) : snapshot;
      try { await write(record); }
      catch (error) {
        if (record !== snapshot || !invalidBlobStorageError(error)) throw error;
        await write(await durableComposerSnapshot(snapshot));
      }
    });
    if (photoEdit) queuedPhotoEdits.set(pending, snapshot);
    composerWriteChains.set(snapshot.key, pending);
    void pending.finally(() => { if (composerWriteChains.get(snapshot.key) === pending) composerWriteChains.delete(snapshot.key); }).catch(() => {});
    return pending;
  };
  const resetComposerStorage = () => {
    drafts.reset();
    staging.reset();
  };

  return { androidBlobStorage, durableBlobCopy, durableAttachmentCopy, durableOutboxCopy,
    getDetachedBlobCopy: (blob) => durableBlobCopies.get(blob), durableComposerSnapshot,
    attachmentStorageUnavailable, composerStorageErrorCopy, openComposerDatabase, writeComposerRecord, resetComposerStorage,
    waitForComposerWrites: () => Promise.allSettled([...composerWriteChains.values()]) };
};
})();
