(() => {
'use strict';

window.TaktAccountActions = ({
  session, navigation, realtime, startupCache, app, profilePopover, settingsDialog, authForm, authDialog, authError,
  hasCall, endCurrentCall, cancelVoiceRecording, waitForClientOperation, persistDraft, setAuthMode, showAuth, hideAuth, showToast,
  scheduleOutboxFlush, resetDownloadStatus, clearReadyMediaPreviews, revealedSpoilers, activeUploadRequests, requestOutboxJson, requestJson,
  nativeFcmSupported, nativeFcmBridge, setStoredNativeFcmToken, resetSearch, resetSharedMaterials, stopInlinePlayback,
  resetStateSynchronization, bootAuthenticated, syncAppBadge, resetAppearanceSync, clearConversationViewCache,
  conversationCache, conversationRenderStart, conversationWindows, conversationDirty, mediaDimensionCache, resetConversationCacheOwner,
  setMediaFavoritesAccount, optimisticMessagesByChat, outboxOperationsByChat, pendingSendsByChat, composerAttachmentDrafts,
  releaseComposerAttachment, localComposerDrafts, invalidateComposerRestore,
}) => {
  let openingAccountSwitch = false;
  const switchAccount = () => {
    globalThis.TaktPrivateReview?.lock?.();
    if (openingAccountSwitch || session.accountSwitchPending || session.outboxSessionPaused) return;
    openingAccountSwitch = true;
    const generation = session.startupViewGeneration;
    cancelVoiceRecording();
    void waitForClientOperation(persistDraft()).then(() => {
      if (generation !== session.startupViewGeneration || session.outboxSessionPaused) return;
      session.accountSwitchPending = true;
      profilePopover.hidden = true;
      if (settingsDialog.open) settingsDialog.close();
      setAuthMode('login'); authForm.reset();
      app.querySelector('[data-renew-session]').hidden = true;
      app.querySelector('[data-auth-submit]').hidden = false;
      app.querySelector('[data-cancel-account-switch]').hidden = false;
      showAuth();
      window.setTimeout(() => authForm.elements.username.focus(), 30);
    }).catch((error) => showToast(error.message)).finally(() => { openingAccountSwitch = false; });
  };
  const cancelAccountSwitch = () => {
    if (!session.accountSwitchPending) return;
    session.accountSwitchPending = false;
    app.querySelector('[data-cancel-account-switch]').hidden = true;
    authForm.reset(); hideAuth();
    if (session.serverState) void startupCache?.save(session.serverState).catch(() => {});
    session.outboxSessionPaused = false; scheduleOutboxFlush();
  };
  const logout = () => {
    globalThis.TaktPrivateReview?.lock?.();
    if (session.outboxSessionPaused && !session.cachedStartupPending) return;
    cancelVoiceRecording();
    resetDownloadStatus?.(); clearReadyMediaPreviews(); revealedSpoilers.clear();
    session.outboxSessionPaused = true;
    activeUploadRequests.forEach(request => request.abort());
    if (hasCall()) void endCurrentCall();
    void waitForClientOperation(persistDraft()).then(async () => {
      if (session.hostedAuth) { window.location.href = '/signout-with-chatgpt?return_to=/'; return; }
      await requestOutboxJson('/api/auth/logout', { method: 'POST' });
      if (nativeFcmSupported()) {
        nativeFcmBridge()?.clearRegistration?.();
        setStoredNativeFcmToken('');
      }
      resetSearch();
      resetSharedMaterials();
      for (const dialog of app.querySelectorAll('dialog[open]')) {
        if (dialog !== authDialog) dialog.close();
      }
      stopInlinePlayback();

      realtime.realtimeRunning = false; realtime.realtimeAbort?.abort(); resetStateSynchronization();
      session.serverState = null; session.csrfToken = ''; void syncAppBadge(0);
      resetAppearanceSync();
      clearConversationViewCache(); conversationCache.clear(); conversationRenderStart.clear(); conversationWindows.clear(); conversationDirty.clear(); mediaDimensionCache.clear(); resetConversationCacheOwner();
      setMediaFavoritesAccount(null);
      optimisticMessagesByChat.clear(); outboxOperationsByChat.clear(); pendingSendsByChat.clear(); navigation.renderedChatId = null;
      composerAttachmentDrafts.forEach((attachments) => attachments.forEach(releaseComposerAttachment)); composerAttachmentDrafts.clear();
      localComposerDrafts.clear(); invalidateComposerRestore(true);
      profilePopover.hidden = true;
      setAuthMode('login'); authForm.reset();
      session.accountSwitchPending = false;
      app.querySelector('[data-cancel-account-switch]').hidden = true;
      app.querySelector('[data-renew-session]').hidden = true;
      app.querySelector('[data-auth-submit]').hidden = false;
      showAuth();
    }).catch((error) => { session.outboxSessionPaused = session.cachedStartupPending; scheduleOutboxFlush(); showToast(error.message); });
  };

  const showAuthError = (error) => {
    authError.textContent = error.message;
    authError.hidden = false;
  };
  const renewSession = async () => {
    try {
      await requestJson('/api/sessions/renew', { method: 'POST' });
      resetStateSynchronization();
      app.querySelector('[data-renew-session]').hidden = true;
      app.querySelector('[data-auth-submit]').hidden = false;
      hideAuth();
      await bootAuthenticated();
    } catch (error) {
      if (session.hostedAuth && authDialog.open && error.code === 'SESSION_REVOKED') {
        // Only an explicit sign-in action can leave the revoked device behind.
        // End the platform login before returning to the app on a new device ID.
        try { localStorage.setItem('takt.device.id', crypto.randomUUID().replace(/-/g, '')); } catch {}
        window.location.href = '/signout-with-chatgpt?return_to=/';
        return;
      }
      showAuthError(error);
    }
  };
  const demoLogin = async () => {
    try {
      const data = await requestJson('/api/auth/demo', { method: 'POST' });
      resetStateSynchronization();
      session.csrfToken = data.csrf_token || '';
      hideAuth();
      await bootAuthenticated();
    } catch (error) { showAuthError(error); }
  };

  const exportData = async () => {
    profilePopover.hidden = true;
    try {
      const data = await requestJson('/api/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = `takt-export-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(tr('Экспорт подготовлен', 'Export is ready'));
    } catch (error) { showToast(error.message); }
  };

  return { switchAccount, cancelAccountSwitch, logout, renewSession, demoLogin, exportData };
};
})();
