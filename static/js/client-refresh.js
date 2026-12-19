(() => {
'use strict';

window.TaktClientRefresh = ({
  session, navigation, realtime, app, messageArea, tr, conversationCache, pendingSendsByChat, loadState, openChat, resumeStartupSession,
  cancelStartupJson, presenceSurfaceActive, retryVisibleImages, restartRealtime, scheduleOutboxFlush, scheduleRealtimeRefresh, checkConnection,
}) => {
  let pollBusy = false;
  let pollTimer = 0;

  const poll = async () => {
    if (pollBusy || !session.serverState) return;
    if (session.cachedStartupPending) { void resumeStartupSession(); return; }
    pollBusy = true;
    try {
      const chatId = navigation.activeChatId;
      const cached = conversationCache.get(chatId);
      // While reading an older page, the last rendered ID intentionally
      // differs from the live tail. Compare successive server summaries.
      const historical = cached?.focus_message_id && cached.next_after;
      const previousTail = historical ? session.serverState.chats.find(chat => chat.id === chatId)?.last_message_id : null;
      const state = await loadState(true);
      if (!chatId || chatId !== navigation.activeChatId || document.hidden || pendingSendsByChat.has(chatId)) return;
      const activeChat = state.chats.find(chat => chat.id === chatId);
      if (!activeChat) return;
      const sentReceipt = activeChat.last_sent_message_id
        ? messageArea.querySelector(`[data-message-id="${activeChat.last_sent_message_id}"] .message-receipt`)
        : null;
      const receiptNeedsRefresh = !activeChat.saved && activeChat.last_sent_read_at && (!historical || sentReceipt)
        && sentReceipt?.getAttribute('aria-label') !== tr('Прочитано', 'Read');
      const expectedTail = historical ? previousTail || 0 : navigation.lastMessageId;
      if ((activeChat.last_message_id || 0) !== expectedTail || receiptNeedsRefresh) {
        await openChat(navigation.activeChatId, true, app.classList.contains('chat-open'));
      }
    } catch { /* the next cycle retries */ }
    finally { pollBusy = false; }
  };

  const schedulePoll = () => {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(async () => {
      await poll();
      schedulePoll();
    }, realtime.realtimeConnected ? (document.hidden ? 60000 : 15000) : (document.hidden ? 10000 : 2500));
  };

  let foregroundSyncTask = null;
  const suspendForegroundSync = () => {
    foregroundSyncTask = null;
    if (session.serverState?.current_user) cancelStartupJson();
  };
  const resumeForegroundSync = () => {
    if (!session.serverState?.current_user || !presenceSurfaceActive()) return foregroundSyncTask;
    if (session.cachedStartupPending) return resumeStartupSession();
    retryVisibleImages();
    // macOS can deliver visibility, focus and online together. One authoritative
    // refresh is enough; do not abort the replacement realtime request again.
    if (foregroundSyncTask) return foregroundSyncTask;
    restartRealtime();
    schedulePoll();
    scheduleOutboxFlush();
    const task = (async () => {
      const chatId = Number(navigation.activeChatId);
      // The selected conversation is known locally. Fetch it immediately;
      // a large chat list or a slow state response must not hold it hostage.
      // A just-cancelled navigation may still be unwinding its microtasks.
      // Retain this refresh until its finally block releases the navigation.
      if (chatId && navigation.chatNavigationToken) scheduleRealtimeRefresh(true, false);
      const conversation = chatId ? openChat(chatId, true, app.classList.contains('chat-open')) : Promise.resolve();
      const results = await Promise.allSettled([loadState(true), conversation]);
      if (presenceSurfaceActive() && results.some((result) => result.status === 'rejected' && result.reason?.name !== 'AbortError')) void checkConnection();
    })().catch(() => { void checkConnection(); }).finally(() => {
      if (foregroundSyncTask === task) foregroundSyncTask = null;
    });
    foregroundSyncTask = task;
    return foregroundSyncTask;
  };
  return { poll, schedulePoll, suspendForegroundSync, resumeForegroundSync };
};
})();
