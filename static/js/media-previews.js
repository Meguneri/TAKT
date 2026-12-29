(() => {
'use strict';

window.TaktMediaPreviews = ({
  messageArea, motionPreference, make, iconMarkup, previewableAttachmentKind, loadImageSource,
  attachmentPreviewUrl, attachmentPlaybackUrl, recordUiMetric, recordPreviewRetry, waitForClientOperation, isCurrentOutboxItem,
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
  // Visible tiles shouldn't have to finish a separate, possibly stalled
  // thumbnail request before asking the native disk cache for a sharp frame.
  const displayObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!target.isConnected) displayObserver.unobserve(target);
      else target.previewVisibility?.(isIntersecting);
    }
  }, { rootMargin: '240px 0px', scrollMargin: '240px 0px' }) : null;
  const releaseObservedMedia = (root) => {
    root?.querySelectorAll?.('[data-full-media-url]').forEach(image => mediaFullObserver?.unobserve(image));
    if (displayObserver) root?.querySelectorAll?.('img[data-preview-quality="thumb"]').forEach(image => displayObserver.unobserve(image));
  };

  const outboxObjectUrls = new Map();
  const outboxPreparedFrames = new Map();
  const {
    cachedMediaPreview, takeMediaPreview, rememberMediaPreview, probeMediaPreview, clear: clearPreviewRuntime,
    getMediaPreviewBytes, getMediaPreviewEpoch, queueAttachmentPreviewUpgrade, observeAttachmentPreviewConsumer,
  } = window.TaktMediaPreviewRuntime();

  const clearReadyMediaPreviews = () => {
    outboxPreparedFrames.clear();
    displayObserver?.disconnect();
    clearPreviewRuntime();
  };

  const attachmentPreviewImage = (attachment, variant, onLoad, onUnavailable, videoFallback) => {
    const cacheEpoch = getMediaPreviewEpoch();
    const kind = previewableAttachmentKind(attachment.content_type);
    const previewUrl = attachmentPreviewUrl(attachment, variant);
    const prepared = outboxPreparedFrames.get(previewUrl);
    outboxPreparedFrames.delete(previewUrl);
    const thumbUrl = variant === 'display' ? attachmentPreviewUrl(attachment, 'thumb') : previewUrl;
    const warm = prepared || takeMediaPreview(previewUrl);
    const fallback = !warm && thumbUrl !== previewUrl && takeMediaPreview(thumbUrl);
    const image = warm || fallback || document.createElement('img');
    image.alt = ''; image.decoding = 'async';
    if (!warm && !fallback) image.loading = 'lazy';
    if (kind === 'video') image.className = 'video-thumbnail';
    if (warm || fallback) image.dataset.previewWarm = 'true';
    const initialUrl = warm || (!fallback && cachedMediaPreview(previewUrl)) ? previewUrl : thumbUrl;
    image.dataset.previewQuality = initialUrl !== previewUrl ? 'thumb' : 'display';
    let thumbnailReady = false;
    let readyNotified = false;
    const notifyReady = (loaded) => {
      if (readyNotified) return;
      readyNotified = true;
      onLoad?.(loaded);
    };
    const current = () => cacheEpoch === getMediaPreviewEpoch() && image.isConnected !== false
      && !image.classList?.contains('attachment-preview-retained');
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
        if (current() && !originalVisible()) { recordPreviewRetry?.(); operation(attempt + 1); }
      }, 2000 * (attempt + 1));
      else exhausted?.(true);
    };
    let displayPending = false;
    let nearViewport = true;
    const upgradeDisplay = (attempt = 0) => {
      if (displayPending || !current() || originalVisible() || image.dataset.previewQuality !== 'thumb'
          || image.parentElement?.querySelector('.attachment-preview-upgrade')) return;
      displayPending = true;
      queueAttachmentPreviewUpgrade(release => runUpgrade(attempt, release));
    };
    const runUpgrade = (attempt, release) => {
      // Fast scrolling can move a queued row a long way before a slot opens.
      // Leave it observed so it gets another turn only when it comes back.
      if (!current() || !nearViewport || originalVisible()) { displayPending = false; release(); return; }
      displayObserver?.unobserve(image);
      const display = new Image();
      display.decoding = 'async';
      display.fetchPriority = 'high';
      let settled = false;
      let stopObserving = () => {};
      const finish = () => {
        if (settled) return false;
        settled = true;
        displayPending = false;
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
        rememberMediaPreview(previewUrl, display, cacheEpoch, attachment.content_type !== 'image/gif');
        image.closest?.('.message-media')?.classList.remove('is-preview-retry', 'is-unavailable');
        // A visible animated GIF may already have upgraded to its original.
        if (!originalVisible()) {
          const parent = image.parentElement;
          if (attachment.content_type !== 'image/gif' && parent?.classList.contains('message-media-open') && window.requestAnimationFrame) {
            display.alt = ''; display.className = image.className;
            display.dataset.previewQuality = 'display';
            if (!thumbnailReady) {
              // The sharp frame won the race. Never paint an empty tile for
              // the duration of a crossfade or wait for a broken thumbnail.
              image.replaceWith(display);
              notifyReady(display);
              parent.dispatchEvent(new Event('takt-preview-ready'));
              return;
            }
            // Crossfade a fully decoded frame above the existing thumbnail.
            // Keeping that thumbnail intact avoids a blank/progressive repaint
            // while the visible image switches its source on Android WebView.
            display.dataset.previewWarm = 'true';
            display.classList.add('attachment-preview-upgrade');
            display.style.opacity = '0';
            // Both frames use the same tile rules. A retained frame can
            // move to an album with different cropping after reconciliation.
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
    };
    // The conversation cache detaches rows while loading. A load event may
    // be consumed there and won't fire a second time when the chat returns.
    image.resumeMediaPreview = () => {
      if (!current()) return;
      if (image.complete && image.naturalWidth) {
        thumbnailReady = true;
        notifyReady(image);
      }
      if (image.dataset.previewQuality === 'thumb' && !originalVisible()) {
        if (image.parentElement?.querySelector('.attachment-preview-upgrade')) return;
        if (displayObserver) displayObserver.observe(image);
        else upgradeDisplay();
      } else if (image.complete && !image.naturalWidth && !originalVisible()) {
        loadPreview(initialUrl);
      }
    };
    image.previewVisibility = visible => {
      nearViewport = visible;
      if (visible) upgradeDisplay();
    };
    // Retry only the clear frame. Rebuilding the figure would discard the
    // thumbnail already on screen and bring back the empty-frame flash.
    image.retryClearPreview = () => {
      if (current() && thumbnailReady && image.dataset.previewQuality === 'thumb') {
        nearViewport = true;
        upgradeDisplay();
      }
    };
    if (!warm && !fallback) image.addEventListener('load', async () => {
      thumbnailReady = true;
      if (!displayObserver && initialUrl !== previewUrl && image.dataset.previewQuality === 'thumb') upgradeDisplay();
      try { await image.decode?.(); } catch {}
      if (!current()) return;
      const timing = performance.getEntriesByName(image.currentSrc || image.src, 'resource').at(-1);
      if (timing) recordUiMetric('media_preview_ms', kind, timing.duration);
      notifyReady(image);
      // Keep tiny posters too. They cost little and cover a display-cache
      // miss on the next trip through a long, virtualized conversation.
      if (image.src === initialUrl && initialUrl !== attachment.url) rememberMediaPreview(initialUrl, image, cacheEpoch);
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
        if (!displayObserver) upgradeDisplay();
        return;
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
    if (warm || fallback) {
      thumbnailReady = true;
      notifyReady(image);
    } else loadPreview(initialUrl);
    // Wait for the row to mount, and leave discarded render candidates alone.
    if (initialUrl !== previewUrl && (displayObserver || fallback)) {
      queueMicrotask(() => {
        if (!current()) return;
        if (displayObserver) displayObserver.observe(image);
        else upgradeDisplay();
      });
    }
    return image;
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
      const failed = () => {
        videoThumbnailCache.delete(source);
        host()?.classList.remove('is-loading');
        host()?.classList.add('is-unavailable');
      };
      if (image.decode) void image.decode().then(commit, () => image.naturalWidth ? commit() : failed());
      else if (image.addEventListener) {
        image.addEventListener('load', commit, { once: true });
        image.addEventListener('error', failed, { once: true });
      } else commit();
    };
    if (videoThumbnailCache.has(source)) {
      window.queueMicrotask(() => reveal(videoThumbnailCache.get(source)));
      return;
    }
    let captured = false;
    let laterDeadline;
    const capture = () => {
      if (captured || video.seeking || video.readyState < 2 || !video.videoWidth) return;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      try {
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL('image/jpeg', .85);
        const finish = () => {
          if (captured) return;
          captured = true;
          if (laterDeadline) window.clearTimeout(laterDeadline);
          videoThumbnailCache.set(source, url);
          if (videoThumbnailCache.size > 48) videoThumbnailCache.delete(videoThumbnailCache.keys().next().value);
          reveal(url);
        };
        const later = !laterDeadline && window.TaktImageSources?.laterPosterTime(video);
        if (later) {
          laterDeadline = window.setTimeout(finish, 1800);
          video.addEventListener('seeked', capture, { once: true });
          try { video.currentTime = later; return; } catch { /* Keep the available frame. */ }
        }
        finish();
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

  const preparedOutboxFrame = (item, attachment) => {
    if (attachment.fileType === 'image/gif') return null;
    if (attachment.preview instanceof Blob) return attachment.preview;
    // A detailed image can exceed the display encoder's size limit. A
    // small pending tile does not need another decode of the camera original.
    return item.type === 'album' && attachment.kind === 'image' && attachment.thumbnail instanceof Blob
      ? attachment.thumbnail : null;
  };
  const outboxPreviewUrl = (item, attachment = item, prepared = false) => {
    const frame = prepared && preparedOutboxFrame(item, attachment);
    const file = frame || attachment.file;
    if (!file) return '';
    const key = outboxPreviewKey(item, attachment, Boolean(frame));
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
    if (globalThis.document?.hidden || !isCurrentOutboxItem(item)) return;
    const epoch = getMediaPreviewEpoch();
    const attachments = item.type === 'album' ? item.attachments : item.type === 'attachment' ? [item] : [];
    // Reserve URLs before awaiting anything. A cancellation can revoke the
    // whole batch without a late decoder recreating a URL for the next chat.
    const frames = [];
    for (const attachment of attachments) {
      const prepared = Boolean(preparedOutboxFrame(item, attachment));
      if (attachment.fileType === 'image/gif' || (!prepared && previewableAttachmentKind(attachment.fileType) !== 'image')) continue;
      const key = outboxPreviewKey(item, attachment, prepared);
      const url = outboxPreviewUrl(item, attachment, prepared);
      if (url && !outboxPreparedFrames.has(url)) frames.push({key,url});
    }
    // Two decodes at a time, with one time budget for the entire handoff.
    const deadline = Date.now() + 2500;
    let next = 0;
    const decode = async () => {
      while (next < frames.length) {
        const {key,url} = frames[next++];
        const current = () => epoch === getMediaPreviewEpoch() && isCurrentOutboxItem(item)
          && outboxObjectUrls.get(key) === url;
        const remaining = deadline - Date.now();
        if (remaining <= 0 || !current() || globalThis.document?.hidden) return;
        const image = new Image(); image.decoding = 'async'; image.src = url;
        try { await waitForClientOperation(image.decode(), remaining); }
        catch { image.removeAttribute('src'); continue; }
        if (!current()) return;
        outboxPreparedFrames.set(url, image);
        while (outboxPreparedFrames.size > 20) outboxPreparedFrames.delete(outboxPreparedFrames.keys().next().value);
      }
    };
    await Promise.all([decode(),decode()]);
  };

  return {
    loadFullMediaImage, mediaFullObserver, releaseObservedMedia, attachmentPreviewImage, compactMediaPreview, prepareVideoThumbnail,
    cachedMediaPreview, takeMediaPreview, rememberMediaPreview, clearReadyMediaPreviews, clearVideoThumbnails: () => videoThumbnailCache.clear(),
    getMediaPreviewBytes, getMediaPreviewEpoch,
    outboxPreviewUrl, releaseOutboxPreview, prepareOutboxPreviewFrames,
  };
};
})();
