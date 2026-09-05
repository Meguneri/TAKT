self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || (!url.pathname.startsWith('/static/') && !url.pathname.startsWith('/assets/'))) return;
  // Keep the release query: old JS must never accompany a new HTML document.
  const cacheKey = new Request(url.href, { method: 'GET', credentials: 'same-origin' });
  const cachePromise = caches.open('takt-static-v1');
  const controller = new AbortController();
  const networkPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('Static asset request timed out'));
      controller.abort();
    }, 12000);
    fetch(request, { signal: controller.signal }).then(resolve, reject).finally(() => clearTimeout(timeout));
  });
  event.waitUntil(Promise.all([cachePromise, networkPromise]).then(([cache, response]) => {
    if (response.ok && response.type === 'basic') return cache.put(cacheKey, response.clone());
    return null;
  }).catch(() => {}));
  event.respondWith((async () => {
    // A release-specific script/style cannot become fresher under the same URL.
    // Avoid holding startup behind another network round trip on every reload.
    if (url.searchParams.has('v') && /\.(js|css)$/.test(url.pathname)) {
      const cached = await Promise.race([
        cachePromise.then(cache => cache.match(cacheKey)).catch(() => null),
        new Promise(resolve => setTimeout(() => resolve(null), 500)),
      ]);
      if (cached) return cached;
    }
    return networkPromise.catch(async (error) => {
    if (url.searchParams.has('v') && /\.(js|css)$/.test(url.pathname)) throw error;
    const cached = await Promise.race([
      cachePromise.then(cache => cache.match(cacheKey)).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), 500)),
    ]);
    if (cached) return cached;
    throw error;
    });
  })());
});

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
      icon: '/assets/icons/app-icon-192.png?v=20260905meeting',
      badge: '/assets/icons/app-icon-192.png?v=20260905meeting',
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
