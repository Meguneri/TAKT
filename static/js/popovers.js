(() => {
'use strict';

window.TaktPopovers = ({
  motionPreference, motionValue,
}) => {
  const closing = new WeakMap();

  const showPopover = (popover) => {
    // Reading animations flushes pending menu geometry. A fully hidden panel
    // has no visible transition to interrupt on its first opening.
    const reopening = closing.delete(popover);
    if (reopening || !popover.hidden) popover.getAnimations?.().forEach((animation) => animation.cancel());
    delete popover.dataset.closing;
    popover.hidden = false;
  };

  const hidePopover = (popover) => {
    if (!popover || popover.hidden || closing.has(popover)) return;
    if (motionPreference.matches || typeof popover.animate !== 'function') { popover.hidden = true; return; }
    popover.getAnimations?.().forEach((animation) => animation.cancel());
    popover.dataset.closing = 'true';
    const animation = popover.animate([
      { opacity: 1, transform: 'translateY(0) scale(1)' },
      { opacity: 0, transform: 'translateY(3px) scale(.985)' },
    ], { duration: motionValue('--motion-fast', 140), easing: 'cubic-bezier(.4, 0, 1, 1)' });
    closing.set(popover, animation);
    const finish = () => {
      if (closing.get(popover) !== animation) return;
      closing.delete(popover);
      delete popover.dataset.closing;
      popover.hidden = true;
    };
    animation.addEventListener('finish', () => {
      finish();
      animation.cancel();
    }, { once: true });
    animation.addEventListener('cancel', finish, { once: true });
  };

  const togglePopover = (popover) => {
    if (popover.hidden || popover.dataset.closing === 'true') showPopover(popover); else hidePopover(popover);
  };

  const bindOutsideOverlayClicks = (overlays) => {
    document.addEventListener('click', (event) => {
      const visible = overlays.filter(([element]) => element && !element.hidden);
      if (!visible.length) return;
      // Optimistic updates can replace the clicked tile before this handler runs.
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const clickedWithin = (selector) => path.some((node) => node?.matches?.(selector))
        || Boolean(event.target.closest?.(selector));
      for (const [, selector, close] of visible) if (!clickedWithin(selector)) close();
    });
  };

  return { showPopover, hidePopover, togglePopover, bindOutsideOverlayClicks };
};
})();
