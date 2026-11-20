(() => {
'use strict';

window.TaktMediaPreviews = ({
  messageArea, motionPreference, make, iconMarkup, previewableAttachmentKind, loadImageSource,
  attachmentPreviewUrl, attachmentPlaybackUrl, recordUiMetric, waitForClientOperation, isCurrentOutboxItem,
}) => {
  const loadFullMediaImage = (image) => {
    const fullUrl = image?.dataset.fullMediaUrl;
    if (!fullUrl || image.getAttribute('src') === fullUrl || image.dataset.fullMediaLoading === 'true') return;
    image.dataset.fullMediaLoading = 'true';
    const requestToken = `${Date.now()}-${Math.random()}`;
    image.dataset.fullMediaRequest = requestToken;
    const fullImage = new Image();
    fullImage.decoding = 'async'; fullImage.referrerPolicy = 'no-referrer';
    fullImage.addEventListener('load', () => {
      if (image.isConnected && image.dataset.fullMediaRequest === requestToken && image.dataset.fullMediaVisible !== 'false') image.src = fullUrl;
      delete image.dataset.fullMediaLoading;
    }, { once: true });
    fullImage.addEventListener('error', () => { delete image.dataset.fullMediaLoading; }, { once: true });
    fullImage.src = fullUrl;
  };
  const mediaFullObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      entry.target.dataset.fullMediaVisible = String(entry.isIntersecting);
      if (entry.isIntersecting) {
        if (!motionPreference.matches) loadFullMediaImage(entry.target);
        return;
      }
      const previewUrl = entry.target.dataset.previewMediaUrl;
      if (previewUrl && entry.target.src !== previewUrl) entry.target.src = previewUrl;
    });
  }, { root: messageArea, rootMargin: '260px 0px' }) : null;
  const releaseObservedMedia = (root) => root?.querySelectorAll?.('[data-full-media-url]').forEach((image) => mediaFullObserver?.unobserve(image));

  const outboxObjectUrls = new Map();
  const outboxPreparedFrames = new Map();
  const readyMediaPreviews = new Map();
  const previewProbes = new Map();
  let readyMediaPreviewBytes = 0;
  let readyMediaPreviewEpoch = 0;
  const clearReadyMediaPreviews = () => {
    readyMediaPreviews.clear(); readyMediaPreviewBytes = 0; readyMediaPreviewEpoch += 1;
    outboxPreparedFrames.clear();
    previewProbes.clear();
  };
  const cachedMediaPreview = (url) => {
    const cached = readyMediaPreviews.get(url);
    if (!cached) return null;
    readyMediaPreviews.delete(url);
    if (Date.now() - cached.at > 86400000) { readyMediaPreviewBytes -= cached.bytes; return null; }
    readyMediaPreviews.set(url, cached);
    return cached.image;
  };
  const rememberMediaPreview = (url, image, epoch) => {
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
      && (!previous.image.complete || previous.image.naturalWidth > 0);
    const retained = reusable ? previous.image : new Image();
    if (!reusable) { retained.decoding = 'async'; retained.src = url; }
    readyMediaPreviews.set(url, { image: retained, bytes, at: now });
    readyMediaPreviewBytes += bytes;
    while (readyMediaPreviewBytes > 16 * 1024 * 1024 || readyMediaPreviews.size > 64) {
      const oldest = readyMediaPreviews.keys().next().value;
      readyMediaPreviewBytes -= readyMediaPreviews.get(oldest).bytes;
      readyMediaPreviews.delete(oldest);
    }
  };
  const probeMediaPreview = (url) => {
    const pending = previewProbes.get(url);
    if (pending) return pending;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const deadline = window.setTimeout(() => controller?.abort(), 2500);
    // An image error does not expose status. Share the bodyless authenticated
    // probe when the same preview fails in multiple mounted surfaces.
    const probe = Promise.resolve().then(() => previewProbes.get(url) === probe ? fetch(url, {
      method: 'HEAD', credentials: 'include', cache: 'no-store', signal: controller?.signal,
    }) : null).catch(() => null).finally(() => {
      window.clearTimeout(deadline);
      if (previewProbes.get(url) === probe) previewProbes.delete(url);
    });
    previewProbes.set(url, probe);
    return probe;
  };
  const attachmentPreviewImage = (attachment, variant, onLoad, onUnavailable, videoFallback) => {
    const cacheEpoch = readyMediaPreviewEpoch;
    const kind = previewableAttachmentKind(attachment.content_type);
    const previewUrl = attachmentPreviewUrl(attachment, variant);
    const prepared = outboxPreparedFrames.get(previewUrl);
    outboxPreparedFrames.delete(previewUrl);
    const image = prepared || document.createElement('img');
    image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
    if (kind === 'video') image.className = 'video-thumbnail';
    const initialUrl = !prepared && variant === 'display' && !cachedMediaPreview(previewUrl) ? attachmentPreviewUrl(attachment, 'thumb') : previewUrl;
    image.dataset.previewQuality = initialUrl !== previewUrl ? 'thumb' : 'display';
    let thumbnailReady = false;
    let readyNotified = false;
    const notifyReady = (loaded) => {
      if (readyNotified) return;
      readyNotified = true;
      onLoad?.(loaded);
    };
    const current = () => cacheEpoch === readyMediaPreviewEpoch && image.isConnected !== false;
    const originalVisible = () => previewUrl !== attachment.url && image.getAttribute('src')
      && new URL(image.getAttribute('src'), location.href).href === new URL(attachment.url, location.href).href;
    const retryPreview = async (operation, attempt, exhausted, url, retryLimit = 3) => {
      if (!current() || originalVisible()) return;
      // Local/provider URLs already are originals; they have no server preview
      // to prepare and must keep the existing immediate unavailable/fallback.
      if (url === attachment.url || String(url).startsWith('blob:')) { exhausted?.(); return; }
      const response = await probeMediaPreview(url);
      if (!current() || originalVisible()) return;
      if (response?.ok) {
        // Preparation may have completed after the initial 503. Retry once
        // immediately; a repeat decoding error still uses the legacy fallback.
        if (!attempt) operation(1);
        else exhausted?.();
        return;
      }
      const transient = !response || response.status >= 500 || [408, 429].includes(response.status);
      if (!transient) { exhausted?.(); return; }
      // The server keeps only eight preparation jobs and asks cold callers to
      // retry after two seconds. Preserve this bound instead of downloading a
      // large original immediately when a nine-photo album fills that queue.
      if (attempt < retryLimit) window.setTimeout(() => {
        if (current() && !originalVisible()) operation(attempt + 1);
      }, 2000 * (attempt + 1));
      else exhausted?.(true);
    };
    const upgradeDisplay = (attempt = 0) => queueAttachmentPreviewUpgrade((release) => {
      if (!current() || originalVisible()) { release(); return; }
      const display = new Image();
      display.decoding = 'async';
      let settled = false;
      let stopObserving = () => {};
      const finish = () => {
        if (settled) return false;
        settled = true;
        window.clearTimeout(deadline);
        stopObserving();
        release();
        return true;
      };
      const failed = () => {
        if (!finish()) return;
        // A removed/stalled detached image must not retain a queue slot or
        // deliver a late frame after a newer request has already succeeded.
        display.dataset.imageLoadToken = '';
        display.removeAttribute('src');
        // The already loaded thumbnail remains on screen throughout recovery.
        void retryPreview(upgradeDisplay, attempt, (temporary) => {
          if (thumbnailReady) { onUnavailable?.(true); return; }
          // A cold queue stays retryable without downloading a full original.
          // Existing figure controls provide the explicit next attempt.
          if (temporary) onUnavailable?.();
          else useOriginal();
        }, previewUrl, thumbnailReady ? 3 : 2);
      };
      const deadline = window.setTimeout(failed, 20000);
      stopObserving = observeAttachmentPreviewConsumer(image, failed);
      display.addEventListener('load', async () => {
        try { await display.decode?.(); } catch {}
        if (!finish() || !current()) return;
        rememberMediaPreview(previewUrl, display, cacheEpoch);
        image.closest?.('.message-media')?.classList.remove('is-preview-retry');
        // A visible animated GIF may already have upgraded to its original.
        if (!originalVisible()) {
          const parent = image.parentElement;
          if (attachment.content_type !== 'image/gif' && parent?.classList.contains('message-media-open') && window.requestAnimationFrame) {
            // Crossfade a fully decoded frame above the existing thumbnail.
            // Keeping that thumbnail intact avoids a blank/progressive repaint
            // while the visible image switches its source on Android WebView.
            display.alt = ''; display.className = image.className; display.classList.add('attachment-preview-upgrade');
            display.dataset.previewQuality = 'display'; display.style.opacity = '0';
            display.style.objectFit = window.getComputedStyle(image).objectFit;
            display.setAttribute('aria-hidden', 'true'); parent.append(display);
            // Reconciliation can hand this decoded frame to a newer row while
            // either callback waits. Its old animation no longer owns it.
            const ownsDisplay = () => display.parentElement === parent && display.classList.contains('attachment-preview-upgrade');
            window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
              if (!ownsDisplay()) return;
              if (!current()) { display.remove(); return; }
              display.style.opacity = '1';
              window.setTimeout(() => {
                if (!ownsDisplay()) return;
                if (!current() || originalVisible()) { display.remove(); return; }
                // Promote the decoded, already painted frame itself. Copying
                // its URL back to the thumbnail starts another image load and
                // can discard the only visible frame on a cache/network miss.
                display.classList.remove('attachment-preview-upgrade');
                display.removeAttribute('aria-hidden');
                image.replaceWith(display);
                // A failed thumbnail never fired its load callback. Promoting
                // the decoded display must still settle the reserved figure.
                notifyReady(display);
                parent.dispatchEvent(new Event('takt-preview-ready'));
              }, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 220);
            }));
          } else {
            image.dataset.previewQuality = 'display';
            image.src = previewUrl;
          }
        }
      }, { once: true });
      loadImageSource(display, previewUrl, { retries: 0, onError: failed });
    });
    // Retry only the clear frame. Rebuilding the figure would discard the
    // thumbnail already on screen and bring back the empty-frame flash.
    image.retryClearPreview = () => {
      if (current() && thumbnailReady && image.dataset.previewQuality === 'thumb') upgradeDisplay();
    };
    image.addEventListener('load', async () => {
      thumbnailReady = true;
      if (initialUrl !== previewUrl && image.dataset.previewQuality === 'thumb') upgradeDisplay();
      try { await image.decode?.(); } catch {}
      if (!current()) return;
      const timing = performance.getEntriesByName(image.currentSrc || image.src, 'resource').at(-1);
      if (timing) recordUiMetric('media_preview_ms', kind, timing.duration);
      notifyReady(image);
      if (image.src === previewUrl && image.dataset.previewQuality === 'display') rememberMediaPreview(previewUrl, image, cacheEpoch);
    }, { once: true });
    const useOriginal = () => {
      image.dataset.previewQuality = 'display';
      if (kind === 'video') {
        const video = document.createElement('video');
        video.preload = 'metadata'; video.muted = true; video.playsInline = true;
        video.addEventListener('error', () => onUnavailable?.(), { once: true });
        image.replaceWith(video);
        videoFallback?.(video);
        video.src = attachmentPlaybackUrl(attachment);
        prepareVideoThumbnail(video);
      } else loadImageSource(image, attachment.url, { onError: onUnavailable });
    };
    const loadPreview = (url, attempt = 0) => loadImageSource(image, url, { retries: 0, onError: () => {
      if (url !== previewUrl) {
        // Display previews may already be available even when the tiny file
        // failed. Try them immediately, using the same four-request queue.
        upgradeDisplay(); return;
      }
      void retryPreview((next) => loadPreview(url, next), attempt, (temporary) => {
        if (temporary) { onUnavailable?.(); return; }
        if (url === attachment.url && kind !== 'video') {
          onUnavailable?.(); return;
        }
        image.dataset.previewQuality = 'display';
        // A missing tiny thumbnail does not imply the display preview is absent.
        // Try that bounded image before downloading a potentially huge original.
        if (url !== previewUrl) loadPreview(previewUrl);
        else useOriginal();
      }, url, 2);
    } });
    if (prepared) {
      // The composer remains visible until this bounded frame is decoded.
      // Use that exact node; reassigning src would restart the first paint.
      thumbnailReady = true;
      notifyReady(image);
    } else loadPreview(initialUrl);
    return image;
  };
  const attachmentPreviewUpgrades = [];
  let activeAttachmentPreviewUpgrades = 0;
  const queueAttachmentPreviewUpgrade = (operation) => {
    attachmentPreviewUpgrades.push(operation);
    const drain = () => {
      while (activeAttachmentPreviewUpgrades < 4 && attachmentPreviewUpgrades.length) {
        const next = attachmentPreviewUpgrades.shift();
        activeAttachmentPreviewUpgrades += 1;
        let released = false;
        next(() => {
          if (released) return;
          released = true;
          activeAttachmentPreviewUpgrades -= 1;
          drain();
        });
      }
    };
    drain();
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
  const videoThumbnailCache = new Map();
  const prepareVideoThumbnail = (video) => {
    const source = video.src;
    video.style.opacity = '0';
    video.preload = 'metadata';
    const host = () => video.closest('figure, .compact-media-preview');
    const reveal = (url) => {
      const image = document.createElement('img');
      image.alt = ''; image.src = url; image.className = 'video-thumbnail';
      const commit = () => {
        host()?.classList.remove('is-loading', 'is-unavailable');
        video.replaceWith(image);
        video.pause(); video.removeAttribute('src'); video.load();
      };
      if (image.decode) void image.decode().then(commit, commit);
      else if (image.addEventListener) image.addEventListener('load', commit, { once: true });
      else commit();
    };
    if (videoThumbnailCache.has(source)) {
      window.queueMicrotask(() => reveal(videoThumbnailCache.get(source)));
      return;
    }
    let captured = false;
    const capture = () => {
      if (captured || video.seeking || video.readyState < 2 || !video.videoWidth) return;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      try {
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL('image/jpeg', .85);
        captured = true;
        videoThumbnailCache.set(source, url);
        if (videoThumbnailCache.size > 48) videoThumbnailCache.delete(videoThumbnailCache.keys().next().value);
        reveal(url);
      } catch { host()?.classList.add('is-unavailable'); }
    };
    video.addEventListener('loadedmetadata', () => {
      try {
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        video.currentTime = Math.min(1, Math.max(.12, duration * .04 || .12));
      } catch {}
    }, { once: true });
    video.addEventListener('seeked', capture, { once: true });
    video.addEventListener('loadeddata', capture, { once: true });
    video.addEventListener('canplay', capture, { once: true });
    video.addEventListener('error', () => host()?.classList.add('is-unavailable'), { once: true });
  };

  const compactMediaPreview = (source, className = 'compact-media-preview') => {
    const attachment = source?.attachment || source?.attachments?.[0] || null;
    const media = source?.media || null;
    const previewKind = attachment ? previewableAttachmentKind(attachment.content_type) : (media ? 'image' : '');
    const previewUrl = attachment ? attachmentPreviewUrl(attachment, 'thumb') : media?.preview_url || media?.url || '';
    if (!attachment && !media) return null;
    const preview = make('span', `compact-media-preview ${className} is-${previewKind || 'file'}`);
    preview.setAttribute('aria-hidden', 'true');
    if (attachment?.spoiler) {
      preview.classList.add('is-spoiler-preview');
      preview.textContent = '✦';
    } else if (attachment && previewKind && previewUrl) {
      preview.append(attachmentPreviewImage(attachment, 'thumb'));
      if (previewKind === 'video') preview.append(make('i', 'compact-media-play'));
    } else if (previewKind === 'image' && previewUrl) {
      const image = document.createElement('img');
      image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
      loadImageSource(image, previewUrl);
      preview.append(image);
    } else if (previewKind === 'video' && previewUrl) {
      const video = document.createElement('video');
      video.src = previewUrl; video.muted = true; video.playsInline = true; video.preload = 'metadata';
      video.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          try { video.currentTime = Math.min(.08, Math.max(.001, video.duration / 1000)); } catch {}
        }
      }, { once: true });
      preview.append(video, make('i', 'compact-media-play'));
      prepareVideoThumbnail(video);
    } else {
      preview.innerHTML = iconMarkup(attachment?.kind === 'voice' || String(attachment?.content_type || '').startsWith('audio/') ? 'mic' : 'file');
    }
    return preview;
  };
  const outboxPreviewKey = (item, attachment, prepared) => `${item.clientId}:${attachment.clientId || ''}${prepared ? ':display' : ''}`;

  const outboxPreviewUrl = (item, attachment = item, prepared = false) => {
    const usePrepared = prepared && attachment.preview instanceof Blob && attachment.fileType !== 'image/gif';
    const file = usePrepared ? attachment.preview : attachment.file;
    if (!file) return '';
    const key = outboxPreviewKey(item, attachment, usePrepared);
    if (!outboxObjectUrls.has(key)) outboxObjectUrls.set(key, URL.createObjectURL(file));
    return outboxObjectUrls.get(key);
  };

  const releaseOutboxPreview = (clientId) => {
    const prefix = `${clientId}:`;
    for (const [key, url] of outboxObjectUrls) {
      if (!key.startsWith(prefix)) continue;
      outboxPreparedFrames.delete(url);
      URL.revokeObjectURL(url);
      outboxObjectUrls.delete(key);
    }
  };

  const prepareOutboxPreviewFrames = async (item) => {
    if (!isCurrentOutboxItem(item)) return;
    const epoch = readyMediaPreviewEpoch;
    const attachments = item.type === 'album' ? item.attachments : item.type === 'attachment' ? [item] : [];
    // Decode the source the bubble will actually use. Detailed photos can
    // exceed the prepared-preview size cap; those still use their original.
    // GIF playback and videos without a poster keep their existing path.
    await Promise.all(attachments.filter(attachment => attachment.fileType !== 'image/gif'
      && (attachment.preview instanceof Blob || previewableAttachmentKind(attachment.fileType) === 'image')).map(async attachment => {
      const usePrepared = attachment.preview instanceof Blob;
      const key = outboxPreviewKey(item, attachment, usePrepared);
      const url = outboxPreviewUrl(item, attachment, usePrepared);
      if (!url || outboxPreparedFrames.has(url)) return;
      const image = new Image(); image.decoding = 'async'; image.src = url;
      try { await waitForClientOperation(image.decode(), 2500); }
      catch { image.removeAttribute('src'); return; }
      if (epoch !== readyMediaPreviewEpoch || !isCurrentOutboxItem(item)
        || outboxObjectUrls.get(key) !== url) return;
      outboxPreparedFrames.set(url, image);
      while (outboxPreparedFrames.size > 16) outboxPreparedFrames.delete(outboxPreparedFrames.keys().next().value);
    }));
  };

  return {
    loadFullMediaImage, mediaFullObserver, releaseObservedMedia, attachmentPreviewImage, compactMediaPreview, prepareVideoThumbnail,
    cachedMediaPreview, rememberMediaPreview, clearReadyMediaPreviews, clearVideoThumbnails: () => videoThumbnailCache.clear(),
    getMediaPreviewBytes: () => readyMediaPreviewBytes, getMediaPreviewEpoch: () => readyMediaPreviewEpoch,
    outboxPreviewUrl, releaseOutboxPreview, prepareOutboxPreviewFrames,
  };
};
})();
