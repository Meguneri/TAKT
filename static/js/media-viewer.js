(() => {
'use strict';

window.TaktMediaViewer = ({
  mediaViewer, mediaViewerFavorite, motionPreference, mobileLayoutPreference, packagedAndroid, packagedMac,
  tr, make, showToast, playMotion, motionValue, easingValue, requestJson, waitForClientOperation,
  loadImageSource, isAvatarImage, isNativeApiResource, formatSize, heroStickerBlob, syncFavoriteButtons,
  mediaItemsIn, mediaItemsInConversation, openAppDialog, syncCosmosAnimation, stopInlinePlayback,
}) => {
  const mediaViewerStage = mediaViewer.querySelector('[data-media-viewer-stage]');
  const mediaViewerImage = mediaViewer.querySelector('[data-media-viewer-image]');
  const mediaViewerVideo = mediaViewer.querySelector('[data-media-viewer-video]');
  const mediaViewerVideoControls = mediaViewer.querySelector('[data-media-viewer-video-controls]');
  const mediaViewerVideoProgress = mediaViewer.querySelector('[data-viewer-video-progress]');
  const mediaViewerVideoSpeed = mediaViewer.querySelector('[data-viewer-video-speed]');
  const mediaViewerVideoQuality = mediaViewer.querySelector('[data-viewer-video-quality]');
  const mediaViewerVideoNotice = mediaViewer.querySelector('[data-viewer-video-notice]');
  const mediaViewerVideoRetry = mediaViewer.querySelector('[data-viewer-video-retry]');
  const mediaViewerVideoPlay = mediaViewer.querySelector('[data-viewer-video-play]');
  const mediaViewerVideoDownload = mediaViewer.querySelector('[data-viewer-video-download]');
  const mediaViewerTitle = mediaViewer.querySelector('[data-media-viewer-title]');
  const mediaViewerMeta = mediaViewer.querySelector('[data-media-viewer-meta]');
  const mediaViewerCounter = mediaViewer.querySelector('[data-media-viewer-counter]');
  const mediaViewerHint = mediaViewer.querySelector('[data-media-viewer-hint]');
  const mediaViewerOpen = mediaViewer.querySelector('[data-viewer-open]');
  const mediaViewerDownload = mediaViewer.querySelector('[data-viewer-download]');
  const mediaViewerError = mediaViewer.querySelector('[data-media-viewer-error]');

  let viewerItems = [];
  let viewerIndex = -1;
  let viewerPointerStart = null;
  let viewerSuppressClick = false;
  let viewerClickMedia = null;
  let viewerScale = 1;
  let viewerTranslateX = 0;
  let viewerTranslateY = 0;
  let viewerGesture = null;
  let viewerLastTap = null;
  let viewerPointerType = '';
  const viewerPointers = new Map();
  let viewerRenderToken = 0;

  const animateViewerMediaFrom = (source, target) => {
    if (!source || motionPreference.matches) return;
    const sourceMedia = source.querySelector('img, video');
    const sourceRect = sourceMedia?.getBoundingClientRect();
    const targetRect = target?.getBoundingClientRect();
    if (!sourceRect?.width || !targetRect.width) return;
    const scale = Math.max(.08, Math.min(1, Math.min(sourceRect.width / targetRect.width, sourceRect.height / targetRect.height)));
    const sourceX = sourceRect.left + sourceRect.width / 2;
    const sourceY = sourceRect.top + sourceRect.height / 2;
    const targetX = targetRect.left + targetRect.width / 2;
    const targetY = targetRect.top + targetRect.height / 2;
    playMotion(target, [
      { opacity: .72, transform: `translate(${sourceX - targetX}px, ${sourceY - targetY}px) scale(${scale})` },
      { opacity: 1, transform: 'translate(0, 0) scale(1)' },
    ], { duration: motionValue('--motion-long', 320), easing: easingValue('--ease-enter', 'cubic-bezier(.05, .7, .1, 1)') });
  };

  const { syncVideoQualitySelect, createViewerVideoPlayback, createViewerVideoControls } = window.TaktVideoPlayback({ requestJson, tr, make, waitForClientOperation });
  const { sync: syncViewerVideoControls, show: showViewerVideoControls, stopAutohide: stopViewerVideoAutohide } =
    createViewerVideoControls({
      viewer: mediaViewer, stage: mediaViewerStage, video: mediaViewerVideo, panel: mediaViewerVideoControls,
      progress: mediaViewerVideoProgress, speed: mediaViewerVideoSpeed, centerButton: mediaViewerVideoPlay,
    });
  let viewerVideoPlayback = null;

  const { streamNativeVideoSource, fetchMacVideoBlobSource, releaseViewerVideoSource, prepareViewerVideoSource } = window.TaktNativeVideoSource({
    packagedAndroid, packagedMac, isNativeApiResource, getRenderToken: () => viewerRenderToken,
  });

  const toggleViewerVideoPlayback = () => {
    if (mediaViewerStage.classList.contains('has-error')) {
      void viewerVideoPlayback?.retry(); return;
    }
    if (mediaViewerVideo.paused) viewerVideoPlayback?.play();
    else viewerVideoPlayback?.pause();
    showViewerVideoControls(mediaViewerVideo.paused);
    syncViewerVideoControls();
  };

  const { setVideoFullscreenOrientation, openViewerVideoFullscreen, cancelViewerFullscreenTransition } = window.TaktViewerFullscreen({
    mediaViewer, mediaViewerVideo, packagedAndroid, tr, showToast, playMotion, motionValue, showViewerVideoControls,
    syncViewerFullscreen: () => syncViewerFullscreen(),
  });

  const renderMediaViewer = (direction = 0, animateFromSource = false) => {
    const item = viewerItems[viewerIndex];
    if (!item) return;
    const token = ++viewerRenderToken;
    viewerVideoPlayback?.dispose(); viewerVideoPlayback = null;
    mediaViewer.classList.remove('pointer-off-video');
    delete mediaViewerVideoControls.dataset.selecting;
    mediaViewerVideoNotice.hidden = true;
    mediaViewerVideoRetry.hidden = true;
    const isVideo = item.kind === 'video';
    mediaViewerImage.onload = null; mediaViewerImage.onerror = null;
    mediaViewerVideo.onloadeddata = null; mediaViewerVideo.onerror = null;
    mediaViewerVideo.pause(); mediaViewerVideo.removeAttribute('src');
    releaseViewerVideoSource();
    mediaViewerStage.classList.add('is-loading');
    mediaViewerStage.classList.remove('has-error');
    mediaViewerStage.setAttribute('aria-busy', 'true');
    mediaViewerStage.classList.toggle('is-sticker', item.kind === 'sticker');
    mediaViewerStage.classList.toggle('is-video', isVideo);
    mediaViewer.classList.toggle('is-video-viewer', isVideo);
    mediaViewer.classList.remove('video-controls-hidden');
    stopViewerVideoAutohide();
    resetViewerTransform();
    mediaViewerImage.classList.toggle('is-video-poster', isVideo);
    if (isVideo) {
      mediaViewerVideo.poster = item.posterUrl || '';
      if (item.posterUrl) mediaViewerImage.src = item.posterUrl;
      else mediaViewerImage.removeAttribute('src');
      if (item.previewUrl && item.previewUrl !== item.url && item.previewUrl !== item.originalUrl
        && item.previewUrl !== item.posterUrl) {
        const poster = new Image(); poster.decoding = 'async';
        poster.onload = () => {
          if (token !== viewerRenderToken || !mediaViewer.open) return;
          // Opening while the chat tile still has its tiny thumbnail should
          // not stretch that thumbnail across the whole player.
          mediaViewerVideo.poster = poster.currentSrc || poster.src;
          if (!mediaViewerImage.hidden) mediaViewerImage.src = poster.currentSrc || poster.src;
        };
        loadImageSource(poster, item.previewUrl, { retries: 0 });
      }
    }
    mediaViewerImage.hidden = isVideo ? !item.posterUrl : false;
    mediaViewerVideo.hidden = !isVideo;
    mediaViewerVideoControls.hidden = true;
    mediaViewerVideoPlay.hidden = true;
    mediaViewerVideoDownload.hidden = !isVideo;
    mediaViewerError.hidden = true;
    mediaViewerImage.alt = item.title;
    mediaViewerTitle.textContent = item.title || tr('Медиа', 'Media');
    mediaViewerMeta.textContent = item.kind === 'sticker' ? tr('Стикер', 'Sticker') : item.kind === 'gif' ? 'GIF' : isVideo ? tr('Видео', 'Video') : tr('Изображение', 'Image');
    mediaViewerCounter.textContent = `${viewerIndex + 1} / ${viewerItems.length}`;
    mediaViewerHint.textContent = mobileLayoutPreference.matches
      ? tr('Сведите или разведите пальцы, чтобы изменить масштаб', 'Pinch to zoom')
      : isVideo
        ? tr('Двойное нажатие — полноэкранный режим', 'Double click for fullscreen')
        : item.providerId && !item.providerId.startsWith('takt:')
          ? `Powered by GIPHY · ${tr('нажмите медиа, чтобы увеличить', 'click media to zoom')}`
          : tr('Нажмите медиа, чтобы увеличить', 'Click media to zoom');
    mediaViewerOpen.href = item.originalUrl || item.url;
    mediaViewerDownload.disabled = Boolean(mediaViewerDownload.dataset.downloadBusy);
    mediaViewerFavorite.hidden = !item.providerId;
    if (item.providerId) {
      mediaViewerFavorite.dataset.favoriteId = item.providerId;
      syncFavoriteButtons(item.providerId);
    } else delete mediaViewerFavorite.dataset.favoriteId;
    const previous = mediaViewer.querySelector('[data-action="viewer-previous"]');
    const next = mediaViewer.querySelector('[data-action="viewer-next"]');
    previous.disabled = viewerIndex <= 0; next.disabled = viewerIndex >= viewerItems.length - 1;
    const viewerMedia = isVideo ? mediaViewerVideo : mediaViewerImage;
    let revealed = false;
    let attemptedOriginal = false;
    const reveal = () => {
      if (token !== viewerRenderToken) return;
      if (isVideo) {
        mediaViewerVideo.hidden = false;
        mediaViewerImage.hidden = true;
        mediaViewerVideoControls.hidden = false;
      }
      mediaViewerStage.classList.remove('is-loading');
      mediaViewerStage.setAttribute('aria-busy', 'false');
      mediaViewerStage.classList.remove('has-error');
      mediaViewerError.hidden = true;
      mediaViewerVideoRetry.hidden = true;
      if (revealed) return;
      revealed = true;
      if (animateFromSource && !item.resumeInline && !(isVideo && mobileLayoutPreference.matches)) animateViewerMediaFrom(item.trigger, viewerMedia);
      else if (direction) playMotion(viewerMedia, [
        { opacity: .45, transform: `translateX(${direction > 0 ? '18px' : '-18px'}) scale(.99)` },
        { opacity: 1, transform: 'translateX(0) scale(1)' },
      ], { duration: motionValue('--motion-base', 200) });
    };
    const showError = (error) => {
      if (token !== viewerRenderToken) return;
      if (!isVideo && !attemptedOriginal && item.url && mediaViewerImage.src !== item.url) {
        attemptedOriginal = true;
        mediaViewerImage.src = item.url;
        return;
      }
      mediaViewerStage.classList.remove('is-loading');
      mediaViewerStage.classList.add('has-error');
      mediaViewerStage.setAttribute('aria-busy', 'false');
      mediaViewerImage.hidden = true;
      mediaViewerVideo.hidden = true;
      if (isVideo) mediaViewerVideoNotice.hidden = true;
      mediaViewerError.textContent = error?.message || tr('Не удалось загрузить медиа', 'Could not load this media');
      mediaViewerError.hidden = false;
      mediaViewerVideoRetry.hidden = !isVideo;
      mediaViewerVideoPlay.hidden = true;
      showViewerVideoControls(true);
    };
    if (isVideo) {
      let fallbackNotice = '';
      const syncQualityOptions = (qualities, selected) => {
        syncVideoQualitySelect(mediaViewerVideoQuality, qualities, selected);
      };
      viewerVideoPlayback = createViewerVideoPlayback({ item, video: mediaViewerVideo, initialState: item.playbackState,
        preferCompatibleSource: packagedAndroid,
        prepare: (url, signal) => prepareViewerVideoSource({ ...item, url }, token, signal),
        isCurrent: () => token === viewerRenderToken && mediaViewer.open,
        onReady: () => {
          mediaViewerVideoNotice.textContent = fallbackNotice;
          mediaViewerVideoNotice.hidden = !fallbackNotice;
          reveal(); syncViewerVideoControls(); showViewerVideoControls();
        },
        onError: showError,
        onBlocked: () => {
          mediaViewerStage.classList.remove('is-loading');
          mediaViewerStage.setAttribute('aria-busy', 'false');
          mediaViewerVideoNotice.textContent = tr('Нажмите ▶, чтобы начать просмотр', 'Press ▶ to start watching');
          mediaViewerVideoNotice.dataset.autoplayBlocked = 'true';
          mediaViewerVideoNotice.hidden = false;
          syncViewerVideoControls(); showViewerVideoControls(true);
        },
        onWaiting: (waiting) => {
          // Playback emits timeupdate repeatedly. Only a buffering transition
          // should reveal controls or restart their idle timer.
          if (mediaViewerStage.classList.contains('is-loading') === waiting) return;
          mediaViewerStage.classList.toggle('is-loading', waiting);
          mediaViewerStage.setAttribute('aria-busy', String(waiting));
          syncViewerVideoControls();
          showViewerVideoControls(waiting);
        },
        onOptions: syncQualityOptions,
        onPreparing: () => {
          mediaViewerVideoNotice.textContent = tr('Готовим выбранное разрешение…', 'Preparing this resolution…');
          mediaViewerVideoNotice.hidden = false;
        },
        onQuality: (qualities, selected, fallback) => {
          syncQualityOptions(qualities, selected);
          delete mediaViewerVideoNotice.dataset.autoplayBlocked;
          fallbackNotice = fallback
            ? tr('Более высокое качество не удалось воспроизвести на этом устройстве. Включена совместимая версия.',
              'Higher quality could not play on this device. A compatible version is now selected.') : '';
          mediaViewerVideoNotice.textContent = fallbackNotice;
          mediaViewerVideoNotice.hidden = !fallback;
          mediaViewerStage.classList.add('is-loading');
          mediaViewerStage.classList.remove('has-error');
          mediaViewerStage.setAttribute('aria-busy', 'true');
          mediaViewerError.hidden = true;
          mediaViewerVideoRetry.hidden = true;
          mediaViewerVideo.hidden = false;
          mediaViewerVideoControls.hidden = false;
          showViewerVideoControls(true);
        },
      });
      void viewerVideoPlayback.select(item.playbackState?.quality || 'original');
      delete item.playbackState;
      syncViewerVideoControls();
    } else {
      mediaViewerImage.onload = reveal;
      mediaViewerImage.onerror = null;
      loadImageSource(mediaViewerImage, item.previewUrl || item.url, { onError: showError });
      if (mediaViewerImage.complete && mediaViewerImage.naturalWidth) reveal();
    }
    if (!isVideo && item.previewUrl && item.previewUrl !== item.url) {
      const full = new Image();
      full.decoding = 'async'; full.referrerPolicy = 'no-referrer';
      full.addEventListener('load', async () => {
        if (token !== viewerRenderToken || typeof full.decode !== 'function') return;
        // A loaded original can still be decoding. Keep the already visible
        // preview until the replacement is ready to paint; a failed decode
        // must not discard that usable preview.
        try { await full.decode(); } catch { return; }
        if (token !== viewerRenderToken) return;
        attemptedOriginal = true;
        mediaViewerImage.src = item.url;
      }, { once: true });
      loadImageSource(full, item.url);
    }
  };

  const { downloadViewerMedia } = window.TaktMediaDownload({
    getItem: () => viewerItems[viewerIndex], mediaViewerDownload, mediaViewerVideoDownload,
    waitForClientOperation, heroStickerBlob, formatSize, showToast, tr,
  });

  const openMediaViewer = (trigger, playbackState = null, resumeInline = null) => {
    if (mediaViewer.open || mediaViewer.dataset.closing === 'true') return;
    const shared = trigger.closest('[data-shared-dialog], [data-peer-profile-results]');
    viewerItems = shared ? mediaItemsIn(shared) : mediaItemsInConversation();
    viewerIndex = viewerItems.findIndex((item) => item.trigger === trigger);
    if (viewerIndex < 0) return;
    if (playbackState) viewerItems[viewerIndex].playbackState = playbackState;
    if (resumeInline) {
      viewerItems[viewerIndex].resumeInline = resumeInline;
      mediaViewer.dataset.inlineVideoExpanded = 'true';
    } else delete mediaViewer.dataset.inlineVideoExpanded;
    stopInlinePlayback();
    viewerPointerStart = null; viewerSuppressClick = false;
    document.body.classList.add('media-viewer-open');
    openAppDialog(mediaViewer);
    syncCosmosAnimation();
    renderMediaViewer(0, true);
  };

  const openStandaloneMedia = ({ trigger, url, title, download = '', ownsUrl = false }) => {
    if (mediaViewer.open || mediaViewer.dataset.closing === 'true') {
      if (ownsUrl) URL.revokeObjectURL(url);
      return;
    }
    if (!isAvatarImage(url)) {
      if (ownsUrl) URL.revokeObjectURL(url);
      showToast(tr('Фотография профиля не установлена', 'No profile photo is set'));
      return;
    }
    viewerItems = [{ trigger, url, previewUrl: url, kind: 'image', title, providerId: '', width: null, height: null, download, ownedPreviewUrl: ownsUrl ? url : '' }];
    delete mediaViewer.dataset.inlineVideoExpanded;
    viewerIndex = 0;
    viewerPointerStart = null; viewerSuppressClick = false;
    document.body.classList.add('media-viewer-open');
    openAppDialog(mediaViewer);
    syncCosmosAnimation();
    renderMediaViewer(0, true);
  };

  const navigateMediaViewer = (direction) => {
    const nextIndex = Math.max(0, Math.min(viewerItems.length - 1, viewerIndex + direction));
    if (nextIndex === viewerIndex) return;
    viewerIndex = nextIndex;
    renderMediaViewer(direction);
  };

  const closeMediaViewer = () => {
    if (!mediaViewer.open || mediaViewer.dataset.closing === 'true') return;
    mediaViewer.dataset.closing = 'true';
    cancelViewerFullscreenTransition();
    const resumeInline = viewerItems[viewerIndex]?.resumeInline;
    const playbackState = resumeInline && viewerItems[viewerIndex]?.kind === 'video' ? {
      time: mediaViewerVideo.currentTime, paused: mediaViewerVideo.paused, rate: mediaViewerVideo.playbackRate,
      quality: mediaViewerVideoQuality.value, muted: mediaViewerVideo.muted, volume: mediaViewerVideo.volume,
    } : null;
    delete mediaViewer.dataset.inlineVideoExpanded;
    delete mediaViewer.dataset.videoFullscreen;
    void setVideoFullscreenOrientation(mediaViewerVideo, false);
    if ((document.fullscreenElement || document.webkitFullscreenElement) === mediaViewer.querySelector('.media-viewer-shell')) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) void Promise.resolve(exit.call(document)).catch(() => {});
    }
    const finish = () => {
      if (!mediaViewer.open) return;
      mediaViewer.close(); document.body.classList.remove('media-viewer-open');
      delete mediaViewer.dataset.closing;
      mediaViewerImage.onload = null; mediaViewerImage.onerror = null;
      mediaViewerImage.removeAttribute('src'); mediaViewerImage.hidden = false;
      mediaViewerImage.classList.remove('is-video-poster');
      viewerVideoPlayback?.dispose(); viewerVideoPlayback = null;
      mediaViewerVideo.onloadedmetadata = null;
      mediaViewerVideo.onloadeddata = null; mediaViewerVideo.onerror = null;
      mediaViewerVideo.pause(); mediaViewerVideo.removeAttribute('src'); mediaViewerVideo.load(); mediaViewerVideo.hidden = true;
      releaseViewerVideoSource();
      mediaViewerVideoControls.hidden = true;
      mediaViewerVideoPlay.hidden = true;
      mediaViewerVideoRetry.hidden = true;
      mediaViewerError.hidden = true; mediaViewerStage.setAttribute('aria-busy', 'false');
      resetViewerTransform();
      mediaViewerStage.classList.remove('is-loading', 'is-video', 'has-error');
      mediaViewer.classList.remove('is-video-viewer', 'video-controls-hidden');
      stopViewerVideoAutohide();
      viewerItems.forEach(item => { if (item.ownedPreviewUrl) URL.revokeObjectURL(item.ownedPreviewUrl); });
      viewerItems = []; viewerIndex = -1; ++viewerRenderToken;
      viewerPointerStart = null; viewerSuppressClick = false;
      syncCosmosAnimation();
      if (playbackState) resumeInline(playbackState);
    };
    const shell = mediaViewer.querySelector('.media-viewer-shell');
    const animation = playMotion(shell, playbackState ? [
      { opacity: 1 }, { opacity: 0 },
    ] : [
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: 'scale(.985)' },
    ], { duration: motionValue('--motion-fast', 120), easing: easingValue('--ease-exit', 'cubic-bezier(.3, 0, .8, .15)') });
    if (animation) animation.finished.then(finish).catch(finish); else finish();
  };

  const viewerMediaElement = () => mediaViewerVideo.hidden ? mediaViewerImage : mediaViewerVideo;
  const clampViewerScale = (value) => Math.max(1, Math.min(4, Number(value) || 1));
  const clampViewerTranslation = (scale, x, y) => {
    const rect = mediaViewerStage.getBoundingClientRect?.() || { width: 0, height: 0 };
    const maxX = Math.max(0, Number(rect.width || 0) * (scale - 1) / 2);
    const maxY = Math.max(0, Number(rect.height || 0) * (scale - 1) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, Number(x) || 0)),
      y: Math.max(-maxY, Math.min(maxY, Number(y) || 0)),
    };
  };
  const applyViewerTransform = (scale, x = viewerTranslateX, y = viewerTranslateY) => {
    viewerScale = clampViewerScale(scale);
    const translation = clampViewerTranslation(viewerScale, x, y);
    viewerTranslateX = viewerScale === 1 ? 0 : translation.x;
    viewerTranslateY = viewerScale === 1 ? 0 : translation.y;
    [mediaViewerImage, mediaViewerVideo].forEach((media) => {
      media.style?.setProperty('--viewer-scale', String(viewerScale));
      media.style?.setProperty('--viewer-x', `${viewerTranslateX}px`);
      media.style?.setProperty('--viewer-y', `${viewerTranslateY}px`);
    });
    const zoomed = viewerScale > 1.001;
    mediaViewerStage.classList.toggle('is-zoomed', zoomed);
    mediaViewerImage.setAttribute('aria-pressed', String(zoomed));
    mediaViewerImage.setAttribute('aria-label', zoomed ? tr('Уменьшить медиа', 'Zoom out') : tr('Увеличить медиа', 'Zoom in'));
  };
  const resetViewerTransform = () => {
    mediaViewerImage.getAnimations().forEach((animation) => animation.cancel());
    mediaViewerVideo.getAnimations?.().forEach((animation) => animation.cancel());
    viewerPointers.clear();
    viewerGesture = null;
    viewerLastTap = null;
    viewerPointerStart = null;
    viewerSuppressClick = false;
    viewerClickMedia = null;
    mediaViewerStage.classList.remove('is-interacting');
    applyViewerTransform(1, 0, 0);
  };
  const toggleViewerZoom = (event = null) => {
    if (viewerScale > 1.001) {
      applyViewerTransform(1, 0, 0);
      return;
    }
    const rect = mediaViewerStage.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const pointX = Number.isFinite(event?.clientX) ? event.clientX : rect.left + rect.width / 2;
    const pointY = Number.isFinite(event?.clientY) ? event.clientY : rect.top + rect.height / 2;
    applyViewerTransform(2, (rect.left + rect.width / 2 - pointX), (rect.top + rect.height / 2 - pointY));
  };
  // object-fit: contain leaves clickable letterboxing INSIDE the media element.
  // Hit-test the painted pixels, not just event.target or the element's box.
  const viewerPointHitsMedia = (event, media) => {
    if (event.type === 'click' && event.detail === 0) return true; // Keyboard activation has no pointer position.
    const width = media.naturalWidth || media.videoWidth;
    const height = media.naturalHeight || media.videoHeight;
    const rect = media.getBoundingClientRect();
    if (!width || !height || !rect.width || !rect.height) return false;
    const scale = Math.min(rect.width / width, rect.height / height);
    const left = rect.left + (rect.width - width * scale) / 2;
    const top = rect.top + (rect.height - height * scale) / 2;
    return event.clientX >= left && event.clientX <= left + width * scale
      && event.clientY >= top && event.clientY <= top + height * scale;
  };
  const viewerControlTarget = (target) => target.closest?.('.media-viewer-actions, .media-viewer-nav, .media-viewer-video-controls, .media-viewer-video-play, .media-viewer-video-retry, .media-viewer-video-notice, [data-toast]');
  mediaViewer.addEventListener('click', (event) => {
    const pressedMedia = viewerClickMedia;
    viewerClickMedia = null;
    if (viewerSuppressClick) { viewerSuppressClick = false; return; }
    if (viewerControlTarget(event.target)) return;
    if ((event.target === mediaViewerImage || pressedMedia === mediaViewerImage) && viewerPointHitsMedia(event, mediaViewerImage)) {
      if (mediaViewer.classList.contains('is-video-viewer')) { toggleViewerVideoPlayback(); return; }
      if (viewerPointerType !== 'touch') toggleViewerZoom(event);
      return;
    }
    if ((event.target === mediaViewerVideo || pressedMedia === mediaViewerVideo) && viewerPointHitsMedia(event, mediaViewerVideo)) {
      if (mobileLayoutPreference.matches) {
        if (mediaViewerVideo.paused || mediaViewer.classList.contains('video-controls-hidden')) showViewerVideoControls();
        else mediaViewer.classList.add('video-controls-hidden');
      }
      else toggleViewerVideoPlayback();
      return;
    }
    closeMediaViewer();
  });
  mediaViewerVideo.addEventListener('dblclick', (event) => {
    if (viewerPointerType === 'touch') { event.preventDefault(); return; }
    if (mediaViewer.open && viewerPointHitsMedia(event, mediaViewerVideo)) openViewerVideoFullscreen();
  });
  ['loadedmetadata', 'timeupdate', 'progress', 'ratechange', 'play', 'pause', 'ended', 'volumechange'].forEach((eventName) => {
    mediaViewerVideo.addEventListener(eventName, syncViewerVideoControls);
  });
  mediaViewerVideo.addEventListener('play', () => showViewerVideoControls());
  mediaViewerVideo.addEventListener('pause', () => showViewerVideoControls(true));
  mediaViewerVideo.addEventListener('playing', () => {
    if (mediaViewerVideoNotice.dataset.autoplayBlocked) {
      mediaViewerVideoNotice.hidden = true; delete mediaViewerVideoNotice.dataset.autoplayBlocked;
    }
    showViewerVideoControls();
  });
  mediaViewerVideoControls.addEventListener('focusin', () => showViewerVideoControls(true));
  mediaViewerVideoControls.addEventListener('focusout', () => window.setTimeout(() => showViewerVideoControls(), 0));
  mediaViewerVideoControls.addEventListener('pointerdown', (event) => {
    if (event.target.closest('select')) mediaViewerVideoControls.dataset.selecting = 'true';
    showViewerVideoControls(true);
  });
  mediaViewerVideoControls.addEventListener('pointerup', () => showViewerVideoControls());
  mediaViewerVideoControls.addEventListener('change', () => { delete mediaViewerVideoControls.dataset.selecting; showViewerVideoControls(); });
  mediaViewerVideoControls.addEventListener('focusout', () => { delete mediaViewerVideoControls.dataset.selecting; });
  const syncViewerFullscreen = () => {
    const expanded = (document.fullscreenElement || document.webkitFullscreenElement) === mediaViewer.querySelector('.media-viewer-shell');
    const hadDomFullscreen = mediaViewer.dataset.domVideoFullscreen === 'true';
    if (expanded) {
      mediaViewer.dataset.domVideoFullscreen = 'true';
      mediaViewer.dataset.videoFullscreen = 'true';
    }
    else delete mediaViewer.dataset.domVideoFullscreen;
    if (!expanded && (!packagedAndroid || hadDomFullscreen)) {
      delete mediaViewer.dataset.videoFullscreen;
      void setVideoFullscreenOrientation(mediaViewerVideo, false);
    }
    // Escape can be consumed by the browser before the dialog sees a key.
    // An inline expansion is one viewing surface, so leave both layers together.
    if (!expanded && hadDomFullscreen && !packagedAndroid && mediaViewer.open
      && mediaViewer.dataset.inlineVideoExpanded === 'true' && mediaViewer.dataset.closing !== 'true') closeMediaViewer();
    const button = mediaViewer.querySelector('[data-action="viewer-video-fullscreen"]');
    const label = expanded || mediaViewer.dataset.videoFullscreen === 'true' ? tr('Выйти из полного экрана', 'Exit fullscreen') : tr('Полный экран', 'Fullscreen');
    button.setAttribute('aria-label', label); button.title = label;
    button.querySelector('use').setAttribute('href', expanded || mediaViewer.dataset.videoFullscreen === 'true' ? '#icon-close' : '#icon-expand');
    if (mediaViewer.open) showViewerVideoControls();
  };
  document.addEventListener('fullscreenchange', syncViewerFullscreen);
  document.addEventListener('webkitfullscreenchange', syncViewerFullscreen);
  mediaViewerVideo.addEventListener('loadedmetadata', () => {
    if (mediaViewer.open && mediaViewer.dataset.videoFullscreen === 'true') void setVideoFullscreenOrientation(mediaViewerVideo, true);
  });
  mediaViewer.addEventListener('pointermove', (event) => {
    // A touch tap can emit a tiny pointermove before click. Treating that as
    // mouse activity reveals the controls first, so the following click hides
    // them immediately. Touch visibility is controlled by the click itself.
    if (event.pointerType === 'touch') return;
    if (!mediaViewer.classList.contains('is-video-viewer')) return;
    // Hidden controls cannot be the pointer target. Their bounds still need
    // to wake the panel, including when the controls sit below a wide video.
    const controls = mediaViewerVideoControls.getBoundingClientRect();
    const overControls = event.clientX >= controls.left && event.clientX <= controls.right
      && event.clientY >= controls.top && event.clientY <= controls.bottom;
    const overFrame = !overControls && viewerPointHitsMedia(event, mediaViewerVideo);
    mediaViewer.classList.toggle('pointer-off-video', !overControls && !overFrame);
    if (overFrame || overControls) showViewerVideoControls(overControls);
  }, { passive: true });
  mediaViewer.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') mediaViewer.classList.add('pointer-off-video');
  });
  mediaViewer.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse') mediaViewer.classList.remove('pointer-off-video');
  }, true);
  mediaViewer.addEventListener('keydown', () => {
    mediaViewer.classList.remove('pointer-off-video');
    if (mediaViewer.classList.contains('is-video-viewer')) showViewerVideoControls();
  });
  mediaViewerVideoQuality.addEventListener('change', () => {
    void viewerVideoPlayback?.select(mediaViewerVideoQuality.value);
  });
  mediaViewerVideoSpeed.addEventListener('change', () => {
    const rate = Number(mediaViewerVideoSpeed.value) || 1;
    if (viewerVideoPlayback) viewerVideoPlayback.setRate(rate);
    else mediaViewerVideo.playbackRate = rate;
    showViewerVideoControls();
  });
  mediaViewerVideoProgress.addEventListener('input', () => {
    if (!Number.isFinite(mediaViewerVideo.duration) || mediaViewerVideo.duration <= 0) return;
    mediaViewerVideo.currentTime = (Number(mediaViewerVideoProgress.value) / 1000) * mediaViewerVideo.duration;
    syncViewerVideoControls();
  });
  mediaViewerImage.addEventListener('keydown', (event) => {
    if (!['Enter', ' '].includes(event.key)) return;
    event.preventDefault(); toggleViewerZoom();
  });
  mediaViewer.addEventListener('pointerdown', (event) => {
    viewerSuppressClick = false;
    viewerClickMedia = null;
    viewerPointerType = event.pointerType || 'mouse';
    if (event.button !== 0 || viewerControlTarget(event.target)) {
      viewerSuppressClick = true;
      return;
    }
    const inStage = mediaViewerStage.contains(event.target);
    const activeViewerMedia = viewerMediaElement();
    const pointer = {
      x: event.clientX, y: event.clientY, id: event.pointerId, moved: false,
      startX: event.clientX, startY: event.clientY, inStage,
      mediaHit: event.target === activeViewerMedia && viewerPointHitsMedia(event, activeViewerMedia),
      media: activeViewerMedia,
      startScale: viewerScale, startTranslateX: viewerTranslateX, startTranslateY: viewerTranslateY,
    };
    viewerPointers.set(event.pointerId, pointer);
    if (event.isPrimary !== false) viewerPointerStart = pointer;
    mediaViewer.setPointerCapture?.(event.pointerId);
    if (viewerPointers.size >= 2) {
      const [first, second] = [...viewerPointers.values()].slice(0, 2);
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const rect = mediaViewerStage.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
      viewerGesture = {
        pinching: true,
        distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        scale: viewerScale, x: viewerTranslateX, y: viewerTranslateY, middle,
        center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
      };
      viewerSuppressClick = true;
      mediaViewerStage.classList.add('is-interacting');
    }
  });
  mediaViewer.addEventListener('pointermove', (event) => {
    const pointer = viewerPointers.get(event.pointerId);
    if (!pointer) return;
    pointer.x = event.clientX; pointer.y = event.clientY;
    if (Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) > 8) pointer.moved = true;
    if (viewerGesture?.pinching && viewerPointers.size >= 2) {
      const [first, second] = [...viewerPointers.values()].slice(0, 2);
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const scale = clampViewerScale(viewerGesture.scale * distance / viewerGesture.distance);
      const contentX = (viewerGesture.middle.x - viewerGesture.center.x - viewerGesture.x) / viewerGesture.scale;
      const contentY = (viewerGesture.middle.y - viewerGesture.center.y - viewerGesture.y) / viewerGesture.scale;
      applyViewerTransform(
        scale,
        middle.x - viewerGesture.center.x - contentX * scale,
        middle.y - viewerGesture.center.y - contentY * scale,
      );
      viewerSuppressClick = true;
      event.preventDefault();
      return;
    }
    if (viewerScale > 1.001 && viewerPointers.size === 1 && pointer.inStage) {
      applyViewerTransform(
        pointer.startScale,
        pointer.startTranslateX + pointer.x - pointer.startX,
        pointer.startTranslateY + pointer.y - pointer.startY,
      );
      if (pointer.moved) {
        viewerSuppressClick = true;
        mediaViewerStage.classList.add('is-interacting');
        event.preventDefault();
      }
    }
  }, { passive: false });
  mediaViewer.addEventListener('pointerup', (event) => {
    const pointer = viewerPointers.get(event.pointerId);
    if (!pointer) return;
    const dx = event.clientX - pointer.startX; const dy = event.clientY - pointer.startY;
    const moved = pointer.moved || Math.hypot(dx, dy) > 8;
    const inStage = pointer.inStage;
    const wasPinching = Boolean(viewerGesture?.pinching);
    viewerClickMedia = !moved && inStage && pointer.mediaHit ? pointer.media : null;
    viewerPointers.delete(event.pointerId);
    mediaViewer.releasePointerCapture?.(event.pointerId);
    if (viewerPointerStart?.id === event.pointerId) viewerPointerStart = null;
    if (!viewerPointers.size) mediaViewerStage.classList.remove('is-interacting');
    if (wasPinching) {
      viewerClickMedia = null;
      viewerSuppressClick = true;
      if (viewerPointers.size === 1) {
        const remaining = [...viewerPointers.values()][0];
        remaining.startX = remaining.x; remaining.startY = remaining.y;
        remaining.startScale = viewerScale;
        remaining.startTranslateX = viewerTranslateX; remaining.startTranslateY = viewerTranslateY;
      } else viewerGesture = null;
      return;
    }
    const touchTap = viewerPointerType === 'touch' && !moved && inStage && pointer.mediaHit;
    if (touchTap) {
      const now = performance.now();
      if (viewerLastTap && now - viewerLastTap.time < 320
        && Math.hypot(event.clientX - viewerLastTap.x, event.clientY - viewerLastTap.y) < 28) {
        toggleViewerZoom(event);
        viewerLastTap = null;
        viewerSuppressClick = true;
        return;
      }
      viewerLastTap = { time: now, x: event.clientX, y: event.clientY };
    }
    if (moved) viewerSuppressClick = true;
    if (!inStage || viewerScale > 1.001 || viewerControlTarget(event.target)) return;
    if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      navigateMediaViewer(dx < 0 ? 1 : -1);
    } else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      closeMediaViewer();
    }
  });
  mediaViewer.addEventListener('pointercancel', (event) => {
    viewerPointers.delete(event.pointerId);
    viewerPointerStart = null;
    viewerGesture = null;
    viewerSuppressClick = true;
    viewerClickMedia = null;
    mediaViewerStage.classList.remove('is-interacting');
  });

  const getViewerItem = () => viewerItems[viewerIndex];
  const getViewerSource = () => getViewerItem()?.trigger;
  const toggleViewerMute = () => {
    mediaViewerVideo.muted = !mediaViewerVideo.muted;
    syncViewerVideoControls();
  };
  const retryViewerVideo = () => { void viewerVideoPlayback?.retry(); };

  return {
    openMediaViewer, openStandaloneMedia, navigateMediaViewer, closeMediaViewer, getViewerItem, getViewerSource,
    toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
    downloadViewerMedia, streamNativeVideoSource, fetchMacVideoBlobSource, createViewerVideoPlayback, syncVideoQualitySelect,
  };
};
})();
