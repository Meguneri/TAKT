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
    const rows = [...messageArea.querySelectorAll('.message-row:not(.is-window-retained):not(.is-window-protected)')];
    if (!rows.length) return;
    const area = messageArea.getBoundingClientRect(), first = rows[0].getBoundingClientRect(), last = rows.at(-1).getBoundingClientRect();
    if (!(state.start > 0 && first.top > area.top - 450) && !(state.end < state.messages.length && last.bottom < area.bottom + 600)) return;
    const anchor = captureReadingAnchor();
    let index = anchor ? (messageIndexes(state).get(anchor.id) ?? -1) : -1;
    if (index < 0) {
      let position = messageArea.querySelector('.earlier-messages')?.offsetHeight || 0;
      index = state.messages.findIndex((message) => {
        position += conversationMessageHeight(state, message);
        return position > messageArea.scrollTop;
      });
      if (index < 0) index = state.messages.length - 1;
    }
    const start = Math.max(0, Math.min(index - 18, state.messages.length - conversationRenderLimit));
    if (start === state.start) return;
    const top = messageArea.scrollTop;
    setLoadingEarlier(true);
    conversationRenderStart.set(chatId, start);
    renderMessages(conversationCache.get(chatId), true);
    restoreReadingAnchor(anchor, top);
    window.requestAnimationFrame(() => { setLoadingEarlier(false); });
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
