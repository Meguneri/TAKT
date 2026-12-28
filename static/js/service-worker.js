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

const shellCache = 'takt-public-shell-v1';
const shellURL = () => new URL('/?source=offline-shell', self.location.origin).href;
const publicResponse = response => response.status === 200 && !response.redirected && response.type === 'basic'
  && !/\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') || '');

const canRepairShell = () => !self.registration.installing && !self.registration.waiting
  && self.registration.active?.scriptURL === self.location.href;
const prepareOfflineShell = async (repair = false) => {
  const version = new URL(self.location.href).searchParams.get('v');
  if (!version || version === 'dev') return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const options = {credentials:'omit', redirect:'error', signal:controller.signal};
  try {
    const response = await fetch(shellURL(), {...options, cache:'no-store'});
    if (response.status >= 500) throw new Error('Offline shell unavailable');
    if (!publicResponse(response) || response.headers.get('x-takt-offline-shell') !== version
        || !response.headers.get('content-type')?.startsWith('text/html')) return;
    const html = await response.clone().text();
    if (!html.includes(`data-release="${version}"`)) return;
    const assets = new Set();
    for (const match of html.matchAll(/(?:src|href|data-account-security-script)="(\/(?:assets|static)\/[a-z0-9/_-]+\.(?:js|css|webmanifest)\?v=[a-zA-Z0-9_.:-]+)"/g)) {
      const url = new URL(match[1], self.location.origin);
      const tag = url.searchParams.get('v');
      if (url.origin !== self.location.origin || (!url.pathname.endsWith('.webmanifest')
          && tag !== version && !/^[a-f0-9]{64}$/.test(tag))) return;
      assets.add(url.href);
    }
    if (assets.size < 3 || assets.size > 64) return;
    // Fetch only public versioned code. Commit the HTML last so a failed
    // rollout or missing chunk leaves the previous complete shell usable.
    const cache = await caches.open(shellCache);
    const pending = [...assets];
    const staged = new Map();
    let total = 0;
    const fill = async () => {
      while (pending.length) {
        const url = pending.pop();
        const item = await fetch(url, options);
        const type = item.headers.get('content-type') || '';
        const valid = url.includes('.js?') ? /javascript/.test(type) : url.includes('.css?') ? /text\/css/.test(type) : /json/.test(type);
        if (!publicResponse(item) || !valid) throw new Error('Invalid offline resource');
        const size = (await item.clone().blob()).size;
        total += size;
        if (!size || size > 8 * 1024 * 1024 || total > 24 * 1024 * 1024) throw new Error('Offline resource limit');
        staged.set(url, item);
      }
    };
    await Promise.all(Array.from({length:4}, fill));
    const previous = new Set((await cache.keys()).map(entry => entry.url));
    try {
      for (const [url,item] of staged) {
        if (repair && !canRepairShell()) return;
        await cache.put(url,item);
      }
      if (repair && !canRepairShell()) return;
      await cache.put(shellURL(), response);
    } catch (error) {
      for (const url of assets) if (!previous.has(url)) await cache.delete(url);
      throw error;
    }
    for (const entry of await cache.keys()) {
      if (repair && !canRepairShell()) return;
      if (entry.url !== shellURL() && !assets.has(entry.url)) await cache.delete(entry);
    }
  } finally { clearTimeout(timer); controller.abort(); }
};

// The first worker can be active for push after a failed download. A page
// launch or reconnect repairs it, without reinstalling or downloading a warm shell.
let repairingShell;
const checkOfflineShell = async version => {
  if (!version || version !== new URL(self.location.href).searchParams.get('v') || !canRepairShell()) return;
  if (!repairingShell) {
    repairingShell = caches.match(shellURL(), {cacheName:shellCache}).then(stored => {
      if (stored?.headers.get('x-takt-offline-shell') !== version && canRepairShell()) return prepareOfflineShell(true);
    }).catch(() => {}).finally(() => { repairingShell = null; });
  }
  return repairingShell;
};

