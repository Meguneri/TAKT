(() => {
'use strict';

window.TaktMessengerKeyboard = ({
  attachmentPopover, mediaPicker, profilePopover, messageMenu, headerMenu, chatCardMenu, themeControl,
  messageInput, mediaViewer, authDialog, topAppDialog, closeMediaViewer, closeInlineVideoFullscreen,
  hidePopover, closeFloatingMenus, setThemePickerOpen, closeActiveConversation, getChatId, hasSession,
  isMessageSearchShortcut, openSearch, messageSearchChatScope, navigateMediaViewer, toggleViewerVideoPlayback, focusComposer,
}) => {
  const handleNativeBack = () => {
    const videoChoices = globalThis.document?.querySelector('.viewer-choice-list');
    if (videoChoices) { videoChoices.dispatchEvent(new Event('cancel')); return true; }
    const choice = globalThis.document?.querySelector('.app-choice-dialog[open]');
    if (choice) { choice.close(); return true; }
    if (globalThis.TaktTextFormatting?.closeMenu?.()) return true;
    if (closeInlineVideoFullscreen()) return true;
    const openDialog = topAppDialog();
    if (openDialog === mediaViewer) { closeMediaViewer(); return true; }
    if (openDialog) {
      if (openDialog === authDialog) return false;
      const cancelEvent = new Event('cancel', { cancelable: true });
      if (openDialog.dispatchEvent(cancelEvent)) openDialog.close();
      return true;
    }
    const floatingSurfaces = [attachmentPopover, mediaPicker, profilePopover, messageMenu, headerMenu, chatCardMenu];
    const themeOpen = themeControl?.classList.contains('is-open');
    if (themeOpen || floatingSurfaces.some((surface) => surface && !surface.hidden)) {
      const restoreTheme = themeOpen && themeControl.contains(document.activeElement);
      hidePopover(attachmentPopover); hidePopover(mediaPicker); hidePopover(profilePopover);
      closeFloatingMenus({ restoreFocus: true });
      if (themeOpen) setThemePickerOpen(false, { restoreFocus: restoreTheme });
      return true;
    }
    const album = globalThis.document?.querySelector('[data-photo-composer]');
    if (album && !album.dispatchEvent(new Event('cancel', {cancelable:true}))) return true;
    if (getChatId()) {
      closeActiveConversation();
      return true;
    }
    return false;
  };
  const bindNativeBack = () => {
    window.addEventListener('takt-native-back', (event) => {
      if (handleNativeBack()) event.preventDefault();
    });
  };

  const bindDocumentKeys = () => {
    window.addEventListener('takt:search-current-chat', () => {
      if (hasSession()) openSearch(messageSearchChatScope(getChatId()));
    });
    document.addEventListener('keydown', (event) => {
      // Ctrl+K belongs to link insertion in a focused message editor.
      // The global history shortcut also works while typing a draft.
      if (!event.defaultPrevented && !event.isComposing && !event.altKey && event.shiftKey
          && (event.ctrlKey || event.metaKey) && (event.code === 'KeyF' || ['f', 'а'].includes(event.key.toLowerCase())) && hasSession()) {
        event.preventDefault();
        event.stopPropagation();
        openSearch(null);
        return;
      }
      if (isMessageSearchShortcut(event) && hasSession()) {
        event.preventDefault();
        event.stopPropagation();
        openSearch(messageSearchChatScope(getChatId()));
        return;
      }
    }, { capture: true });
    document.addEventListener('keydown', (event) => {
      if (topAppDialog() === mediaViewer) {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
            || mediaViewer.dataset.closing === 'true'
            || event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), video, audio')) return;
          event.preventDefault();
          navigateMediaViewer(event.key === 'ArrowLeft' ? -1 : 1);
          return;
        }
        if (event.target.closest?.('input, select, button, a')) return;
        if (mediaViewer.classList.contains('is-video-viewer') && event.key === ' ') {
          event.preventDefault(); toggleViewerVideoPlayback(); return;
        }
        if (event.key === 'Escape') { event.preventDefault(); closeMediaViewer(); }
        return;
      }
      if (!event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey
          && (event.ctrlKey || event.metaKey) && (event.code === 'KeyK' || ['k', 'л'].includes(event.key.toLowerCase())) && hasSession()) {
        event.preventDefault();
        openSearch(null);
        return;
      }
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
        if (handleNativeBack()) event.preventDefault();
      }
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
      if (!getChatId() || messageInput.disabled || document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target === messageInput || target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key === ' ' && target.closest?.('button, [role="button"]')) return;
      event.preventDefault();
      focusComposer({ force: true, immediate: true });
      const start = messageInput.selectionStart ?? messageInput.value.length;
      const end = messageInput.selectionEnd ?? start;
      messageInput.setRangeText(event.key, start, end, 'end');
      if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  return { handleNativeBack, bindNativeBack, bindDocumentKeys };
};
})();
