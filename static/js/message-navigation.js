(() => {
'use strict';

window.TaktMessageNavigation = ({
  app, messageArea, motionPreference, releaseConversationEnd, getActiveChatId, getRenderedChatId,
  getCachedFocus, getSessionGeneration, getNavigationEpoch, isNavigating, openChat, showToast, tr, isPinterestActive, closePinterestSpace,
}) => {
  const historyActions = app.querySelector('[data-history-actions]');
  const latestReturn = app.querySelector('[data-history-return]');
  const resultsReturn = app.querySelector('[data-history-return-context]');
  const replyFocusTimers = new WeakMap();
  let replyReturn = null;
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

  let fragmentTimer = 0;
  const clearFragment = () => {
    if (!fragmentTimer) return;
    window.clearTimeout(fragmentTimer);
    fragmentTimer = 0;
    CSS.highlights.delete('takt-reply');
  };

  // A quote stores the text but not its offset. Never guess which occurrence
  // was selected or expose a spoiler. Highlight without modifying the body.
  const highlightFragment = (source, phrase) => {
    if (!phrase?.trim() || !globalThis.CSS?.highlights || !globalThis.Highlight) return;
    const body = source.querySelector('.message-body');
    if (!body || body.querySelector('img, .text-format-spoiler')) return;
    const text = body.textContent;
    const start = text.indexOf(phrase);
    if (start < 0 || start !== text.lastIndexOf(phrase)) return;
    const end = start + phrase.length;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let offset = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const limit = offset + node.length;
      if (start >= offset && start < limit) range.setStart(node, start - offset);
      if (end <= limit) {
        range.setEnd(node, end - offset);
        CSS.highlights.set('takt-reply', new Highlight(range));
        fragmentTimer = window.setTimeout(clearFragment, 2400);
        return;
      }
      offset = limit;
    }
  };

  const clearReplyReturn = () => {
    clearFragment();
    if (!replyReturn) return;
    replyReturn.button.remove();
    replyReturn = null;
    if (latestReturn.hidden) historyActions.hidden = true;
  };

  // Keep just the last reply ID. Opening an older history window can unmount its entire row.
  const offerReplyReturn = (chatId, messageId, keyboard) => {
    const generation = getSessionGeneration();
    const epoch = getNavigationEpoch();
    const current = () => generation === getSessionGeneration() && epoch === getNavigationEpoch()
      && Number(getActiveChatId()) === chatId && Number(getRenderedChatId()) === chatId;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-return history-return-context';
    button.dataset.historyReturnReply = '';
    button.textContent = tr('К ответу', 'Back to reply');
    button.addEventListener('click', () => {
      if (replyReturn?.button !== button) return;
      if (!current()) { clearReplyReturn(); return; }
      void jumpToReplySource(messageId, button);
    });
    replyReturn = {button, current};
    historyActions.append(button);
    syncHistoryActions(chatId, getCachedFocus(chatId));
    if (keyboard) button.focus({preventScroll: true});
  };

  const jumpToReplySource = async (replyId, trigger = null) => {
    const targetId = Number(replyId);
    const chatId = Number(getActiveChatId());
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || !chatId) return;
    const quote = trigger?.closest?.('.message-quote[data-reply-id]');
    const fragment = quote?.querySelector('.is-fragment > .message-quote-copy > .message-quote-text');
    const phrase = fragment && !fragment.querySelector('img') ? fragment.textContent : '';
    const originId = Number(quote?.closest('.message-row[data-message-id]')?.dataset.messageId);
    const returning = trigger === replyReturn?.button;
    const keyboard = trigger?.matches?.(':focus-visible');
    const selector = `.message-row[data-message-id="${targetId}"]:not(.is-window-retained)`;
    let source = !isNavigating() && messageArea.querySelector(selector);
    if (!source) {
      const generation = getSessionGeneration();
      trigger?.classList.add('is-loading');
      trigger?.setAttribute('aria-busy', 'true');
      setSourceResultsContext(null);
      const request = openChat(chatId, false, true, true, targetId);
      const epoch = getNavigationEpoch();
      const payload = await request;
      trigger?.classList.remove('is-loading');
      trigger?.removeAttribute('aria-busy');
      if (generation !== getSessionGeneration() || epoch !== getNavigationEpoch() || Number(getActiveChatId()) !== chatId) return;
      if (!payload) {
        // A failed request returns null. A superseded request returns undefined.
        if (returning && payload === null) offerReplyReturn(chatId, targetId, keyboard);
        return;
      }
      source = messageArea.querySelector(selector);
      if (!focusConversationMessage(source, false)) {
        showToast(tr('Не удалось показать исходное сообщение', 'Could not show the original message'));
        return;
      }
    } else {
      focusConversationMessage(source);
    }
    clearReplyReturn();
    if (Number.isSafeInteger(originId) && originId > 0 && originId !== targetId) {
      offerReplyReturn(chatId, originId, keyboard);
      highlightFragment(source, phrase);
    } else if (returning && keyboard) {
      source.querySelector('.message-quote[data-reply-id]')?.focus({preventScroll: true});
    }
  };


  let sourceResultsContext = null;
  const setSourceResultsContext = (context) => { clearReplyReturn(); sourceResultsContext = context; };
  const getSourceResultsContext = () => sourceResultsContext;

  const isSearchSource = (chatId, messageId) => (
    sourceResultsContext?.kind === 'search'
    && sourceResultsContext.chatId === chatId
    && sourceResultsContext.messageId === messageId
  );

  const syncHistoryActions = (chatId, focusMessageId) => {
    if (replyReturn && !replyReturn.current()) clearReplyReturn();
    const hasFocus = Boolean(focusMessageId);
    const sourceMatches = hasFocus && sourceResultsContext?.chatId === Number(chatId)
      && sourceResultsContext.messageId === Number(focusMessageId);
    const showHistoryActions = hasFocus && !(sourceMatches && sourceResultsContext.kind === 'search');
    historyActions?.toggleAttribute('hidden', !showHistoryActions && !replyReturn);
    latestReturn?.toggleAttribute('hidden', !showHistoryActions);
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
