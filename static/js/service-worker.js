self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try { payload = event.data?.json() || {}; } catch { payload = { body: event.data?.text() || '' }; }
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visibleWindow = windows.find((client) => client.visibilityState === 'visible');
    if (typeof self.registration.setAppBadge === 'function' && payload.badge_count !== undefined) {
      if (Number(payload.badge_count) > 0) await self.registration.setAppBadge(Number(payload.badge_count));
      else if (typeof self.registration.clearAppBadge === 'function') await self.registration.clearAppBadge();
    }
    if (visibleWindow && !payload.force_show) {
      visibleWindow.postMessage({ type: 'takt-push', payload });
      return;
    }
    await self.registration.showNotification(payload.title || 'Такт', {
      body: payload.body || 'Новое сообщение',
      icon: '/assets/icons/app-icon-192.png?v=20260830b',
      badge: '/assets/icons/app-icon-192.png?v=20260830b',
      tag: payload.chat_id ? 'takt-chat-' + payload.chat_id : 'takt-message',
      renotify: true,
      silent: Boolean(payload.silent),
      data: { chat_id: payload.chat_id || null, url: payload.url || '/' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const chatId = event.notification.data?.chat_id;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows[0];
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: 'takt-open-chat', chat_id: chatId });
      return;
    }
    await self.clients.openWindow(chatId ? '/#chat=' + chatId : '/');
  })());
});
