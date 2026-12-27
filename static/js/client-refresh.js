(() => {
'use strict';

window.TaktClientRefresh = ({
  session, navigation, realtime, app, messageArea, tr, conversationCache, pendingSendsByChat, loadState, openChat, resumeStartupSession,
  cancelStartupJson, presenceSurfaceActive, retryVisibleImages, restartRealtime, scheduleOutboxFlush, scheduleRealtimeRefresh, checkConnection,
}) => {
  let pollBusy = false;
  let pollTimer = 0;

  const receiptNeedsRefresh = (chat, cached, historical) => {
    const id = Number(chat.last_sent_message_id);
    if (!id || chat.saved || !chat.last_sent_read_at) return false;
    if (cached?.peer_read_at && Number(cached.peer_read_through) >= id) return false;
    if (cached?.messages) {
      // On an unchanged live tail openChat fetches the latest 80 rows.
      // Older, unloaded receipts cannot be repaired by repeating that page.
      const page = historical ? cached.messages : cached.messages.slice(-80);
      const sent = page.find(message => Number(message.id) === id);
      if (!sent?.mine || sent.read_at || sent.provisional) return false;
      if (!historical && sent.kind !== 'system') return true;
    }
    // Focused history and system events may not display a receipt at all.
    const receipt = messageArea.querySelector(`[data-message-id="${id}"] .message-receipt`);
    return receipt && receipt.getAttribute('aria-label') !== tr('Прочитано', 'Read');
  };

  const poll = async () => {
    if (pollBusy || !session.serverState) return;
    if (session.cachedStartupPending) { void resumeStartupSession(); return; }
    pollBusy = true;
    try {
      const chatId = navigation.activeChatId;
      const owner = session.serverState.current_user?.id;
      const epoch = navigation.historyNavigationEpoch;
      const cached = conversationCache.get(chatId);
      // While reading an older page, the last rendered ID intentionally
      // differs from the live tail. Compare successive server summaries.
      const historical = cached?.focus_message_id && cached.next_after;
      const previousTail = historical ? session.serverState.chats.find(chat => chat.id === chatId)?.last_message_id : null;
      const state = await loadState(true);
      if (!chatId || chatId !== navigation.activeChatId || epoch !== navigation.historyNavigationEpoch
          || owner !== session.serverState?.current_user?.id || document.hidden || pendingSendsByChat.has(chatId)) return;
      const activeChat = state.chats.find(chat => chat.id === chatId);
      if (!activeChat) return;
      const expectedTail = historical ? previousTail || 0 : navigation.lastMessageId;
      if ((activeChat.last_message_id || 0) !== expectedTail || receiptNeedsRefresh(activeChat, conversationCache.get(chatId), historical)) {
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
