import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

test('photo drafts and outbox recover closed IndexedDB handles without replaying a transaction', { timeout: 45000 }, async t => {
  const server = createServer((_, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Isolated photo stores</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: resolveAuditBrowser() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  for (const name of ['client-storage', 'composer-storage', 'outbox-storage']) {
    await page.addScriptTag({ content: readFileSync(new URL(`../static/js/${name}.js`, import.meta.url), 'utf8') });
  }
  await page.evaluate(() => {
    const tr = ru => ru;
    const client = window.TaktClientStorage({ tr });
    const track = new Map();
    window.fixture = () => {
      const options = {
        tr, ...client, outboxMemory: new Map(),
        async openClientDatabase(name, upgrade) {
          if (window.blockReopen === name) throw new Error('storage unavailable');
          const db = await client.openClientDatabase(name, upgrade);
          track.set(name, db);
          return db;
        },
      };
      const file = new File(['original'], 'photo.jpg', { type: 'image/jpeg' });
      const draft = { key: '1:7', userId: 1, updatedAt: 1, attachments: [{ file }] };
      const item = { clientId: 'a', userId: 1, chatId: 7, type: 'attachment', file };
      return { ...window.TaktComposerStorage(options), ...window.TaktOutboxStorage(options), draft, item, track };
    };
  });

  await t.test('request errors survive bubbling before the transaction aborts', async () => {
    const errors = await page.evaluate(async () => {
      const s = fixture();
      await s.writeComposerRecord(s.draft);
      await s.putOutboxItem(s.item);
      // Force a real asynchronous ConstraintError on each existing key. At
      // request-error time transaction.error can still be null in Chromium.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = IDBObjectStore.prototype.add;
      const name = error => error?.name || 'missing error';
      try {
        return [await s.writeComposerRecord(s.draft).catch(name), await s.putOutboxItem(s.item).catch(name)];
      } finally { IDBObjectStore.prototype.put = put; }
    });
    assert.deepEqual(errors, ['ConstraintError', 'ConstraintError']);
  });

  await t.test('closed connections reopen before the first request, including file staging', async () => {
    const result = await page.evaluate(async () => {
      const s = fixture();
      await s.writeComposerRecord(s.draft);
      (await s.openComposerDatabase()).close();
      await s.writeComposerRecord({ ...s.draft, updatedAt: 2 });
      const db = await s.openComposerDatabase();
      const read = db.transaction('drafts').objectStore('drafts').get(s.draft.key);
      const draft = await new Promise((resolve, reject) => {
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(read.error);
      });
      await s.putOutboxItem(s.item);
      (await s.openOutboxDatabase()).close();
      let writes = 0;
      await s.outboxStoreOperation('readwrite', store => {
        writes++;
        store.put({ ...s.item, clientId: 'b' });
      });
      (await s.openOutboxDatabase()).close();
      const ids = (await s.listOutboxItems(1)).map(item => item.clientId);
      const large = suffix => new Blob([new Uint8Array(1024 * 1024), suffix]);
      await s.durableBlobCopy(large('a'));
      s.track.get('takt-blob-staging').close();
      const copied = await s.durableBlobCopy(large('b'));
      return [draft.updatedAt, await draft.attachments[0].file.text(), writes, ids, await copied.slice(-1).text()];
    });
    assert.deepEqual(result, [2, 'original', 1, ['a', 'b'], 'b']);
  });

  await t.test('failed reopening is observable and a failed batch is never repeated', async () => {
    const result = await page.evaluate(async () => {
      const s = fixture();
      await s.putOutboxItem(s.item);
      (await s.openOutboxDatabase()).close();
      window.blockReopen = 'takt-outbox';
      const failure = await s.listOutboxItems(1).then(() => 'unexpected fallback', e => e.message);
      window.blockReopen = '';
      let calls = 0;
      const error = await s.outboxStoreOperation('readwrite', store => {
        calls++;
        store.put({ ...s.item, clientId: 'abort' });
        throw new DOMException('already started', 'InvalidStateError');
      }).catch(e => e.name);
      return [failure, calls, error, (await s.listOutboxItems(1)).map(item => item.clientId)];
    });
    assert.equal(result[0], 'storage unavailable');
    assert.equal(result[1], 1);
    assert.equal(result[2], 'InvalidStateError');
    assert.ok(result[3].includes('a'));
    assert.ok(!result[3].includes('abort'));
  });

  await t.test('late close notifications cannot evict a replacement or expose a memory-only queue', async () => {
    const state = await page.evaluate(async () => {
      const s = fixture();
      const first = await s.openComposerDatabase(), queue = await s.openOutboxDatabase();
      first.dispatchEvent(new Event('versionchange'));
      queue.close();
      queue.dispatchEvent(new Event('close'));
      const next = await s.openComposerDatabase(), replacement = await s.openOutboxDatabase();
      first.dispatchEvent(new Event('close'));
      queue.dispatchEvent(new Event('versionchange'));
      const results = [first !== next, queue !== replacement,
        next === await s.openComposerDatabase(), replacement === await s.openOutboxDatabase()];
      const property = Object.getOwnPropertyDescriptor(window, 'indexedDB');
      try {
        Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
        return [...results, await s.listOutboxItems(1).then(() => 'unexpected fallback', error => error.message)];
      } finally {
        if (property) Object.defineProperty(window, 'indexedDB', property);
        else delete window.indexedDB;
      }
    });
    assert.deepEqual(state, [true, true, true, true, 'Persistent outbox unavailable']);
  });
});
