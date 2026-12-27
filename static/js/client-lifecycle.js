(() => {
'use strict';

window.TaktClientLifecycle = ({
  app, session, navigation, realtime, presenceSurfaceActive, notePresenceActivity, heartbeatPresence, suspendPresence,
  suspendForegroundSync, resumeForegroundSync, stopInlinePlayback, persistDraft, focusComposer, schedulePoll,
  refreshOpenNotificationStatus, setNativeAppForeground, syncNativeVisibleConversation, stopTyping, nativeFcmBridge,
  navigateToChat, openPendingNotification, cancelConnectionProbe, checkConnection, flushOperationalMetrics, syncBrandVisibility, recoverBrowserPush,
  syncVisibleChatCardStatuses, refreshHeaderStatus, outboxChannel, outboxTabId, restoreOutbox, openChat, scheduleOutboxFlush,
  hasCall, cleanupCall, captureLocalComposer, releaseClientDatabases, resetConversationDatabase, resetOutboxDatabase,
  resetComposerStorage, captureConversationViewport, resumeStartupSession, restartRealtime, loadState, syncAppBadge, poll,
}) => {
  const refreshVisiblePresence = () => {
    if (document.hidden) return;
    syncVisibleChatCardStatuses();
    refreshHeaderStatus();
  };

  const getUserId = () => Number(session.serverState?.current_user?.id || 0);
  let outboxSyncRunning = false;
  let pendingOutboxSignal = null;
  let pageEpoch = 0;
  const ownsSignal = (signal) => signal.userId === getUserId() && signal.generation === session.startupViewGeneration;

  const refreshRemoteOutbox = async () => {
    while (pendingOutboxSignal) {
      const signal = pendingOutboxSignal;
      pendingOutboxSignal = null;
      if (!ownsSignal(signal)) continue;
      try {
        await restoreOutbox();
        if (!ownsSignal(signal) || pendingOutboxSignal) continue;
        const activeChatId = navigation.activeChatId;
        if (activeChatId) await openChat(activeChatId, true, app.classList.contains('chat-open')).catch(() => {});
        if (ownsSignal(signal)) scheduleOutboxFlush();
      } catch { /* Local storage recovery and the regular outbox flush can retry. */ }
    }
    outboxSyncRunning = false;
  };

  const onOutboxSignal = (event) => {
    const userId = getUserId();
    if (!userId || event.data?.source === outboxTabId || Number(event.data?.userId) !== userId) return;
    pendingOutboxSignal = { userId, generation: session.startupViewGeneration };
    if (!outboxSyncRunning) {
      outboxSyncRunning = true;
      void refreshRemoteOutbox();
    }
  };

  const bindClientLifecycle = () => {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { suspendForegroundSync(); stopInlinePlayback(); void persistDraft().catch(() => {}); }
      if (presenceSurfaceActive()) {
        notePresenceActivity();
        void heartbeatPresence();
        void resumeForegroundSync();
        focusComposer();
      } else suspendPresence();
      schedulePoll();
      syncBrandVisibility();
      if (!document.hidden) { void checkConnection(); void refreshOpenNotificationStatus(); refreshVisiblePresence(); }
    });
    window.addEventListener('focus', () => {
      void refreshOpenNotificationStatus();
      if (!session.serverState) return;
      notePresenceActivity();
      void heartbeatPresence();
      void resumeForegroundSync();
    });
    window.addEventListener('blur', () => suspendPresence());
    for (const eventName of ['pointerdown', 'keydown', 'wheel']) {
      document.addEventListener(eventName, notePresenceActivity, { capture: true, passive: true });
    }
    window.addEventListener('takt-native-app-state', (event) => {
      const foreground = event.detail?.active !== false;
      setNativeAppForeground(foreground);
      syncNativeVisibleConversation();
      if (foreground) void refreshOpenNotificationStatus();
      if (!foreground) {
        suspendForegroundSync();
        stopInlinePlayback();
        void persistDraft().catch(() => {});
        stopTyping();
        suspendPresence(true);
        return;
      }
      notePresenceActivity();
      void heartbeatPresence();
      void resumeForegroundSync();
    });
    window.navigator?.serviceWorker?.addEventListener('message', (event) => {
      if (event.data?.type === 'takt-push-renew') { recoverBrowserPush?.(); return; }
      const recipient = Number(event.data?.user_id || event.data?.payload?.user_id || 0);
      if (recipient && (recipient !== getUserId() || session.cachedStartupPending || session.outboxSessionPaused)) return;
      if (event.data?.type === 'takt-open-chat' && event.data.chat_id) {
        const chatId = Number(event.data.chat_id);
        if (session.serverState?.chats?.some(chat => Number(chat.id) === chatId)) void navigateToChat(chatId);
      } else if (event.data?.type === 'takt-push') {
        if (event.data.payload?.badge_count !== undefined) void syncAppBadge(event.data.payload.badge_count);
        void poll();
      }
    });
    window.addEventListener('takt-open-call', (event) => {
      // A cold launch already loads state after authentication. A warm launch
      // must refresh it even if no new realtime event arrives after the tap.
      if (!getUserId() || Number(event.detail?.userId) !== getUserId()) return;
      void loadState(false).catch(() => {});
    });
    window.addEventListener('takt-open-chat', (event) => {
      if (!session.serverState || session.cachedStartupPending || session.outboxSessionPaused || session.accountSwitchPending) return;
      if (event.detail?.userId && Number(event.detail.userId) !== Number(session.serverState.current_user?.id)) return;
      const bridge = nativeFcmBridge();
      if (bridge?.consumeNotificationTarget) {
        void openPendingNotification();
        return;
      }
      const pendingChatId = Number(bridge?.consumePendingChatId?.() || 0);
      const chatId = Number(event.detail?.chatId || pendingChatId);
      if (chatId && session.serverState?.chats.some((chat) => Number(chat.id) === chatId)) void navigateToChat(chatId);
    });
    window.addEventListener('online', () => { cancelConnectionProbe(); void resumeForegroundSync(); recoverBrowserPush?.(); void checkConnection({interactive: true}); void flushOperationalMetrics(); });
    // A success on the previous network says nothing about the new one.
    // Probe once now. Some WebViews report offline while the API still works.
    window.addEventListener('offline', () => { suspendForegroundSync(); void checkConnection({interactive: true}); });
    window.setInterval(() => { if (!document.hidden) void checkConnection(); }, 5000);
    window.setInterval(refreshVisiblePresence, 60000);
    syncBrandVisibility();
    void checkConnection();
    outboxChannel?.addEventListener('message', onOutboxSignal);
    window.addEventListener('pagehide', (event) => {
      ++pageEpoch;
      if (event.persisted && getUserId()) session.restoredOwnerPending = true;
      suspendForegroundSync();
      stopInlinePlayback();
      if (hasCall()) cleanupCall('', false);
      captureLocalComposer();
      // A normal navigation closes connections after pending transactions settle.
      // Closing here races with the outbox/draft writes started before navigation.
      releaseClientDatabases(event.persisted);
      resetConversationDatabase();
      resetOutboxDatabase();
      resetComposerStorage();
      captureConversationViewport();
      void flushOperationalMetrics(true);
      stopTyping();
      suspendPresence(true);
      realtime.realtimeRunning = false;
      realtime.realtimeAbort?.abort();
    });
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted || !session.serverState?.current_user) return;
      if (session.cachedStartupPending) { session.restoredOwnerPending = false; void resumeStartupSession(); return; }
      // A frozen tab can miss both an account switch and its storage event.
      // Keep pending drafts local until the cookie has been checked again.
      const epoch = ++pageEpoch, userId = getUserId();
      session.restoredOwnerPending = true;
      const current = () => epoch === pageEpoch && userId === getUserId() && session.restoredOwnerPending;
      let delay = 3000;
      const retry = () => {
        if (!current()) return;
        window.setTimeout(resume, delay);
        delay = Math.min(delay * 2, 30000);
      };
      const resume = async () => {
        if (!current()) return;
        if (session.outboxSessionPaused) return retry();
        const generation = session.startupViewGeneration;
        try { await loadState(true); }
        catch { return retry(); }
        if (!current()) return;
        if (session.outboxSessionPaused || generation !== session.startupViewGeneration) return retry();
        session.restoredOwnerPending = false;
        restartRealtime();
        schedulePoll();
        scheduleOutboxFlush();
      };
      void resume();
    });
  };

  return { bindClientLifecycle };
};
})();
