(() => {
'use strict';

window.TaktClientStorage = ({ tr }) => {
  const indexedRequest = (request) => new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error));
  });

  const waitForClientOperation = (operation, timeoutMs = 12000, cancel = () => {}) => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const error = new Error(tr('Загрузка не завершилась вовремя. Нажмите «Повторить».', 'Loading timed out. Please retry.'));
      error.code = 'CLIENT_TIMEOUT';
      reject(error);
      cancel();
    }, timeoutMs);
    Promise.resolve(operation).then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
  const clientDatabases = new Set();
  const openClientDatabase = (name, upgrade) => new Promise((resolve, reject) => {
    let finished = false;
    const request = indexedDB.open(name, 1);
    const timer = window.setTimeout(() => finish(new Error('Local storage did not respond')), 8000);
    const finish = (error, database) => {
      if (finished) { database?.close(); return; }
      finished = true;
      window.clearTimeout(timer);
      if (error) reject(error);
      else {
        clientDatabases.add(database);
        database.addEventListener('versionchange', () => { database.close(); clientDatabases.delete(database); });
        resolve(database);
      }
    };
    request.addEventListener('upgradeneeded', () => {
      if (finished) { request.transaction.abort(); return; }
      upgrade(request.result);
    });
    request.addEventListener('success', () => finish(null, request.result));
    request.addEventListener('error', () => finish(request.error));
    request.addEventListener('blocked', () => finish(new Error('Local storage is busy. Please retry.')));
  });
  let startupDatabasePromise = null;
  const openStartupDatabase = () => {
    if (!startupDatabasePromise) startupDatabasePromise = openClientDatabase('takt-startup', (db) => db.createObjectStore('accounts'))
      .catch((error) => { startupDatabasePromise = null; throw error; });
    return startupDatabasePromise;
  };
  const startupCache = window.TaktStartupCache?.create({
    storage: { getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value), removeItem: (key) => localStorage.removeItem(key) },
    read: async (userId) => waitForClientOperation(indexedRequest((await openStartupDatabase()).transaction('accounts').objectStore('accounts').get(userId))),
    write: async (userId, snapshot) => {
      const database = await openStartupDatabase();
      const transaction = database.transaction('accounts', 'readwrite');
      await waitForClientOperation(new Promise((resolve, reject) => {
        transaction.objectStore('accounts').put(snapshot, userId);
        transaction.addEventListener('complete', resolve, { once: true });
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true });
        transaction.addEventListener('error', () => reject(transaction.error), { once: true });
      }), 12000, () => { try { transaction.abort(); } catch {} });
    },
  });
  const deleteStartupSnapshot = async (userId) => {
    const database = await openStartupDatabase();
    const transaction = database.transaction('accounts', 'readwrite');
    await waitForClientOperation(new Promise((resolve, reject) => {
      transaction.objectStore('accounts').delete(Number(userId));
      transaction.addEventListener('complete', resolve, { once: true });
      transaction.addEventListener('abort', () => reject(transaction.error), { once: true });
      transaction.addEventListener('error', () => reject(transaction.error), { once: true });
    }), 12000, () => { try { transaction.abort(); } catch {} });
  };

  let devicePublicKey = '';
  const prepareDeviceKey = async () => {
    // Packaged clients keep their cryptographic identity in the native vault.
    // Avoid asking macOS WebKit to unlock its unrelated IndexedDB master key.
    if (document.documentElement.dataset.appShell === 'native') return;
    if (devicePublicKey || !crypto.subtle || !window.indexedDB) return;
    let database;
    try {
      database = await openClientDatabase('takt-security', (db) => db.createObjectStore('keys'));
      let keyPair = await new Promise((resolve, reject) => {
        const request = database.transaction('keys').objectStore('keys').get('device-identity');
        request.addEventListener('success', () => resolve(request.result || null));
        request.addEventListener('error', () => reject(request.error));
      });
      if (!keyPair) {
        keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
        await new Promise((resolve, reject) => {
          const transaction = database.transaction('keys', 'readwrite');
          transaction.objectStore('keys').put(keyPair, 'device-identity');
          transaction.addEventListener('complete', resolve);
          transaction.addEventListener('error', () => reject(transaction.error));
        });
      }
      const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
      devicePublicKey = JSON.stringify(publicJwk);
    } catch { devicePublicKey = ''; }
    finally {
      if (database) {
        database.close();
        clientDatabases.delete(database);
      }
    }
  };

  const releaseClientDatabases = (close) => {
    if (close) clientDatabases.forEach((database) => database.close());
    clientDatabases.clear();
    startupDatabasePromise = null;
  };

  return { waitForClientOperation, openClientDatabase, indexedRequest, startupCache, getDevicePublicKey: () => devicePublicKey,
    prepareDeviceKey, releaseClientDatabases, deleteStartupSnapshot };
};
})();
