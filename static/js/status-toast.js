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
  let sourceObserver = null;
  const closePopover = () => {
    if (typeof toast.hidePopover === 'function' && toast.hasAttribute('popover') && toast.matches(':popover-open')) toast.hidePopover();
  };

  const stopTrackingClearance = () => {
    sourceObserver?.disconnect();
    sourceObserver = null;
    clearanceObserver?.disconnect();
    clearanceObserver = null;
    app.style.removeProperty('--toast-slot');
    app.style.removeProperty('--toast-inbox-space');
  };
  const trackClearance = (preferList, avoidMessageId) => {
    // A confirmation follows its message. On mobile the first list row is
    // Saved Messages itself, directly under the top toast after going Back.
    const sourcePanel = Number.isSafeInteger(avoidMessageId) && app.querySelector('.chat-panel');
    if (sourcePanel && typeof MutationObserver === 'function') {
      sourceObserver = new MutationObserver(() => {
        if (sourcePanel.hasAttribute('inert')) hideToast();
      });
      sourceObserver.observe(sourcePanel, {attributeFilter:['inert']});
    }
    const list = preferList && app.querySelector('.list-panel');
    const composer = app.querySelector('.chat-panel .composer');
    const filters = list && list.querySelector('[data-filter-row]');
    const syncClearance = () => {
      if (toast.dataset.dock === 'inbox' && (filters.hidden || app.classList.contains('chat-open'))) {
        hideToast();
        return;
      }
      // Use the real, resizable column, including split views and centred windows.
      const rect = list && list.getBoundingClientRect();
      const dock = rect && rect.width >= 216 && rect.left >= 0 && rect.right <= window.innerWidth + 1
        && !window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)').matches
        && getComputedStyle(list).visibility === 'visible';
      // A slow confirmation can also arrive after the transition finishes.
      const leftChat = sourcePanel && sourcePanel.hasAttribute('inert');
      toast.dataset.dock = dock ? 'list' : preferList && !leftChat ? 'auto' : 'bottom';
      // Keep the Inbox tabs and the next card usable during confirmation,
      // even when the last item is restored and the guide disappears.
      if (filters && !filters.hidden && !dock && !app.classList.contains('chat-open')) {
        const tabs = filters.getBoundingClientRect();
        if (tabs.height > 0) {
          toast.dataset.dock = 'inbox';
          toast.style.setProperty('--toast-inbox-top', Math.ceil(tabs.bottom) + 'px');
          app.style.setProperty('--toast-inbox-space', (toast.offsetHeight + 4) + 'px');
          app.style.removeProperty('--toast-slot');
          return;
        }
      }
      app.style.removeProperty('--toast-inbox-space');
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
      // On a phone there is no side column. Keep the source tappable for
      // an immediate undo, without moving the scroll position or composer.
      if (active && Number.isSafeInteger(avoidMessageId)) {
        const row = active.querySelector(`.message-area .message-row[data-message-id="${avoidMessageId}"]`);
        const source = row?.getBoundingClientRect();
        const area = row?.closest('.message-area')?.getBoundingClientRect();
        if (source?.height && area?.height) {
          const top = Math.ceil(area.top) + 8;
          const card = toast.getBoundingClientRect();
          if (source.bottom + 4 > card.top && top + toast.offsetHeight + 4 < Math.min(source.top, area.bottom)) {
            toast.style.setProperty('--toast-chat-top', top + 'px');
            toast.dataset.dock = 'chat-top';
          }
        }
      }
    };
    syncClearance();
    if (typeof ResizeObserver !== 'function') return;
    clearanceObserver = new ResizeObserver(syncClearance);
    clearanceObserver.observe(app, { box: 'border-box' });
    if (list) {
      clearanceObserver.observe(list, { box: 'border-box' });
      clearanceObserver.observe(toast, { box: 'border-box' });
    }
    if (filters) clearanceObserver.observe(filters, { box: 'border-box' });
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
  const showToast = (text, { tone = 'info', placement = 'top', avoidMessageId, actionLabel, onAction, inbox = false } = {}) => {
    window.clearTimeout(toastTimer);
    stopTrackingClearance();
    const label = String(text);
    copy.textContent = label;
    let dismissAction;
    if (actionLabel && typeof onAction === 'function') {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'toast-action';
      action.textContent = actionLabel;
      action.addEventListener('click', event => {
        event.stopPropagation();
        hideToast();
        onAction();
      }, { once: true });
      copy.append(action);
      // A transfer may be invalidated by a session change. Never dismiss
      // a newer, unrelated notification that took the same toast's place.
      dismissAction = () => {
        if (action.parentNode !== copy) return;
        hideToast();
        action.remove();
      };
    }
    icon.innerHTML = iconMarkup(tone === 'security' ? 'shield' : tone === 'saved' ? 'star' : tone === 'success' ? 'check' : 'bell');
    dismiss.setAttribute('aria-label', tr('Закрыть уведомление', 'Dismiss notification'));
    toast.dataset.tone = tone;
    delete toast.dataset.dock;
    toast.dataset.duration = String(tone === 'security' || actionLabel ? 7000 : Math.min(8000, Math.max(3200, label.length * 38)));
    const dialog = topAppDialog();
    const fullscreen = globalThis.document?.fullscreenElement || globalThis.document?.webkitFullscreenElement;
    const host = placement === 'bottom' && fullscreen && dialog?.contains(fullscreen) ? fullscreen : dialog || app;
    if (toast.parentElement !== host) host.append(toast);
    const dialogToast = host !== app;
    const contextual = Number.isSafeInteger(avoidMessageId);
    toast.dataset.placement = !dialogToast && contextual ? 'bottom' : placement;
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
    // Only confirmations from the visible mobile Inbox belong below its
    // tabs. Never move global alerts or a late response after navigation.
    if (!dialogToast && inbox && tone === 'info' && !app.classList.contains('chat-open')
        && window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)').matches
        && app.querySelector('[data-filter-row]:not([hidden])')) {
      trackClearance(true);
    } else if (!dialogToast && (contextual || placement === 'bottom')) {
      trackClearance(contextual && placement !== 'bottom', avoidMessageId);
    }
    toast.classList.add('is-visible');
    const enterOffset = toast.dataset.placement === 'bottom' && toast.dataset.dock !== 'chat-top' ? 8 : -8;
    playMotion(toast, [{ opacity: 0, transform: `translateY(${enterOffset}px) scale(.97)` }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { duration: motionValue('--motion-reveal', 240) });
    scheduleToastDismiss();
    return dismissAction;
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
