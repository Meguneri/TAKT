(() => {
'use strict';

window.TaktMessengerData = (runtime) => {
  const {
    app, tr, getLocale, formatSize, make, iconMarkup, messageInput, messageArea, chatPanel, mobileLayoutPreference,
    getState, getActiveChatId, getRenderedChatId, getUserId, getSessionGeneration, deviceId, deviceLabel, session,
    ui, conversationCache, conversationDirty, replying, messagesById, conversationCacheLimit,
    conversationRenderStart, conversationWindows, clientRelease, notificationDevice, packagedDesktop, packagedMac, packagedAndroid,
    navigation, getView, callState, pinnedMessageIds, manuallyUnreadChats, list, wait, profilePopover,
    notificationsDialog, notificationStatus, notificationStatusTitle, notificationStatusCopy, notificationToggle,
    notificationTest, notificationSettingsForm, quietEnabled, quietHours, quietStart, quietEnd, notificationTimezone,
    chatNotificationSettings, chatNotificationTitle, chatNotificationMode, openAppDialog,
  } = runtime.context;
  const {
    showToast, openClientDatabase, waitForClientOperation, indexedRequest, requestJson, deliveryReceipts, retryAfterSeconds,
    canReachServer, playSound, getDevicePublicKey, recordOperationalMetric, uploadErrorDimension, outboxPreviewUrl,
    releaseOutboxPreview, prepareOutboxPreviewFrames, releaseObservedMedia, mediaAlbumLayout, captureSendMotion, localTiming, animateMessage, scrollConversationToEnd,
    normalizedImageFile, prepareVideoThumbnail, retainMessageMedia, hasHotsEmoji, stopTyping, openStandaloneMedia,
    compactMessagePreviewText, appendHotsText, quoteNeedsExpansion, compactMediaPreview, mediaDimensionCache,
    mediaDimensionCacheLimit, resetMediaCaches, nativeUpdateState, presenceSurfaceActive, cancelStartupJson,
    conversationCanMarkRead, messageSummaryText, animateBrandMessage, retryVisibleImages, checkConnection,
  } = runtime.shell;

  const {
    composerSizing, composerKey, composerDraftEventIsCurrent, preserveAcknowledgedDrafts,
    writeComposerJournal, captureLocalComposer, restoreComposerDrafts, invalidateComposerRestore, persistDraft, scheduleDraftSave,
    applyDraft, isApplyingComposerDraft, showComposerSaveError, composerDraftAttachments, composerAttachmentDrafts, localComposerDrafts,
    composerSendLocks, messageTextLimit, messageTextLength, syncComposerState, focusComposer,
    dismissMobileKeyboard, syncHotsComposerPreview, sendMessage, uploadAttachment, releaseComposerAttachment, renderComposerAttachments,
    stageComposerFiles, warmComposerImages, syncComposerAttachmentCount, handleComposerAttachmentClick, pasteClipboardFiles,
    compressUploadsInput, readCompression, setCompression, openComposerDatabase, resetComposerStorage, waitForComposerWrites,
    pendingSendsByChat, optimisticMessagesByChat, failedSendsByChat, outboxOperationsByChat, activeUploadRequests, outboxChannel, outboxTabId,
    openOutboxDatabase, resetOutboxDatabase, withReactionState, applyOutboxOperations, requestOutboxJson,
    scheduleOutboxFlush, restoreOutbox, enqueueOutboxItem, enqueueOutboxOperation, retryOutboxItem, cancelOutboxItem, discardOutboxItem,
  } = window.TaktMessageDelivery({
    app, tr, getLocale, formatSize, make, iconMarkup, showToast, messageInput, messageArea, chatPanel, mobileLayoutPreference,
    getState, getActiveChatId, getRenderedChatId, getUserId, getSessionGeneration, deviceId, deviceLabel,
    startupCache: runtime.shell.startupCache,
    isPaused: () => session.outboxSessionPaused || Boolean(session.restoredOwnerPending), isLocalReady: () => session.cachedStartupLocalReady,
    getReplyTarget: () => ui.replyTarget, getRecordingEpoch: () => ui.recordingOwnerEpoch, conversationCache, conversationDirty,
    openClientDatabase, waitForClientOperation, indexedRequest, requestJson, retryAfterSeconds, canReachServer,
    getUploadCredentials: () => ({ csrfToken: session.csrfToken, devicePublicKey: getDevicePublicKey() }),
    recordOperationalMetric, uploadErrorDimension, outboxPreviewUrl, releaseOutboxPreview, prepareOutboxPreviewFrames,
    releaseObservedMedia, mediaAlbumLayout, captureSendMotion, localTiming, animateMessage, scrollConversationToEnd, normalizedImageFile, prepareVideoThumbnail,
    messageSignature: (...args) => runtime.conversations.messageSignature(...args), isMessageGroupStartAfterRow: (...args) => runtime.conversations.isMessageGroupStartAfterRow(...args),
    syncMessageRowState: (...args) => runtime.conversations.syncMessageRowState(...args), messageRow: (...args) => runtime.conversations.messageRow(...args),
    appendConversationDateDivider: (...args) => runtime.conversations.appendConversationDateDivider(...args),
    retainMessageMedia: (...args) => retainMessageMedia(...args), compareMessagesChronologically: (...args) => runtime.conversations.compareMessagesChronologically(...args),
    rememberConversation: (...args) => runtime.conversations.rememberConversation(...args), renderMessages: (...args) => runtime.conversations.renderMessages(...args),
    removeConversationMessage: (...args) => removeConversationMessage(...args),
    discardConversationView: (...args) => runtime.conversations.discardConversationView(...args),
    loadState: (render) => runtime.account.loadState(render), openChat: (...args) => runtime.conversations.openChat(...args), getCommittedCursor: () => runtime.account.getCommittedEventCursor(),
    hasHotsEmoji: (value) => hasHotsEmoji(value), messageBodyElement: (body) => runtime.conversations.messageBodyElement(body),
    showReplyTarget: (...args) => showReplyTarget(...args), clearReply: () => clearReply(), stopTyping,
    closeFloatingMenus: () => runtime.dialogs.closeFloatingMenus(), openStandaloneMedia: (...args) => openStandaloneMedia(...args),
  });

  const { clearReply, showReplyTarget, replyFromInbox, replyFromRow, jumpToQuotedMessage, toggleReplyPreview, replyFromMenu } =
    window.TaktComposerReply({
      getState, getChatId: getActiveChatId, getMenuMessage: () => ui.menuMessage,
      getSessionGeneration, setReplyTarget: (message) => { ui.replyTarget = message; },
      replying, messageInput, tr, selectedReplyFragment: (message) => runtime.dialogs.selectedReplyFragment(message),
      compactMessagePreviewText, appendHotsText: (...args) => appendHotsText(...args), quoteNeedsExpansion, compactMediaPreview,
      syncComposerState, scheduleDraftSave: () => scheduleDraftSave(), messagesById,
      navigateToChat: (chatId) => runtime.conversations.navigateToChat(chatId), jumpToReplySource: (...args) => runtime.conversations.jumpToReplySource(...args),
      takeMenuReplySelection: () => runtime.dialogs.takeMenuReplySelection(), closeFloatingMenus: () => runtime.dialogs.closeFloatingMenus(), showToast,
    });

  const { openConversationDatabase, persistConversationSnapshot, persistMediaDimensions, deletePersistedMediaDimensions,
    hydrateConversationCache, isConversationCacheOwner, resetConversationCacheOwner, resetConversationDatabase } = window.TaktConversationStorage({
    getState, openClientDatabase, indexedRequest,
    conversationCache, conversationDirty, conversationCacheLimit, mediaDimensionCache, mediaDimensionCacheLimit,
    resetMediaAndViews() {
      resetMediaCaches();
      runtime.conversations.clearConversationViewCache();
      conversationCache.clear();
      conversationRenderStart.clear();
      conversationWindows.clear();
      conversationDirty.clear();
    },
  });

  const {
    waitForNotification, requestNotificationJson, ensureServiceWorker, pushSupported,
    nativeNotificationInvoke, nativeNotificationsSupported, nativeFcmBridge, nativeFcmSupported, nativeFcmCanPost,
    storedNativeFcmToken, setStoredNativeFcmToken, nativeNotificationsOptedOut, nativeNotificationPromptNeeded,
    nativeNotificationPermission, pushKeyMatches, currentPushSubscription, syncPushSubscription, disablePushSubscription,
  } = window.TaktPushRegistration({
    clientRelease, requestJson, tr, nativeUpdateState, getUserId,
    getSessionEpoch: getSessionGeneration, getDeviceId: () => deviceId,
    setPushEnabled: (enabled) => { notificationDevice.enabled = enabled; },
    setDeviceChannel: (channel) => { notificationDevice.channel = channel; },
  });

  const {
    desktopNativeSoundSupported, playNativeNotificationSound,
    showNativeNotification, requireNotificationTestDelivery,
  } = window.TaktNativeNotifications({
    packagedDesktop, packagedMac, getSoundsEnabled: () => ui.soundsEnabled,
    nativeNotificationInvoke, nativeNotificationsSupported, nativeFcmSupported, nativeUpdateState,
    nativeNotificationsOptedOut, nativeNotificationPermission, waitForNotification, showToast, playSound, tr,
  });

  const quietInForeground = window.TaktForegroundAlerts({
    app, packagedDesktop, packagedMac, packagedAndroid, nativeFcmBridge, tr, showToast,
  });

  const {
    realtime, remoteTypingByChat, syncAppBadge, syncTabNotification, syncNativeVisibleConversation, syncFeedNotificationControl,
    chatMessageNotificationAllowed, applyChatNotificationMode, preserveAcknowledgedNotificationModes, flushDeferredChatNotifications,
    acknowledgeConversationRead, confirmReadWhileComposing, preserveAcknowledgedReads, resetReadActivity, forgetAcknowledgedRead,
    removeConversationMessage, scheduleRealtimeRefresh, startRealtime, restartRealtime, reconcileConversationAccess,
    poll, schedulePoll, suspendForegroundSync, resumeForegroundSync,
  } = window.TaktRealtimeSync({
    app, tr, session, navigation, packagedDesktop, packagedMac, quietInForeground, getState, getActiveChatId, getRenderedChatId,
    getSessionGeneration, getView, getCall: () => callState.currentCall, getPinnedMessages: () => ui.activePinnedMessages,
    isPinterestActive: () => runtime.dialogs.isPinterestActive(), presenceSurfaceActive, nativeFcmBridge, mobileLayoutPreference,
    conversationCache, conversationDirty, messagesById, pinnedMessageIds, manuallyUnreadChats, messageArea, list,
    localComposerDrafts, composerSendLocks, pendingSendsByChat, composerKey, composerDraftEventIsCurrent, applyDraft,
    requestJson, deliveryReceipts, waitForClientOperation, wait: (delay) => wait(delay), recordOperationalMetric, cancelStartupJson,
    syncGroupPolicy: (...args) => runtime.dialogs?.syncGroupPolicy?.(...args),
    suspendConversationWarm: () => runtime.conversations.suspendConversationWarm(),
    discardAccess(id) {
      runtime.dialogs?.revokeSearchAccess?.(id);
      conversationWindows.delete(id);
      conversationRenderStart.delete(id);
      for (const message of optimisticMessagesByChat.get(id)?.values() || []) {
        activeUploadRequests.get(message.client_id)?.abort();
        releaseOutboxPreview(message.client_id);
      }
      for (const message of failedSendsByChat.get(id) || []) releaseOutboxPreview(message.client_id);
      optimisticMessagesByChat.delete(id);
      failedSendsByChat.delete(id);
      outboxOperationsByChat.delete(id);
      if (id === Number(getActiveChatId())) clearReply();
    },
    getCommittedEventCursor: () => runtime.account.getCommittedEventCursor(), getStateRequestSequence: () => runtime.account.getStateRequestSequence(),
    closeReadInboxItems: (...args) => runtime.conversations.closeReadInboxItems(...args), syncActiveConversationCard: (...args) => runtime.conversations.syncActiveConversationCard(...args),
    markInlineMessageDraftDeleted: (...args) => runtime.dialogs.markInlineMessageDraftDeleted(...args),
    restoreInlineMessageDraft: (...args) => runtime.dialogs.restoreInlineMessageDraft(...args),
    discardConversationView: (...args) => runtime.conversations.discardConversationView(...args),
    syncMessageRowState: (...args) => runtime.conversations.syncMessageRowState(...args), syncPinnedMessages: (...args) => runtime.conversations.syncPinnedMessages(...args),
    rememberConversation: (...args) => runtime.conversations.rememberConversation(...args), renderMessages: (...args) => runtime.conversations.renderMessages(...args),
    mergeLatestChatSummary: (...args) => runtime.conversations.mergeLatestChatSummary(...args), releaseObservedMedia, persistConversationSnapshot,
    openChat: (...args) => runtime.conversations.openChat(...args), loadState: (...args) => runtime.account.loadState(...args), resumeStartupSession: () => runtime.account.resumeStartupSession(),
    invalidatePeerProfilePages: (chatId) => runtime.dialogs.invalidatePeerProfilePages(chatId), refreshHeaderStatus: () => runtime.conversations.refreshHeaderStatus(),
    syncChatCardStatus: (chatId) => runtime.conversations.syncChatCardStatus(chatId), scheduleTypingExpiry: () => runtime.conversations.scheduleTypingExpiry(),
    conversationCanMarkRead, nativeNotificationsSupported, nativeFcmSupported, messageSummaryText, showNativeNotification,
    desktopNativeSoundSupported, playNativeNotificationSound, playSound, animateBrandMessage, pollCallSignals: () => runtime.dialogs.pollCallSignals(),
    retryVisibleImages, scheduleOutboxFlush, checkConnection,
  });

  const { runNotificationOperation, toggleDeviceNotifications, testDeviceNotification,
    loadNotificationPreferences, openNotificationSettings, refreshOpenNotificationStatus, bindNotificationSettings } =
    window.TaktNotificationPreferences({
      app, tr, getChatId: getActiveChatId, getSessionGeneration, notificationDevice, profilePopover, notificationsDialog, notificationStatus, notificationStatusTitle,
      notificationStatusCopy, notificationToggle, notificationTest, notificationSettingsForm, quietEnabled, quietHours, quietStart, quietEnd,
      notificationTimezone, chatNotificationSettings, chatNotificationTitle, chatNotificationMode, openAppDialog, showToast,
      requestNotificationJson, nativeNotificationsSupported, nativeFcmSupported, nativeFcmCanPost, nativeNotificationPermission,
      storedNativeFcmToken, nativeNotificationsOptedOut, pushSupported, currentPushSubscription, pushKeyMatches,
      disablePushSubscription, syncPushSubscription, requireNotificationTestDelivery, showNativeNotification, applyChatNotificationMode,
    });

  return {
    syncTabNotification, dismissMobileKeyboard, syncNativeVisibleConversation, confirmReadWhileComposing, reconcileConversationAccess,
    persistMediaDimensions, deletePersistedMediaDimensions, enqueueOutboxItem, scheduleOutboxFlush, poll,
    restartRealtime, remoteTypingByChat, syncAppBadge, syncFeedNotificationControl, applyOutboxOperations,
    optimisticMessagesByChat, failedSendsByChat, persistConversationSnapshot, clearReply, renderComposerAttachments,
    syncComposerState, persistDraft, applyDraft, focusComposer, acknowledgeConversationRead, scheduleRealtimeRefresh,
    messageTextLimit, messageTextLength, scheduleDraftSave, uploadAttachment, showReplyTarget, withReactionState,
    enqueueOutboxOperation, removeConversationMessage, realtime, composerSizing, resetConversationCacheOwner,
    writeComposerJournal, restoreOutbox, restoreComposerDrafts, hydrateConversationCache, startRealtime,
    nativeNotificationsSupported, nativeFcmSupported, nativeNotificationPromptNeeded, syncPushSubscription,
    runNotificationOperation, showComposerSaveError, nativeFcmBridge, resetReadActivity, outboxOperationsByChat,
    pendingSendsByChat, preserveAcknowledgedReads, preserveAcknowledgedDrafts, preserveAcknowledgedNotificationModes,
    flushDeferredChatNotifications, composerSendLocks, composerKey, localComposerDrafts,
    chatMessageNotificationAllowed, isConversationCacheOwner, waitForComposerWrites, openConversationDatabase,
    openOutboxDatabase, openComposerDatabase, activeUploadRequests, invalidateComposerRestore,
    setStoredNativeFcmToken, requestOutboxJson, composerAttachmentDrafts, releaseComposerAttachment,
    openNotificationSettings, refreshOpenNotificationStatus, loadNotificationPreferences, toggleDeviceNotifications,
    testDeviceNotification, sendMessage, replyFromInbox, replyFromRow, jumpToQuotedMessage, toggleReplyPreview,
    retryOutboxItem, cancelOutboxItem, discardOutboxItem, forgetAcknowledgedRead, replyFromMenu,
    handleComposerAttachmentClick, bindNotificationSettings, compressUploadsInput, readCompression, setCompression,
    syncHotsComposerPreview, isApplyingComposerDraft, pasteClipboardFiles, composerDraftAttachments,
    stageComposerFiles, warmComposerImages, syncComposerAttachmentCount, suspendForegroundSync, resumeForegroundSync,
    schedulePoll, outboxChannel, outboxTabId, captureLocalComposer, resetConversationDatabase, resetOutboxDatabase,
    resetComposerStorage, ensureServiceWorker,
  };
};
})();
