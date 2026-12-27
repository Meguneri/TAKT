(() => {
'use strict';

window.TaktMessageActions = ({
  getState, getChatId, getSessionGeneration, getMenuMessage, messagesById, messageArea, conversationCache,
  withReactionState, syncMessageRowState, playMotion, enqueueOutboxOperation, applyOutboxOperations, requestAppConfirmation,
  removeConversationMessage, closeFloatingMenus, requestJson, rememberConversation, syncPinnedMessages,
  previewableAttachmentKind, attachmentViewUrl, tr, showToast, reportForm, reportError, openAppDialog, reportDialog,
}) => {
  const restricted = chatId => getState()?.chats?.some(chat =>
    Number(chat.id) === Number(chatId) && chat.current_role === 'restricted');
  const toggleReaction = async (messageId, emoji) => {
    const generation = getSessionGeneration();
    const chatId = getChatId();
    const current = messagesById.get(String(messageId));
    if (!current || restricted(chatId)) return;
    const active = !current.reactions?.some(reaction => reaction.emoji === emoji && reaction.mine);
    const optimistic = withReactionState(current, emoji, active, getState()?.current_user);
    messagesById.set(String(messageId), optimistic);
    const chatKind = getState()?.chats.find((chat) => chat.id === chatId)?.kind || 'direct';
    const row = messageArea.querySelector(`[data-message-id="${messageId}"]`);
    syncMessageRowState(row, optimistic, chatKind);
    playMotion(row?.querySelector('.message-reactions') || row?.querySelector('.message-bubble'), [
      { transform: 'scale(.985)' }, { transform: 'scale(1.012)' }, { transform: 'scale(1)' },
    ], { duration: 170 });
    await enqueueOutboxOperation({
      key: `reaction-${messageId}-${emoji}`, chatId, method: 'PUT',
      url: `/api/messages/${messageId}/reactions`, payload: { emoji, active }, operation: 'reaction',
    }).catch(error => {
      if (generation !== getSessionGeneration()) return;
      // A failed local write must not leave an unsendable optimistic reaction.
      // A newer tap owns its own state and must never be reverted by this one.
      if (messagesById.get(String(messageId)) === optimistic) {
        const restored = applyOutboxOperations(current, Number(current.chat_id || chatId));
        messagesById.set(String(messageId), restored);
        syncMessageRowState(row, restored, chatKind);
      }
      showToast(error.message);
    });
  };

  const updatePinnedMessage = async (message, pinned) => {
    const generation = getSessionGeneration();
    const messageId = Number(message?.id);
    const chatId = Number(message?.chat_id || getChatId());
    if (!messageId || !chatId || message?.deleted || restricted(chatId)) return;
    const mutation = { url: `/api/messages/${messageId}/pin`, method: pinned ? 'PUT' : 'DELETE' };
    closeFloatingMenus({ beforeDialog: !pinned });
    if (!pinned) {
      const confirmed = await requestAppConfirmation({
        title: tr('Открепить сообщение?', 'Unpin message?'),
        message: tr('Оно останется в переписке, но исчезнет из закреплённых у участников.', 'It will remain in the conversation but leave the participants’ pinned messages.'),
        acceptLabel: tr('Открепить', 'Unpin'), cancelLabel: tr('Отмена', 'Cancel'),
      });
      if (!confirmed || generation !== getSessionGeneration()) return;
    }
    try {
      const payload = await requestJson(mutation.url, { method: mutation.method });
      if (generation !== getSessionGeneration()) return;
      const cached = conversationCache.get(chatId);
      if (cached) rememberConversation({ ...cached, pinned_messages: payload.pinned_messages || [] }, { persist: !pinned });
      if (Number(getChatId()) === chatId) syncPinnedMessages(payload.pinned_messages || []);
      showToast(pinned ? tr('Сообщение закреплено', 'Message pinned') : tr('Сообщение откреплено', 'Message unpinned'));
    } catch (error) { if (generation === getSessionGeneration()) showToast(error.message); }
  };

  const deleteSelectedMessage = async () => {
    const selectedMessage = getMenuMessage();
    const generation = getSessionGeneration();
    if (!selectedMessage?.mine || restricted(getChatId())) return;
    const id = Number(selectedMessage.id); const chatId = Number(getChatId());
    closeFloatingMenus({ beforeDialog: true });
    const confirmed = await requestAppConfirmation({
      title: tr('Удалить сообщение?', 'Delete message?'),
      message: tr('Сообщение исчезнет у всех участников. Это действие нельзя отменить.', 'The message will disappear for everyone. This action cannot be undone.'),
      acceptLabel: tr('Удалить', 'Delete'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger',
    });
    // Closing a modal restores focus and recomputes the document's inert
    // state. Let that task finish before relaying out a long conversation.
    if (confirmed && globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    if (!confirmed || generation !== getSessionGeneration() || Number(getChatId()) !== chatId) return;
    const currentMessage = messagesById.get(String(id));
    if (!currentMessage?.mine || currentMessage.deleted || restricted(chatId)) return;
    removeConversationMessage(chatId, id);
    await enqueueOutboxOperation({ key: `delete-${id}`, chatId, method: 'DELETE', url: `/api/messages/${id}`, operation: 'delete' });
  };

  let reportingMessage = null;
  const openReportMessage = () => {
    const menuMessage = getMenuMessage();
    if (!menuMessage || menuMessage.mine || menuMessage.kind === 'system') return;
    reportingMessage = { message: menuMessage, generation: getSessionGeneration() };
    reportForm.reset();
    reportForm.querySelector('[type="submit"]').disabled = false;
    reportError.hidden = true;
    closeFloatingMenus();
    openAppDialog(reportDialog);
  };

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.append(helper);
      try {
        helper.select();
        if (document.execCommand('copy')) return true;
      } catch { /* Show the failure below if the legacy fallback also fails. */ }
      finally { helper.remove(); }
      showToast(tr('Не удалось скопировать сообщение', 'Could not copy the message'));
      return false;
    }
  };

  const copyMessageToClipboard = async (message) => {
    if (!message) return;
    const raw = String(message.body || '');
    const body = globalThis.TaktTextFormatting ? globalThis.TaktTextFormatting.plain(globalThis.TaktTextFormatting.parse(raw)) : raw;
    if (body) {
      if (!await copyText(body)) return;
      showToast(tr('Текст скопирован', 'Text copied'));
      return;
    }
    const mediaUrl = message.media?.url || (previewableAttachmentKind(message.attachment?.content_type) === 'image' ? attachmentViewUrl(message.attachment) : '');
    if (mediaUrl && navigator.clipboard?.write && window.ClipboardItem) {
      try {
        const response = await fetch(mediaUrl, { credentials: 'same-origin' });
        const blob = await response.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        showToast(tr('Изображение скопировано', 'Image copied'));
        return;
      } catch { /* fall through to a text copy */ }
    }
    const text = message.attachment?.name || mediaUrl;
    if (!await copyText(text)) return;
    showToast(tr('Сообщение скопировано', 'Message copied'));
  };

  const closeReportMessage = () => { reportingMessage = null; reportDialog.close(); };

  const bindMessageReport = () => {
    reportForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const owner = reportingMessage;
      if (!owner || owner.generation !== getSessionGeneration()) return;
      const { message: selected, generation } = owner;
      const stillOpen = () => reportingMessage === owner && reportDialog.open && generation === getSessionGeneration();
      const submit = reportForm.querySelector('[type="submit"]');
      if (submit.disabled) return;
      submit.disabled = true; reportError.hidden = true;
      try {
        await requestJson(`/api/messages/${selected.id}/reports`, {
          method: 'POST',
          body: JSON.stringify({
            reason: reportForm.elements.reason.value,
            details: reportForm.elements.details.value.trim(),
          }),
        });
        if (generation !== getSessionGeneration()) return;
        const current = messagesById.get(String(selected.id));
        selected.reported = true;
        if (current) current.reported = true;
        if (!stillOpen()) return;
        reportDialog.close(); reportingMessage = null;
        showToast(tr('Жалоба отправлена', 'Report sent'));
      } catch (error) {
        if (stillOpen()) { reportError.textContent = error.message; reportError.hidden = false; }
      } finally { if (stillOpen()) submit.disabled = false; }
    });

    reportDialog.addEventListener('close', () => { if (reportDialog.open) return; reportingMessage = null; reportError.hidden = true; });
  };

  return { toggleReaction, updatePinnedMessage, deleteSelectedMessage, copyMessageToClipboard,
    openReportMessage, closeReportMessage, bindMessageReport };
};
})();
