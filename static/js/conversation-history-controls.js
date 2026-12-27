(() => {
'use strict';

window.TaktConversationHistoryControls = ({
  messageArea, dateScrollIndicator, make, tr, getChatId, getNavigationEpoch, historyPageRequests, historyLoadErrors,
  laterHistoryPageRequests, laterHistoryLoadErrors, conversationCache, conversationRenderStart, conversationRenderChunkSize,
  getPrependCount = () => conversationRenderChunkSize,
  isLoadingEarlier, setLoadingEarlier, loadEarlierHistory, loadLaterHistory, releaseConversationEnd, captureReadingAnchor,
  restoreReadingAnchor, renderMessages, scheduleConversationWindow, syncConversationScrollIntent, syncConversationJumpBottom,
  syncConversationDateIndicator, scheduleConversationViewportCapture, followsEnd,
}) => {
  const syncEarlierMessagesControl = (chatId, hiddenCount, nextBefore = null) => {
    const existing = messageArea.querySelector('.earlier-messages');
    if (!(hiddenCount > 0) && !nextBefore) {
      existing?.remove();
      return null;
    }
    const control = existing || make('button', 'earlier-messages');
    if (!existing) {
      control.type = 'button';
      control.dataset.action = 'load-earlier-messages';
    }
    if (control.dataset.chatId !== String(chatId)) control.dataset.chatId = String(chatId);
    const pending = nextBefore && historyPageRequests.get(Number(chatId))?.epoch === getNavigationEpoch();
    const failed = historyLoadErrors.has(Number(chatId));
    const disabled = Boolean(pending && !hiddenCount);
    const loadFailed = String(Boolean(!hiddenCount && nextBefore && failed));
    if (control.disabled !== disabled) control.disabled = disabled;
    if (control.dataset.loadFailed !== loadFailed) control.dataset.loadFailed = loadFailed;
    const label = hiddenCount > 0 ? tr(
      `Показать предыдущие сообщения · ${hiddenCount}`,
      `Show earlier messages · ${hiddenCount}`,
    ) : pending ? tr('Загружаем историю…', 'Loading history…')
      : failed ? tr('Повторить загрузку истории', 'Retry loading history')
        : tr('Загрузить предыдущие сообщения', 'Load earlier messages');
    if (control.textContent !== label) control.textContent = label;
    if (!existing) messageArea.prepend(control);
    return control;
  };

  const syncLaterMessagesControl = (chatId, nextAfter = null) => {
    const existing = messageArea.querySelector('.later-messages');
    if (!nextAfter) { existing?.remove(); return; }
    const control = existing || make('button', 'later-messages');
    if (!existing) {
      control.type = 'button';
      control.dataset.action = 'load-later-messages';
    }
    if (control.dataset.chatId !== String(chatId)) control.dataset.chatId = String(chatId);
    const pending = laterHistoryPageRequests.get(Number(chatId))?.epoch === getNavigationEpoch();
    if (control.disabled !== pending) control.disabled = pending;
    const label = pending ? tr('Загружаем следующие сообщения…', 'Loading newer messages…')
      : laterHistoryLoadErrors.has(Number(chatId)) ? tr('Повторить загрузку следующих сообщений', 'Retry loading newer messages')
        : tr('Показать следующие сообщения', 'Show newer messages');
    if (control.textContent !== label) control.textContent = label;
    if (messageArea.lastElementChild !== control) messageArea.append(control);
  };

  const revealEarlierMessages = () => {
    const chatId = Number(getChatId());
    const payload = conversationCache.get(chatId);
    const currentStart = conversationRenderStart.get(chatId);
    if (!payload || !Number.isInteger(currentStart) || isLoadingEarlier()) return;
    if (currentStart <= 0) { void loadEarlierHistory(chatId); return; }
    releaseConversationEnd();
    setLoadingEarlier(true);
    const anchor = captureReadingAnchor();
    const previousHeight = messageArea.scrollHeight;
    const previousTop = messageArea.scrollTop;
    conversationRenderStart.set(chatId, Math.max(0, currentStart - getPrependCount(chatId)));
    try {
      renderMessages(payload, true, false);
      restoreReadingAnchor(anchor, previousTop + Math.max(0, messageArea.scrollHeight - previousHeight));
    } finally {
      window.requestAnimationFrame(() => setLoadingEarlier(false));
    }
  };

  let earlierMessagesFrame = 0;
  let conversationDateHideTimer = 0;
  let conversationDateFrame = 0;
  const bindHistoryScroll = () => messageArea.addEventListener('scroll', () => {
    scheduleConversationWindow();
    const remaining = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight;
    const chatId = Number(getChatId());
    const focusedCursor = conversationCache.get(chatId)?.next_after;
    syncConversationScrollIntent(remaining, focusedCursor);
    if (!conversationDateFrame) conversationDateFrame = window.requestAnimationFrame(() => {
      conversationDateFrame = 0;
      syncConversationJumpBottom();
      syncConversationDateIndicator();
      window.clearTimeout(conversationDateHideTimer);
      conversationDateHideTimer = window.setTimeout(() => { dateScrollIndicator.hidden = true; }, 650);
    });
    scheduleConversationViewportCapture();
    if (focusedCursor && remaining <= 180) void loadLaterHistory(chatId);
    if (earlierMessagesFrame || followsEnd() || messageArea.scrollTop > 140) return;
    const earlierControl = messageArea.querySelector('.earlier-messages');
    if (!earlierControl || earlierControl.disabled || earlierControl.dataset.loadFailed === 'true') return;
    const epoch = getNavigationEpoch();
    const revealWhenSettled = () => {
      earlierMessagesFrame = 0;
      if (Number(getChatId()) !== chatId || getNavigationEpoch() !== epoch || followsEnd() || messageArea.scrollTop > 140) return;
      // A fling into the top spacer mounts its rows over several frames.
      // The browser does not fire a second scroll event at the same scrollTop.
      if (isLoadingEarlier()) {
        earlierMessagesFrame = window.requestAnimationFrame(revealWhenSettled);
        return;
      }
      const control = messageArea.querySelector('.earlier-messages');
      if (control && !control.disabled && control.dataset.loadFailed !== 'true') revealEarlierMessages();
    };
    earlierMessagesFrame = window.requestAnimationFrame(revealWhenSettled);
  }, { passive: true });

  return { syncEarlierMessagesControl, syncLaterMessagesControl, revealEarlierMessages, bindHistoryScroll };
};
})();
