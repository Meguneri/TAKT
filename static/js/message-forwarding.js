(() => {
'use strict';

window.TaktMessageForwarding = ({
  app, getState, make, makeAvatar, formatPresence, tr, openAppDialog, onSaved,
  requestJson, loadState, navigateToChat, showToast, getActiveChatId, getSessionGeneration, conversationDirty,
}) => {
  const forwardDialog = app.querySelector('[data-forward-dialog]');
  const forwardPreview = app.querySelector('[data-forward-preview]');
  const forwardList = app.querySelector('[data-forward-list]');
  let forwardMessage = null;
  const saving = new Set();

  const forwardCopy = (sourceId, chatId) => requestJson(`/api/messages/${sourceId}/forward`, {
    method: 'POST', body: JSON.stringify({ chat_id: Number(chatId), client_id: crypto.randomUUID() }),
  });

  const savedDestination = (message) => {
    if (!Number.isSafeInteger(message?.id) || message.id <= 0 || message.kind === 'system'
      || message.deleted || message.pending || message.failed || message.provisional
      || Number(message.chat_id) !== Number(getActiveChatId())) return null;
    const saved = getState()?.chats?.find(chat => chat.saved === true);
    return saved && !saved.read_only && !saved.feed_key && Number(saved.id) !== Number(message.chat_id) ? saved.id : null;
  };
  const canSaveMessage = message => Boolean(savedDestination(message));
  const saveMessage = async (message, source = null) => {
    const chatId = savedDestination(message);
    if (!chatId) return;
    const generation = getSessionGeneration();
    const key = `${generation}:${message.id}`;
    if (saving.has(key)) return;
    saving.add(key);
    try {
      await forwardCopy(message.id, chatId);
      if (generation !== getSessionGeneration()) return;
      // Refresh only Saved on its next open. Keep the current draft, list and reading position intact.
      conversationDirty.add(Number(chatId));
      showToast(tr('Сохранено в «Избранное»', 'Added to Saved Messages'), {tone: 'saved', placement: source ? 'bottom' : 'top'});
    } catch (error) {
      if (generation !== getSessionGeneration() || error.name === 'AbortError') return;
      showToast(error.code === 'SESSION_PENDING'
        ? tr('Дождитесь подключения и сохраните ещё раз', 'Wait for the connection and save again') : error.message);
      return;
    } finally {
      saving.delete(key);
    }
    if (Number(message.chat_id) === Number(getActiveChatId())) onSaved?.(message, source);
    return true;
  };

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
      await forwardCopy(sourceId, chatId);
      closeForwardDialog();
      await loadState(true);
      await navigateToChat(Number(chatId));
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

  return { openForwardDialog, closeForwardDialog, forwardToChat, canSaveMessage, saveMessage };
};
})();
