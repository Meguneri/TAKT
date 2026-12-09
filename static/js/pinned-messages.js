(() => {
'use strict';

window.TaktPinnedMessages = ({
  app, pinnedMessageBar, pinnedListDialog, pinnedMessageIds, getPinnedMessages, setPinnedMessages,
  make, compactMessagePreviewText, formatTime, tr,
}) => {
  const pinnedMessageCopy = app.querySelector('[data-pinned-message-copy]');
  const pinnedMessageCount = app.querySelector('[data-pinned-message-count]');
  const pinnedListItems = app.querySelector('[data-pinned-list-items]');

  const renderPinnedList = () => {
    const items = getPinnedMessages().map((message) => {
      const item = make('button', 'pinned-list-item');
      item.type = 'button';
      item.dataset.action = 'jump-pinned-message';
      item.dataset.messageId = String(message.id);
      item.append(make('strong', '', compactMessagePreviewText(message)),
        make('small', '', [message.sender || '', formatTime(message.pinned_at || message.created_at)].filter(Boolean).join(' · ')));
      return item;
    });
    pinnedListItems.replaceChildren(...items);
  };

  const syncPinnedMessages = (pinnedMessages = []) => {
    const activePinnedMessages = pinnedMessages.filter((message) => message && !message.deleted);
    setPinnedMessages(activePinnedMessages);
    pinnedMessageIds.clear();
    activePinnedMessages.forEach((message) => pinnedMessageIds.add(String(message.id)));
    const current = activePinnedMessages[0];
    pinnedMessageBar.hidden = !current;
    if (!current) {
      delete pinnedMessageBar.dataset.messageId;
      pinnedMessageCopy.textContent = '';
      pinnedMessageCount.textContent = '';
      return;
    }
    pinnedMessageBar.dataset.messageId = String(current.id);
    pinnedMessageCopy.textContent = compactMessagePreviewText(current);
    pinnedMessageCount.textContent = activePinnedMessages.length > 1 ? `· ${activePinnedMessages.length}` : '';
    pinnedMessageBar.querySelector('.pinned-message-open')?.setAttribute('aria-label',
      `${tr('Показать закреплённые сообщения', 'Show pinned messages')}: ${activePinnedMessages.length}`);
    if (pinnedListDialog.open) renderPinnedList();
  };

  return { renderPinnedList, syncPinnedMessages };
};
})();
