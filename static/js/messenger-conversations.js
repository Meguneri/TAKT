(() => {
'use strict';

window.TaktMessengerConversations = (runtime) => {
  const {
    getLocale, tr, app, chatPanel, headerAvatar, headerName, headerStatus, profileTrigger, typingIndicatorLabel,
    headerMenu, getState, getActiveChatId, getView, list, laterDialog, ui, getSessionGeneration, openAppDialog,
    attention, filterRow, caughtUp, getInboxFilter, make, iconMarkup, getNavigationEpoch, listHeader, title, eyebrow,
    settingsDialog, profilePopover, pinterestEntry, mobileLayoutPreference, navigation, messageArea, messagesById,
    motionPreference, getCurrentUser, pinnedMessageBar, pinnedListDialog, pinnedMessageIds, dateScrollIndicator,
    getRenderedChatId, conversationCache, conversationCacheLimit, conversationDirty, conversationWindows,
    conversationRenderStart, messageInput, conversationJumpBottom, manuallyUnreadChats,
  } = runtime.context;
  const {
    setAvatar, conversationCanMarkRead, showToast, requestJson, messageSummaryText, captureListAvatars,
    reuseListAvatar, makeAvatar, chatCardMediaPreview, animateCollection, playMotion, releaseObservedMedia,
    extractMessageLinks, firstMessageUrl, replyLinkPresentation, appendHotsText, hasHotsEmoji, compactMediaPreview,
    compactMessagePreviewText, messageAttachmentAlbum, messageAttachment, providerMedia, previewableAttachmentKind,
    isGeneratedAlbumBody, messageLinkPreview, attachmentUploadState, canReachServer, releaseConversationEnd,
    captureConversationViewport, observeFullMedia, syncConversationScrollIntent, hasActiveEndMotion, syncConversationJumpBottom,
    scheduleConversationViewportCapture, retainMessageMedia, restoreStoredConversationViewport,
    scrollConversationToEnd, observeConversationGeometry, animateMessages, recordUiMetric, requestStartupJson,
    setChatPanelOpen, stopTyping, clearConversationViewport, animateConversationClose, motionValue,
    animateConversation, writeConversationViewport, checkConnection,
  } = runtime.shell;
  const {
    remoteTypingByChat, syncAppBadge, syncTabNotification, syncFeedNotificationControl, applyOutboxOperations, outboxOperationsByChat,
    optimisticMessagesByChat, failedSendsByChat, persistConversationSnapshot, clearReply, renderComposerAttachments,
    syncComposerState, persistDraft, applyDraft, focusComposer, acknowledgeConversationRead,
    confirmReadWhileComposing, scheduleRealtimeRefresh,
  } = runtime.data;

  const { formatTime, calendarDateKey, formatConversationDate } = window.TaktDateFormatting({ getLocale, tr });

  const { formatPresence, activeRemoteTypers, refreshHeaderStatus, settleRemoteTyping, scheduleTypingExpiry, syncOpenChatChrome } =
    window.TaktConversationPresence({
      app, chatPanel, headerAvatar, headerName, headerStatus, profileTrigger, typingIndicatorLabel, headerMenu,
      remoteTypingByChat, tr, formatTime, setAvatar, getLocale,
      getState, getChatId: getActiveChatId, getView,
      syncChatCardStatus: (id) => syncChatCardStatus(id), syncVisibleChatCardStatuses: () => syncVisibleChatCardStatuses(),
      conversationCanMarkRead, closeReadInboxItems: (...args) => closeReadInboxItems(...args),
      syncAppBadge: () => syncAppBadge(), syncTabNotification, syncFeedNotificationControl: (chat) => syncFeedNotificationControl(chat),
    });

  const { formatReminder, openLater, markDone, restoreInboxItem, clearInbox, saveReminder,
    syncAttentionIndicator, closeReadInboxItems } = window.TaktInboxActions({
    app, list, laterDialog, tr, getState, getChatId: getActiveChatId, getMenuMessage: () => ui.menuMessage,
    getLocale, getSessionGeneration, showToast, requestJson, openAppDialog, requestAppConfirmation: runtime.context.requestAppConfirmation,
    loadState: (renderCurrent) => runtime.account.loadState(renderCurrent),
  });

  const { renderInbox } = window.TaktInboxList({
    app, list, attention, filterRow, caughtUp, getState,
    getInboxFilter, getActiveChatId, getSourceResultsContext: () => getSourceResultsContext(),
    make, tr, formatTime, formatReminder, messageSummaryText, iconMarkup,
    captureListAvatars, reuseListAvatar, syncAttentionIndicator,
  });

  const { renderChats, renderSpaces, renderFeeds, renderCalls, syncChatCardStatus, syncVisibleChatCardStatuses, bindFeedVisibility, subscribeFeed } = window.TaktConversationList({
    app, list, getState, getCurrentView: getView, getLocale,
    getNavigationEpoch, getActiveChatId,
    make, makeAvatar, tr, formatTime, formatPresence, activeRemoteTypers, iconMarkup, chatCardMediaPreview,
    captureListAvatars, reuseListAvatar, syncAttentionIndicator, requestJson, showToast,
    loadState: (renderCurrent) => runtime.account.loadState(renderCurrent), navigateToChat: (chatId) => navigateToChat(chatId),
  });

  const { switchView, syncNavigationSemantics, bindSettingsNavigation } = window.TaktViewNavigation({
    app, list, listHeader, title, eyebrow, attention, filterRow, caughtUp, settingsDialog, profilePopover, pinterestEntry,
    mobileLayoutPreference, getView, setView: (view) => { navigation.currentView = view; },
    isPinterestActive: () => runtime.dialogs.isPinterestActive(), renderInbox, renderChats, renderSpaces, renderFeeds, renderCalls,
    tr, animateCollection, playMotion,
  });

  const { compareMessagesChronologically, combineConversationMessages } = window.TaktMessageOrder();
  const history = window.TaktConversationHistory({compareMessagesChronologically, getCurrentUser});
  const requestHistory = history.historyRequest(requestStartupJson);

  const { messageReactions, animateReactionRemoval } = window.TaktMessageReactions({
    app, messageArea, messagesById, make, tr, setAvatar, motionPreference, releaseObservedMedia,
  });
  const { messageBodyElement, messageSignature, messageAuthorKey, retainMessageAvatar,
    isMessageGroupStart, isMessageGroupStartAfterRow, syncMessageRowState, messageRow } = window.TaktMessageRows({
    make, tr, iconMarkup, getLocale, getCurrentUser,
    getMessageChat: id => getState()?.chats?.find(chat => Number(chat.id) === Number(id || getActiveChatId())),
    isSavedChat: id => Number(id || getActiveChatId()) === Number(getState()?.chats?.find(chat => chat.saved)?.id),
    setAvatar, formatTime, calendarDateKey, extractMessageLinks, firstMessageUrl, replyLinkPresentation,
    appendHotsText, hasHotsEmoji, compactMediaPreview, compactMessagePreviewText, messageAttachmentAlbum,
    messageAttachment, providerMedia, previewableAttachmentKind, isGeneratedAlbumBody, messageLinkPreview,
    attachmentUploadState, canReachServer, messagesById, conversationWindows, messageReactions, animateReactionRemoval,
  });

  const syncMessageMap = window.TaktMessageMap({
    messageArea, getActiveChatId, getRenderedChatId, getSessionGeneration,
    make, tr, formatTime, formatConversationDate,
    jump: (id, trigger) => jumpToReplySource(id, trigger),
  });

  const { renderPinnedList, syncPinnedMessages } = window.TaktPinnedMessages({
    app, pinnedMessageBar, pinnedListDialog, pinnedMessageIds, getPinnedMessages: () => ui.activePinnedMessages,
    setPinnedMessages: messages => { ui.activePinnedMessages = messages; },
    make, compactMessagePreviewText, formatTime, tr,
  });

  const {
    renderMessages, mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary,
    mergePendingMessagePreviews, latestConfirmedMessageId, loadEarlierHistory, loadLaterHistory,
    discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm, bindHistoryScroll,
    revealEarlierMessages, isLoadingEarlier, appendConversationDateDivider,
  } = window.TaktConversationTimeline({
    navigation, messageArea, chatPanel, dateScrollIndicator, make, tr, iconMarkup, getLocale, getState,
    getActiveChatId, getRenderedChatId, getNavigationEpoch, mobileLayoutPreference,
    store: {conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart, messagesById},
    viewport: {
      releaseConversationEnd, captureConversationViewport, syncConversationScrollIntent, hasActiveEndMotion, syncConversationJumpBottom,
      scheduleConversationViewportCapture, restoreStoredConversationViewport, scrollConversationToEnd, observeConversationGeometry,
    },
    calendarDateKey, formatConversationDate, syncHistoryActions: (...args) => syncHistoryActions(...args), syncPinnedMessages,
    history, combineConversationMessages,
    outbox: {
      applyOutboxOperations, hasOutboxOperations: id => outboxOperationsByChat.has(id),
      optimisticMessagesByChat, failedSendsByChat,
    },
    // Dialog handlers become available after the conversation layer starts.
    drafts: {
      captureInlineMessageDraft: (...args) => runtime.dialogs.captureInlineMessageDraft(...args),
      readInlineMessageDraft: (...args) => runtime.dialogs.readInlineMessageDraft(...args),
      restoreInlineMessageDraft: (...args) => runtime.dialogs.restoreInlineMessageDraft(...args),
    },
    rows: {syncMessageMap, messageRow, isMessageGroupStart, syncMessageRowState, messageSignature, retainMessageAvatar, retainMessageMedia},
    releaseObservedMedia, observeFullMedia, settleRemoteTyping, animateMessages, recordUiMetric,
    requestStartupJson: requestHistory, showToast, persistConversationSnapshot, requestJson: history.historyRequest(requestJson),
  });

  const { syncActiveConversationCard, renderNoActiveChat, closeActiveConversation, openChat, refreshAfterChatRemoval } = window.TaktConversationLifecycle({
    navigation, discardConversationView, conversationWindows, conversationRenderStart, loadState: (render) => runtime.account.loadState(render),
    getState, getView, syncMessageMap, closeDisputeAnalysis: () => runtime.dialogs.disputeAnalysis?.close(),
    app, list, messageArea, chatPanel, typingIndicatorLabel, messageInput, conversationJumpBottom, pinnedListDialog,
    conversationCache, conversationDirty, messagesById, manuallyUnreadChats, mobileLayoutPreference, motionPreference,
    make, tr, iconMarkup, conversationCanMarkRead, renderInbox, releaseObservedMedia, clearConversationViewCache, clearReply,
    renderComposerAttachments: (...args) => renderComposerAttachments(...args), syncComposerState, setChatPanelOpen,
    noteConversationClose: (...args) => runtime.bindings.noteConversationClose(...args), stopTyping, persistDraft, clearConversationViewport,
    animateConversationClose, cacheConversationView, motionValue, animateConversation, recordUiMetric,
    cancelInlineMessageEdit: (...args) => runtime.dialogs.cancelInlineMessageEdit(...args), syncPinnedMessages, requestJson,
    writeConversationViewport, syncOpenChatChrome, mergeLatestChatSummary, restoreConversationView, renderMessages,
    restoreInlineMessageDraft: (...args) => runtime.dialogs.restoreInlineMessageDraft(...args), observeConversationGeometry, applyDraft,
    focusComposer, suspendConversationWarm, closeReadInboxItems, syncAppBadge, syncTabNotification, acknowledgeConversationRead,
    latestConfirmedMessageId, requestStartupJson: requestHistory, mergeHistoryDelta, mergeHistoryPage, mergePendingMessagePreviews,
    mergeFocusedHistoryPage, rememberConversation, confirmReadWhileComposing,
    warmPeerProfilePreview: (...args) => runtime.dialogs.warmPeerProfilePreview(...args), scrollConversationToEnd,
    focusConversationMessage: (...args) => focusConversationMessage(...args), isSearchSource: (...args) => isSearchSource(...args),
    loadLaterHistory, showToast, checkConnection, scheduleConversationWarm, scheduleRealtimeRefresh,
  });

  const { focusConversationMessage, jumpToReplySource, navigateToSource, navigateToChat,
    isSearchSource, syncHistoryActions, getSourceResultsContext, setSourceResultsContext, clearSearchFocus } = window.TaktMessageNavigation({
    app, messageArea, motionPreference, releaseConversationEnd, getActiveChatId, getSessionGeneration, getNavigationEpoch,
    getRenderedChatId, getCachedFocus: (chatId) => conversationCache.get(chatId)?.focus_message_id,
    isNavigating: () => Boolean(navigation.chatNavigationToken), openChat, showToast, tr,
    isPinterestActive: () => runtime.dialogs.isPinterestActive(), closePinterestSpace: () => runtime.dialogs.closePinterestSpace(),
  });

  return {
    switchView, clearConversationViewCache, suspendConversationWarm, openChat, messageAuthorKey, isLoadingEarlier, messageSignature,
    isMessageGroupStartAfterRow, syncMessageRowState, messageRow, compareMessagesChronologically, appendConversationDateDivider,
    rememberConversation, renderMessages, messageBodyElement, navigateToChat, jumpToReplySource, closeReadInboxItems,
    syncActiveConversationCard, discardConversationView, syncPinnedMessages, mergeLatestChatSummary,
    refreshHeaderStatus, syncChatCardStatus, scheduleTypingExpiry, setSourceResultsContext, formatPresence,
    syncNavigationSemantics, refreshAfterChatRemoval, navigateToSource, clearSearchFocus, formatTime,
    renderNoActiveChat, syncAttentionIndicator, scheduleConversationWarm, bindFeedVisibility, subscribeFeed,
    revealEarlierMessages, loadLaterHistory, closeActiveConversation, getSourceResultsContext, openLater,
    restoreInboxItem, markDone, clearInbox, renderChats, renderPinnedList, renderInbox, saveReminder,
    bindHistoryScroll, syncVisibleChatCardStatuses, bindSettingsNavigation,
  };
};
})();
