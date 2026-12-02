(() => {
  'use strict';

  window.TaktListPanelResize = ({app, mobileLayoutPreference, tr}) => {
    const shell = app.querySelector('.app-shell');
    const panel = shell?.querySelector('.list-panel');
    const rail = shell?.querySelector('.nav-rail');
    if (!panel || !rail || panel.querySelector('[data-list-resizer]')) return;
    const key = 'takt.chat-list-width.v1';
    const property = '--takt-chat-list-width';
    let preferred = null, drag = null, frame = 0;
    try {
      const saved = Number(localStorage.getItem(key));
      if (Number.isFinite(saved) && saved >= 240 && saved <= 560) preferred = saved;
    } catch { /* Resizing also works when local storage is unavailable. */ }
    const handle = document.createElement('div');
    handle.dataset.listResizer = '';
    handle.className = 'list-panel-resizer';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', tr('Ширина списка чатов', 'Chat list width'));
    handle.title = tr('Потяните границу. Двойной щелчок — исходная ширина.', 'Drag to resize. Double-click to reset.');
    if (!panel.id) panel.id = 'chat-list-panel';
    handle.setAttribute('aria-controls', panel.id);
    panel.append(handle);

    const bounds = () => {
      const chatMinimum = parseFloat(getComputedStyle(shell).getPropertyValue('--chat-pane-min')) || 400;
      const available = shell.clientWidth - rail.getBoundingClientRect().width - chatMinimum;
      return {min: 240, max: Math.max(240, Math.min(560, Math.floor(available)))};
    };
    const clamp = (value, range) => Math.round(Math.max(range.min, Math.min(range.max, value)));
    const valueNow = value => {
      if (handle.getAttribute('aria-valuenow') === String(value)) return;
      handle.setAttribute('aria-valuenow', String(value));
      handle.setAttribute('aria-valuetext', `${value} ${tr('пикселей', 'pixels')}`);
    };
    const apply = value => {shell.style.setProperty(property, `${value}px`); valueNow(value);};
    const persist = () => {
      try {
        if (preferred === null) localStorage.removeItem(key);
        else localStorage.setItem(key, String(preferred));
      } catch { /* Keep the width for this window. */ }
    };
    const sync = () => {
      if (mobileLayoutPreference.matches) {
        handle.hidden = true;
        shell.style.removeProperty(property);
        return;
      }
      handle.hidden = false;
      if (!shell.clientWidth) return;
      const range = bounds();
      handle.setAttribute('aria-valuemin', String(range.min));
      handle.setAttribute('aria-valuemax', String(range.max));
      if (preferred !== null) apply(clamp(preferred, range));
      else { shell.style.removeProperty(property); valueNow(Math.round(panel.getBoundingClientRect().width)); }
    };
    const flush = () => {
      frame = 0;
      if (drag) apply(drag.next);
    };
    const finish = cancelled => {
      if (!drag) return;
      const ended = drag;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      drag = null;
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', cancel, true);
      shell.classList.remove('is-list-resizing');
      if (handle.hasPointerCapture?.(ended.pointerId)) handle.releasePointerCapture(ended.pointerId);
      if (!cancelled) {preferred = ended.next; persist();}
      sync();
    };
    const move = event => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      // Some webviews release pointer capture when the cursor leaves the window.
      if (event.buttons === 0) {finish(false); return;}
      drag.next = clamp(drag.width + event.clientX - drag.x, drag.range);
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const release = event => {
      if (drag?.pointerId !== event.pointerId) return;
      drag.next = clamp(drag.width + event.clientX - drag.x, drag.range);
      finish(false);
    };
    const cancel = event => {if (drag?.pointerId === event.pointerId) finish(true);};
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || mobileLayoutPreference.matches || drag) return;
      event.preventDefault();
      handle.focus({preventScroll: true});
      const width = panel.getBoundingClientRect().width;
      drag = {pointerId: event.pointerId, x: event.clientX, width, next: Math.round(width), range: bounds()};
      handle.setPointerCapture(event.pointerId);
      window.addEventListener('pointermove', move, {capture: true, passive: true});
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', cancel, true);
      shell.classList.add('is-list-resizing');
    });
    handle.addEventListener('lostpointercapture', cancel);
    const reset = () => {finish(true); preferred = null; persist(); sync();};
    handle.addEventListener('dblclick', reset);
    handle.addEventListener('keydown', event => {
      if (event.key === 'Escape' && drag) {event.preventDefault(); event.stopPropagation(); finish(true); return;}
      if (mobileLayoutPreference.matches || drag) return;
      if (event.key === 'Enter') {event.preventDefault(); reset(); return;}
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const range = bounds(), step = event.shiftKey ? 32 : 16;
      const next = event.key === 'Home' ? range.min : event.key === 'End' ? range.max
        : panel.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? -step : step);
      preferred = clamp(next, range); apply(preferred); persist();
    });
    const resize = () => {finish(true); sync();};
    mobileLayoutPreference.addEventListener('change', resize);
    window.addEventListener('resize', resize, {passive: true});
    window.addEventListener('blur', () => finish(true));
    // Hidden auth screens have no width; restore the preference when the shell appears.
    let measuredWidth = -1;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === panel) {
          if (!mobileLayoutPreference.matches) valueNow(Math.round(entry.borderBoxSize?.[0]?.inlineSize ?? panel.getBoundingClientRect().width));
          continue;
        }
        const width = entry.contentRect.width;
        if (width === measuredWidth) continue;
        measuredWidth = width; resize();
      }
    });
    observer.observe(shell);
    observer.observe(panel);
    sync();
  };
})();
