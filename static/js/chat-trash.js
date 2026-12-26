(() => {
'use strict';

window.TaktChatTrash = ({
  app, getLocale, getState, getSessionGeneration, profilePopover, make, makeAvatar, iconMarkup, tr,
  requestJson, openAppDialog, showToast, closeChatCardMenu, clearManualUnread, refreshAfterChatRemoval, loadState,
}) => {
  const trashDialog = app.querySelector('[data-trash-dialog]');
  const trashList = app.querySelector('[data-trash-list]');
  const trashCount = app.querySelector('[data-trash-count]');
  let trashedChatItems = [];

  const formatTrashDate = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
  };

  const renderTrash = () => {
    trashList.replaceChildren();
    trashCount.textContent = String(trashedChatItems.length);
    trashCount.hidden = trashedChatItems.length === 0;
    if (!trashedChatItems.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('trash')}</span><strong>${tr('Корзина пуста', 'Trash is empty')}</strong><p>${tr('Удалённые диалоги появятся здесь.', 'Removed chats will appear here.')}</p>`;
      trashList.append(empty);
      return;
    }
    trashedChatItems.forEach((chat) => {
      const item = make('article', 'trash-item'); item.dataset.trashChatId = chat.id;
      const avatar = makeAvatar(`avatar avatar-${chat.accent || 'blue'} ${chat.kind === 'group' ? 'is-group' : 'is-person'}`, chat.avatar, chat.title);
      const copy = make('div', 'trash-item-copy');
      copy.append(make('strong', '', chat.title), make('span', '', `${tr('В корзине с', 'In trash since')} ${formatTrashDate(chat.trashed_at)}`));
      const actions = make('div', 'trash-item-actions');
      const restore = make('button', '', tr('Восстановить', 'Restore'));
      restore.type = 'button'; restore.dataset.action = 'restore-chat';
      const remove = make('button', 'danger-action', tr('Удалить навсегда', 'Delete permanently'));
      remove.type = 'button'; remove.dataset.action = 'delete-chat-permanently';
      actions.append(restore, remove); item.append(avatar, copy, actions); trashList.append(item);
    });
  };

  let revision = 0;
  const loadTrash = async snapshot => {
    const id = ++revision, generation = getSessionGeneration();
    trashList.setAttribute('aria-busy', 'true');
    try {
      const payload = snapshot || await openTrash.prepare();
      if (id !== revision || generation !== getSessionGeneration() || !trashDialog.open) return;
      trashedChatItems = payload.chats || [];
      renderTrash();
    } catch (error) {
      if (id === revision && generation === getSessionGeneration() && trashDialog.open) {
        trashList.replaceChildren(make('p', 'form-error', error.message));
      }
    } finally { if (id === revision) trashList.removeAttribute('aria-busy'); }
  };

  const openTrash = snapshot => {
    profilePopover.hidden = true;
    if (!snapshot) trashList.innerHTML = `<div class="empty-state"><span>${iconMarkup('trash')}</span><strong>${tr('Загружаем корзину…', 'Loading trash…')}</strong></div>`;
    openAppDialog(trashDialog);
    void loadTrash(snapshot);
  };
  openTrash.prepare = signal => requestJson('/api/chats/trash', {signal});
  trashDialog.addEventListener('close', () => {
    if (trashDialog.open) return;
    ++revision;
    trashedChatItems = [];
    trashList.replaceChildren();
    trashList.removeAttribute('aria-busy');
  });

  const moveChatToTrash = async (chatId) => {
    const chat = getState()?.chats.find((item) => Number(item.id) === Number(chatId));
    if (!chat) return;
    closeChatCardMenu();
    if (!window.confirm(tr(`Переместить «${chat.title}» в корзину?`, `Move “${chat.title}” to trash?`))) return;
    try {
      await requestJson(`/api/chats/${chatId}/trash`, { method: 'POST' });
      clearManualUnread(Number(chatId));
      await refreshAfterChatRemoval(chatId);
      showToast(tr('Диалог перемещён в корзину', 'Chat moved to trash'));
    } catch (error) { showToast(error.message); }
  };

  const restoreTrashedChat = async (chatId) => {
    try {
      await requestJson(`/api/chats/${chatId}/restore`, { method: 'POST' });
      await Promise.all([loadTrash(), loadState(true)]);
      showToast(tr('Диалог восстановлен', 'Chat restored'));
    } catch (error) { showToast(error.message); }
  };

  const deleteTrashedChat = async (chatId) => {
    const chat = trashedChatItems.find((item) => Number(item.id) === Number(chatId));
    if (!chat || !window.confirm(tr(`Удалить «${chat.title}» навсегда только у вас? Это действие нельзя отменить.`, `Permanently delete “${chat.title}” only for you? This cannot be undone.`))) return;
    try {
      await requestJson(`/api/chats/${chatId}`, { method: 'DELETE' });
      await loadTrash();
      showToast(tr('Диалог удалён навсегда', 'Chat permanently deleted'));
    } catch (error) { showToast(error.message); }
  };

  const closeTrash = () => trashDialog.close();

  return { openTrash, closeTrash, moveChatToTrash, restoreTrashedChat, deleteTrashedChat };
};
})();
