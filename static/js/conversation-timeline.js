(() => {
'use strict';

// One history window owns pagination, mounted rows, date markers and cached views.
window.TaktConversationTimeline = ({
  navigation, messageArea, chatPanel, dateScrollIndicator, make, tr, iconMarkup, getLocale, getState,
  getActiveChatId, getRenderedChatId, getNavigationEpoch, mobileLayoutPreference, history = {},
  store = {}, viewport = {}, outbox, rows, drafts = {},
  releaseObservedMedia, observeFullMedia, calendarDateKey, formatConversationDate,
  syncHistoryActions, syncPinnedMessages, combineConversationMessages, settleRemoteTyping,
  animateMessages, recordUiMetric, requestStartupJson, showToast, persistConversationSnapshot, requestJson,
}) => {
  const {conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart, messagesById} = store;
  const {releaseConversationEnd, captureConversationViewport, syncConversationScrollIntent, hasActiveEndMotion, syncConversationJumpBottom,
    scheduleConversationViewportCapture, restoreStoredConversationViewport, scrollConversationToEnd, observeConversationGeometry} = viewport;
  const historyPageRequests = new Map();
  const laterHistoryPageRequests = new Map();
  const historyLoadErrors = new Set();
  const laterHistoryLoadErrors = new Set();
  const conversationRenderChunkSize = 18;
  // A phone can keep the previous and current chunk mounted without laying
  // out an extra dozen rows on every jump. Taller layouts need more overscan.
  const phoneLimit = Math.max(window.innerWidth, window.innerHeight) <= 900
    ? 2 * conversationRenderChunkSize : 48;
  const conversationRenderLimit = mobileLayoutPreference.matches ? phoneLimit : 72;
  let loadingEarlierMessages = false;
  const isLoadingEarlier = () => loadingEarlierMessages;
  const setLoadingEarlier = (value) => { loadingEarlierMessages = value; };
  const followsEnd = () => navigation.conversationFollowsEnd;
  const setRenderedChatId = (value) => { navigation.renderedChatId = value; };

  const {mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary,
    mergePendingMessagePreviews, latestConfirmedMessageId} = history;
  const paging = {historyPageRequests, historyLoadErrors, laterHistoryPageRequests, laterHistoryLoadErrors,
    conversationCache, conversationRenderStart, conversationRenderChunkSize, getNavigationEpoch, setLoadingEarlier};
  const getPrependCount = chatId => conversationWindows.get(chatId)?.prependCount ?? conversationRenderChunkSize;
  const { syncEarlierMessagesControl, syncLaterMessagesControl, revealEarlierMessages, bindHistoryScroll } = window.TaktConversationHistoryControls({
    ...paging, messageArea, dateScrollIndicator, make, tr, getChatId: getActiveChatId, isLoadingEarlier, followsEnd,
    getPrependCount, loadEarlierHistory: (chatId) => loadEarlierHistory(chatId, getPrependCount),
    loadLaterHistory: (chatId) => loadLaterHistory(chatId),
    releaseConversationEnd, captureReadingAnchor: () => captureReadingAnchor(),
    restoreReadingAnchor: (...args) => restoreReadingAnchor(...args), renderMessages: (...args) => renderMessages(...args),
    scheduleConversationWindow: () => scheduleConversationWindow(), syncConversationScrollIntent, syncConversationJumpBottom,
    syncConversationDateIndicator: () => syncConversationDateIndicator(), scheduleConversationViewportCapture,
  });

  const { appendConversationDateDivider, syncConversationDateDividers, syncConversationDateIndicator } = window.TaktConversationDates({
    messageArea, dateScrollIndicator, getLocale, calendarDateKey, formatConversationDate, make,
  });

  const { captureReadingAnchor, restoreReadingAnchor, normalizeConversationWindowStart,
    measureConversationWindow, syncConversationWindowSpacers, scheduleConversationWindow } = window.TaktConversationWindow({
    messageArea, conversationWindows, conversationCache, conversationRenderStart,
    conversationRenderLimit, conversationRenderChunkSize, make, renderMessages: (...args) => renderMessages(...args),
    getActiveChatId, getRenderedChatId, isClosing: () => Boolean(chatPanel.finishClose),
    isLoadingEarlier, setLoadingEarlier, followsEnd, hasActiveEndMotion,
  });

  const { renderMessages } = window.TaktConversationRender({
    messageArea, messagesById, conversationRenderStart, conversationWindows, conversationRenderLimit, conversationRenderChunkSize,
    getRenderedChatId, setRenderedChatId,
    getLastMessageId: () => navigation.lastMessageId, setLastMessageId: value => { navigation.lastMessageId = value; },
    followsEnd, isLoadingEarlier,
    syncHistoryActions,
    syncPinnedMessages, captureReadingAnchor, restoreReadingAnchor, measureConversationWindow,
    combineConversationMessages, normalizeConversationWindowStart, releaseObservedMedia, ...outbox, ...drafts, ...rows,
    syncEarlierMessagesControl, syncLaterMessagesControl, syncConversationDateDividers, syncConversationWindowSpacers,
    settleRemoteTyping, latestConfirmedMessageId,
    restoreStoredConversationViewport, scrollConversationToEnd, observeConversationGeometry, syncConversationJumpBottom,
    animateMessages, recordUiMetric, mobileLayoutPreference, make, tr, iconMarkup,
  });

  const { loadEarlierHistory, loadLaterHistory } = window.TaktConversationPagination({
    ...paging, getActiveChatId,
    syncEarlierMessagesControl, syncLaterMessagesControl, requestStartupJson, mergeHistoryPage, mergeFocusedHistoryPage,
    captureReadingAnchor, restoreReadingAnchor, messageArea, rememberConversation: (...args) => rememberConversation(...args),
    renderMessages, showToast, tr,
  });

  const { discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm } = window.TaktConversationCache({
    getState, getActiveChatId,
    getRenderedChatId, setRenderedChatId,
    followsEnd, setFollowsEnd: (value) => { navigation.conversationFollowsEnd = value; },
    getForegroundRequests: () => navigation.foregroundHistoryRequests,
    conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart,
    messageArea, chatPanel, mobileLayoutPreference, captureInlineMessageDraft: drafts.captureInlineMessageDraft,
    captureConversationViewport, releaseObservedMedia, observeFullMedia,
    scheduleConversationViewportCapture, syncConversationJumpBottom,
    persistConversationSnapshot, requestJson, mergePendingMessagePreviews, mergeHistoryPage,
  });

  return {
    renderMessages, mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary,
    mergePendingMessagePreviews, latestConfirmedMessageId, loadEarlierHistory, loadLaterHistory,
    discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm, bindHistoryScroll,
    revealEarlierMessages, isLoadingEarlier, appendConversationDateDivider,
  };
};
})();
