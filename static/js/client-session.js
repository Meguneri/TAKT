(() => {
'use strict';

window.TaktClientSession = ({
  session, navigation, realtime, app, tr, authDialog, authForm, authError, demoAuth, bootScreen, openAppDialog,
  beginInitialBoot, completeInitialBoot, composerSizing, cancelStartupJson, invalidateStateRequests, startupCache,
  clearConversationViewCache, conversationCache, resetConversationCacheOwner, renderNoActiveChat, resetAccountSecurity, resetDownloadStatus,
  resetJournalDeduplication, cancelVoiceRecording, closeDisputeAnalysis, renderConnectionState, syncCurrentUserUI, getView, switchView,
  syncAttentionIndicator, syncTabNotification, readConversationViewport, restoreOutbox, restoreComposerDrafts,
  waitForClientOperation, hydrateConversationCache, openChat, applyDraft, syncComposerState, requestStartupJson,
  loadState, setMediaFavoritesAccount, startRealtime, loadFavoriteMedia, scheduleConversationWarm, heartbeatPresence,
  nativeNotificationsSupported, nativeFcmSupported, nativeNotificationPromptNeeded, syncPushSubscription, runNotificationOperation,
  showToast, focusComposer, scheduleOutboxFlush, requestJson, resetStateSynchronization, prepareDeviceKey,
  navigateToChat, navigateToNotification, nativeFcmBridge,
}) => {
  const showAuth = () => {
    if (!session.accountSwitchPending) window.TaktPushRegistration?.setAccount?.(0, session.serverState?.current_user?.id);
    ++session.startupViewGeneration;
    session.dismissCachedRestoreError?.();
    session.dismissCachedRestoreError = null;
    globalThis.TaktPrivateReview?.lock?.();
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
    resetDownloadStatus?.();
    resetAccountSecurity();
    composerSizing.clear();
    resetJournalDeduplication();
    cancelVoiceRecording();
    closeDisputeAnalysis();
    session.outboxSessionPaused = true;
    app.classList.add('is-locked');
    if (!authDialog.open) { resetMethods(); openAppDialog(authDialog); }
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
    resetMethods();
    app.querySelector('[data-auth-submit]').disabled = false;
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

  const identity = window.TaktIdentity = {
    supportsKey: value => value?.passkey_origin === location.origin && !!window.PublicKeyCredential?.parseRequestOptionsFromJSON && !!window.PublicKeyCredential?.parseCreationOptionsFromJSON,
    google: async (mode, signal) => {
      const cancelled = tr('Вход через Google отменён. Попробуйте ещё раз.', 'Google sign-in cancelled. Please try again.');
      if (signal?.aborted) throw new Error(cancelled);
      const bridge = window.__TAURI__?.core;
      const tab = bridge?.invoke ? null : window.open('about:blank', '_blank');
      if (!bridge?.invoke && !tab) throw new Error(tr('Разрешите открытие новой вкладки для Google', 'Allow a new tab for Google'));
      let timeout, closed, receive, channel;
      let finish;
      const completion = new Promise(resolve => { finish = resolve; });
      const cancel = () => finish(null);
      signal?.addEventListener('abort', cancel, {once:true});
      try {
        let return_to = location.origin;
        if (!tab) {
          // Tauri can reject with a plain string. Keep IPC diagnostics out of both forms.
          try {
            channel = new bridge.Channel();
            channel.onmessage = finish;
            return_to = await bridge.invoke('begin_google_return', {onReturn: channel});
          } catch {
            throw new Error(tr('Не удалось начать вход через Google. Повторите попытку.', 'Could not start Google sign-in. Please try again.'));
          }
          if (signal?.aborted) throw new Error(cancelled);
        }
        const data = await requestJson('/api/auth/google/start', {method:'POST', body:JSON.stringify({mode, return_to}), signal});
        const url = new URL(data.url);
        if (url.origin !== 'https://accounts.google.com' || url.username || url.password || signal?.aborted) throw new Error(cancelled);
        timeout = setTimeout(cancel, 180000);
        if (tab) {
          const origin = new URL(url.searchParams.get('redirect_uri')).origin;
          receive = event => {
            if (event.source === tab && event.origin === origin && event.data?.type === 'takt-google') finish(event.data.proof);
          };
          window.addEventListener('message', receive);
          tab.location.replace(data.url);
          closed = setInterval(() => { if (tab.closed) cancel(); }, 800);
        } else {
          try { await bridge.invoke('open_external_url', {url:data.url}); }
          catch {
            throw new Error(tr('Не удалось открыть браузер для входа через Google. Проверьте браузер по умолчанию.', 'Could not open Google sign-in. Check your default browser.'));
          }
        }
        const proof = await completion;
        if (signal?.aborted || typeof proof !== 'string' || !/^[a-zA-Z0-9_-]{32}$/.test(proof)) throw new Error(cancelled);
        return {ticket:data.ticket, proof};
      } finally {
        clearTimeout(timeout); clearInterval(closed);
        signal?.removeEventListener('abort', cancel);
        if (receive) window.removeEventListener('message', receive);
        tab?.close();
      }
    },
  };
  let capabilities = {}, alternative = null, googleAttempt = null;
  const updateMethods = () => {
    const google = authForm.querySelector('[data-google]');
    if (!google) return;
    google.hidden = !capabilities.google_available || session.authMode === 'recover' || session.hostedAuth;
    authForm.querySelector('[data-key]').hidden = session.authMode !== 'login' || !identity.supportsKey(capabilities) || session.hostedAuth;
  };
  const resetMethods = () => {
    googleAttempt?.abort(); googleAttempt = null; alternative = null;
    const google = authForm.querySelector('[data-google]');
    if (google) google.disabled = false;
    const note = authForm.querySelector('[data-google-status]');
    if (note) note.hidden = true;
    const cancel = authForm.querySelector('[data-google-cancel]');
    if (cancel) cancel.hidden = true;
    authForm.querySelectorAll('[data-identity-field]').forEach(node => {
      node.hidden = true;
      const input = node.querySelector('input');
      if (input.type === 'checkbox') input.checked = false;
      else input.value = '';
      input.required = false;
    });
    authForm.querySelectorAll('[data-local-login]').forEach(node => { node.hidden = false; node.querySelector('input').disabled = false; });
    updateMethods();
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
    const owner = Number(state.current_user.id);
    const current = () => session.cachedStartupPending && generation === session.startupViewGeneration
      && !authDialog.open && !session.accountSwitchPending && Number(session.serverState?.current_user?.id) === owner;
    // A failed history read must not restart an in-flight outbox recovery.
    const localRead = read => {
      let task;
      return () => {
        if (!task) task = waitForClientOperation(read()).catch(error => {
          task = null;
          throw error;
        });
        return task;
      };
    };
    const readOutbox = localRead(restoreOutbox), readDrafts = localRead(restoreComposerDrafts);
    let historyReady = false;
    const restoreLocal = async () => {
      try {
        const drafts = Promise.allSettled([readOutbox(), readDrafts()]);
        if (!historyReady) {
          await waitForClientOperation(hydrateConversationCache(owner, state.chats, { priorityChatId: Number(navigation.activeChatId) || 0 }));
          if (!current()) return false;
          historyReady = true;
          if (navigation.activeChatId) void openChat(navigation.activeChatId, false, !window.matchMedia('(max-width: 820px)').matches).catch(() => {});
        }
        const failure = (await drafts).find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
        if (!current()) return false;
        session.cachedStartupLocalReady = true;
        if (navigation.activeChatId) applyDraft(navigation.activeChatId);
        syncComposerState();
        return true;
      } catch {
        if (!current()) return false;
        session.cachedStartupLocalReady = false;
        syncStartupConnection();
        // Startup reads are independent of saving the selected chat's draft.
        // Retry only this cached session, keeping delivery paused until login.
        let retried = false;
        session.dismissCachedRestoreError = showToast(tr('Не удалось восстановить часть данных на этом устройстве.', 'Some local data could not be restored.'), {
          tone: 'error', actionLabel: tr('Повторить', 'Retry'),
          onAction: () => {
            if (retried || !current() || session.cachedStartupLocalReady) return;
            retried = true;
            session.dismissCachedRestoreError = null;
            session.cachedStartupRestoreTask = restoreLocal();
          },
        });
        return false;
      }
    };
    return restoreLocal();
  };

  const establishFrontendSession = async () => {
    const sessionData = await requestStartupJson('/api/session');
    session.hostedAuth = Boolean(sessionData.hosted_auth);
    capabilities = sessionData; updateMethods();
    app.querySelector('[data-action="account-security"]').hidden = session.hostedAuth;
    const feedback = app.querySelector('[data-action="report-bug"]');
    if (feedback) feedback.hidden = session.hostedAuth;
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

  let notificationSequence = 0;
  const openPendingNotification = async () => {
    const userId = Number(session.serverState?.current_user?.id);
    const active = () => !authDialog?.open && !session.cachedStartupPending && !session.outboxSessionPaused
      && !session.accountSwitchPending && Number(session.serverState?.current_user?.id) === userId;
    if (!Number.isSafeInteger(userId) || userId <= 0 || !active()) return;
    let target;
    try {
      const raw = nativeFcmBridge?.()?.consumeNotificationTarget?.(String(userId));
      if (!raw) return;
      target = JSON.parse(raw);
    } catch { return; }
    if (target?.userId !== userId) return;
    const { chatId, messageId } = target;
    if (!Number.isSafeInteger(chatId) || chatId <= 0
        || (messageId !== undefined && (!Number.isSafeInteger(messageId) || messageId <= 0))) return;
    const sequence = ++notificationSequence;
    const generation = session.startupViewGeneration;
    const epoch = navigation.historyNavigationEpoch;
    const current = () => sequence === notificationSequence && generation === session.startupViewGeneration
      && epoch === navigation.historyNavigationEpoch && active();
    const member = () => session.serverState?.chats?.some(chat => Number(chat.id) === chatId);
    try {
      if (!member()) await loadState(false);
      if (!current() || !member()) return;
      if (!messageId) return await navigateToChat(chatId);
      // openChat can paint an offline snapshot first. Confirm the target and
      // current membership without marking anything read before revealing it.
      const bound = messageId === 1 ? 'before=2' : 'after=' + (messageId - 1);
      const check = await requestJson('/api/chats/' + chatId + '/messages?peek=1&limit=1&' + bound, {cache:'no-store'});
      if (!current() || !member()) return;
      const message = check?.messages?.[0];
      if (Number(check?.chat?.id) !== chatId || Number(message?.id) !== messageId || message.deleted_at || message.deleted) {
        showToast(tr('Сообщение больше недоступно', 'Message is no longer available'));
        return;
      }
      await navigateToNotification(chatId, messageId);
    } catch {
      if (current()) showToast(tr('Не удалось открыть сообщение', 'Could not open the message'));
    }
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
    session.dismissCachedRestoreError?.();
    session.dismissCachedRestoreError = null;
    window.TaktPushRegistration?.setAccount?.(state.current_user.id);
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
        .catch((error) => { if (promptForNativeNotifications && ownsBoot()) showToast(error.message); });
    }
    completeInitialBoot();
    focusComposer({ force: true });
    session.cachedStartupLocalReady = true;
    syncComposerState();
    session.outboxSessionPaused = false;
    scheduleOutboxFlush();
    void openPendingNotification();
  };

  const bindAuthForm = () => {
    const submit = app.querySelector('[data-auth-submit]');
    const showError = error => {
      const field = error.code === 'OTP_REQUIRED' ? 'otp' : ['PASSWORD_LEAKED', 'PASSWORD_COMMON'].includes(error.code) ? 'accept_risk' : '';
      if (field) {
        const input = authForm.elements[field];
        input.closest('label').hidden = false;
        input.required = true;
        input.focus();
      }
      authError.textContent = error.message || tr('Не удалось войти. Попробуйте ещё раз.', 'Could not sign in. Please try again.');
      authError.hidden = false;
    };
    const begin = async method => {
      resetMethods(); authError.hidden = true; submit.disabled = true;
      const mode = session.authMode;
      let attempt;
      const google = authForm.querySelector('[data-google]');
      const note = authForm.querySelector('[data-google-status]');
      try {
        if (method === 'google') {
          attempt = googleAttempt = new AbortController();
          google.disabled = true;
          note.hidden = false;
          authForm.querySelector('[data-google-cancel]').hidden = false;
          note.textContent = tr('Выберите аккаунт в браузере…', 'Choose an account in your browser…');
          const grant = await identity.google(mode, attempt.signal);
          if (attempt !== googleAttempt || mode !== session.authMode || !authDialog.open) return;
          alternative = {method, ...grant};
          note.textContent = tr('Google подтвердил вход', 'Google sign-in confirmed');
          if (mode === 'register') authForm.elements.username.focus();
        } else {
          const {ticket, options} = await requestJson('/api/auth/passkey/start', {method:'POST', body:'{}'});
          const credential = await navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options)});
          if (!authDialog.open || mode !== session.authMode) return;
          alternative = {method, credential:credential.toJSON(), ticket};
        }
        if (mode === 'login') authForm.querySelectorAll('[data-local-login]').forEach(node => { node.hidden = true; node.querySelector('input').disabled = true; });
      } catch (error) {
        if (attempt && attempt !== googleAttempt) return;
        if (note) note.hidden = true;
        if (attempt) authForm.querySelector('[data-google-cancel]').hidden = true;
        showError(error);
      } finally {
        if (!attempt || googleAttempt === attempt) {
          if (google) google.disabled = false;
          submit.disabled = false;
        }
      }
      if (mode === 'login' && alternative) authForm.requestSubmit();
    };
    authForm.querySelector('[data-google-cancel]')?.addEventListener('click', () => setAuthMode(session.authMode));
    authDialog.addEventListener('close', () => { if (!authDialog.open) resetMethods(); });
    authForm.querySelector('[data-google]')?.addEventListener('click', () => void begin('google'));
    authForm.querySelector('[data-key]')?.addEventListener('click', () => void begin('key'));
    authForm.elements.password.addEventListener('input', () => {
      const box = authForm.elements.accept_risk;
      if (!box) return;
      box.checked = box.required = false; box.closest('label').hidden = true;
      authError.hidden = true;
    });
    authForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true; authError.hidden = true;
      const mode = session.authMode;
      const sso = mode === 'login' && alternative;
      const payload = sso ? {...alternative} : { username: authForm.elements.username.value, password: authForm.elements.password.value };
      if (mode === 'register' && alternative?.method === 'google') Object.assign(payload, alternative);
      if (authForm.elements.otp?.required) payload.otp = authForm.elements.otp.value;
      if (authForm.elements.accept_risk?.checked) payload.accept_risk = true;
      if (mode === 'register') {
        payload.display_name = authForm.elements.display_name.value;
        // Only send an allowlisted category, never the referrer URL or query.
        const platform = document.documentElement?.dataset?.nativePlatform;
        payload.source = platform === 'other' ? 'native' : platform || 'web';
        if (!platform && document.referrer) {
          try {
            const ref = new URL(document.referrer);
            if (ref.origin !== location.origin) payload.source = /(^|\.)google\.com$/.test(ref.hostname) ? 'google'
              : /(^|\.)(t\.me|telegram\.org)$/.test(ref.hostname) ? 'telegram' : 'external';
          } catch {}
        }
      }
      if (mode === 'recover') {
        payload.new_password = payload.password; delete payload.password;
        payload.recovery_code = authForm.elements.recovery_code.value;
      }
      try {
        const data = await requestJson('/api/auth/' + (sso ? 'identity' : mode), { method: 'POST', body: JSON.stringify(payload) });
        session.accountSwitchPending = false; app.querySelector('[data-cancel-account-switch]').hidden = true;
        resetStateSynchronization(); session.csrfToken = data.csrf_token || ''; authForm.reset(); resetMethods(); hideAuth(); await bootAuthenticated();
      } catch (error) { if (mode === session.authMode) showError(error); }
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
    session.cachedStartupRestoreTask = restoreCachedStartup().catch(() => false);
    void resumeStartupSession().then(async () => {
      const invite = location.hash.match(/^#invite=([a-zA-Z0-9]+)$/)?.[1];
      if (invite && session.serverState) {
        try {
          const data = await requestJson(`/api/invites/${invite}/join`, { method: 'POST' });
          history.replaceState(null, '', '/');
          if (data.pending) {
            showToast(tr('Заявка отправлена. Группа появится после одобрения.', 'Request sent. The group will appear after approval.'));
          } else {
            await loadState(false);
            switchView('spaces');
            await navigateToChat(data.chat.id);
            showToast(tr('Вы присоединились к группе', 'You joined the group'));
          }
        }
        catch (error) { showToast(error.message); }
      }
      const linked = location.hash.match(/^#chat=(\d+)(?:&user=(\d+))?$/);
      const linkedChat = Number(linked?.[1] || 0);
      const owner = Number(linked?.[2] || 0);
      if (owner && (session.cachedStartupPending || owner !== Number(session.serverState?.current_user?.id))) history.replaceState(null, '', '/');
      else if (linkedChat && session.serverState?.chats.some((chat) => Number(chat.id) === linkedChat)) {
        history.replaceState(null, '', '/');
        await navigateToChat(linkedChat);
      }
      const bridge = nativeFcmBridge();
      if (bridge?.consumeNotificationTarget || session.cachedStartupPending || session.outboxSessionPaused
          || session.accountSwitchPending) return;
      const nativeLinkedChat = Number(bridge?.consumePendingChatId?.() || 0);
      if (nativeLinkedChat && session.serverState?.chats.some((chat) => Number(chat.id) === nativeLinkedChat)) {
        await navigateToChat(nativeLinkedChat);
      }
    }).catch(handleStartupFailure);
  };

  return { showAuth, hideAuth, handleStartupFailure, setAuthMode, bootAuthenticated,
    bindAuthForm, resumeStartupSession, openPendingNotification, startSession };
};
})();
