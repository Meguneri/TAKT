(() => {
'use strict';

window.TaktMessageShortcuts = ({
  app, messageArea, mobileLayoutPreference, messagesById, getChatId, allowsMobileMessageTap,
  hasSelectedTextWithin, clearMobileMessageSelection, toggleReaction, openMessageMenu,
}) => {
  let pendingMobileMessageTap = null;
  let keyboardTapRow = null;
  let pressedMobileMessage = null;
  const clearMobileMessagePress = () => {
    pressedMobileMessage?.classList.remove('is-tap-pressed');
    pressedMobileMessage = null;
  };
  const pressMobileMessage = (row) => {
    clearMobileMessagePress();
    pressedMobileMessage = row;
    row?.classList.add('is-tap-pressed');
  };
  const cancelPendingMobileMessageTap = () => {
    if (pendingMobileMessageTap) window.clearTimeout(pendingMobileMessageTap.timer);
    pendingMobileMessageTap = null;
    clearMobileMessagePress();
  };

  const tapControlSelector = 'button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]';
  let desktopMenuTimer = null;
  const cancelDesktopMenu = () => {
    if (desktopMenuTimer !== null) window.clearTimeout(desktopMenuTimer);
    desktopMenuTimer = null;
  };
  const scheduleDesktopMenu = (event) => {
    if (mobileLayoutPreference.matches || event.defaultPrevented || event.button !== 0 || event.detail > 1
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    if (!target.closest('.message-bubble')
      || target.closest(`${tapControlSelector}, [data-action], [data-open-media], [data-inline-message-editor]`)) return;
    const row = target.closest('.message-row[data-message-id]');
    const eligible = () => row && messageArea.contains(row) && !hasSelectedTextWithin(row)
      && !row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing');
    if (!eligible()) return;
    const chatId = getChatId();
    const point = { x: event.clientX, y: event.clientY };
    // Preserve native word selection and let the existing double click heart win.
    desktopMenuTimer = window.setTimeout(() => {
      desktopMenuTimer = null;
      if (!mobileLayoutPreference.matches && getChatId() === chatId && eligible()) openMessageMenu(row, point);
    }, 350);
  };

  const handleMessageTap = (event) => {
    if (!mobileLayoutPreference.matches) return false;
    const tappedMessage = event.target.closest('.message-bubble-stack')?.closest('.message-row[data-message-id]');
    if (!tappedMessage) return false;
    const messageControl = event.target.closest(tapControlSelector);
    const continuingMobileTap = Boolean(pendingMobileMessageTap && pendingMobileMessageTap.row === tappedMessage
      && Date.now() - pendingMobileMessageTap.at < 350
      && Math.hypot(event.clientX - pendingMobileMessageTap.x, event.clientY - pendingMobileMessageTap.y) < 24);
    if (!tappedMessage.matches('.is-system, .is-deleted, .is-pending, .is-failed')
      && !messageControl && (!hasSelectedTextWithin(tappedMessage) || continuingMobileTap)
      && allowsMobileMessageTap(tappedMessage)) {
      event.preventDefault();
      event.stopPropagation();
      if (continuingMobileTap) {
        cancelPendingMobileMessageTap();
        clearMobileMessageSelection();
        const messageId = Number(tappedMessage.dataset.messageId);
        const message = messagesById.get(String(messageId));
        if (message && !message.reactions?.some((reaction) => reaction.emoji === '❤️' && reaction.mine)) {
          void toggleReaction(messageId, '❤️');
        }
        return true;
      }
      cancelPendingMobileMessageTap();
      pressMobileMessage(tappedMessage);
      const tap = { row: tappedMessage, x: event.clientX, y: event.clientY, at: Date.now(), chatId: getChatId(),
        closingKeyboard: keyboardTapRow === tappedMessage, timer: 0 };
      keyboardTapRow = null;
      tap.timer = window.setTimeout(() => {
        if (pendingMobileMessageTap !== tap) return;
        pendingMobileMessageTap = null;
        clearMobileMessagePress();
        if (getChatId() === tap.chatId && messageArea.contains(tap.row)) openMessageMenu(tap.row, { x: tap.x, y: tap.y });
      }, 350);
      pendingMobileMessageTap = tap;
      return true;
    }
    return false;
  };

  const bindMessageShortcuts = () => {
    messageArea.addEventListener('click', scheduleDesktopMenu);
    document.addEventListener('pointerdown', cancelDesktopMenu, true);
    document.addEventListener('keydown', cancelDesktopMenu, true);
    window.addEventListener('blur', cancelDesktopMenu);
    window.addEventListener('pagehide', cancelDesktopMenu);
    messageArea.addEventListener('scroll', cancelDesktopMenu, { passive: true });
    // Blurring the composer can scroll the area while the double-tap timer
    // runs. Remember the row before blur. A real swipe still cancels the tap
    // in conversation-gestures, as do wheel input and a new target.
    messageArea.addEventListener('pointerdown', event => {
      keyboardTapRow = mobileLayoutPreference.matches && document.documentElement.hasAttribute('data-composer-keyboard')
        ? event.target.closest('.message-row[data-message-id]') : null;
    }, { passive: true });
    messageArea.addEventListener('scroll', () => {
      if (!pendingMobileMessageTap?.closingKeyboard) cancelPendingMobileMessageTap();
    }, { passive: true });
    messageArea.addEventListener('wheel', cancelPendingMobileMessageTap, { passive: true });
    document.addEventListener('pointerup', clearMobileMessagePress, { passive: true });
    window.addEventListener('blur', cancelPendingMobileMessageTap);
    window.addEventListener('pagehide', cancelPendingMobileMessageTap);
    app.addEventListener('click', (event) => {
      cancelDesktopMenu();
      if (!pendingMobileMessageTap) return;
      const sameRow = event.target.closest?.('.message-bubble-stack')?.closest('.message-row[data-message-id]') === pendingMobileMessageTap.row;
      if (!sameRow || event.target.closest?.(tapControlSelector)) cancelPendingMobileMessageTap();
    }, true);

    messageArea.addEventListener('dblclick', (event) => {
      cancelDesktopMenu();
      if (mobileLayoutPreference.matches || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const target = event.target;
      const row = target.closest?.('.message-row[data-message-id]');
      if (!row || !messageArea.contains(row) || row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing')) return;
      if (!target.closest('.message-bubble') || target.closest('a, button, input, textarea, select, video, audio, img, figure, [contenteditable="true"], [role="button"], [data-open-media], [data-inline-message-editor]')) return;
      // Do not prevent the browser's word selection; links and media retain
      // their own click and double-click behavior.
      const messageId = Number(row.dataset.messageId);
      const message = messagesById.get(String(messageId));
      if (!messageId || !message || message.deleted || message.pending || message.failed || message.kind === 'system') return;
      if (message.reactions?.some((reaction) => reaction.emoji === '❤️' && reaction.mine)) return;
      void toggleReaction(messageId, '❤️');
    });
  };

  return { bindMessageShortcuts, handleMessageTap, pressMobileMessage, cancelPendingMobileMessageTap };
};
})();
