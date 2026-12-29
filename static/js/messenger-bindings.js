(() => {
'use strict';

window.TaktMessengerBindings = (runtime) => {
  const {
    app, tr, profilePopover, settingsDialog, privacyDialog, themeChoices, iconMarkup, openAppDialog, toggleLocale,
    ui, notificationsDialog, getSessionGeneration, session, navigation, getView, conversationCache, messagesById,
    messageInput, peerProfileDialog, attachmentPopover, chatCardMenu, manuallyUnreadChats, pinnedMessageIds,
    pinnedListDialog, pinnedMessageBar, headerMenu, groupDialog, callState, callDialog, messageArea, chatPanel,
    mobileLayoutPreference, getActiveChatId, make, list, listPanel, fileInput, mobileThemeChoices, messageColorChoices,
    launcherIconChoices, getUserId, topAppDialog, authDialog, bindBackdropDismissal, messageMenu, themeControl,
    mediaViewer, themePicker, initialTheme, initialMessageColor, packagedMac,
  } = runtime.context;
  const {
    showToast, setLauncherIcon, togglePopover, installApp, syncSoundControl, unlockSounds, playSound,
    checkConnection, nativeUpdateState, getConnectionState, releaseClientDatabases, waitForClientOperation,
    syncNativeUpdateUI, openNativeUpdate, closeNativeUpdate, applyNativeUpdate, scrollConversationToEnd,
    openStandaloneMedia, mediaPicker, hidePopover, openMediaPicker, requestJson, getFavoriteMedia, mediaFavoriteKey,
    favoriteItem, toggleMediaFavorite, closeMediaViewer, navigateMediaViewer, viewerFavoriteItem,
    downloadViewerMedia, toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
    releaseConversationEnd, favoriteItemFromControl, safeInlineVideoUrl, playYoutubeCard, openMediaViewer,
    animateCollection, handleMediaPickerClick, handleMediaPickerKey, bindMessageLinks, bindMediaPicker,
    scheduleTyping, stopTyping, stabilizeConversationEnd, closeInlineVideoFullscreen, bindCosmosBackground,
    syncConnectionBrandAnimation, bindUpdateEvents, bindMobileLayout, bindOutsideOverlayClicks,
    presenceSurfaceActive, notePresenceActivity, heartbeatPresence, suspendPresence, stopInlinePlayback,
    cancelConnectionProbe, flushOperationalMetrics, syncBrandVisibility, captureConversationViewport, bindAppChrome,
    checkForUpdate,
  } = runtime.shell;
  const {
    realtime, openNotificationSettings, refreshOpenNotificationStatus, loadNotificationPreferences, persistDraft,
    showComposerSaveError, toggleDeviceNotifications, testDeviceNotification, composerKey, sendMessage,
    replyFromInbox, replyFromRow, jumpToQuotedMessage, toggleReplyPreview, clearReply, syncComposerState,
    scheduleDraftSave, dismissMobileKeyboard, retryOutboxItem, cancelOutboxItem, discardOutboxItem,
    enqueueOutboxItem, failedSendsByChat, forgetAcknowledgedRead, acknowledgeConversationRead, syncAppBadge, syncTabNotification, replyFromMenu,
    showReplyTarget, handleComposerAttachmentClick, bindNotificationSettings, compressUploadsInput, composerSizing,
    readCompression, setCompression, syncHotsComposerPreview, isApplyingComposerDraft, pasteClipboardFiles,
    composerDraftAttachments, stageComposerFiles, warmComposerImages, syncComposerAttachmentCount, focusComposer,
    suspendForegroundSync, resumeForegroundSync, schedulePoll, syncNativeVisibleConversation, nativeFcmBridge,
    outboxChannel, outboxTabId, restoreOutbox, scheduleOutboxFlush, captureLocalComposer, resetConversationDatabase,
    resetOutboxDatabase, resetComposerStorage, restartRealtime, poll, ensureServiceWorker,
  } = runtime.data;
  const {
    bindFeedVisibility, subscribeFeed, navigateToChat, setSourceResultsContext, revealEarlierMessages,
    loadLaterHistory, openChat, closeActiveConversation, getSourceResultsContext, openLater, restoreInboxItem,
    markDone, clearInbox, renderChats, renderPinnedList, jumpToReplySource, navigateToSource, switchView,
    renderInbox, saveReminder, bindHistoryScroll, syncVisibleChatCardStatuses, refreshHeaderStatus,
    bindSettingsNavigation,
  } = runtime.conversations;
  const {
    bindPinterestSpace, bindMessageShortcuts, closeFloatingMenus, openProfileSettings, closeProfileSettings,
    chooseProfileAvatar, viewProfileAvatar, closeAvatarCrop, applyAvatarCrop, removeProfileAvatar, openSessions,
    closeSessions, disputeAnalysis, openSearch, openShared, openNewChat, closeNewChat, openTrash, closeTrash,
    openPeerProfile, getPeerAvatarDetails, loadPeerProfilePreview, getPeerWriteChatId, togglePeerBlock,
    closeForwardDialog, openMessageMenu, closeChatCardMenu, openChatCardMenu, moveChatToTrash, restoreTrashedChat,
    deleteTrashedChat, openForwardDialog, saveMessage, copyMessageToClipboard, updatePinnedMessage, openReportMessage,
    startInlineMessageEdit, cancelInlineMessageEdit, deleteSelectedMessage, toggleHeaderMenu, closeHeaderMenu, openSummary, openGroup,
    closeSummary, closeReportMessage, createInvite, leaveGroup, handlePinterestAction, configureCallDialog,
    toggleCallTrack, startOutgoingCall, acceptIncomingCall, endCurrentCall, pressMobileMessage,
    cancelPendingMobileMessageTap, forwardToChat, toggleReaction, handleMessageTap, handleReportAction,
    handleInviteAction, updateMember, endSession, addPinterestToDraft, isPinterestActive, closePinterestSpace,
    closeSearch, startRecording, addPerson, selectedReplyFragment, bindMessageReport, bindGroupMembers,
    bindNewChatForm, latestEditableOwnMessage, switchCallDevice, refreshCallDevices, isMessageSearchShortcut,
    messageSearchChatScope, closeMessageMenu, cleanupCall,
  } = runtime.dialogs;
  const {
    setTheme, setMessageColor, setThemePickerOpen, refreshCacheSettingsHint, clearCache, openAccountSecurity,
    exportData, switchAccount, cancelAccountSwitch, logout, renewSession, demoLogin, setAuthMode, bindAuthForm,
    bindThemePicker, resumeStartupSession, openPendingNotification, loadState, currentTheme, startSession, wallpaperSource, wallpaperOriginal,
  } = runtime.account;

  const enterPage = window.TaktSettingsPages({
    dialog:settingsDialog, topAppDialog, getSessionGeneration, getActiveChatId, showToast, tr,
    pages:new Map([
      ['account-security', openAccountSecurity.prepare],
      ['sessions', openSessions.prepare],
      ['notifications', openNotificationSettings.prepare],
      ['trash', openTrash.prepare],
      ['data', () => refreshCacheSettingsHint()],
    ]),
  });
  const settingsCommands = window.TaktSettingsCommands({
    session, enterPage,
    app, tr, profilePopover, settingsDialog, privacyDialog, themeChoices, realtime, iconMarkup, showToast,
    setTheme, setMessageColor, setLauncherIcon, setThemePickerOpen, closeFloatingMenus, togglePopover, refreshCacheSettingsHint, clearCache,
    openAppDialog, installApp, openProfileSettings, closeProfileSettings, chooseProfileAvatar, viewProfileAvatar,
    closeAvatarCrop, applyAvatarCrop, removeProfileAvatar, toggleLocale, openSessions, openAccountSecurity, exportData,
    openNotificationSettings, refreshOpenNotificationStatus, loadNotificationPreferences, toggleSounds: () => {
      ui.soundsEnabled = !ui.soundsEnabled;
      try { localStorage.setItem('takt.sounds', ui.soundsEnabled ? 'on' : 'off'); } catch {}
      syncSoundControl(); unlockSounds();
      if (ui.soundsEnabled) playSound('incoming');
    }, checkConnection,
    nativeUpdateState, getConnectionState, releaseClientDatabases, waitForClientOperation, persistDraft, syncNativeUpdateUI,
    waitForComposerWrites: runtime.data.waitForComposerWrites,
    updateDraftState: () => {
      const draft = captureLocalComposer();
      return {
        key: draft?.key, revision: draft?.editingDraft?.revision || draft?.revision,
        volatile: Boolean(draft?.volatileAttachments),
        busy: Boolean(callState.currentCall || runtime.data.composerSendLocks.size || runtime.data.activeUploadRequests.size
          || app.querySelector('[data-voice-recording]')?.hidden === false),
      };
    },
    showComposerSaveError, openNativeUpdate, closeNativeUpdate, applyNativeUpdate, notificationsDialog, toggleDeviceNotifications,
    testDeviceNotification, switchAccount, cancelAccountSwitch, logout, renewSession, demoLogin, closeSessions, getSessionGeneration,
  });
  settingsCommands['save-aestryon-original'] = button => {
    const item = wallpaperOriginal();
    if (!item) return;
    closeHeaderMenu();
    void downloadViewerMedia(item, button);
  };
  settingsCommands['open-aestryon-original'] = () => {
    const url = wallpaperSource();
    if (!url) return;
    closeHeaderMenu();
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke === 'function') {
      void invoke('open_external_url', { url }).catch(() => showToast(tr('Не удалось открыть источник обоев', 'Could not open the wallpaper source')));
    } else window.open(url, '_blank', 'noopener,noreferrer');
  };
  const conversationCommands = window.TaktConversationCommands({
    tr, session, navigation, getView, getMenuChatId: () => ui.menuChatId,
    getMenuMessage: () => ui.menuMessage, getActivePinnedMessages: () => ui.activePinnedMessages, getDisputeAnalysis: () => disputeAnalysis,
    subscribeFeed, navigateToChat, composerKey, persistDraft, sendMessage, conversationCache, setSourceResultsContext,
    revealEarlierMessages, loadLaterHistory, openChat, scrollConversationToEnd, closeActiveConversation, openSearch, openShared,
    getSourceResultsContext, openNewChat, closeNewChat, openTrash: target => enterPage(target, openTrash), closeTrash, openPeerProfile, messagesById, messageInput,
    openStandaloneMedia, getPeerAvatarDetails, peerProfileDialog, loadPeerProfilePreview, getPeerWriteChatId, togglePeerBlock,
    closeForwardDialog, replyFromInbox, replyFromRow, jumpToQuotedMessage, toggleReplyPreview, clearReply, syncComposerState,
    scheduleDraftSave, openLater, restoreInboxItem, markDone, clearInbox, dismissMobileKeyboard, mediaPicker, attachmentPopover,
    hidePopover, togglePopover, openMediaPicker, retryOutboxItem, cancelOutboxItem, discardOutboxItem, enqueueOutboxItem,
    failedSendsByChat, openMessageMenu, chatCardMenu, closeChatCardMenu, openChatCardMenu, requestJson, manuallyUnreadChats,
    forgetAcknowledgedRead, acknowledgeConversationRead, syncAppBadge, syncTabNotification, renderChats, showToast, moveChatToTrash, restoreTrashedChat,
    deleteTrashedChat, replyFromMenu, openForwardDialog, saveMessage, navigateToSource, closeFloatingMenus, copyMessageToClipboard, updatePinnedMessage,
    pinnedMessageIds, pinnedListDialog, renderPinnedList, openAppDialog, jumpToReplySource, pinnedMessageBar, openReportMessage,
    getFavoriteMedia, mediaFavoriteKey, favoriteItem, toggleMediaFavorite, startInlineMessageEdit, cancelInlineMessageEdit,
    deleteSelectedMessage, toggleHeaderMenu, openSummary, openGroup, closeSummary, groupDialog, closeReportMessage,
    createInvite, leaveGroup,
  });
  const handleAction = window.TaktMessengerActions({
    settingsCommands, conversationCommands, messageInput, handlePinterestAction, getCall: () => callState.currentCall, callDialog,
    openAppDialog, configureCallDialog, toggleCallTrack, closeFloatingMenus, startOutgoingCall, acceptIncomingCall,
    endCurrentCall, closeMediaViewer, navigateMediaViewer, viewerFavoriteItem, toggleMediaFavorite, downloadViewerMedia,
    toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
  });

  const { bindConversationGestures, isSwipeGeneratedPreviewClick, allowsMobileMessageTap } = window.TaktConversationGestures({
    app, messageArea, chatPanel, listPanel, mobileLayoutPreference, getActiveChatId,
    canReplyInChat: (chatId) => {
      const chat = session.serverState?.chats?.find((item) => Number(item.id) === Number(chatId));
      return !chat?.read_only && !chat?.feed_key;
    },
    replyToRow: (row) => {
      const message = messagesById.get(String(row?.dataset.messageId || ''));
      if (message) showReplyTarget(message);
    },
    releaseConversationEnd, pressMobileMessage, cancelPendingMobileMessageTap, closeActiveConversation, make, iconMarkup,
  });

  const { noteConversationClose, claimChatCardContextMenu } = window.TaktChatCardGestures({
    app, list, mobileLayoutPreference, openChatCardMenu, navigateToChat,
    openInboxSource: (card) => openInboxSource(card),
  });

  const { bindMessengerInteractions, openInboxSource } = window.TaktMessengerInteractions({
    app, getMenuMessage: () => ui.menuMessage, messagesById, mobileLayoutPreference,
    getSessionGeneration, getSourceResultsContext, getActiveChatId, showToast, tr,
    handleComposerAttachmentClick, forwardToChat, favoriteItemFromControl, toggleMediaFavorite,
    isSwipeGeneratedPreviewClick, safeInlineVideoUrl, playYoutubeCard, openMediaViewer, navigateToSource, closeSummary,
    toggleReaction, closeFloatingMenus, handleMessageTap, handleReportAction, handleInviteAction, updateMember, endSession,
    addPinterestToDraft, isPinterestActive, closePinterestSpace, switchView,
    setInboxFilter: (value) => { navigation.currentInboxFilter = value; renderInbox(); animateCollection(list); },
    closeSearch, navigateToChat, handleAction, setAuthMode, saveReminder, attachmentPopover, startRecording, dismissMobileKeyboard,
    fileInput, handleMediaPickerClick, addPerson, selectedReplyFragment, openMessageMenu, claimChatCardContextMenu,
    openChatCardMenu, themeChoices, mobileThemeChoices, messageColorChoices, launcherIconChoices, handleMediaPickerKey,
  });

  const { bindComposerInput, bindDocumentPaste } = window.TaktComposerInput({
    app, tr, messageInput, fileInput, compressUploadsInput, composerSizing, mobileLayoutPreference,
    getChatId: getActiveChatId, getUserId, getSessionGeneration, getReplyTarget: () => ui.replyTarget,
    readCompression, setCompression,
    syncHotsComposerPreview, syncComposerState, isApplyingComposerDraft, scheduleDraftSave, scheduleTyping, stopTyping,
    pasteClipboardFiles, handleNativeBack: () => handleNativeBack(), composerDraftAttachments, latestEditableOwnMessage,
    startInlineMessageEdit, sendMessage, stageComposerFiles, showToast, warmComposerImages, syncComposerAttachmentCount, topAppDialog,
  });

  const { handleNativeBack, bindNativeBack, bindDocumentKeys } = window.TaktMessengerKeyboard({
    attachmentPopover, mediaPicker, profilePopover, messageMenu, headerMenu, chatCardMenu, themeControl, messageInput, mediaViewer,
    authDialog, topAppDialog, closeMediaViewer, closeInlineVideoFullscreen, hidePopover, closeFloatingMenus, setThemePickerOpen,
    closeActiveConversation, getChatId: getActiveChatId, hasSession: () => Boolean(session.serverState), isMessageSearchShortcut,
    openSearch, messageSearchChatScope, navigateMediaViewer, toggleViewerVideoPlayback, focusComposer,
  });

  let restoringPush = false;
  const recoverBrowserPush = () => {
    if (restoringPush || !getUserId() || session.outboxSessionPaused || session.cachedStartupPending
        || document.documentElement.dataset.appShell === 'native' || window.Notification?.permission !== 'granted') return;
    const generation = getSessionGeneration();
    restoringPush = true;
    void runtime.data.runNotificationOperation(() => generation === getSessionGeneration() && runtime.data.syncPushSubscription(false))
      .catch(() => {}).finally(() => { restoringPush = false; });
  };
  const { bindClientLifecycle } = window.TaktClientLifecycle({
    app, session, navigation, realtime, presenceSurfaceActive, notePresenceActivity, heartbeatPresence, suspendPresence,
    suspendForegroundSync, resumeForegroundSync, stopInlinePlayback, persistDraft, focusComposer, schedulePoll,
    refreshOpenNotificationStatus, setNativeAppForeground: (value) => { ui.nativeAppForeground = value; },
    syncNativeVisibleConversation, stopTyping, nativeFcmBridge, navigateToChat, openPendingNotification, cancelConnectionProbe, checkConnection, flushOperationalMetrics, recoverBrowserPush,
    syncBrandVisibility: () => { syncBrandVisibility(); syncConnectionBrandAnimation(); }, syncVisibleChatCardStatuses, refreshHeaderStatus,
    outboxChannel, outboxTabId, restoreOutbox, openChat, scheduleOutboxFlush, hasCall: () => Boolean(callState.currentCall), cleanupCall,
    captureLocalComposer, releaseClientDatabases, resetConversationDatabase, resetOutboxDatabase, resetComposerStorage,
    captureConversationViewport, resumeStartupSession, restartRealtime, loadState, syncAppBadge, poll,
  });

  const start = () => {
    window.TaktPrivateReview?.mount?.({
      app, privacyDialog, openAppDialog, getUserId, getSessionGeneration,
      selection: () => [...messagesById.values()].filter(message => !message.deleted
        && String(message.chat_id) === String(getActiveChatId()) && typeof message.body === 'string'
        && message.body.trim() && !message.body.startsWith('__TAKT_'))
        .map(message => ({ name: String(message.sender || 'Участник'), text: message.body,
          time: Math.max(0, Math.floor(Date.parse(message.created_at) / 1000) || 0) })),
    });
    bindPinterestSpace();
    bindMessageShortcuts();
    bindFeedVisibility();
    bindMessengerInteractions();
    bindMessageLinks();
    bindAuthForm();
    bindMessageReport();
    bindGroupMembers();
    bindNotificationSettings();
    bindNewChatForm();
    bindMediaPicker();
    bindComposerInput();
    bindConversationGestures();
    window.addEventListener('resize', stabilizeConversationEnd, { passive: true });
    window.addEventListener('pageshow', stabilizeConversationEnd);
    bindHistoryScroll();
    bindDocumentPaste();
    document.addEventListener('pointerdown', unlockSounds, { once: true, capture: true });
    document.addEventListener('keydown', unlockSounds, { once: true, capture: true });
    authDialog.addEventListener('cancel', (event) => event.preventDefault());
    callDialog.addEventListener('cancel', (event) => { event.preventDefault(); void endCurrentCall(); });
    callDialog.addEventListener('change', (event) => {
      const select = event.target.closest('[data-call-device]');
      if (select) void switchCallDevice(select.dataset.callDevice, select.value);
    });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => { void refreshCallDevices(); });
    bindBackdropDismissal();
    bindNativeBack();
    bindCosmosBackground(app, syncConnectionBrandAnimation);
    bindUpdateEvents();
    bindMobileLayout();
    bindThemePicker();
    bindOutsideOverlayClicks([
      [attachmentPopover, '[data-attachment-popover], [data-action="attach"]', () => hidePopover(attachmentPopover)],
      [mediaPicker, '[data-media-picker], [data-action="emoji"], [data-action="media-picker"]', () => hidePopover(mediaPicker)],
      [profilePopover, '[data-profile-popover], [data-action="profile"]', () => hidePopover(profilePopover)],
      [messageMenu, '[data-message-menu], [data-action="message-menu"]', closeMessageMenu],
      [headerMenu, '[data-header-menu], [data-action="chat-menu"]', closeHeaderMenu],
      [chatCardMenu, '[data-chat-card-menu], [data-action="chat-card-menu"]', closeChatCardMenu],
      [themePicker, '[data-theme-control], [data-action="theme"]', () => setThemePickerOpen(false)],
    ]);
    bindDocumentKeys();
    if (packagedMac) window.addEventListener('keydown', (event) => {
      if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey
        || event.repeat || event.isComposing || event.key.toLowerCase() !== 'r') return;
      event.preventDefault();
      settingsCommands['reload-app']();
    }, true);
    bindClientLifecycle();
    bindSettingsNavigation();
    document.addEventListener('takt:custom-appearance', () => setTheme(currentTheme(), {animate: false, persist: false, sync: false}));
    setTheme(initialTheme, { animate: false, persist: false, sync: false });
    setMessageColor(initialMessageColor, { persist: false, sync: false });
    bindAppChrome();
    syncNativeUpdateUI();
    void ensureServiceWorker().catch(() => {});
    syncSoundControl();
    syncComposerState();
    setAuthMode('login');
    startSession();
    void checkForUpdate();
    schedulePoll();
    window.TaktSelectDialog();
  };

  return {
    noteConversationClose, allowsMobileMessageTap, start,
  };
};
})();
