(() => {
'use strict';

window.TaktConversationHistory = ({
  compareMessagesChronologically, getCurrentUser,
}) => {
  const mergeHistoryPage = (current, incoming) => {
    if (!current || Number(current.chat.id) !== Number(incoming.chat.id)
        || (current.focus_message_id || 0) !== (incoming.focus_message_id || 0)) return incoming;
    // A bounded latest page can be entirely newer than an old offline cache.
    // Keeping both would silently skip the messages between them while making
    // the "load earlier" cursor point past that gap.
    const newestConfirmed = current.messages.reduce((latest, message) => message.provisional
      ? latest : Math.max(latest, Number(message.id) || 0), 0);
    if (current.messages.length && incoming.messages.length && incoming.next_before
      && newestConfirmed < Number(incoming.messages[0].id)) return incoming;
    const messages = new Map(current.messages.map((message) => [Number(message.id), message]));
    incoming.messages.forEach((message) => messages.set(Number(message.id), message));
    const keepsEarlierCursor = current.messages.length && incoming.messages.length
      && Number(current.messages[0].id) < Number(incoming.messages[0].id);
    return { ...incoming, messages: [...messages.values()].sort(compareMessagesChronologically),
      next_before: keepsEarlierCursor ? current.next_before : incoming.next_before };
  };

  const mergeFocusedHistoryPage = (current, incoming) => {
    if (!current || Number(current.chat.id) !== Number(incoming.chat.id)
        || !current.focus_message_id || Number(current.focus_message_id) !== Number(incoming.focus_message_id)) return incoming;
    const messages = new Map(current.messages.map((message) => [Number(message.id), message]));
    incoming.messages.forEach((message) => messages.set(Number(message.id), message));
    const keepsEarlier = current.messages.length && incoming.messages.length
      && Number(current.messages[0].id) < Number(incoming.messages[0].id);
    const keepsLater = current.messages.length && incoming.messages.length
      && Number(current.messages.at(-1).id) > Number(incoming.messages.at(-1).id);
    return { ...incoming, messages: [...messages.values()].sort(compareMessagesChronologically),
      next_before: keepsEarlier ? current.next_before : incoming.next_before,
      next_after: keepsLater ? current.next_after : incoming.next_after };
  };

  const mergeHistoryDelta = (current, incoming, afterId) => {
    if (!current?.chat || Number(current.chat.id) !== Number(incoming?.chat?.id)
        || current.focus_message_id || incoming.next_after) return null;
    // An "after" page is complete only when the server says there is no next
    // page. Until then, keep the older cached conversation visible; do not
    // silently display a discontinuous history around the latest preview.
    // Reconcile the small overlapping tail too: edits and deletions made on
    // the other device must not be resurrected from a stale local snapshot.
    const messages = new Map(current.messages.filter((message) => !message.provisional && Number(message.id) <= afterId)
      .map((message) => [Number(message.id), message]));
    incoming.messages.forEach((message) => messages.set(Number(message.id), message));
    const ordered = [...messages.values()].sort(compareMessagesChronologically);
    const bounded = ordered.slice(-500);
    return { ...incoming, messages: bounded,
      next_before: ordered.length > bounded.length ? bounded[0].id : current.next_before };
  };

  const mergeLatestChatSummary = (payload, chat, currentUser = getCurrentUser()) => {
    const messageId = Number(chat?.last_message_id);
    if (!payload?.chat || !(messageId > 0) || payload.messages.some((message) => Number(message.id) >= messageId)) {
      return { payload, added: false };
    }
    const mine = Number(chat.last_sender_id) === Number(currentUser?.id);
    const attachment = chat.last_attachment || null;
    const attachments = Array.isArray(chat.last_attachments) && chat.last_attachments.length
      ? chat.last_attachments : attachment ? [attachment] : [];
    const message = {
      id: messageId, chat_id: Number(chat.id), body: String(chat.last_message || ''),
      client_id: chat.last_client_id || null,
      kind: chat.last_kind || 'text', created_at: chat.updated_at, mine,
      sender_id: chat.last_sender_id, sender: mine ? currentUser?.display_name : chat.last_sender,
      avatar: mine ? currentUser?.avatar : chat.kind === 'direct' ? chat.avatar : (chat.last_avatar || ''),
      attachment, attachments, media: chat.last_media || null,
      reactions: [], reply: chat.last_reply || null, reply_to_id: chat.last_reply_to_id || null,
      forward: null, provisional: true,
    };
    return {
      payload: { ...payload, chat: { ...payload.chat, ...chat },
        messages: [...payload.messages, message].sort(compareMessagesChronologically) },
      added: true,
    };
  };

  const mergePendingMessagePreviews = (current, incoming, expectedLatestMessageId = 0) => {
    if (!current?.chat || !incoming?.chat || Number(current.chat.id) !== Number(incoming.chat.id)) return incoming;
    const latestExpectedId = Number(expectedLatestMessageId) || 0;
    const newestIncomingId = incoming.messages.reduce((latest, message) => Math.max(latest, Number(message.id) || 0), 0);
    const previews = current.messages.filter((message) => {
      const messageId = Number(message.id) || 0;
      return message.provisional && messageId > newestIncomingId
        && (!latestExpectedId || messageId <= latestExpectedId);
    });
    if (!previews.length) return incoming;
    const messages = new Map(incoming.messages.map((message) => [Number(message.id), message]));
    previews.forEach((message) => messages.set(Number(message.id), message));
    return { ...incoming, messages: [...messages.values()].sort(compareMessagesChronologically) };
  };

  const latestConfirmedMessageId = (messages = []) => messages.reduce(
    (latest, message) => message.provisional ? latest : (Number(message.id) || latest), 0,
  );

  return { mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary, mergePendingMessagePreviews, latestConfirmedMessageId };
};
})();
