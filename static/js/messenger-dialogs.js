(() => {
'use strict';

window.TaktMessengerDialogs = (runtime) => {
  const {
    app, chatPanel, peerProfileDialog, getState, getActiveChatId, tr, openAppDialog, conversationCache, conversationDirty, packagedMac,
    pinterestEntry, profilePopover, messageInput, getSessionGeneration, make, mobileLayoutPreference, getCurrentUser,
    session, getLocale, iconMarkup, manuallyUnreadChats, ui, formatSize, mediaViewer, peopleInput, newChatForm,
    newChatDialog, messageArea, chatCardMenu, messageMenu, headerMenu, messagesById, pinnedMessageIds,
    requestAppConfirmation, reportForm, reportError, reportDialog, groupModeration, getUserId, groupDialog,
    memberList, memberAddForm, getNavigationEpoch, navigation, settingsDialog, callState, headerName, headerAvatar,
    callAvatar, callStatus, callTitle, localVideo, remoteVideo, callDialog, dismissedCallIds,
  } = runtime.context;
  const {
    getMediaPreviewEpoch, showToast, setAvatar, requestJson, attachmentPreviewUrl, cachedMediaPreview,
    rememberMediaPreview, loadImageSource, downloadViewerMedia, makeAvatar, openStandaloneMedia,
    isAvatarImage, attachmentPreviewImage, attachmentPreviewLabel, previewableAttachmentKind, attachmentPlaybackUrl,
    attachmentViewUrl, imageAttachmentType, mediaFavoriteKey, applyMediaSpoiler, extractMessageLinks,
    getViewerSource, closeMediaViewer, waitForClientOperation, compactMediaPreview, animateCollection, showPopover,
    hidePopover, hasSelectedTextWithin, syncFavoriteMessageMenu, clearMobileMessageSelection, playMotion,
    releaseConversationEnd,
  } = runtime.shell;
  const {
    messageTextLimit, messageTextLength, scheduleDraftSave, uploadAttachment, showReplyTarget, dismissMobileKeyboard,
    withReactionState, enqueueOutboxOperation, applyOutboxOperations, removeConversationMessage,
  } = runtime.data;
  const {
    setSourceResultsContext, formatPresence, openChat, syncNavigationSemantics, navigateToChat,
    refreshAfterChatRemoval, navigateToSource, clearSearchFocus, switchView, syncMessageRowState,
    rememberConversation, syncPinnedMessages, messageBodyElement, messageRow, formatTime,
  } = runtime.conversations;

  const { openPeerProfile, resetPeerProfile, loadPeerProfilePreview, warmPeerProfilePreview,
    invalidatePeerProfilePages, togglePeerBlock, getPeerAvatarDetails, getPeerWriteChatId } = window.TaktPeerProfile({
    app, chatPanel, peerProfileDialog, getState, getActiveChatId,
    getMediaPreviewEpoch,
    setSourceResultsContext,
    tr, showToast, setAvatar, formatPresence, openAppDialog, requestJson, openChat,
    loadState: (renderCurrent) => runtime.account.loadState(renderCurrent), conversationCache,
    sharedAttachments: (...args) => sharedAttachments(...args), renderSharedItems: (...args) => renderSharedItems(...args),
    attachmentPreviewUrl, cachedMediaPreview, rememberMediaPreview, loadImageSource, downloadViewerMedia,
  });

  const { isPinterestActive, closePinterestSpace, resetPinterestSession, addPinterestToDraft, handlePinterestAction, bindPinterestSpace } = window.TaktPinterestSpace({
    app, packagedMac, pinterestEntry, profilePopover, messageInput, messageTextLimit,
    getState: () => session.cachedStartupPending || session.outboxSessionPaused || session.accountSwitchPending || session.restoredOwnerPending ? null : getState(),
    getChatId: getActiveChatId, getSessionGeneration,
    syncNavigationSemantics, navigateToChat, make, makeAvatar, openAppDialog, messageTextLength, scheduleDraftSave, tr, showToast,
  });

  const rippleSavedCard = (avatar) => {
    const card = avatar.closest('.view-card.is-saved');
    if (!card?.isConnected || document.hidden || runtime.context.motionPreference.matches) return;
    const bounds = card.getBoundingClientRect(), icon = avatar.getBoundingClientRect();
    const x = icon.left + icon.width / 2 - bounds.left - card.clientLeft;
    const y = icon.top + icon.height / 2 - bounds.top - card.clientTop;
    const radius = Math.ceil(Math.hypot(Math.max(x, card.clientWidth - x), Math.max(y, card.clientHeight - y)) * 1.5);
    const clip = make('span', 'saved-card-ripple');
    clip.setAttribute('aria-hidden', 'true');
    const wave = make('span', 'saved-card-wave');
    Object.assign(wave.style, {width: radius*2+'px', height: radius*2+'px', left: x-radius+'px', top: y-radius+'px'});
    clip.append(wave);
    card.append(clip);
    avatar.animate([{scale:'1'}, {scale:'1.17', offset:.32}, {scale:'.97', offset:.76}, {scale:'1'}], {duration:320});
    const ripple = wave.animate([
      {transform:'scale(.05)', opacity:.95},
      {opacity:1, offset:.62},
      {transform:'scale(1)', opacity:0},
    ], {duration:540, easing:'cubic-bezier(.18,.55,.32,1)'});
    ripple.onfinish = ripple.oncancel = () => clip.remove();
  };

  const { openForwardDialog, closeForwardDialog, forwardToChat, canSaveMessage, syncSavedAction, saveMessage } = window.TaktMessageForwarding({
    app, getState, make, makeAvatar, formatPresence, tr, openAppDialog, getActiveChatId, getSessionGeneration, conversationDirty,
    onSaved: (message, source) => {
      if (document.hidden) return;
      const origin = source ? source() : messageArea.querySelector(`.message-row[data-message-id="${message.id}"] .message-bubble`);
      if (!origin?.isConnected || !origin.animate || origin.closest('[hidden], [inert]')) return;
      const from = origin.getBoundingClientRect();
      const viewer = origin.closest('dialog[open]');
      if (!from.width || from.bottom < 0 || from.top > innerHeight || (!viewer && mediaViewer.open)) return;
      const reduced = runtime.context.motionPreference.matches;
      if (viewer) {
        const button = viewer.querySelector('[data-viewer-save].is-saved');
        if (!reduced) button?.animate([{scale:'1'}, {scale:'1.18'}, {scale:'1'}], {duration:300});
        return;
      }
      const saved = !reduced && !mobileLayoutPreference.matches && app.querySelector('.view-card.is-saved .avatar');
      const to = saved ? saved.getBoundingClientRect() : null;
      const star = make('span', 'saved-message-flight');
      star.innerHTML = iconMarkup('star');
      if (!to?.width || to.top < 0 || to.bottom > innerHeight
        || !saved.closest('.view-card').contains(document.elementFromPoint(to.left + to.width/2, to.top + to.height/2))) {
        star.className = 'saved-message-confirmation';
        star.setAttribute('role', 'status');
        star.setAttribute('aria-label', tr('В избранном', 'In Saved Messages'));
        origin.append(star);
        if (!reduced) star.animate([{scale:'.48', opacity:0}, {scale:'1.15', offset:.6}, {scale:'1', opacity:1}], {duration:260});
        window.setTimeout(() => star.remove(), 1500);
        return;
      }
      star.setAttribute('aria-hidden', 'true');
      const x = from.left + from.width/2, y = (Math.max(0, from.top) + Math.min(innerHeight, from.bottom))/2;
      const dx = to.left + to.width/2 - x, dy = to.top + to.height/2 - y;
      star.style.left = (x - 11) + 'px'; star.style.top = (y - 11) + 'px';
      document.body.append(star);
      const lift = Math.min(65, y * .4, Math.abs(dx) * .2);
      const path = Array.from({length: 17}, (_, index) => {
        const t = index / 16;
        const arc = 4 * t * (1 - t);
        const transform = `translate(${dx*t}px, ${dy*t - lift*arc}px) scale(${.72 + .45*arc})`;
        return {transform, opacity:.88 + .12*arc};
      });
      const flight = star.animate(path, {duration:510, easing:'cubic-bezier(.27,.12,.58,.9)'});
      flight.oncancel = () => star.remove();
      flight.onfinish = () => {
        star.remove();
        rippleSavedCard(saved);
      };
    },
    requestJson, loadState: (renderCurrent) => runtime.account.loadState(renderCurrent), navigateToChat, showToast,
  });

  const { openProfileSettings, closeProfileSettings, chooseProfileAvatar, viewProfileAvatar, syncCurrentUserUI,
    closeAvatarCrop, applyAvatarCrop, removeProfileAvatar } = window.TaktProfileSettings({
    app, profilePopover, mobileLayoutPreference, getCurrentUser,
    updateCurrentUser(user) {
      session.serverState.current_user = user;
      syncCurrentUserUI(user);
    },
    requestJson, openAppDialog, openStandaloneMedia, isAvatarImage, setAvatar, tr, showToast,
  });

  const { openTrash, closeTrash, moveChatToTrash, restoreTrashedChat, deleteTrashedChat } = window.TaktChatTrash({
    app, getLocale, getState, getSessionGeneration, profilePopover,
    make, makeAvatar, iconMarkup, tr, requestJson, openAppDialog, showToast,
    closeChatCardMenu: () => closeChatCardMenu(), clearManualUnread: (chatId) => manuallyUnreadChats.delete(chatId),
    refreshAfterChatRemoval, loadState: (renderCurrent) => runtime.account.loadState(renderCurrent),
  });

  const { startRecording, cancelVoiceRecording } = window.TaktVoiceRecording({
    app, tr, showToast, uploadAttachment, getChatId: getActiveChatId,
    getState, getEpoch: () => ui.recordingOwnerEpoch, getLocale,
  });

  const { sharedAttachments, renderSharedItems, openShared, resetSharedMaterials } = window.TaktSharedMaterials({
    app, getState, getLocale, getActiveChatId,
    make, tr, iconMarkup, requestJson, openAppDialog, closeFloatingMenus: () => closeFloatingMenus(),
    attachmentPreviewUrl, attachmentPreviewImage, attachmentPreviewLabel, previewableAttachmentKind,
    attachmentPlaybackUrl, attachmentViewUrl, imageAttachmentType, mediaFavoriteKey,
    loadImageSource, applyMediaSpoiler, formatSize, extractMessageLinks, downloadViewerMedia,
    navigateToSource: (chatId, messageId, close) => navigateToSource('shared', chatId, messageId, close),
  });

  const resetSharedContext = () => {
    resetPinterestSession();
    clearSearchFocus();
    setSourceResultsContext(null);
    globalThis.TaktTextFormatting?.reset();
    globalThis.TaktMessageSelection?.reset();
    invalidatePeerProfilePages();
    if (mediaViewer.open && getViewerSource()?.closest('[data-shared-dialog], [data-peer-profile-dialog]')) closeMediaViewer();
    resetSharedMaterials();
    resetPeerProfile();
  };

  const { openSearch, closeSearch, resetSearch, revokeSearchAccess, isMessageSearchShortcut, messageSearchChatScope } = window.TaktMessageSearch({
    app, getState, getLocale, getActiveChatId,
    make, makeAvatar, tr, requestJson, waitForClientOperation, compactMediaPreview, attachmentPreviewLabel,
    openAppDialog, closeFloatingMenus: () => closeFloatingMenus(),
    navigateToSource: (chatId, messageId, close) => navigateToSource('search', chatId, messageId, close),
    openSearchChat: (chatId) => { switchView('chats'); return navigateToChat(chatId); },
    openPeopleSearch: (query) => openNewChat(query),
  });

  const { addPerson, openNewChat, closeNewChat, bindNewChatForm } = window.TaktPeoplePicker({
    app, peopleInput, newChatForm, newChatDialog, openAppDialog, make, makeAvatar, tr, requestJson, animateCollection, showToast,
    loadState: (render) => runtime.account.loadState(render), navigateToChat, switchView, getSessionGeneration,
  });

  const { toggleHeaderMenu, closeHeaderMenu, openChatCardMenu, closeChatCardMenu, selectedReplyFragment,
    openMessageMenu, closeMessageMenu, closeFloatingMenus, takeMenuReplySelection } = window.TaktConversationMenus({
    app, messageArea, messageInput, chatCardMenu, messageMenu, headerMenu, messagesById, pinnedMessageIds,
    getState, getActiveChatId, canSaveMessage, syncSavedAction,
    onChatMenu: chatId => { ui.menuChatId = chatId; }, onMessageMenu: message => { ui.menuMessage = message; },
    showPopover, hidePopover, showReplyTarget, scheduleDraftSave, hasSelectedTextWithin,
    isEditableOwnMessage: message => isEditableOwnMessage(message), syncFavoriteMessageMenu,
    mobileLayoutPreference, clearMobileMessageSelection, dismissMobileKeyboard, tr,
  });
  const disputeAnalysis = window.TaktDisputeUI?.createChatController({
    app, messageArea, messagesById, getState, getActiveChatId, request: requestJson, openDialog: openAppDialog, tr,
  });

  const { toggleReaction, updatePinnedMessage, deleteSelectedMessage, copyMessageToClipboard,
    openReportMessage, closeReportMessage, bindMessageReport } = window.TaktMessageActions({
    getState, getChatId: getActiveChatId, getSessionGeneration,
    getMenuMessage: () => ui.menuMessage, messagesById, messageArea, conversationCache, withReactionState, syncMessageRowState,
    playMotion, enqueueOutboxOperation, applyOutboxOperations, requestAppConfirmation, removeConversationMessage,
    closeFloatingMenus, requestJson, rememberConversation, syncPinnedMessages, previewableAttachmentKind, attachmentViewUrl,
    tr, showToast, reportForm, reportError, openAppDialog, reportDialog,
  });

  const { bindMessageShortcuts, handleMessageTap, pressMobileMessage, cancelPendingMobileMessageTap } = window.TaktMessageShortcuts({
    app, messageArea, mobileLayoutPreference, messagesById, getChatId: getActiveChatId,
    allowsMobileMessageTap: (row) => runtime.bindings.allowsMobileMessageTap(row),
    hasSelectedTextWithin, clearMobileMessageSelection, toggleReaction, openMessageMenu,
  });

  const { readInlineMessageDraft, captureInlineMessageDraft, markInlineMessageDraftDeleted, restoreInlineMessageDraft,
    cancelInlineMessageEdit, isEditableOwnMessage, startInlineMessageEdit, latestEditableOwnMessage, resetInlineEditDrafts } = window.TaktInlineMessageEdit({
    getState, getActiveChatId, messageArea, messagesById, mobileLayoutPreference,
    messageTextLength, messageTextLimit, messageBodyElement, messageRow, enqueueOutboxOperation, releaseConversationEnd,
    closeFloatingMenus, make, tr, iconMarkup, showToast,
  });

  const { loadGroupModeration, resetGroupModeration, handleReportAction, handleInviteAction } = window.TaktGroupModeration({
    app, groupModeration, getGroupContext: () => getOpenGroupContext(), getLocale,
    make, tr, formatTime, requestJson, openChat, showToast,
  });

  const { openSummary, closeSummary } = window.TaktChatSummary({
    app, getActiveChatId, getUserId,
    getLocale, make, tr, formatTime, openAppDialog, closeFloatingMenus, requestJson,
  });

  const { openGroup, updateMember, createInvite, leaveGroup, bindGroupMembers, getOpenGroupContext, syncGroupPolicy } = window.TaktGroupMembers({
    app, groupDialog, memberList, memberAddForm, groupModeration, getChatId: getActiveChatId,
    getSessionGeneration, getNavigationEpoch,
    getUserId, clearActiveChat: () => { navigation.activeChatId = null; },
    closeFloatingMenus, openAppDialog, loadGroupModeration, resetGroupModeration, make, makeAvatar, tr, showToast, requestJson, requestAppConfirmation,
    loadState: (render) => runtime.account.loadState(render), bootAuthenticated: (...args) => runtime.account.bootAuthenticated(...args),
  });

  const { openSessions, closeSessions, endSession } = window.TaktAccountSessions({
    app, profilePopover, settingsDialog, requestJson, openAppDialog, make, tr, formatTime, showToast, requestAppConfirmation, getSessionGeneration,
  });

  const { startOutgoingCall, showIncomingCall, acceptIncomingCall, endCurrentCall, cleanupCall,
    pollCallSignals, toggleCallTrack, switchCallDevice, refreshCallDevices, configureCallDialog } = window.TaktCallController({
    state: callState, playSound: runtime.shell.playSound,
    app, headerName, headerAvatar, callAvatar, callStatus, callTitle, localVideo, remoteVideo, callDialog, dismissedCallIds, openAppDialog, setAvatar, showToast, loadState: (...args) => runtime.account.loadState(...args), tr, make, requestJson, waitForClientOperation
  });

  return {
    isPinterestActive, closeFloatingMenus, selectedReplyFragment, takeMenuReplySelection,
    markInlineMessageDraftDeleted, restoreInlineMessageDraft, invalidatePeerProfilePages, pollCallSignals,
    captureInlineMessageDraft, readInlineMessageDraft, disputeAnalysis, cancelInlineMessageEdit,
    warmPeerProfilePreview, closePinterestSpace, cancelVoiceRecording, syncCurrentUserUI, resetSharedContext,
    showIncomingCall, resetInlineEditDrafts, endCurrentCall, resetSearch, revokeSearchAccess, resetSharedMaterials, bindPinterestSpace,
    bindMessageShortcuts, openProfileSettings, closeProfileSettings, chooseProfileAvatar, viewProfileAvatar,
    closeAvatarCrop, applyAvatarCrop, removeProfileAvatar, openSessions, closeSessions, openSearch, openShared,
    openNewChat, closeNewChat, openTrash, closeTrash, openPeerProfile, getPeerAvatarDetails, loadPeerProfilePreview,
    getPeerWriteChatId, togglePeerBlock, closeForwardDialog, openMessageMenu, closeChatCardMenu, openChatCardMenu,
    moveChatToTrash, restoreTrashedChat, deleteTrashedChat, openForwardDialog, canSaveMessage, syncSavedAction, saveMessage, copyMessageToClipboard,
    updatePinnedMessage, openReportMessage, startInlineMessageEdit, deleteSelectedMessage, toggleHeaderMenu, closeHeaderMenu,
    openSummary, openGroup, syncGroupPolicy, closeSummary, closeReportMessage, createInvite, leaveGroup, handlePinterestAction,
    configureCallDialog, toggleCallTrack, startOutgoingCall, acceptIncomingCall, pressMobileMessage,
    cancelPendingMobileMessageTap, forwardToChat, toggleReaction, handleMessageTap, handleReportAction,
    handleInviteAction, updateMember, endSession, addPinterestToDraft, closeSearch, startRecording, addPerson,
    bindMessageReport, bindGroupMembers, bindNewChatForm, latestEditableOwnMessage, switchCallDevice,
    refreshCallDevices, isMessageSearchShortcut, messageSearchChatScope, closeMessageMenu, cleanupCall,
  };
};
})();
