(() => {
'use strict';

window.TaktRealtimeMessagePreview = ({
  getState, getChatId, getRenderedChatId, conversationCache, mergeLatestChatSummary, rememberConversation, renderMessages,
}) => {
  const findCurrentChat = (chatId) => getState()?.chats?.find((chat) => Number(chat.id) === chatId);
  return (event, { defer = false, findChat = findCurrentChat } = {}) => {
    // Oversized albums/quotes carry an invalidation instead of a partial media
    // snapshot. The event handler still refreshes history and sends notifications.
    if (event?.payload?.requires_history) return false;
    const chatId = Number(event?.chat_id);
    const messageId = Number(event?.payload?.message_id);
    if (!chatId || !messageId) return false;
    const stateChat = findChat(chatId);
    const current = conversationCache.get(chatId) || null;
    // An event can arrive from the durable backlog after a fresher state fetch.
    // Do not put its older attachment/body back into the chat or cache summary.
    if (messageId < Math.max(Number(stateChat?.last_message_id || 0), Number(current?.chat?.last_message_id || 0))) return false;
    const previewChat = {
      ...(stateChat || { id: chatId, kind: 'direct' }),
      last_message_id: messageId,
      last_client_id: event.payload.client_id || null,
      last_message: String(event.payload.body || ''),
      last_kind: String(event.payload.kind || 'text'),
      last_sender_id: Number(event.payload.sender_id) || null,
      last_sender: String(event.payload.sender || ''),
      last_avatar: String(event.payload.avatar || event.payload.avatar_url || ''),
      // A chat summary describes exactly one latest message. Never retain media
      // from the previous summary while the authoritative history is loading.
      last_attachment: event.payload.attachment || null,
      last_attachments: Array.isArray(event.payload.attachments) ? event.payload.attachments : [],
      last_attachment_count: Number(event.payload.attachment_count
        || event.payload.attachments?.length || (event.payload.attachment ? 1 : 0)),
      last_media: event.payload.media || null,
      last_reply: event.payload.reply || null,
      last_reply_to_id: Number(event.payload.reply_to_id) || null,
      updated_at: event.created_at || new Date().toISOString(),
    };
    // A fresh snapshot may already include newer messages from another device.
    // Replaying the durable event backlog must never move its summary backwards.
    if (stateChat && messageId >= Number(stateChat.last_message_id || 0)) Object.assign(stateChat, previewChat);
    const base = current || {
      chat: previewChat, messages: [], next_before: null, focus_message_id: 0,
    };
    const merged = mergeLatestChatSummary(base, previewChat);
    if (!merged.added) return false;
    rememberConversation(merged.payload, { persist: !defer });
    if (!defer && Number(getChatId()) === chatId && Number(getRenderedChatId()) === chatId) {
      renderMessages(merged.payload, true);
    }
    return true;
  };
};

window.TaktIncomingMessageSound = ({ desktopNativeSoundSupported, playNativeNotificationSound, playSound }) => {
  return () => {
    if (!desktopNativeSoundSupported()) { playSound('incoming'); return; }
    void playNativeNotificationSound().then((played) => { if (!played) playSound('incoming'); })
      .catch(() => playSound('incoming'));
  };
};
})();
