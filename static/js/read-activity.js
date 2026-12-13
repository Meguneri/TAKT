(() => {
'use strict';

window.TaktConversationReadPolicy = ({
  app, profilePopover, mobileLayoutPreference, conversationCache, presenceWindowActive,
  getChatId, isStartupPending, followsEnd, isPinterestActive,
}) => (chatId = getChatId()) => {
  if (isStartupPending() || !chatId) return false;
  const id = Number(chatId);
  return Boolean(id === Number(getChatId()) && presenceWindowActive() && followsEnd() && !isPinterestActive()
    && !conversationCache.get(id)?.focus_message_id
    && !document.querySelector('dialog[open]') && profilePopover.hidden
    && (!mobileLayoutPreference.matches || app.classList.contains('chat-open')));
};

window.TaktReadActivity = ({
  getState, getChatId, getRenderedChatId, getStateRequestSequence, conversationCanMarkRead,
  manuallyUnreadChats, messagesById, list, requestJson, closeReadInboxItems, syncActiveConversationCard,
  syncAppBadge, syncTabNotification, clearNativeReadNotifications,
}) => {
  const typingReadConfirmed = new Map();
  const typingReadPending = new Map();

  const acknowledgeConversationRead = (chatId, through, userId) => {
    const state = getState();
    if (!through || Number(state?.current_user?.id) !== userId || manuallyUnreadChats.has(chatId)) return false;
    const key = `${userId}:${chatId}`;
    if ((typingReadConfirmed.get(key)?.through || 0) > through) return true;
    typingReadConfirmed.set(key, { through, sequence: getStateRequestSequence() });
    const chat = state.chats.find((item) => Number(item.id) === chatId);
    if (chat && Number(chat.last_message_id || 0) <= through) {
      chat.unread_count = 0;
      const card = list.querySelector(`[data-chat-id="${chatId}"]`);
      card?.classList.remove('has-unread');
      card?.querySelector('.view-card-count')?.remove();
    }
    closeReadInboxItems(chatId, through);
    void syncAppBadge();
    syncTabNotification();
    clearNativeReadNotifications(chatId, through);
    return true;
  };

  const confirmConversationRead = (targetChatId, latestId, userId) => {
    const state = getState();
    if (Number(state?.current_user?.id) !== userId || manuallyUnreadChats.has(targetChatId)) return Promise.resolve(false);
    const key = `${userId}:${targetChatId}`;
    if ((typingReadConfirmed.get(key)?.through || 0) >= latestId) return Promise.resolve(true);
    const previous = typingReadPending.get(key);
    if (previous) return previous.then((confirmed) => confirmed && confirmConversationRead(targetChatId, latestId, userId));
    const chat = state.chats.find((item) => Number(item.id) === targetChatId);
    if (chat && Number(getChatId()) === targetChatId && Number(chat.last_message_id || 0) <= latestId) {
      chat.unread_count = 0;
      closeReadInboxItems(targetChatId, latestId);
      syncActiveConversationCard(targetChatId, { markRead: true });
      void syncAppBadge();
      syncTabNotification();
    }
    // Older servers ignore ack and still return at most one history row.
    const pending = requestJson(`/api/chats/${targetChatId}/messages?read=1&through=${latestId}&limit=1&ack=1`, { cache: 'no-store' })
      .then(() => acknowledgeConversationRead(targetChatId, latestId, userId))
      .catch(() => false)
      .finally(() => { if (typingReadPending.get(key) === pending) typingReadPending.delete(key); });
    typingReadPending.set(key, pending);
    return pending;
  };

  const confirmReadWhileComposing = (chatId) => {
    const targetChatId = Number(chatId);
    if (!conversationCanMarkRead(targetChatId) || Number(getRenderedChatId()) !== targetChatId) return Promise.resolve(false);
    const userId = Number(getState()?.current_user?.id);
    // The painted history can already contain a newer message than /api/state.
    let latestId = 0;
    for (const id of messagesById.keys()) latestId = Math.max(latestId, Number(id) || 0);
    return userId && latestId ? confirmConversationRead(targetChatId, latestId, userId) : Promise.resolve(false);
  };

  const preserveAcknowledgedReads = (nextState, requestSequence) => {
    const userId = Number(nextState.current_user?.id);
    for (const chat of nextState.chats || []) {
      const key = `${userId}:${Number(chat.id)}`;
      const confirmed = typingReadConfirmed.get(key);
      if (!confirmed || Number(chat.last_message_id || 0) > confirmed.through) continue;
      if (requestSequence <= confirmed.sequence) chat.unread_count = 0;
      else if (chat.unread_count) typingReadConfirmed.delete(key);
    }
    for (const item of nextState.inbox || []) {
      const confirmed = typingReadConfirmed.get(`${userId}:${Number(item.chat_id)}`);
      if (confirmed && requestSequence <= confirmed.sequence && item.status === 'active'
          && Number(item.message_id || 0) <= confirmed.through) item.status = 'done';
    }
  };

  const resetReadActivity = () => {
    typingReadConfirmed.clear();
    typingReadPending.clear();
  };
  const forgetAcknowledgedRead = (chatId) => typingReadConfirmed.delete(`${Number(getState()?.current_user?.id)}:${chatId}`);

  return { acknowledgeConversationRead, confirmReadWhileComposing, preserveAcknowledgedReads,
    resetReadActivity, forgetAcknowledgedRead };
};
})();
