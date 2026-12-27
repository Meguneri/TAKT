(() => {
'use strict';

window.TaktConversationPagination = ({
  getNavigationEpoch, getActiveChatId, setLoadingEarlier, conversationCache, conversationRenderStart,
  conversationRenderChunkSize, historyPageRequests, historyLoadErrors, laterHistoryPageRequests, laterHistoryLoadErrors,
  syncEarlierMessagesControl, syncLaterMessagesControl, requestStartupJson, mergeHistoryPage, mergeFocusedHistoryPage,
  captureReadingAnchor, restoreReadingAnchor, messageArea, rememberConversation, renderMessages, showToast, tr,
}) => {
  const loadEarlierHistory = async (chatId, getPrependCount = () => conversationRenderChunkSize) => {
    const initial = conversationCache.get(chatId);
    const epoch = getNavigationEpoch();
    if (!initial?.next_before || historyPageRequests.get(chatId)?.epoch === epoch) return;
    const pending = { epoch }; historyPageRequests.set(chatId, pending); historyLoadErrors.delete(chatId);
    syncEarlierMessagesControl(chatId, conversationRenderStart.get(chatId), initial.next_before);
    try {
      const page = await requestStartupJson(`/api/chats/${chatId}/messages?peek=1&before=${initial.next_before}&limit=80`);
      if (Number(getActiveChatId()) !== chatId || epoch !== getNavigationEpoch()) return;
      const current = conversationCache.get(chatId);
      if (!current || current.focus_message_id !== initial.focus_message_id
          || current.next_before !== initial.next_before) return;
      const oldStart = conversationRenderStart.get(chatId) || 0;
      const startId = current.messages[oldStart]?.id;
      const incoming = { ...page, focus_message_id: current.focus_message_id };
      const merged = current.focus_message_id ? mergeFocusedHistoryPage(current, incoming) : mergeHistoryPage(current, incoming);
      // Capture the reading position after the request: the user may have scrolled meanwhile.
      const anchor = captureReadingAnchor(), top = messageArea.scrollTop;
      const startIndex = merged.messages.findIndex((message) => message.id === startId);
      // Do not discard the lower edge if the reader left the top while waiting.
      const prepend = top > 140 ? 0 : getPrependCount(chatId);
      conversationRenderStart.set(chatId, Math.max(0, startIndex - prepend));
      rememberConversation(merged, { persist: false });
      setLoadingEarlier(true);
      try { renderMessages(merged, true); restoreReadingAnchor(anchor, top); }
      finally { setLoadingEarlier(false); }
    } catch (error) {
      if (error?.name !== 'AbortError' && Number(getActiveChatId()) === chatId && epoch === getNavigationEpoch()) {
        historyLoadErrors.add(chatId); showToast(tr('Не удалось загрузить историю. Нажмите «Повторить».', 'Could not load history. Press Retry.'));
      }
    } finally {
      if (historyPageRequests.get(chatId) === pending) historyPageRequests.delete(chatId);
      if (Number(getActiveChatId()) === chatId && epoch === getNavigationEpoch()) {
        syncEarlierMessagesControl(chatId, conversationRenderStart.get(chatId), conversationCache.get(chatId)?.next_before);
      }
    }
  };

  const loadLaterHistory = async (chatId) => {
    const initial = conversationCache.get(chatId);
    const epoch = getNavigationEpoch();
    if (!initial?.focus_message_id || !initial.next_after || laterHistoryPageRequests.get(chatId)?.epoch === epoch) return;
    const pending = { epoch }; laterHistoryPageRequests.set(chatId, pending); laterHistoryLoadErrors.delete(chatId);
    syncLaterMessagesControl(chatId, initial.next_after);
    try {
      const page = await requestStartupJson(`/api/chats/${chatId}/messages?peek=1&after=${initial.next_after}&limit=80`);
      if (Number(getActiveChatId()) !== chatId || epoch !== getNavigationEpoch()) return;
      const current = conversationCache.get(chatId);
      if (!current || Number(current.focus_message_id) !== Number(initial.focus_message_id)
          || Number(current.next_after) !== Number(initial.next_after)) return;
      const merged = mergeFocusedHistoryPage(current, { ...page, focus_message_id: current.focus_message_id });
      rememberConversation(merged, { persist: false });
      renderMessages(merged, true);
    } catch (error) {
      if (error?.name !== 'AbortError' && Number(getActiveChatId()) === chatId && epoch === getNavigationEpoch()) {
        laterHistoryLoadErrors.add(chatId);
        showToast(tr('Не удалось загрузить следующие сообщения. Нажмите «Повторить».', 'Could not load newer messages. Press Retry.'));
      }
    } finally {
      if (laterHistoryPageRequests.get(chatId) === pending) laterHistoryPageRequests.delete(chatId);
      if (Number(getActiveChatId()) === chatId && epoch === getNavigationEpoch()) {
        syncLaterMessagesControl(chatId, conversationCache.get(chatId)?.next_after);
      }
    }
  };

  return { loadEarlierHistory, loadLaterHistory };
};
})();
