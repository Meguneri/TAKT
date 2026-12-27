(() => {
'use strict';

window.TaktConversationRender = ({
  messageArea, messagesById, conversationRenderStart, conversationWindows, conversationRenderLimit, conversationRenderChunkSize,
  getRenderedChatId, setRenderedChatId, getLastMessageId, setLastMessageId, followsEnd, isLoadingEarlier, syncHistoryActions,
  syncPinnedMessages, syncMessageMap, applyOutboxOperations, captureReadingAnchor, restoreReadingAnchor, measureConversationWindow,
  hasOutboxOperations, combineConversationMessages, optimisticMessagesByChat, failedSendsByChat, normalizeConversationWindowStart,
  captureInlineMessageDraft, readInlineMessageDraft, restoreInlineMessageDraft, releaseObservedMedia,
  syncEarlierMessagesControl, syncLaterMessagesControl, syncConversationDateDividers, syncConversationWindowSpacers,
  messageRow, isMessageGroupStart, syncMessageRowState, messageSignature, retainMessageAvatar, retainMessageMedia,
  settleRemoteTyping, latestConfirmedMessageId, restoreStoredConversationViewport, scrollConversationToEnd,
  observeConversationGeometry, syncConversationJumpBottom, animateMessages, recordUiMetric, mobileLayoutPreference, make, tr, iconMarkup,
}) => {
  // Confirmed histories are replaced, never sorted or patched in place.
  // A scroll therefore needs no filtering or sorting. Pending sends are
  // mutable and must be combined afresh, even during progress updates.
  const projections = new WeakMap();
  const projectMessages = (chatId, messages) => {
    const pending = optimisticMessagesByChat.get(chatId);
    const failed = failedSendsByChat.get(chatId) || [];
    const operations = hasOutboxOperations(chatId);
    const reusable = !operations && !pending?.size && !failed.length;
    if (reusable && projections.has(messages)) return projections.get(messages);
    const confirmed = operations
      ? messages.map(message => applyOutboxOperations(message, chatId)).filter((message) => message && !message.deleted)
      : messages.some(message => message.deleted) ? messages.filter(message => !message.deleted) : messages;
    const combinedMessages = combineConversationMessages(confirmed, pending ? [...pending.values()] : [], failed);
    const result = {confirmed, combinedMessages};
    if (reusable) projections.set(messages, result);
    return result;
  };

  const renderMessages = (payload, preserveScroll = false, force = false, windowLimit) => {
    const renderStarted = Date.now();
    captureInlineMessageDraft(messageArea.querySelector('[data-inline-message-editor]'));
    messageArea.removeAttribute('aria-busy');
    syncPinnedMessages(payload.pinned_messages || []);
    const chatId = Number(payload.chat.id);
    const {confirmed, combinedMessages} = projectMessages(chatId, payload.messages);
    const nearBottom = followsEnd();
    const oldTop = preserveScroll && !nearBottom ? messageArea.scrollTop : 0;
    const keepAnchor = preserveScroll && !nearBottom && !isLoadingEarlier();
    const sameConversation = !force && getRenderedChatId() === Number(payload.chat.id);
    const previousLastId = getLastMessageId();
    const anchor = sameConversation ? measureConversationWindow(chatId, keepAnchor)
      : keepAnchor ? captureReadingAnchor() : null;
    messageArea.classList.toggle('has-message-content', combinedMessages.length > 0);
    const cachedWindow = conversationWindows.get(chatId);
    const limit = windowLimit ?? (isLoadingEarlier() ? cachedWindow?.prependLimit : cachedWindow?.bufferLimit) ?? conversationRenderLimit;
    let windowStart = conversationRenderStart.get(chatId);
    if (!sameConversation) {
      windowStart = normalizeConversationWindowStart(undefined, combinedMessages.length);
    } else {
      windowStart = normalizeConversationWindowStart(windowStart, combinedMessages.length);
    }
    if (nearBottom && !isLoadingEarlier() && combinedMessages.length > conversationRenderChunkSize) {
      // A receipt or append must not collapse an expanded live window to
      // the initial chunk. Drop only the overflow beyond the current budget.
      // Allow for compact one-line replies on tall screens on the first paint.
      const minLiveRows = Math.min(limit, Math.max(conversationRenderChunkSize,
        Math.ceil(messageArea.clientHeight / 40) + 2));
      const remaining = combinedMessages.length - windowStart;
      // A single cached preview followed by the first complete page only
      // needs the initial viewport, just like a chat opened without a cache.
      const initialPage = cachedWindow?.messages?.length <= conversationRenderChunkSize && remaining > limit;
      if (initialPage || remaining < minLiveRows) windowStart = Math.max(0, combinedMessages.length - minLiveRows);
      else if (remaining > limit) windowStart = combinedMessages.length - limit;
    }
    const focusedIndex = !preserveScroll && payload.focus_message_id && combinedMessages.findIndex((message) => Number(message.id) === Number(payload.focus_message_id));
    if (payload.focus_message_id && focusedIndex >= 0 && !preserveScroll) {
      windowStart = Math.max(0, focusedIndex - 5);
    }
    syncHistoryActions(chatId, payload.focus_message_id);
    const windowEnd = Math.min(combinedMessages.length, windowStart + limit);
    const visibleIndexes = new Set(Array.from({ length: windowEnd - windowStart }, (_, index) => windowStart + index));
    const editDraft = readInlineMessageDraft(chatId);
    const draftIndex = editDraft ? combinedMessages.findIndex((message) => Number(message.id) === editDraft.messageId) : -1;
    if (draftIndex >= 0) visibleIndexes.add(draftIndex);
    // Keep text selection and inline editing intact while the user works with them.
    const selection = window.getSelection?.();
    const savedSelection = sameConversation && selection && !selection.isCollapsed
      ? { anchorNode: selection.anchorNode, anchorOffset: selection.anchorOffset,
        focusNode: selection.focusNode, focusOffset: selection.focusOffset } : null;
    const activeEditor = sameConversation && document.activeElement?.closest?.('.inline-message-editor')
      ? document.activeElement : null;
    const editorSelection = typeof activeEditor?.setSelectionRange === 'function'
      ? [activeEditor.selectionStart, activeEditor.selectionEnd, activeEditor.selectionDirection] : null;
    const indexOfRow = (row) => row ? combinedMessages.findIndex((message) => String(message.id) === row.dataset.messageId) : -1;
    if (sameConversation) {
      const focused = indexOfRow(document.activeElement?.closest?.('.message-row'));
      if (focused >= 0) visibleIndexes.add(focused);
      const editing = indexOfRow(messageArea.querySelector('.message-row.is-editing'));
      if (editing >= 0) visibleIndexes.add(editing);
      if (selection && !selection.isCollapsed) {
        const start = indexOfRow(selection.anchorNode?.parentElement?.closest('.message-row'));
        const end = indexOfRow(selection.focusNode?.parentElement?.closest('.message-row'));
        if (start >= 0 && end >= 0) {
          for (let index = Math.min(start, end); index <= Math.max(start, end); index++) visibleIndexes.add(index);
        }
      }
    }
    conversationRenderStart.set(chatId, windowStart);
    const windowState = cachedWindow || { heights: new Map(), width: messageArea.clientWidth };
    Object.assign(windowState, { messages: combinedMessages, start: windowStart, end: windowEnd,
      visibleIndexes: [...visibleIndexes].sort((a, b) => a - b) });
    conversationWindows.set(chatId, windowState);
    const visibleMessages = windowState.visibleIndexes.map((index) => combinedMessages[index]);
    // Scrolling a run's first message out of the render window must not move its portrait.
    const starts = windowState.visibleIndexes.map(i => isMessageGroupStart(combinedMessages[i], combinedMessages[i - 1]));
    const newRows = [];
    messagesById.clear();

    if (!sameConversation) {
      releaseObservedMedia(messageArea);
      messageArea.replaceChildren();
      syncEarlierMessagesControl(chatId, windowStart, payload.next_before);
      const batch = document.createDocumentFragment();
      visibleMessages.forEach((message, index) => {
        batch.append(messageRow(message, payload.chat.kind, starts[index]));
      });
      messageArea.append(batch);
    } else {
      messageArea.querySelector('.empty-conversation')?.remove();
      messageArea.querySelector('.conversation-placeholder')?.remove();
      const earlierControl = syncEarlierMessagesControl(chatId, windowStart, payload.next_before);
      const existingRows = new Map();
      const existingByClientId = new Map();
      for (const row of messageArea.querySelectorAll('.message-row[data-message-id], .message-row[data-outbox-client-id]')) {
        if (row.dataset.messageId !== undefined) existingRows.set(row.dataset.messageId, row);
        if (row.dataset.outboxClientId !== undefined) existingByClientId.set(row.dataset.outboxClientId, row);
      }
      const desiredIds = new Set(visibleMessages.map((message) => String(message.id)));
      // Keep the optimistic row as a cursor target until its server ID is
      // applied. Moving an already ordered row detaches it during its entrance.
      if (existingByClientId.size) {
        for (const message of visibleMessages) {
          const pending = message.client_id && existingByClientId.get(message.client_id);
          if (pending && !existingRows.has(String(message.id))) desiredIds.add(pending.dataset.messageId);
        }
      }
      const skipDateDividers = (node) => {
        // Rows about to leave the window are not insertion targets. Skipping
        // them keeps selected text, editors and players attached in place.
        while (node && (node.classList.contains('date-divider') || node.classList.contains('conversation-window-spacer')
          || (node.classList.contains('message-row') && !desiredIds.has(node.dataset.messageId)))) node = node.nextSibling;
        return node;
      };
      let cursor = skipDateDividers(earlierControl ? earlierControl.nextSibling : messageArea.firstChild);
      visibleMessages.forEach((message, index) => {
        const id = String(message.id);
        let existing = existingRows.get(id);
        let settledOptimistic = false;
        if (!existing && message.client_id && existingByClientId.has(message.client_id)) {
          existing = existingByClientId.get(message.client_id);
          existingRows.delete(existing.dataset.messageId);
          settledOptimistic = true;
        }
        const sourceIndex = windowState.visibleIndexes[index];
        const showIdentity = starts[index];
        const contentSignature = messageSignature(message);
        let row = existing;
        if (settledOptimistic && !message.attachment && !message.media && existing.dataset.messageGroupStart === String(showIdentity)) {
          syncMessageRowState(existing, message, payload.chat.kind, contentSignature);
        } else if (!existing || existing.dataset.messageSignature !== contentSignature || existing.dataset.messageGroupStart !== String(showIdentity)) {
          row = messageRow(message, payload.chat.kind, showIdentity, contentSignature);
          if (existing) {
            const replacesCursor = existing === cursor;
            retainMessageAvatar(existing, row, message);
            retainMessageMedia(existing, row, message);
            releaseObservedMedia(existing);
            existing.replaceWith(row);
            if (replacesCursor) cursor = row;
          } else newRows.push(row);
        } else syncMessageRowState(existing, message, payload.chat.kind, contentSignature);
        row.classList.toggle('is-window-retained', false);
        row.classList.toggle('is-window-protected', sourceIndex < windowStart || sourceIndex >= windowEnd);
        if (row !== cursor) messageArea.insertBefore(row, cursor);
        cursor = skipDateDividers(row.nextSibling);
      });
      existingRows.forEach((row, id) => {
        if (!desiredIds.has(id)) {
          // A playing voice message keeps the same media element outside the window.
          if ([...row.querySelectorAll('audio, video')].some((media) => !media.paused && !media.ended)) {
            row.classList.add('is-window-retained');
          } else { releaseObservedMedia(row); row.remove(); }
        }
      });
    }

    syncConversationDateDividers(visibleMessages);
    syncConversationWindowSpacers(windowState);
    syncLaterMessagesControl(chatId, payload.next_after);
    // Moving an existing node with insertBefore may reset the browser's Range.
    if (savedSelection?.anchorNode?.isConnected && savedSelection.focusNode?.isConnected
      && (selection.anchorNode !== savedSelection.anchorNode || selection.anchorOffset !== savedSelection.anchorOffset
        || selection.focusNode !== savedSelection.focusNode || selection.focusOffset !== savedSelection.focusOffset)) {
      selection.setBaseAndExtent(savedSelection.anchorNode, savedSelection.anchorOffset,
        savedSelection.focusNode, savedSelection.focusOffset);
    }
    if (activeEditor?.isConnected && document.activeElement !== activeEditor) {
      activeEditor.focus({ preventScroll: true });
      if (editorSelection) activeEditor.setSelectionRange(...editorSelection);
    }

    if (!combinedMessages.length) {
      const empty = make('div', 'empty-conversation');
      const emptyIcon = make('span');
      emptyIcon.innerHTML = iconMarkup(payload.chat.saved ? 'star' : payload.chat.feed_key ? 'feed' : 'chat');
      empty.append(emptyIcon,
        make('strong', '', payload.chat.saved ? tr('Ваше личное пространство', 'Your private space') : payload.chat.feed_key ? tr('Ожидаем свежую подборку', 'Waiting for fresh posts') : tr('Начните разговор', 'Start a conversation')),
        make('p', '', payload.chat.saved ? tr('Сохраняйте сообщения, заметки и файлы для себя.', 'Keep messages, notes and files for yourself.') : payload.chat.feed_key ? tr('Новые публикации появятся здесь автоматически.', 'New posts will appear here automatically.') : tr('Первое сообщение останется в истории чата.', 'The first message will stay in this chat history.')));
      messageArea.append(empty);
    }
    setRenderedChatId(chatId);
    syncMessageMap?.(payload.chat, confirmed);
    restoreInlineMessageDraft(chatId, { focus: Boolean(activeEditor) });
    if (sameConversation) settleRemoteTyping(payload.chat.id, confirmed, previousLastId);
    setLastMessageId(latestConfirmedMessageId(confirmed));
    const restoredStoredViewport = restoreStoredConversationViewport(chatId);
    if (restoredStoredViewport) { /* reload has already positioned the chat at its end */ }
    else if (isLoadingEarlier()) { /* revealEarlierMessages restores the exact visual anchor */ }
    else if (payload.focus_message_id && !preserveScroll) { /* openChat positions the requested source after render */ }
    else if (!preserveScroll) scrollConversationToEnd(false);
    else if (nearBottom) scrollConversationToEnd(newRows.length > 0, { preserveMotion: true });
    else restoreReadingAnchor(anchor, oldTop);
    observeConversationGeometry();
    syncConversationJumpBottom();
    if (!isLoadingEarlier() && nearBottom) animateMessages(newRows);
    const elapsed = Date.now() - renderStarted;
    // Include layout in the cost of mounting rows. A receipt-only refresh
    // or a single attachment is not a useful estimate for a history jump.
    const mountedCount = sameConversation ? newRows.length : visibleMessages.length;
    if (mountedCount >= 4) {
      if (!windowState.typicalHeight && elapsed >= 16) measureConversationWindow(chatId);
      windowState.recentRowCost = Math.max(elapsed / mountedCount, (windowState.recentRowCost || 0) * 0.75);
      if (isLoadingEarlier() && elapsed >= 16) windowState.lastHistoryPaint = window.performance?.now();
    }
    // Use observed rendering cost, not a device model or OS version. Expire
    // the hint so one expensive attachment cannot penalize a whole session.
    if (elapsed >= 50) windowState.slowRenderUntil = renderStarted + 5000;
    recordUiMetric('ui_render_ms', mobileLayoutPreference.matches ? 'mobile' : 'desktop', elapsed);
  };

  return { renderMessages, projectMessages };
};
})();
