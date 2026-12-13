(() => {
'use strict';

window.TaktConversationWindow = ({
  messageArea, conversationWindows, conversationCache, conversationRenderStart,
  conversationRenderLimit, conversationRenderChunkSize, make, renderMessages,
  getActiveChatId, getRenderedChatId, isLoadingEarlier, setLoadingEarlier, isClosing,
}) => {
  let conversationWindowFrame = 0;

  const indexCache = new WeakMap();
  const messageIndexes = (state) => {
    let indexes = indexCache.get(state.messages);
    if (!indexes) {
      indexes = new Map();
      state.messages.forEach((message, index) => indexes.set(String(message.id), index));
      indexCache.set(state.messages, indexes);
    }
    return indexes;
  };

  const captureReadingAnchor = () => {
    const area = messageArea.getBoundingClientRect();
    for (const row of messageArea.querySelectorAll('.message-row[data-message-id]:not(.is-window-retained)')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > area.top + 1 && rect.top < area.bottom) {
        return { id: row.dataset.messageId, clientId: row.dataset.outboxClientId, offset: rect.top - area.top };
      }
    }
    return null;
  };

  const restoreReadingAnchor = (anchor, fallbackTop) => {
    const anchorId = anchor?.id ? CSS.escape(String(anchor.id)) : '';
    const clientId = anchor?.clientId ? CSS.escape(String(anchor.clientId)) : '';
    const row = (anchorId && messageArea.querySelector(`.message-row[data-message-id="${anchorId}"]:not(.is-window-retained)`))
      || (clientId && messageArea.querySelector(`.message-row[data-outbox-client-id="${clientId}"]:not(.is-window-retained)`));
    // Use the current position, not an old scrollTop: browser clamping or a
    // concurrent layout adjustment may already have moved the scrollport.
    messageArea.scrollTop = row
      ? messageArea.scrollTop + row.getBoundingClientRect().top - messageArea.getBoundingClientRect().top - anchor.offset
      : fallbackTop;
  };

  const measureConversationWindow = (chatId) => {
    const state = conversationWindows.get(chatId);
    if (!state) return;
    const width = messageArea.clientWidth;
    if (state.width !== width) { state.heights.clear(); state.width = width; }
    const rows = [...messageArea.querySelectorAll('.message-row:not(.is-window-retained)')];
    const rects = rows.map((row) => row.getBoundingClientRect());
    const indexes = messageIndexes(state);
    rows.forEach((row, index) => {
      const consecutive = rows[index + 1] && indexes.get(rows[index + 1].dataset.messageId) === indexes.get(row.dataset.messageId) + 1;
      state.heights.set(row.dataset.messageId,
        Math.max(1, (consecutive ? rects[index + 1].top : rects[index].bottom + 4) - rects[index].top));
    });
  };

  const conversationMessageHeight = (state, message) => state.heights.get(String(message.id))
    || (message.attachment || message.media ? 320 : 90 + Math.ceil(String(message.body || '').length / 40) * 18);

  const syncConversationWindowSpacers = (state) => {
    const rows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')].map((row) => [row.dataset.messageId, row]));
    const insert = (from, to, before = null) => {
      let size = 0;
      for (let index = from; index < to; index++) size += conversationMessageHeight(state, state.messages[index]);
      if (!size) return;
      const edge = from === 0 ? 'top' : before ? 'middle' : 'bottom';
      const spacer = make('div', `conversation-window-spacer is-${edge}`);
      spacer.setAttribute('aria-hidden', 'true'); spacer.style.height = `${size}px`;
      if (before?.previousElementSibling?.classList.contains('date-divider')) before = before.previousElementSibling;
      messageArea.insertBefore(spacer, before);
    };
    let previous = 0;
    state.visibleIndexes.forEach((index) => {
      insert(previous, index, rows.get(String(state.messages[index].id)));
      previous = index + 1;
    });
    insert(previous, state.messages.length);
  };

  const updateConversationWindow = () => {
    conversationWindowFrame = 0;
    const chatId = Number(getActiveChatId()), state = conversationWindows.get(chatId);
    if (!state || isLoadingEarlier() || Number(getRenderedChatId()) !== chatId || isClosing()) return;
    // Rows are direct children. Check only the edges that can reveal more
    // history, skipping controls, retained players and protected selections.
    const selector = '.message-row:not(.is-window-retained):not(.is-window-protected)';
    let first = state.start > 0 ? messageArea.firstElementChild : null;
    let last = state.end < state.messages.length ? messageArea.lastElementChild : null;
    while (first && !first.matches(selector)) first = first.nextElementSibling;
    while (last && !last.matches(selector)) last = last.previousElementSibling;
    if (!first && !last) return;
    const area = messageArea.getBoundingClientRect();
    if (!(first && first.getBoundingClientRect().top > area.top - 450)
        && !(last && last.getBoundingClientRect().bottom < area.bottom + 600)) return;
    const anchor = captureReadingAnchor();
    const top = messageArea.scrollTop;
    // At either end of a long fling into a spacer, paint the visible half
    // first instead of forcing layout for the entire buffer at once.
    const jumped = !anchor && state.messages.length > conversationRenderLimit;
    const atStart = jumped && top <= 140;
    const atEnd = jumped && messageArea.scrollHeight - top - messageArea.clientHeight <= 2;
    const limit = atStart || atEnd ? Math.ceil(conversationRenderLimit / 2) : conversationRenderLimit;
    let index = anchor ? (messageIndexes(state).get(anchor.id) ?? -1) : -1;
    if (index < 0 && !atStart && !atEnd) {
      let position = messageArea.querySelector('.earlier-messages')?.offsetHeight || 0;
      index = state.messages.findIndex((message) => {
        position += conversationMessageHeight(state, message);
        return position > top;
      });
      if (index < 0) index = state.messages.length - 1;
    }
    const start = atStart ? 0 : atEnd ? state.messages.length - limit
      : Math.max(0, Math.min(index - conversationRenderChunkSize, state.messages.length - limit));
    if (start === state.start && state.end === Math.min(state.messages.length, start + limit)) return;
    setLoadingEarlier(true);
    conversationRenderStart.set(chatId, start);
    renderMessages(conversationCache.get(chatId), true, false, limit);
    restoreReadingAnchor(anchor, atEnd ? messageArea.scrollHeight - messageArea.clientHeight : top);
    const mounted = state.messages;
    window.requestAnimationFrame(() => {
      try {
        // Fill the other half one frame later without losing the visible row.
        // A newer render or chat switch supersedes this work.
        if (limit === conversationRenderLimit || Number(getActiveChatId()) !== chatId
            || Number(getRenderedChatId()) !== chatId || isClosing()
            || conversationWindows.get(chatId) !== state || state.messages !== mounted
            || state.start !== start || !conversationCache.has(chatId)) return;
        const currentAnchor = captureReadingAnchor(), currentTop = messageArea.scrollTop;
        conversationRenderStart.set(chatId, atEnd ? mounted.length - conversationRenderLimit : 0);
        renderMessages(conversationCache.get(chatId), true);
        restoreReadingAnchor(currentAnchor, currentTop);
      } finally { setLoadingEarlier(false); }
    });
  };

  const scheduleConversationWindow = () => {
    if (!conversationWindowFrame) conversationWindowFrame = window.requestAnimationFrame(updateConversationWindow);
  };

  const normalizeConversationWindowStart = (start, messageCount) => {
    // A refreshed bounded page can contain fewer messages than the previous
    // cached window. Never render only a spacer with no actual message rows.
    if (!Number.isInteger(start) || start >= messageCount) {
      return Math.max(0, messageCount - conversationRenderChunkSize);
    }
    return Math.max(0, start);
  };

  return { captureReadingAnchor, restoreReadingAnchor, normalizeConversationWindowStart,
    measureConversationWindow, syncConversationWindowSpacers, scheduleConversationWindow };
};
})();
