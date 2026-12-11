// The artwork is the optical surface. Panels only contribute their silhouettes,
// so a lens crossing a seam keeps the same focus, scale and cursor coordinates.
(() => {
  'use strict';
  const root = document.documentElement;
  const app = document.getElementById('messenger-app');
  const wall = app?.querySelector('[data-aestryon-wallpaper]');
  if (!wall || !CSS.supports('clip-path', 'path("M0 0H1V1Z")')) return;

  const desktop = matchMedia('(min-width: 821px) and (hover: hover) and (pointer: fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  const shell = app.querySelector('.app-shell');
  const timeline = shell.querySelector('.message-area');
  // A rail or list covers every child, including feed cards and the blank area below them.
  const surfaces = [
    '.nav-rail', '.list-panel', '.chat-header', '.composer', '.pinned-message-bar', '.pinterest-toolbar',
    '.has-no-chat .empty-conversation', '.aestryon-source-empty', '.conversation-jump-bottom',
    '.message-row:not(.is-hero-sticker, .is-single-emoji, .is-failed) .message-bubble',
    '.message-row:is(:hover, :focus-within, .has-open-menu) .message-quick-actions button',
    '.theme-picker', '.attachment-popover',
    '.header-menu', '.message-menu', '.profile-popover', '.chat-card-menu', '.media-picker', 'dialog[open] .dialog-shell',
  ].join(',');
  let listeners, geometryFrame = 0, pointerFrame = 0, origin, point;
  let scale = 1, watched = new Set();

  function outline(element, boundary) {
    const box = element.getBoundingClientRect();
    const left = Math.max(box.left, boundary.left), right = Math.min(box.right, boundary.right);
    const top = Math.max(box.top, boundary.top), bottom = Math.min(box.bottom, boundary.bottom);
    if (left >= right || top >= bottom) return '';
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || style.opacity === '0') return '';
    const x = n => Math.round((n - origin.left) * scale * 10) / 10;
    const y = n => Math.round((n - origin.top) * scale * 10) / 10;
    const l = x(left), r = x(right), t = y(top), b = y(bottom);
    const limit = Math.min(r - l, b - t) / 2;
    const radius = (property, intact) => intact ? Math.min(parseFloat(style[property]) || 0, limit) : 0;
    const tl = radius('borderTopLeftRadius', left === box.left && top === box.top);
    const tr = radius('borderTopRightRadius', right === box.right && top === box.top);
    const br = radius('borderBottomRightRadius', right === box.right && bottom === box.bottom);
    const bl = radius('borderBottomLeftRadius', left === box.left && bottom === box.bottom);
    return `M${l + tl} ${t}H${r - tr}Q${r} ${t} ${r} ${t + tr}V${b - br}Q${r} ${b} ${r - br} ${b}H${l + bl}Q${l} ${b} ${l} ${b - bl}V${t + tl}Q${l} ${t} ${l + tl} ${t}Z`;
  }

  function measure() {
    geometryFrame = 0;
    origin = wall.getBoundingClientRect();
    if (!origin.width) return;
    scale = wall.clientWidth / origin.width;
    const bounds = shell.getBoundingClientRect(), scroll = timeline.getBoundingClientRect();
    const next = new Set([wall, shell, timeline]);
    let path = '';
    for (const element of app.querySelectorAll(surfaces)) {
      const shape = outline(element, timeline.contains(element) ? scroll : bounds);
      if (shape) { path += shape; next.add(element); }
    }
    for (const element of watched) if (!next.has(element)) sizes.unobserve(element);
    for (const element of next) if (!watched.has(element)) sizes.observe(element);
    watched = next;
    wall.style.setProperty('--lens-surfaces', path ? `path("${path}")` : 'inset(50%)');
    // Keep browser window corners crisp when the application is inset from the viewport.
    const inset = [bounds.top - origin.top, origin.right - bounds.right, origin.bottom - bounds.bottom, bounds.left - origin.left];
    wall.style.setProperty('--lens-window', `inset(${inset.map(n => n * scale + 'px').join(' ')} round ${getComputedStyle(shell).borderTopLeftRadius})`);
    if (point) paintPointer();
  }

  function scheduleGeometry() {
    if (!geometryFrame) geometryFrame = requestAnimationFrame(measure);
  }
  const sizes = new ResizeObserver(scheduleGeometry);
  const structure = new MutationObserver(records => {
    if (records.some(record => !wall.contains(record.target))) scheduleGeometry();
  });

  function paintPointer() {
    pointerFrame = 0;
    if (!point || !origin) return;
    wall.style.setProperty('--lens-x', (point.clientX - origin.left) * scale + 'px');
    wall.style.setProperty('--lens-y', (point.clientY - origin.top) * scale + 'px');
    wall.classList.add('is-lens-active');
  }
  function leave() {
    point = null;
    cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    wall.classList.remove('is-lens-active');
  }
  function track(event) {
    if (event.pointerType === 'touch' || event.buttons) { leave(); return; }
    point = event;
    if (!pointerFrame) pointerFrame = requestAnimationFrame(paintPointer);
  }

  function sync() {
    const enabled = root.dataset.themeVariant === 'aestryon' && desktop.matches && !reduced.matches && !document.hidden;
    if (enabled === Boolean(listeners)) return;
    root.classList.toggle('has-aestryon-lens', enabled);
    if (!enabled) {
      listeners.abort(); listeners = null;
      structure.disconnect(); sizes.disconnect(); watched.clear();
      cancelAnimationFrame(geometryFrame); geometryFrame = 0; origin = null;
      leave();
      return;
    }
    listeners = new AbortController();
    const options = {signal: listeners.signal, passive: true};
    for (const type of ['pointermove', 'pointerover', 'pointerup']) document.addEventListener(type, track, options);
    for (const type of ['pointerdown', 'pointercancel', 'keydown']) document.addEventListener(type, leave, options);
    document.addEventListener('pointerout', event => { if (!event.relatedTarget) leave(); }, options);
    window.addEventListener('blur', leave, options);
    window.addEventListener('resize', scheduleGeometry, options);
    for (const type of ['scroll', 'load', 'transitionend', 'animationend']) {
      app.addEventListener(type, scheduleGeometry, {...options, capture: true});
    }
    structure.observe(app, {subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'open']});
    scheduleGeometry();
  }
  new MutationObserver(sync).observe(root, {attributes: true, attributeFilter: ['data-theme-variant']});
  desktop.addEventListener('change', sync);
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
})();
