(() => {
'use strict';

// The range's native input handler owns playback. Preview decoding uses a
// separate, muted element and borrows the URL only while the strip is open.
window.TaktViewerScrub = ({ video, progress, strip }) => {
  const samples = strip?.querySelector('.viewer-samples');
  const preview = strip?.querySelector('.viewer-preview canvas');
  const label = strip?.querySelector('.viewer-preview span');
  if (!samples || !preview || !label) return { reset() {} };

  let source = '', duration = 0, decoder = null, pending = null;
  let nextSample = 0, requested = 0, displayed = -1;
  let hoverTimer = 0, keyTimer = 0, dragging = false, failed = false;
  const release = () => {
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
    window.clearTimeout(hoverTimer);
    window.clearTimeout(keyTimer);
    hoverTimer = keyTimer = 0;
    release();
  };
  const reset = () => {
    hide();
    source = '';
    duration = nextSample = 0;
    displayed = -1;
    samples.replaceChildren();
    preview.getContext('2d')?.clearRect(0, 0, preview.width, preview.height);
    delete preview.dataset.ready;
    label.textContent = '';
    strip.style.removeProperty('--seek-position');
  };
  const fallback = () => {
    // A decoder can be unavailable even when the main video plays. Keep
    // the timestamp and native slider usable without showing stale frames.
    failed = true;
    samples.hidden = true;
    displayed = -1;
    delete preview.dataset.ready;
    release();
  };

  const paint = canvas => {
    const ctx = canvas.getContext('2d');
    const { videoWidth: w, videoHeight: h } = decoder;
    if (!ctx || !w || !h) return false;
    // Crop the tiny thumbnails but keep the entire frame in the large preview.
    const fit = canvas === preview ? Math.min : Math.max;
    const scale = fit(canvas.width / w, canvas.height / h);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(decoder, (canvas.width - w * scale) / 2, (canvas.height - h * scale) / 2, w * scale, h * scale);
    canvas.dataset.ready = 'true';
    return true;
  };
  // Keep only the newest pointer position. One seek at a time also bounds
  // range requests for large remote attachments and Android's native bridge.
  const advance = () => {
    if (!decoder || decoder.readyState < 1 || pending || strip.hidden) return;
    const frames = samples.children;
    if (displayed !== requested) pending = { canvas: preview, time: requested };
    else if (nextSample < frames.length) {
      pending = { canvas: frames[nextSample], time: duration * (nextSample + .5) / frames.length };
    } else return;
    try {
      // The exact end of stream may have no decodable frame.
      decoder.currentTime = Math.min(pending.time, Math.max(0, duration - .025));
    } catch { fallback(); }
  };
  const start = () => {
    hoverTimer = 0;
    if (strip.hidden || source !== video.currentSrc || failed) return;
    if (displayed === requested && nextSample === samples.children.length) return;
    const frame = decoder = document.createElement('video');
    frame.muted = frame.defaultMuted = frame.playsInline = true;
    frame.preload = 'metadata';
    if (video.crossOrigin != null) frame.crossOrigin = video.crossOrigin;
    const finish = () => {
      if (frame !== decoder || !pending || frame.seeking || frame.readyState < 2) return;
      if (source !== video.currentSrc) { reset(); return; }
      const { canvas, time } = pending;
      try {
        if (!paint(canvas)) return fallback();
        if (canvas === preview) displayed = time;
        else nextSample++;
      } catch { return fallback(); }
      pending = null;
      advance();
    };
    frame.addEventListener('loadedmetadata', () => { if (frame === decoder) advance(); });
    frame.addEventListener('seeked', finish);
    frame.addEventListener('loadeddata', finish);
    frame.addEventListener('error', () => { if (frame === decoder) fallback(); });
    frame.src = source;
  };
  const show = (ratio, hover = false) => {
    if (progress.disabled || !video.currentSrc || !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(ratio)) {
      hide(); return;
    }
    if (source && (source !== video.currentSrc || duration !== video.duration)) reset();
    if (!source) {
      source = video.currentSrc;
      duration = video.duration;
      const count = Math.max(5, Math.min(16, Math.round(progress.getBoundingClientRect().width / 40)));
      samples.replaceChildren(...Array.from({ length: count }, () => {
        const canvas = document.createElement('canvas');
        canvas.width = 96; canvas.height = 54;
        return canvas;
      }));
    }
    const position = Math.min(1, Math.max(0, ratio));
    requested = position * duration;
    if (strip.hidden && requested !== displayed) {
      displayed = -1;
      delete preview.dataset.ready;
    }
    strip.style.setProperty('--seek-position', position * 100 + '%');
    label.textContent = Math.floor(requested / 60) + ':' + String(Math.floor(requested % 60)).padStart(2, '0');
    strip.hidden = false;
    if (decoder) advance();
    else if (!failed) {
      if (!hover) { window.clearTimeout(hoverTimer); start(); }
      else if (!hoverTimer) hoverTimer = window.setTimeout(start, 90);
    }
  };
  const point = (event, hover) => {
    const { left, width } = progress.getBoundingClientRect();
    window.clearTimeout(keyTimer);
    show((event.clientX - left) / width, hover);
  };
  const range = () => {
    show((Number(progress.value) - Number(progress.min)) / (Number(progress.max) - Number(progress.min)));
    window.clearTimeout(keyTimer);
    if (!dragging && !strip.hidden) keyTimer = window.setTimeout(hide, 900);
  };
  progress.addEventListener('pointerdown', event => {
    if (event.isPrimary === false || event.button > 0) return;
    point(event, false);
    dragging = !strip.hidden;
  });
  const move = event => {
    if (event.isPrimary !== false && (dragging || event.pointerType === 'mouse')) point(event, !dragging);
  };
  progress.addEventListener('pointerenter', move);
  progress.addEventListener('pointermove', move);
  progress.addEventListener('pointerleave', () => { if (!dragging) hide(); });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) progress.addEventListener(name, hide);
  progress.addEventListener('input', range);
  progress.addEventListener('keydown', event => {
    if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) range();
  });
  return { reset };
};
})();
