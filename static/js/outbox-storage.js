(() => {
'use strict';

window.TaktOutboxStorage = ({
  openClientDatabase, waitForClientOperation, outboxMemory, outboxChannel, outboxTabId,
}) => {
  let outboxDatabasePromise = null;
  let persistentOutbox = false;

  const openOutboxDatabase = () => {
    // The memory-only mode is for clients without IndexedDB from the start.
    // Losing access later must not hide messages already on disk.
    if (!window.indexedDB) return persistentOutbox
      ? Promise.reject(new Error('Persistent outbox unavailable')) : Promise.resolve(null);
    persistentOutbox = true;
    if (outboxDatabasePromise) return outboxDatabasePromise;
    const forget = () => { if (outboxDatabasePromise === opening) outboxDatabasePromise = null; };
    const opening = openClientDatabase('takt-outbox', (database) => {
      const store = database.createObjectStore('items', { keyPath: 'clientId' });
      store.createIndex('userId', 'userId');
      store.createIndex('userChat', ['userId', 'chatId']);
    }).then(database => {
      if (!database) throw new Error('Persistent outbox unavailable');
      database.addEventListener?.('close', forget, { once: true });
      database.addEventListener?.('versionchange', forget, { once: true });
      return database;
    }).catch(error => { forget(); throw error; });
    outboxDatabasePromise = opening;
    return opening;
  };

  const outboxStoreOperation = async (mode, operation) => withOutboxTransaction(mode, transaction => {
    if (!transaction) return operation(null);
    const complete = new Promise((resolve, reject) => {
      let result;
      try { result = operation(transaction.objectStore('items')); }
      catch (error) { transaction.abort(); reject(error); return; }
      transaction.addEventListener('complete', () => resolve(result));
      transaction.addEventListener('error', event => reject(event?.target?.error || transaction.error || new Error('Outbox request failed')));
      transaction.addEventListener('abort', () => reject(transaction.error || new Error('Outbox transaction aborted')));
    });
    return waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
  });

  const putOutboxItem = async (item, announce = true) => {
    if (!item.volatile) await outboxStoreOperation('readwrite', (store) => store?.put(item));
    outboxMemory.set(item.clientId, item);
    if (announce) outboxChannel?.postMessage({ type: 'changed', userId: item.userId, source: outboxTabId });
    return item;
  };

  const deleteOutboxItem = async (item, announce = true) => {
    if (!item.volatile) await outboxStoreOperation('readwrite', (store) => store?.delete(item.clientId));
    outboxMemory.delete(item.clientId);
    if (announce) outboxChannel?.postMessage({ type: 'changed', userId: item.userId, source: outboxTabId });
  };

  const listOutboxItems = async (userId) => withOutboxTransaction('readonly', async transaction => {
    if (!transaction) return [...outboxMemory.values()].filter((item) => item.userId === userId);
    const persisted = await new Promise((resolve, reject) => {
      const request = transaction.objectStore('items').index('userId').getAll(userId);
      request.addEventListener('success', () => resolve(request.result || []));
      request.addEventListener('error', () => reject(request.error));
    });
    // IndexedDB is authoritative for durable items. Allocate a merge only
    // when there is a directly sent file without a durable copy for this user.
    let merged;
    for (const item of outboxMemory.values()) {
      if (item.userId !== userId || !item.volatile) continue;
      if (!merged) merged = new Map(persisted.map((entry) => [entry.clientId, entry]));
      merged.set(item.clientId, item);
    }
    return merged ? [...merged.values()] : persisted;
  });

  // Only retry starting a transaction. Neither an operation nor its writes
  // are replayed, and an open failure never stands in for an empty queue.
  const withOutboxTransaction = async (mode, operation) => {
    for (let attempt = 0; ; attempt++) {
      const opening = openOutboxDatabase();
      const database = await opening;
      if (!database) return operation(null);
      let transaction;
      try { transaction = database.transaction('items', mode); }
      catch (error) {
        if (error?.name !== 'InvalidStateError') throw error;
        if (outboxDatabasePromise === opening) outboxDatabasePromise = null;
        if (attempt) throw error;
        continue;
      }
      return operation(transaction);
    }
  };

  const resetOutboxDatabase = () => { outboxDatabasePromise = null; };

  return { openOutboxDatabase, outboxStoreOperation, putOutboxItem, deleteOutboxItem, listOutboxItems, resetOutboxDatabase };
};
})();
