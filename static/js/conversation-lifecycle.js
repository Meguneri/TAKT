(() => {
'use strict';

// Restore a continuous server window without splicing an obsolete cache
// onto the current tail. Older pages remain reachable via next_before.
// Six 80-row pages fit within the existing 500-message snapshot limit.
window.TaktRecoveryHistory = async (latest, oldest, readBefore, mergeHistoryPage, unread = 0) => {
  const validBoundary = page => page.next_before == null || (Number.isSafeInteger(page.next_before)
    && page.next_before > 0 && page.next_before === page.messages[0]?.id);
  if (!validBoundary(latest)) throw new Error('Invalid latest history boundary');
  let result = latest;
  for (let count = 1; count < 6 && result.next_before; count++) {
    // An evicted view can have no anchor. Recover the incoming unread window
    // as well, accounting for our own sends between received messages.
    if ((!oldest || result.next_before <= oldest)
        && (!unread || result.messages.filter(message => !message.mine).length >= unread)) break;
    const before = Number(result.next_before);
    const page = await readBefore(before);
    if (page?.chat?.id !== latest.chat.id || !Array.isArray(page.messages)
        || Number(page.chat.history_after || 0) !== Number(latest.chat.history_after || 0)
        || Number(page.chat.events_after || 0) !== Number(latest.chat.events_after || 0)
        || !validBoundary(page) || (page.next_before && page.next_before >= before)) {
      throw new Error('Invalid history boundary');
    }
    const { messages } = mergeHistoryPage(result, page);
    result = { ...latest, messages, next_before: page.next_before };
  }
  return result;
};

window.TaktConversationLifecycle = ({
  navigation, getState, getView, closeDisputeAnalysis, syncMessageMap, app, list, messageArea, chatPanel, typingIndicatorLabel, messageInput,
  conversationJumpBottom, pinnedListDialog, conversationCache, conversationDirty, messagesById, manuallyUnreadChats,
  mobileLayoutPreference, motionPreference, make, tr, iconMarkup, conversationCanMarkRead, renderInbox, releaseObservedMedia,
  clearConversationViewCache, clearReply, renderComposerAttachments, syncComposerState, setChatPanelOpen, noteConversationClose,
  stopTyping, persistDraft, clearConversationViewport, animateConversationClose, cacheConversationView, motionValue,
  animateConversation, recordUiMetric, cancelInlineMessageEdit, syncPinnedMessages, requestJson, writeConversationViewport,
  syncOpenChatChrome, mergeLatestChatSummary, restoreConversationView, renderMessages, restoreInlineMessageDraft,
  observeConversationGeometry, applyDraft, focusComposer, suspendConversationWarm, closeReadInboxItems, syncAppBadge,
  syncTabNotification, acknowledgeConversationRead, latestConfirmedMessageId, requestStartupJson, mergeHistoryDelta,
  mergeHistoryPage, mergePendingMessagePreviews, mergeFocusedHistoryPage, rememberConversation, confirmReadWhileComposing,
  warmPeerProfilePreview, scrollConversationToEnd, focusConversationMessage, isSearchSource, loadLaterHistory,
  showToast, checkConnection, scheduleConversationWarm, scheduleRealtimeRefresh,
  discardConversationView, conversationWindows, conversationRenderStart, loadState,
}) => {
  const syncActiveConversationCard = (chatId, { markRead = conversationCanMarkRead(chatId) } = {}) => {
    if (getView() === 'inbox') {
      renderInbox();
      return;
    }
    list.querySelectorAll('[data-chat-id]').forEach((card) => {
      card.classList.toggle('is-active', Number(card.dataset.chatId) === Number(chatId));
      if (card.matches('.view-card, .inbox-card')) {
        if (Number(card.dataset.chatId) === Number(chatId)) card.setAttribute('aria-current', 'true');
        else card.removeAttribute('aria-current');
      }
    });
    if (markRead) {
      const active = list.querySelector(`[data-chat-id="${Number(chatId)}"]`);
      active?.classList.remove('has-unread');
      active?.querySelector('.view-card-count')?.remove();
    }
  };

  const renderConversationPlaceholder = (chatId, error = '') => {
    releaseObservedMedia(messageArea);
    messageArea.classList.remove('has-message-content');
    messagesById.clear();
    navigation.renderedChatId = Number(chatId);
    navigation.lastMessageId = 0;
    const placeholder = make('div', `conversation-placeholder${error ? ' has-error' : ''}`);
    if (error) {
      placeholder.append(make('strong', '', tr('История пока недоступна', 'Conversation is unavailable')), make('span', '', error));
      const retry = make('button', 'shared-more', tr('Повторить загрузку', 'Retry loading'));
      retry.type = 'button';
      retry.addEventListener('click', async () => {
        if (Number(navigation.activeChatId) !== Number(chatId)) return;
        retry.disabled = true;
        try { await openChat(chatId, false, false, true); }
        finally { retry.disabled = false; }
      });
      placeholder.append(retry);
    } else {
      placeholder.setAttribute('aria-label', tr('Обновляем сообщения', 'Refreshing messages'));
      placeholder.append(make('i'), make('i'), make('i'));
    }
    syncMessageMap?.();
    messageArea.replaceChildren(placeholder);
  };

  const renderNoActiveChat = ({ preserveViews = true } = {}) => {
    closeDisputeAnalysis();
    syncMessageMap?.();
    syncPinnedMessages([]);
    chatPanel.classList.remove('is-peer-composing');
    if (chatPanel.finishClose) return;
    ++navigation.chatRequestToken;
    if (navigation.activeChatId || navigation.renderedChatId) ++navigation.historyNavigationEpoch;
    if (!preserveViews) clearConversationViewCache();
    messageArea.removeAttribute('aria-busy');
    messageArea.classList.remove('has-message-content');
    navigation.activeChatId = null;
    typingIndicatorLabel.textContent = '';
    navigation.renderedChatId = null;
    navigation.lastMessageId = 0;
    messagesById.clear();
    clearReply();
    messageInput.value = '';
    app.querySelector('[data-hots-composer-preview]')?.remove?.();
    messageInput.style.height = 'auto';
    renderComposerAttachments(null);
    syncComposerState();
    chatPanel.classList.add('has-no-chat');
    chatPanel.classList.remove('is-loading');
    conversationJumpBottom?.setAttribute('hidden', '');
    chatPanel.setAttribute('aria-label', tr('Переписка', 'Conversation'));
    setChatPanelOpen(false);
    app.querySelector('[data-group-action]').hidden = true;
    // Keep the existing backdrop during background refreshes, including
    // refreshes that settle immediately after a conversation closes.
    const title = tr('Выберите чат', 'Select a chat');
    const hint = messageArea.firstElementChild;
    if (hint?.classList.contains('empty-conversation') && hint.querySelector('strong')?.textContent === title) return;
    messageArea.innerHTML = `<div class="empty-conversation"><span>${iconMarkup('chat')}</span><strong>${title}</strong><p>${tr('Откройте переписку из списка или начните новую.', 'Open a conversation from the list or start a new one.')}</p></div>`;
  };

  const closeActiveConversation = (swipeOffset = 0) => {
    // Capture before changing panel classes. Finishing an interrupted exit
    // must not remeasure the hidden chat or store its clamped offset.
    const closingScrollTop = navigation.activeChatId ? messageArea.scrollTop : 0;
    globalThis.TaktMessageSelection?.reset();
    if (!navigation.activeChatId) return;
    closeDisputeAnalysis();
    syncMessageMap?.();
    const closingChatId = navigation.activeChatId;
    // Read offsets and timing before changing the active card, visibility and
    // inert state. No frame can paint until this synchronous handoff finishes.
    const closingAnimation = animateConversationClose(closingChatId, swipeOffset);
    const timeout = closingAnimation ? motionValue('--motion-surface', 300) + 60
      : mobileLayoutPreference.matches && !motionPreference.matches ? motionValue('--motion-panel', 240) + 40 : 0;
    noteConversationClose(swipeOffset);
    stopTyping(navigation.activeChatId);
    void persistDraft(navigation.activeChatId).catch(() => {});
    navigation.pendingConversationViewport = null;
    // Deactivate now so realtime cannot reopen or mark the hidden chat read.
    // Retain its exact geometry until the outgoing transition has finished.
    ++navigation.chatRequestToken;
    ++navigation.historyNavigationEpoch;
    navigation.activeChatId = null;
    try { clearConversationViewport(); } catch {}
    syncActiveConversationCard(null);
    setChatPanelOpen(false, { restoreFocus: false, userInitiated: true });
    // The outgoing surface is decoration only: the list is interactive immediately.
    if (closingAnimation) chatPanel.classList.add('is-collapsing');
    let timer = 0;
    const finish = () => {
      if (chatPanel.finishClose !== finish) return;
      delete chatPanel.finishClose;
      window.clearTimeout(timer);
      closingAnimation?.cancel();
      chatPanel.classList.remove('is-collapsing');
      cacheConversationView(closingChatId, closingScrollTop);
      renderNoActiveChat({ preserveViews: true });
    };
    chatPanel.finishClose = finish;
    closingAnimation?.addEventListener('finish', finish, { once: true });
    if (timeout) timer = window.setTimeout(finish, timeout);
    else finish();
  };

  const openChat = async (chatId, preserveScroll = false, reveal = true, userInitiated = false, focusMessageId = undefined, recovery = null) => {
    const openStarted = Date.now();
    if (!chatId) return;
    if (!userInitiated && (navigation.chatNavigationToken || (!recovery && navigation.recoveringHistory?.()))) return;
    chatPanel.finishClose?.();
    chatId = Number(chatId);
    if (Number(navigation.activeChatId) !== chatId) {
      closeDisputeAnalysis();
      syncMessageMap?.();
    }
    if (focusMessageId == null) focusMessageId = userInitiated ? 0 : (conversationCache.get(chatId)?.focus_message_id || 0);
    const shouldMarkRead = () => !recovery && !focusMessageId && conversationCanMarkRead(chatId)
      && (userInitiated || !manuallyUnreadChats.has(chatId));
    const previousChatId = navigation.activeChatId;
    const chatChanged = Number(navigation.renderedChatId) !== chatId;
    const followedEndAtRequest = navigation.conversationFollowsEnd;
    const requestToken = ++navigation.chatRequestToken;
    let openMeasured = false;
    const measureOpen = (kind) => {
      if (openMeasured || !userInitiated || !chatChanged) return;
      openMeasured = true;
      if (reveal) animateConversation();
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        if (requestToken === navigation.chatRequestToken) recordUiMetric('chat_open_ms', kind, Date.now() - openStarted);
      }));
    };
    if (userInitiated) navigation.chatNavigationToken = requestToken;
    if (userInitiated || chatChanged) ++navigation.historyNavigationEpoch;
    let displayedCachedConversation = false;
    let stateChat = null;
    let pinnedHistorySettled = false;
    if (chatChanged) {
      stateChat = getState()?.chats.find((chat) => Number(chat.id) === chatId);
      cancelInlineMessageEdit({ discard: false });
      cacheConversationView(navigation.renderedChatId);
      if (previousChatId) stopTyping(previousChatId);
      // A restored selection is not yet a rendered composer. Saving it here
      // would overwrite its recovered draft with the initially empty textarea.
      if (previousChatId && Number(navigation.renderedChatId) === Number(previousChatId)) void persistDraft(previousChatId).catch(() => {});
      navigation.activeChatId = chatId;
      if (pinnedListDialog.open) pinnedListDialog.close();
      const cachedPins = conversationCache.get(chatId)?.pinned_messages || [];
      syncPinnedMessages(cachedPins);
      void requestJson(`/api/chats/${chatId}/pinned`, { cache: 'no-store' }).then((result) => {
        if (requestToken !== navigation.chatRequestToken || pinnedHistorySettled || Number(navigation.activeChatId) !== chatId) return;
        const pins = Array.isArray(result.pinned_messages) ? result.pinned_messages : [];
        const cached = conversationCache.get(chatId);
        if (cached) cached.pinned_messages = pins;
        syncPinnedMessages(pins);
      }).catch(() => { /* The full history response remains the compatible fallback. */ });
      navigation.conversationFollowsEnd = true;
      if (!navigation.pendingConversationViewport || Number(navigation.pendingConversationViewport.chatId) !== chatId) {
        writeConversationViewport({ userId: Number(getState()?.current_user?.id), chatId, atEnd: true, messageId: '', offset: 0 });
      }
      messageArea.setAttribute('aria-busy', 'true');
      syncActiveConversationCard(chatId, { markRead: shouldMarkRead() });
      // Show the header/composer before measuring a cached conversation.
      chatPanel.classList.remove('has-no-chat');
      if (stateChat) syncOpenChatChrome(stateChat, { markRead: shouldMarkRead() });
      const cached = conversationCache.get(chatId);
      let positionCachedView;
      const summaryBase = cached || (stateChat?.last_message_id
        ? { chat: stateChat, messages: [], next_before: null, focus_message_id: 0 } : null);
      if (summaryBase) {
        const summary = stateChat ? mergeLatestChatSummary(summaryBase, stateChat) : { payload: summaryBase, added: false };
        const visiblePayload = summary.payload;
        if (summary.added) conversationCache.set(chatId, visiblePayload);
        const position = restoreConversationView(chatId);
        if (!position || conversationDirty.has(chatId) || summary.added) {
          // Reconciliation needs the saved position to capture the old anchor.
          if (position) position();
          renderMessages(visiblePayload, Boolean(position), !position);
        } else {
          positionCachedView = position;
          syncPinnedMessages(visiblePayload.pinned_messages || []);
          syncMessageMap?.(visiblePayload.chat, visiblePayload.messages);
          messagesById.clear();
          visiblePayload.messages.forEach((message) => messagesById.set(String(message.id), message));
          restoreInlineMessageDraft(chatId);
          observeConversationGeometry();
          messageArea.removeAttribute('aria-busy');
        }
        displayedCachedConversation = true;
      } else renderConversationPlaceholder(chatId);
      applyDraft(chatId);
      if (reveal) setChatPanelOpen(true, { userInitiated });
      if (positionCachedView) positionCachedView();
      if (reveal) {
        if (!mobileLayoutPreference.matches) focusComposer({ force: true });
        if (displayedCachedConversation) measureOpen('warm');
      }
    } else if (reveal) setChatPanelOpen(true, { userInitiated });
    suspendConversationWarm();
    navigation.foregroundHistoryRequests += 1;
    try {
      const markRead = shouldMarkRead();
      const state = getState();
      const visibleChat = state?.chats.find((chat) => Number(chat.id) === chatId);
      const readUserId = Number(state?.current_user?.id);
      const readStartedThrough = markRead ? Number(visibleChat?.last_message_id || 0) : 0;
      if (markRead) manuallyUnreadChats.delete(chatId);
      if (markRead && readStartedThrough) {
        if (visibleChat) visibleChat.unread_count = 0;
        closeReadInboxItems(chatId, readStartedThrough);
        syncActiveConversationCard(chatId, { markRead: true });
        void syncAppBadge();
        syncTabNotification();
      }
      const requestBase = `/api/chats/${chatId}/messages${markRead ? '?read=1' : '?peek=1'}`;
      const readQuery = markRead ? `&through=${readStartedThrough}` : '';
      const confirmHistoryRead = (result) => {
        // A committed read still applies if the user has already left this chat.
        if (markRead) acknowledgeConversationRead(chatId, readStartedThrough, readUserId);
        return result;
      };
      const cachedBeforeRequest = !focusMessageId ? conversationCache.get(chatId) : null;
      const newestCachedId = latestConfirmedMessageId(cachedBeforeRequest?.messages);
      const expectedLatestId = Number(visibleChat?.last_message_id || 0);
      const canFetchDelta = !recovery && newestCachedId > 0 && expectedLatestId > newestCachedId
        && !conversationDirty.has(chatId) && !cachedBeforeRequest?.focus_message_id;
      let payload = null;
      if (canFetchDelta) {
        const deltaStartId = latestConfirmedMessageId(cachedBeforeRequest.messages, 20);
        const delta = await requestStartupJson(`${requestBase}&after=${deltaStartId}&limit=80&complete=1${readQuery}`).then(confirmHistoryRead);
        if (requestToken !== navigation.chatRequestToken) return;
        if (!delta.next_after && delta.messages.length
            && Number(delta.messages.at(-1)?.id || 0) >= expectedLatestId) {
          payload = mergeHistoryDelta(cachedBeforeRequest, delta, deltaStartId);
        }
      }
      if (!payload) payload = await requestStartupJson(`${requestBase}&limit=80${readQuery}${focusMessageId ? `&focus=${focusMessageId}` : ''}`).then(confirmHistoryRead);
      if (requestToken !== navigation.chatRequestToken) return;
      if (recovery) {
        const current = () => recovery.current() && requestToken === navigation.chatRequestToken;
        if (!current()) return;
        if (Number(payload?.chat?.id) !== chatId || !Array.isArray(payload.messages)) throw new Error('Missing history');
        payload = await window.TaktRecoveryHistory(payload, recovery.oldest, before => {
          if (!current()) throw new DOMException('History superseded', 'AbortError');
          return requestStartupJson(`${requestBase}&before=${before}&limit=80`);
        }, mergeHistoryPage, recovery.unread);
        if (!current()) return;
      }
      navigation.activeChatId = chatId;
      chatPanel.classList.remove('has-no-chat');
      // A restored chat is interactive while sign-in revalidates history.
      // Respect scrolling since the request. An explicit return to latest
      // from an older position must still reach the end.
      const reading = !chatChanged && navigation.conversationFollowsEnd === false
        && (!userInitiated || followedEndAtRequest);
      const keepPosition = preserveScroll || (!focusMessageId && (displayedCachedConversation || reading));
      if (!recovery && keepPosition && !focusMessageId) {
        if (!stateChat) stateChat = getState()?.chats.find((chat) => Number(chat.id) === chatId);
        const current = conversationCache.get(chatId);
        if (current && (current !== cachedBeforeRequest
            || Number(current.messages[0]?.id) < Number(payload.messages[0]?.id))) {
          payload = mergeHistoryPage(current, payload, {refreshFrom: cachedBeforeRequest || null});
        }
        payload = mergePendingMessagePreviews(current, payload, stateChat?.last_message_id);
      }
      if (focusMessageId && preserveScroll) {
        payload = mergeFocusedHistoryPage(conversationCache.get(chatId), payload);
      }
      rememberConversation(payload);
      if (chatChanged) pinnedHistorySettled = true;
      syncOpenChatChrome(payload.chat, { markRead, readThrough: readStartedThrough });
      renderMessages(payload, keepPosition, chatChanged && !displayedCachedConversation);
      if (!recovery && !focusMessageId && conversationCanMarkRead(chatId)) void confirmReadWhileComposing(chatId);
      measureOpen(displayedCachedConversation ? 'warm' : 'cold');
      if (chatChanged) void warmPeerProfilePreview(chatId);
      if (chatChanged && reveal) recordUiMetric('chat_open_ms', 'history', Date.now() - openStarted);
      if (navigation.pendingConversationViewport && Number(navigation.pendingConversationViewport.chatId) === chatId) {
        navigation.pendingConversationViewport = null;
        scrollConversationToEnd(false);
      }
      syncActiveConversationCard(chatId, { markRead: markRead && Number(payload.chat.last_message_id || 0) <= readStartedThrough });
      if (focusMessageId && !preserveScroll) {
        const row = messageArea.querySelector(`[data-message-id="${Number(focusMessageId)}"]`);
        focusConversationMessage(row, false, isSearchSource(chatId, Number(focusMessageId)) ? 'search' : 'reply');
        if (payload.next_after && messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight <= 180) {
          void loadLaterHistory(chatId);
        }
      }
      return payload;
    } catch (error) {
      if (requestToken !== navigation.chatRequestToken) return;
      if (error?.name === 'AbortError') return null;
      if (chatChanged && !displayedCachedConversation) renderConversationPlaceholder(chatId, error.message);
      // A background/realtime refresh may briefly fail while a desktop WebView
      // is waking. Keep the usable cached conversation visible and let the
      // connection surface recover automatically instead of asking to reload.
      if (chatChanged && !displayedCachedConversation) showToast(error.message);
      else void checkConnection();
      return null;
    } finally {
      navigation.foregroundHistoryRequests = Math.max(0, navigation.foregroundHistoryRequests - 1);
      if (!navigation.foregroundHistoryRequests && getState()?.chats?.length) scheduleConversationWarm(getState().chats);
      if (navigation.chatNavigationToken === requestToken) {
        navigation.chatNavigationToken = 0;
        // A realtime change received during navigation may be newer than this
        // response. Keep its invalidation queued until navigation can finish.
        scheduleRealtimeRefresh(false, false);
      }
      if (requestToken === navigation.chatRequestToken) {
        messageArea.removeAttribute('aria-busy');
      }
    }
  };

  const refreshAfterChatRemoval = async (removedChatId) => {
    const chatId = Number(removedChatId);
    discardConversationView(removedChatId);
    conversationCache.delete(chatId);
    conversationWindows.delete(chatId);
    conversationRenderStart.delete(chatId);
    if (Number(navigation.activeChatId) === chatId) navigation.activeChatId = null;
    await loadState(true);
    if (navigation.activeChatId) await openChat(navigation.activeChatId, false, !window.matchMedia('(max-width: 820px)').matches);
    else renderNoActiveChat();
  };

  return { syncActiveConversationCard, renderConversationPlaceholder, renderNoActiveChat, closeActiveConversation, openChat, refreshAfterChatRemoval };
};
})();
