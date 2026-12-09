(() => {
'use strict';

window.TaktBindMediaFavoriteGestures = ({
  app, mediaPicker, mediaResults, make, tr, favoriteItemFromControl, getAccountVersion,
  isFavorite, toggleMediaFavorite,
}) => {
  const selector = '[data-media-favorite-key]';
  let hold = null;
  let menu = null;
  let trigger = null;
  let suppressed = null;
  const clearHold = () => { if (hold) clearTimeout(hold.timer); hold = null; };
  const close = (restoreFocus = false) => {
    const previous = trigger;
    menu?.remove(); menu = null; trigger = null;
    if (restoreFocus && previous?.isConnected && !mediaPicker.hidden) previous.focus({ preventScroll: true });
  };
  const open = (control, point = null) => {
    clearHold(); close();
    if (!control?.isConnected || mediaPicker.hidden || mediaPicker.dataset.closing) return;
    const key = control.dataset.mediaFavoriteKey;
    const item = favoriteItemFromControl({ dataset: { favoriteId: key }, closest: value => control.closest(value) });
    if (!item) return;
    const accountVersion = getAccountVersion();
    trigger = control;
    menu = make('div', 'media-favorite-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', tr('Избранное', 'Favorites'));
    const action = make('button', 'media-favorite-menu-action', isFavorite(key)
      ? tr('Убрать из избранного', 'Remove from favorites') : tr('В избранное', 'Add to favorites'));
    action.type = 'button'; action.setAttribute('role', 'menuitem');
    action.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation(); close(true);
      if (accountVersion === getAccountVersion()) void toggleMediaFavorite(item);
    });
    menu.append(action); app.append(menu);
    const bounds = point ? null : control.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
    const width = viewport?.width || window.innerWidth, height = viewport?.height || window.innerHeight;
    const size = menu.getBoundingClientRect();
    const x = point?.x ?? bounds.left;
    const y = point?.y ?? bounds.top - size.height - 6;
    menu.style.left = `${Math.max(left + 8, Math.min(x, left + width - size.width - 8))}px`;
    menu.style.top = `${Math.max(top + 8, Math.min(y, top + height - size.height - 8))}px`;
    action.focus({ preventScroll: true });
  };
  mediaResults.addEventListener('pointerdown', event => {
    suppressed = null;
    if (hold) { clearHold(); return; }
    if (!['touch', 'pen'].includes(event.pointerType) || event.button !== 0 || event.isPrimary === false) return;
    const control = event.target.closest(selector);
    if (!control) return;
    hold = { id: event.pointerId, x: event.clientX, y: event.clientY, control, timer: setTimeout(() => {
      suppressed = { control, until: Date.now() + 1200 };
      open(control);
    }, 480) };
  }, { passive: true });
  document.addEventListener('pointermove', event => {
    if (hold && event.pointerId === hold.id && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) clearHold();
  }, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, clearHold, { passive: true });
  mediaResults.addEventListener('click', event => {
    if (suppressed && Date.now() < suppressed.until && event.target.closest(selector) === suppressed.control) {
      event.preventDefault(); event.stopImmediatePropagation(); suppressed = null;
    }
  }, true);
  mediaResults.addEventListener('contextmenu', event => {
    const control = event.target.closest(selector);
    if (!control) return;
    event.preventDefault(); event.stopPropagation();
    if (menu && trigger === control) return;
    open(control, event.pointerType === 'touch' ? null : { x: event.clientX, y: event.clientY });
  });
  mediaResults.addEventListener('keydown', event => {
    if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
    const control = event.target.closest(selector);
    if (!control) return;
    event.preventDefault(); event.stopPropagation(); open(control);
  });
  document.addEventListener('keydown', event => {
    if (!menu) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(true); }
    else if (event.key === 'Tab') close(true);
  }, true);
  document.addEventListener('pointerdown', event => {
    if (hold && event.pointerId !== hold.id) clearHold();
    if (menu && !menu.contains(event.target)) close();
  }, true);
  mediaResults.addEventListener('scroll', () => { clearHold(); close(); }, { passive: true });
  for (const type of ['blur', 'pagehide', 'resize']) window.addEventListener(type, () => { clearHold(); close(); });
  window.visualViewport?.addEventListener('resize', () => { clearHold(); close(); });
  new MutationObserver(() => {
    if (mediaPicker.hidden || mediaPicker.dataset.closing || (trigger && !trigger.isConnected)) { clearHold(); close(); }
  }).observe(mediaPicker, { attributes: true, attributeFilter: ['hidden', 'data-closing'], childList: true, subtree: true });
};
})();
