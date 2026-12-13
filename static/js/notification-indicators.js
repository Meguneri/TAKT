(() => {
'use strict';

window.TaktNotificationIndicators = ({ app, tr, nativeFcmBridge, mobileLayoutPreference, presenceSurfaceActive, getState, getChatId }) => {
  const unreadCount = (state) => {
    let count = 0;
    for (const chat of state?.chats || []) {
      if ((chat.notification_mode || (chat.feed_key ? 'muted' : 'all')) === 'muted') continue;
      const value = Number(chat.unread_count || 0);
      if (Number.isFinite(value) && value > 0) count += value;
    }
    return count;
  };

  let latestTabSender = '';
  let senderAccount = null;
  const setLatestTabSender = (sender) => {
    latestTabSender = sender;
    senderAccount = getState()?.current_user?.id;
  };

  const syncTabNotification = () => {
    const state = getState();
    const unread = unreadCount(state);
    if (!unread || senderAccount !== state?.current_user?.id) latestTabSender = '';
    const count = unread > 99 ? '99+' : unread;
    const sender = latestTabSender ? latestTabSender + ' · ' : '';
    const title = unread ? '(' + count + ') ' + sender + tr('новое сообщение', 'new message') + ' — Такт' : 'Такт';
    if (document.title !== title) document.title = title;
  };

  let queuedBadge = null;
  let appliedBadge = null;
  let badgeTask = null;
  const flushBadges = async () => {
    try {
      while (queuedBadge) {
        const next = queuedBadge;
        queuedBadge = null;
        if (appliedBadge?.sink === next.sink && appliedBadge.count === next.count) continue;
        try {
          await next.write();
          appliedBadge = next;
        } catch { appliedBadge = null; }
      }
    } finally { badgeTask = null; }
  };

  const syncAppBadge = (explicitCount = null) => {
    const rawCount = explicitCount === null ? unreadCount(getState()) : Number(explicitCount || 0);
    const count = Number.isFinite(rawCount) ? Math.min(999, Math.max(0, Math.trunc(rawCount))) : 0;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke === 'function') {
      queuedBadge = { sink: invoke, count, write: () => invoke('set_unread_badge', { count }) };
    } else if (count > 0 && typeof navigator.setAppBadge === 'function') {
      queuedBadge = { sink: navigator.setAppBadge, count, write: () => navigator.setAppBadge(count) };
    } else if (count === 0 && typeof navigator.clearAppBadge === 'function') {
      queuedBadge = { sink: navigator.clearAppBadge, count, write: () => navigator.clearAppBadge() };
    } else return Promise.resolve();
    if (!badgeTask) badgeTask = Promise.resolve().then(flushBadges);
    return badgeTask;
  };

  const syncNativeVisibleConversation = () => {
    const bridge = nativeFcmBridge();
    if (typeof bridge?.setVisibleConversation !== 'function') return;
    const userId = Number(getState()?.current_user?.id || 0);
    const chatId = Number(getChatId() || 0);
    const visible = userId > 0 && chatId > 0 && presenceSurfaceActive()
      && (!mobileLayoutPreference.matches || app.classList.contains('chat-open'));
    try { bridge.setVisibleConversation(String(userId), String(chatId), visible); } catch {}
  };

  const clearNativeReadNotifications = (chatId, readThrough) => {
    const bridge = nativeFcmBridge();
    if (bridge?.supportsReadSync?.() !== true) return;
    const userId = Number(getState()?.current_user?.id);
    if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(chatId) || !Number.isSafeInteger(readThrough)
      || userId <= 0 || chatId <= 0 || readThrough <= 0) return;
    // Keep the fourth argument for compatibility with 0.8.28, but never ask that
    // build to remove legacy untagged notifications.
    try { bridge.clearReadNotifications(String(userId), String(chatId), String(readThrough), -1); } catch {}
  };

  return { syncTabNotification, setLatestTabSender, syncAppBadge, syncNativeVisibleConversation, clearNativeReadNotifications };
};
})();
