// A single sheet of condensation sits between the live wallpaper and the UI.
// Surface outlines clip the sheet, so a stroke continues across panel seams.
(() => {
  'use strict';
  const root = document.documentElement;
  const app = document.getElementById('messenger-app');
  if (!app || !CSS.supports('(mask-composite: intersect) or (-webkit-mask-composite: source-in)')
    || !CSS.supports('(backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))')) return;
  const wall = document.createElement('div');
  wall.className = 'glass-fog';
  wall.setAttribute('aria-hidden', 'true');
  const mask = document.createElement('canvas');
  const bitmap = mask.getContext('2d');
  if (!bitmap) return;
  let liveMask;

  const desktop = matchMedia('(min-width: 821px) and (hover: hover) and (pointer: fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  const shell = app.querySelector('.app-shell');
  const timeline = shell.querySelector('.message-area');
  const jumpButton = shell.querySelector('.conversation-jump-bottom');
  // A rail or list covers every child, including feed cards and the blank area below them.
  const surfaces = [
    '.nav-rail', '.list-panel', '.chat-header', '.composer', '.pinned-message-bar', '.pinterest-toolbar',
    '[data-theme-variant="aestryon"] .has-no-chat .empty-conversation', '.aestryon-source-empty', '.conversation-jump-bottom',
    '.message-row:not(.is-hero-sticker):not(.is-single-emoji):not(.is-failed) .message-bubble',
    ...[':hover', ':focus-within', '.has-open-menu'].map(state => '.message-row' + state + ' .message-quick-actions button'),
    '.theme-picker', '.attachment-popover',
    '.header-menu', '.message-menu', '.profile-popover', '.chat-card-menu', '.media-picker', 'dialog[open] .dialog-shell',
  ].join(',');
  let listeners, geometryFrame = 0, origin;
  let scale = 1, watched = new Set();
  const regions = [];

  function outline(element, boundary) {
    const box = element.getBoundingClientRect();
    const left = Math.max(box.left, boundary.left), right = Math.min(box.right, boundary.right);
    const top = Math.max(box.top, boundary.top), bottom = Math.min(box.bottom, boundary.bottom);
    if (left >= right || top >= bottom) return '';
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || style.opacity === '0') return '';
    regions.push({left, top, right, bottom});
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
    regions.length = 0;
    const previous = origin;
    // Match the inset browser shell as well as native edge-to-edge windows.
    Object.assign(wall.style, {
      left: shell.offsetLeft + 'px', top: shell.offsetTop + 'px',
      width: shell.offsetWidth + 'px', height: shell.offsetHeight + 'px',
      borderRadius: getComputedStyle(shell).borderRadius,
    });
    origin = wall.getBoundingClientRect();
    if (!origin.width || !origin.height) { clear(); return; }
    scale = wall.clientWidth / origin.width;
    if (!previous || previous.width !== origin.width || previous.height !== origin.height) resizeMask();
    const bounds = shell.getBoundingClientRect(), scroll = timeline.getBoundingClientRect();
    const next = new Set([shell, timeline]);
    let path = '';
    for (const element of app.querySelectorAll(surfaces)) {
      const shape = outline(element, timeline.contains(element) ? scroll : bounds);
      if (!shape) continue;
      path += shape;
      // The viewport toggles the jump button inside its own ResizeObserver.
      // Its visibility already triggers our mutation observer on the next frame.
      if (element !== jumpButton) next.add(element);
    }
    for (const element of watched) if (!next.has(element)) sizes.unobserve(element);
    for (const element of next) if (!watched.has(element)) sizes.observe(element);
    watched = next;
    // Chromium drops the alpha mask on a backdrop with a complex clip-path.
    // Intersect two masks instead, keeping the outlines at display resolution.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${wall.clientWidth}" height="${wall.clientHeight}"><path fill="white" d="${path}"/></svg>`;
    wall.style.setProperty('--lens-surfaces', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  }

  function scheduleGeometry() {
    if (!geometryFrame) geometryFrame = requestAnimationFrame(measure);
  }
  const sizes = new ResizeObserver(scheduleGeometry);
  const structure = new MutationObserver(records => {
    if (records.some(record => record.target !== wall)) scheduleGeometry();
  });

  // The mask contains only opacity. A coarse grid gives the edge of the
  // fingertip a soft falloff without copying (or reading) any wallpaper pixels.
  const lifetime = 1750, radius = 46;
  let clearUntil, pixels, lastPoint, lastPaint = 0, animation = 0, lastFrame = 0;
  let cellWidth, cellHeight;
  function resizeMask() {
    clear();
    const cell = Math.max(5, origin.width / 400, origin.height / 300);
    mask.width = Math.ceil(origin.width / cell);
    mask.height = Math.ceil(origin.height / cell);
    cellWidth = origin.width / mask.width;
    cellHeight = origin.height / mask.height;
    clearUntil = new Float64Array(mask.width * mask.height);
    pixels = bitmap.createImageData(mask.width, mask.height);
    // WebKit can paint a live mask. Replacing PNG URLs every frame there
    // occasionally drops the entire backdrop while the next image decodes.
    if (document.getCSSCanvasContext && CSS.supports('mask-image', '-webkit-canvas(takt-fog-mask)')) {
      liveMask = document.getCSSCanvasContext('2d', 'takt-fog-mask', mask.width, mask.height);
    }
  }

  function dab(x, y, now) {
    const left = Math.max(0, Math.floor((x - radius) / cellWidth));
    const right = Math.min(mask.width, Math.ceil((x + radius) / cellWidth));
    const top = Math.max(0, Math.floor((y - radius) / cellHeight));
    const bottom = Math.min(mask.height, Math.ceil((y + radius) / cellHeight));
    for (let row = top; row < bottom; row++) {
      const dy = (row + .5) * cellHeight - y;
      for (let col = left; col < right; col++) {
        const dx = (col + .5) * cellWidth - x;
        const distance = Math.sqrt(dx * dx + dy * dy) / radius;
        if (distance >= 1) continue;
        const index = row * mask.width + col;
        // The soft edge fogs over first. Crossing the same line refreshes it.
        const duration = lifetime * Math.min(1, (1 - distance) * 2.1);
        clearUntil[index] = Math.max(clearUntil[index], now + duration);
      }
    }
  }

  function paint(now) {
    if (now - lastPaint >= lifetime) { clear(); return; }
    animation = requestAnimationFrame(paint);
    if (lastFrame >= lastPaint && now - lastFrame < 33) return;
    lastFrame = now;
    for (let i = 0; i < clearUntil.length; i++) {
      const t = Math.min(1, Math.max(0, (clearUntil[i] - now) / (lifetime - 320)));
      pixels.data[i * 4 + 3] = 255 * (1 - t * t * (3 - 2 * t));
    }
    (liveMask || bitmap).putImageData(pixels, 0, 0);
    wall.style.setProperty('--fog-mask', liveMask ? '-webkit-canvas(takt-fog-mask)' : 'url("' + mask.toDataURL() + '")');
    wall.classList.add('is-lens-active');
  }
  function clear() {
    cancelAnimationFrame(animation);
    animation = 0;
    lastPoint = null;
    clearUntil?.fill(0);
    wall.style.removeProperty('--fog-mask');
    wall.classList.remove('is-lens-active');
  }
  function track(event) {
    if (!regions.length || event.pointerType === 'touch' || event.buttons) {
      lastPoint = null;
      return;
    }
    const now = performance.now();
    const end = {x: event.clientX, y: event.clientY, time: now};
    const start = lastPoint && now - lastPoint.time < 180 ? lastPoint : end;
    lastPoint = end;
    // Moving across bare artwork should not keep the animation running.
    const minX = Math.min(start.x, end.x) - radius, maxX = Math.max(start.x, end.x) + radius;
    const minY = Math.min(start.y, end.y) - radius, maxY = Math.max(start.y, end.y) + radius;
    if (!geometryFrame && !regions.some(r => r.left < maxX && r.right > minX && r.top < maxY && r.bottom > minY)) return;
    const dx = end.x - start.x, dy = end.y - start.y;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 8));
    for (let i = 1; i <= steps; i++) {
      dab(start.x - origin.left + dx * i / steps, start.y - origin.top + dy * i / steps, now);
    }
    lastPaint = now;
    if (!animation) animation = requestAnimationFrame(paint);
  }

  function sync() {
    const enabled = root.dataset.nativePlatform !== 'android' && desktop.matches && !reduced.matches && !document.hidden;
    if (enabled === Boolean(listeners)) {
      if (enabled) { clear(); scheduleGeometry(); }
      return;
    }
    root.classList.toggle('has-glass-fog', enabled);
    if (!enabled) {
      listeners.abort(); listeners = null;
      structure.disconnect(); sizes.disconnect(); watched.clear(); regions.length = 0;
      cancelAnimationFrame(geometryFrame); geometryFrame = 0; origin = null;
      clear();
      wall.remove();
      return;
    }
    shell.before(wall);
    sizes.observe(shell);
    listeners = new AbortController();
    const options = {signal: listeners.signal, passive: true};
    document.addEventListener('pointermove', track, options);
    for (const type of ['pointerdown', 'pointercancel', 'keydown']) document.addEventListener(type, clear, options);
    document.addEventListener('pointerout', event => { if (!event.relatedTarget) lastPoint = null; }, options);
    window.addEventListener('blur', clear, options);
    window.addEventListener('resize', scheduleGeometry, options);
    for (const type of ['scroll', 'load', 'transitionend', 'animationend']) {
      app.addEventListener(type, scheduleGeometry, {...options, capture: true});
    }
    structure.observe(app, {subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'open']});
    scheduleGeometry();
  }
  new MutationObserver(sync).observe(root, {attributes: true, attributeFilter: [
    'data-theme', 'data-theme-variant', 'data-custom-theme', 'data-personal-wallpaper', 'data-desktop-wallpaper', 'data-native-platform',
  ]});
  desktop.addEventListener('change', sync);
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
})();
