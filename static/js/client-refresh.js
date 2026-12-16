(() => {
'use strict';

window.TaktClientRefresh = ({
  session, navigation, realtime, app, messageArea, tr, pendingSendsByChat, loadState, openChat, resumeStartupSession,
  cancelStartupJson, presenceSurfaceActive, retryVisibleImages, restartRealtime, scheduleOutboxFlush, scheduleRealtimeRefresh, checkConnection,
}) => {
  let pollBusy = false;
  let pollTimer = 0;

  const poll = async () => {
    if (pollBusy || !session.serverState) return;
    if (session.cachedStartupPending) { void resumeStartupSession(); return; }
    pollBusy = true;
    try {
      const state = await loadState(true);
      const activeChat = state.chats.find((chat) => chat.id === navigation.activeChatId);
      const sentReceipt = activeChat?.last_sent_message_id
        ? messageArea.querySelector(`[data-message-id="${activeChat.last_sent_message_id}"] .message-receipt`)
        : null;
      const receiptNeedsRefresh = Boolean(!activeChat?.saved && activeChat?.last_sent_read_at && sentReceipt?.getAttribute('aria-label') !== tr('Прочитано', 'Read'));
      if (!document.hidden && !pendingSendsByChat.has(navigation.activeChatId) && ((activeChat?.last_message_id || 0) !== navigation.lastMessageId || receiptNeedsRefresh)) {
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
