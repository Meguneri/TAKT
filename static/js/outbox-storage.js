(() => {
'use strict';

window.TaktOutboxStorage = ({
  openClientDatabase, waitForClientOperation, outboxMemory, outboxChannel, outboxTabId,
}) => {
  let outboxDatabasePromise = null;

  const openOutboxDatabase = () => {
    if (!window.indexedDB) return Promise.resolve(null);
    if (!outboxDatabasePromise) outboxDatabasePromise = openClientDatabase('takt-outbox', (database) => {
      const store = database.createObjectStore('items', { keyPath: 'clientId' });
      store.createIndex('userId', 'userId');
      store.createIndex('userChat', ['userId', 'chatId']);
    });
    // Retain a rejected promise: never silently replace a persisted outbox with an empty one.
    return outboxDatabasePromise;
  };

  const outboxStoreOperation = async (mode, operation) => {
    const database = await openOutboxDatabase();
    if (!database) return operation(null);
    const transaction = database.transaction('items', mode);
    const complete = new Promise((resolve, reject) => {
      let result;
      try { result = operation(transaction.objectStore('items')); }
      catch (error) { transaction.abort(); reject(error); return; }
      transaction.addEventListener('complete', () => resolve(result));
      transaction.addEventListener('error', () => reject(transaction.error));
      transaction.addEventListener('abort', () => reject(transaction.error || new Error('Outbox transaction aborted')));
    });
    return waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
  };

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

  const listOutboxItems = async (userId) => {
    const database = await openOutboxDatabase();
    if (!database) return [...outboxMemory.values()].filter((item) => item.userId === userId);
    const persisted = await new Promise((resolve, reject) => {
      const request = database.transaction('items').objectStore('items').index('userId').getAll(userId);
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
  };

  const resetOutboxDatabase = () => { outboxDatabasePromise = null; };

  return { openOutboxDatabase, outboxStoreOperation, putOutboxItem, deleteOutboxItem, listOutboxItems, resetOutboxDatabase };
};
})();
