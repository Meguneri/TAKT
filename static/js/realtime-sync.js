(() => {
'use strict';

// Recovery invalidates server-owned snapshots only. Optimistic messages,
// the persistent outbox and unsaved composer drafts keep their own lifetime.
window.TaktRealtimeRecovery = ({
  app, navigation, getActiveChatId, getRenderedChatId, getSessionGeneration, getState,
  conversationCache, conversationDirty, remoteTypingByChat, discardConversationView, suspendConversationWarm, messagesById,
  invalidatePeerProfilePages, syncGroupPolicy, loadState, openChat, clearRestrictedHistory, scheduleRealtimeRefresh, discardAccess,
}) => {
  let recoveryAnchor;
  const rememberAnchor = (chatId, generation, user) => {
    // A draft flush or poll may receive the new replay floor before the
    // long poll returns. Keep one id, never the expired history itself.
    if (recoveryAnchor?.user === user && recoveryAnchor.generation === generation
        && recoveryAnchor.chatId === chatId && recoveryAnchor.oldest) return recoveryAnchor;
    const confirmed = message => !message.provisional && Number.isSafeInteger(message.id) && message.id > 0;
    const oldest = conversationCache.get(chatId)?.messages?.find(confirmed)?.id
      || (chatId === Number(getRenderedChatId()) && messagesById && [...messagesById.values()].find(confirmed)?.id);
    recoveryAnchor = { user, generation, chatId, oldest };
    return recoveryAnchor;
  };
  const invalidate = id => {
    conversationCache.delete(id);
    conversationDirty.add(id);
    remoteTypingByChat.delete(id);
    discardConversationView(id);
    invalidatePeerProfilePages(id);
  };
  const revokeConversationAccess = id => {
    if (recoveryAnchor?.chatId === id) recoveryAnchor = null;
    suspendConversationWarm();
    invalidate(id);
    discardAccess?.(id);
    if (id === Number(getRenderedChatId()) || id === Number(getActiveChatId())) {
      ++navigation.chatRequestToken;
      ++navigation.historyNavigationEpoch;
      clearRestrictedHistory();
    }
  };
  const reconcileConversationAccess = (previous, next) => {
    if (!previous?.chats || previous.current_user?.id !== next.current_user?.id) return;
    const allowed = new Map(next.chats.map(chat => [Number(chat.id), chat]));
    let suspended = false;
    for (const old of previous.chats) {
      const id = Number(old.id);
      const chat = allowed.get(id);
      const changed = !chat || Number(old.history_after || 0) !== Number(chat.history_after || 0)
        || Number(old.events_after || 0) !== Number(chat.events_after || 0);
      if (changed) {
        revokeConversationAccess(id);
        if (old.kind === 'group') syncGroupPolicy?.(id, 'access-revoked');
        if (chat && id === Number(getActiveChatId())) scheduleRealtimeRefresh(true, false);
        continue;
      }
      // Startup display state has no authoritative cursor. Use the disk
      // snapshot's own boundary to avoid discarding a fresh offline window.
      const cached = conversationCache.get(id);
      if (!cached || Number(cached.snapshotCursor ?? previous.event_cursor ?? 0) >= Number(next.replay_floor || 0)) continue;
      if (id === Number(getActiveChatId())) rememberAnchor(id, getSessionGeneration(), next.current_user.id);
      if (!suspended) { suspendConversationWarm(); suspended = true; }
      invalidate(id);
    }
  };
  const replaceHistory = async (floor, current, generation, user) => {
    const previous = Number(getActiveChatId());
    // Failed history requests have already invalidated the old cache. Keep
    // only its scroll anchor across retries for this session and conversation.
    const anchor = rememberAnchor(previous, generation, user);
    const state = await loadState(true);
    if (!current()) return;
    const cursor = Number(state?.event_cursor);
    if (state?.current_user?.id !== user || !Number.isSafeInteger(cursor) || cursor < floor
        || !Array.isArray(state.chats)) throw new Error('Incomplete realtime snapshot');
    if (navigation.chatNavigationToken) throw new Error('Conversation navigation in progress');
    suspendConversationWarm();
    ++navigation.historyNavigationEpoch;
    for (const id of conversationCache.keys()) invalidate(id);
    remoteTypingByChat.clear();
    const activeId = Number(getActiveChatId());
    const active = state.chats.find(chat => Number(chat.id) === activeId);
    if (active) {
      if (active.kind === 'group') syncGroupPolicy?.(activeId, 'resync');
      const result = await openChat(activeId, true, app.classList.contains('chat-open'), false, 0,
        { current, oldest: previous === activeId && recoveryAnchor === anchor ? anchor.oldest : 0,
          unread: Number(active.unread_count || 0) });
      if (!current()) return;
      if (Number(getActiveChatId()) === activeId && Number(result?.chat?.id) !== activeId) {
        throw new Error('Conversation was not recovered');
      }
    }
    // Do not jump to the newest cursor from any concurrent state request.
    // Messages committed while history was loading still have to be processed.
    if (recoveryAnchor === anchor) recoveryAnchor = null;
    return cursor;
  };
  const recoverRealtime = async (floor, running) => {
    const generation = getSessionGeneration();
    const user = getState()?.current_user?.id;
    const current = () => running() && getSessionGeneration() === generation && getState()?.current_user?.id === user;
    // A poll or draft write may finish mid-recovery. Its normal read=1
    // refresh must not pre-acknowledge the missing range or cancel paging.
    navigation.recoveringHistory = current;
    try { return await replaceHistory(floor, current, generation, user); }
    finally {
      if (navigation.recoveringHistory === current) navigation.recoveringHistory = null;
    }
  };
  return { recoverRealtime, reconcileConversationAccess, revokeConversationAccess };
};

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
  retryVisibleImages, scheduleOutboxFlush, checkConnection, deliveryReceipts, syncGroupPolicy, suspendConversationWarm, discardAccess,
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
    pollCallSignals, applyRealtimeMessagePreview, syncGroupPolicy, revokeConversationAccess: id => revokeConversationAccess(id),
  });

  const { recoverRealtime, reconcileConversationAccess, revokeConversationAccess } = window.TaktRealtimeRecovery({
    app, navigation, getActiveChatId, getRenderedChatId, getSessionGeneration, getState,
    conversationCache, conversationDirty, remoteTypingByChat, discardConversationView, suspendConversationWarm, messagesById,
    invalidatePeerProfilePages, syncGroupPolicy, loadState, openChat, scheduleRealtimeRefresh,
    discardAccess(id) {
      discardAccess?.(id);
      for (const [key, item] of deferredChatNotifications) {
        if (Number(item.event?.chat_id) === id) deferredChatNotifications.delete(key);
      }
      if (Number(realtime.catchupNotification?.chat_id) === id) realtime.catchupNotification = null;
    },
    clearRestrictedHistory() {
      releaseObservedMedia(messageArea);
      messagesById.clear();
      messageArea.replaceChildren();
      syncPinnedMessages([]);
    },
  });

  const { startRealtime, restartRealtime, flushCatchupNotification } = window.TaktRealtimeTransport({
    deliveryReceipts, recoverRealtime,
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
    removeConversationMessage, scheduleRealtimeRefresh, startRealtime, restartRealtime, reconcileConversationAccess,
    poll, schedulePoll, suspendForegroundSync, resumeForegroundSync,
  };
};
})();
