(() => {
'use strict';

function bindChromeHints(buttons) {
  const hint = document.createElement('div');
  hint.className = 'chrome-hint';
  hint.setAttribute('aria-hidden', 'true'); // The button already has the same accessible name.
  if (hint.showPopover) hint.setAttribute('popover', 'manual');

  function hide() {
    hint.remove();
    document.removeEventListener('keydown', onKey, true);
  }
  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    hide();
  }
  function show(button) {
    hide();
    hint.textContent = button.getAttribute('aria-label');
    (button.closest('dialog') || document.body).append(hint);
    hint.showPopover?.();
    const rect = button.getBoundingClientRect();
    const center = rect.left + rect.width / 2;
    const width = hint.offsetWidth;
    // Clamp the bubble, but keep the arrow aligned with the icon at the window edge.
    const left = Math.max(10, Math.min(center - width / 2, window.innerWidth - width - 10));
    hint.style.left = left + 'px';
    hint.style.top = (rect.bottom + 9) + 'px';
    hint.style.setProperty('--hint-tip', (center - left - hint.clientLeft) + 'px');
    document.addEventListener('keydown', onKey, true);
  }
  for (const button of buttons) {
    button.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') show(button);
    });
    button.addEventListener('focus', () => {
      if (button.matches(':focus-visible')) show(button);
    });
    for (const event of ['pointerleave', 'pointerdown', 'blur', 'click']) button.addEventListener(event, hide);
  }
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
}

