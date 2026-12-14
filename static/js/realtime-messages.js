(() => {
'use strict';

window.TaktRealtimeMessages = ({
  messageArea, messagesById, conversationCache, pinnedMessageIds, syncMessageRowState, rememberConversation,
  releaseObservedMedia, syncPinnedMessages, renderMessages, getState, getChatId, getPinnedMessages,
  markInlineMessageDraftDeleted, restoreInlineMessageDraft, discardConversationView,
}) => {
  const applyRealtimeReceipt = (event) => {
    const chatId = Number(event.chat_id);
    const payload = event.payload || {};
    const state = getState();
    const stateChat = state?.chats.find((chat) => Number(chat.id) === chatId);
    const chatKind = stateChat?.kind || 'direct';
    const syncReceipt = (message, changes) => {
      const updated = { ...message, ...changes };
      messagesById.set(String(message.id), updated);
      syncMessageRowState(messageArea.querySelector(`[data-message-id="${message.id}"]`), updated, chatKind);
    };
    const syncCachedReceipts = (cached, matches, changes, watermark = null) => {
      if (!cached) return;
      const previous = cached.messages;
      let messages = previous;
      for (let index = 0; index < previous.length; index++) {
        const message = previous[index];
        if (!message.mine || !matches(message)) continue;
        const deliveredAt = message.delivered_at || changes.delivered_at || null;
        const readAt = message.read_at || changes.read_at || null;
        if (deliveredAt === message.delivered_at && readAt === message.read_at) continue;
        if (messages === previous) messages = previous.slice();
        messages[index] = { ...message, delivered_at: deliveredAt, read_at: readAt };
      }
      if (messages !== previous || watermark) rememberConversation({ ...cached, ...watermark, messages }, { persist: false });
    };
    const deliveredMessageId = Number(payload.message_id || 0);
    if ((event.kind === 'delivery' || (event.kind === 'read' && !payload.last_read_message_id)) && deliveredMessageId) {
      const message = messagesById.get(String(deliveredMessageId));
      if (message?.mine && payload.delivered_at && message.delivered_at !== payload.delivered_at) {
        syncReceipt(message, { delivered_at: payload.delivered_at });
      }
      if (payload.delivered_at) syncCachedReceipts(conversationCache.get(chatId), (candidate) => Number(candidate.id) === deliveredMessageId,
        { delivered_at: payload.delivered_at });
      return;
    }
    const readThrough = Number(payload.last_read_message_id || 0);
    if (event.kind !== 'read' || !readThrough || !payload.read_at) return;
    if (Number(payload.user_id) === Number(state?.current_user?.id)) return;
    // A peer can read the realtime preview before our send request returns.
    // Retain that bounded receipt even if the confirmed message is not here yet.
    const cached = conversationCache.get(chatId) || { chat: stateChat || { id: chatId, kind: chatKind }, messages: [] };
    const watermark = readThrough > Number(cached.peer_read_through || 0)
      ? { peer_read_through: readThrough, peer_read_at: payload.read_at } : null;
    syncCachedReceipts(cached, (candidate) => Number(candidate.id) <= readThrough,
      { delivered_at: payload.read_at, read_at: payload.read_at }, watermark);
    if (stateChat?.last_sent_message_id && Number(stateChat.last_sent_message_id) <= readThrough) {
      if (!stateChat.last_sent_read_at) stateChat.last_sent_read_at = payload.read_at;
    }
    for (const message of messagesById.values()) {
      if (!message.mine || Number(message.chat_id) !== chatId || Number(message.id) > readThrough) continue;
      if (message.delivered_at && message.read_at) continue;
      syncReceipt(message, { delivered_at: message.delivered_at || payload.read_at, read_at: message.read_at || payload.read_at });
    }
  };

  const removeConversationMessage = (chatId, messageId) => {
    const normalizedChatId = Number(chatId), normalizedMessageId = Number(messageId);
    if (!normalizedChatId || !normalizedMessageId) return false;
    markInlineMessageDraftDeleted(normalizedChatId, normalizedMessageId);
    const cached = conversationCache.get(normalizedChatId);
    if (!cached) {
      if (Number(getChatId()) !== normalizedChatId) return false;
      const row = messageArea.querySelector(`[data-message-id="${normalizedMessageId}"]`);
      if (row) { releaseObservedMedia(row); row.remove(); }
      messagesById.delete(String(normalizedMessageId));
      restoreInlineMessageDraft(normalizedChatId);
      if (Number(getChatId()) === normalizedChatId && pinnedMessageIds.has(String(normalizedMessageId))) {
        syncPinnedMessages(getPinnedMessages().filter((message) => Number(message.id) !== normalizedMessageId));
      }
      return Boolean(row);
    }
    const messages = cached.messages
      .filter((message) => Number(message.id) !== normalizedMessageId)
      .map((message) => Number(message.reply?.id) === normalizedMessageId
        ? { ...message, reply: null, reply_to_id: null } : message);
    const pinnedMessages = (cached.pinned_messages || []).filter((message) => Number(message.id) !== normalizedMessageId);
    if (messages.length === cached.messages.length && pinnedMessages.length === (cached.pinned_messages || []).length
      && !cached.messages.some((message) => Number(message.reply?.id) === normalizedMessageId)) return false;
    const updated = { ...cached, messages, pinned_messages: pinnedMessages,
      focus_message_id: Number(cached.focus_message_id) === normalizedMessageId ? 0 : cached.focus_message_id };
    discardConversationView(normalizedChatId);
    rememberConversation(updated);
    if (Number(getChatId()) === normalizedChatId) renderMessages(updated, true);
    return true;
  };

  return { applyRealtimeReceipt, removeConversationMessage };
};
})();
