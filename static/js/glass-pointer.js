// The glass belongs to each surface. The two sidebar columns share one pane
// so moving between them never restarts the highlight.
(() => {
  'use strict';
  const root = document.documentElement;
  const app = document.getElementById('messenger-app');
  const shell = app?.querySelector('.app-shell');
  if (!shell || !CSS.supports('(backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))')) return;
  const desktop = matchMedia('(min-width: 821px) and (hover: hover) and (pointer: fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  const sidebar = document.createElement('div');
  sidebar.className = 'glass-fog';
  sidebar.setAttribute('aria-hidden', 'true');

  const surfaces = [
    '.nav-rail', '.list-panel', '.chat-header', '.composer', '.pinned-message-bar', '.pinterest-toolbar',
    '[data-theme-variant="aestryon"] .has-no-chat .empty-conversation', '.aestryon-source-empty',
    '.conversation-jump-bottom', '.message-quick-actions button',
    '.message-row:not(.is-hero-sticker, .is-single-emoji, .is-failed) .message-bubble',
    '.theme-picker', '.attachment-popover', '.header-menu', '.message-menu', '.profile-popover',
    '.chat-card-menu', '.media-picker', 'dialog[open] .dialog-shell',
  ].join(',');
  let listeners, active, pending, frame = 0;

  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    active?.removeAttribute('data-glass-active');
    active?.style.removeProperty('--glass-point');
    active = null;
  }

  function paint() {
    frame = 0;
    const {target, clientX, clientY} = pending;
    pending = null;
    // macOS places a transparent drag target over the top of both columns.
    const hit = target.matches?.('.mac-window-toolbar')
      ? document.elementsFromPoint(clientX, clientY).find(node => node !== target)
      : target;
    const pane = hit?.closest?.(surfaces);
    const next = pane?.matches('.nav-rail, .list-panel') ? sidebar : pane;
    if (active !== next) reset();
    if (!next?.isConnected) return;
    const box = next.getBoundingClientRect();
    if (!box.width || !box.height) return reset();
    const x = Math.round((clientX - box.left) * next.offsetWidth / box.width);
    const y = Math.round((clientY - box.top) * next.offsetHeight / box.height);
    next.style.setProperty('--glass-point', x + 'px ' + y + 'px');
    if (!active) next.setAttribute('data-glass-active', '');
    active = next;
  }

  function track(event) {
    // A click is not an exit. Hold the material still while selecting or dragging.
    if (event.pointerType === 'touch' || event.buttons) return;
    pending = event;
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function sync() {
    const enabled = root.dataset.nativePlatform !== 'android' && desktop.matches && !reduced.matches;
    if (enabled === Boolean(listeners)) return;
    root.classList.toggle('has-glass-fog', enabled);
    if (!enabled) {
      reset();
      listeners.abort();
      listeners = null;
      sidebar.remove();
      return;
    }
    shell.prepend(sidebar);
    listeners = new AbortController();
    const options = {signal: listeners.signal, passive: true};
    app.addEventListener('pointermove', track, options);
    app.addEventListener('pointerleave', reset, options);
    app.addEventListener('pointercancel', reset, options);
    // Cancel a highlight moving away with its row, without reading any layout.
    app.addEventListener('scroll', event => {
      if ((active && event.target.contains(active)) || (pending && event.target.contains(pending.target))) reset();
    }, {...options, capture: true});
    document.addEventListener('keydown', reset, options);
    document.addEventListener('visibilitychange', reset, options);
    window.addEventListener('blur', reset, options);
    window.addEventListener('resize', reset, options);
  }
  new MutationObserver(sync).observe(root, {attributes: true, attributeFilter: ['data-native-platform']});
  desktop.addEventListener('change', sync);
  reduced.addEventListener('change', sync);
  sync();
})();
