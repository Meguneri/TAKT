(() => {
'use strict';

window.TaktMobileLayout = ({
  app, navRail, listPanel, chatPanel, list, mobileLayoutPreference, getChatId, syncNativeVisibleConversation,
}) => {
  let mobileChatDismissed = false;
  let mobileViewportFrame = 0;
  let mobileWallpaperWidth = 0;
  let mobileWallpaperHeight = 0;
  const setViewportProperty = (style, key, value) => {
    if (style.getPropertyValue(key) !== value) style.setProperty(key, value);
  };
  const syncMobileViewport = () => {
    mobileViewportFrame = 0;
    const root = document.documentElement;
    if (!mobileLayoutPreference.matches) {
      delete root.dataset.composerKeyboard;
      for (const name of ['height', 'top', 'bottom']) root.style.removeProperty(`--takt-viewport-${name}`);
      root.style.removeProperty('--takt-wallpaper-height');
      mobileWallpaperWidth = mobileWallpaperHeight = 0;
      return;
    }
    const viewport = window.visualViewport;
    // Pinch zoom must keep the existing layout, rather than shrinking the app
    // and moving controls away from the point being magnified.
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
    const layoutHeight = window.innerHeight;
    if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return;
    const visibleHeight = viewport?.height;
    const height = Number.isFinite(visibleHeight) && visibleHeight > 0
      ? Math.min(layoutHeight, visibleHeight) : layoutHeight;
    const offset = Number.isFinite(viewport?.offsetTop) ? viewport.offsetTop : 0;
    const top = Math.max(0, Math.min(layoutHeight - height, offset));
    // Android can resize the layout viewport itself when the keyboard opens.
    // Keep the full wallpaper canvas until the screen width changes.
    if (window.innerWidth !== mobileWallpaperWidth) {
      mobileWallpaperWidth = window.innerWidth;
      mobileWallpaperHeight = 0;
    }
    mobileWallpaperHeight = Math.max(mobileWallpaperHeight, layoutHeight);
    // Works with both visualViewport resizing (browser) and adjustResize (APK).
    // Focus alone must not compact the UI when a hardware keyboard is in use.
    const editing = Boolean(document.activeElement?.closest('.composer'));
    const keyboardOpen = editing && mobileWallpaperHeight - height > 120;
    root.toggleAttribute('data-composer-keyboard', keyboardOpen);
    setViewportProperty(root.style, '--takt-wallpaper-height', `${mobileWallpaperHeight}px`);
    setViewportProperty(root.style, '--takt-viewport-height', `${height}px`);
    setViewportProperty(root.style, '--takt-viewport-top', `${top}px`);
    setViewportProperty(root.style, '--takt-viewport-bottom', `${Math.max(0, layoutHeight - height - top)}px`);
  };
  const scheduleMobileViewport = () => {
    if (!mobileViewportFrame) mobileViewportFrame = window.requestAnimationFrame(syncMobileViewport);
  };
  const syncMobileNavigationHeight = () => {
    const root = document.documentElement;
    if (!mobileLayoutPreference.matches) {
      root.style.removeProperty('--takt-navigation-height');
      return;
    }
    const height = Math.ceil(navRail.getBoundingClientRect().height);
    if (height > 0) root.style.setProperty('--takt-navigation-height', `${height}px`);
  };
  const syncMobilePanelAccessibility = () => {
    const mobile = mobileLayoutPreference.matches;
    const chatOpen = mobile && app.classList.contains('chat-open');
    const setInactive = (panel, inactive) => {
      if (!panel) return;
      // The inert property reflects the attribute in current WebViews.
      // Do not invalidate the whole subtree again when reopening a chat.
      if (panel.inert !== inactive) panel.inert = inactive;
      if (panel.hasAttribute('inert') !== inactive) panel.toggleAttribute('inert', inactive);
      const hidden = mobile ? String(inactive) : null;
      if (panel.getAttribute('aria-hidden') !== hidden) {
        if (mobile) panel.setAttribute('aria-hidden', hidden);
        else panel.removeAttribute('aria-hidden');
      }
    };
    setInactive(navRail, chatOpen);
    setInactive(listPanel, chatOpen);
    setInactive(chatPanel, mobile && !chatOpen);
  };

  const setChatPanelOpen = (open, { restoreFocus = false, userInitiated = false } = {}) => {
    const mobile = mobileLayoutPreference.matches;
    if (mobile && open && mobileChatDismissed && !userInitiated) return false;
    if (mobile && userInitiated) mobileChatDismissed = !open;
    app.classList.toggle('chat-open', Boolean(open));
    syncMobilePanelAccessibility();
    syncNativeVisibleConversation();
    if (!open && restoreFocus) {
      window.requestAnimationFrame(() => {
        list.querySelector(`[data-chat-id="${Number(getChatId())}"]`)?.focus({ preventScroll: true });
      });
    }
    return true;
  };

  const bindMobileLayout = () => {
    window.addEventListener('takt-native-insets', scheduleMobileViewport);
    window.addEventListener('resize', scheduleMobileViewport, { passive: true });
    window.addEventListener('orientationchange', scheduleMobileViewport, { passive: true });
    window.visualViewport?.addEventListener('resize', scheduleMobileViewport, { passive: true });
    window.visualViewport?.addEventListener('scroll', scheduleMobileViewport, { passive: true });
    document.addEventListener('focusin', scheduleMobileViewport);
    document.addEventListener('focusout', scheduleMobileViewport);
    mobileLayoutPreference.addEventListener?.('change', scheduleMobileViewport);
    syncMobileViewport();
    window.addEventListener('resize', syncMobileNavigationHeight, { passive: true });
    mobileLayoutPreference.addEventListener?.('change', syncMobileNavigationHeight);
    if (typeof ResizeObserver === 'function') new ResizeObserver(syncMobileNavigationHeight).observe(navRail);
    syncMobileNavigationHeight();
    mobileLayoutPreference.addEventListener?.('change', syncMobilePanelAccessibility);
    syncMobilePanelAccessibility();
  };

  return { setChatPanelOpen, bindMobileLayout };
};
})();
