(() => {
'use strict';

window.TaktMediaViewer = ({
  app, topAppDialog, iconMarkup,
  mediaViewer, mediaViewerFavorite, motionPreference, mobileLayoutPreference, packagedAndroid, packagedMac,
  tr, make, showToast, playMotion, motionValue, easingValue, requestJson, waitForClientOperation,
  loadImageSource, takeMediaPreview, attachmentPreviewUrl, isAvatarImage, isNativeApiResource, formatSize, heroStickerBlob, syncFavoriteButtons,
  mediaItemsIn, mediaItemsInConversation, openAppDialog, syncCosmosAnimation, stopInlinePlayback, canSaveMessage, syncSavedAction, saveMessage,
}) => {
  const mediaViewerStage = mediaViewer.querySelector('[data-media-viewer-stage]');
  const photoRetry = mediaViewer.querySelector('[data-viewer-photo-retry]');
  let mediaViewerImage = mediaViewer.querySelector('[data-media-viewer-image]');
  const mediaViewerVideo = mediaViewer.querySelector('[data-media-viewer-video]');
  const mediaViewerVideoControls = mediaViewer.querySelector('[data-media-viewer-video-controls]');
  const mediaViewerVideoProgress = mediaViewer.querySelector('[data-viewer-video-progress]');
  const mediaViewerVideoSpeed = mediaViewer.querySelector('[data-viewer-video-speed]');
  const mediaViewerVideoQuality = mediaViewer.querySelector('[data-viewer-video-quality]');
  const mediaViewerVideoNotice = mediaViewer.querySelector('[data-viewer-video-notice]');
  const mediaViewerVideoRetry = mediaViewer.querySelector('[data-viewer-video-retry]');
  const mediaViewerVideoPlay = mediaViewer.querySelector('[data-viewer-video-play]');
  const jumpButtons = mediaViewer.querySelectorAll('[data-viewer-jump]');
  const volume = mediaViewer.querySelector('[data-viewer-volume]');
  const fill = mediaViewer.querySelector('[data-viewer-fill]');
  const savePhoto = mediaViewer.querySelector('[data-viewer-save]');
  const scrub = window.TaktViewerScrub?.({
    video: mediaViewerVideo, progress: mediaViewerVideoProgress, strip: mediaViewer.querySelector('[data-viewer-filmstrip]'),
  });
  const mediaViewerVideoDownload = mediaViewer.querySelector('[data-viewer-video-download]');
  const mediaViewerTitle = mediaViewer.querySelector('[data-media-viewer-title]');
  const mediaViewerMeta = mediaViewer.querySelector('[data-media-viewer-meta]');
  const mediaViewerCounter = mediaViewer.querySelector('[data-media-viewer-counter]');
  const mediaViewerHint = mediaViewer.querySelector('[data-media-viewer-hint]');
  const mediaViewerOpen = mediaViewer.querySelector('[data-viewer-open]');
  const mediaViewerDownload = mediaViewer.querySelector('[data-viewer-download]');
  const mediaViewerError = mediaViewer.querySelector('[data-media-viewer-error]');

  const mediaViewerPrevious = mediaViewer.querySelector('[data-action="viewer-previous"]');
  const mediaViewerNext = mediaViewer.querySelector('[data-action="viewer-next"]');

  let viewerItems = [];
  let viewerIndex = -1;
  let viewerRenderToken = 0;
  let photoStatusTimer = 0;
  let cursorTimer = 0;
  const resetCursor = () => {
    window.clearTimeout(cursorTimer);
    mediaViewerStage.classList.remove('pointer-on-image');
  };
  savePhoto.addEventListener('click', async () => {
    const item = viewerItems[viewerIndex];
    if (savePhoto.hidden || savePhoto.disabled || !item?.message) return;
    await saveMessage(item.message, () =>
      viewerItems[viewerIndex] === item && !mediaViewer.dataset.closing ? mediaViewerImage : null);
  });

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
    const animation = playMotion(target, [
      { opacity: .72, transform: `translate(${sourceX - targetX}px, ${sourceY - targetY}px) scale(${scale})` },
      { opacity: 1, transform: 'translate(0, 0) scale(1)' },
    ], { duration: motionValue('--motion-long', 320), easing: easingValue('--ease-enter', 'cubic-bezier(.05, .7, .1, 1)') });
    if (target === mediaViewerVideo) animation?.finished?.then(scheduleVideoLayout, scheduleVideoLayout);
  };

  const { syncVideoQualitySelect, createViewerVideoPlayback, createViewerVideoControls } = window.TaktVideoPlayback({ requestJson, tr, make, waitForClientOperation });
  const { sync: syncViewerVideoControls, show: showViewerVideoControls, stopAutohide: stopViewerVideoAutohide,
    bindTimeline, cancelSeek, syncTimeline, syncBuffer } =
    createViewerVideoControls({
      viewer: mediaViewer, stage: mediaViewerStage, video: mediaViewerVideo, panel: mediaViewerVideoControls,
      progress: mediaViewerVideoProgress, speed: mediaViewerVideoSpeed, centerButton: mediaViewerVideoPlay, jumpButtons, volume,
    });
  bindTimeline();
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
    mediaViewer, mediaViewerVideo, packagedAndroid, playMotion, motionValue, showViewerVideoControls,
    syncViewerFullscreen: () => syncViewerFullscreen(),
  });

  const renderMediaViewer = (direction = 0, animateFromSource = false) => {
    const item = viewerItems[viewerIndex];
    if (!item) return;
    const token = ++viewerRenderToken;
    window.clearTimeout(photoStatusTimer);
    resetCursor();
    cancelSeek();
    scrub?.reset();
    for (const button of jumpButtons) button.hidden = true;
    delete mediaViewer.dataset.videoFill;
    fill.setAttribute('aria-pressed', 'false');
    // The existing Saved action forwards one message. Never copy a whole
    // mixed album from a button that shows only a single photograph.
    savePhoto.hidden = item.kind !== 'image' || !item.message || item.message.attachments?.length > 1
      || !canSaveMessage?.(item.message);
    if (!savePhoto.hidden) void syncSavedAction(item.message, savePhoto, true);
    viewerVideoPlayback?.dispose(); viewerVideoPlayback = null;
    mediaViewer.classList.remove('pointer-off-video');
    delete mediaViewerVideoControls.dataset.selecting;
    mediaViewerVideoNotice.hidden = true;
    mediaViewerVideoRetry.hidden = true;
    const isVideo = item.kind === 'video';
    mediaViewerImage.onload = null; mediaViewerImage.onerror = null;
    delete mediaViewerImage.dataset.imageLoadToken;
    mediaViewerVideo.onloadeddata = null; mediaViewerVideo.onerror = null;
    mediaViewerVideo.pause(); mediaViewerVideo.removeAttribute('src');
    releaseViewerVideoSource();
    const loadingLabel = mediaViewer.querySelector('[data-viewer-loading-label]');
    if (loadingLabel) loadingLabel.textContent = tr('Загрузка…', 'Loading…');
    const hasPhotoPreview = item.kind === 'image' && item.previewUrl && item.previewUrl !== item.url;
    // Keep aria-busy accurate, but don't flash a spinner over a warm frame.
    mediaViewerStage.classList.toggle('is-loading', !hasPhotoPreview);
    if (hasPhotoPreview) photoStatusTimer = window.setTimeout(() => {
      if (token === viewerRenderToken) mediaViewerStage.classList.add('is-loading');
    }, 350);
    mediaViewerStage.classList.remove('has-error', 'is-photo-preview');
    photoRetry.hidden = true;
    photoRetry.onclick = null;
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
    syncFullscreenButtons();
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
    syncPhotoDownload();
    mediaViewerFavorite.hidden = !item.providerId;
    if (item.providerId) {
      mediaViewerFavorite.dataset.favoriteId = item.providerId;
      syncFavoriteButtons(item.providerId);
    } else delete mediaViewerFavorite.dataset.favoriteId;
    const firstItem = viewerIndex <= 0;
    const lastItem = viewerIndex >= viewerItems.length - 1;
    if (mediaViewerPrevious.disabled !== firstItem) mediaViewerPrevious.disabled = firstItem;
    if (mediaViewerNext.disabled !== lastItem) mediaViewerNext.disabled = lastItem;
    let revealed = false;
    let attemptedOriginal = false;
    let upgradeFailed = false;
    const syncPhotoQuality = (retry = false) => {
      const preview = hasPhotoPreview && !attemptedOriginal;
      const pending = Boolean(preview && !upgradeFailed);
      mediaViewerStage.classList.toggle('is-photo-preview', pending);
      if (!pending || retry) {
        window.clearTimeout(photoStatusTimer);
        mediaViewerStage.classList.toggle('is-loading', pending);
      }
      mediaViewerStage.setAttribute('aria-busy', String(pending));
      if (pending) loadingLabel.textContent = tr('Загрузка в полном качестве…', 'Loading full resolution…');
      photoRetry.hidden = !(preview && upgradeFailed);
      if (!photoRetry.hidden) photoRetry.textContent = tr('Только превью · Повторить загрузку', 'Preview only · Retry loading');
    };
    const reveal = () => {
      if (token !== viewerRenderToken) return;
      if (isVideo) {
        mediaViewerVideo.hidden = false;
        mediaViewerImage.hidden = true;
        mediaViewerVideoControls.hidden = false;
        scheduleVideoLayout();
      }
      syncPhotoQuality();
      mediaViewerStage.classList.remove('has-error');
      mediaViewerError.hidden = true;
      mediaViewerVideoRetry.hidden = true;
      if (revealed) return;
      revealed = true;
      const viewerMedia = isVideo ? mediaViewerVideo : mediaViewerImage;
      if (animateFromSource && !item.resumeInline && !(isVideo && mobileLayoutPreference.matches)) animateViewerMediaFrom(item.trigger, viewerMedia);
      else if (direction) playMotion(viewerMedia, [
        { opacity: .45, transform: `translateX(${direction > 0 ? '18px' : '-18px'}) scale(.99)` },
        { opacity: 1, transform: 'translateX(0) scale(1)' },
      ], { duration: motionValue('--motion-base', 200) });
    };
    const showError = (error) => {
      if (token !== viewerRenderToken) return;
      if (!isVideo && !attemptedOriginal && item.url && item.previewUrl && item.previewUrl !== item.url) {
        attemptedOriginal = true;
        loadImageSource(mediaViewerImage, item.url, { onError: showError });
        return;
      }
      window.clearTimeout(photoStatusTimer);
      mediaViewerStage.classList.remove('is-loading', 'is-photo-preview');
      photoRetry.hidden = true;
      mediaViewerStage.classList.add('has-error');
      mediaViewerStage.setAttribute('aria-busy', 'false');
      mediaViewerImage.hidden = true;
      mediaViewerVideo.hidden = true;
      if (isVideo) mediaViewerVideoNotice.hidden = true;
      mediaViewerError.textContent = error?.message || tr('Не удалось загрузить медиа', 'Could not load this media');
      mediaViewerError.hidden = false;
      mediaViewerVideoRetry.hidden = !isVideo;
      mediaViewerVideoPlay.hidden = true;
      for (const button of jumpButtons) button.hidden = true;
      showViewerVideoControls(true);
    };
    if (isVideo) {
      let fallbackNotice = '';
      const syncQualityOptions = (qualities, selected) => {
        syncVideoQualitySelect(mediaViewerVideoQuality, qualities, selected);
        // The server already warms compact renditions. Only borrow one
        // known to be ready and smaller. WKWebView needs its local blob.
        const small = !packagedMac && qualities.slice().reverse().find(option =>
          option.ready && option.id !== 'original' && option.height > 0 && option.height < selected.height);
        scrub?.setPreviewSource(small?.url, qualities.find(option => option.id === 'original')?.timeline);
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
          // A decoder stall or a loop boundary is not user activity. In
          // fullscreen the loading indicator leaves the idle timer alone.
          if (mediaViewerStage.classList.contains('is-loading') === waiting) return;
          mediaViewerStage.classList.toggle('is-loading', waiting);
          mediaViewerStage.setAttribute('aria-busy', String(waiting));
          syncViewerVideoControls();
          if (!mediaViewer.dataset.videoFullscreen) showViewerVideoControls(waiting);
        },
        onOptions: syncQualityOptions,
        onPreparing: () => {
          mediaViewerVideoNotice.textContent = tr('Готовим выбранное разрешение…', 'Preparing this resolution…');
          mediaViewerVideoNotice.hidden = false;
        },
        onQuality: (qualities, selected, fallback) => {
          cancelSeek();
          scrub?.reset();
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
          syncViewerVideoControls();
          showViewerVideoControls(true);
        },
      });
      void viewerVideoPlayback.select(item.playbackState?.quality || 'original');
      delete item.playbackState;
      syncViewerVideoControls();
    } else {
      // Share only detached, account-scoped previews with the conversation.
      // A decoded original may be huge or animated. Never retain it here.
      const warm = hasPhotoPreview && takeMediaPreview?.(item.previewUrl);
      const thumb = hasPhotoPreview && !warm && attachmentPreviewUrl
        && takeMediaPreview?.(attachmentPreviewUrl({ url: item.originalUrl || item.url }, 'thumb'));
      if (warm || thumb) {
        mediaViewerImage = adoptViewerImage(warm || thumb);
        reveal();
        if (thumb) {
          // The display and original may arrive in either order. A slow or
          // failed display must never erase the thumbnail or demote the full frame.
          const display = new Image();
          display.onload = async () => {
            if (token !== viewerRenderToken || attemptedOriginal) return;
            try { await display.decode?.(); } catch { return; }
            if (token !== viewerRenderToken || attemptedOriginal) return;
            display.onload = null;
            mediaViewerImage = adoptViewerImage(display);
          };
          loadImageSource(display, item.previewUrl, { retries: 0 });
        }
      } else {
        mediaViewerImage.onload = reveal;
        loadImageSource(mediaViewerImage, item.previewUrl || item.url, { onError: showError });
        if (mediaViewerImage.complete && mediaViewerImage.naturalWidth) reveal();
      }
    }
    if (!isVideo && item.previewUrl && item.previewUrl !== item.url) {
      const failed = () => {
        if (token !== viewerRenderToken || attemptedOriginal) return;
        upgradeFailed = true;
        if (revealed) syncPhotoQuality();
      };
      const upgrade = () => {
        const full = new Image();
        full.decoding = 'async'; full.referrerPolicy = 'no-referrer';
        full.addEventListener('load', async () => {
          if (token !== viewerRenderToken || attemptedOriginal) return;
          // Keep the preview visible until the full image can be painted.
          try { await full.decode(); } catch { failed(); return; }
          if (token !== viewerRenderToken || attemptedOriginal) return;
          attemptedOriginal = true;
          // A second src assignment can drop the preview and refetch the
          // original in WebView. Promote the frame we just decoded instead.
          mediaViewerImage = adoptViewerImage(full);
          reveal();
        }, { once: true });
        loadImageSource(full, item.url, { onError: failed });
      };
      if (hasPhotoPreview) photoRetry.onclick = () => {
        if (token !== viewerRenderToken || !upgradeFailed) return;
        upgradeFailed = false;
        syncPhotoQuality(true);
        upgrade();
      };
      upgrade();
    }
  };

  const { downloadViewerMedia, resetDownloadStatus, syncWallpaperDownload, syncPhotoDownload } = window.TaktMediaDownload({
    app, topAppDialog, iconMarkup,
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
    resetCursor();
    cancelSeek();
    scrub?.reset();
    cancelViewerFullscreenTransition();
    const resumeInline = viewerItems[viewerIndex]?.resumeInline;
    const playbackState = resumeInline && viewerItems[viewerIndex]?.kind === 'video' ? {
      time: mediaViewerVideo.currentTime, paused: mediaViewerVideo.paused, rate: mediaViewerVideo.playbackRate,
      quality: mediaViewerVideoQuality.value, muted: mediaViewerVideo.muted, volume: mediaViewerVideo.volume,
    } : null;
    delete mediaViewer.dataset.inlineVideoExpanded;
    delete mediaViewer.dataset.videoFullscreen;
    delete mediaViewer.dataset.layoutFullscreen;
    delete mediaViewer.dataset.videoFill;
    void setVideoFullscreenOrientation(mediaViewerVideo, false);
    if ((document.fullscreenElement || document.webkitFullscreenElement) === mediaViewer.querySelector('.media-viewer-shell')) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) void Promise.resolve(exit.call(document)).catch(() => {});
    }
    const finish = () => {
      if (!mediaViewer.open) return;
      window.clearTimeout(photoStatusTimer);
      mediaViewer.close(); document.body.classList.remove('media-viewer-open');
      delete mediaViewer.dataset.closing;
      mediaViewerImage.onload = null; mediaViewerImage.onerror = null;
      delete mediaViewerImage.dataset.imageLoadToken;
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
      mediaViewerStage.classList.remove('is-loading', 'is-video', 'has-error', 'is-photo-preview');
      photoRetry.hidden = true;
      photoRetry.onclick = null;
      mediaViewer.classList.remove('is-video-viewer', 'video-controls-hidden');
      stopViewerVideoAutohide();
      viewerItems.forEach(item => { if (item.ownedPreviewUrl) URL.revokeObjectURL(item.ownedPreviewUrl); });
      viewerItems = []; viewerIndex = -1; ++viewerRenderToken;
      syncPhotoDownload();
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
    if (!animation) finish();
    else if (animation.finished) animation.finished.then(finish).catch(finish);
    else animation.onfinish = animation.oncancel = () => {
      animation.onfinish = animation.oncancel = null;
      finish();
    };
  };

  mediaViewerVideo.addEventListener('timeupdate', () => {
    if (!mediaViewerVideo.hidden) { syncTimeline(); syncBuffer(); }
  });
  mediaViewerVideo.addEventListener('progress', () => { if (!mediaViewerVideo.hidden) syncBuffer(); });
  ['loadedmetadata', 'durationchange', 'ratechange', 'play', 'pause', 'ended', 'volumechange'].forEach((eventName) => {
    mediaViewerVideo.addEventListener(eventName, syncViewerVideoControls);
  });
  mediaViewerVideo.addEventListener('play', () => showViewerVideoControls());
  mediaViewerVideo.addEventListener('pause', () => showViewerVideoControls(true));
  mediaViewerVideo.addEventListener('playing', () => {
    if (mediaViewerVideoNotice.dataset.autoplayBlocked) {
      mediaViewerVideoNotice.hidden = true; delete mediaViewerVideoNotice.dataset.autoplayBlocked;
    }
    if (!mediaViewer.dataset.videoFullscreen) showViewerVideoControls();
  });
  mediaViewerVideoControls.addEventListener('focusin', () => showViewerVideoControls(true));
  mediaViewerVideoControls.addEventListener('focusout', () => window.setTimeout(() => showViewerVideoControls(), 0));
  mediaViewerVideoControls.addEventListener('pointerdown', (event) => {
    if (event.target.closest('select')) mediaViewerVideoControls.dataset.selecting = 'true';
    showViewerVideoControls(true);
  });
  for (const event of ['pointerup', 'pointercancel']) {
    mediaViewerVideoControls.addEventListener(event, () => showViewerVideoControls());
  }
  mediaViewerVideoControls.addEventListener('change', () => { delete mediaViewerVideoControls.dataset.selecting; showViewerVideoControls(); });
  mediaViewerVideoControls.addEventListener('focusout', event => {
    if (!mediaViewerVideoControls.contains(event.relatedTarget)) delete mediaViewerVideoControls.dataset.selecting;
  });
  const syncViewerFullscreen = () => {
    const expanded = (document.fullscreenElement || document.webkitFullscreenElement) === mediaViewer.querySelector('.media-viewer-shell');
    const hadDomFullscreen = mediaViewer.dataset.domVideoFullscreen === 'true';
    if (expanded) {
      delete mediaViewer.dataset.layoutFullscreen;
      mediaViewer.dataset.domVideoFullscreen = 'true';
      mediaViewer.dataset.videoFullscreen = 'true';
    }
    else delete mediaViewer.dataset.domVideoFullscreen;
    if (!expanded && !mediaViewer.dataset.layoutFullscreen && (!packagedAndroid || hadDomFullscreen)) {
      delete mediaViewer.dataset.videoFullscreen;
      void setVideoFullscreenOrientation(mediaViewerVideo, false);
    }
    // Escape can be consumed by the browser before the dialog sees a key.
    // An inline expansion is one viewing surface, so leave both layers together.
    if (!expanded && hadDomFullscreen && !packagedAndroid && mediaViewer.open
      && mediaViewer.dataset.inlineVideoExpanded === 'true' && mediaViewer.dataset.closing !== 'true') closeMediaViewer();
    syncFullscreenButtons();
    scheduleVideoLayout();
    if (mediaViewer.open) showViewerVideoControls();
  };
  const syncFullscreenButtons = () => {
    const expanded = mediaViewer.dataset.videoFullscreen === 'true';
    const button = mediaViewer.querySelector('[data-action="viewer-video-fullscreen"]');
    const fillButton = mediaViewer.querySelector('[data-viewer-fill]');
    fillButton.hidden = !expanded || mediaViewerVideo.hidden;
    if (fillButton.hidden) {
      delete mediaViewer.dataset.videoFill;
      fillButton.setAttribute('aria-pressed', 'false');
    }
    const label = expanded ? tr('Выйти из полного экрана', 'Exit fullscreen') : tr('Полный экран', 'Fullscreen');
    button.setAttribute('aria-label', label); button.title = label;
    button.querySelector('use').setAttribute('href', expanded ? '#icon-shrink' : '#icon-expand');
  };
  document.addEventListener('fullscreenchange', syncViewerFullscreen);
  document.addEventListener('webkitfullscreenchange', syncViewerFullscreen);
  mediaViewerVideo.addEventListener('loadedmetadata', () => {
    if (mediaViewer.open && mediaViewer.dataset.videoFullscreen === 'true' && window.self === window.top) void setVideoFullscreenOrientation(mediaViewerVideo, true);
  });
  mediaViewer.addEventListener('pointermove', (event) => {
    // A touch tap can emit a tiny pointermove before click. Treating that as
    // mouse activity reveals the controls first, so the following click hides
    // them immediately. Touch visibility is controlled by the click itself.
    if (event.pointerType === 'touch') return;
    if (!mediaViewer.classList.contains('is-video-viewer')) {
      const overPhoto = event.target === mediaViewerImage && viewerPointHitsMedia(event, mediaViewerImage);
      mediaViewerStage.classList.toggle('pointer-on-image', overPhoto);
      window.clearTimeout(cursorTimer);
      if (overPhoto) cursorTimer = window.setTimeout(resetCursor, 1450);
      return;
    }
    // Hidden controls cannot be the pointer target. Their bounds still need
    // to wake the panel, including when the controls sit below a wide video.
    if (mediaViewerVideoControls.contains(event.target)) {
      mediaViewer.classList.remove('pointer-off-video');
      showViewerVideoControls(true);
      return;
    }
    const controls = mediaViewerVideoControls.getBoundingClientRect();
    const overControls = event.clientX >= controls.left && event.clientX <= controls.right
      && event.clientY >= controls.top && event.clientY <= controls.bottom;
    const overFrame = !overControls && viewerPointHitsMedia(event, mediaViewerVideo);
    const expanded = mediaViewer.dataset.videoFullscreen === 'true';
    mediaViewer.classList.toggle('pointer-off-video', !overControls && !overFrame && (!expanded || mediaViewerVideo.paused));
    if (expanded || overFrame || overControls) showViewerVideoControls(overControls && (!expanded || Boolean(event.buttons)));
  }, { passive: true });
  mediaViewer.addEventListener('pointerleave', event => {
    resetCursor();
    if (event.pointerType === 'mouse') mediaViewer.classList.add('pointer-off-video');
  });
  mediaViewer.addEventListener('pointerdown', event => {
    resetCursor();
    if (event.pointerType !== 'mouse') mediaViewer.classList.remove('pointer-off-video');
  }, true);
  mediaViewer.addEventListener('keydown', () => {
    resetCursor();
    mediaViewer.classList.remove('pointer-off-video');
    if (mediaViewer.classList.contains('is-video-viewer')) showViewerVideoControls();
  });
  fill.addEventListener('click', () => {
    if (mediaViewer.dataset.videoFullscreen !== 'true') return;
    resetViewerTransform();
    const enabled = mediaViewer.dataset.videoFill !== 'true';
    if (enabled) mediaViewer.dataset.videoFill = 'true';
    else delete mediaViewer.dataset.videoFill;
    fill.setAttribute('aria-pressed', String(enabled));
    scheduleVideoLayout();
    showViewerVideoControls();
  });
  for (const button of jumpButtons) button.addEventListener('click', () => {
    const duration = mediaViewerVideo.duration;
    if (!Number.isFinite(duration) || !duration) return;
    mediaViewerVideo.currentTime = Math.min(duration, Math.max(0, mediaViewerVideo.currentTime + Number(button.dataset.viewerJump)));
    syncViewerVideoControls();
    showViewerVideoControls();
  });
  volume.addEventListener('input', () => {
    mediaViewerVideo.volume = Number(volume.value) / 100;
    mediaViewerVideo.muted = mediaViewerVideo.volume === 0;
    syncViewerVideoControls();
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
  const { resetViewerTransform, viewerPointHitsMedia, viewerMediaBounds, adoptViewerImage } = window.TaktMediaViewerGestures({
    mediaViewer, mediaViewerStage, mediaViewerImage, mediaViewerVideo, mobileLayoutPreference, onVideoTransform: scheduleVideoLayout,
    tr, closeMediaViewer, navigateMediaViewer, toggleViewerVideoPlayback, openViewerVideoFullscreen, showViewerVideoControls,
  });

  // Check actual content after a layout change, never on the playback
  // clock. The panel may sit in a fullscreen letterbox or be covered when
  // a window gets shorter, when rotating a phone or zooming into a frame.
  let layoutFrame = 0;
  function scheduleVideoLayout() {
    if (layoutFrame || !mediaViewer.open || mediaViewerVideo.hidden) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      if (!mediaViewer.open || mediaViewerVideo.hidden || mediaViewerVideoControls.hidden) return;
      const picture = viewerMediaBounds(mediaViewerVideo);
      const panel = mediaViewerVideoControls.getBoundingClientRect();
      const clear = picture && (picture.bottom <= panel.top || picture.top >= panel.bottom
        || picture.right <= panel.left || picture.left >= panel.right);
      mediaViewerVideoControls.toggleAttribute('data-clear-of-video', Boolean(clear));
    });
  }
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(scheduleVideoLayout);
    for (const node of [mediaViewerStage, mediaViewerVideo, mediaViewerVideoControls]) observer.observe(node);
  }
  window.addEventListener('resize', scheduleVideoLayout, { passive: true });
  for (const event of ['resize', 'loadedmetadata', 'loadeddata', 'transitionend']) {
    mediaViewerVideo.addEventListener(event, scheduleVideoLayout);
  }

  const getViewerItem = () => viewerItems[viewerIndex];
  const getViewerSource = () => getViewerItem()?.trigger;
  const toggleViewerMute = () => {
    if (mediaViewerVideo.volume === 0) {
      mediaViewerVideo.volume = 1;
      mediaViewerVideo.muted = false;
    } else mediaViewerVideo.muted = !mediaViewerVideo.muted;
    syncViewerVideoControls();
  };
  const retryViewerVideo = () => { void viewerVideoPlayback?.retry(); };

  return {
    openMediaViewer, openStandaloneMedia, navigateMediaViewer, closeMediaViewer, getViewerItem, getViewerSource,
    toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
    resetDownloadStatus, syncWallpaperDownload, downloadViewerMedia, streamNativeVideoSource, fetchMacVideoBlobSource, createViewerVideoPlayback, syncVideoQualitySelect,
  };
};
})();
