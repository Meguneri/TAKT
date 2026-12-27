/* Video source lifecycle and media viewer controls. */
(() => {
'use strict';
window.TaktVideoPlayback = ({ requestJson, tr, make, waitForClientOperation }) => {
  const formatPlaybackTime = (seconds) => {
    const value = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  };

  const createViewerVideoControls = ({ viewer, stage, video, panel, progress, speed, centerButton, jumpButtons = [], volume }) => {
    const time = panel.querySelector('[data-viewer-video-time]');
    const total = panel.querySelector('[data-viewer-duration]');
    const centerIcon = centerButton.querySelector('[data-viewer-center-play-icon]');
    const playIcon = panel.querySelector('[data-viewer-play-icon]');
    const volumeIcon = panel.querySelector('[data-viewer-volume-icon]');
    const playButton = panel.querySelector('[data-action="viewer-toggle-play"]');
    const muteButton = panel.querySelector('[data-action="viewer-toggle-mute"]');
    const desktopPointer = window.matchMedia('(pointer: fine)');
    const focusSelector = window.CSS?.supports?.('selector(:focus-visible)') ? ':focus-visible' : ':focus';
    let autohideTimer = 0;
    const stopAutohide = () => window.clearTimeout(autohideTimer);

    let dragging = false, target = null;
    const syncTimeline = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const currentTime = target ?? (Number.isFinite(video.currentTime) ? video.currentTime : 0);
      if (!dragging) progress.value = duration > 0 ? String(Math.round(currentTime / duration * 1000)) : '0';
      progress.disabled = !(duration > 0);
      progress.style.setProperty('--video-progress', `${duration > 0 ? currentTime / duration * 100 : 0}%`);
      const currentLabel = formatPlaybackTime(currentTime);
      const totalLabel = formatPlaybackTime(duration);
      if (time.textContent !== currentLabel || total.textContent !== totalLabel) {
        progress.setAttribute('aria-valuetext', `${currentLabel} / ${totalLabel}`);
        if (time.textContent !== currentLabel) time.textContent = currentLabel;
        if (total.textContent !== totalLabel) total.textContent = totalLabel;
      }
    };
    const syncBuffer = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const ranges = video.buffered;
      let buffered = 0;
      for (let index = 0; index < ranges.length; index++) {
        if (ranges.start(index) <= video.currentTime + .25) buffered = Math.max(buffered, ranges.end(index));
      }
      progress.style.setProperty('--video-buffered', `${duration > 0 ? Math.min(100, buffered / duration * 100) : 0}%`);
    };
    // A drag can emit hundreds of input events. Move the handle and its
    // clock immediately but ask the playing decoder for just the final seek.
    const finishSeek = commit => {
      if (!dragging) return;
      const seconds = target;
      dragging = false;
      target = null;
      if (commit && seconds !== null && Number.isFinite(video.duration)) video.currentTime = Math.min(seconds, video.duration);
      syncTimeline();
    };
    const cancelSeek = () => finishSeek(false);
    const bindTimeline = () => {
      progress.addEventListener('pointerdown', event => {
        if (event.isPrimary !== false && !(event.button > 0) && !progress.disabled) dragging = true;
      });
      progress.addEventListener('input', () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return;
        const seconds = Number(progress.value) / 1000 * video.duration;
        if (dragging) target = seconds;
        else video.currentTime = seconds; // keyboard and assistive input
        syncTimeline();
      });
      for (const event of ['pointerup', 'change', 'lostpointercapture']) {
        progress.addEventListener(event, () => finishSeek(true));
      }
      progress.addEventListener('pointercancel', cancelSeek);
      progress.addEventListener('blur', cancelSeek);
    };
    const sync = () => {
      if (video.hidden) return;
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      syncTimeline();
      syncBuffer();
      const paused = video.paused;
      const muted = video.muted || video.volume === 0;
      if (volume) {
        volume.value = muted ? '0' : String(Math.round(video.volume * 100));
        volume.style.setProperty('--video-progress', volume.value + '%');
      }
      const playbackIcon = paused ? '#icon-play' : '#icon-pause';
      const playbackLabel = paused ? tr('Воспроизвести', 'Play') : tr('Пауза', 'Pause');
      playIcon.setAttribute('href', playbackIcon);
      centerIcon.setAttribute('href', playbackIcon);
      centerButton.classList.toggle('shows-play', paused);
      volumeIcon.setAttribute('href', muted ? '#icon-volume-off' : '#icon-volume');
      speed.value = String(video.playbackRate);
      const hideDesktopPlay = !paused && desktopPointer.matches;
      // paused is also true while the first frame or a new rendition is pending.
      const hideCenter = stage.classList.contains('is-loading') || stage.classList.contains('has-error') || hideDesktopPlay;
      const movePlayFocus = hideCenter && centerButton.matches(focusSelector);
      centerButton.hidden = hideCenter;
      for (const button of jumpButtons) {
        button.hidden = centerButton.hidden || !duration;
      }
      playButton.setAttribute('aria-label', playbackLabel);
      muteButton.setAttribute('aria-label', muted ? tr('Включить звук', 'Unmute') : tr('Выключить звук', 'Mute'));
      centerButton.setAttribute('aria-label', playbackLabel);
      if (movePlayFocus) playButton.focus({ preventScroll: true });
    };

    const show = (persistent = false) => {
      stopAutohide();
      viewer.classList.remove('video-controls-hidden');
      const fullscreen = viewer.dataset?.videoFullscreen === 'true';
      if (persistent || dragging || video.paused || !viewer.open || (!fullscreen && stage.classList.contains('is-loading'))
        || panel.querySelector(focusSelector) || panel.dataset.selecting) return;
      autohideTimer = window.setTimeout(() => {
        if (viewer.open && !video.paused && !dragging && !panel.querySelector(focusSelector)
          && !panel.dataset.selecting) viewer.classList.add('video-controls-hidden');
      }, fullscreen ? 1700 : 2200);
    };

    return { sync, show, stopAutohide, bindTimeline, cancelSeek, syncTimeline, syncBuffer };
  };

  const waitForVideoPlayback = async (source, signal, onPreparing) => {
    const url = new URL(source, location.href);
    if (!['1', 'compat', 'full'].includes(url.searchParams.get('playback'))) return;
    url.searchParams.set('playback_status', '1');
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const request = new AbortController();
      const cancel = () => request.abort();
      signal.addEventListener('abort', cancel, { once: true });
      let state;
      try {
        state = await waitForClientOperation(requestJson(url.href, { signal: request.signal }), 10000, cancel);
      } finally { signal.removeEventListener('abort', cancel); }
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (state.state === 'ready') return;
      if (!['preparing', 'queued'].includes(state.state)) {
        throw new Error(tr('Не удалось подготовить выбранное качество. Повторите позже или выберите другое разрешение.',
          'This quality could not be prepared. Try again later or choose another resolution.'));
      }
      onPreparing?.();
      // Keep the legacy interval on older servers and when the queue is full.
      const advertised = Number(state.retry_after_ms) || Number(state.retry_after) * 1000 || 3000;
      const delay = Math.max(advertised, Math.min(3000, 250 * 2 ** attempt));
      await new Promise((resolve, reject) => {
        const cancel = () => { window.clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); };
        const timer = window.setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, delay);
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
      });
    }
    throw new Error(tr('Подготовка занимает больше времени. Повторите позже или выберите другое разрешение.',
      'Preparation is taking longer. Retry later or choose another resolution.'));
  };

  const loadVideoQualities = async (item, signal) => {
    const original = item.originalUrl || item.url;
    if (!/\/api\/attachments\/\d+(?:\?|$)/.test(original)) return null;
    const url = new URL(original, location.href);
    url.searchParams.delete('playback'); url.searchParams.set('playback_options', '1');
    const data = await requestJson(url.href, { signal });
    return Array.isArray(data.qualities) ? data.qualities : null;
  };

  const viewerVideoQualities = (item) => {
    const original = item.originalUrl || item.url;
    const qualities = [{ id: 'original', url: original, label: item.height > 0 ? `${item.height}p` : tr('Авто', 'Auto') }];
    if (/\/api\/attachments\/\d+(?:\?|$)/.test(original)) {
      if (item.preferCompatibleSource) {
        const url = new URL(original, location.href);
        url.searchParams.set('playback', 'full'); url.searchParams.set('playback_ready', '1');
        qualities[0].url = url.href;
      }
      for (const [id, playback, label] of [['hd', '1', '720p'], ['low', 'compat', '480p']]) {
        const url = new URL(original, location.href);
        url.searchParams.set('playback', playback);
        url.searchParams.set('playback_ready', '1');
        qualities.push({ id, url: url.href, label });
      }
    }
    return qualities;
  };

  const syncVideoQualitySelect = (select, qualities, selected) => {
    // Keep existing options alive while Android's native select popup is open.
    const choices = qualities.filter(quality => !qualities.some(other => other.label === quality.label
      && other !== quality && (other.id === selected.id || (quality.id !== selected.id && qualities.indexOf(other) < qualities.indexOf(quality)))));
    if (select.options.length !== choices.length || choices.some((quality, index) => select.options[index]?.value !== quality.id)) {
      select.replaceChildren(...choices.map(quality => { const option = make('option', '', quality.label); option.value = quality.id; return option; }));
    }
    choices.forEach((quality, index) => { select.options[index].textContent = quality.label; select.options[index].title = quality.label; });
    if (select.value !== selected.id) select.value = selected.id;
    select.disabled = choices.length < 2;
  };

  // Each source attempt owns its callbacks. Late play/fetch failures cannot
  // downgrade a newer selection, and transport errors never diagnose hardware.
  const createViewerVideoPlayback = ({ item, video, prepare, isCurrent, onReady, onError, onQuality, onPreparing, onOptions, onBlocked, onWaiting, initialState, preferCompatibleSource = false, checkPrepared = waitForVideoPlayback, discoverQualities = loadVideoQualities }) => {
    let qualities = viewerVideoQualities({ ...item, preferCompatibleSource });
    let generation = 0, index = 0, disposed = false, ready = false, restoring = false;
    let automaticRecoveries = 0, hasPlaybackProgress = false;
    let preparationController, playbackTimer, detachEvents = () => {};
    let playCurrent = () => Promise.resolve();
    const playbackDocument = typeof document === 'undefined' ? null : document;
    const playbackHidden = () => Boolean(playbackDocument?.hidden);
    let resume = {
      time: Number.isFinite(initialState?.time) ? Math.max(0, initialState.time) : 0,
      paused: initialState?.paused === true,
      rate: Number.isFinite(initialState?.rate) && initialState.rate > 0 ? initialState.rate : video.playbackRate || 1,
    };
    if (typeof initialState?.muted === 'boolean') video.muted = initialState.muted;
    if (Number.isFinite(initialState?.volume)) video.volume = Math.max(0, Math.min(1, initialState.volume));
    const clearPlaybackTimer = () => { window.clearTimeout(playbackTimer); playbackTimer = null; };
    const capture = () => {
      if (ready && !restoring) resume = { time: video.currentTime || 0, paused: video.paused && !video.error, rate: video.playbackRate || 1 };
    };
    const select = async (id, fallback = false, force = false, automaticRecovery = false) => {
      const next = qualities.findIndex((quality) => quality.id === id);
      if (next < 0 || disposed) return;
      if (!force && !fallback && ready && next === index && !video.error) return;
      if (!force && !fallback) { automaticRecoveries = 0; hasPlaybackProgress = false; }
      preparationController?.abort();
      preparationController = new AbortController();
      const preparation = preparationController;
      capture(); ready = false; restoring = false; index = next;
      const selected = qualities[index];
      const attempt = ++generation;
      const current = () => !disposed && isCurrent() && attempt === generation;
      clearPlaybackTimer(); detachEvents();
      playCurrent = () => Promise.resolve();
      video.pause(); video.removeAttribute('src');
      onQuality(qualities, selected, fallback);
      let failed = false, blocked = false, visibilityResumePending = false, lastTime = resume.time;
      let metadataLoaded = false, restoreTime = null, settleTimer = null;
      const clearSettleTimer = () => { window.clearTimeout(settleTimer); settleTimer = null; };
      const pausedFrameRestored = () => current() && !failed && !ready && restoring && metadataLoaded
        && video.paused && (resume.paused || blocked) && !video.seeking && video.readyState >= 2
        && Math.abs(video.currentTime - restoreTime) < .1;
      const reveal = () => {
        if (!current() || failed || ready || video.seeking) return;
        if (restoring) {
          // Some WebViews deliver the requested paused frame and canplay but
          // omit seeked. Recheck after the normal events have had time to run.
          if (settleTimer == null && pausedFrameRestored()) {
            settleTimer = window.setTimeout(() => {
              settleTimer = null;
              if (!pausedFrameRestored()) return;
              restoring = false; onWaiting?.(false); reveal();
            }, 250);
          }
          return;
        }
        ready = true; onReady();
      };
      const fail = (error, mediaFailure = false) => {
        if (!current() || failed || error?.name === 'AbortError') return;
        if (error?.name === 'NotAllowedError') {
          blocked = true; onWaiting?.(false);
          if (video.readyState >= 1) { clearPlaybackTimer(); reveal(); }
          onBlocked?.(error);
          return;
        }
        failed = true;
        clearPlaybackTimer(); onWaiting?.(false);
        const decodeFailure = error?.name === 'NotSupportedError' || (mediaFailure && [3, 4].includes(video.error?.code));
        // Keep the user's playback intent for retry, then stop media that
        // might recover late behind the visible error surface.
        capture(); ready = false; video.pause();
        if (decodeFailure && index + 1 < qualities.length) {
          void select(qualities[index + 1].id, true);
        } else onError(error);
      };
      const watchPlayback = () => {
        // Repeated waiting/stalled events must not postpone this deadline.
        if (playbackTimer != null || playbackHidden() || video.ended || (ready && video.paused)) return;
        const watchedTimer = window.setTimeout(() => {
          if (playbackTimer !== watchedTimer) return;
          playbackTimer = null;
          if (!current() || failed || playbackHidden() || video.ended || ((ready || restoring) && video.paused)) return;
          // Some WebViews stop emitting progress events before reporting an
          // error. Check the clock as well, without treating a live decoder as
          // stalled merely because its timeupdate notification was delayed.
          if (!restoring && !video.seeking && video.currentTime > lastTime) {
            lastTime = video.currentTime; hasPlaybackProgress = true; capture(); watchPlayback(); return;
          }
          if (hasPlaybackProgress && !blocked && !resume.paused && automaticRecoveries < 2) {
            automaticRecoveries += 1;
            // Retry the same source and keep the playback intent captured
            // before select pauses/removes it. A slow link is not a codec error.
            void select(selected.id, false, true, true);
            return;
          }
          fail(new Error(tr('Видео долго не отвечает. Повторите загрузку или выберите другое качество.',
            'Video is taking too long. Retry loading or choose another quality.')));
        }, 20000);
        playbackTimer = watchedTimer;
      };
      try {
        await waitForClientOperation(checkPrepared(selected.url, preparation.signal, () => {
          if (current()) onPreparing?.();
        }), 135000, () => preparation.abort());
        if (!current()) return;
        const source = await waitForClientOperation(prepare(selected.url, preparation.signal), 30000, () => preparation.abort());
        if (!current()) return;
        if (!source) throw new Error(tr('Не удалось загрузить видео. Повторите загрузку.', 'Could not load video. Retry loading.'));
        const events = {
          onloadedmetadata: () => {
            if (!current() || failed) return;
            video.playbackRate = resume.rate;
            // The same element retains its live mute/volume values across src
            // changes, including user adjustments made while preparation waits.
            if (resume.time > 0) {
              const time = Number.isFinite(video.duration) ? Math.min(resume.time, Math.max(0, video.duration - .05)) : resume.time;
              restoreTime = time;
              restoring = Math.abs(video.currentTime - time) > .01;
              video.currentTime = time;
            }
            if (Number.isFinite(video.videoHeight) && video.videoHeight > 0) {
              const option = qualities.find(quality => quality.id === selected.id) || selected;
              option.height = video.videoHeight;
              option.label = `${video.videoHeight}p`;
              onOptions?.(qualities, option);
            }
            metadataLoaded = true;
            if (resume.paused || blocked) { clearPlaybackTimer(); reveal(); }
          },
          onloadeddata: () => { if (current()) { reveal(); if (resume.paused || blocked) clearPlaybackTimer(); } },
          oncanplay: reveal,
          onplaying: () => {
            if (!current() || failed) return;
            onWaiting?.(false); reveal(); watchPlayback();
          },
          ontimeupdate: () => {
            if (!current() || failed || video.currentTime === lastTime) return;
            // load() can report the reset to 0 before the new metadata
            // arrives. That reset is not playback progress or a new position.
            if (!metadataLoaded && !ready) return;
            if (!restoring && !video.seeking && !video.paused && video.currentTime > lastTime) hasPlaybackProgress = true;
            lastTime = video.currentTime;
            clearPlaybackTimer(); onWaiting?.(false); reveal();
            capture(); watchPlayback();
          },
          onpause: () => {
            if (!current()) return;
            if (restoring) resume.paused = true;
            else if (ready) { capture(); clearPlaybackTimer(); onWaiting?.(false); }
          },
          onended: () => { if (current() && !failed) { capture(); resume.paused = true; clearPlaybackTimer(); onWaiting?.(false); } },
          onseeking: () => { if (current() && !failed && !resume.paused) { onWaiting?.(true); watchPlayback(); } },
          onseeked: () => {
            if (!current() || failed) return;
            clearSettleTimer();
            restoring = false;
            if (resume.paused || blocked) { clearPlaybackTimer(); onWaiting?.(false); reveal(); }
            else void playCurrent();
          },
          onwaiting: () => {
            if (!current() || failed || video.paused) return;
            onWaiting?.(true); watchPlayback();
          },
          onstalled: () => {
            if (!current() || failed || video.paused) return;
            if (video.readyState < 3) onWaiting?.(true);
            watchPlayback();
          },
          onerror: () => fail(null, true),
        };
        for (const [name, handler] of Object.entries(events)) video[name] = handler;
        const visibilityChanged = () => {
          if (!current() || failed) return;
          if (playbackHidden()) clearPlaybackTimer();
          else if (visibilityResumePending && !resume.paused && !blocked && !video.ended) {
            visibilityResumePending = false;
            void playCurrent();
          }
          else if (!video.paused && !video.ended) watchPlayback();
        };
        playbackDocument?.addEventListener?.('visibilitychange', visibilityChanged);
        detachEvents = () => {
          clearSettleTimer();
          for (const [name, handler] of Object.entries(events)) if (video[name] === handler) video[name] = null;
          playbackDocument?.removeEventListener?.('visibilitychange', visibilityChanged);
        };
        // Opening a player is an explicit request to play. Metadata-only
        // preload can withhold loadeddata indefinitely in mobile WebViews.
        video.preload = 'auto';
        video.src = source; video.load();
        playCurrent = async () => {
          if (!current() || failed) return;
          if (playbackHidden()) {
            // Only an interrupted automatic recovery may carry a deferred
            // play intent across the background. User pause/ended/current()
            // guards still decide whether returning can resume this attempt.
            visibilityResumePending = automaticRecovery && !resume.paused && !blocked && !video.ended;
            return;
          }
          visibilityResumePending = false;
          blocked = false;
          resume.paused = false;
          watchPlayback();
          try {
            const started = video.play();
            // play() changes paused synchronously, before its promise resolves.
            // Arm now too: a ready paused source can skip the earlier guard,
            // then wait forever for playing/seeked after returning from hiding.
            watchPlayback();
            await started;
          } catch (error) { fail(error); }
        };
        watchPlayback();
        if (!resume.paused) void playCurrent();
      } catch (error) { fail(error); }
    };
    const discovery = new AbortController();
    void waitForClientOperation(discoverQualities(item, discovery.signal), 8000, () => discovery.abort()).then((available) => {
      if (disposed || !available?.some(quality => quality.id === 'original')) return;
      const selectedId = qualities[index]?.id;
      qualities = qualities.filter(quality => available.some(option => option.id === quality.id)).map(quality => {
        const option = available.find(candidate => candidate.id === quality.id);
        const height = quality.height || Number(option.height);
        const updated = { ...quality, height, ready: option.state === 'ready', label: height > 0 ? `${height}p` : quality.label };
        if (quality.id === 'original' && option.timeline === '4x3') {
          const url = new URL(item.originalUrl || item.url, location.href);
          url.searchParams.delete('playback');
          url.searchParams.delete('playback_ready');
          url.searchParams.set('preview', 'timeline');
          updated.timeline = url.href;
        }
        return updated;
      });
      index = qualities.findIndex(quality => quality.id === selectedId);
      if (index < 0) { index = 0; void select('original'); }
      else onOptions?.(qualities, qualities[index]);
    }).catch(() => { /* Older servers keep the established quality menu. */ });
    return { select, retry() {
      automaticRecoveries = 0;
      return select(qualities[index]?.id || 'original', false, true);
    }, setRate(value) {
      const rate = Number(value);
      if (disposed || !Number.isFinite(rate) || rate <= 0) return;
      video.playbackRate = rate;
      // Unlike mute/volume, media load may reset the rate. Record the explicit
      // choice even while preparation/restoration prevents capture().
      resume.rate = rate;
    }, play() {
      if (disposed) return Promise.resolve();
      // A play command can arrive while a replacement source is still being
      // prepared. Keep that latest intent even before playCurrent is attached.
      resume.paused = false;
      return playCurrent();
    }, pause() {
      // User intent must survive metadata loading and an outstanding seek.
      resume.paused = true; video.pause(); clearPlaybackTimer(); onWaiting?.(false);
    }, dispose() {
      disposed = true; generation += 1;
      clearPlaybackTimer(); detachEvents(); preparationController?.abort(); discovery.abort();
    } };
  };
  return { waitForVideoPlayback, loadVideoQualities, viewerVideoQualities, syncVideoQualitySelect, createViewerVideoPlayback, createViewerVideoControls };
};
})();
