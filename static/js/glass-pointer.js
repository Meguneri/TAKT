(() => {
  'use strict';

  const root = document.documentElement;
  const app = document.getElementById('messenger-app');
  if (!app || !(CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))) return;

  const desktop = matchMedia('(min-width: 821px) and (hover: hover) and (pointer: fine)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  const popovers = '.theme-picker, .attachment-popover, .header-menu, .message-menu, .profile-popover, .chat-card-menu, .media-picker, .dialog-shell';
  const materials = [
    popovers, '.nav-rail', '.list-panel', '.chat-header', '.composer', '.composer-row',
    '.brand-mark', '.rail-nav', '.rail-button', '.rail-bottom', '.quiet-mode',
    '.list-header .icon-button', '.chat-header .icon-button', '.composer-row .icon-button',
    '.view-card:not(.feed-card)', '.inbox-card', '[data-theme-variant="aestryon"] .has-no-chat .empty-conversation', '.aestryon-source-empty',
    '[data-theme-variant="aestryon"] .message-row:not(.is-hero-sticker, .is-single-emoji, .is-failed) .message-bubble',
  ].join(', ');
  // Insert before a stable paint group, never among chat rows or editable content.
  // This lets the filter sample the real backdrop without filtering the foreground.
  const groups = popovers + ', .inbox-list, .nav-rail, .list-panel, .chat-header, .composer, .message-stage, .aestryon-source-empty';
  const plane = document.createElement('div');
  plane.className = 'glass-pointer-plane';
  plane.setAttribute('aria-hidden', 'true');
  plane.inert = true;
  const clip = plane.appendChild(document.createElement('div'));
  clip.className = 'glass-pointer-clip';
  const spot = clip.appendChild(document.createElement('div'));
  spot.className = 'glass-pointer-spot';
  let group, surface, point, listeners, frame = 0, fade = 0;
  const sizeObserver = new ResizeObserver(schedule);

  function detach() {
    plane.remove();
    group?.classList.remove('glass-pointer-anchor');
    group = null;
  }

  function leave(immediate = false) {
    point = null;
    cancelAnimationFrame(frame);
    frame = 0;
    sizeObserver.disconnect();
    surface = null;
    plane.classList.remove('is-visible');
    if (immediate) {
      clearTimeout(fade);
      fade = 0;
      detach();
    } else if (plane.isConnected && !fade) {
      fade = setTimeout(() => { fade = 0; detach(); }, 180);
    }
  }

  function paint() {
    frame = 0;
    if (!point) return;
    const hit = document.elementFromPoint(point.x, point.y);
    // macOS keeps a transparent drag region above the glass in the title bar.
    const target = hit?.matches('.mac-window-toolbar')
      ? document.elementsFromPoint(point.x, point.y).find(element => element.matches(materials))
      : hit?.closest(materials);
    const anchor = target?.closest(groups);
    if (!anchor || !app.contains(anchor)) { leave(); return; }

    clearTimeout(fade);
    fade = 0;
    if (group !== anchor || !plane.isConnected) {
      group?.classList.remove('glass-pointer-anchor');
      group = anchor;
      group.classList.add('glass-pointer-anchor');
      plane.style.zIndex = getComputedStyle(group).zIndex;
      group.before(plane);
    }
    if (surface !== target) {
      sizeObserver.disconnect();
      surface = target;
      sizeObserver.observe(surface);
      clip.style.borderRadius = getComputedStyle(surface).borderRadius;
    }
    const box = surface.getBoundingClientRect();
    const origin = plane.getBoundingClientRect(); // one local CSS pixel, including app zoom
    const sx = origin.width || 1, sy = origin.height || 1;
    const scroller = surface.closest('.inbox-list, .message-area');
    const bounds = scroller?.getBoundingClientRect();
    const radius = Math.max(19, Math.min(82, box.width * .7, box.height)) / sx;
    clip.style.left = (box.left - origin.left) / sx + 'px';
    clip.style.top = (box.top - origin.top) / sy + 'px';
    clip.style.width = box.width / sx + 'px';
    clip.style.height = box.height / sy + 'px';
    clip.style.clip = bounds
      ? 'rect(' + [(bounds.top - box.top) / sy, (bounds.right - box.left) / sx,
        (bounds.bottom - box.top) / sy, (bounds.left - box.left) / sx].map(n => n + 'px').join(', ') + ')'
      : 'auto';
    spot.style.width = spot.style.height = 2 * radius + 'px';
    spot.style.transform = 'translate(' + ((point.x - box.left) / sx - radius) + 'px, ' + ((point.y - box.top) / sy - radius) + 'px)';
    plane.classList.add('is-visible');
  }

  function schedule() {
    if (point && !frame) frame = requestAnimationFrame(paint);
  }

  function track(event) {
    if (event.pointerType === 'touch' || event.buttons) { leave(); return; }
    point = {x: event.clientX, y: event.clientY};
    schedule();
  }

  function sync() {
    const enabled = desktop.matches && !reduced.matches && root.matches('[data-native-platform="macos"], [data-theme-variant="aestryon"]');
    if (!enabled) { listeners?.abort(); listeners = null; leave(true); return; }
    if (listeners) { schedule(); return; }
    listeners = new AbortController();
    const options = {passive: true, signal: listeners.signal};
    for (const type of ['pointermove', 'pointerover', 'pointerup']) document.addEventListener(type, track, options);
    document.addEventListener('pointerout', e => { if (!e.relatedTarget) leave(); }, options);
    for (const type of ['pointerdown', 'pointercancel', 'keydown']) document.addEventListener(type, () => leave(), options);
    document.addEventListener('scroll', schedule, {...options, capture: true});
    window.addEventListener('resize', schedule, options);
    window.addEventListener('blur', () => leave(true), options);
    document.addEventListener('visibilitychange', () => { if (document.hidden) leave(true); }, options);
  }

  desktop.addEventListener('change', sync);
  reduced.addEventListener('change', sync);
  new MutationObserver(sync).observe(root, {attributes: true, attributeFilter: ['data-theme-variant', 'data-native-platform']});
  sync();
})();
