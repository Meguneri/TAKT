(() => {
'use strict';

window.TaktChatNotifications = ({
  app, tr, getState, getChatId, getSessionGeneration, getCommittedEventCursor, conversationCache, realtime,
  syncAppBadge, syncTabNotification, handleRealtimeEvents, flushCatchupNotification,
}) => {
  const syncFeedNotificationControl = (chat) => {
    const button = app.querySelector('[data-feed-notifications]');
    if (!button) return;
    button.hidden = !chat || Boolean(chat.saved);
    const mode = chat?.notification_mode || (chat?.feed_key ? 'muted' : 'all');
    const label = mode === 'muted'
      ? tr('Уведомления выключены. Настроить', 'Notifications are off. Configure')
      : mode === 'mentions'
        ? tr('Уведомления только об упоминаниях. Настроить', 'Mention notifications only. Configure')
        : tr('Уведомления включены. Настроить', 'Notifications are on. Configure');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.querySelector('use')?.setAttribute('href', mode === 'muted' ? '#icon-bell-off' : '#icon-bell');
  };

  let mentionUsername = '';
  let mentionPattern = null;
  const chatMessageNotificationAllowed = (chat, event) => {
    if (!chat) return false;
    const mode = chat.notification_mode || (chat.feed_key ? 'muted' : 'all');
    if (mode === 'muted') return false;
    if (mode !== 'mentions') return true;
    if (typeof (event.payload?.mentioned ?? event.mentioned) === 'boolean') return event.payload?.mentioned ?? event.mentioned;
    const username = String(getState()?.current_user?.username || '');
    if (username !== mentionUsername) {
      mentionUsername = username;
      const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      mentionPattern = escaped ? new RegExp(`(?:^|[^\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_])`, 'iu') : null;
    }
    return mentionPattern?.test(String(event.payload?.body || event.body || '')) ?? false;
  };

  const notificationModeCursors = new Map();
  const deferredChatNotifications = new Map();
  const notificationModeKey = (chatId, userId = getState()?.current_user?.id) => `${Number(userId)}:${Number(chatId)}`;
  const applyChatNotificationMode = (chatId, mode, cursor = 0) => {
    if (!['all', 'mentions', 'muted'].includes(mode)) return;
    const id = Number(chatId);
    const committedCursor = getCommittedEventCursor();
    if (Number(cursor) > 0 && Number(cursor) <= Math.max(notificationModeCursors.get(notificationModeKey(id))?.cursor || 0, committedCursor)) return;
    if (Number(cursor) > 0) notificationModeCursors.set(notificationModeKey(id), { cursor: Number(cursor), mode });
    const chat = getState()?.chats?.find((item) => Number(item.id) === id);
    if (chat) chat.notification_mode = mode;
    const cached = conversationCache.get(id);
    if (cached?.chat) cached.chat.notification_mode = mode;
    if (id === Number(getChatId())) syncFeedNotificationControl(chat || cached?.chat);
    app.querySelectorAll(`.view-card[data-chat-id="${id}"]`).forEach((card) => {
      card.classList.toggle('has-quiet-unread', Boolean(chat?.feed_key || cached?.chat?.feed_key) || mode === 'muted');
    });
    void syncAppBadge();
    syncTabNotification();
  };
  const preserveAcknowledgedNotificationModes = (nextState) => {
    for (const chat of nextState.chats || []) {
      const saved = notificationModeCursors.get(notificationModeKey(chat.id, nextState.current_user?.id));
      if (saved && Number(nextState.event_cursor || 0) < saved.cursor) chat.notification_mode = saved.mode;
    }
  };
  const flushDeferredChatNotifications = async () => {
    if (!deferredChatNotifications.size) return;
    const state = getState();
    const userId = Number(state?.current_user?.id);
    const generation = getSessionGeneration();
    const chatIds = new Set(state?.chats?.map((chat) => Number(chat.id)));
    const events = [];
    let deferred = false;
    for (const [key, saved] of deferredChatNotifications) {
      if (saved.userId !== userId) { deferredChatNotifications.delete(key); continue; }
      if (!chatIds.has(Number(saved.event.chat_id))) continue;
      deferredChatNotifications.delete(key);
      events.push(saved.event);
      deferred = deferred || saved.deferNotification;
    }
    if (!events.length) return;
    const notification = await handleRealtimeEvents(events, { notificationOnly: true, deferNotification: deferred,
      previousNotification: deferred ? realtime.catchupNotification : null });
    if (deferred && notification && generation === getSessionGeneration()) {
      realtime.catchupNotification = notification;
      if (!realtime.realtimeCatchingUp && !realtime.catchupNotificationTimer) realtime.catchupNotificationTimer = window.setTimeout(flushCatchupNotification, 2500);
    }
  };

  return { syncFeedNotificationControl, chatMessageNotificationAllowed, notificationModeKey, notificationModeCursors,
    deferredChatNotifications, applyChatNotificationMode, preserveAcknowledgedNotificationModes, flushDeferredChatNotifications };
};
})();
