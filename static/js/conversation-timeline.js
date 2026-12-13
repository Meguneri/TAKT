(() => {
'use strict';

// One history window owns pagination, mounted rows, date markers and cached views.
window.TaktConversationTimeline = ({
  navigation, messageArea, chatPanel, dateScrollIndicator, make, tr, iconMarkup, getLocale, getState,
  getActiveChatId, getRenderedChatId, getNavigationEpoch, mobileLayoutPreference, getCurrentUser,
  conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart, messagesById,
  releaseConversationEnd, captureConversationViewport, observeFullMedia,
  syncConversationScrollIntent, syncConversationJumpBottom, scheduleConversationViewportCapture,
  calendarDateKey, formatConversationDate, syncHistoryActions, syncPinnedMessages,
  applyOutboxOperations, combineConversationMessages, compareMessagesChronologically, optimisticMessagesByChat, failedSendsByChat,
  captureInlineMessageDraft, readInlineMessageDraft, restoreInlineMessageDraft,
  releaseObservedMedia, messageRow, isMessageGroupStart, syncMessageRowState, messageSignature, retainMessageAvatar, retainMessageMedia,
  settleRemoteTyping, restoreStoredConversationViewport, scrollConversationToEnd, observeConversationGeometry,
  animateMessages, recordUiMetric, requestStartupJson, showToast, persistConversationSnapshot, requestJson,
}) => {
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

  const { syncEarlierMessagesControl, syncLaterMessagesControl, revealEarlierMessages, bindHistoryScroll } = window.TaktConversationHistoryControls({
    messageArea, dateScrollIndicator, make, tr, getChatId: getActiveChatId, getNavigationEpoch,
    historyPageRequests, historyLoadErrors, laterHistoryPageRequests, laterHistoryLoadErrors,
    conversationCache, conversationRenderStart, conversationRenderChunkSize, isLoadingEarlier,
    setLoadingEarlier, followsEnd,
    loadEarlierHistory: (chatId) => loadEarlierHistory(chatId), loadLaterHistory: (chatId) => loadLaterHistory(chatId),
    releaseConversationEnd, captureReadingAnchor: () => captureReadingAnchor(),
    restoreReadingAnchor: (...args) => restoreReadingAnchor(...args), renderMessages: (...args) => renderMessages(...args),
    scheduleConversationWindow: () => scheduleConversationWindow(), syncConversationScrollIntent, syncConversationJumpBottom,
    syncConversationDateIndicator: () => syncConversationDateIndicator(), scheduleConversationViewportCapture,
  });

  const { syncConversationDateDividers, syncConversationDateIndicator } = window.TaktConversationDates({
    messageArea, dateScrollIndicator, getLocale, calendarDateKey, formatConversationDate, make,
  });

  const { captureReadingAnchor, restoreReadingAnchor, normalizeConversationWindowStart,
    measureConversationWindow, syncConversationWindowSpacers, scheduleConversationWindow } = window.TaktConversationWindow({
    messageArea, conversationWindows, conversationCache, conversationRenderStart,
    conversationRenderLimit, conversationRenderChunkSize, make, renderMessages: (...args) => renderMessages(...args),
    getActiveChatId, getRenderedChatId, isClosing: () => Boolean(chatPanel.finishClose),
    isLoadingEarlier, setLoadingEarlier,
  });

  const { renderMessages } = window.TaktConversationRender({
    messageArea, messagesById, conversationRenderStart, conversationWindows, conversationRenderLimit, conversationRenderChunkSize,
    getRenderedChatId, setRenderedChatId,
    getLastMessageId: () => navigation.lastMessageId, setLastMessageId: value => { navigation.lastMessageId = value; },
    followsEnd, isLoadingEarlier,
    syncHistoryActions,
    syncPinnedMessages, applyOutboxOperations, captureReadingAnchor, restoreReadingAnchor, measureConversationWindow,
    combineConversationMessages, optimisticMessagesByChat, failedSendsByChat, normalizeConversationWindowStart,
    captureInlineMessageDraft,
    readInlineMessageDraft,
    restoreInlineMessageDraft, releaseObservedMedia,
    syncEarlierMessagesControl, syncLaterMessagesControl, syncConversationDateDividers, syncConversationWindowSpacers,
    messageRow, isMessageGroupStart, syncMessageRowState, messageSignature, retainMessageAvatar, retainMessageMedia,
    settleRemoteTyping, latestConfirmedMessageId: (messages) => latestConfirmedMessageId(messages),
    restoreStoredConversationViewport, scrollConversationToEnd, observeConversationGeometry, syncConversationJumpBottom,
    animateMessages, recordUiMetric, mobileLayoutPreference, make, tr, iconMarkup,
  });

  const { mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary, mergePendingMessagePreviews, latestConfirmedMessageId } = window.TaktConversationHistory({
    compareMessagesChronologically, getCurrentUser,
  });

  const { loadEarlierHistory, loadLaterHistory } = window.TaktConversationPagination({
    getNavigationEpoch, getActiveChatId,
    setLoadingEarlier, conversationCache, conversationRenderStart,
    conversationRenderChunkSize, historyPageRequests, historyLoadErrors, laterHistoryPageRequests, laterHistoryLoadErrors,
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
    messageArea, mobileLayoutPreference, captureInlineMessageDraft,
    captureConversationViewport, releaseObservedMedia, observeFullMedia,
    scheduleConversationViewportCapture, syncConversationJumpBottom,
    persistConversationSnapshot, requestJson, mergePendingMessagePreviews, mergeHistoryPage,
  });

  return {
    renderMessages, mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary,
    mergePendingMessagePreviews, latestConfirmedMessageId, loadEarlierHistory, loadLaterHistory,
    discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm, bindHistoryScroll,
    revealEarlierMessages, isLoadingEarlier,
  };
};
})();
