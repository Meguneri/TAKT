(() => {
'use strict';

window.TaktStatusToast = ({
  toast, app, topAppDialog, motionPreference, motionValue, playMotion, cancelMotion, iconMarkup, tr,
}) => {
  const copy = toast.querySelector('[data-toast-copy]');
  const icon = toast.querySelector('[data-toast-icon]');
  const dismiss = toast.querySelector('[data-toast-dismiss]');
  let toastTimer = 0;
  let clearanceObserver = null;
  const closePopover = () => {
    if (typeof toast.hidePopover === 'function' && toast.hasAttribute('popover') && toast.matches(':popover-open')) toast.hidePopover();
  };

  const stopTrackingClearance = () => {
    clearanceObserver?.disconnect();
    clearanceObserver = null;
    app.style.removeProperty('--toast-slot');
  };
  const trackClearance = (preferList) => {
    const list = preferList && app.querySelector('.list-panel');
    const composer = app.querySelector('.chat-panel .composer');
    const syncClearance = () => {
      // Use the real, resizable column, including split views and centred windows.
      const rect = list && list.getBoundingClientRect();
      const dock = rect && rect.width >= 216 && rect.left >= 0 && rect.right <= window.innerWidth + 1
        && !window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)').matches
        && getComputedStyle(list).visibility === 'visible';
      toast.dataset.dock = dock ? 'list' : preferList ? 'auto' : 'bottom';
      if (dock) {
        toast.style.setProperty('--toast-left', `${rect.left + 12}px`);
        toast.style.setProperty('--toast-width', `${rect.width - 24}px`);
        toast.style.setProperty('--toast-bottom', `${Math.max(0, window.innerHeight - rect.bottom) + 12}px`);
        app.style.setProperty('--toast-slot', `${toast.offsetHeight + 20}px`);
        return;
      }
      app.style.removeProperty('--toast-slot');
      const active = composer?.closest('.chat-panel:not([inert]):not(.has-no-chat)');
      const bounds = active ? composer.getBoundingClientRect() : null;
      const clearance = bounds?.height ? Math.max(0, window.innerHeight - bounds.top + 8) : 0;
      toast.style.setProperty('--toast-composer-clearance', `${clearance}px`);
    };
    syncClearance();
    if (typeof ResizeObserver !== 'function') return;
    clearanceObserver = new ResizeObserver(syncClearance);
    clearanceObserver.observe(app, { box: 'border-box' });
    if (list) {
      clearanceObserver.observe(list, { box: 'border-box' });
      clearanceObserver.observe(toast, { box: 'border-box' });
    }
    if (composer) clearanceObserver.observe(composer, { box: 'border-box' });
  };

  const hideToast = () => {
    window.clearTimeout(toastTimer);
    stopTrackingClearance();
    cancelMotion(toast);
    toast.classList.remove('is-visible');
    toastTimer = window.setTimeout(() => {
      if (!toast.classList.contains('is-visible')) closePopover();
    }, motionPreference.matches ? 0 : motionValue('--motion-ui', 200));
  };
  const scheduleToastDismiss = () => {
    if (!toast.classList.contains('is-visible')) return;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(hideToast, Number(toast.dataset.duration) || 3200);
  };
  const showToast = (text, { tone = 'info', placement = 'top' } = {}) => {
    window.clearTimeout(toastTimer);
    stopTrackingClearance();
    const label = String(text);
    copy.textContent = label;
    icon.innerHTML = iconMarkup(tone === 'saved' ? 'star' : tone === 'success' ? 'check' : 'bell');
    dismiss.setAttribute('aria-label', tr('Закрыть уведомление', 'Dismiss notification'));
    toast.dataset.tone = tone;
    delete toast.dataset.dock;
    toast.dataset.duration = String(Math.min(8000, Math.max(3200, label.length * 38)));
    const dialog = topAppDialog();
    const fullscreen = globalThis.document?.fullscreenElement || globalThis.document?.webkitFullscreenElement;
    const host = placement === 'bottom' && fullscreen && dialog?.contains(fullscreen) ? fullscreen : dialog || app;
    if (toast.parentElement !== host) host.append(toast);
    const dialogToast = host !== app;
    toast.dataset.placement = dialogToast ? placement : 'bottom';
    toast.classList.toggle('is-dialog-toast', dialogToast);
    if (dialogToast) {
      closePopover();
      // Safari/WKWebView can stretch a popover nested in a modal dialog to the
      // dialog's full box. The dialog is already top-layer and owns this card.
      toast.removeAttribute('popover');
    } else {
      toast.setAttribute('popover', 'manual');
    }
    if (!dialogToast && typeof toast.showPopover === 'function') {
      if (!toast.matches(':popover-open')) toast.showPopover();
    }
    if (!dialogToast) trackClearance(placement !== 'bottom');
    toast.classList.add('is-visible');
    const enterOffset = toast.dataset.placement === 'bottom' ? 8 : -8;
    playMotion(toast, [{ opacity: 0, transform: `translateY(${enterOffset}px) scale(.97)` }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { duration: motionValue('--motion-reveal', 240) });
    scheduleToastDismiss();
  };
  const pauseToastDismiss = () => {
    if (toast.classList.contains('is-visible')) window.clearTimeout(toastTimer);
  };
  dismiss.addEventListener('click', hideToast);
  toast.addEventListener('pointerenter', pauseToastDismiss);
  toast.addEventListener('pointerleave', scheduleToastDismiss);
  toast.addEventListener('focusin', pauseToastDismiss);
  toast.addEventListener('focusout', scheduleToastDismiss);

  return { showToast };
};
})();
