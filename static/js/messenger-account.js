(() => {
'use strict';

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
    stopInlinePlayback, mediaDimensionCache,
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
    switchView, navigateToChat, refreshHeaderStatus,
  } = runtime.conversations;
  const {
    cancelVoiceRecording, disputeAnalysis, syncCurrentUserUI, resetSharedContext, showIncomingCall,
    resetInlineEditDrafts, endCurrentCall, resetSearch, resetSharedMaterials,
  } = runtime.dialogs;

  const { showAuth, hideAuth, setAuthMode, bootAuthenticated,
    bindAuthForm, resumeStartupSession, startSession } = window.TaktClientSession({
    session, navigation, realtime, app, tr, authDialog, authForm, authError, demoAuth, bootScreen, openAppDialog,
    beginInitialBoot, completeInitialBoot, composerSizing, cancelStartupJson, startupCache,
    invalidateStateRequests: () => invalidateStateRequests(), clearConversationViewCache: () => clearConversationViewCache(),
    conversationCache, resetConversationCacheOwner, renderNoActiveChat: () => renderNoActiveChat(),
    resetAccountSecurity: () => resetAccountSecurity(), resetJournalDeduplication: () => { writeComposerJournal.last = null; },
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
  });

  const { loadState, resetStateSynchronization, invalidateStateRequests,
    getStateRequestSequence, getCommittedEventCursor } = window.TaktClientState({
    session, navigation, realtime, getView, getLocale, getInboxFilter,
    getCall: () => callState.currentCall, hasBackgroundPush: () => notificationDevice.enabled, invalidateRecordingOwner: () => { ui.recordingOwnerEpoch += 1; },
    resetSharedContext: () => resetSharedContext(), cancelVoiceRecording: () => cancelVoiceRecording(),
    resetReadActivity, chatPanel, remoteTypingByChat, typingIndicatorLabel, requestStartupJson, clearConversationViewCache,
    conversationCache, resetConversationCacheOwner, optimisticMessagesByChat, outboxOperationsByChat, pendingSendsByChat, renderNoActiveChat,
    preserveAcknowledgedReads, conversationCanMarkRead, manuallyUnreadChats, messageArea, preserveAcknowledgedDrafts,
    preserveAcknowledgedNotificationModes, closeDisputeAnalysis: () => disputeAnalysis?.close(), startupCache, flushDeferredChatNotifications,
    confirmReadWhileComposing, composerSendLocks, composerKey, localComposerDrafts, messageInput, applyDraft,
    syncAppearanceFromState: (appearance) => syncAppearanceFromState(appearance),
    syncAttentionIndicator, syncAppBadge, syncTabNotification, chatMessageNotificationAllowed, messageSummaryText, appIconUrl,
    tr, switchView, syncCurrentUserUI, checkNativeAppUpdate, settingsDialog, readConversationViewport,
    showIncomingCall: (call) => showIncomingCall(call), refreshHeaderStatus, isConversationCacheOwner, scheduleConversationWarm,
  });

  const { openAccountSecurity, resetAccountSecurity } = window.TaktAccountSecurityWorkflow({
    app, session, realtime, settingsDialog, messageInput, tr, requestJson, requestPasswordChange, openAppDialog, requestAppConfirmation, showToast,
    waitForComposerWrites, startupCache, deleteStartupSnapshot, waitForClientOperation, openConversationDatabase,
    openOutboxDatabase, openComposerDatabase, resetInlineEditDrafts, clearConversationViewport, activeUploadRequests,
    cancelStartupJson, hasCall: () => Boolean(callState.currentCall), endCurrentCall, cancelVoiceRecording, restartRealtime, scheduleOutboxFlush,
    resetConversationCacheOwner, invalidateComposerRestore, localComposerDrafts, clearConversationViewCache, conversationCache,
    nativeFcmSupported, nativeFcmBridge, setStoredNativeFcmToken,
  });

  const aestryonTheme = window.TaktAestryonTheme?.create({
    root: document.documentElement,
    layer: app.querySelector('[data-aestryon-wallpaper]'),
    controls: app.querySelectorAll('[data-action="open-aestryon-original"]'),
    mobile: mobileLayoutPreference,
  });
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
    showAuth, hideAuth, showToast, scheduleOutboxFlush, clearReadyMediaPreviews, revealedSpoilers, activeUploadRequests, requestOutboxJson,
    requestJson, nativeFcmSupported, nativeFcmBridge, setStoredNativeFcmToken, resetSearch, resetSharedMaterials,
    stopInlinePlayback, resetStateSynchronization, bootAuthenticated, syncAppBadge, resetAppearanceSync, clearConversationViewCache,
    conversationCache, conversationRenderStart, conversationWindows, conversationDirty, mediaDimensionCache, resetConversationCacheOwner,
    setMediaFavoritesAccount, optimisticMessagesByChat, outboxOperationsByChat, pendingSendsByChat, composerAttachmentDrafts,
    releaseComposerAttachment, localComposerDrafts, invalidateComposerRestore,
  });

  return {
    wallpaperSource: () => aestryonTheme?.source(),
    syncThemeControls, setAuthMode, resumeStartupSession, showAuth, loadState, getCommittedEventCursor,
    getStateRequestSequence, bootAuthenticated, setTheme, setMessageColor, setThemePickerOpen,
    refreshCacheSettingsHint, clearCache, openAccountSecurity, exportData, switchAccount, cancelAccountSwitch,
    logout, renewSession, demoLogin, bindAuthForm, bindThemePicker, currentTheme, startSession,
  };
};
})();
