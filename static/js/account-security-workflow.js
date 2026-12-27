(() => {
'use strict';

window.TaktAccountSecurityWorkflow = ({
  localTiming, app, session, realtime, settingsDialog, messageInput, tr, requestJson, requestPasswordChange, openAppDialog, requestAppConfirmation, showToast,
  waitForComposerWrites, startupCache, deleteStartupSnapshot, waitForClientOperation, openConversationDatabase,
  openOutboxDatabase, openComposerDatabase, resetInlineEditDrafts, clearConversationViewport, activeUploadRequests,
  cancelStartupJson, hasCall, endCurrentCall, cancelVoiceRecording, restartRealtime, scheduleOutboxFlush,
  resetConversationCacheOwner, resetDownloadStatus, invalidateComposerRestore, localComposerDrafts, clearConversationViewCache, conversationCache,
  nativeFcmSupported, nativeFcmBridge, setStoredNativeFcmToken,
}) => {
  const eraseDeletedAccountRecords = async (userId) => {
    // Only this account's indexed records are removed; other accounts and device
    // keys keep their databases. All normal writers are stopped before this runs.
    await waitForComposerWrites();
    await startupCache?.settled();
    const sources = [
      [openConversationDatabase, ['snapshots', 'mediaDimensions']],
      [openOutboxDatabase, ['items']], [openComposerDatabase, ['drafts']],
    ];
    const results = await Promise.allSettled([
      deleteStartupSnapshot(userId),
      ...sources.map(async ([open, stores]) => {
        const database = await open();
        if (!database) return;
        const transaction = database.transaction(stores, 'readwrite');
        const complete = new Promise((resolve, reject) => {
          transaction.oncomplete = resolve;
          transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('Account cache cleanup failed'));
        });
        for (const name of stores) {
          const cursor = transaction.objectStore(name).index('userId').openCursor(IDBKeyRange.only(userId));
          cursor.onsuccess = () => {
            if (cursor.result) { cursor.result.delete(); cursor.result.continue(); }
          };
        }
        await waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
      }),
    ]);
    for (const key of Object.keys(localStorage)) if (key.startsWith(`takt.composer.text.${userId}:`) || key.startsWith(`takt.message-edit.${userId}:`)) localStorage.removeItem(key);
    resetInlineEditDrafts(userId);
    clearConversationViewport();
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  };

  let accountSecurityUI = null;
  const initializeAccountSecurity = () => accountSecurityUI || (accountSecurityUI = window.TaktAccountUI?.({
    root: app, user: () => session.serverState?.current_user, tr, localTiming,
    request: (url, options) => url === '/api/account/password' ? requestPasswordChange(options) : requestJson(url, options),
    setCsrf: (token) => { session.csrfToken = token; window.TaktNativeAppState?.persistSession?.(); },
    openDialog: openAppDialog, confirm: requestAppConfirmation,
    beforeDelete: async () => {
      resetDownloadStatus?.();
      session.outboxSessionPaused = true;
      activeUploadRequests.forEach(request => request.abort());
      realtime.realtimeRunning = false; realtime.realtimeAbort?.abort(); cancelStartupJson();
      if (hasCall()) await endCurrentCall();
      cancelVoiceRecording();
    },
    deleteFailed: () => { session.outboxSessionPaused = false; restartRealtime(); scheduleOutboxFlush(); },
    afterDelete: async (userId) => {
      const generation = ++session.startupViewGeneration;
      startupCache?.clear(userId);
      session.cachedStartupPending = false;
      session.serverState = null; session.csrfToken = ''; resetConversationCacheOwner(); invalidateComposerRestore();
      localComposerDrafts.clear(); messageInput.value = ''; clearConversationViewCache(); conversationCache.clear();
      if (nativeFcmSupported()) { nativeFcmBridge()?.clearRegistration?.(); setStoredNativeFcmToken(''); }
      window.TaktNativeAppState?.persistSession?.();
      try { await eraseDeletedAccountRecords(userId); }
      finally { if (generation === session.startupViewGeneration) window.location.reload(); }
    },
  }));

  const scriptUrl = document.querySelector('[data-account-security-script]')?.dataset.accountSecurityScript;
  let accountSecurityLoading = null;
  const loadAccountSecurity = () => {
    if (window.TaktAccountUI) return Promise.resolve();
    if (!accountSecurityLoading) accountSecurityLoading = new Promise((resolve, reject) => {
      const error = () => new Error(tr('Не удалось загрузить настройки. Повторите попытку.', 'Could not load settings. Please retry.'));
      if (!scriptUrl) { reject(error()); return; }
      const script = document.createElement('script');
      script.src = scriptUrl;
      script.onload = () => { if (window.TaktAccountUI) resolve(); else { script.remove(); reject(error()); } };
      script.onerror = () => { script.remove(); reject(error()); };
      document.head.append(script);
    }).catch(error => { accountSecurityLoading = null; throw error; });
    return accountSecurityLoading;
  };

  let openingAccountSecurity = null;
  const openAccountSecurity = async (section, snapshot) => {
    const userId = Number(session.serverState?.current_user?.id);
    const generation = session.startupViewGeneration;
    if (!userId || openingAccountSecurity?.generation === generation) return;
    const opening = { generation };
    openingAccountSecurity = opening;
    const current = () => generation === session.startupViewGeneration && userId === Number(session.serverState?.current_user?.id);
    try {
      await loadAccountSecurity();
      if (!current()) return;
      initializeAccountSecurity();
      settingsDialog.close();
      await accountSecurityUI?.open(section, snapshot);
    } catch (error) {
      if (current()) showToast(error.message);
    } finally {
      if (openingAccountSecurity === opening) openingAccountSecurity = null;
    }
  };

  openAccountSecurity.warmScript = () => {
    if (!navigator.connection?.saveData) void loadAccountSecurity().catch(() => {});
  };
  openAccountSecurity.prepare = async signal => {
    const [, snapshot] = await Promise.all([loadAccountSecurity(), requestJson('/api/account/security', {signal})]);
    return snapshot;
  };

  return { openAccountSecurity, resetAccountSecurity: () => accountSecurityUI?.reset() };
};
})();
