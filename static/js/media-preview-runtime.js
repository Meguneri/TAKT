(() => {
'use strict';

window.TaktMediaPreviewRuntime = () => {
  const readyMediaPreviews = new Map();
  const previewProbes = new Map();
  let readyMediaPreviewBytes = 0;
  let readyMediaPreviewEpoch = 0;
  // A detached cache entry can reuse a decoded response. On a memory-cache
  // miss it must wait for a visible consumer instead of starting a second GET.
  const detachedCopy = (url) => {
    const image = new Image();
    image.decoding = 'async';
    image.loading = 'lazy';
    image.src = url;
    return image;
  };
  const cachedMediaPreview = (url) => {
    const cached = readyMediaPreviews.get(url);
    if (!cached) return null;
    readyMediaPreviews.delete(url);
    if (Date.now() - cached.at > 86400000 || (cached.image.complete && !cached.image.naturalWidth)) {
      readyMediaPreviewBytes -= cached.bytes;
      return null;
    }
    readyMediaPreviews.set(url, cached);
    return cached.image;
  };
  // Hand a decoded frame to the row before its first paint. Only a clean,
  // detached image stays in the cache; row listeners and references never do.
  const takeMediaPreview = (url) => {
    const entry = readyMediaPreviews.get(url);
    const image = cachedMediaPreview(url);
    if (!image?.complete || !image.naturalWidth || image.isConnected) {
      // A browser can refetch a no-store URL for the cache copy and get a
      // network error. Use the decoded upgrade once, only after a row has
      // released it. Never pull a child out of a live or parked conversation.
      const frame = entry?.releasedFrame?.deref();
      if (!frame || Date.now() - entry.at > 86400000 || frame.parentNode || frame.isConnected
          || frame.src !== url || !frame.complete || !frame.naturalWidth || frame.dataset.previewQuality !== 'display'
          || frame.classList.contains('attachment-preview-upgrade')) return null;
      entry.releasedFrame = null;
      frame.style?.removeProperty('opacity');
      return frame;
    }
    entry.releasedFrame = null;
    entry.image = detachedCopy(url);
    return image;
  };
  const rememberMediaPreview = (url, image, epoch, isUpgrade = false) => {
    // Outbox Blob URLs are revoked on acknowledgement. Keeping a second Image
    // here cannot warm a later visit and needlessly retains its decoded frame.
    if (String(url).startsWith('blob:')) return;
    const bytes = image.naturalWidth * image.naturalHeight * 4;
    if (epoch !== readyMediaPreviewEpoch || !bytes || bytes > 16 * 1024 * 1024) return;
    const previous = readyMediaPreviews.get(url);
    if (previous) readyMediaPreviewBytes -= previous.bytes;
    readyMediaPreviews.delete(url);
    // Never retain a message DOM node (or an animated original) through this cache.
    const now = Date.now();
    const reusable = previous && previous.bytes === bytes && now - previous.at <= 86400000
      && previous.image.complete && previous.image.naturalWidth > 0;
    const retained = reusable ? previous.image : detachedCopy(url);
    // The cache must never keep the message, its listeners or its parent alive.
    const releasedFrame = isUpgrade && typeof WeakRef === 'function' ? new WeakRef(image) : null;
    readyMediaPreviews.set(url, { image: retained, bytes, at: now, releasedFrame });
    readyMediaPreviewBytes += bytes;
    while (readyMediaPreviewBytes > 16 * 1024 * 1024 || readyMediaPreviews.size > 64) {
      let oldest = readyMediaPreviews.keys().next().value;
      // Keep the small 160px posters useful when full frames crowd out
      // earlier messages. The same byte and entry caps still apply.
      if (readyMediaPreviewBytes > 16 * 1024 * 1024) {
        for (const [key, frame] of readyMediaPreviews) {
          if (key !== url && frame.bytes > 160 * 160 * 4) { oldest = key; break; }
        }
      }
      readyMediaPreviewBytes -= readyMediaPreviews.get(oldest).bytes;
      readyMediaPreviews.delete(oldest);
    }
  };
  const probeMediaPreview = (url) => {
    const pending = previewProbes.get(url);
    if (pending) return pending.promise;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const probe = { controller, deadline: window.setTimeout(() => controller?.abort(), 2500) };
    // Share the authenticated, bodyless status request between mounted consumers.
    probe.promise = Promise.resolve().then(() => previewProbes.get(url) === probe ? fetch(url, {
      method: 'HEAD', credentials: 'include', cache: 'no-store', signal: controller?.signal,
    }) : null).catch(() => null).finally(() => {
      window.clearTimeout(probe.deadline);
      if (previewProbes.get(url) === probe) previewProbes.delete(url);
    });
    previewProbes.set(url, probe);
    return probe.promise;
  };

  const upgradeQueue = [];
  let nextUpgrade = 0;
  let activeUpgrades = 0;
  let draining = false;
  const drainUpgrades = () => {
    if (draining) return;
    draining = true;
    try {
      while (activeUpgrades < 4 && nextUpgrade < upgradeQueue.length) {
        const operation = upgradeQueue[nextUpgrade];
        upgradeQueue[nextUpgrade++] = null;
        activeUpgrades += 1;
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          activeUpgrades -= 1;
          drainUpgrades();
        };
        try { operation(release); }
        catch (error) { release(); throw error; }
      }
    } finally {
      draining = false;
      if (nextUpgrade === upgradeQueue.length) {
        upgradeQueue.length = 0;
        nextUpgrade = 0;
      }
    }
  };
  const queueAttachmentPreviewUpgrade = (operation) => {
    upgradeQueue.push(operation);
    drainUpgrades();
  };

  const attachmentPreviewConsumers = new Map();
  const attachmentPreviewRemovalObserver = typeof MutationObserver === 'function' ? new MutationObserver(() => {
    // Only the four active upgrades are retained and inspected. Removing an
    // album frees its slots immediately instead of waiting for network timers.
    [...attachmentPreviewConsumers].forEach(([image, cancel]) => {
      if (!image.isConnected) cancel();
    });
  }) : null;
  const observeAttachmentPreviewConsumer = (image, cancel) => {
    if (!attachmentPreviewRemovalObserver) return () => {};
    if (!attachmentPreviewConsumers.size) attachmentPreviewRemovalObserver.observe(document.body, { childList: true, subtree: true });
    attachmentPreviewConsumers.set(image, cancel);
    return () => {
      if (attachmentPreviewConsumers.get(image) === cancel) attachmentPreviewConsumers.delete(image);
      if (!attachmentPreviewConsumers.size) attachmentPreviewRemovalObserver.disconnect();
    };
  };
  const clear = () => {
    readyMediaPreviewEpoch += 1;
    readyMediaPreviews.clear();
    readyMediaPreviewBytes = 0;
    for (const { controller, deadline } of previewProbes.values()) {
      window.clearTimeout(deadline);
      controller?.abort();
    }
    previewProbes.clear();
    upgradeQueue.length = 0;
    nextUpgrade = 0;
    for (const cancel of attachmentPreviewConsumers.values()) cancel();
  };

  return {
    cachedMediaPreview, takeMediaPreview, rememberMediaPreview, probeMediaPreview, clear,
    getMediaPreviewBytes: () => readyMediaPreviewBytes, getMediaPreviewEpoch: () => readyMediaPreviewEpoch,
    queueAttachmentPreviewUpgrade, observeAttachmentPreviewConsumer,
  };
};
})();
