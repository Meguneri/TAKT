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
    const pins = getPinnedMessages();
    const labels = pins.map(message => [
      compactMessagePreviewText(message),
      [message.sender || '', formatTime(message.pinned_at || message.created_at)].filter(Boolean).join(' · '),
    ]);
    // A receipt or virtual scroll must not detach a focused list button.
    if (pins.length === pinnedListItems.childElementCount && pins.every((message, index) => {
      const item = pinnedListItems.children[index];
      return item.dataset.messageId === String(message.id) && item.firstElementChild?.textContent === labels[index][0]
        && item.lastElementChild?.textContent === labels[index][1];
    })) return;
    const items = pins.map((message, index) => {
      const item = make('button', 'pinned-list-item');
      item.type = 'button';
      item.dataset.action = 'jump-pinned-message';
      item.dataset.messageId = String(message.id);
      item.append(make('strong', '', labels[index][0]), make('small', '', labels[index][1]));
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
    if (pinnedMessageBar.hidden !== !current) pinnedMessageBar.hidden = !current;
    if (!current) {
      if (pinnedMessageBar.dataset.messageId !== undefined) delete pinnedMessageBar.dataset.messageId;
      if (pinnedMessageCopy.textContent) pinnedMessageCopy.textContent = '';
      if (pinnedMessageCount.textContent) pinnedMessageCount.textContent = '';
      if (pinnedListItems.childElementCount) pinnedListItems.replaceChildren();
      if (pinnedListDialog.open) pinnedListDialog.close();
      return;
    }
    const id = String(current.id);
    const preview = compactMessagePreviewText(current);
    const count = activePinnedMessages.length > 1 ? `· ${activePinnedMessages.length}` : '';
    const open = pinnedMessageBar.querySelector('.pinned-message-open');
    const label = `${tr('Показать закреплённые сообщения', 'Show pinned messages')}: ${activePinnedMessages.length}`;
    if (pinnedMessageBar.dataset.messageId !== id) pinnedMessageBar.dataset.messageId = id;
    if (pinnedMessageCopy.textContent !== preview) pinnedMessageCopy.textContent = preview;
    if (pinnedMessageCount.textContent !== count) pinnedMessageCount.textContent = count;
    if (open && open.getAttribute('aria-label') !== label) open.setAttribute('aria-label', label);
    if (pinnedListDialog.open) renderPinnedList();
  };

  return { renderPinnedList, syncPinnedMessages };
};
})();
