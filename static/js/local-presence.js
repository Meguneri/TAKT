(() => {
'use strict';

window.TaktLocalPresence = ({
  getState, getChatId, getNativeAppForeground, requestJson, messageInput, confirmReadWhileComposing,
  markChatReadAfterIdle, onLoginAlert,
}) => {
  let presenceTimer = 0;
  let presenceInactiveTimer = 0;
  let presenceHeartbeatBusy = false;
  let lastPresenceActivityAt = Date.now();
  const presenceIdleMs = 60_000;
  let typingTimer = 0;
  let localTypingChatId = null;
  let lastTypingSentAt = 0;

  const nativeAppIsForeground = () => {
    try {
      if (window.TaktNativeAppState?.isForeground) return Boolean(window.TaktNativeAppState.isForeground());
    } catch { /* the web fallback below remains authoritative */ }
    return getNativeAppForeground();
  };
  const hasNativeAppStateBridge = () => typeof window.TaktNativeAppState?.isForeground === 'function';
  const presenceSurfaceActive = () => !document.hidden && nativeAppIsForeground()
    && (hasNativeAppStateBridge() || document.hasFocus());
  const presenceRecentlyActive = (now = Date.now()) => now - lastPresenceActivityAt < presenceIdleMs;
  const presenceWindowActive = () => presenceSurfaceActive() && presenceRecentlyActive();

  const publishTyping = async (chatId, typing) => {
    const targetChatId = Number(chatId);
    const state = getState();
    if (!targetChatId || !state) return;
    const chat = state.chats?.find((item) => Number(item.id) === targetChatId);
    if (chat?.read_only || chat?.feed_key) return;
    try {
      await requestJson('/api/chats/' + targetChatId + '/typing', {
        method: 'POST',
        body: JSON.stringify({ typing: Boolean(typing) }),
        keepalive: !typing,
      });
    } catch { /* typing is intentionally best-effort */ }
  };

  const stopTyping = (chatId = localTypingChatId) => {
    window.clearTimeout(typingTimer);
    typingTimer = 0;
    if (!chatId) return;
    const targetChatId = Number(chatId);
    if (Number(localTypingChatId) === targetChatId) localTypingChatId = null;
    lastTypingSentAt = 0;
    void publishTyping(targetChatId, false);
  };

  const scheduleTyping = () => {
    const chatId = Number(getChatId());
    const chat = getState()?.chats.find((item) => Number(item.id) === chatId);
    if (chat?.saved || chat?.read_only || chat?.feed_key) {
      stopTyping();
      return;
    }
    if (!chatId || !messageInput.value.trim()) {
      stopTyping();
      return;
    }
    const now = Date.now();
    if (Number(localTypingChatId) !== chatId || now - lastTypingSentAt > 3000) {
      if (localTypingChatId && Number(localTypingChatId) !== chatId) stopTyping(localTypingChatId);
      localTypingChatId = chatId;
      lastTypingSentAt = now;
      void publishTyping(chatId, true);
      void confirmReadWhileComposing(chatId);
    }
    window.clearTimeout(typingTimer);
    typingTimer = window.setTimeout(() => stopTyping(chatId), 1800);
  };

  const presenceId = (() => {
    const key = 'takt.presence.id';
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) return stored;
      const created = crypto.randomUUID();
      sessionStorage.setItem(key, created);
      return created;
    } catch { return crypto.randomUUID(); }
  })();
  const publishPresence = (active, keepalive = false) => requestJson('/api/presence', {
    method: 'POST', body: JSON.stringify({ active, presence_id: presenceId }), keepalive,
  });
  const heartbeatPresence = async () => {
    window.clearTimeout(presenceTimer);
    presenceTimer = 0;
    window.clearTimeout(presenceInactiveTimer);
    presenceInactiveTimer = 0;
    if (!getState() || presenceHeartbeatBusy) return;
    if (!presenceWindowActive()) { suspendPresence(true); return; }
    presenceHeartbeatBusy = true;
    try {
      const owner = getState()?.current_user?.id;
      const data = await publishPresence(true);
      if (data?.login_alert && owner === getState()?.current_user?.id) onLoginAlert?.();
    } catch { /* the realtime reconnect loop also detects connectivity */ }
    finally {
      presenceHeartbeatBusy = false;
      const activeFor = Date.now() - lastPresenceActivityAt;
      const idleRemaining = presenceIdleMs - activeFor;
      if (presenceSurfaceActive() && idleRemaining > 0) {
        presenceTimer = window.setTimeout(heartbeatPresence, Math.min(22000, idleRemaining + 25));
      }
    }
  };
  const notePresenceActivity = (event = null) => {
    if (!presenceSurfaceActive()) return;
    const wasIdle = !presenceRecentlyActive();
    lastPresenceActivityAt = Date.now();
    if (getState() && (wasIdle || (!presenceTimer && !presenceHeartbeatBusy))) void heartbeatPresence();
    if (wasIdle && event?.target?.closest?.('.chat-panel')) markChatReadAfterIdle();
  };
  const suspendPresence = (immediate = false) => {
    window.clearTimeout(presenceTimer);
    presenceTimer = 0;
    window.clearTimeout(presenceInactiveTimer);
    presenceInactiveTimer = 0;
    if (!getState()) return;
    const publishInactive = () => { if (immediate || !presenceWindowActive()) void publishPresence(false, immediate).catch(() => {}); };
    if (immediate) publishInactive();
    else presenceInactiveTimer = window.setTimeout(publishInactive, 1200);
  };

  return { presenceSurfaceActive, presenceWindowActive, heartbeatPresence, notePresenceActivity, suspendPresence, stopTyping, scheduleTyping };
};
})();
