(() => {
'use strict';

// The range's native input handler owns playback. Preview decoding uses a
// separate, muted element and borrows the URL only while the strip is open.
window.TaktViewerScrub = ({ video, progress, strip }) => {
  const samples = strip?.querySelector('.viewer-samples');
  const preview = strip?.querySelector('.viewer-preview canvas');
  const label = strip?.querySelector('.viewer-preview span');
  if (!samples || !preview || !label) return { reset() {}, setPreviewSource() {} };

  let source = '', duration = 0, decoder = null, pending = null;
  let nextSample = 0, requested = 0, displayed = -1;
  let hoverTimer = 0, keyTimer = 0, dragging = false, failed = false;
  let previewSource = '', watchdog = 0, track = null, pointerFrame = 0, pointerX = 0;
  let sheet = null, loadingSheet = null, sheetUrl = '', displayedTile = -1;
  const release = () => {
    window.clearTimeout(watchdog);
    watchdog = 0;
    const old = decoder;
    decoder = pending = null;
    if (!old) return;
    old.pause();
    old.removeAttribute('src');
    old.load();
  };
  const hide = () => {
    strip.hidden = true;
    samples.hidden = false;
    dragging = failed = false;
    if (pointerFrame) window.cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    track = null;
    window.clearTimeout(hoverTimer);
    window.clearTimeout(keyTimer);
    hoverTimer = keyTimer = 0;
    release();
  };
  const reset = () => {
    hide();
    source = previewSource = sheetUrl = '';
    sheet = loadingSheet = null;
    displayedTile = -1;
    duration = nextSample = 0;
    displayed = -1;
    samples.replaceChildren();
    delete samples.dataset.painted;
    preview.getContext('2d')?.clearRect(0, 0, preview.width, preview.height);
    delete preview.dataset.ready;
    label.textContent = '';
    strip.style.removeProperty('--seek-position');
    strip.style.removeProperty('--preview-width');
  };
  const fallback = () => {
    // A previously prepared small rendition can expire between discovery
    // and hover. The selected video remains authoritative. Never prepare
    // another quality or change the playing element to get a thumbnail.
    if (decoder && previewSource && decoder.src === previewSource && previewSource !== source) {
      previewSource = '';
      release();
      start();
      return;
    }
    // A decoder can be unavailable even when the main video plays. Keep
    // the timestamp and native slider usable without showing stale frames.
    failed = true;
    release();
    if (sheet) { paintSheet(); return; }
    samples.hidden = !samples.dataset.painted;
    displayed = -1;
    delete preview.dataset.ready;
  };

  const watch = () => {
    const frame = decoder;
    window.clearTimeout(watchdog);
    watchdog = window.setTimeout(() => {
      if (decoder === frame && !strip.hidden) fallback();
    }, 4000);
  };
  const paint = (canvas, tile = -1) => {
    const w = tile < 0 ? decoder.videoWidth : sheet.naturalWidth / 4;
    const h = tile < 0 ? decoder.videoHeight : sheet.naturalHeight / 3;
    if (!w || !h) return false;
    if (canvas === preview) {
      const upright = h > w;
      const width = upright ? 160 : 256, height = upright ? 256 : 144;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width; canvas.height = height;
        if (upright) strip.style.setProperty('--preview-width', 'clamp(70px, 16vh, 92px)');
        else strip.style.removeProperty('--preview-width');
      }
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    // Crop the tiny thumbnails but keep the entire frame in the large preview.
    const fit = canvas === preview ? Math.min : Math.max;
    const scale = fit(canvas.width / w, canvas.height / h);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const x = (canvas.width - w * scale) / 2, y = (canvas.height - h * scale) / 2;
    if (tile < 0) ctx.drawImage(decoder, x, y, w * scale, h * scale);
    else ctx.drawImage(sheet, tile % 4 * w, Math.floor(tile / 4) * h, w, h, x, y, w * scale, h * scale);
    canvas.dataset.ready = 'true';
    return true;
  };
  // One small, private image, never a full video download. During a
  // sweep use the nearest of its 12 frames; refine only after settling.
  const paintSheet = () => {
    if (!sheet || strip.hidden || source !== video.currentSrc) return;
    const frames = samples.children;
    try {
      if (samples.dataset.painted !== 'sheet') {
        for (let i = 0; i < frames.length; i++) {
          if (!paint(frames[i], Math.floor(12 * (i + .5) / frames.length))) return;
        }
        samples.hidden = false;
        samples.dataset.painted = 'sheet';
        nextSample = frames.length;
      }
      const tile = Math.min(11, Math.floor(12 * requested / duration));
      if (Math.abs(displayed - requested) > .025 && tile !== displayedTile && paint(preview, tile)) {
        displayedTile = tile;
        displayed = -1;
      }
    } catch { sheet = null; } // Local frame decoding remains available.
  };
  const setPreviewSource = (url, timeline) => {
    previewSource = url || '';
    if (!timeline || sheetUrl === timeline) return;
    sheetUrl = timeline;
    const image = loadingSheet = new Image();
    image.decoding = 'async';
    image.fetchPriority = 'low';
    image.onload = () => {
      if (loadingSheet !== image || !image.naturalWidth || image.naturalWidth % 4
        || !image.naturalHeight || image.naturalHeight % 3) return;
      sheet = image;
      paintSheet();
    };
    image.onerror = () => { if (loadingSheet === image) loadingSheet = null; };
    image.src = timeline;
  };
  // Keep only the newest pointer position. One seek at a time also bounds
  // range requests for large remote attachments and Android's native bridge.
  const advance = () => {
    if (!decoder || decoder.readyState < 1 || pending || strip.hidden) return;
    const frames = samples.children;
    if (Math.abs(displayed - requested) > .025) pending = { canvas: preview, time: requested };
    else if (nextSample < frames.length) {
      pending = { canvas: frames[nextSample], time: duration * (nextSample + .5) / frames.length };
    } else return;
    try {
      // The exact end of stream may have no decodable frame.
      const end = Math.min(duration, decoder.duration || duration);
      watch();
      decoder.currentTime = Math.min(pending.time, Math.max(0, end - .025));
    } catch { fallback(); }
  };
  const start = () => {
    hoverTimer = 0;
    if (strip.hidden || source !== video.currentSrc || failed) return;
    if (decoder || (Math.abs(displayed - requested) <= .025 && nextSample === samples.children.length)) return;
    const frame = decoder = document.createElement('video');
    frame.muted = frame.defaultMuted = frame.playsInline = true;
    // This element is never played. Metadata-only preload can leave a
    // detached WebView decoder waiting for a play gesture indefinitely.
    frame.preload = 'auto';
    if (video.crossOrigin != null) frame.crossOrigin = video.crossOrigin;
    const finish = () => {
      if (frame !== decoder || !pending || frame.seeking || frame.readyState < 2) return;
      if (source !== video.currentSrc) { reset(); return; }
      const { canvas, time } = pending;
      window.clearTimeout(watchdog);
      try {
        if (canvas === preview) {
          if (!sheet || Math.abs(time - requested) <= .025) {
            if (!paint(canvas)) return fallback();
            displayed = time;
            displayedTile = -1;
          }
        } else if (samples.dataset.painted !== 'sheet') {
          if (!paint(canvas)) return fallback();
          nextSample++;
          // The requested frame is already visible above the timeline.
          // Reveal the strip together so it never looks half empty.
          if (nextSample === samples.children.length) samples.dataset.painted = 'true';
        }
      } catch { return fallback(); }
      pending = null;
      if (!hoverTimer) advance();
    };
    frame.addEventListener('loadedmetadata', () => { if (frame === decoder) advance(); });
    // seeked can precede HAVE_CURRENT_DATA. Some WebViews report only
    // canplay when the image is finally drawable.
    for (const name of ['seeked', 'loadeddata', 'canplay']) frame.addEventListener(name, finish);
    frame.addEventListener('error', () => { if (frame === decoder) fallback(); });
    watch();
    frame.src = previewSource || source;
    frame.load();
  };
  const show = (ratio, hover = false) => {
    if (progress.disabled || !video.currentSrc || !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(ratio)) {
      hide(); return;
    }
    if (source && (source !== video.currentSrc || duration !== video.duration)) reset();
    if (!source) {
      source = video.currentSrc;
      duration = video.duration;
      const count = Math.max(5, Math.min(16, Math.round(trackBounds().width / 40)));
      samples.replaceChildren(...Array.from({ length: count }, () => {
        const canvas = document.createElement('canvas');
        canvas.width = 96; canvas.height = 54;
        return canvas;
      }));
    }
    const position = Math.min(1, Math.max(0, ratio));
    requested = position * duration;
    if (strip.hidden && requested !== displayed) {
      displayed = displayedTile = -1;
      delete preview.dataset.ready;
    }
    strip.style.setProperty('--seek-position', position * 100 + '%');
    const timestamp = Math.floor(requested / 60) + ':' + String(Math.floor(requested % 60)).padStart(2, '0');
    if (label.textContent !== timestamp) label.textContent = timestamp;
    strip.hidden = false;
    if (sheet) {
      paintSheet();
      window.clearTimeout(hoverTimer);
      if (!failed) hoverTimer = window.setTimeout(() => {
        hoverTimer = 0;
        if (decoder) advance();
        else start();
      }, 85);
    } else if (decoder) advance();
    else if (!failed) {
      if (!hover) { window.clearTimeout(hoverTimer); start(); }
      else if (!hoverTimer) hoverTimer = window.setTimeout(start, 60);
    }
  };
  // Reading the slider bounds after every CSS write forces layout. Its
  // position is stable for a hover, including as the clock advances.
  const trackBounds = () => track || (track = progress.getBoundingClientRect());
  const invalidate = () => { track = null; };
  window.addEventListener?.('resize', invalidate, { passive: true });
  if (window.ResizeObserver) new window.ResizeObserver(invalidate).observe(progress);
  const point = (x, hover) => {
    const { left, width } = trackBounds();
    window.clearTimeout(keyTimer);
    show((x - left) / width, hover);
  };
  const range = () => {
    show((Number(progress.value) - Number(progress.min)) / (Number(progress.max) - Number(progress.min)));
    window.clearTimeout(keyTimer);
    if (!dragging && !strip.hidden) keyTimer = window.setTimeout(hide, 900);
  };
  progress.addEventListener('pointerdown', event => {
    if (event.isPrimary === false || event.button > 0) return;
    point(event.clientX, false);
    dragging = !strip.hidden;
  });
  const move = event => {
    if (event.isPrimary === false || dragging || event.pointerType !== 'mouse') return;
    pointerX = event.clientX;
    if (strip.hidden || !window.requestAnimationFrame) point(pointerX, true);
    else if (!pointerFrame) pointerFrame = window.requestAnimationFrame(() => {
      pointerFrame = 0;
      if (!dragging && !strip.hidden) point(pointerX, true);
    });
  };
  progress.addEventListener('pointerenter', move);
  progress.addEventListener('pointermove', move);
  progress.addEventListener('pointerleave', () => { if (!dragging) hide(); });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) progress.addEventListener(name, hide);
  progress.addEventListener('input', range);
  progress.addEventListener('keydown', event => {
    if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) range();
  });
  return { reset, setPreviewSource };
};
})();
