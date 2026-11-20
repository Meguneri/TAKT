(() => {
'use strict';

window.TaktViewerFullscreen = ({
  mediaViewer, mediaViewerVideo, packagedAndroid, tr, showToast, playMotion, motionValue, showViewerVideoControls, syncViewerFullscreen,
}) => {
  let videoOrientationGeneration = 0, videoOrientationOwned = false;
  const setVideoFullscreenOrientation = async (video, expanded) => {
    const generation = ++videoOrientationGeneration;
    const landscape = Number(video?.videoWidth) > Number(video?.videoHeight);
    if (packagedAndroid && window.TaktVideoLayout?.setFullscreen) {
      window.TaktVideoLayout.setFullscreen(expanded, landscape);
      return;
    }
    if (!expanded || !landscape) {
      if (videoOrientationOwned) window.screen?.orientation?.unlock?.();
      videoOrientationOwned = false;
      return;
    }
    if (!window.matchMedia('(pointer: coarse)').matches || !window.screen?.orientation?.lock) return;
    try {
      await window.screen.orientation.lock('landscape');
      if (generation !== videoOrientationGeneration) { if (!videoOrientationOwned) window.screen.orientation.unlock(); return; }
      videoOrientationOwned = true;
    } catch { /* Browser/device policy may forbid orientation locking. */ }
  };
  let viewerFullscreenTransition = null;
  const openViewerVideoFullscreen = async () => {
    if (!mediaViewer.open || mediaViewer.dataset.closing === 'true' || viewerFullscreenTransition) return;
    const fullscreen = document.fullscreenElement || document.webkitFullscreenElement;
    const shell = mediaViewer.querySelector('.media-viewer-shell');
    const leaving = fullscreen === shell || mediaViewer.dataset.videoFullscreen === 'true';
    const transition = {cancelled:false};
    viewerFullscreenTransition = transition;
    mediaViewer.dataset.fullscreenTransition = leaving ? 'leaving' : 'entering';
    try {
      if (leaving) {
        delete mediaViewer.dataset.videoFullscreen;
        void setVideoFullscreenOrientation(mediaViewerVideo, false);
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
      } else {
        mediaViewer.dataset.videoFullscreen = 'true';
        // Request the complete player: video-only fullscreen loses our quality menu.
        const request = shell.requestFullscreen || shell.webkitRequestFullscreen;
        if (request) await Promise.resolve(request.call(shell)).catch(() => {
          if (mediaViewer.open && !transition.cancelled) showToast(tr('Видео уже развёрнуто в приложении', 'Video already fills the app'));
        });
        else showToast(tr('Видео уже развёрнуто в приложении', 'Video already fills the app'));
        // A late platform request must not reopen a viewer already closed by Esc.
        if (!mediaViewer.open || mediaViewer.dataset.closing === 'true' || transition.cancelled) {
          if ((document.fullscreenElement || document.webkitFullscreenElement) === shell) {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
          }
          return;
        }
        void setVideoFullscreenOrientation(mediaViewerVideo, true);
        if (mediaViewer.dataset.inlineVideoExpanded === 'true') playMotion(shell, [
          {opacity:.7}, {opacity:1},
        ], {duration:motionValue('--motion-fast',160),easing:'ease-out'});
      }
      showViewerVideoControls();
      syncViewerFullscreen();
    } finally {
      if (viewerFullscreenTransition === transition) {
        viewerFullscreenTransition = null;
        delete mediaViewer.dataset.fullscreenTransition;
      }
    }
  };

  const cancelViewerFullscreenTransition = () => {
    if (viewerFullscreenTransition) viewerFullscreenTransition.cancelled = true;
  };

  return { setVideoFullscreenOrientation, openViewerVideoFullscreen, cancelViewerFullscreenTransition };
};
})();
