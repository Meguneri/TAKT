(() => {
'use strict';

window.TaktMessageNavigation = ({
  app, messageArea, motionPreference, releaseConversationEnd, getActiveChatId, getRenderedChatId,
  getCachedFocus, isNavigating, openChat, showToast, tr, isPinterestActive, closePinterestSpace,
}) => {
  const historyActions = app.querySelector('[data-history-actions]');
  const resultsReturn = app.querySelector('[data-history-return-context]');
  const replyFocusTimers = new WeakMap();
  let searchFocusRow = null;
  let searchFocusTimer = 0;

  const clearSearchFocus = () => {
    window.clearTimeout(searchFocusTimer);
    searchFocusRow?.classList.remove('is-search-focus');
    searchFocusRow = null;
    searchFocusTimer = 0;
  };

  const focusConversationMessage = (row, smooth = true, kind = 'reply') => {
    if (!row) return false;
    releaseConversationEnd();
    row.scrollIntoView({ block: 'center', behavior: smooth && !motionPreference.matches ? 'smooth' : 'auto' });
    if (kind === 'search') {
      const restart = searchFocusRow === row;
      clearSearchFocus();
      if (restart) void row.offsetWidth;
      searchFocusRow = row;
      row.classList.add('is-search-focus');
      searchFocusTimer = window.setTimeout(clearSearchFocus, 1000);
      return true;
    }
    row.classList.remove('is-reply-focus'); void row.offsetWidth; row.classList.add('is-reply-focus');
    window.clearTimeout(replyFocusTimers.get(row));
    replyFocusTimers.set(row, window.setTimeout(() => {
      row.classList.remove('is-reply-focus'); replyFocusTimers.delete(row);
    }, 1400));
    return true;
  };

  const jumpToReplySource = async (replyId, trigger = null) => {
    const targetId = Number(replyId);
    const chatId = Number(getActiveChatId());
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || !chatId) return;
    const existing = messageArea.querySelector(`[data-message-id="${targetId}"]`);
    if (focusConversationMessage(existing)) return;
    trigger?.classList.add('is-loading');
    trigger?.setAttribute('aria-busy', 'true');
    setSourceResultsContext(null);
    const payload = await openChat(chatId, false, true, true, targetId);
    trigger?.classList.remove('is-loading');
    trigger?.removeAttribute('aria-busy');
    if (!payload || Number(getActiveChatId()) !== chatId) return;
    const source = messageArea.querySelector(`[data-message-id="${targetId}"]`);
    if (!focusConversationMessage(source, false)) {
      showToast(tr('Не удалось показать исходное сообщение', 'Could not show the original message'));
    }
  };


  let sourceResultsContext = null;
  const setSourceResultsContext = (context) => { sourceResultsContext = context; };
  const getSourceResultsContext = () => sourceResultsContext;

  const isSearchSource = (chatId, messageId) => (
    sourceResultsContext?.kind === 'search'
    && sourceResultsContext.chatId === chatId
    && sourceResultsContext.messageId === messageId
  );

  const syncHistoryActions = (chatId, focusMessageId) => {
    const hasFocus = Boolean(focusMessageId);
    const sourceMatches = hasFocus && sourceResultsContext?.chatId === Number(chatId)
      && sourceResultsContext.messageId === Number(focusMessageId);
    const showHistoryActions = hasFocus && !(sourceMatches && sourceResultsContext.kind === 'search');
    historyActions?.toggleAttribute('hidden', !showHistoryActions);
    const canReturnToMaterials = sourceMatches && sourceResultsContext.kind === 'shared';
    resultsReturn?.toggleAttribute('hidden', !canReturnToMaterials);
    if (canReturnToMaterials) resultsReturn.textContent = tr('Назад к материалам', 'Back to shared items');
  };

  // A result already in the ordinary mounted history can be reached without a
  // context request, replacing the rendered window or changing history cursors.
  const navigateToSource = (kind, chatId, messageId, close) => {
    if (!Number.isSafeInteger(chatId) || chatId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) return;
    setSourceResultsContext(kind === 'summary' ? null : { kind, chatId, messageId });
    if (kind === 'search') syncHistoryActions(chatId, messageId);
    close();
    if (kind === 'search' && Number(getRenderedChatId()) === chatId && Number(getActiveChatId()) === chatId
      && !getCachedFocus(chatId) && !isNavigating()) {
      const row = messageArea.querySelector('.message-row[data-message-id="' + messageId + '"]:not(.is-window-retained)');
      if (focusConversationMessage(row, false, 'search')) return;
    }
    clearSearchFocus();
    return openChat(chatId, false, true, true, messageId);
  };

  const navigateToChat = (chatId, preserveScroll = false) => {
    if (isPinterestActive()) closePinterestSpace();
    clearSearchFocus();
    setSourceResultsContext(null);
    return openChat(chatId, preserveScroll, true, true);
  };

  return { focusConversationMessage, jumpToReplySource, navigateToSource, navigateToChat,
    isSearchSource, syncHistoryActions, getSourceResultsContext, setSourceResultsContext, clearSearchFocus };
};
})();
