(() => {
'use strict';

window.TaktConversationViewport = ({
  messageArea, conversationJumpBottom, conversationCache, conversationWindows, motionPreference,
  getUserId, getActiveChatId, getRenderedChatId, followsEnd, setFollowsEnd, getPendingViewport, setPendingViewport, isLoadingEarlier,
}) => {
  let conversationEndFrame = 0;
  let conversationViewportFrame = 0;
  const conversationViewportStorageKey = 'takt.conversation.viewport.v1';

  let lastStoredViewport = '';
  let storedUserId = 0, storedChatId = 0;

  const readConversationViewport = (userId) => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(conversationViewportStorageKey) || 'null');
      if (!saved || saved.version !== 1 || Number(saved.userId) !== Number(userId) || !Number(saved.chatId)) return null;
      return {
        version: 1,
        userId: Number(saved.userId),
        chatId: Number(saved.chatId),
        // Ignore reading anchors written by older releases as well.
        atEnd: true,
        messageId: '',
        offset: 0,
      };
    } catch { return null; }
  };

  const writeConversationViewport = (viewport) => {
    if (!viewport?.userId || !viewport?.chatId) return;
    try {
      const serialized = JSON.stringify({ version: 1, ...viewport });
      if (serialized === lastStoredViewport) return;
      sessionStorage.setItem(conversationViewportStorageKey, serialized);
      lastStoredViewport = serialized;
      storedUserId = viewport.userId;
      storedChatId = viewport.chatId;
    } catch {}
  };

  const captureConversationViewport = () => {
    const userId = Number(getUserId());
    const chatId = Number(getActiveChatId());
    if (!userId || !chatId || Number(getRenderedChatId()) !== chatId || !messageArea.querySelector('.message-row')) return null;
    // In-session chat switching keeps its own DOM/scroll cache. A full reload
    // always opens this chat at the end, even if the user was reading history.
    const viewport = { userId, chatId, atEnd: true, messageId: '', offset: 0 };
    writeConversationViewport(viewport);
    return viewport;
  };

  const scheduleConversationViewportCapture = () => {
    // We persist the chat identity, not each scroll offset.
    if (storedChatId && storedChatId === Number(getActiveChatId()) && storedUserId === Number(getUserId())) return;
    window.cancelAnimationFrame(conversationViewportFrame);
    conversationViewportFrame = window.requestAnimationFrame(captureConversationViewport);
  };

  let smoothEnd = null;
  const hasActiveEndMotion = chatId => smoothEnd?.chatId === chatId && !motionPreference.matches
    && Date.now() < smoothEnd.deadline;

  const syncConversationJumpBottom = () => {
    if (!conversationJumpBottom) return;
    const chatId = Number(getActiveChatId());
    const active = chatId && Number(getRenderedChatId()) === chatId && messageArea.querySelector('.message-row');
    // A focused search result always offers a way back. Hidden panels and
    // ongoing arrival scrolls don't need to force a full history layout.
    const visible = Boolean(active && (conversationCache.get(chatId)?.focus_message_id
      || (!hasActiveEndMotion(chatId) && messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight > 72)));
    if (conversationJumpBottom.hidden !== !visible) conversationJumpBottom.toggleAttribute('hidden', !visible);
  };

  let conversationHasLeftEnd = false;
  const scrollConversationToEnd = (smooth = false, { preserveMotion = false } = {}) => {
    const chatId = Number(getActiveChatId());
    const end = Math.max(0, messageArea.scrollHeight - messageArea.clientHeight);
    const distance = Math.max(0, end - messageArea.scrollTop);
    if (preserveMotion && hasActiveEndMotion(chatId) && distance > 1) {
      // ResizeObserver and receipt/history refreshes can run before the
      // browser paints even one frame of the current arrival scroll.
      if (smoothEnd.end === end) return;
      smooth = true;
    }
    smoothEnd = null;
    setFollowsEnd(true);
    conversationHasLeftEnd = false;
    if (conversationJumpBottom && !conversationJumpBottom.hidden) conversationJumpBottom.setAttribute('hidden', '');
    // Native smooth scrolling over hundreds of messages can take tens of
    // seconds. Keep nearby motion pleasant and make a distant jump immediate.
    // A virtual tail has no stable animation target. Move to the spacer
    // immediately and let the window replace it with the real last rows.
    const mounted = conversationWindows?.get(chatId);
    const useSmoothScroll = smooth && !motionPreference.matches && distance > 1 && distance <= messageArea.clientHeight * 2.5
      && !isLoadingEarlier() && (!mounted || mounted.end === mounted.messages.length);
    window.cancelAnimationFrame(conversationEndFrame);
    if (useSmoothScroll) {
      // A later refresh can still restore the end if native scrolling stalls.
      smoothEnd = { chatId, end, deadline: Date.now() + 650 };
      messageArea.scrollTo({ top: messageArea.scrollHeight, behavior: 'smooth' });
      scheduleConversationViewportCapture();
      return;
    }
    const applyEndPosition = () => {
      if (!followsEnd() || Number(getActiveChatId()) !== chatId || Number(getRenderedChatId()) !== chatId) return;
      const end = Math.max(0, messageArea.scrollHeight - messageArea.clientHeight);
      if (messageArea.scrollTop !== end) messageArea.scrollTop = messageArea.scrollHeight;
    };
    applyEndPosition();
    // A virtualized jump can replace its estimated spacer with measured rows,
    // increasing scrollHeight after the first frame. Follow that short layout
    // convergence so the user reaches the real last message, not the old max.
    let settlingFrames = 6;
    const settleEndPosition = () => {
      applyEndPosition();
      settlingFrames -= 1;
      if (settlingFrames > 0 && followsEnd()
          && Number(getActiveChatId()) === chatId && Number(getRenderedChatId()) === chatId) {
        conversationEndFrame = window.requestAnimationFrame(settleEndPosition);
      } else {
        conversationEndFrame = 0;
        scheduleConversationViewportCapture();
      }
    };
    conversationEndFrame = window.requestAnimationFrame(settleEndPosition);
  };

  const releaseConversationEnd = () => {
    // Subsequent wheel/touch events are already detached from the live end.
    if (!followsEnd() && conversationHasLeftEnd && !getPendingViewport()) return;
    setFollowsEnd(false);
    smoothEnd = null;
    // Input arrives before the browser applies its default scroll. A queued
    // event from the old bottom position must not cancel that reading intent.
    conversationHasLeftEnd = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight > 2;
    setPendingViewport(null);
    window.cancelAnimationFrame(conversationEndFrame);
  };

  const stabilizeConversationEnd = () => {
    if (followsEnd() && !isLoadingEarlier() && Number(getActiveChatId()) === Number(getRenderedChatId())) {
      scrollConversationToEnd(false, { preserveMotion: true });
    }
    syncConversationJumpBottom();
  };

  // scrollHeight also changes when media/fonts finish loading, not just when
  // the viewport resizes. Observe the rendered rows as well as the scrollport.
  const conversationResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(stabilizeConversationEnd) : null;
  // Re-observing unchanged rows triggers an initial resize delivery and
  // restarts end-position settling on every history refresh in WebKit.
  let observed = new Set();
  const observeConversationGeometry = () => {
    if (!conversationResizeObserver) return;
    const next = new Set([messageArea, ...messageArea.children]);
    for (const row of observed) {
      if (!next.has(row)) conversationResizeObserver.unobserve(row);
    }
    for (const row of next) {
      if (!observed.has(row)) conversationResizeObserver.observe(row);
    }
    observed = next;
  };

  const restoreStoredConversationViewport = (chatId) => {
    const viewport = getPendingViewport();
    if (!viewport || Number(viewport.chatId) !== Number(chatId)) return false;
    setPendingViewport(null);
    scrollConversationToEnd(false);
    return true;
  };

  const syncConversationScrollIntent = (remaining, focusedCursor) => {
    if (followsEnd()) {
      // Extending a native selection can scroll the transcript without
      // sending a wheel or touch gesture. Do not let the next resize of
      // the virtual window drag the selection straight back to the end.
      if (remaining > 72 && !hasActiveEndMotion(Number(getActiveChatId()))) {
        const selection = window.getSelection?.();
        if (selection && !selection.isCollapsed && messageArea.contains(selection.anchorNode)
            && messageArea.contains(selection.focusNode)) releaseConversationEnd();
      }
      return;
    }
    if (remaining > 2) conversationHasLeftEnd = true;
    if (conversationHasLeftEnd && !focusedCursor && remaining <= 2) setFollowsEnd(true);
  };

  const clearConversationViewport = () => {
    smoothEnd = null;
    conversationResizeObserver?.disconnect();
    observed.clear();
    lastStoredViewport = '';
    storedUserId = storedChatId = 0;
    sessionStorage.removeItem(conversationViewportStorageKey);
  };

  return { readConversationViewport, writeConversationViewport, captureConversationViewport, scheduleConversationViewportCapture,
    syncConversationJumpBottom, scrollConversationToEnd, releaseConversationEnd, stabilizeConversationEnd,
    observeConversationGeometry, restoreStoredConversationViewport, syncConversationScrollIntent, hasActiveEndMotion, clearConversationViewport };
};
})();
