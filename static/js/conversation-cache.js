(() => {
'use strict';

window.TaktConversationCache = ({
  getState, getActiveChatId, getRenderedChatId, setRenderedChatId, followsEnd, setFollowsEnd, getForegroundRequests,
  conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart,
  messageArea, mobileLayoutPreference, captureInlineMessageDraft, captureConversationViewport, releaseObservedMedia,
  observeFullMedia, scheduleConversationViewportCapture, syncConversationJumpBottom,
  persistConversationSnapshot, requestJson, mergePendingMessagePreviews, mergeHistoryPage,
}) => {
  const conversationViewCache = new Map();
  const conversationViewCacheLimit = window.matchMedia('(max-width: 820px)').matches ? 3 : 6;
  const conversationWarmRequests = new Map();
  const conversationWarmControllers = new Map();
  let conversationWarmTimer = 0;

  const discardConversationView = (chatId) => {
    const view = conversationViewCache.get(Number(chatId));
    if (!view) return;
    window.TaktRichEditor?.releaseTree(view.fragment);
    releaseObservedMedia(view.fragment);
    view.fragment.querySelectorAll('video, audio').forEach((media) => {
      media.pause(); media.removeAttribute('src'); media.load();
    });
    conversationViewCache.delete(Number(chatId));
  };

  const clearConversationViewCache = () => {
    [...conversationViewCache.keys()].forEach(discardConversationView);
  };

  const cacheConversationView = (chatId = getRenderedChatId()) => {
    const normalizedChatId = Number(chatId);
    if (!normalizedChatId || Number(getRenderedChatId()) !== normalizedChatId || !messageArea.querySelector('.message-row')) return;
    captureInlineMessageDraft(messageArea.querySelector('[data-inline-message-editor]'));
    captureConversationViewport();
    discardConversationView(normalizedChatId);
    releaseObservedMedia(messageArea);
    const scrollTop = messageArea.scrollTop;
    const fragment = document.createDocumentFragment();
    fragment.append(...messageArea.childNodes);
    conversationViewCache.set(normalizedChatId, { fragment, scrollTop, atEnd: followsEnd() });
    while (conversationViewCache.size > conversationViewCacheLimit) {
      discardConversationView(conversationViewCache.keys().next().value);
    }
  };

  const restoreConversationView = (chatId) => {
    const normalizedChatId = Number(chatId);
    const view = conversationViewCache.get(normalizedChatId);
    if (!view) return false;
    conversationViewCache.delete(normalizedChatId);
    messageArea.replaceChildren(view.fragment);
    messageArea.classList.toggle('has-message-content', Boolean(messageArea.querySelector('.message-row')));
    messageArea.querySelectorAll('[data-full-media-url]').forEach((image) => observeFullMedia(image));
    messageArea.scrollTop = view.scrollTop;
    setFollowsEnd(view.atEnd);
    setRenderedChatId(normalizedChatId);
    scheduleConversationViewportCapture();
    syncConversationJumpBottom();
    return true;
  };

  const rememberConversation = (payload, { persist = true } = {}) => {
    const chatId = Number(payload?.chat?.id);
    if (!chatId) return;
    const cached = conversationCache.get(chatId);
    if (Number(cached?.peer_read_through || 0) > Number(payload.peer_read_through || 0)) {
      payload.peer_read_through = cached.peer_read_through;
      payload.peer_read_at = cached.peer_read_at;
    }
    const priorMessages = new Map((cached?.messages || [])
      .filter((message) => message.mine && (message.delivered_at || message.read_at))
      .map((message) => [Number(message.id), message]));
    // Normalize the caller's payload too: it is rendered immediately after this
    // call. Updating only the cache lets a late response close the envelope again.
    if (priorMessages.size || payload.peer_read_through) payload.messages = payload.messages.map((message) => {
      if (!message.mine) return message;
      const previous = priorMessages.get(Number(message.id));
      const readAt = Number(message.id) > 0 && Number(message.id) <= Number(payload.peer_read_through)
        ? payload.peer_read_at : null;
      if (!previous && !readAt) return message;
      return { ...message,
        delivered_at: message.delivered_at || previous?.delivered_at || previous?.read_at || readAt || null,
        read_at: message.read_at || previous?.read_at || readAt || null };
    });
    conversationCache.delete(chatId);
    conversationCache.set(chatId, payload);
    conversationDirty.delete(chatId);
    while (conversationCache.size > conversationCacheLimit) {
      const staleChatId = conversationCache.keys().next().value;
      conversationCache.delete(staleChatId);
      conversationWindows.delete(staleChatId);
      conversationRenderStart.delete(staleChatId);
      discardConversationView(staleChatId);
    }
    if (persist && !payload.focus_message_id) void persistConversationSnapshot(payload).catch(() => {});
  };

  const warmConversation = (chatId) => {
    const targetChatId = Number(chatId);
    if (!targetChatId) return Promise.resolve(null);
    if (conversationWarmRequests.has(targetChatId)) return conversationWarmRequests.get(targetChatId);
    const userId = Number(getState()?.current_user?.id);
    const controller = new AbortController();
    conversationWarmControllers.set(targetChatId, controller);
    const request = requestJson(`/api/chats/${targetChatId}/messages?peek=1&limit=80`, { signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted || Number(getState()?.current_user?.id) !== userId) return null;
        if (conversationCache.get(targetChatId)?.focus_message_id) return conversationCache.get(targetChatId);
        const current = conversationCache.get(targetChatId);
        const stateChat = getState()?.chats.find((chat) => Number(chat.id) === targetChatId);
        const merged = mergePendingMessagePreviews(current, mergeHistoryPage(current, payload), stateChat?.last_message_id);
        rememberConversation(merged);
        return merged;
      })
      .catch(() => null)
      .finally(() => {
        if (conversationWarmRequests.get(targetChatId) === request) conversationWarmRequests.delete(targetChatId);
        if (conversationWarmControllers.get(targetChatId) === controller) conversationWarmControllers.delete(targetChatId);
      });
    conversationWarmRequests.set(targetChatId, request);
    return request;
  };

  const warmConversationCache = async (chats = getState()?.chats || []) => {
    if (getForegroundRequests() > 0 || navigator.connection?.saveData
        || /^(?:slow-2g|2g|3g)$/.test(navigator.connection?.effectiveType || '')) return;
    const activeChatId = Number(getActiveChatId());
    const candidates = [];
    for (const chat of chats) {
      const chatId = Number(chat.id);
      if (chatId !== activeChatId && (!conversationCache.has(chatId) || conversationDirty.has(chatId))) candidates.push(chatId);
      if (candidates.length === conversationCacheLimit) break;
    }
    for (const chatId of candidates) {
      if (getForegroundRequests() > 0) return;
      await warmConversation(chatId);
    }
  };

  const scheduleConversationWarm = (chats = getState()?.chats || []) => {
    window.clearTimeout(conversationWarmTimer);
    conversationWarmTimer = window.setTimeout(() => {
      conversationWarmTimer = 0;
      if (!document.hidden && Number(getRenderedChatId()) === Number(getActiveChatId())) {
        const bounds = messageArea.getBoundingClientRect();
        const pendingVisibleMedia = [...messageArea.querySelectorAll('.message-media img')].some((image) => {
          if (image.complete && image.dataset.previewQuality !== 'thumb') return false;
          const frame = image.getBoundingClientRect();
          return frame.bottom > bounds.top && frame.top < bounds.bottom;
        });
        if (pendingVisibleMedia) { scheduleConversationWarm(chats); return; }
      }
      void warmConversationCache(chats).catch(() => {});
    }, mobileLayoutPreference.matches ? 12000 : 4000);
  };

  const suspendConversationWarm = () => {
    window.clearTimeout(conversationWarmTimer);
    conversationWarmTimer = 0;
    conversationWarmControllers.forEach((controller) => controller.abort());
  };

  return { discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm };
};
})();
