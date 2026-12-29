import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/client-session.js', import.meta.url), 'utf8');

function startCachedSession(failingRead, read, overrides = {}) {
  const window = { addEventListener() {}, matchMedia: () => ({ matches: true }) };
  vm.runInNewContext(source, { window, navigator: { onLine: false } });
  const session = { startupViewGeneration: 1 };
  const calls = { warnings: [], toasts: [], applied: [], attempts: 0, flushes: 0, reads: [], dismissed: 0 };
  const localRead = name => async () => {
    calls.reads.push(name);
    if (name === failingRead) await read(++calls.attempts);
  };
  const client = window.TaktClientSession({
    session, navigation: {}, authDialog: { open: false }, tr: ru => ru,
    startupCache: { load: async () => ({ current_user: { id: 4 }, chats: [{ id: 9 }] }) },
    readConversationViewport: () => ({ chatId: 9 }), getView: () => 'chats',
    switchView() {}, syncCurrentUserUI() {}, syncTabNotification() {}, syncAttentionIndicator() {},
    renderNoActiveChat() {}, completeInitialBoot() {}, renderConnectionState() {}, syncComposerState() {},
    prepareDeviceKey: () => new Promise(() => {}), waitForClientOperation: task => task,
    restoreOutbox: localRead('restoreOutbox'), restoreComposerDrafts: localRead('restoreComposerDrafts'),
    hydrateConversationCache: localRead('hydrateConversationCache'),
    loadState: async () => { session.cachedStartupPending = false; return session.serverState; },
    setMediaFavoritesAccount() {}, startRealtime() {}, loadFavoriteMedia: async () => {},
    heartbeatPresence() {}, nativeNotificationsSupported: () => false, focusComposer() {},
    openChat: async () => {}, applyDraft: id => calls.applied.push(id),
    scheduleOutboxFlush: () => { ++calls.flushes; },
    showComposerSaveError: error => calls.warnings.push(error),
    showToast: (text, options) => {
      calls.toasts.push({ text, ...options });
      return () => { ++calls.dismissed; };
    },
    ...overrides,
  });
  client.startSession();
  return { session, calls, client };
}

const failOnce = attempt => { if (attempt === 1) throw new Error('private/photo.jpg'); };

for (const read of ['restoreOutbox', 'restoreComposerDrafts', 'hydrateConversationCache']) {
  test('cached startup retries ' + read + ' without reporting an unsaved photo or uploading', async () => {
    const { session, calls } = startCachedSession(read, failOnce);
    await session.cachedStartupRestoreTask;
    assert.equal(calls.warnings.length, 0);
    assert.equal(calls.toasts.length, 1);
    const { text, actionLabel, onAction } = calls.toasts[0];
    assert.match(text, /восстановить/i);
    assert.doesNotMatch(text, /черновик|private|photo.jpg/i);
    assert.equal(actionLabel, 'Повторить');
    assert.equal(session.cachedStartupLocalReady, false);
    assert.deepEqual(calls.applied, []);
    onAction();
    onAction();
    await session.cachedStartupRestoreTask;
    assert.equal(calls.attempts, 2);
    assert.equal(calls.reads.length, 4, 'retry must not reopen a successful outbox, draft store or conversation');
    assert.equal(session.cachedStartupLocalReady, true);
    assert.deepEqual(calls.applied, [9]);
    assert.equal(session.cachedStartupPending, true);
    assert.equal(session.outboxSessionPaused, true);
    assert.equal(calls.flushes, 0);
  });
}

test('confirmed startup dismisses the cached read alert and only then resumes delivery', async () => {
  const { session, calls, client } = startCachedSession('restoreOutbox', failOnce);
  await session.cachedStartupRestoreTask;
  assert.equal(calls.flushes, 0);
  await client.bootAuthenticated();
  assert.equal(calls.dismissed, 1);
  assert.equal(calls.flushes, 1);
  assert.equal(session.outboxSessionPaused, false);
  calls.toasts[0].onAction();
  assert.equal(calls.attempts, 2);
});

test('retrying history reuses a pending outbox read and safely handles an interrupted photo render', async () => {
  const pending = Promise.withResolvers();
  let outboxReads = 0, renders = 0;
  const { session, calls } = startCachedSession('hydrateConversationCache', failOnce, {
    restoreOutbox: () => { ++outboxReads; return pending.promise; },
    applyDraft: () => { if (++renders === 1) throw new Error('private/photo.jpg'); },
  });
  await session.cachedStartupRestoreTask;
  calls.toasts[0].onAction();
  pending.resolve();
  await session.cachedStartupRestoreTask;
  assert.equal(session.cachedStartupLocalReady, false);
  assert.equal(calls.warnings.length, 0);
  calls.toasts[1].onAction();
  await session.cachedStartupRestoreTask;
  assert.equal(session.cachedStartupLocalReady, true);
  assert.equal(outboxReads, 1);
  assert.equal(renders, 2);
});

test('a cached photo read failing after an owner change does not warn the next owner', async () => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const { session, calls } = startCachedSession('restoreOutbox', () => { started.resolve(); return pending.promise; });
  await started.promise;
  session.serverState.current_user.id = 8;
  pending.reject(new Error('private/photo.jpg'));
  await session.cachedStartupRestoreTask;
  assert.equal(calls.warnings.length, 0);
  assert.equal(calls.toasts.length, 0);
  assert.deepEqual(calls.applied, []);
});

test('a stale local retry cannot reload the outbox for another owner, a new login or a confirmed session', async () => {
  for (const invalidate of [
    session => { session.serverState.current_user.id = 8; },
    session => { ++session.startupViewGeneration; },
    session => { session.cachedStartupPending = false; },
  ]) {
    const { session, calls } = startCachedSession('restoreOutbox', failOnce);
    await session.cachedStartupRestoreTask;
    invalidate(session);
    calls.toasts[0].onAction();
    await session.cachedStartupRestoreTask;
    assert.equal(calls.attempts, 1);
    assert.deepEqual(calls.applied, []);
  }
});

test('a pending local retry cannot apply the previous photo draft to a new owner', async () => {
  const pending = Promise.withResolvers();
  const { session, calls } = startCachedSession('restoreComposerDrafts', attempt => attempt === 1 ? failOnce(attempt) : pending.promise);
  await session.cachedStartupRestoreTask;
  calls.toasts[0].onAction();
  session.serverState.current_user.id = 8;
  pending.resolve();
  await session.cachedStartupRestoreTask;
  assert.equal(session.cachedStartupLocalReady, false);
  assert.deepEqual(calls.applied, []);
});
