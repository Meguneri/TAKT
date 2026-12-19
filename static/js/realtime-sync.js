(() => {
'use strict';

window.TaktRealtimeSync = ({
  app, tr, session, navigation, packagedDesktop, packagedMac, quietInForeground, getState, getActiveChatId, getRenderedChatId,
  getSessionGeneration, getView, getCall, getPinnedMessages, isPinterestActive, presenceSurfaceActive, nativeFcmBridge, mobileLayoutPreference,
  conversationCache, conversationDirty, messagesById, pinnedMessageIds, manuallyUnreadChats, messageArea, list,
  localComposerDrafts, composerSendLocks, pendingSendsByChat, composerKey, composerDraftEventIsCurrent, applyDraft,
  requestJson, waitForClientOperation, wait, recordOperationalMetric, cancelStartupJson, getCommittedEventCursor, getStateRequestSequence,
  closeReadInboxItems, syncActiveConversationCard, markInlineMessageDraftDeleted, restoreInlineMessageDraft, discardConversationView,
  syncMessageRowState, syncPinnedMessages, rememberConversation, renderMessages, mergeLatestChatSummary, releaseObservedMedia, persistConversationSnapshot,
  openChat, loadState, resumeStartupSession, invalidatePeerProfilePages, refreshHeaderStatus, syncChatCardStatus, scheduleTypingExpiry,
  conversationCanMarkRead, nativeNotificationsSupported, nativeFcmSupported, messageSummaryText, showNativeNotification,
  desktopNativeSoundSupported, playNativeNotificationSound, playSound, animateBrandMessage, pollCallSignals,
  retryVisibleImages, scheduleOutboxFlush, checkConnection,
}) => {
  const realtime = {
    realtimeCursor: 0,
    realtimeAbort: null,
    realtimeRunning: false,
    realtimeConnected: false,
    realtimeRetryMs: 500,
    realtimeEverConnected: false,
    realtimeReconnectPending: false,
    catchupNotification: null,
    catchupNotificationTimer: 0,
    realtimeCatchingUp: false,
  };
  const remoteTypingByChat = new Map();

  const { syncAppBadge, syncTabNotification, setLatestTabSender, syncNativeVisibleConversation, clearNativeReadNotifications } =
    window.TaktNotificationIndicators({
      app, tr, nativeFcmBridge, mobileLayoutPreference, presenceSurfaceActive,
      getState, getChatId: getActiveChatId,
    });

  const { syncFeedNotificationControl, chatMessageNotificationAllowed, notificationModeKey, notificationModeCursors,
    deferredChatNotifications, applyChatNotificationMode, preserveAcknowledgedNotificationModes,
    flushDeferredChatNotifications } = window.TaktChatNotifications({
    app, tr, getState, getChatId: getActiveChatId, getSessionGeneration,
    getCommittedEventCursor, conversationCache, realtime, syncAppBadge, syncTabNotification,
    handleRealtimeEvents: (...args) => handleRealtimeEvents(...args), flushCatchupNotification: () => flushCatchupNotification(),
  });
  const { acknowledgeConversationRead, confirmReadWhileComposing, preserveAcknowledgedReads,
    resetReadActivity, forgetAcknowledgedRead } = window.TaktReadActivity({
    getState, getChatId: getActiveChatId, getRenderedChatId,
    getStateRequestSequence, conversationCanMarkRead, manuallyUnreadChats,
    messagesById, list, requestJson, closeReadInboxItems, syncActiveConversationCard,
    syncAppBadge, syncTabNotification, clearNativeReadNotifications,
  });

  const { applyRealtimeReceipt, removeConversationMessage } = window.TaktRealtimeMessages({
    messageArea, messagesById, conversationCache, pinnedMessageIds, syncMessageRowState,
    releaseObservedMedia, syncPinnedMessages, renderMessages,
    rememberConversation,
    getState, getChatId: getActiveChatId, getPinnedMessages,
    markInlineMessageDraftDeleted,
    restoreInlineMessageDraft,
    discardConversationView,
  });

  const { scheduleRealtimeRefresh } = window.TaktRealtimeRefresh({
    app, getChatId: getActiveChatId, isNavigating: () => Boolean(navigation.chatNavigationToken),
    openChat, loadState,
  });

  const applyRealtimeMessagePreview = window.TaktRealtimeMessagePreview({
    getState, getChatId: getActiveChatId, getRenderedChatId,
    conversationCache, mergeLatestChatSummary, rememberConversation, renderMessages,
  });
  const playIncomingRealtimeSound = window.TaktIncomingMessageSound({ desktopNativeSoundSupported, playNativeNotificationSound, playSound });
  const handleRealtimeEvents = window.TaktRealtimeEventRouter({
    app, packagedDesktop, packagedMac, quietInForeground, getState, getChatId: getActiveChatId,
    getRenderedChatId, getView, isPinterestActive,
    getPinnedMessages, getCommittedEventCursor,
    getCall, setLatestTabSender,
    conversationCache, conversationDirty, messagesById, pinnedMessageIds, remoteTypingByChat, deferredChatNotifications,
    notificationModeCursors, localComposerDrafts, composerSendLocks, notificationModeKey, applyChatNotificationMode,
    presenceSurfaceActive, chatMessageNotificationAllowed, invalidatePeerProfilePages,
    refreshHeaderStatus, syncChatCardStatus, scheduleTypingExpiry, acknowledgeConversationRead,
    composerDraftEventIsCurrent, composerKey,
    applyDraft, removeConversationMessage, syncPinnedMessages, applyRealtimeReceipt,
    persistConversationSnapshot, renderMessages, conversationCanMarkRead, confirmReadWhileComposing, scheduleRealtimeRefresh,
    nativeNotificationsSupported, nativeFcmSupported, messageSummaryText, showNativeNotification, playSound,
    playIncomingRealtimeSound, animateBrandMessage,
    pollCallSignals, applyRealtimeMessagePreview,
  });

  const { startRealtime, restartRealtime, flushCatchupNotification } = window.TaktRealtimeTransport({
    realtime, packagedDesktop, packagedMac, requestJson, waitForClientOperation, wait, handleRealtimeEvents,
    recordOperationalMetric, getState, isStartupPending: () => session.cachedStartupPending,
    schedulePoll: () => schedulePoll(), poll: () => poll(),
  });

  const { poll, schedulePoll, suspendForegroundSync, resumeForegroundSync } = window.TaktClientRefresh({
    session, navigation, realtime, app, messageArea, tr, conversationCache, pendingSendsByChat, loadState, openChat, resumeStartupSession,
    cancelStartupJson, presenceSurfaceActive, retryVisibleImages, restartRealtime, scheduleOutboxFlush, scheduleRealtimeRefresh, checkConnection,
  });

  return {
    realtime, remoteTypingByChat, syncAppBadge, syncTabNotification, syncNativeVisibleConversation, syncFeedNotificationControl,
    chatMessageNotificationAllowed, applyChatNotificationMode, preserveAcknowledgedNotificationModes, flushDeferredChatNotifications,
    acknowledgeConversationRead, confirmReadWhileComposing, preserveAcknowledgedReads, resetReadActivity, forgetAcknowledgedRead,
    removeConversationMessage, scheduleRealtimeRefresh, startRealtime, restartRealtime,
    poll, schedulePoll, suspendForegroundSync, resumeForegroundSync,
  };
};
})();
