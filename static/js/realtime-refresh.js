(() => {
'use strict';

window.TaktRealtimeRefresh = ({
  app, getChatId, isNavigating, openChat, loadState,
}) => {
  let realtimeRefreshConversationPending = false;
  let realtimeRefreshStatePending = false;
  let realtimeRefreshConversationTask = null;
  let realtimeRefreshStateTask = null;
  const scheduleRealtimeRefresh = (refreshConversation, refreshState) => {
    realtimeRefreshConversationPending ||= Boolean(refreshConversation);
    realtimeRefreshStatePending ||= Boolean(refreshState);
    // Each resource stays ordered and coalesces bursts independently. A slow
    // conversation must never hold up unread counts or other chat updates.
    if (realtimeRefreshConversationPending && !realtimeRefreshConversationTask && !isNavigating()) {
      realtimeRefreshConversationTask = (async () => {
        while (realtimeRefreshConversationPending && !isNavigating()) {
          realtimeRefreshConversationPending = false;
          const chatId = Number(getChatId());
          if (chatId && !document.hidden) {
            try { await openChat(chatId, true, app.classList.contains('chat-open')); }
            catch { /* Preserve the visible conversation fallback. */ }
          }
        }
      })().finally(() => {
        realtimeRefreshConversationTask = null;
        if (realtimeRefreshConversationPending && !isNavigating()) scheduleRealtimeRefresh(false, false);
      });
    }
    if (realtimeRefreshStatePending && !realtimeRefreshStateTask) {
      realtimeRefreshStateTask = (async () => {
        while (realtimeRefreshStatePending) {
          realtimeRefreshStatePending = false;
          try { await loadState(true); }
          catch { /* The durable event stream schedules the next state sync. */ }
        }
      })().finally(() => {
        realtimeRefreshStateTask = null;
        if (realtimeRefreshStatePending) scheduleRealtimeRefresh(false, false);
      });
    }
    return Promise.allSettled([realtimeRefreshConversationTask, realtimeRefreshStateTask]);
  };

  return { scheduleRealtimeRefresh };
};
})();