self.addEventListener('install', (event) => {
  event.waitUntil(prepareOfflineShell().catch(error => {
    // An unchanged worker URL and script will not install again. Keep the
    // working registration on a failed update so a repaired release can retry.
    // A first registration must still be available for push without a shell.
    if (self.registration.active) throw error;
  }).then(() => self.skipWaiting()));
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
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && ['/', '/messenger'].includes(url.pathname)
      && (!url.search || url.search === '?source=installed')) {
    event.respondWith(fetch(request).catch(async error => {
      const shell = await caches.match(shellURL(), {cacheName:shellCache});
      if (!shell) throw error;
      return shell;
    }));
    return;
  }
  if (!url.pathname.startsWith('/static/') && !url.pathname.startsWith('/assets/')) return;
  // Keep the release query: old JS must never accompany a new HTML document.
  const cacheKey = new Request(url.href, { method: 'GET', credentials: 'same-origin' });
  const cachePromise = staticDeadline(Promise.resolve().then(() => caches.open('takt-static-v1')), 1200);
  let lookup;
  const cachedResponse = () => {
    if (!lookup) lookup = (async () => {
      const bundled = versioned && typeof caches.match === 'function'
        ? await caches.match(cacheKey, {cacheName:shellCache}).catch(() => null) : null;
      return bundled || (await cachePromise)?.match(cacheKey);
    })();
    return staticDeadline(lookup, 500);
  };
  const versioned = Boolean(url.searchParams.get('v')) && /\.(js|css|webmanifest)$/.test(url.pathname);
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
      if (!publicResponse(response) || Number(response.headers.get('content-length')) > 8 * 1024 * 1024) {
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
  // A slow copy in the optional write queue must not hold the old worker
  // through an upgrade. This deadline never aborts the page's response.
  event.waitUntil(task.then(result => result.write && staticDeadline(result.write, 2500)).catch(() => {}));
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
// Persist only the recipient id. Zero revokes the binding across SW restarts.
// A missing record is a pre-upgrade subscription until the app next signs in.
const pushAccountURL = () => new URL('/__takt/push-account', self.location.origin).href;
let pushOwner;
let ownerUpdates = Promise.resolve();
const readOwner = async () => {
  if (pushOwner !== undefined || typeof caches === 'undefined') return pushOwner;
  const value = await boundedPushStorage((async () => {
    const cache = await caches.open('takt-push-deliveries-v1');
    const response = await cache.match(pushAccountURL());
    return response ? pushDeliveryId(await response.json()) : null;
  })());
  if (pushOwner === undefined) pushOwner = value;
  return pushOwner;
};
const matchesOwner = payload => pushOwner == null || (pushOwner > 0 && pushDeliveryId(payload?.user_id) === pushOwner);
self.addEventListener('message', event => {
  if (!event.source?.url || new URL(event.source.url).origin !== self.location.origin) return;
  if (event.data?.type === 'takt-check-offline-shell') {
    event.waitUntil(checkOfflineShell(event.data.release));
    return;
  }
  if (event.data?.type !== 'takt-push-account') return;
  const next = event.data.disabled ? 0 : pushDeliveryId(event.data.user_id);
  const previous = pushDeliveryId(event.data.previous_user_id);
  const pendingNotification = pushNotificationWork;
  ownerUpdates = ownerUpdates.catch(() => {}).then(async () => {
    const current = await readOwner();
    if (!next && previous && current && previous !== current) return;
    pushOwner = next;
    const save = boundedPushStorage((async () => {
      const cache = await caches.open('takt-push-deliveries-v1');
      await cache.put(pushAccountURL(),new Response(JSON.stringify(next)));
    })());
    await pendingNotification.catch(() => {});
    if (typeof self.registration.getNotifications === 'function') {
      for (const notification of await self.registration.getNotifications()) {
        if (!matchesOwner(notification.data)) notification.close();
      }
    }
    await save;
  });
  event.waitUntil(ownerUpdates);
});

self.addEventListener('pushsubscriptionchange', event => {
  // Only an authenticated page can attach a subscription with its current
  // CSRF token. With no window the next signed-in startup performs the repair.
  event.waitUntil(self.clients.matchAll({type:'window'}).then(windows => {
    for (const client of windows) client.postMessage({type:'takt-push-renew'});
  }));
});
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
    await ownerUpdates.catch(() => {});
    await readOwner();
    if (!matchesOwner(payload)) return;
    const unavailable = pushOwner === undefined && typeof caches !== 'undefined';
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visibleWindow = windows.find((client) => client.visibilityState === 'visible');
    const badgeUpdate = (async () => {
      if (!unavailable && typeof self.registration.setAppBadge === 'function' && payload.badge_count !== undefined) {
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
      visibleWindow.postMessage({ type: 'takt-push', payload:{user_id:payload.user_id,badge_count:payload.badge_count} });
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
      if (!matchesOwner(payload)) return;
      // A storage outage could be hiding a revocation. Keep the delivery
      // de-duplicated but never expose private text, avatars or deep links.
      if (unavailable) await self.registration.showNotification('Такт', {body:'Новое уведомление',silent:true});
      else await self.registration.showNotification(payload.title || 'Такт', {
      body: payload.body || 'Новое сообщение',
      icon: payload.avatar_url || '/assets/icons/app-icon-192.png?v=20260905meeting',
      badge: '/assets/icons/app-icon-192.png?v=20260905meeting',
      tag: payload.type === 'reaction' ? `takt-reaction-${payload.user_id}-${payload.chat_id}`
        : payload.chat_id ? `takt-chat-${payload.user_id || 0}-${payload.chat_id}` : 'takt-message',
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
    await ownerUpdates.catch(() => {});
    await readOwner();
    if (!matchesOwner(event.notification.data) || (pushOwner === undefined && typeof caches !== 'undefined')) return;
    const chatId = pushDeliveryId(event.notification.data?.chat_id);
    const user = pushDeliveryId(event.notification.data?.user_id);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows[0];
    if (existing) {
      await existing.focus();
      existing.postMessage({ type: 'takt-open-chat', chat_id: chatId, user_id: user });
      return;
    }
    await self.clients.openWindow(chatId ? '/#chat=' + chatId + (user ? '&user=' + user : '') : '/');
  })());
});
