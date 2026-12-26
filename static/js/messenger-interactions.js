(() => {
'use strict';

window.TaktMessengerActions = ({
  settingsCommands, conversationCommands, messageInput, handlePinterestAction, getCall, callDialog,
  openAppDialog, configureCallDialog, toggleCallTrack, closeFloatingMenus, startOutgoingCall, acceptIncomingCall,
  endCurrentCall, closeMediaViewer, navigateMediaViewer, viewerFavoriteItem, toggleMediaFavorite, downloadViewerMedia,
  toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
}) => {
  const commands = Object.assign(Object.create(null), settingsCommands, conversationCommands, {
    'call': () => { if (getCall()) openAppDialog(callDialog); else configureCallDialog(null, false, true); },
    'toggle-call-audio': () => { toggleCallTrack('audio'); },
    'toggle-call-video': () => { toggleCallTrack('video'); },
    'video-call': () => { closeFloatingMenus(); if (getCall()) openAppDialog(callDialog); else configureCallDialog(null, false, true); },
    'start-audio-call': () => { void startOutgoingCall('audio'); },
    'start-video-call': () => { void startOutgoingCall('video'); },
    'accept-call': () => { void acceptIncomingCall(); },
    'end-call': () => { void endCurrentCall(); },
    'close-media-viewer': () => { closeMediaViewer(); },
    'viewer-previous': () => { navigateMediaViewer(-1); },
    'viewer-next': () => { navigateMediaViewer(1); },
    'viewer-favorite': () => { const item = viewerFavoriteItem(); if (item) void toggleMediaFavorite(item); },
    'viewer-download': () => { void downloadViewerMedia(); },
    'viewer-toggle-play': () => { toggleViewerVideoPlayback(); },
    'viewer-toggle-mute': () => { toggleViewerMute(); },
    'viewer-video-retry': () => { retryViewerVideo(); },
    'viewer-video-fullscreen': () => { openViewerVideoFullscreen(); },
  });
  const composerOnlyCommands = new Set(['reply', 'reply-message', 'menu-reply', 'cancel-reply']);
  return (action, target, event) => {
    if (!action || (messageInput.disabled && composerOnlyCommands.has(action))) return;
    if (handlePinterestAction(action, target)) return;
    commands[action]?.(target, event);
  };
};

window.TaktMessengerInteractions = ({
  app, getMenuMessage, messagesById, mobileLayoutPreference,
  handleComposerAttachmentClick, forwardToChat, favoriteItemFromControl, toggleMediaFavorite,
  isSwipeGeneratedPreviewClick, safeInlineVideoUrl, playYoutubeCard, openMediaViewer, navigateToSource, closeSummary,
  toggleReaction, closeFloatingMenus, handleMessageTap, handleReportAction, handleInviteAction, updateMember, endSession,
  addPinterestToDraft, isPinterestActive, closePinterestSpace, switchView, setInboxFilter,
  closeSearch, navigateToChat, handleAction, setAuthMode, saveReminder, attachmentPopover, startRecording, dismissMobileKeyboard,
  fileInput, handleMediaPickerClick, addPerson, selectedReplyFragment, openMessageMenu, claimChatCardContextMenu,
  openChatCardMenu, themeChoices, mobileThemeChoices, messageColorChoices, launcherIconChoices, handleMediaPickerKey,
  getSessionGeneration, getSourceResultsContext, getActiveChatId, showToast, tr,
}) => {
  const openInboxSource = async (card) => {
    const chatId = Number(card.dataset.chatId);
    const messageId = Number(card.dataset.inboxMessageId);
    const generation = getSessionGeneration();
    const pending = navigateToSource('inbox', chatId, messageId, () => {
      if (isPinterestActive()) closePinterestSpace();
    });
    const source = getSourceResultsContext();
    // A failed history request returns null. A superseded one returns undefined.
    if (await pending !== null || generation !== getSessionGeneration()
      || source !== getSourceResultsContext() || Number(getActiveChatId()) !== chatId) return;
    const fallback = await navigateToChat(chatId);
    if (fallback && generation === getSessionGeneration() && Number(getActiveChatId()) === chatId) {
      showToast(tr('Сообщение недоступно. Открыт чат.', 'Message unavailable. Opened the chat.'));
    }
  };

  const openCard = (card) => card.dataset.inboxMessageId
    ? openInboxSource(card) : navigateToChat(Number(card.dataset.chatId));

  let pendingPicker = null;
  const openAttachmentPicker = button => {
    if (pendingPicker) return;
    dismissMobileKeyboard();
    const photo = button.dataset.attachment === 'photo';
    fileInput.dataset.asFile = String(!photo);
    fileInput.accept = photo ? 'image/*,video/*' : '';
    if (document.documentElement.dataset.nativePlatform !== 'android') {
      attachmentPopover.hidden = true;
      fileInput.click();
      return;
    }

    const hint = button.querySelector('small');
    const previous = hint.textContent;
    const finish = () => {
      if (pendingPicker !== finish) return;
      pendingPicker = null;
      clearTimeout(timer);
      fileInput.removeEventListener('change', finish);
      fileInput.removeEventListener('cancel', finish);
      document.removeEventListener('visibilitychange', finish);
      window.removeEventListener('blur', finish);
      attachmentPopover.hidden = true;
      button.removeAttribute('aria-busy');
      hint.textContent = previous;
    };
    pendingPicker = finish;
    button.setAttribute('aria-busy', 'true');
    hint.textContent = photo ? tr('Открываем галерею…', 'Opening gallery…') : tr('Открываем файлы…', 'Opening files…');
    fileInput.addEventListener('change', finish);
    fileInput.addEventListener('cancel', finish);
    document.addEventListener('visibilitychange', finish);
    window.addEventListener('blur', finish);
    // Some WebViews omit cancel. Never leave the action locked in that case.
    const timer = setTimeout(finish, 3000);
    // The synthetic input click is inside this action, not an outside menu click.
    const keepOpen = event => event.stopPropagation();
    fileInput.addEventListener('click', keepOpen);
    try { fileInput.click(); } // Keep Android's transient user activation.
    catch { finish(); showToast(tr('Не удалось открыть выбор файла', 'Could not open the file picker')); }
    finally { fileInput.removeEventListener('click', keepOpen); }
  };

  const bindMessengerInteractions = () => {
    app.addEventListener('click', (event) => {
      if (handleComposerAttachmentClick(event)) return;
      const forwardTarget = event.target.closest('[data-forward-chat-id]');
      if (forwardTarget) { void forwardToChat(Number(forwardTarget.dataset.forwardChatId)); return; }
      const favoriteButton = event.target.closest('.giphy-favorite[data-favorite-id]');
      if (favoriteButton) {
        const item = favoriteItemFromControl(favoriteButton);
        if (item) void toggleMediaFavorite(item);
        return;
      }
      const mediaTrigger = event.target.closest('[data-open-media]');
      const swipedPreview = mediaTrigger || event.target.closest('a.message-link-preview');
      if (swipedPreview && isSwipeGeneratedPreviewClick(event, swipedPreview.closest('.message-row[data-message-id]'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (mediaTrigger) {
        if (event.shiftKey && mediaTrigger.dataset.mediaKind === 'video' && mediaTrigger.closest('.message-row') && !mobileLayoutPreference.matches) {
          const url = safeInlineVideoUrl(new URL(mediaTrigger.dataset.mediaUrl, window.location.href).href);
          if (url) { playYoutubeCard(mediaTrigger.closest('figure') || mediaTrigger, url, true); }
        } else openMediaViewer(mediaTrigger);
        return;
      }
      const summarySource = event.target.closest('[data-summary-message-id]');
      if (summarySource) {
        const chatId = Number(summarySource.dataset.chatId);
        const messageId = Number(summarySource.dataset.summaryMessageId);
        void navigateToSource('summary', chatId, messageId, closeSummary);
        return;
      }
      const reaction = event.target.closest('[data-message-reaction], [data-quick-reaction]');
      if (reaction) {
        const messageId = Number(reaction.dataset.messageId || getMenuMessage()?.id);
        if (messageId) void toggleReaction(messageId, reaction.dataset.messageReaction || reaction.dataset.quickReaction);
        closeFloatingMenus(); return;
      }
      if (handleMessageTap(event)) return;
      const reportAction = event.target.closest('[data-report-action]');
      if (reportAction) { handleReportAction(reportAction); return; }
      const inviteAction = event.target.closest('[data-invite-action]');
      if (inviteAction) { handleInviteAction(inviteAction); return; }
      const memberAction = event.target.closest('[data-member-action]');
      if (memberAction) { void updateMember(memberAction); return; }
      const sessionButton = event.target.closest('[data-session-id]');
      if (sessionButton) { endSession(sessionButton.dataset.sessionId); return; }
      const viewButton = event.target.closest('[data-view]');
      const pinterestChat = event.target.closest('[data-pinterest-chat-id]');
      if (pinterestChat) { void addPinterestToDraft(Number(pinterestChat.dataset.pinterestChatId)); return; }
      if (viewButton) { if (isPinterestActive()) closePinterestSpace(); switchView(viewButton.dataset.view); }
      const filter = event.target.closest('[data-filter]');
      if (filter) setInboxFilter(filter.dataset.filter);
      const actionTarget = event.target.closest('[data-action]');
      const chatCard = event.target.closest('.inbox-card[data-chat-id], .view-card[data-chat-id], button[data-chat-id]');
      if (chatCard && !actionTarget && !event.target.closest('details')) {
        closeSearch();
        void openCard(chatCard);
      }
      if (actionTarget?.dataset.action === 'attach' && pendingPicker) { pendingPicker(); return; }
      handleAction(actionTarget?.dataset.action, actionTarget, event);
      const authTab = event.target.closest('[data-auth-mode]');
      if (authTab) setAuthMode(authTab.dataset.authMode);
      const laterOption = event.target.closest('[data-later-option]');
      if (laterOption) saveReminder(laterOption);
      const attachment = event.target.closest('[data-attachment]');
      if (attachment) {
        if (pendingPicker) return;
        if (attachment.dataset.attachment === 'voice') {
          attachmentPopover.hidden = true;
          void startRecording();
        } else openAttachmentPicker(attachment);
        return;
      }
      handleMediaPickerClick(event);
      const person = event.target.closest('[data-person-username]');
      if (person) addPerson(person.dataset.personUsername);
    });

    app.addEventListener('contextmenu', (event) => {
      const message = event.target.closest('.message-row[data-message-id]');
      if (message && !event.target.closest('[data-inline-message-editor], input, textarea, select, video, audio, [contenteditable="true"]')) {
        // A right click may extend an existing text selection before the
        // contextmenu event fires. It must still open Takt's message actions;
        // selected text remains available to copy with the keyboard.
        if (mobileLayoutPreference.matches && selectedReplyFragment(messagesById.get(String(message.dataset.messageId)))) return;
        event.preventDefault();
        openMessageMenu(message, { x: event.clientX, y: event.clientY });
        return;
      }
      const card = event.target.closest('.view-card[data-chat-id]');
      if (!card) return;
      event.preventDefault();
      if (!claimChatCardContextMenu(card)) return;
      openChatCardMenu(card, { x: event.clientX, y: event.clientY });
    });

    app.addEventListener('keydown', (event) => {
      const focusedChatCard = event.target.closest?.('.view-card[data-chat-id]:not(.is-saved)');
      if (!event.defaultPrevented && !event.isComposing && focusedChatCard && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
        event.preventDefault();
        openChatCardMenu(focusedChatCard);
        return;
      }
      const themeChoice = event.target.closest?.('[data-theme-choice], [data-mobile-theme-choice]');
      if (themeChoice && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const choices = themeChoice.matches('[data-mobile-theme-choice]') ? mobileThemeChoices : themeChoices;
        const currentIndex = choices.indexOf(themeChoice);
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
          : (currentIndex + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + choices.length) % choices.length;
        choices[nextIndex].focus();
        return;
      }
      const messageColorChoice = event.target.closest?.('[data-message-color-choice]');
      if (messageColorChoice && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const currentIndex = messageColorChoices.indexOf(messageColorChoice);
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? messageColorChoices.length - 1
          : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + messageColorChoices.length) % messageColorChoices.length;
        messageColorChoices[nextIndex].focus();
        return;
      }
      const launcherIconChoice = event.target.closest?.('[data-launcher-icon-choice]');
      if (launcherIconChoice && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const currentIndex = launcherIconChoices.indexOf(launcherIconChoice);
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? launcherIconChoices.length - 1
          : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + launcherIconChoices.length) % launcherIconChoices.length;
        launcherIconChoices[nextIndex].focus();
        return;
      }
      if (handleMediaPickerKey(event)) return;
      const card = event.target.closest?.('.inbox-card[data-chat-id], .view-card[data-chat-id]');
      // Structural chat ids on message rows/editors are not navigation controls.
      // Native buttons retain their own keyboard activation and click handling.
      if (event.defaultPrevented || event.isComposing || !card || event.target !== card
        || event.target.closest('[data-action]') || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      void openCard(card);
    });
  };

  return { bindMessengerInteractions, openInboxSource };
};
})();
