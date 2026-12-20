(() => {
'use strict';

window.TaktMediaViewerGestures = ({
  mediaViewer, mediaViewerStage, mediaViewerImage, mediaViewerVideo, mobileLayoutPreference, onVideoTransform,
  tr, closeMediaViewer, navigateMediaViewer, toggleViewerVideoPlayback, openViewerVideoFullscreen, showViewerVideoControls,
}) => {
  let viewerSuppressClick = false;
  let viewerClickMedia = null;
  let viewerScale = 1;
  let viewerTranslateX = 0;
  let viewerTranslateY = 0;
  let viewerGesture = null;
  let viewerLastTap = null;
  let viewerPointerType = '';
  const viewerPointers = new Map();

  const viewerMediaElement = () => mediaViewerVideo.hidden ? mediaViewerImage : mediaViewerVideo;
  const clampViewerScale = (value) => Math.max(1, Math.min(4, Number(value) || 1));
  let paintFrame = null;
  let paintedZoomed = null;
  const getStageRect = () => mediaViewerStage.getBoundingClientRect?.()
    || { left: 0, top: 0, width: 0, height: 0 };

  const paintTransform = () => {
    paintFrame = null;
    for (const media of [mediaViewerImage, mediaViewerVideo]) {
      media.style?.setProperty('--viewer-scale', String(viewerScale));
      media.style?.setProperty('--viewer-x', `${viewerTranslateX}px`);
      media.style?.setProperty('--viewer-y', `${viewerTranslateY}px`);
    }
    if (!mediaViewerVideo.hidden) onVideoTransform?.();
    const zoomed = viewerScale > 1.001;
    if (paintedZoomed === zoomed) return;
    paintedZoomed = zoomed;
    mediaViewerStage.classList.toggle('is-zoomed', zoomed);
    mediaViewerImage.setAttribute('aria-pressed', String(zoomed));
    mediaViewerImage.setAttribute('aria-label', zoomed ? tr('Уменьшить медиа', 'Zoom out') : tr('Увеличить медиа', 'Zoom in'));
  };
  const flushTransform = () => {
    if (paintFrame !== null) window.cancelAnimationFrame(paintFrame);
    paintTransform();
  };
  const applyViewerTransform = (scale, x, y, bounds, defer = false) => {
    viewerScale = clampViewerScale(scale);
    const maxX = viewerScale === 1 ? 0 : bounds.width * (viewerScale - 1) / 2;
    const maxY = viewerScale === 1 ? 0 : bounds.height * (viewerScale - 1) / 2;
    viewerTranslateX = Math.max(-maxX, Math.min(maxX, x));
    viewerTranslateY = Math.max(-maxY, Math.min(maxY, y));
    if (defer && window.requestAnimationFrame) {
      if (paintFrame === null) paintFrame = window.requestAnimationFrame(paintTransform);
    } else flushTransform();
  };
  const resetViewerTransform = () => {
    mediaViewerImage.getAnimations?.().forEach((animation) => animation.cancel());
    mediaViewerVideo.getAnimations?.().forEach((animation) => animation.cancel());
    paintedZoomed = null;
    viewerPointers.clear();
    viewerGesture = null;
    viewerLastTap = null;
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
    const rect = getStageRect();
    const pointX = Number.isFinite(event?.clientX) ? event.clientX : rect.left + rect.width / 2;
    const pointY = Number.isFinite(event?.clientY) ? event.clientY : rect.top + rect.height / 2;
    applyViewerTransform(2, rect.left + rect.width / 2 - pointX, rect.top + rect.height / 2 - pointY, rect);
  };
  // Letterboxing is inside the element. Both hit testing and the control
  // panel use the same painted rectangle, including zoom, pan and fill.
  const viewerMediaBounds = media => {
    const width = media.naturalWidth || media.videoWidth;
    const height = media.naturalHeight || media.videoHeight;
    const rect = media.getBoundingClientRect();
    if (!width || !height || !rect.width || !rect.height) return null;
    const fill = media === mediaViewerVideo && mediaViewer.dataset?.videoFill === 'true';
    const scale = Math.min(rect.width / width, rect.height / height);
    const w = fill ? rect.width : width * scale;
    const h = fill ? rect.height : height * scale;
    const left = rect.left + (rect.width - w) / 2;
    const top = rect.top + (rect.height - h) / 2;
    return { left, top, right: left + w, bottom: top + h };
  };
  const viewerPointHitsMedia = (event, media) => {
    if (event.type === 'click' && event.detail === 0) return true; // Keyboard activation has no pointer position.
    const rect = viewerMediaBounds(media);
    return !!rect && event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
  };
  const viewerControlTarget = (target) => target.closest?.('.media-viewer-actions, .media-viewer-nav, .media-viewer-video-controls, .media-viewer-video-play, .viewer-jump, .media-viewer-photo-retry, .media-viewer-video-retry, .media-viewer-video-notice, [data-toast], [data-download-status]');
  mediaViewer.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeMediaViewer();
  });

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
    if (mediaViewer.dataset?.videoFullscreen === 'true' && !mediaViewerVideo.hidden) showViewerVideoControls();
    else closeMediaViewer();
  });
  mediaViewerVideo.addEventListener('dblclick', (event) => {
    if (viewerPointerType === 'touch') { event.preventDefault(); return; }
    if (mediaViewer.open && viewerPointHitsMedia(event, mediaViewerVideo)) openViewerVideoFullscreen();
  });
  const onImageKey = (event) => {
    if (!['Enter', ' '].includes(event.key)) return;
    event.preventDefault(); toggleViewerZoom();
  };
  mediaViewerImage.addEventListener('keydown', onImageKey);
  // Keep a zoom or pointer gesture alive when its preview is replaced.
  const adoptViewerImage = (image) => {
    const previous = mediaViewerImage;
    const focused = document.activeElement === previous;
    for (const { name, value } of previous.attributes) {
      if (name !== 'src' && name !== 'data-image-load-token') image.setAttribute(name, value);
    }
    previous.onload = null;
    delete previous.dataset.imageLoadToken;
    previous.removeEventListener('keydown', onImageKey);
    image.addEventListener('keydown', onImageKey);
    if (viewerClickMedia === previous) viewerClickMedia = image;
    for (const pointer of viewerPointers.values()) if (pointer.media === previous) pointer.media = image;
    for (const animation of previous.getAnimations?.() || []) {
      if (animation.effect?.target === previous && animation.constructor.name === 'Animation') animation.effect.target = image;
    }
    mediaViewerImage = image;
    previous.replaceWith(image);
    if (focused) image.focus({ preventScroll: true });
    return image;
  };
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
      bounds: viewerScale > 1.001 && inStage ? getStageRect() : null,
    };
    viewerPointers.set(event.pointerId, pointer);
    mediaViewer.setPointerCapture?.(event.pointerId);
    if (viewerPointers.size >= 2) {
      const [first, second] = viewerPointers.values();
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const rect = getStageRect();
      viewerGesture = {
        pinching: true, bounds: rect,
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
      const [first, second] = viewerPointers.values();
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const scale = clampViewerScale(viewerGesture.scale * distance / viewerGesture.distance);
      const contentX = (viewerGesture.middle.x - viewerGesture.center.x - viewerGesture.x) / viewerGesture.scale;
      const contentY = (viewerGesture.middle.y - viewerGesture.center.y - viewerGesture.y) / viewerGesture.scale;
      applyViewerTransform(
        scale,
        middle.x - viewerGesture.center.x - contentX * scale,
        middle.y - viewerGesture.center.y - contentY * scale,
        viewerGesture.bounds, true,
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
        pointer.bounds || (pointer.bounds = getStageRect()), true,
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
    if (paintFrame !== null) flushTransform();
    if (!viewerPointers.size) mediaViewerStage.classList.remove('is-interacting');
    if (wasPinching) {
      viewerClickMedia = null;
      viewerSuppressClick = true;
      if (viewerPointers.size === 1) {
        const remaining = viewerPointers.values().next().value;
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
    if (paintFrame !== null) flushTransform();
    viewerPointers.delete(event.pointerId);
    viewerGesture = null;
    viewerSuppressClick = true;
    viewerClickMedia = null;
    mediaViewerStage.classList.remove('is-interacting');
  });


  return { resetViewerTransform, viewerPointHitsMedia, viewerMediaBounds, adoptViewerImage };
};
})();
