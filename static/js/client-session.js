(() => {
'use strict';

window.TaktClientSession = ({
  session, navigation, realtime, app, tr, authDialog, authForm, authError, demoAuth, bootScreen, openAppDialog,
  beginInitialBoot, completeInitialBoot, composerSizing, cancelStartupJson, invalidateStateRequests, startupCache,
  clearConversationViewCache, conversationCache, resetConversationCacheOwner, renderNoActiveChat, resetAccountSecurity,
  resetJournalDeduplication, cancelVoiceRecording, closeDisputeAnalysis, renderConnectionState, syncCurrentUserUI, getView, switchView,
  syncAttentionIndicator, syncTabNotification, readConversationViewport, restoreOutbox, restoreComposerDrafts,
  waitForClientOperation, hydrateConversationCache, openChat, applyDraft, syncComposerState, requestStartupJson,
  loadState, setMediaFavoritesAccount, startRealtime, loadFavoriteMedia, scheduleConversationWarm, heartbeatPresence,
  nativeNotificationsSupported, nativeFcmSupported, nativeNotificationPromptNeeded, syncPushSubscription, runNotificationOperation,
  showToast, focusComposer, scheduleOutboxFlush, requestJson, resetStateSynchronization, prepareDeviceKey,
  showComposerSaveError, navigateToChat, nativeFcmBridge,
}) => {
  const showAuth = () => {
    ++session.startupViewGeneration;
    window.TaktImageSources?.clearAvatarImageCache();
    cancelStartupJson();
    invalidateStateRequests();
    startupCache?.clear(session.serverState?.current_user?.id ?? null);
    if (session.cachedStartupPending) {
      session.cachedStartupPending = false;
      session.serverState = null;
      navigation.activeChatId = null;
      ++navigation.chatRequestToken;
      clearConversationViewCache(); conversationCache.clear(); resetConversationCacheOwner();
      renderNoActiveChat();
    }
    resetAccountSecurity();
    composerSizing.clear();
    resetJournalDeduplication();
    cancelVoiceRecording();
    closeDisputeAnalysis();
    session.outboxSessionPaused = true;
    app.classList.add('is-locked');
    if (!authDialog.open) openAppDialog(authDialog);
    completeInitialBoot();
  };

  const hideAuth = () => {
    app.classList.remove('is-locked');
    composerSizing.schedule();
    if (authDialog.open) authDialog.close();
    authError.hidden = true;
    window.TaktNativeAppState?.persistSession?.();
  };

  const handleStartupFailure = (error) => {
    // Only the session endpoint or an actual 401 may ask for credentials.
    // Network/storage failures must not masquerade as a signed-out session.
    if (authDialog.open) return;
    console.error('Takt startup failed', error);
    if (session.cachedStartupPending && session.serverState?.current_user) {
      completeInitialBoot();
      syncStartupConnection();
      return;
    }
    beginInitialBoot();
    const message = document.createElement('p');
    const genericMessage = tr('Не удалось загрузить приложение. Проверьте подключение и повторите попытку.', 'Could not load the app. Check your connection and try again.');
    const nativeReason = document.documentElement?.dataset?.appShell === 'native' && error instanceof Error
      ? String(error.message || '').trim().slice(0, 240)
      : '';
    message.textContent = nativeReason ? `${genericMessage} ${nativeReason}` : genericMessage;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.dataset.action = 'retry-startup';
    retry.textContent = tr('Повторить', 'Retry');
    bootScreen?.replaceChildren(message, retry);
  };

  const setAuthMode = (mode) => {
    if (mode !== session.authMode && (mode === 'recover' || session.authMode === 'recover')) authForm.elements.password.value = '';
    session.authMode = mode;
    authForm.querySelectorAll('[data-auth-mode]').forEach((button) => button.classList.toggle('is-active', button.dataset.authMode === mode));
    app.querySelector('#auth-title').textContent = mode === 'recover' ? tr('Восстановить доступ', 'Recover account') : mode === 'register' ? tr('Создать аккаунт', 'Create account') : tr('Войти в Такт', 'Sign in to Takt');
    app.querySelector('[data-auth-name]').hidden = mode !== 'register';
    app.querySelector('[data-auth-submit]').textContent = mode === 'recover' ? tr('Восстановить и войти', 'Recover and sign in') : mode === 'register' ? tr('Создать аккаунт', 'Create account') : tr('Войти', 'Sign in');
    authForm.elements.password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    const recovery = mode === 'recover';
    app.querySelector('[data-auth-recovery]').hidden = !recovery;
    app.querySelector('[data-auth-recover-link]').hidden = recovery || session.hostedAuth;
    app.querySelector('[data-auth-password-label]').textContent = recovery ? tr('Новый пароль', 'New password') : tr('Пароль', 'Password');
    authForm.elements.recovery_code.disabled = !recovery;
    authForm.elements.recovery_code.required = recovery;
    if (!recovery) authForm.elements.recovery_code.value = '';
    authForm.scrollTop = 0;
    authError.hidden = true;
  };

  const syncStartupConnection = () => renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
  const restoreCachedStartup = async () => {
    const generation = session.startupViewGeneration;
    const state = await startupCache?.load();
    if (!state || session.serverState || authDialog.open || generation !== session.startupViewGeneration) return false;
    session.serverState = window.taktNativeNormalizeApiUrls?.(state) || state;
    session.cachedStartupPending = true;
    session.cachedStartupLocalReady = false;
    session.outboxSessionPaused = true;
    syncCurrentUserUI(session.serverState.current_user);
    switchView(getView());
    syncAttentionIndicator(); syncTabNotification();
    renderNoActiveChat();
    const viewport = readConversationViewport(state.current_user.id);
    if (viewport && state.chats.some((chat) => Number(chat.id) === Number(viewport.chatId))) {
      navigation.activeChatId = Number(viewport.chatId); navigation.pendingConversationViewport = viewport;
    }
    completeInitialBoot();
    syncStartupConnection();
    const current = () => session.cachedStartupPending && generation === session.startupViewGeneration
      && Number(session.serverState?.current_user?.id) === Number(state.current_user.id);
    const drafts = Promise.all([restoreOutbox(), restoreComposerDrafts()]).then(() => null, (error) => error);
    await waitForClientOperation(hydrateConversationCache(state.current_user.id, state.chats, { priorityChatId: Number(navigation.activeChatId) || 0 }));
    if (!current()) return false;
    if (navigation.activeChatId) void openChat(navigation.activeChatId, false, !window.matchMedia('(max-width: 820px)').matches).catch(() => {});
    const error = await waitForClientOperation(drafts);
    if (!current()) return false;
    if (error) throw error;
    session.cachedStartupLocalReady = true;
    if (navigation.activeChatId) applyDraft(navigation.activeChatId);
    syncComposerState();
    return true;
  };

  const establishFrontendSession = async () => {
    const sessionData = await requestStartupJson('/api/session');
    session.hostedAuth = Boolean(sessionData.hosted_auth);
    app.querySelector('[data-action="account-security"]').hidden = session.hostedAuth;
    app.querySelector('[data-auth-recover-link]').hidden = session.hostedAuth || session.authMode === 'recover';
    if (demoAuth) demoAuth.hidden = !sessionData.demo_available;
    if (!sessionData.authenticated) {
      session.csrfToken = '';
      if (sessionData.session_revoked) {
        if (!session.hostedAuth) setAuthMode('login');
        app.querySelector('[data-renew-session]').hidden = !session.hostedAuth;
        app.querySelector('[data-auth-submit]').hidden = session.hostedAuth;
        authError.textContent = tr('Этот сеанс завершён. Войдите заново, чтобы продолжить.', 'This session was ended. Sign in again to continue.');
        authError.hidden = false;
      }
      showAuth();
      return false;
    }
    session.csrfToken = sessionData.csrf_token || '';
    app.querySelector('[data-renew-session]').hidden = true;
    app.querySelector('[data-auth-submit]').hidden = false;
    hideAuth();
    return true;
  };

  const bootAuthenticated = async () => {
    if (!session.serverState) beginInitialBoot();
    const state = await loadState(true);
    const generation = session.startupViewGeneration;
    const ownsBoot = () => generation === session.startupViewGeneration && !authDialog.open
      && Number(state?.current_user?.id) === Number(session.serverState?.current_user?.id);
    // Validate the network session independently of local storage. Before
    // enabling writes, let any in-flight restoration of local drafts settle.
    if (!session.cachedStartupLocalReady && session.cachedStartupRestoreTask) await waitForClientOperation(session.cachedStartupRestoreTask).catch(() => {});
    if (!ownsBoot()) return;
    setMediaFavoritesAccount(state.current_user.id);
    // Restore the selected snapshot first; the remaining optional cache must
    // not hold realtime or the UI behind a slow archive/media-metadata read.
    // Drafts and the durable outbox still finish before enabling the composer.
    const localRestore = Promise.all([restoreOutbox(), restoreComposerDrafts()])
      .then(() => null, (error) => error);
    await waitForClientOperation(hydrateConversationCache(state.current_user.id, state.chats, { priorityChatId: Number(navigation.activeChatId) || 0 }));
    if (!ownsBoot()) return;
    startRealtime();
    try {
      const restoreError = await waitForClientOperation(localRestore);
      if (!ownsBoot()) return;
      if (restoreError) throw restoreError;
    } catch (error) {
      if (!ownsBoot()) return;
      realtime.realtimeRunning = false;
      realtime.realtimeAbort?.abort();
      throw error;
    }
    void loadFavoriteMedia().catch(() => {});
    if (navigation.activeChatId) {
      const revealChat = !window.matchMedia('(max-width: 820px)').matches;
      void openChat(navigation.activeChatId, false, revealChat).catch(() => {});
    }
    else { renderNoActiveChat(); scheduleConversationWarm(state.chats); }
    void heartbeatPresence();
    if (nativeNotificationsSupported() || ('Notification' in window && Notification.permission === 'granted')) {
      const macOS = document.documentElement?.dataset?.nativePlatform === 'macos';
      const promptForNativeNotifications = (nativeFcmSupported() || macOS) && nativeNotificationPromptNeeded();
      void runNotificationOperation(() => syncPushSubscription(promptForNativeNotifications))
        .catch((error) => { if (promptForNativeNotifications) showToast(error.message); });
    }
    completeInitialBoot();
    focusComposer({ force: true });
    session.cachedStartupLocalReady = true;
    syncComposerState();
    session.outboxSessionPaused = false;
    scheduleOutboxFlush();
  };

  const bindAuthForm = () => {
    authForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = app.querySelector('[data-auth-submit]');
      submit.disabled = true; authError.hidden = true;
      const payload = { username: authForm.elements.username.value, password: authForm.elements.password.value };
      if (session.authMode === 'register') payload.display_name = authForm.elements.display_name.value;
      if (session.authMode === 'recover') {
        payload.new_password = payload.password; delete payload.password;
        payload.recovery_code = authForm.elements.recovery_code.value;
      }
      try {
        const data = await requestJson(`/api/auth/${session.authMode}`, { method: 'POST', body: JSON.stringify(payload) });
        session.accountSwitchPending = false; app.querySelector('[data-cancel-account-switch]').hidden = true;
        resetStateSynchronization(); session.csrfToken = data.csrf_token || ''; authForm.reset(); hideAuth(); await bootAuthenticated();
      } catch (error) { authError.textContent = error.message; authError.hidden = false; }
      finally { submit.disabled = false; }
    });
  };

  let startupSessionTask = null;
  const resumeStartupSession = () => {
    if (startupSessionTask) return startupSessionTask;
    const task = waitForClientOperation(prepareDeviceKey()).then(establishFrontendSession)
      .then((authenticated) => authenticated ? bootAuthenticated() : null)
      .catch(handleStartupFailure).finally(() => { if (startupSessionTask === task) startupSessionTask = null; });
    startupSessionTask = task;
    return task;
  };
  const startSession = () => {
    window.addEventListener('storage', (event) => {
      if (event.key !== startupCache?.key) return;
      startupCache.invalidate();
      if (session.serverState?.current_user && Number(event.newValue) !== Number(session.serverState.current_user.id)) showAuth();
    });
    session.cachedStartupRestoreTask = restoreCachedStartup().catch((error) => {
      if (session.cachedStartupPending) { syncStartupConnection(); showComposerSaveError(error); }
    });
    void resumeStartupSession().then(async () => {
      const invite = location.hash.match(/^#invite=([a-zA-Z0-9]+)$/)?.[1];
      if (invite && session.serverState) {
        try { const data = await requestJson(`/api/invites/${invite}/join`, { method: 'POST' }); history.replaceState(null, '', '/'); await loadState(false); switchView('spaces'); await navigateToChat(data.chat.id); showToast(tr('Вы присоединились к группе', 'You joined the group')); }
        catch (error) { showToast(error.message); }
      }
      const linkedChat = Number(location.hash.match(/^#chat=(\d+)$/)?.[1] || 0);
      if (linkedChat && session.serverState?.chats.some((chat) => Number(chat.id) === linkedChat)) {
        history.replaceState(null, '', '/');
        await navigateToChat(linkedChat);
      }
      const nativeLinkedChat = Number(nativeFcmBridge()?.consumePendingChatId?.() || 0);
      if (nativeLinkedChat && session.serverState?.chats.some((chat) => Number(chat.id) === nativeLinkedChat)) {
        await navigateToChat(nativeLinkedChat);
      }
    }).catch(handleStartupFailure);
  };

  return { showAuth, hideAuth, handleStartupFailure, setAuthMode, bootAuthenticated,
    bindAuthForm, resumeStartupSession, startSession };
};
})();
