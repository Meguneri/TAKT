(() => {
'use strict';

window.TaktConversationCommands = ({
  tr, session, navigation, getView, getMenuChatId, getMenuMessage, getActivePinnedMessages, getDisputeAnalysis,
  subscribeFeed, navigateToChat, composerKey, persistDraft, sendMessage, conversationCache, setSourceResultsContext,
  revealEarlierMessages, loadLaterHistory, openChat, scrollConversationToEnd, closeActiveConversation, openSearch, openShared,
  getSourceResultsContext, openNewChat, closeNewChat, openTrash, closeTrash, openPeerProfile, messagesById, messageInput,
  openStandaloneMedia, getPeerAvatarDetails, peerProfileDialog, loadPeerProfilePreview, getPeerWriteChatId, togglePeerBlock,
  closeForwardDialog, replyFromInbox, replyFromRow, jumpToQuotedMessage, toggleReplyPreview, clearReply, syncComposerState,
  scheduleDraftSave, openLater, restoreInboxItem, markDone, clearInbox, dismissMobileKeyboard, mediaPicker, attachmentPopover,
  hidePopover, togglePopover, openMediaPicker, retryOutboxItem, cancelOutboxItem, discardOutboxItem, enqueueOutboxItem,
  failedSendsByChat, openMessageMenu, chatCardMenu, closeChatCardMenu, openChatCardMenu, requestJson, manuallyUnreadChats,
  forgetAcknowledgedRead, acknowledgeConversationRead, syncAppBadge, syncTabNotification, renderChats, showToast, moveChatToTrash, restoreTrashedChat,
  deleteTrashedChat, replyFromMenu, openForwardDialog, saveMessage, navigateToSource, closeFloatingMenus, copyMessageToClipboard, updatePinnedMessage,
  pinnedMessageIds, pinnedListDialog, renderPinnedList, openAppDialog, jumpToReplySource, pinnedMessageBar, openReportMessage,
  getFavoriteMedia, mediaFavoriteKey, favoriteItem, toggleMediaFavorite, startInlineMessageEdit, cancelInlineMessageEdit,
  deleteSelectedMessage, headerMenu, positionPopover, openSummary, openGroup, closeSummary, groupDialog, closeReportMessage,
  createInvite, leaveGroup,
}) => {
  const pendingLegacyRetries = new Set();
  const refreshChatCards = () => {
    const view = getView();
    if (view === 'chats' || view === 'spaces') renderChats(view === 'spaces');
  };
  const retryKey = (chatId, row) => [session.startupViewGeneration, chatId, row.dataset.messageId].join(':');
  const forgetFailedRow = (chatId, row) => {
    const remaining = (failedSendsByChat.get(chatId) || []).filter(message => String(message.id) !== row.dataset.messageId);
    if (remaining.length) failedSendsByChat.set(chatId, remaining); else failedSendsByChat.delete(chatId);
    row.remove();
  };

  return {
    'subscribe-feed': (target) => { void subscribeFeed(target.dataset.feedKey); return; },
    'open-feed': (target) => { void navigateToChat(Number(target.dataset.chatId)); },
    'retry-composer-save': (target) => {
      if (target.dataset.retryKey !== composerKey(navigation.activeChatId)) return;
      if (target.dataset.retrySend === 'true') void sendMessage();
      else void persistDraft().catch(() => {});
      return;
    },
    'load-earlier-messages': () => { revealEarlierMessages(); return; },
    'load-later-messages': () => { void loadLaterHistory(Number(navigation.activeChatId)); return; },
    'jump-to-bottom': () => {
      if (conversationCache.get(Number(navigation.activeChatId))?.focus_message_id) {
        setSourceResultsContext(null);
        void openChat(navigation.activeChatId, false, true, true, 0);
      } else scrollConversationToEnd(true);
      return;
    },
    'mobile-back': () => { closeActiveConversation(); },
    'search': () => { openSearch(); },
    'search-chat': () => { openSearch(navigation.activeChatId); },
    'shared-materials': () => { openShared(); },
    'peer-shared-materials': (target) => { peerProfileDialog.close(); openShared(Number(target.dataset.sharedChatId)); },
    'latest-messages': () => { setSourceResultsContext(null); void openChat(navigation.activeChatId, false, true, true, 0); },
    'return-to-results': () => { if (!(getSourceResultsContext()?.kind === 'shared')) return; openShared(); },
    'new-chat': () => { openNewChat(); },
    'close-new-chat': () => { closeNewChat(); },
    'trash': target => { openTrash(target); },
    'close-trash': () => { closeTrash(); },
    'open-peer-profile': (target) => {
      const messageId = target.dataset.profileMessageId;
      openPeerProfile(messageId ? messagesById.get(String(messageId)) : null);
    },
    'view-peer-avatar': () => { openStandaloneMedia(getPeerAvatarDetails()); },
    'close-peer-profile': () => { peerProfileDialog.close(); },
    'peer-profile-retry': () => { void loadPeerProfilePreview(); },
    'peer-profile-write': () => {
      const chatId = getPeerWriteChatId();
      if (chatId && session.serverState?.chats.some(chat => Number(chat.id) === chatId && !chat.trashed_at && !chat.removed_at)) {
        peerProfileDialog.close();
        if (chatId === Number(navigation.activeChatId)) messageInput.focus({preventScroll: true});
        else void navigateToChat(chatId);
      }
    },
    'toggle-block': () => { void togglePeerBlock(); },
    'close-forward': () => { closeForwardDialog(); },
    'reply': (target) => { void replyFromInbox(target); },
    'reply-message': (target) => { replyFromRow(target); },
    'jump-reply': (target) => { jumpToQuotedMessage(target); },
    'open-saved-source': async (target) => {
      const message = messagesById.get(target.closest('.message-row')?.dataset.messageId);
      const chats = session.serverState?.chats || [];
      if (!message?.forward || message.deleted || message.chat_id !== navigation.activeChatId
        || !chats.some(chat => chat.id === message.chat_id && chat.saved)) return;
      const source = message.forward;
      if (!chats.some(chat => chat.id === source.chat_id && !chat.trashed_at && !chat.removed_at)) {
        showToast(tr('Оригинал недоступен', 'Original unavailable'));
        return;
      }
      const generation = session.startupViewGeneration;
      const pending = navigateToSource('saved', source.chat_id, source.id, closeFloatingMenus);
      const epoch = navigation.historyNavigationEpoch;
      // A cached copy may outlive its source. Do not override a later navigation or account switch.
      if (await pending !== null || generation !== session.startupViewGeneration
        || epoch !== navigation.historyNavigationEpoch || navigation.activeChatId !== source.chat_id) return;
      const restored = await navigateToSource('saved', message.chat_id, message.id, closeFloatingMenus);
      if (restored && generation === session.startupViewGeneration && navigation.activeChatId === message.chat_id) {
        showToast(tr('Оригинал недоступен', 'Original unavailable'));
      }
    },
    'toggle-reply-preview': (target) => { toggleReplyPreview(target); },
    'cancel-reply': () => { clearReply(); syncComposerState(); scheduleDraftSave(); },
    'later': (target) => { openLater(target); },
    'restore': (target) => { restoreInboxItem(target); },
    'done': (target) => { void markDone(target); },
    'clear-all': () => { clearInbox(); },
    'attach': () => { dismissMobileKeyboard(); hidePopover(mediaPicker); togglePopover(attachmentPopover); },
    'emoji': () => { mediaPicker.hidden || mediaPicker.dataset.closing === 'true' ? openMediaPicker('emoji') : hidePopover(mediaPicker); },
    'media-picker': () => { openMediaPicker('gif'); },
    'send': () => { void sendMessage(); },
    'retry-message': async (target) => {
      const row = target.closest('.message-row');
      if (row?.dataset.outboxClientId) { void retryOutboxItem(row.dataset.outboxClientId); return; }
      const chatId = Number(row?.dataset.chatId);
      const body = row?.dataset.retryBody || '';
      const userId = Number(session.serverState?.current_user?.id);
      const chat = session.serverState?.chats.find(item => Number(item.id) === chatId);
      if (!chat || !userId || !body || chat.read_only || chat.feed_key) return;
      const key = retryKey(chatId, row);
      if (pendingLegacyRetries.has(key)) return;
      pendingLegacyRetries.add(key);
      target.disabled = true;
      const generation = session.startupViewGeneration;
      const replyId = Number(row.dataset.retryReplyId);
      const reply = replyId ? { id: replyId, sender: row.dataset.retryReplySender || '', body: row.dataset.retryReplyBody || '' } : null;
      try {
        await enqueueOutboxItem({
          userId, chatId, body, reply, clientId: crypto.randomUUID(), type: 'text',
          createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0,
        });
        if (generation !== session.startupViewGeneration) return;
        forgetFailedRow(chatId, row);
      } catch (error) {
        if (generation === session.startupViewGeneration) showToast(error.message);
      } finally {
        pendingLegacyRetries.delete(key);
        target.disabled = false;
      }
    },
    'cancel-outbox': (target) => {
      const clientId = target.closest('.message-row')?.dataset.outboxClientId;
      if (clientId) void cancelOutboxItem(clientId);
    },
    'message-menu': (target) => { openMessageMenu(target); },
    'chat-card-menu': (target) => {
      if (!chatCardMenu.hidden && Number(getMenuChatId()) === Number(target.dataset.chatId)) closeChatCardMenu();
      else openChatCardMenu(target);
    },
    'discard-failed-message': (target) => {
      const row = target.closest('.message-row');
      if (row?.dataset.outboxClientId) { void discardOutboxItem(row.dataset.outboxClientId); return; }
      const chatId = Number(row?.dataset.chatId || navigation.activeChatId);
      if (row && pendingLegacyRetries.has(retryKey(chatId, row))) return;
      if (row) forgetFailedRow(chatId, row);
      if (chatId) void openChat(chatId, true, false);
    },
    'open-card-chat': () => { const chatId = Number(getMenuChatId()); closeChatCardMenu(); if (chatId) void navigateToChat(chatId); },
    'open-card-profile': () => {
      const chat = session.serverState?.chats.find((item) => Number(item.id) === Number(getMenuChatId()));
      closeChatCardMenu();
      if (chat?.kind === 'direct') openPeerProfile(null, chat);
    },
    'mark-chat-read': async (target) => {
      // Only acknowledge what was visible when the menu opened. A message
      // arriving while the menu is up must keep its own unread indicator.
      const through = Number(target.dataset.readThrough);
      const chatId = Number(getMenuChatId());
      const userId = Number(session.serverState?.current_user?.id);
      const generation = session.startupViewGeneration;
      closeChatCardMenu();
      if (!chatId || !userId || !through) return;
      try {
        await requestJson(`/api/chats/${chatId}/messages?read=1&through=${through}&limit=1&ack=1`, { cache: 'no-store' });
        if (generation !== session.startupViewGeneration || userId !== Number(session.serverState?.current_user?.id)) return;
        manuallyUnreadChats.delete(chatId);
        acknowledgeConversationRead(chatId, through, userId);
        refreshChatCards();
      } catch (error) {
        if (generation === session.startupViewGeneration) showToast(error.message);
      }
    },
    'mark-chat-unread': () => {
      const chatId = Number(getMenuChatId()); closeChatCardMenu();
      const generation = session.startupViewGeneration;
      if (chatId) void requestJson(`/api/chats/${chatId}/unread`, { method: 'POST' }).then(() => {
        if (generation !== session.startupViewGeneration) return;
        manuallyUnreadChats.add(chatId);
        forgetAcknowledgedRead(chatId);
        const chat = session.serverState?.chats.find((item) => Number(item.id) === chatId);
        if (chat) chat.unread_count = Math.max(1, Number(chat.unread_count || 0));
        void syncAppBadge();
        syncTabNotification();
        refreshChatCards();
        showToast(tr('Диалог отмечен непрочитанным', 'Chat marked as unread'));
      }).catch((error) => { if (generation === session.startupViewGeneration) showToast(error.message); });
    },
    'trash-chat': () => { const chatId = Number(getMenuChatId()); if (chatId) void moveChatToTrash(chatId); },
    'restore-chat': (target) => { const chatId = Number(target.closest('[data-trash-chat-id]')?.dataset.trashChatId); if (chatId) void restoreTrashedChat(chatId); },
    'delete-chat-permanently': (target) => { const chatId = Number(target.closest('[data-trash-chat-id]')?.dataset.trashChatId); if (chatId) void deleteTrashedChat(chatId); },
    'menu-reply': () => { replyFromMenu(); },
    'menu-forward': () => { const menuMessage = getMenuMessage(); if (menuMessage) openForwardDialog(menuMessage); closeFloatingMenus(); },
    'menu-save': () => { const message = getMenuMessage(); closeFloatingMenus(); void saveMessage(message); },
    'menu-later': (target) => { openLater(target); closeFloatingMenus(); },
    'menu-copy': () => { const menuMessage = getMenuMessage(); if (menuMessage) void copyMessageToClipboard(menuMessage); closeFloatingMenus(); },
    'menu-dispute-analysis': () => { const id = getMenuMessage()?.id; closeFloatingMenus(); getDisputeAnalysis()?.open(id); },
    'dispute-analysis': () => { closeFloatingMenus(); getDisputeAnalysis()?.open(); },
    'menu-pin': () => {
      const menuMessage = getMenuMessage();
      if (!menuMessage) return;
      void updatePinnedMessage(menuMessage, !pinnedMessageIds.has(String(menuMessage.id)));
    },
    'open-pinned-list': () => {
      if (getActivePinnedMessages().length && navigation.activeChatId) {
        pinnedListDialog.dataset.chatId = String(navigation.activeChatId);
        renderPinnedList();
        openAppDialog(pinnedListDialog);
      }
    },
    'jump-pinned-message': (target) => {
      const messageId = Number(target.dataset.messageId);
      if (Number(pinnedListDialog.dataset.chatId) === Number(navigation.activeChatId)
          && getActivePinnedMessages().some((item) => Number(item.id) === messageId)) {
        pinnedListDialog.close();
        void jumpToReplySource(messageId, target);
      }
    },
    'unpin-current-message': () => {
      const messageId = Number(pinnedMessageBar.dataset.messageId);
      const message = getActivePinnedMessages().find((item) => Number(item.id) === messageId);
      if (message) void updatePinnedMessage(message, false);
    },
    'menu-report': () => { openReportMessage(); },
    'menu-favorite': () => {
      const menuMessage = getMenuMessage();
      if (!menuMessage?.media?.provider_id) return;
      const stored = getFavoriteMedia(mediaFavoriteKey(menuMessage.media));
      const item = stored || favoriteItem(menuMessage.media);
      closeFloatingMenus(); void toggleMediaFavorite(item);
    },
    'menu-edit': () => { startInlineMessageEdit(getMenuMessage()); },
    'inline-edit-cancel': () => { cancelInlineMessageEdit({ restoreFocus: true }); },
    'menu-delete': () => { void deleteSelectedMessage(); },
    'transcript': (target) => { const transcript = target.parentElement.querySelector('[data-transcript]'); transcript.hidden = !transcript.hidden; target.setAttribute('aria-expanded', String(!transcript.hidden)); target.textContent = transcript.hidden ? tr('Показать расшифровку', 'Show transcript') : tr('Скрыть расшифровку', 'Hide transcript'); },
    'chat-menu': (target) => { headerMenu.hidden ? positionPopover(headerMenu, target) : hidePopover(headerMenu); },
    'summary': () => { void openSummary(); },
    'refresh-summary': () => { void openSummary(); },
    'group-info': () => { void openGroup(); },
    'close-summary': () => { closeSummary(); },
    'close-group': () => { groupDialog.close(); },
    'close-report': () => { closeReportMessage(); },
    'create-invite': (target) => { void createInvite(target); },
    'leave-group': (target) => { void leaveGroup(target); },
  };
};
})();
