(() => {
'use strict';

window.TaktInlineVideo = ({
  app, messageArea, mobileLayoutPreference, packagedAndroid, packagedMac, make, tr, iconMarkup, isNativeApiResource,
  safeMessageUrl, youtubeVideoId, youtubeEmbedUrl, youtubePreviewTitle, createViewerVideoPlayback, syncVideoQualitySelect,
  fetchMacVideoBlobSource, streamNativeVideoSource, releaseConversationEnd, openMediaViewer, openViewerVideoFullscreen,
  downloadViewerMedia, getChatId,
}) => {
  let stopInlineYoutube = null;
  let exitInlineVideoFullscreen = null;
  const playYoutubeCard = (card, url, nativeVideo = false, initialPlaybackState = null) => {
    stopInlineYoutube?.();
    releaseConversationEnd();
    const chatId = getChatId();
    const mediaTrigger = card.matches?.('[data-open-media]') ? card : card.querySelector?.('[data-open-media]');
    const bubble = card.closest('.message-bubble');
    const bubbleStack = bubble?.closest('.message-bubble-stack');
    const album = nativeVideo ? card.closest('.message-media-album') : null;
    const player = make('div', 'message-youtube-player');
    player.classList.add('is-loading');
    const mobileInlinePlayer = mobileLayoutPreference.matches;
    const previewRect = nativeVideo ? card.getBoundingClientRect?.() : null;
    const thumbnail = card.querySelector?.('img.video-thumbnail, img');
    const decodedRatio = thumbnail?.naturalWidth > 0 && thumbnail?.naturalHeight > 0 ? thumbnail.naturalWidth / thumbnail.naturalHeight : 0;
    const previewRatio = decodedRatio || Number(card.dataset?.mediaAspectRatio || mediaTrigger?.dataset?.mediaAspectRatio
      || card.querySelector?.('[data-media-aspect-ratio]')?.dataset?.mediaAspectRatio);
    player.classList.toggle('is-mobile-inline', mobileInlinePlayer);
    player.classList.toggle('is-short', url.pathname.startsWith('/shorts/'));
    if (Number.isFinite(previewRatio) && previewRatio > 0) {
      player.style.setProperty('--inline-video-aspect-ratio', String(previewRatio));
      player.classList.toggle('is-short', previewRatio < 1);
    }
    const sizeDesktopInlineVideo = (ratio) => {
      if (!nativeVideo || mobileInlinePlayer) return;
      const height = Math.min(420, window.innerHeight * .56);
      const width = Number.isFinite(ratio) && ratio < 1 ? Math.max(240, Math.min(420, Math.round(height * ratio))) : 560;
      player.style.setProperty('--inline-player-width', `${width}px`);
      bubbleStack?.style.setProperty('--inline-player-width', `${width}px`);
    };
    sizeDesktopInlineVideo(previewRatio);
    if (mobileInlinePlayer && previewRect?.height >= 120) {
      player.style.setProperty('--inline-player-width', `${Math.round(previewRect.width)}px`);
      player.style.setProperty('--inline-player-height', `${Math.round(previewRect.height)}px`);
      bubbleStack?.style.setProperty('--inline-player-width', `${Math.round(previewRect.width)}px`);
      player.classList.add('has-preserved-size');
    }
    const ambient = make('span', 'message-video-ambient');
    ambient.setAttribute('aria-hidden', 'true');
    if (thumbnail?.currentSrc || thumbnail?.src) {
      ambient.style.backgroundImage = `url("${thumbnail.currentSrc || thumbnail.src}")`;
      player.classList.add('has-video-ambient');
    }
    const frame = make(nativeVideo ? 'video' : 'iframe');
    const requiresMacVideoBlob = nativeVideo && packagedMac && isNativeApiResource(url.href);
    frame.title = nativeVideo ? tr('Видеоплеер', 'Video player') : tr('Видеоплеер YouTube', 'YouTube video player');
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    if (!nativeVideo) frame.src = youtubeEmbedUrl(url);
    if (nativeVideo) {
      frame.controls = true; frame.playsInline = true; frame.preload = 'metadata';
      frame.addEventListener('loadedmetadata', () => {
        if (!frame.videoWidth || !frame.videoHeight) return;
        const ratio = frame.videoWidth / frame.videoHeight;
        player.style.setProperty('--inline-video-aspect-ratio', String(ratio));
        player.classList.toggle('is-short', ratio < 1);
        sizeDesktopInlineVideo(ratio);
      });
    }
    const actionMenu = make('details', 'message-video-menu');
    const actionToggle = make('summary');
    actionToggle.setAttribute('aria-label', tr('Действия с видео', 'Video actions'));
    actionToggle.title = tr('Действия с видео', 'Video actions');
    actionToggle.innerHTML = iconMarkup('more');
    const actions = make('div', 'message-youtube-actions');
    actions.setAttribute('role', 'menu');
    let originalUrl = url;
    if (nativeVideo && mediaTrigger?.dataset?.mediaOriginalUrl) {
      try { originalUrl = safeMessageUrl(new URL(mediaTrigger.dataset.mediaOriginalUrl, window.location.href).href) || url; }
      catch { originalUrl = url; }
    }
    const external = make('a', 'message-link', nativeVideo ? tr('Открыть ↗', 'Open ↗') : 'YouTube ↗');
    external.href = originalUrl.href;
    external.target = '_blank';
    external.rel = 'noopener noreferrer';
    external.setAttribute('data-youtube-external', '');
    external.setAttribute('role', 'menuitem');
    const close = make('button', '', tr('Свернуть', 'Collapse'));
    close.type = 'button';
    close.setAttribute('role', 'menuitem');
    const fullscreen = make('button', '', tr('На весь экран', 'Fullscreen'));
    fullscreen.type = 'button';
    fullscreen.setAttribute('aria-label', tr('На весь экран', 'Fullscreen'));
    fullscreen.title = tr('На весь экран', 'Fullscreen');
    fullscreen.setAttribute('role', 'menuitem');
    fullscreen.innerHTML = `${iconMarkup('expand')}<span>${tr('На весь экран', 'Fullscreen')}</span>`;
    const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
    let disposed = false;
    let inlineVideoBlobUrl = '';
    let inlineVideoAbortController = null;
    const releaseInlineVideoSource = () => {
      inlineVideoAbortController?.abort();
      inlineVideoAbortController = null;
      if (inlineVideoBlobUrl) URL.revokeObjectURL(inlineVideoBlobUrl);
      inlineVideoBlobUrl = '';
    };
    const syncFullscreenButton = () => {
      const expanded = player.classList.contains('is-app-fullscreen') || Boolean(fullscreenElement());
      const label = expanded ? tr('Выйти из полного экрана', 'Exit fullscreen') : tr('На весь экран', 'Fullscreen');
      fullscreen.setAttribute('aria-label', label); fullscreen.title = label;
      fullscreen.innerHTML = `${iconMarkup(expanded ? 'close' : 'expand')}<span>${label}</span>`;
    };
    const leaveAppFullscreen = () => {
      player.classList.remove('is-app-fullscreen');
      document.body.classList.remove('inline-video-fullscreen-open');
      if (exitInlineVideoFullscreen === leaveAppFullscreen) exitInlineVideoFullscreen = null;
      syncFullscreenButton();
    };
    const enterAppFullscreen = () => {
      if (disposed || !player.isConnected) return;
      player.classList.add('is-app-fullscreen');
      document.body.classList.add('inline-video-fullscreen-open');
      exitInlineVideoFullscreen = leaveAppFullscreen;
      actionMenu.open = false;
      syncFullscreenButton();
    };
    let expandingInlineVideo = false;
    const expandInlineVideo = async (leaveNativeFullscreen = false) => {
      if (disposed || expandingInlineVideo || !mediaTrigger) return;
      expandingInlineVideo = true;
      const state = { time: frame.currentTime, paused: frame.paused, rate: frame.playbackRate,
        quality: selectedQuality, muted: frame.muted, volume: frame.volume };
      try {
        // The bottom browser control expands the video alone. Hand it to the
        // same complete player as the upper button, retaining quality/speed.
        // Exit first so disposal cannot close the new viewer's fullscreen.
        if (leaveNativeFullscreen && fullscreenElement() === frame) {
          const exit = document.exitFullscreen || document.webkitExitFullscreen;
          if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
        }
        if (disposed || !player.isConnected || getChatId() !== chatId) return;
        openMediaViewer(mediaTrigger, state, (playbackState) => {
          if (getChatId() !== chatId || !card.isConnected || app.classList.contains('is-locked')) return;
          playYoutubeCard(card, url, true, playbackState);
          card.parentElement?.querySelector('[data-inline-video-expand]')?.focus({ preventScroll: true });
        });
        await openViewerVideoFullscreen();
      } finally { expandingInlineVideo = false; }
    };
    const onFullscreenChange = () => {
      syncFullscreenButton();
      if (nativeVideo && !mobileInlinePlayer && fullscreenElement() === frame) void expandInlineVideo(true);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    fullscreen.addEventListener('click', async () => {
      actionMenu.open = false;
      if (nativeVideo && mediaTrigger) {
        await expandInlineVideo();
        return;
      }
      if (player.classList.contains('is-app-fullscreen')) { leaveAppFullscreen(); return; }
      if (fullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
        return;
      }
      const request = player.requestFullscreen || player.webkitRequestFullscreen;
      if (request) {
        let timeout;
        try {
          await Promise.race([
            Promise.resolve(request.call(player)),
            new Promise((_, reject) => { timeout = window.setTimeout(() => reject(new Error('fullscreen-timeout')), 900); }),
          ]);
          if (fullscreenElement()) return;
        } catch { /* Android WebView commonly rejects or ignores this API. */ }
        finally { window.clearTimeout(timeout); }
      } else if (nativeVideo && typeof frame.webkitEnterFullscreen === 'function') {
        try { frame.webkitEnterFullscreen(); return; }
        catch { /* Continue with the in-app fullscreen surface. */ }
      }
      enterAppFullscreen();
    });
    actions.append(external, fullscreen, close);
    if (nativeVideo) {
      frame.setAttribute('controlslist', mobileInlinePlayer ? 'nodownload nofullscreen' : 'nodownload');
      const download = make('button', '', tr('Скачать', 'Download')); download.type = 'button';
      download.setAttribute('role', 'menuitem');
      download.addEventListener('click', () => { void downloadViewerMedia({ url: url.href, originalUrl: originalUrl.href, kind: 'video', download: mediaTrigger?.dataset?.mediaDownload || '', title: mediaTrigger?.dataset?.mediaTitle || 'takt-video', mime: mediaTrigger?.dataset?.mediaMime || '' }, download); });
      actions.insertBefore(download, fullscreen);
    }
    actionMenu.append(actionToggle, actions);
    actions.addEventListener('click', (event) => { if (!event.target.closest('select, label')) actionMenu.open = false; });
    const status = make('p', 'inline-video-error'); status.hidden = true;
    status.setAttribute('role', 'status');
    const retry = make('button', 'inline-video-retry', tr('Повторить загрузку', 'Retry loading'));
    retry.type = 'button'; retry.hidden = true;
    if (!nativeVideo) {
      const titleLink = make('a', 'message-link message-youtube-title', card.querySelector?.('.youtube-preview-title')?.textContent || 'YouTube');
      titleLink.href = url.href;
      titleLink.target = '_blank';
      titleLink.rel = 'noopener noreferrer';
      titleLink.setAttribute('data-youtube-external', '');
      player.append(titleLink);
      void youtubePreviewTitle(youtubeVideoId(url)).then((title) => { if (title && !disposed) titleLink.textContent = title; });
    }
    player.append(ambient, frame, actionMenu, status, retry);
    if (nativeVideo && mediaTrigger) {
      const expand = make('button', 'inline-video-expand');
      expand.type = 'button'; expand.dataset.inlineVideoExpand = '';
      expand.setAttribute('aria-label', tr('Развернуть видео', 'Expand video'));
      expand.title = tr('Развернуть видео', 'Expand video'); expand.innerHTML = iconMarkup('expand');
      expand.addEventListener('click', () => fullscreen.click());
      player.append(expand);
    }
    let retryCount = 0;
    let inlinePlayback = null;
    let selectedQuality = initialPlaybackState?.quality || 'original';
    let compatibilityFallback = false;
    let loadingTimer;
    const loaded = () => {
      if (disposed) return;
      window.clearTimeout(loadingTimer); player.classList.remove('is-loading'); retry.hidden = true;
      status.textContent = compatibilityFallback
        ? tr('Более высокое качество не удалось воспроизвести на этом устройстве. Включена совместимая версия.',
          'Higher quality could not play on this device. A compatible version is now selected.') : '';
      status.hidden = !compatibilityFallback;
    };
    const waiting = () => {
      if (disposed) return;
      window.clearTimeout(loadingTimer); status.hidden = true; retry.hidden = true;
      loadingTimer = window.setTimeout(() => {
        status.textContent = tr('Видео долго не отвечает. Можно повторить или открыть снаружи.', 'Video is taking too long. Retry or open externally.');
        status.hidden = false; retry.hidden = retryCount >= 2;
      }, 12000);
    };
    waiting();
    if (nativeVideo) {
      const qualityLabel = make('label', 'inline-video-quality', tr('Качество', 'Quality'));
      const qualitySelect = make('select'); qualitySelect.setAttribute('aria-label', tr('Качество видео', 'Video quality'));
      qualityLabel.append(qualitySelect); actions.prepend(qualityLabel);
      const syncQualityOptions = (qualities, selected) => {
        syncVideoQualitySelect(qualitySelect, qualities, selected);
      };
      inlinePlayback = createViewerVideoPlayback({
        item: { originalUrl: originalUrl.href, url: url.href }, video: frame,
        initialState: initialPlaybackState,
        preferCompatibleSource: packagedAndroid,
        isCurrent: () => !disposed && player.isConnected,
        prepare: async (sourceUrl, signal) => {
          releaseInlineVideoSource();
          if (!requiresMacVideoBlob) return streamNativeVideoSource(sourceUrl);
          const controller = new AbortController(); inlineVideoAbortController = controller;
          const cancel = () => controller.abort();
          signal?.addEventListener('abort', cancel, { once: true });
          if (signal?.aborted) cancel();
          let source;
          try { source = await fetchMacVideoBlobSource(sourceUrl, controller.signal); }
          finally { signal?.removeEventListener('abort', cancel); }
          if (disposed || controller.signal.aborted) { URL.revokeObjectURL(source); return ''; }
          inlineVideoAbortController = null; inlineVideoBlobUrl = source;
          return source;
        },
        onReady: loaded,
        onBlocked: () => {
          window.clearTimeout(loadingTimer); player.classList.remove('is-loading');
          status.textContent = tr('Нажмите ▶, чтобы начать просмотр', 'Press ▶ to start watching');
          status.hidden = false;
        },
        onOptions: syncQualityOptions,
        onPreparing: () => {
          window.clearTimeout(loadingTimer);
          status.textContent = tr('Готовим видео…', 'Preparing video…');
          status.hidden = false; retry.hidden = true;
        },
        onError: (error) => {
          window.clearTimeout(loadingTimer); player.classList.remove('is-loading'); status.hidden = false;
          status.textContent = error?.message || tr('Не удалось воспроизвести видео. Повторите загрузку или откройте оригинал снаружи.',
            'Could not play video. Retry loading or open the original externally.');
          retry.hidden = retryCount >= 2;
        },
        onQuality: (qualities, selected, fallback) => {
          selectedQuality = selected.id; compatibilityFallback = fallback;
          qualitySelect.replaceChildren(...qualities.map((quality) => {
            const option = make('option', '', quality.label); option.value = quality.id; return option;
          }));
          qualitySelect.value = selected.id; qualitySelect.disabled = qualities.length < 2;
          waiting();
        },
      });
      qualitySelect.addEventListener('change', () => { actionMenu.open = false; void inlinePlayback.select(qualitySelect.value); });
      frame.addEventListener('playing', loaded); frame.addEventListener('waiting', waiting);
    } else frame.addEventListener('load', loaded);
    retry.addEventListener('click', () => {
      if (retryCount >= 2) return;
      retryCount++; retry.hidden = true; waiting();
      if (nativeVideo) void inlinePlayback.retry();
      else frame.src = youtubeEmbedUrl(url);
    });
    card.hidden = true;
    card.after(player);
    album?.querySelectorAll('.attachment-image').forEach(figure => {
      const image = figure.querySelector('img');
      if (image?.naturalWidth > 0 && image?.naturalHeight > 0) figure.style.setProperty('--inline-album-image-ratio', String(image.naturalWidth / image.naturalHeight));
    });
    album?.classList.add('has-inline-video');
    if (mobileInlinePlayer) enterAppFullscreen();
    if (nativeVideo) void inlinePlayback.select(selectedQuality);
    bubble?.classList.add('has-youtube-player');
    bubble?.classList.toggle('has-native-video-player', nativeVideo);
    const stop = () => {
      if (disposed) return;
      disposed = true;
      inlinePlayback?.dispose();
      window.clearTimeout(loadingTimer);
      observer.disconnect();
      leaveAppFullscreen();
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      if (fullscreenElement() && (fullscreenElement() === player || player.contains(fullscreenElement()))) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) void Promise.resolve(exit.call(document)).catch(() => {});
      }
      if (nativeVideo) { frame.pause(); frame.removeAttribute('src'); frame.load(); }
      releaseInlineVideoSource();
      player.remove();
      card.hidden = false;
      album?.classList.remove('has-inline-video');
      album?.querySelectorAll('.attachment-image').forEach(figure => figure.style.removeProperty('--inline-album-image-ratio'));
      bubble?.classList.remove('has-youtube-player', 'has-native-video-player');
      bubbleStack?.style.removeProperty('--inline-player-width');
      if (stopInlineYoutube === stop) stopInlineYoutube = null;
    };
    const observer = new MutationObserver(() => { if (!player.isConnected || getChatId() !== chatId || app.classList.contains('is-locked')) stop(); });
    observer.observe(messageArea, { childList: true, subtree: true });
    observer.observe(app, { attributes: true, attributeFilter: ['class'] });
    stopInlineYoutube = stop;
    close.addEventListener('click', () => { stop(); card.focus({ preventScroll: true }); });
    window.requestAnimationFrame(() => {
      if (!player.isConnected) return;
      player.classList.add('is-visible');
      if (!mobileInlinePlayer) player.scrollIntoView({ block: 'nearest' });
    });
  };

  const stopInlinePlayback = () => stopInlineYoutube?.();
  const closeInlineVideoFullscreen = () => {
    if (!exitInlineVideoFullscreen) return false;
    exitInlineVideoFullscreen();
    return true;
  };

  return { playYoutubeCard, stopInlinePlayback, closeInlineVideoFullscreen };
};
})();
