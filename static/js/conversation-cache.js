(() => {
'use strict';

window.TaktConversationCache = ({
  getState, getActiveChatId, getRenderedChatId, setRenderedChatId, followsEnd, setFollowsEnd, getForegroundRequests,
  conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart,
  messageArea, chatPanel, mobileLayoutPreference, captureInlineMessageDraft, captureConversationViewport, releaseObservedMedia,
  observeFullMedia, scheduleConversationViewportCapture, syncConversationJumpBottom,
  persistConversationSnapshot, requestJson, mergePendingMessagePreviews, mergeHistoryPage,
}) => {
  const conversationViewCache = new Map();
  const conversationViewCacheLimit = window.matchMedia('(max-width: 820px)').matches ? 3 : 6;
  const conversationWarmRequests = new Map();
  const conversationWarmControllers = new Map();
  let conversationWarmTimer = 0;
  let warmGeneration = 0;
  let lastInputAt = -Infinity;
  chatPanel?.addEventListener?.('input', event => {
    if (event.target.matches?.('[data-message-input]')) lastInputAt = Date.now();
  });
  const composing = () => Date.now() - lastInputAt < 1500;

  const discardConversationView = (chatId) => {
    const view = conversationViewCache.get(Number(chatId));
    if (!view) return;
    window.TaktRichEditor?.releaseTree(view.fragment);
    releaseObservedMedia(view.fragment);
    view.fragment.querySelectorAll('video, audio').forEach((media) => {
      media.pause(); media.removeAttribute('src'); media.load();
    });
    conversationViewCache.delete(Number(chatId));
    // Dropping a detached DOM view also releases its obsolete render array,
    // media references and measured heights. History remains in the data cache.
    if (Number(chatId) !== Number(getRenderedChatId())) conversationWindows.delete(Number(chatId));
  };

  const clearConversationViewCache = () => {
    [...conversationViewCache.keys()].forEach(discardConversationView);
  };

  const cacheConversationView = (chatId = getRenderedChatId(), capturedTop) => {
    const normalizedChatId = Number(chatId);
    if (!normalizedChatId || Number(getRenderedChatId()) !== normalizedChatId || !messageArea.querySelector('.message-row')) return;
    const scrollTop = capturedTop ?? messageArea.scrollTop;
    captureInlineMessageDraft(messageArea.querySelector('[data-inline-message-editor]'));
    captureConversationViewport();
    discardConversationView(normalizedChatId);
    releaseObservedMedia(messageArea);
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
    messageArea.querySelectorAll('.message-media img').forEach(image => {
      // Reinsertion restarts CSS animations. Never fade a ready video cover
      // back up from a black background on every return to this chat.
      if (image.complete && image.naturalWidth && image.classList.contains('video-thumbnail')) image.dataset.previewWarm = 'true';
      image.resumeMediaPreview?.();
    });
    setFollowsEnd(view.atEnd);
    setRenderedChatId(normalizedChatId);
    // Setting scrollTop flushes styles and layout. Let the caller finish
    // activating the panel first, still within the same synchronous open.
    return () => {
      messageArea.scrollTop = view.scrollTop;
      scheduleConversationViewportCapture();
      syncConversationJumpBottom();
    };
  };

  const rememberConversation = (payload, { persist = true } = {}) => {
    const chatId = Number(payload?.chat?.id);
    if (!chatId) return;
    const cached = conversationCache.get(chatId);
    if (Number(cached?.peer_read_through || 0) > Number(payload.peer_read_through || 0)) {
      payload.peer_read_through = cached.peer_read_through;
      payload.peer_read_at = cached.peer_read_at;
    }
    reconcileReceipts(payload, cached?.messages || []);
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

  // Most pages already have increasing numeric IDs. Walk both snapshots in
  // lockstep and copy only when a stale response would roll back a receipt.
  // Local snapshots with a different order use the same semantics by ID.
  const isOrdered = (messages) => {
    let previous = 0;
    for (const message of messages) {
      if (!Number.isSafeInteger(message.id) || message.id <= previous) return false;
      previous = message.id;
    }
    return true;
  };

  const reconcileReceipts = (payload, previous) => {
    const messages = payload.messages;
    const through = Number(payload.peer_read_through || 0);
    if (!previous.length && !through) return;
    let byId;
    if (!isOrdered(previous) || !isOrdered(messages)) {
      byId = new Map();
      for (const prior of previous) {
        if (prior.mine && (prior.delivered_at || prior.read_at)) byId.set(Number(prior.id), prior);
      }
    }
    let cursor = 0;
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      if (!message.mine || (message.read_at && message.delivered_at)) continue;
      const id = Number(message.id);
      let prior;
      if (byId) prior = byId.get(id);
      else {
        while (cursor < previous.length && previous[cursor].id < id) cursor++;
        const candidate = previous[cursor];
        if (candidate?.id === id && candidate.mine && (candidate.delivered_at || candidate.read_at)) prior = candidate;
      }
      const readAt = id > 0 && id <= through ? payload.peer_read_at : null;
      if (!prior && !readAt) continue;
      const delivered = message.delivered_at || prior?.delivered_at || prior?.read_at || readAt || null;
      const read = message.read_at || prior?.read_at || readAt || null;
      if (message.delivered_at === delivered && message.read_at === read) continue;
      // The caller renders this payload immediately. Do not mutate a shared
      // list or the snapshot that a concurrent request is reconciling.
      if (payload.messages === messages) payload.messages = messages.slice();
      payload.messages[index] = { ...message, delivered_at: delivered, read_at: read };
    }
  };

  const warmConversation = (chatId) => {
    const targetChatId = Number(chatId);
    if (!targetChatId) return Promise.resolve(null);
    if (conversationWarmRequests.has(targetChatId)) return conversationWarmRequests.get(targetChatId);
    const userId = Number(getState()?.current_user?.id);
    const controller = new AbortController();
    const refreshFrom = conversationCache.get(targetChatId) || null;
    conversationWarmControllers.set(targetChatId, controller);
    const request = requestJson(`/api/chats/${targetChatId}/messages?peek=1&limit=80`, { signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted || Number(getState()?.current_user?.id) !== userId) return null;
        if (conversationCache.get(targetChatId)?.focus_message_id) return conversationCache.get(targetChatId);
        const current = conversationCache.get(targetChatId);
        const stateChat = getState()?.chats.find((chat) => Number(chat.id) === targetChatId);
        const refreshed = mergeHistoryPage(current, payload, {refreshFrom});
        const merged = mergePendingMessagePreviews(current, refreshed, stateChat?.last_message_id);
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
    const generation = warmGeneration;
    for (const chatId of candidates) {
      if (generation !== warmGeneration) return;
      if (composing()) { scheduleConversationWarm(); return; }
      if (getForegroundRequests() > 0) return;
      await warmConversation(chatId);
    }
  };

  const scheduleConversationWarm = (chats = getState()?.chats || []) => {
    window.clearTimeout(conversationWarmTimer);
    conversationWarmTimer = window.setTimeout(() => {
      conversationWarmTimer = 0;
      if (composing()) { scheduleConversationWarm(); return; }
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
    warmGeneration++;
    window.clearTimeout(conversationWarmTimer);
    conversationWarmTimer = 0;
    conversationWarmControllers.forEach((controller) => controller.abort());
  };

  return { discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm };
};
})();
