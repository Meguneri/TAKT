(() => {
'use strict';

window.TaktRealtimeEventRouter = ({
  app, packagedDesktop, packagedMac, quietInForeground = () => packagedMac, getState, getChatId, getRenderedChatId, getView, isPinterestActive,
  getPinnedMessages, getCommittedEventCursor, getCall, setLatestTabSender,
  conversationCache, conversationDirty, messagesById, pinnedMessageIds, remoteTypingByChat, deferredChatNotifications,
  notificationModeCursors, localComposerDrafts, composerSendLocks, notificationModeKey, applyChatNotificationMode,
  presenceSurfaceActive, chatMessageNotificationAllowed, invalidatePeerProfilePages, refreshHeaderStatus,
  syncChatCardStatus, scheduleTypingExpiry, acknowledgeConversationRead, composerDraftEventIsCurrent, composerKey,
  applyDraft, removeConversationMessage, syncPinnedMessages, applyRealtimeReceipt, persistConversationSnapshot,
  renderMessages, conversationCanMarkRead, confirmReadWhileComposing, scheduleRealtimeRefresh, nativeNotificationsSupported,
  nativeFcmSupported, messageSummaryText, showNativeNotification, playSound, playIncomingRealtimeSound,
  animateBrandMessage, pollCallSignals, applyRealtimeMessagePreview, syncGroupPolicy, revokeConversationAccess,
}) => {
  const findCurrentChat = (chatId) => getState()?.chats?.find((chat) => Number(chat.id) === chatId);
  const handleRealtimeEvents = async (events, { deferNotification = false, previousNotification = null, notificationOnly = false } = {}) => {
    const serverState = getState();
    if ((!events.length && !previousNotification) || !serverState) return previousNotification;
    // The usual single-chat update needs only one scan. When a backlog
    // spans several chats, index the live objects once for this page.
    let firstChat;
    let chatsById;
    const findChat = (chatId) => {
      if (chatsById) return chatsById.get(chatId);
      if (!firstChat) {
        firstChat = { id: chatId, chat: findCurrentChat(chatId) };
        return firstChat.chat;
      }
      if (firstChat.id === chatId) return firstChat.chat;
      chatsById = new Map();
      for (const chat of getState()?.chats || []) chatsById.set(Number(chat.id), chat);
      return chatsById.get(chatId);
    };
    const messageAlertAllowed = (event, resolveChat = findChat) =>
      chatMessageNotificationAllowed(resolveChat(Number(event.chat_id)), event);
    const previewChats = new Set();
    const invalidatedProfiles = new Set();
    const typingChats = new Set();
    const changedGroups = new Map();
    let refreshState = false;
    let refreshConversation = false;
    let callSignal = false;
    const notificationCandidates = previousNotification && messageAlertAllowed(previousNotification) ? [previousNotification] : [];
    const incomingConversationVisible = (chatId) => Number(chatId) > 0
      && Number(chatId) === Number(getChatId())
      && (packagedDesktop || app.classList.contains('chat-open')) && presenceSurfaceActive() && !isPinterestActive();
    for (const event of events) {
      const membership = event.chat_id && findChat(Number(event.chat_id));
      // A newer /state can already describe a rejoin when the previous
      // membership's in-flight page completes. Ignore even old revocations.
      if (membership?.events_after && Number(event.id) <= membership.events_after) continue;
      if (membership?.history_after && Number(event.payload?.message_id) <= membership.history_after) continue;
      if (event.kind === 'message' || (event.kind === 'chat' && ['message-edited', 'message-deleted'].includes(event.payload?.action))) {
        const chatId = Number(event.chat_id);
        if (!invalidatedProfiles.has(chatId)) {
          invalidatedProfiles.add(chatId);
          invalidatePeerProfilePages(event.chat_id);
        }
      }
      if (event.kind === 'typing') {
        const chatId = Number(event.chat_id);
        const userId = Number(event.payload?.user_id);
        const entries = remoteTypingByChat.get(chatId) || new Map();
        if (event.payload?.typing) entries.set(userId, { ...event.payload,
          after_message_id: Number(findChat(chatId)?.last_message_id || 0) });
        else entries.delete(userId);
        if (entries.size) remoteTypingByChat.set(chatId, entries);
        else remoteTypingByChat.delete(chatId);
        typingChats.add(chatId);
        continue;
      }
      if (event.kind === 'message' || (event.kind === 'chat' && event.payload?.action === 'reaction-notification')) {
        if (event.kind === 'message' && !notificationOnly && applyRealtimeMessagePreview(event, { defer: true, findChat })) previewChats.add(Number(event.chat_id));
        const ownMessage = Number(event.payload?.sender_id) === Number(serverState.current_user?.id);
        if (!ownMessage && !findChat(Number(event.chat_id))) {
          const key = event.id ? `${Number(serverState.current_user?.id)}:${Number(event.id)}` : Symbol();
          deferredChatNotifications.set(key, { userId: Number(serverState.current_user?.id), event, deferNotification });
          if (deferredChatNotifications.size > 20) deferredChatNotifications.delete(deferredChatNotifications.keys().next().value);
        }
        if (!ownMessage && messageAlertAllowed(event)) {
          setLatestTabSender(String(event.payload?.sender || ''));
          notificationCandidates.push({ ...(event.payload || {}), chat_id: Number(event.chat_id || 0),
            _playSound: !incomingConversationVisible(event.chat_id) });
        }
        if (notificationOnly) continue;
      }
      if (event.kind === 'chat' && event.payload?.action === 'notification-settings-changed') {
        const savedCursor = notificationModeCursors.get(notificationModeKey(event.chat_id))?.cursor || 0;
        const committedCursor = getCommittedEventCursor() || 0;
        if (event.id === undefined || Number(event.id) > Math.max(savedCursor, committedCursor)) {
          applyChatNotificationMode(event.chat_id, event.payload.mode, event.id);
        }
        refreshState = true;
        continue;
      }
      if (event.kind === 'read' && Number(event.payload?.user_id) === Number(serverState.current_user?.id)) {
        acknowledgeConversationRead(Number(event.chat_id), Number(event.payload.last_read_message_id || 0), Number(event.payload.user_id));
      }
      if (event.kind === 'chat' && event.payload?.action === 'draft-changed') {
        const draftChatId = Number(event.chat_id);
        if (!composerDraftEventIsCurrent(draftChatId, event.id)) continue;
        if (event.payload.requires_history) {
          // Older servers may send a shortened body with this flag. Keep the
          // current composer until the ordered state refresh returns full text.
          refreshState = true;
          continue;
        }
        const key = composerKey(draftChatId);
        const local = localComposerDrafts.get(key);
        if (!local?.dirty && !local?.pendingItems && !composerSendLocks.has(key)) {
          const priorReply = (serverState.drafts || []).find(draft => Number(draft.chat_id) === draftChatId)?.reply;
          const drafts = (serverState.drafts || []).filter((draft) => Number(draft.chat_id) !== draftChatId);
          const body = String(event.payload.body || '');
          const replyId = Number(event.payload.reply_to_id || 0);
          const reply = replyId ? [local?.reply, priorReply, ...(conversationCache.get(draftChatId)?.messages || [])].find(message => Number(message?.id) === replyId) : null;
          if (replyId && !reply) refreshState = true;
          if (body.trim() || replyId) drafts.push({ chat_id: draftChatId, body,
            reply_to_id: replyId || null, reply: replyId ? {...reply, id: replyId, quote: String(event.payload.reply_quote || '')} : null,
            reply_quote: String(event.payload.reply_quote || ''),
            updated_at: event.payload.updated_at });
          serverState.drafts = drafts;
          if (draftChatId === Number(getChatId())) applyDraft(draftChatId);
        }
        // A draft changes only the composer. Do not rebuild the conversation
        // for every keystroke saved on this or another device.
        continue;
      }
      if (event.kind === 'chat' && ['group-members', 'group-policy', 'group-requests', 'access-revoked'].includes(event.payload?.action)) {
        const id = Number(event.chat_id), previous = changedGroups.get(id);
        // A membership refresh includes requests. A request-only refresh
        // does not include roles, and neither should reopen a revoked dialog.
        if (!previous || (previous !== 'access-revoked' && event.payload.action !== 'group-requests')) {
          changedGroups.set(id, event.payload.action);
        }
      }
      if (event.kind === 'chat' && event.payload?.action === 'message-deleted') {
        removeConversationMessage(event.chat_id, event.payload.message_id);
      }
      if (event.kind === 'chat' && ['message-pinned', 'message-unpinned'].includes(event.payload?.action)) {
        const chatId = Number(event.chat_id);
        const messageId = Number(event.payload?.message_id);
        // An unpin carries the entire delta. Do not fetch history and state
        // again while the user is already typing after closing the dialog.
        const cached = conversationCache.get(chatId);
        if (event.payload.action === 'message-unpinned' && messageId > 0
            && chatId === Number(getChatId()) && chatId === Number(getRenderedChatId())
            && !conversationDirty.has(chatId) && Array.isArray(cached?.pinned_messages)) {
          const pins = getPinnedMessages();
          const keep = message => Number(message.id) !== messageId;
          if (pins.some(message => !keep(message))) syncPinnedMessages(pins.filter(keep));
          if (cached.pinned_messages.some(message => !keep(message))) {
            cached.pinned_messages = cached.pinned_messages.filter(keep);
            if (!cached.focus_message_id) void persistConversationSnapshot(cached).catch(() => {});
          }
          continue;
        }
        conversationDirty.add(chatId);
        if (chatId === Number(getChatId()) && messageId) {
          if (event.payload.action === 'message-unpinned') {
            syncPinnedMessages(getPinnedMessages().filter((message) => Number(message.id) !== messageId));
          } else {
            const cachedMessage = messagesById.get(String(messageId))
              || conversationCache.get(chatId)?.messages?.find((message) => Number(message.id) === messageId);
            if (cachedMessage && !pinnedMessageIds.has(String(messageId))) {
              syncPinnedMessages([cachedMessage, ...getPinnedMessages()]);
            }
          }
        }
      }
      if (event.kind === 'delivery' || event.kind === 'read') applyRealtimeReceipt(event);
      if (event.chat_id && ['message', 'chat', 'delivery', 'read'].includes(event.kind)) {
        conversationDirty.add(Number(event.chat_id));
      }
      if (event.kind === 'call') {
        callSignal = true;
        // Android plays once when a live call reaches the dialog. A replayed
        // event may already have been handled by FCM, cancelled or answered.
        if (event.payload?.status === 'ringing' && typeof window.TaktFirebasePush?.claimCallSound !== 'function') playSound('call');
      }
      refreshState = true;
      if (Number(event.chat_id) === Number(getChatId()) && ['message', 'chat', 'delivery', 'read'].includes(event.kind)) {
        refreshConversation = true;
      }
    }
    for (const [id, action] of changedGroups) {
      if (action === 'access-revoked') {
        revokeConversationAccess?.(id);
        previewChats.delete(id);
      }
      syncGroupPolicy?.(id, action);
    }
    if (typingChats.size) {
      if (typingChats.has(Number(getChatId()))) refreshHeaderStatus();
      if (getView() === 'chats') for (const chatId of typingChats) syncChatCardStatus(chatId);
      scheduleTypingExpiry();
    }
    // Commit each changed conversation once per event page, rather than
    // rebuilding the DOM and writing the whole cache for every overnight message.
    for (const chatId of previewChats) {
      const payload = conversationCache.get(chatId);
      if (!payload) continue;
      if (!payload.focus_message_id) void persistConversationSnapshot(payload).catch(() => {});
      if (chatId === Number(getChatId()) && chatId === Number(getRenderedChatId())) renderMessages(payload, true);
    }
    if (previewChats.has(Number(getChatId())) && conversationCanMarkRead(getChatId())) {
      void confirmReadWhileComposing(getChatId());
    }
    scheduleRealtimeRefresh(refreshConversation, refreshState);
    // Settings can change later in the same page. Choose the latest still
    // eligible candidate instead of letting a muted last chat erase another
    // chat's alert. Keep one notification/sound per batch, including catch-up.
    let hasEligibleNotification = false;
    let incomingNotification = null;
    let shouldPlayIncomingSound = false;
    for (const candidate of notificationCandidates) {
      if (changedGroups.get(Number(candidate.chat_id)) === 'access-revoked') continue;
      if (!messageAlertAllowed(candidate)) continue;
      hasEligibleNotification = true;
      if (incomingConversationVisible(candidate.chat_id)) continue;
      incomingNotification = candidate;
      if (candidate._playSound) shouldPlayIncomingSound = true;
    }
    if (incomingNotification) incomingNotification = { ...incomingNotification, _playSound: shouldPlayIncomingSound };
    // State refresh updates unread counters independently of alert delivery.
    // Keep deferred batches intact until the final delivery decision.
    const badgeOnly = () => quietInForeground() && presenceSurfaceActive();
    const silent = hasEligibleNotification && badgeOnly();
    const useNativeSystemNotification = Boolean(
      !silent && incomingNotification && nativeNotificationsSupported() && !nativeFcmSupported()
      // By default Windows keeps foreground alerts for other conversations. The currently
      // visible conversation was excluded above, including catch-up batches.
      && (packagedDesktop || !presenceSurfaceActive() || isPinterestActive())
    );
    if (!silent && hasEligibleNotification && !deferNotification) {
      // A visible open conversation needs no alert sound. Other chats and a
      // minimized app keep their existing audio path and one sound per batch.
      if (shouldPlayIncomingSound && !useNativeSystemNotification) playIncomingRealtimeSound();
      animateBrandMessage();
    }
    if (useNativeSystemNotification && !deferNotification) {
      const notificationUserId = Number(serverState.current_user?.id);
      const deliveryAllowed = () => !badgeOnly() && Number(getState()?.current_user?.id) === notificationUserId
        && messageAlertAllowed(incomingNotification, findCurrentChat)
        && !incomingConversationVisible(incomingNotification.chat_id);
      void showNativeNotification(incomingNotification.sender, messageSummaryText(incomingNotification), incomingNotification.avatar_url,
        incomingNotification.chat_id, shouldPlayIncomingSound, deliveryAllowed)
        .then((shown) => {
          if (!shown && shouldPlayIncomingSound && deliveryAllowed()) playIncomingRealtimeSound();
        })
        .catch(() => {
          if (shouldPlayIncomingSound && deliveryAllowed()) playIncomingRealtimeSound();
        });
    }
    if (callSignal && getCall()) void pollCallSignals();
    return incomingNotification;
  };

  return handleRealtimeEvents;
};
})();
