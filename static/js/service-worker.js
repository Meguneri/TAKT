let staticCacheWrites = Promise.resolve();
// Keep sizes only. The actual keys remain authoritative if settings cleared
// the cache or the browser evicted responses while this worker was running.
let staticSizes = new Map();
const storeStaticAsset = (cache, key, response) => {
  const write = staticCacheWrites.catch(() => {}).then(async () => {
    const body = await response.blob();
    if (body.size > 8 * 1024 * 1024) return;
    const headers = new Headers(response.headers);
    headers.set('x-takt-cache-bytes', String(body.size));
    // The blob is already decoded, including for gzip responses.
    headers.delete('content-encoding');
    headers.set('content-length', String(body.size));
    await cache.put(key, new Response(body, {status:response.status, headers}));
    const path = new URL(key.url).pathname;
    const retained = new Map([[key.url, body.size]]);
    let bytes = body.size;
    for (const entry of (await cache.keys()).reverse()) {
      if (entry.url === key.url) continue;
      if (new URL(entry.url).pathname === path || retained.size >= 48 || bytes > 32 * 1024 * 1024) {
        await cache.delete(entry);
        continue;
      }
      let size = staticSizes.get(entry.url);
      if (size === undefined) {
        const stored = await cache.match(entry);
        if (!stored) continue;
        const recorded = stored.headers.get('x-takt-cache-bytes');
        size = recorded !== null && Number.isFinite(+recorded) && +recorded >= 0
          ? Number(recorded) : (await stored.blob()).size;
      }
      bytes += size;
      if (bytes > 32 * 1024 * 1024) await cache.delete(entry);
      else retained.set(entry.url, size);
    }
    staticSizes = retained;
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

const staticDeadline = (operation, ms) => {
  let timer;
  return Promise.race([
    operation,
    new Promise(resolve => { timer = setTimeout(() => resolve(null), ms); }),
  ]).catch(() => null).finally(() => clearTimeout(timer));
};

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || (!url.pathname.startsWith('/static/') && !url.pathname.startsWith('/assets/'))) return;
  // Keep the release query: old JS must never accompany a new HTML document.
  const cacheKey = new Request(url.href, { method: 'GET', credentials: 'same-origin' });
  const cachePromise = staticDeadline(Promise.resolve().then(() => caches.open('takt-static-v1')), 1200);
  let lookup;
  const cachedResponse = () => {
    if (!lookup) lookup = cachePromise.then(cache => cache?.match(cacheKey));
    return staticDeadline(lookup, 500);
  };
  const versioned = Boolean(url.searchParams.get('v')) && /\.(js|css)$/.test(url.pathname);
  const task = (async () => {
    if (versioned) {
      const cached = await cachedResponse();
      if (cached) return { response: cached };
    }
    const controller = new AbortController();
    let timer;
    try {
      const response = await Promise.race([
        fetch(request, { signal: controller.signal }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('Static asset request timed out'));
            controller.abort();
          }, 12000);
        }),
      ]);
      if (!response.ok || response.type !== 'basic' || Number(response.headers.get('content-length')) > 8 * 1024 * 1024) {
        return { response };
      }
      const copy = response.clone();
      return { response, write: cachePromise.then(cache => cache && storeStaticAsset(cache, cacheKey, copy)) };
    } catch (error) {
      // Reuse a slow exact lookup if network failed after the first deadline.
      const cached = await cachedResponse();
      if (cached) return { response: cached };
      throw error;
    } finally { clearTimeout(timer); }
  })();
  event.waitUntil(task.then(result => result.write).catch(() => {}));
  event.respondWith(task.then(result => result.response));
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
