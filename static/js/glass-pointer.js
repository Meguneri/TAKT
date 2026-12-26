// The rail and chat list share a stationary pane. Only a message's light
// tracks the pointer, without changing its backdrop.
(() => {
  'use strict';
  const root = document.documentElement;
  const app = document.getElementById('messenger-app');
  const shell = app?.querySelector('.app-shell');
  const messageArea = shell?.querySelector('.message-area');
  if (!messageArea || !CSS.supports('(backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))')) return;
  const desktop = matchMedia('(min-width: 821px) and (hover: hover) and (pointer: fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  const sidebar = document.createElement('div');
  sidebar.className = 'glass-fog';
  sidebar.setAttribute('aria-hidden', 'true');

  const bubble = '.message-row:not(.is-hero-sticker, .is-single-emoji, .is-failed) .message-bubble';
  let listeners, active, pending, frame = 0, scrollingUntil = 0, wake = 0;

  function reset() {
    clearTimeout(wake);
    wake = 0;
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
    const next = target.closest(bubble);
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
    if (frame || wake) return;
    // Keep the final intentional hover during scroll cooldown. Another
    // scroll or a pointer exit cancels it before any layout is read.
    const wait = scrollingUntil - performance.now();
    if (wait > 0) wake = setTimeout(() => { wake = 0; frame = requestAnimationFrame(paint); }, wait);
    else frame = requestAnimationFrame(paint);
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
    messageArea.addEventListener('pointermove', track, options);
    messageArea.addEventListener('pointerleave', reset, options);
    messageArea.addEventListener('pointercancel', reset, options);
    // Cancel a highlight moving away with its row, without reading any layout.
    messageArea.addEventListener('scroll', () => {
      scrollingUntil = performance.now() + 120;
      if (active || pending) reset();
    }, options);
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
