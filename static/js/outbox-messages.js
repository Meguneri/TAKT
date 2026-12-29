(() => {
'use strict';

window.TaktOutboxMessages = ({
  getState, getChatId, getRenderedChatId, outboxOperationsByChat, optimisticMessagesByChat, failedSendsByChat,
  conversationDirty, conversationCache, messageArea, tr, outboxPreviewUrl, messageSignature, isMessageGroupStartAfterRow,
  syncMessageRowState, messageRow, appendConversationDateDivider, retainMessageMedia, releaseObservedMedia, animateMessage, scrollConversationToEnd,
  compareMessagesChronologically, rememberConversation, renderMessages, removeConversationMessage, discardConversationView,
}) => {
  const registerOutboxOperation = (item) => {
    if (item.type !== 'operation' || item.operation === 'draft') return;
    const operations = outboxOperationsByChat.get(item.chatId) || [];
    const next = operations.filter((operation) => operation.clientId !== item.clientId);
    next.push(item); next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    outboxOperationsByChat.set(item.chatId, next);
  };

  const removeOutboxOperation = (item) => {
    if (item.type !== 'operation') return;
    const operations = (outboxOperationsByChat.get(item.chatId) || []).filter((operation) => operation.clientId !== item.clientId);
    if (operations.length) outboxOperationsByChat.set(item.chatId, operations); else outboxOperationsByChat.delete(item.chatId);
  };

  const withReactionState = (message, emoji, active, user) => {
    const reactions = (message.reactions || []).map(reaction => ({ ...reaction, users: [...(reaction.users || [])] }));
    let reaction = reactions.find(item => item.emoji === emoji);
    if (!reaction && !active) return message;
    if (!reaction) { reaction = { emoji, count: 0, mine: false, users: [] }; reactions.push(reaction); }
    if (Boolean(reaction.mine) !== Boolean(active)) reaction.count = Math.max(0, reaction.count + (active ? 1 : -1));
    reaction.mine = Boolean(active);
    if (user?.id) {
      reaction.users = reaction.users.filter(person => Number(person.id) !== Number(user.id));
      if (active) reaction.users.unshift({ id: user.id, display_name: user.display_name || user.username || '', avatar: user.avatar || '' });
    }
    return { ...message, reactions: reactions.filter(item => item.count > 0) };
  };

  const operationMessageId = item => Number(item.url?.match(/\/api\/messages\/(\d+)/)?.[1] || 0);

  const applyOutboxOperations = (message, chatId) => {
    let result = message;
    for (const item of outboxOperationsByChat.get(chatId) || []) {
      if (operationMessageId(item) !== Number(message.id)) continue;
      if (item.operation === 'edit') result = { ...result, body: item.payload.body, edited_at: item.createdAt };
      if (item.operation === 'delete') return null;
      if (item.operation === 'reaction') {
        result = withReactionState(result, item.payload.emoji, item.payload.active, getState()?.current_user);
      }
    }
    return result;
  };

  const outboxMessage = (item) => {
    const user = getState()?.current_user;
    const pending = item.status !== 'failed';
    const message = {
      id: `pending-${item.clientId}`,
      chat_id: item.chatId,
      body: item.body,
      kind: item.kind === 'voice' ? 'voice' : 'text',
      mine: true,
      sender_id: user?.id || null,
      sender: user?.display_name || tr('Вы', 'You'),
      avatar: user?.avatar || '',
      attachment: null,
      attachments: [],
      media: item.type === 'media' ? item.media : null,
      created_at: item.createdAt,
      client_id: item.clientId,
      read_at: null,
      pending,
      queued: item.status === 'queued',
      failed: item.status === 'failed',
      upload_progress: Number(item.progress || 0),
      upload_index: Number(item.uploadIndex || 1),
      upload_total: item.attachments?.length || 1,
      send_error: item.error || '',
      reply_to_id: item.reply?.id || null,
      reply: item.reply || null,
      transcript: item.transcript || '',
    };
    if (item.type === 'attachment') {
      message.attachment = {
        kind: item.kind,
        url: outboxPreviewUrl(item),
        local_preview_url: outboxPreviewUrl(item, item, true),
        name: item.fileName,
        content_type: item.fileType,
        size: item.fileSize,
        width: item.width || null,
        height: item.height || null, spoiler: Boolean(item.spoiler),
        upload_state: item.uploadState || (item.status === 'failed' ? 'failed' : item.status === 'queued' ? 'queued' : 'uploading'),
        upload_progress: Number(item.uploadProgress || item.progress || 0),
      };
      message.attachments = [message.attachment];
    }
    if (item.type === 'album') {
      message.attachments = item.attachments.map((attachment) => ({
        kind: attachment.kind,
        url: outboxPreviewUrl(item, attachment),
        local_preview_url: outboxPreviewUrl(item, attachment, true),
        name: attachment.fileName,
        content_type: attachment.fileType,
        size: attachment.fileSize,
        width: attachment.width || null,
        height: attachment.height || null, spoiler: Boolean(attachment.spoiler),
        upload_state: attachment.uploadState || (item.status === 'failed' ? 'failed' : item.status === 'queued' ? 'queued' : 'uploading'),
        upload_progress: Number(attachment.uploadProgress || 0),
      }));
      message.attachment = message.attachments[0] || null;
    }
    // Older outbox rows stored the progress counter and retry promise in
    // the error itself. Neither describes a restored failed message.
    if (message.send_error && message.attachments[message.upload_index - 1]?.kind === 'image') {
      message.send_error = String(message.send_error)
        .replace(/^(?:Не удалось загрузить фото \d+ из \d+|Could not upload photo \d+ of \d+)\. /, '')
        .replace(/ (?:Такт повторит попытку|Takt will retry)\.$/, '');
    }
    return message;
  };

  const removeOutboxVisual = (item) => {
    const optimistic = optimisticMessagesByChat.get(item.chatId);
    optimistic?.delete(`pending-${item.clientId}`);
    if (optimistic && !optimistic.size) optimisticMessagesByChat.delete(item.chatId);
    const failures = (failedSendsByChat.get(item.chatId) || []).filter((message) => message.client_id !== item.clientId);
    if (failures.length) failedSendsByChat.set(item.chatId, failures); else failedSendsByChat.delete(item.chatId);
  };

  const renderOutboxItem = (item, animate = false) => {
    conversationDirty.add(Number(item.chatId));
    const message = outboxMessage(item);
    // Progress events replace the existing optimistic entry in place. Work
    // on the failed list only when an item actually moves between the two.
    if (message.failed || failedSendsByChat.has(item.chatId)) removeOutboxVisual(item);
    if (message.failed) failedSendsByChat.set(item.chatId, [...(failedSendsByChat.get(item.chatId) || []), message]);
    else {
      const optimistic = optimisticMessagesByChat.get(item.chatId) || new Map();
      optimistic.set(message.id, message); optimisticMessagesByChat.set(item.chatId, optimistic);
    }
    if (getChatId() !== item.chatId) return;
    const chatKind = getState()?.chats.find((chat) => chat.id === item.chatId)?.kind || 'direct';
    const current = messageArea.querySelector(`[data-message-id="${message.id}"]`);
    const contentSignature = messageSignature(message);
    if (current && current.dataset.messageSignature === contentSignature) {
      syncMessageRowState(current, message, chatKind, contentSignature);
      return;
    }
    // Upload progress updates never need the preceding row or its date.
    let previousRow = current ? null : messageArea.lastElementChild;
    while (previousRow && !previousRow.matches('.message-row[data-message-id]')) previousRow = previousRow.previousElementSibling;
    const showIdentity = current ? current.dataset.messageGroupStart !== 'false' : isMessageGroupStartAfterRow(message, previousRow);
    const nextRow = messageRow(message, chatKind, showIdentity, contentSignature);
    if (current) { retainMessageMedia(current, nextRow, message); releaseObservedMedia(current); current.replaceWith(nextRow); } else {
      messageArea.querySelector('.empty-conversation')?.remove();
      appendConversationDateDivider(message, previousRow);
      messageArea.append(nextRow);
      // The composer has already collapsed. Keep the end anchored while the
      // row animates instead of racing native smooth scroll with resize events.
      if (animate) { animateMessage(nextRow); scrollConversationToEnd(false); }
      return true;
    }
  };

  // Refreshing the latest page cannot confirm an action deep in history.
  // Patch only the affected fields so concurrent reads, edits and reactions
  // survive. Never append an absent row to a focused page or a different chat.
  const confirmOperation = (item, response, chatId) => {
    const id = operationMessageId(item);
    const current = conversationCache.get(chatId);
    if (!id || Number(current?.chat?.id) !== chatId) return false;
    if (item.operation === 'delete') {
      return response?.ok === true && Number(response.id) === id && removeConversationMessage(chatId, id);
    }
    const message = response?.message;
    if (Number(message?.id) !== id || Number(message.chat_id) !== chatId) return false;
    if (message.deleted) return removeConversationMessage(chatId, id);
    const index = current.messages.findIndex(row => Number(row.id) === id);
    if (index < 0 || current.messages[index].deleted) return false;
    const edit = item.operation === 'edit';
    if (edit) {
      if (typeof message.body !== 'string' || Date.parse(current.messages[index].edited_at) > Date.parse(message.edited_at)) return false;
    } else if (item.operation !== 'reaction' || !Array.isArray(message.reactions)) return false;
    const changes = edit ? { body: message.body, edited_at: message.edited_at } : { reactions: message.reactions };
    const patch = row => {
      if (Number(row.id) === id) return { ...row, ...changes };
      if (edit && Number(row.reply?.id) === id) return { ...row, reply: { ...row.reply, body: message.body } };
      return row;
    };
    const messages = edit ? current.messages.map(patch) : current.messages.slice();
    if (!edit) messages[index] = patch(messages[index]);
    const next = { ...current, messages };
    if (current.pinned_messages?.length) next.pinned_messages = current.pinned_messages.map(patch);
    rememberConversation(next);
    if (Number(getChatId()) === chatId && Number(getRenderedChatId()) === chatId) renderMessages(next, true);
    else discardConversationView(chatId);
    return true;
  };

  const applyConfirmedOutboxResponse = (item, response) => {
    const chatId = Number(item.chatId);
    if (item.type === 'operation') {
      // A single acknowledgement cannot clear an unrelated realtime invalidation.
      const dirty = conversationDirty.has(chatId);
      const applied = confirmOperation(item, response, chatId);
      if (dirty) conversationDirty.add(chatId);
      return applied;
    }
    const confirmed = [response?.message, response?.reply]
      .filter((message) => message?.id && Number(message.chat_id || item.chatId) === Number(item.chatId));
    if (!confirmed.length) return false;
    const current = conversationCache.get(chatId) || {
      chat: getState()?.chats?.find((chat) => Number(chat.id) === chatId) || { id: chatId, kind: 'direct' },
      messages: [], next_before: null, focus_message_id: 0,
    };
    const confirmedIds = new Set(confirmed.map((message) => String(message.id)));
    const confirmedClientIds = new Set(confirmed.map((message) => message.client_id).filter(Boolean));
    const messages = current.messages.filter((message) =>
      !confirmedIds.has(String(message.id)) && !confirmedClientIds.has(message.client_id));
    messages.push(...confirmed);
    const next = { ...current, messages: messages.sort(compareMessagesChronologically) };
    rememberConversation(next);
    if (Number(getChatId()) === chatId && Number(getRenderedChatId()) === chatId) renderMessages(next, true);
    // The outgoing animation may still be holding the old pending DOM. Force
    // reconciliation even if the view is cached *after* this acknowledgement.
    else {
      discardConversationView(chatId);
      conversationDirty.add(chatId);
    }
    return true;
  };

  return { registerOutboxOperation, removeOutboxOperation, withReactionState, applyOutboxOperations,
    removeOutboxVisual, renderOutboxItem, applyConfirmedOutboxResponse };
};
})();