window.TaktMessengerAccount = (runtime) => {
  const {
    session, navigation, app, tr, authDialog, authForm, authError, demoAuth, bootScreen, openAppDialog,
    beginInitialBoot, completeInitialBoot, conversationCache, getView, getLocale, getInboxFilter, callState,
    notificationDevice, ui, chatPanel, typingIndicatorLabel, manuallyUnreadChats, messageArea, messageInput,
    appIconUrl, settingsDialog, requestAppConfirmation, appearancePreferences, themeControl, themePicker,
    themeToggle, themeToggleIcon, themeLabels, themeChoices, mobileThemeChoices, messageColorChoices,
    mobileLayoutPreference, motionPreference, getState, normalizeMessageColor, themeSequence, messageColorSequence,
    formatSize, profilePopover, conversationRenderStart, conversationWindows, conversationDirty,
  } = runtime.context;
  const {
    cancelStartupJson, startupCache, renderConnectionState, readConversationViewport, waitForClientOperation,
    requestStartupJson, setMediaFavoritesAccount, loadFavoriteMedia, heartbeatPresence, showToast, requestJson,
    prepareDeviceKey, conversationCanMarkRead, messageSummaryText, checkNativeAppUpdate, requestPasswordChange,
    deleteStartupSnapshot, clearConversationViewport, loadCosmosPanorama, loadCosmosCatalog, syncCosmosAnimation,
    resetCosmosParallax, getMediaPreviewBytes, clearReadyMediaPreviews, clearVideoThumbnails, revealedSpoilers,
    stopInlinePlayback, mediaDimensionCache, resetDownloadStatus, syncWallpaperDownload,
  } = runtime.shell;
  const {
    realtime, composerSizing, resetConversationCacheOwner, writeComposerJournal, syncTabNotification, restoreOutbox,
    restoreComposerDrafts, hydrateConversationCache, applyDraft, syncComposerState, startRealtime,
    nativeNotificationsSupported, nativeFcmSupported, nativeNotificationPromptNeeded, syncPushSubscription,
    runNotificationOperation, focusComposer, scheduleOutboxFlush, showComposerSaveError, nativeFcmBridge,
    resetReadActivity, remoteTypingByChat, optimisticMessagesByChat, outboxOperationsByChat, pendingSendsByChat,
    preserveAcknowledgedReads, preserveAcknowledgedDrafts, preserveAcknowledgedNotificationModes,
    flushDeferredChatNotifications, confirmReadWhileComposing, composerSendLocks, composerKey, localComposerDrafts,
    syncAppBadge, chatMessageNotificationAllowed, isConversationCacheOwner, waitForComposerWrites,
    openConversationDatabase, openOutboxDatabase, openComposerDatabase, activeUploadRequests, restartRealtime,
    invalidateComposerRestore, setStoredNativeFcmToken, requestOutboxJson, persistDraft, composerAttachmentDrafts,
    releaseComposerAttachment,
  } = runtime.data;
  const {
    clearConversationViewCache, renderNoActiveChat, syncAttentionIndicator, openChat, scheduleConversationWarm,
    switchView, navigateToChat, navigateToSource, refreshHeaderStatus,
  } = runtime.conversations;
  const {
    cancelVoiceRecording, disputeAnalysis, syncCurrentUserUI, resetSharedContext, showIncomingCall,
    resetInlineEditDrafts, endCurrentCall, resetSearch, resetSharedMaterials,
  } = runtime.dialogs;

  const { showAuth, hideAuth, setAuthMode, bootAuthenticated,
    bindAuthForm, resumeStartupSession, openPendingNotification, startSession } = window.TaktClientSession({
    session, navigation, realtime, app, tr, authDialog, authForm, authError, demoAuth, bootScreen, openAppDialog,
    beginInitialBoot, completeInitialBoot, composerSizing, cancelStartupJson, startupCache,
    invalidateStateRequests: () => invalidateStateRequests(), clearConversationViewCache: () => clearConversationViewCache(),
    conversationCache, resetConversationCacheOwner, renderNoActiveChat: () => renderNoActiveChat(),
    resetDownloadStatus, resetAccountSecurity: () => resetAccountSecurity(), resetJournalDeduplication: () => { writeComposerJournal.last = null; },
    cancelVoiceRecording: () => cancelVoiceRecording(), closeDisputeAnalysis: () => disputeAnalysis?.close(),
    renderConnectionState, syncCurrentUserUI: (user) => syncCurrentUserUI(user), getView,
    syncAttentionIndicator: () => syncAttentionIndicator(), syncTabNotification, readConversationViewport,
    restoreOutbox, restoreComposerDrafts: () => restoreComposerDrafts(), waitForClientOperation, hydrateConversationCache,
    openChat: (...args) => openChat(...args), applyDraft: (chatId) => applyDraft(chatId), syncComposerState, requestStartupJson,
    loadState: (renderCurrent) => loadState(renderCurrent), setMediaFavoritesAccount, startRealtime: () => startRealtime(),
    loadFavoriteMedia, scheduleConversationWarm: (chats) => scheduleConversationWarm(chats), heartbeatPresence,
    nativeNotificationsSupported, nativeFcmSupported, nativeNotificationPromptNeeded, syncPushSubscription,
    runNotificationOperation, showToast, focusComposer, scheduleOutboxFlush, requestJson, resetStateSynchronization: () => resetStateSynchronization(),
    prepareDeviceKey, showComposerSaveError: (error) => showComposerSaveError(error),
    switchView: (view) => switchView(view), navigateToChat: (chatId) => navigateToChat(chatId), nativeFcmBridge,
    navigateToNotification: (chatId, messageId) => navigateToSource('notification', chatId, messageId, () => {
      if (runtime.dialogs.isPinterestActive()) runtime.dialogs.closePinterestSpace();
    }),
  });

  const { loadState, resetStateSynchronization, invalidateStateRequests,
    getStateRequestSequence, getCommittedEventCursor } = window.TaktClientState({
    session, navigation, realtime, getView, getLocale, getInboxFilter,
    persistDraft, invalidateComposerRestore,
    lockUnexpectedAccount() {
      activeUploadRequests.forEach(request => request.abort());
      if (callState.currentCall) runtime.dialogs.cleanupCall('', false);
      stopInlinePlayback();
      resetSearch();
      profilePopover.hidden = true;
      for (const dialog of app.querySelectorAll('dialog[open]')) if (dialog !== authDialog) dialog.close();
      runtime.context.list.replaceChildren();
      session.accountSwitchPending = false;
      app.querySelector('[data-cancel-account-switch]').hidden = true;
      authForm.reset();
      if (!session.hostedAuth) setAuthMode('login');
      showAuth();
    },
    reconcileConversationAccess(previous, next) {
      const id = Number(navigation.activeChatId);
      const old = id && previous?.chats?.find(chat => Number(chat.id) === id);
      const chat = old?.kind === 'group' && !old.feed_key && next.chats.find(item => Number(item.id) === id);
      runtime.data.reconcileConversationAccess(previous, next);
      if (!old || old.kind !== 'group' || old.feed_key || previous.current_user?.id !== next.current_user?.id) return;
      const changed = !chat || Number(old.events_after || 0) !== Number(chat.events_after || 0)
        || Number(old.history_after || 0) !== Number(chat.history_after || 0);
      if (!changed && old.read_only === chat.read_only) return;
      runtime.dialogs.closeFloatingMenus();
      if (changed || chat.read_only) {
        ui.recordingOwnerEpoch += 1;
        cancelVoiceRecording();
        runtime.dialogs.cancelInlineMessageEdit({discard: false});
      }
      if (chat) { applyDraft(id); syncComposerState(); }
    },
    getCall: () => callState.currentCall, hasBackgroundPush: () => notificationDevice.enabled, invalidateRecordingOwner: () => { ui.recordingOwnerEpoch += 1; },
    resetSharedContext: () => resetSharedContext(), cancelVoiceRecording: () => cancelVoiceRecording(),
    resetReadActivity, chatPanel, remoteTypingByChat, typingIndicatorLabel, requestStartupJson, clearConversationViewCache,
    conversationCache, resetConversationCacheOwner, resetDownloadStatus, optimisticMessagesByChat, outboxOperationsByChat, pendingSendsByChat, renderNoActiveChat,
    preserveAcknowledgedReads, conversationCanMarkRead, manuallyUnreadChats, messageArea, preserveAcknowledgedDrafts,
    preserveAcknowledgedNotificationModes, closeDisputeAnalysis: () => disputeAnalysis?.close(), startupCache, flushDeferredChatNotifications,
    confirmReadWhileComposing, composerSendLocks, composerKey, localComposerDrafts, messageInput, applyDraft,
    syncAppearanceFromState: (appearance) => syncAppearanceFromState(appearance),
    syncAttentionIndicator, syncAppBadge, syncTabNotification, chatMessageNotificationAllowed, messageSummaryText, appIconUrl,
    tr, switchView, syncCurrentUserUI, checkNativeAppUpdate, settingsDialog, readConversationViewport,
    showIncomingCall: (call) => showIncomingCall(call), refreshHeaderStatus, isConversationCacheOwner, scheduleConversationWarm,
  });

  const { openAccountSecurity, resetAccountSecurity } = window.TaktAccountSecurityWorkflow({
    localTiming: runtime.shell.localTiming,
    app, session, realtime, settingsDialog, messageInput, tr, requestJson, requestPasswordChange, openAppDialog, requestAppConfirmation, showToast,
    waitForComposerWrites, startupCache, deleteStartupSnapshot, waitForClientOperation, openConversationDatabase,
    openOutboxDatabase, openComposerDatabase, resetInlineEditDrafts, clearConversationViewport, activeUploadRequests,
    cancelStartupJson, hasCall: () => Boolean(callState.currentCall), endCurrentCall, cancelVoiceRecording, restartRealtime, scheduleOutboxFlush,
    resetConversationCacheOwner, resetDownloadStatus, invalidateComposerRestore, localComposerDrafts, clearConversationViewCache, conversationCache,
    nativeFcmSupported, nativeFcmBridge, setStoredNativeFcmToken,
  });

  for (const button of app.querySelectorAll('.aestryon-action')) {
    const label = button.dataset.action === 'save-aestryon-original'
      ? tr('Сохранить оригинал', 'Save original') : tr('Открыть источник', 'Open source');
    const caption = button.querySelector('span');
    if (caption) caption.textContent = label;
    else button.setAttribute('aria-label', label);
  }
  const aestryonTheme = window.TaktAestryonTheme?.create({
    root: document.documentElement,
    layer: app.querySelector('[data-aestryon-wallpaper]'),
    controls: app.querySelectorAll('.aestryon-action'),
    onOriginalChange: syncWallpaperDownload,
    mobile: mobileLayoutPreference,
    onUnavailable: () => showToast(tr('Другой арт пока недоступен', 'No other artwork available yet')),
  });
  const root = document.documentElement;
  for (const pager of app.querySelectorAll('.art-pager')) {
    const title = tr('Обои', 'Wallpaper');
    pager.setAttribute('aria-label', title);
    const caption = pager.querySelector('span');
    if (caption) caption.textContent = title;
    for (const direction of [-1, 1]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.artStep = String(direction);
      const label = direction < 0 ? tr('Предыдущий арт', 'Previous artwork') : tr('Следующий арт', 'Next artwork');
      button.setAttribute('aria-label', label);
      button.innerHTML = runtime.context.iconMarkup(direction < 0 ? 'chevron-left' : 'chevron-right');
      button.addEventListener('click', () => {
        if (root.hasAttribute('data-personal-wallpaper') || root.hasAttribute('data-custom-theme')) return;
        if (root.dataset.themeVariant === 'aestryon') void aestryonTheme?.step(direction);
        if (root.dataset.themeVariant === 'kda-firestar') globalThis.TaktWallpaperPreferences?.step(direction);
      });
      pager.append(button);
    }
  }
  bindChromeHints(document.querySelectorAll(
    '.windows-window-controls button, :is(.art-corner, .chat-actions) :is(.aestryon-action, [data-art-step])'
  ));
  const { currentTheme, setThemePickerOpen, syncThemeControls, setTheme, setMessageColor, bindThemePicker } = window.TaktAppearanceControls({
    ...appearancePreferences, aestryonTheme, tr, themeControl, themePicker, themeToggle, themeToggleIcon, themeLabels, themeChoices,
    mobileThemeChoices, messageColorChoices, mobileLayoutPreference, motionPreference, loadCosmosPanorama, loadCosmosCatalog,
    syncCosmosAnimation, resetCosmosParallax, currentAppearance: () => currentAppearance(),
    scheduleAppearanceSave: (options) => scheduleAppearanceSave(options),
  });

  const { currentAppearance, scheduleAppearanceSave, syncAppearanceFromState, resetAppearanceSync } = window.TaktAppearanceSync({
    getState, currentTheme, normalizeMessageColor, themeSequence, messageColorSequence,
    setTheme, setMessageColor, requestJson, showToast, tr,
  });

  const { refreshCacheSettingsHint, clearCache } = window.TaktCacheSettings({
    app, tr, formatSize, getMediaPreviewBytes, clearReadyMediaPreviews, clearVideoThumbnails, requestOutboxJson, showToast,
  });

  const { switchAccount, cancelAccountSwitch, logout, renewSession, demoLogin, exportData } = window.TaktAccountActions({
    session, navigation, realtime, startupCache, app, profilePopover, settingsDialog, authForm, authDialog, authError,
    hasCall: () => Boolean(callState.currentCall), endCurrentCall, cancelVoiceRecording, waitForClientOperation, persistDraft, setAuthMode,
    showAuth, hideAuth, showToast, scheduleOutboxFlush, resetDownloadStatus, clearReadyMediaPreviews, revealedSpoilers, activeUploadRequests, requestOutboxJson,
    requestJson, nativeFcmSupported, nativeFcmBridge, setStoredNativeFcmToken, resetSearch, resetSharedMaterials,
    stopInlinePlayback, resetStateSynchronization, bootAuthenticated, syncAppBadge, resetAppearanceSync, clearConversationViewCache,
    conversationCache, conversationRenderStart, conversationWindows, conversationDirty, mediaDimensionCache, resetConversationCacheOwner,
    setMediaFavoritesAccount, optimisticMessagesByChat, outboxOperationsByChat, pendingSendsByChat, composerAttachmentDrafts,
    releaseComposerAttachment, localComposerDrafts, invalidateComposerRestore,
  });

  return {
    wallpaperSource: () => aestryonTheme?.source(),
    wallpaperOriginal: () => aestryonTheme?.original(),
    syncThemeControls, setAuthMode, resumeStartupSession, openPendingNotification, showAuth, loadState, getCommittedEventCursor,
    getStateRequestSequence, bootAuthenticated, setTheme, setMessageColor, setThemePickerOpen,
    refreshCacheSettingsHint, clearCache, openAccountSecurity, exportData, switchAccount, cancelAccountSwitch,
    logout, renewSession, demoLogin, bindAuthForm, bindThemePicker, currentTheme, startSession,
  };
};
})();
