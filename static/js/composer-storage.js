(() => {
'use strict';

window.TaktComposerStorage = ({
  tr, openClientDatabase, waitForClientOperation,
}) => {
  let composerDatabasePromise = null;
  const composerWriteChains = new Map();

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
  let durableBlobDatabasePromise = null;
  const durableBlobChunk = async (bytes) => {
    if (!durableBlobDatabasePromise) durableBlobDatabasePromise = openClientDatabase('takt-blob-staging', (database) => {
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
        tx.addEventListener('error', () => reject(tx.error));
      });
      await waitForClientOperation(complete, 12000, () => { try { tx.abort(); } catch {} });
      return database;
    }).catch((error) => { durableBlobDatabasePromise = null; throw error; });
    const database = await durableBlobDatabasePromise;
    if (!database) throw new Error('Local file storage unavailable');
    const key = crypto.randomUUID();
    const transaction = (mode, operation) => {
      const tx = database.transaction('chunks', mode);
      const complete = new Promise((resolve, reject) => {
        let request;
        try { request = operation(tx.objectStore('chunks')); }
        catch (error) { tx.abort(); reject(error); return; }
        tx.addEventListener('complete', () => resolve(request?.result));
        tx.addEventListener('abort', () => reject(tx.error || new Error('File copy aborted')));
        tx.addEventListener('error', () => reject(tx.error));
      });
      return waitForClientOperation(complete, 12000, () => { try { tx.abort(); } catch {} });
    };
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
    attachments: await Promise.all((snapshot.attachments || []).map((attachment) => durableAttachmentCopy(attachment))),
    pendingItems: snapshot.pendingItems
      ? await Promise.all(snapshot.pendingItems.map((item) => durableOutboxCopy(item)))
      : snapshot.pendingItems,
  });
  const openComposerDatabase = () => {
    if (!composerDatabasePromise) composerDatabasePromise = openClientDatabase('takt-composer', (database) => {
      database.createObjectStore('drafts', { keyPath: 'key' }).createIndex('userId', 'userId');
    }).catch((error) => { composerDatabasePromise = null; throw error; });
    return composerDatabasePromise;
  };
  const writeComposerRecord = (snapshot) => {
    const previous = composerWriteChains.get(snapshot.key) || Promise.resolve();
    const pending = previous.catch(() => {}).then(async () => {
      const database = await openComposerDatabase();
      if (!database) throw new Error('Local draft storage unavailable');
      const write = async (record) => {
        const transaction = database.transaction('drafts', 'readwrite');
        const complete = new Promise((resolve, reject) => {
          transaction.addEventListener('complete', resolve, { once: true });
          transaction.addEventListener('abort', () => reject(transaction.error || new Error('Draft write aborted')), { once: true });
          transaction.addEventListener('error', () => reject(transaction.error), { once: true });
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
        await waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
      };
      const record = androidBlobStorage ? await durableComposerSnapshot(snapshot) : snapshot;
      try { await write(record); }
      catch (error) {
        if (record !== snapshot || !invalidBlobStorageError(error)) throw error;
        await write(await durableComposerSnapshot(snapshot));
      }
    });
    composerWriteChains.set(snapshot.key, pending);
    void pending.finally(() => { if (composerWriteChains.get(snapshot.key) === pending) composerWriteChains.delete(snapshot.key); }).catch(() => {});
    return pending;
  };
  const resetComposerStorage = () => {
    composerDatabasePromise = null;
    durableBlobDatabasePromise = null;
  };

  return { androidBlobStorage, durableBlobCopy, durableAttachmentCopy, durableOutboxCopy,
    getDetachedBlobCopy: (blob) => durableBlobCopies.get(blob), durableComposerSnapshot,
    attachmentStorageUnavailable, composerStorageErrorCopy, openComposerDatabase, writeComposerRecord, resetComposerStorage,
    waitForComposerWrites: () => Promise.allSettled([...composerWriteChains.values()]) };
};
})();
