(() => {
'use strict';

window.TaktClientState = ({
  session, navigation, realtime, getView, getLocale, getInboxFilter, getCall, hasBackgroundPush, invalidateRecordingOwner,
  resetSharedContext, cancelVoiceRecording, resetReadActivity, chatPanel, remoteTypingByChat, typingIndicatorLabel,
  persistDraft, invalidateComposerRestore, lockUnexpectedAccount,
  requestStartupJson, clearConversationViewCache, conversationCache, resetConversationCacheOwner, resetDownloadStatus, optimisticMessagesByChat,
  outboxOperationsByChat, pendingSendsByChat, renderNoActiveChat, preserveAcknowledgedReads, conversationCanMarkRead,
  manuallyUnreadChats, messageArea, preserveAcknowledgedDrafts, preserveAcknowledgedNotificationModes, closeDisputeAnalysis,
  startupCache, flushDeferredChatNotifications, confirmReadWhileComposing, composerSendLocks, composerKey, localComposerDrafts,
  messageInput, applyDraft, syncAppearanceFromState, syncAttentionIndicator, syncAppBadge, syncTabNotification,
  chatMessageNotificationAllowed, messageSummaryText, appIconUrl, tr, switchView, syncCurrentUserUI, checkNativeAppUpdate,
  settingsDialog, reconcileConversationAccess, readConversationViewport, showIncomingCall, refreshHeaderStatus, isConversationCacheOwner, scheduleConversationWarm,
}) => {
  const captureCurrentList = (state, view = getView()) => {
    if (!state) return null;
    const data = view === 'inbox'
      ? state.inbox
      : view === 'calls'
        ? state.calls
        : view === 'spaces'
          ? state.chats.filter((chat) => chat.kind === 'group' && !chat.feed_key)
          : view === 'feeds'
            ? [state.feeds || [], state.chats.filter((chat) => chat.feed_key)]
          : state.chats;
    return [view, getInboxFilter(), getLocale(), data];
  };

  // State contains plain JSON data. Stop at the first visual-list change
  // without serializing two complete snapshots on the UI thread.
  const sameListData = (previous, next) => {
    if (previous === next) return true;
    if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object') return false;
    if (Array.isArray(previous)) {
      if (!Array.isArray(next) || previous.length !== next.length) return false;
      return previous.every((value, index) => sameListData(value, next[index]));
    }
    if (Array.isArray(next)) return false;
    const keys = Object.keys(previous);
    return keys.length === Object.keys(next).length
      && keys.every(key => Object.prototype.hasOwnProperty.call(next, key) && sameListData(previous[key], next[key]));
  };

  let stateRequestSequence = 0;
  let stateCommittedSequence = 0;
  let stateCommittedEventCursor = 0;
  const beginStateRequest = () => ++stateRequestSequence;
  const invalidateStateRequests = () => { stateCommittedSequence = beginStateRequest(); };
  let lastKnownInboxIds = new Set();
  let accountReset = false;
  const clearAccountDialogs = () => {
    globalThis.TaktPrivateReview?.lock?.();
    resetSharedContext();
  };
  const resetStateSynchronization = () => {
    accountReset = true;
    session.restoredOwnerPending = false;
    ++session.startupViewGeneration;
    invalidateRecordingOwner();
    clearAccountDialogs();
    window.TaktFirebasePush?.clearRegistration?.();
    cancelVoiceRecording();
    invalidateStateRequests();
    window.clearTimeout(realtime.catchupNotificationTimer);
    realtime.catchupNotificationTimer = 0;
    realtime.catchupNotification = null;
    realtime.realtimeCursor = 0;
    stateCommittedEventCursor = 0;
    remoteTypingByChat.clear();
    chatPanel.classList.remove('is-peer-composing');
    resetReadActivity();
    lastKnownInboxIds.clear();
    typingIndicatorLabel.textContent = '';
  };
  const stateSnapshotCanCommit = (requestSequence, eventCursor) => {
    if (requestSequence < stateCommittedSequence) return false;
    if (session.serverState && Number(eventCursor || 0) < Math.max(realtime.realtimeCursor, stateCommittedEventCursor)) return false;
    stateCommittedSequence = requestSequence;
    stateCommittedEventCursor = Math.max(stateCommittedEventCursor, Number(eventCursor || 0));
    return true;
  };

  const loadState = async (renderCurrent = true) => {
    const requestSequence = beginStateRequest();
    const nextState = await requestStartupJson('/api/state');
    const nextEventCursor = Number(nextState.event_cursor || 0);
    if (requestSequence < stateCommittedSequence) return session.serverState;
    const priorOwner = Number(session.serverState?.current_user?.id);
    const changedOwner = priorOwner && priorOwner !== Number(nextState.current_user?.id);
    // A cookie can change in another tab before its storage event arrives. A
    // different account's cursor is not comparable to this session's cursor.
    const unexpected = changedOwner && !session.cachedStartupPending && !accountReset;
    if (!unexpected && !stateSnapshotCanCommit(requestSequence, nextEventCursor)) return session.serverState;
    if (changedOwner) {
      session.outboxSessionPaused = true;
      if (navigation.activeChatId && Number(navigation.renderedChatId) === Number(navigation.activeChatId)) {
        void persistDraft(navigation.activeChatId, {localOnly:true}).catch(() => {});
      }
      invalidateComposerRestore(true);
      if (unexpected) {
        realtime.realtimeRunning = false;
        realtime.realtimeAbort?.abort();
        resetStateSynchronization();
      } else if (!accountReset) clearAccountDialogs();
      resetDownloadStatus?.();
      chatPanel.finishClose?.();
      ++navigation.chatRequestToken; navigation.activeChatId = null; navigation.renderedChatId = null; navigation.pendingConversationViewport = null;
      clearConversationViewCache(); conversationCache.clear(); resetConversationCacheOwner();
      optimisticMessagesByChat.clear(); outboxOperationsByChat.clear(); pendingSendsByChat.clear();
      renderNoActiveChat();
      if (unexpected) {
        lockUnexpectedAccount();
        session.serverState = null;
        session.csrfToken = '';
        throw new DOMException('Account changed', 'AbortError');
      }
    }
    accountReset = false;
    if (session.cachedStartupPending) {
      session.cachedStartupPending = false;
      ++session.startupViewGeneration;
    }
    const previousList = renderCurrent ? captureCurrentList(session.serverState) : null;
    // A snapshot can arrive ahead of the event stream. It must not acknowledge
    // unseen messages, receipts or calls while that stream is running/retrying.
    if (!realtime.realtimeRunning) realtime.realtimeCursor = Math.max(realtime.realtimeCursor, nextEventCursor);
    preserveAcknowledgedReads(nextState, requestSequence);
    const activeChatIsVisible = conversationCanMarkRead(navigation.activeChatId);
    let acknowledgeVisibleChat = 0;
    if (activeChatIsVisible && !manuallyUnreadChats.has(Number(navigation.activeChatId))) {
      const visibleChat = nextState.chats.find((chat) => chat.id === navigation.activeChatId);
      if (visibleChat && Number(visibleChat.unread_count || 0) > 0
          && Number(visibleChat.last_sender_id) !== Number(nextState.current_user?.id)
          && messageArea.querySelector(`[data-message-id="${Number(visibleChat.last_message_id)}"]`)) {
        visibleChat.unread_count = 0;
        acknowledgeVisibleChat = Number(navigation.activeChatId);
      }
    }
    preserveAcknowledgedDrafts(nextState);
    preserveAcknowledgedNotificationModes(nextState);
    const listChanged = renderCurrent && (changedOwner || !sameListData(previousList, captureCurrentList(nextState)));
    if (session.serverState?.current_user?.id !== nextState.current_user?.id) closeDisputeAnalysis();
    const previous = session.serverState;
    session.serverState = nextState;
    reconcileConversationAccess?.(previous, nextState);
    void startupCache?.save(nextState).catch(() => {});
    void flushDeferredChatNotifications();
    if (acknowledgeVisibleChat) void confirmReadWhileComposing(acknowledgeVisibleChat);
    const draftChatId = Number(navigation.activeChatId);
    if (draftChatId) {
      const draftKey = composerKey(draftChatId);
      const localDraft = localComposerDrafts.get(draftKey);
      if (!composerSendLocks.has(draftKey) && !localDraft?.dirty && !localDraft?.pendingItems && !localDraft?.attachments?.length) {
        const remoteDraft = (nextState.drafts || []).find((draft) => Number(draft.chat_id) === draftChatId);
        const before = previous?.drafts?.find(draft => Number(draft.chat_id) === draftChatId)?.reply;
        // A snapshot received while preparing a send may never have reached the field.
        const shown = localDraft ? localDraft.reply : before;
        const reply = remoteDraft?.reply;
        // A compact draft event may have supplied just an ID and quote.
        // Restore the complete reply once, even if the typed text did not change.
        if ((remoteDraft?.body || '') !== messageInput.value || Number(shown?.id || 0) !== Number(reply?.id || 0)
            || (shown?.quote || '') !== (reply?.quote || '') || (before?.body == null && reply?.body != null)) {
          applyDraft(draftChatId);
        }
      }
    }
    syncAppearanceFromState(nextState.appearance);
    syncAttentionIndicator();
    void syncAppBadge();
    syncTabNotification();
    const currentIds = new Set(session.serverState.inbox.filter((item) => item.status === 'active').map((item) => `${item.id}:${item.message_id || 0}`));
    if (lastKnownInboxIds.size && document.hidden && !hasBackgroundPush() && 'Notification' in window) {
      const incoming = session.serverState.inbox.find((item) => item.status === 'active' && !lastKnownInboxIds.has(`${item.id}:${item.message_id || 0}`)
        && chatMessageNotificationAllowed(session.serverState.chats.find((chat) => Number(chat.id) === Number(item.chat_id)), item));
      if (incoming && Notification.permission === 'granted') new Notification(`Takt · ${incoming.title}`, {
        body: incoming.body ? messageSummaryText(incoming) : tr('Новое сообщение', 'New message'),
        icon: incoming.notification_avatar || appIconUrl,
        badge: appIconUrl,
      });
    }
    lastKnownInboxIds = currentIds;
    if (listChanged) switchView(getView());
    syncCurrentUserUI(session.serverState.current_user);
    checkNativeAppUpdate();
    const sessionCount = settingsDialog.querySelector('[data-action="sessions"] b');
    if (sessionCount) sessionCount.textContent = String(session.serverState.session_count || 1);
    if (navigation.activeChatId && !session.serverState.chats.some((chat) => Number(chat.id) === Number(navigation.activeChatId))) navigation.activeChatId = null;
    if (!navigation.activeChatId && session.serverState.chats.length) {
      const savedViewport = readConversationViewport(session.serverState.current_user?.id);
      const savedChat = savedViewport && session.serverState.chats.some((chat) => Number(chat.id) === Number(savedViewport.chatId));
      if (savedChat) {
        navigation.activeChatId = savedViewport.chatId;
        navigation.pendingConversationViewport = savedViewport;
      }
    }
    if (!navigation.activeChatId) renderNoActiveChat();
    const pendingCall = window.TaktFirebasePush?.consumePendingCallId?.(String(nextState.current_user.id));
    const incoming = pendingCall
      ? nextState.calls?.find(call => call.id === pendingCall && call.status === 'ringing'
        && Number(call.initiator_id) !== Number(nextState.current_user.id))
      : nextState.incoming_call;
    if (incoming && getCall()?.id !== incoming.id) showIncomingCall(incoming);
    refreshHeaderStatus();
    if (isConversationCacheOwner(session.serverState.current_user?.id)) scheduleConversationWarm(session.serverState.chats);
    return session.serverState;
  };

  return { loadState, resetStateSynchronization, invalidateStateRequests,
    getStateRequestSequence: () => stateRequestSequence, getCommittedEventCursor: () => stateCommittedEventCursor };
};
})();
