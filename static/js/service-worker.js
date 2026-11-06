let staticCacheWrites = Promise.resolve();
const storeStaticAsset = (cache, key, response) => {
  const write = staticCacheWrites.catch(() => {}).then(async () => {
    const body = await response.blob();
    if (body.size > 8 * 1024 * 1024) return;
    const headers = new Headers(response.headers);
    headers.set('x-takt-cache-bytes', String(body.size));
    for (const old of await cache.keys()) {
      if (new URL(old.url).pathname === new URL(key.url).pathname) await cache.delete(old);
    }
    await cache.put(key, new Response(body, {status:response.status, headers}));
    const entries = await cache.keys();
    let bytes = 0;
    for (const entry of entries.slice().reverse()) {
      const stored = await cache.match(entry);
      const size = Number(stored.headers.get('x-takt-cache-bytes')) || (await stored.blob()).size;
      bytes += size;
      if (bytes > 32 * 1024 * 1024 || entries.indexOf(entry) < entries.length - 48) await cache.delete(entry);
    }
  });
  staticCacheWrites = write;
  return write;
};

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
    if (response.ok && response.type === 'basic') return storeStaticAsset(cache, cacheKey, response.clone());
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

const pushDeliveryHistory = new Map();
const pushReadWatermarks = new Map();
let pushDeliveryHistoryReady = null;
let pushNotificationWork = Promise.resolve();
const pushDeliveryId = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const pushDeliveryKey = (payload) => {
  const reaction = payload.type === 'reaction';
  const values = [payload.user_id, payload.chat_id, reaction ? payload.notification_id : payload.message_id].map(pushDeliveryId);
  return values.every(Boolean) ? (reaction ? 'reaction:' : '') + values.join(':') : '';
};
const pushAlreadyRead = (payload) => {
  if (payload.type === 'reaction') return false;
  const message = pushDeliveryId(payload.message_id);
  return message > 0 && message <= (pushReadWatermarks.get(`${pushDeliveryId(payload.user_id)}:${pushDeliveryId(payload.chat_id)}`) || 0);
};
const prunePushDeliveryHistory = () => {
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  for (const [key, timestamp] of pushDeliveryHistory) if (!Number.isFinite(timestamp) || timestamp < cutoff) pushDeliveryHistory.delete(key);
  const oldest = [...pushDeliveryHistory].sort((a, b) => a[1] - b[1]);
  for (const [key] of oldest.slice(0, Math.max(0, oldest.length - 2048))) pushDeliveryHistory.delete(key);
};
const boundedPushStorage = (operation) => {
  let timer;
  return Promise.race([operation, new Promise(resolve => { timer = setTimeout(resolve, 250); })])
    .catch(() => {}).finally(() => clearTimeout(timer));
};
const pushDeliveryCacheKey = () => new URL('/__takt/push-deliveries', self.location.origin).href;
const loadPushDeliveryHistory = () => {
  if (!pushDeliveryHistoryReady) {
    pushDeliveryHistoryReady = boundedPushStorage((async () => {
      const cache = await caches.open('takt-push-deliveries-v1');
      const response = await cache.match(pushDeliveryCacheKey());
      const entries = response ? await response.json() : [];
      for (const item of Array.isArray(entries) ? entries.slice(-2048) : []) {
        if (!Array.isArray(item) || !/^(?:reaction:)?[1-9]\d*:[1-9]\d*:[1-9]\d*$/.test(item[0])) continue;
        pushDeliveryHistory.set(item[0], Math.max(Number(item[1]) || 0, pushDeliveryHistory.get(item[0]) || 0));
      }
      prunePushDeliveryHistory();
    })());
  }
  return pushDeliveryHistoryReady;
};
const savePushDeliveryHistory = () => boundedPushStorage((async () => {
  const cache = await caches.open('takt-push-deliveries-v1');
  prunePushDeliveryHistory();
  await cache.put(pushDeliveryCacheKey(), new Response(JSON.stringify([...pushDeliveryHistory]), {
    headers: {'Content-Type': 'application/json'},
  }));
})());

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try { payload = event.data?.json() || {}; } catch { payload = { body: event.data?.text() || '' }; }
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visibleWindow = windows.find((client) => client.visibilityState === 'visible');
    const badgeUpdate = (async () => {
      if (typeof self.registration.setAppBadge === 'function' && payload.badge_count !== undefined) {
        if (Number(payload.badge_count) > 0) await self.registration.setAppBadge(Number(payload.badge_count));
        else if (typeof self.registration.clearAppBadge === 'function') await self.registration.clearAppBadge();
      }
    })().catch(() => {});
    if (payload.type === 'read_sync') {
      const user = pushDeliveryId(payload.user_id), chat = pushDeliveryId(payload.chat_id), through = pushDeliveryId(payload.read_through);
      if (user && chat && through && typeof self.registration.getNotifications === 'function') {
        const key = `${user}:${chat}`;
        pushReadWatermarks.set(key, Math.max(through, pushReadWatermarks.get(key) || 0));
        while (pushReadWatermarks.size > 256) pushReadWatermarks.delete(pushReadWatermarks.keys().next().value);
        // A read arriving during notification/storage I/O must also dismiss the
        // in-flight post, not just notifications that already existed.
        await pushNotificationWork.catch(() => {});
        for (const notification of await self.registration.getNotifications()) {
          const data = notification.data || {};
          if (data.type !== 'reaction' && pushDeliveryId(data.user_id) === user && pushDeliveryId(data.chat_id) === chat
              && pushDeliveryId(data.message_id) > 0 && pushDeliveryId(data.message_id) <= through) notification.close();
        }
      }
      await badgeUpdate;
      return;
    }
    if (visibleWindow && !payload.force_show) {
      visibleWindow.postMessage({ type: 'takt-push', payload });
      await badgeUpdate;
      return;
    }
    // Exact IDs preserve out-of-order messages. Foreground synchronization above
    // never waits for storage. The ledger stores only IDs and timestamps.
    const notify = pushNotificationWork.catch(() => {}).then(async () => {
      if (pushAlreadyRead(payload) && !payload.force_show) return;
      const key = payload.force_show ? '' : pushDeliveryKey(payload);
      if (key) {
        await loadPushDeliveryHistory();
        prunePushDeliveryHistory();
        if (pushDeliveryHistory.has(key) || pushAlreadyRead(payload)) return;
      }
      await self.registration.showNotification(payload.title || 'Такт', {
      body: payload.body || 'Новое сообщение',
      icon: payload.avatar_url || '/assets/icons/app-icon-192.png?v=20260905meeting',
      badge: '/assets/icons/app-icon-192.png?v=20260905meeting',
      tag: payload.type === 'reaction' ? `takt-reaction-${payload.user_id}-${payload.chat_id}`
        : payload.chat_id ? 'takt-chat-' + payload.chat_id : 'takt-message',
      renotify: true,
      silent: Boolean(payload.silent),
      data: { type: payload.type, user_id: payload.user_id || null, message_id: payload.message_id || null,
        chat_id: payload.chat_id || null, url: payload.url || '/' },
      });
      if (key) {
        // Persist after a successful post, so permission/storage failures do not
        // consume a notification that was never shown.
        pushDeliveryHistory.set(key, Date.now());
        await savePushDeliveryHistory();
      }
    });
    pushNotificationWork = notify;
    await notify;
    await badgeUpdate;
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
