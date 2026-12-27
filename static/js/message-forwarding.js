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
  const forwardAdmissions = new Map();
  const saving = new Set();
  // A single menu and a single viewer button are reused across conversations.
  // Bind the visible action to the copy the user actually saw, not to an
  // unscoped "toggle" that could undo another device's more recent save.
  const controls = new Map();
  const copyIds = new Map();
  const saveKey = message => `${getSessionGeneration()}:${message.id}`;
  const paint = (button, {key, iconOnly}, pending) => {
    const saved = Boolean(copyIds.get(key));
    const label = saved ? tr('Удалить из избранного', 'Remove from Saved Messages')
      : tr('Добавить в избранное', 'Add to Saved Messages');
    if (iconOnly) {
      button.title = label;
      button.classList.toggle('is-saved', saved);
      button.setAttribute('aria-pressed', String(saved));
    } else (button.querySelector?.('[data-action-label]') || button).textContent = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-busy', String(pending));
    button.disabled = pending;
  };
  const remember = (key, id) => {
    copyIds.delete(key);
    copyIds.set(key, Number.isSafeInteger(id) && id > 0 ? id : null);
    if (copyIds.size > 128) copyIds.delete(copyIds.keys().next().value);
  };
  const syncSavedAction = async (message, button, iconOnly = false) => {
    const key = saveKey(message);
    const binding = {key, iconOnly};
    controls.set(button, binding);
    paint(button, binding, true);
    if (saving.has(key)) return;
    // Resolve privately on opening the action, never per row while scrolling.
    try {
      const result = await requestJson(`/api/messages/${message.id}/saved`, {method:'GET', cache:'no-store'});
      if (controls.get(button) !== binding || saveKey(message) !== key || saving.has(key)) return;
      remember(key, result.copy_id);
    } catch {
      // An offline write will show the normal connection hint. An unknown
      // bookmark can only request an idempotent add, never a blind delete.
      if (controls.get(button) !== binding || saveKey(message) !== key || saving.has(key)) return;
    }
    paint(button, binding, false);
  };

  const forwardCopy = (sourceId, chatId, eventsAfter) => {
    const admission = eventsAfter == null ? '' : '?events_after=' + eventsAfter;
    return requestJson(`/api/messages/${sourceId}/forward` + admission, {
      method: 'POST', body: JSON.stringify({ chat_id: Number(chatId), client_id: crypto.randomUUID() }),
    });
  };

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
    const key = saveKey(message);
    if (saving.has(key)) return;
    const copyId = copyIds.get(key);
    saving.add(key);
    for (const [button, binding] of controls) {
      if (binding.key !== key) continue;
      controls.set(button, {...binding});
      paint(button, binding, true);
    }
    try {
      const result = copyId
        ? await requestJson(`/api/messages/${message.id}/saved?copy_id=${copyId}`, {method:'DELETE'})
        : await forwardCopy(message.id, chatId);
      if (generation !== getSessionGeneration()) return;
      remember(key, copyId ? null : result?.message?.id);
      // Refresh only Saved on its next open. Keep the current draft, list and reading position intact.
      conversationDirty.add(Number(chatId));
      if (copyId) {
        showToast(tr('Удалено из «Избранного»', 'Removed from Saved Messages'), source ? {placement:'bottom'} : {avoidMessageId:message.id});
        return false;
      }
    } catch (error) {
      if (generation !== getSessionGeneration() || error.name === 'AbortError') return;
      if (copyId && error.status === 409) {
        // Refresh the open viewer, without replaying a destructive action.
        try {
          const current = await requestJson(`/api/messages/${message.id}/saved`, {method:'GET', cache:'no-store'});
          if (generation === getSessionGeneration()) remember(key, current.copy_id);
        } catch { /* keep the guarded copy ID until the next successful lookup */ }
        if (generation !== getSessionGeneration()) return;
        showToast(tr('Избранное изменилось на другом устройстве', 'Saved Messages changed on another device'));
        return;
      }
      showToast(error.code === 'SESSION_PENDING'
        ? tr('Дождитесь подключения и сохраните ещё раз', 'Wait for the connection and save again') : error.message);
      return;
    } finally {
      saving.delete(key);
      if (generation === getSessionGeneration()) {
        for (const [button, binding] of controls) if (binding.key === key) paint(button, binding, false);
      }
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
    forwardAdmissions.clear();
    for (const chat of getState()?.chats || []) {
      if (chat.read_only || chat.feed_key) continue;
      if (chat.kind === 'group') forwardAdmissions.set(Number(chat.id), Number(chat.events_after || 0));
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
      await forwardCopy(sourceId, chatId, forwardAdmissions.get(Number(chatId)));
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
    forwardAdmissions.clear();
  };

  return { openForwardDialog, closeForwardDialog, forwardToChat, canSaveMessage, saveMessage, syncSavedAction };
};
})();
