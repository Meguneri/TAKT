(() => {
'use strict';

window.TaktMessageForwarding = ({
  app, getState, make, makeAvatar, formatPresence, tr, openAppDialog,
  requestJson, loadState, navigateToChat, playSound, showToast,
}) => {
  const forwardDialog = app.querySelector('[data-forward-dialog]');
  const forwardPreview = app.querySelector('[data-forward-preview]');
  const forwardList = app.querySelector('[data-forward-list]');
  let forwardMessage = null;

  const openForwardDialog = (message) => {
    if (!message?.id || message.deleted || message.pending || message.failed) return;
    forwardMessage = message;
    forwardPreview.textContent = message.media
      ? (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF')
      : message.attachment?.name || message.body || tr('Сообщение', 'Message');
    forwardList.replaceChildren();
    for (const chat of getState()?.chats || []) {
      if (chat.read_only || chat.feed_key) continue;
      const button = make('button', 'forward-chat');
      button.type = 'button'; button.dataset.forwardChatId = chat.id;
      if (chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me)) button.disabled = true;
      button.append(makeAvatar(`avatar avatar-${chat.accent || 'blue'} ${chat.kind === 'group' ? 'is-group' : 'is-person'}`, chat.avatar, chat.title));
      const copy = make('span'); copy.append(make('strong', '', chat.title), make('small', '', chat.kind === 'group' ? tr('Группа', 'Group') : formatPresence(chat)));
      button.append(copy); forwardList.append(button);
    }
    openAppDialog(forwardDialog);
  };

  const forwardToChat = async (chatId) => {
    if (!forwardMessage?.id || !chatId) return;
    const sourceId = forwardMessage.id;
    forwardList.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
      await requestJson(`/api/messages/${sourceId}/forward`, {
        method: 'POST', body: JSON.stringify({ chat_id: Number(chatId), client_id: crypto.randomUUID() }),
      });
      closeForwardDialog();
      await loadState(true); await navigateToChat(Number(chatId)); playSound('sent');
      showToast(tr('Сообщение переслано', 'Message forwarded'));
    } catch (error) {
      forwardList.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      showToast(error.message);
    }
  };

  const closeForwardDialog = () => {
    forwardDialog.close();
    forwardMessage = null;
  };

  return { openForwardDialog, closeForwardDialog, forwardToChat };
};
})();
