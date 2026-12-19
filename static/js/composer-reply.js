(() => {
'use strict';

window.TaktComposerReply = ({
  getState, getChatId, getMenuMessage, getSessionGeneration, setReplyTarget, replying, messageInput,
  tr, selectedReplyFragment, compactMessagePreviewText, appendHotsText, quoteNeedsExpansion, compactMediaPreview, syncComposerState,
  scheduleDraftSave, messagesById, navigateToChat, jumpToReplySource, takeMenuReplySelection, closeFloatingMenus, showToast,
}) => {
  const clearReply = () => {
    setReplyTarget(null);
    replying.hidden = true;
    replying.classList.remove('is-expanded');
    const expand = replying.querySelector('[data-action="toggle-reply-preview"]');
    if (expand) { expand.hidden = true; expand.setAttribute('aria-expanded', 'false'); }
    const preview = replying.querySelector('[data-replying-media]');
    if (preview) { preview.replaceChildren(); preview.hidden = true; }
  };

  const showReplyTarget = (message, focus = true) => {
    if (!message?.id) return;
    const chat = getState()?.chats?.find((item) => Number(item.id) === Number(getChatId()));
    if (chat?.read_only || chat?.feed_key) return;
    const replyTarget = {
      id: Number(message.id), body: String(message.body || ''), sender: String(message.sender || tr('сообщение', 'message')),
      attachment: message.attachment || message.attachments?.[0] || null,
      attachments: message.attachments || (message.attachment ? [message.attachment] : []),
      media: message.media || null,
      quote: String(message.quote ?? (focus ? selectedReplyFragment(message)?.quote : '') ?? ''),
    };
    setReplyTarget(replyTarget);
    replying.querySelector('strong').textContent = `${tr('Ответ', 'Reply')}: ${replyTarget.sender}`;
    const replyPreviewText = replyTarget.quote ? compactMessagePreviewText({body: replyTarget.quote}) : compactMessagePreviewText(replyTarget);
    const copy = replying.querySelector('small'); copy.replaceChildren(); appendHotsText(copy, replyPreviewText);
    replying.classList.remove('is-expanded');
    const expand = replying.querySelector('[data-action="toggle-reply-preview"]');
    if (expand) {
      expand.hidden = !quoteNeedsExpansion(replyPreviewText);
      expand.textContent = tr('Развернуть', 'Expand');
      expand.setAttribute('aria-expanded', 'false');
    }
    const previewSlot = replying.querySelector('[data-replying-media]');
    const preview = compactMediaPreview(replyTarget, 'replying-media-preview');
    if (previewSlot) {
      previewSlot.replaceChildren(...(preview ? [preview] : []));
      previewSlot.hidden = !preview;
    }
    replying.hidden = false;
    syncComposerState();
    if (focus) { messageInput.focus(); scheduleDraftSave(); }
  };

  const replyFromInbox = async (target) => {
    const card = target.closest('.inbox-card');
    const chatId = Number(card?.dataset.chatId);
    const item = getState()?.inbox.find((candidate) => candidate.id === Number(card?.dataset.inboxId));
    if (!chatId || !item?.message_id) return;
    const generation = getSessionGeneration();
    await navigateToChat(chatId);
    if (generation !== getSessionGeneration() || Number(getChatId()) !== chatId) return;
    // Direct chats may have a personal contact name. In a group, identify
    // the person who wrote the message, even for an older inbox snapshot.
    const mine = item.sender_id && Number(item.sender_id) === Number(getState()?.current_user?.id);
    const author = mine ? tr('Вы', 'You') : item.chat_kind === 'group' ? item.sender || messagesById?.get(String(item.message_id))?.sender : null;
    showReplyTarget({ id: item.message_id, body: item.body, sender: author || item.title });
  };

  const replyFromRow = (target) => {
    const row = target.closest('.message-row');
    const message = messagesById.get(String(row?.dataset.messageId || ''));
    showReplyTarget(message || { id: row?.dataset.messageId, body: row?.dataset.messageBody, sender: row?.dataset.messageSender });
  };

  const jumpToQuotedMessage = (target) => {
    const quote = target.closest('[data-reply-id]');
    if (quote?.dataset.replyId) void jumpToReplySource(String(quote.dataset.replyId), quote);
  };

  const toggleReplyPreview = (target) => {
    const expanded = replying.classList.toggle('is-expanded');
    target.setAttribute('aria-expanded', String(expanded));
    target.textContent = expanded ? tr('Свернуть', 'Collapse') : tr('Развернуть', 'Expand');
  };

  const replyFromMenu = () => {
    const message = messagesById.get(String(getMenuMessage()?.id));
    const selected = takeMenuReplySelection();
    closeFloatingMenus();
    if (selected && (selected.body !== message?.body || selected.chatId !== Number(getChatId()) || selected.userId !== Number(getState()?.current_user?.id))) {
      showToast(tr('Сообщение изменилось. Выделите нужный текст ещё раз.', 'The message changed. Select the text again.')); return;
    }
    if (message) { showReplyTarget({...message, quote: selected?.quote || ''}); scheduleDraftSave(); }
  };

  return { clearReply, showReplyTarget, replyFromInbox, replyFromRow, jumpToQuotedMessage, toggleReplyPreview, replyFromMenu };
};
})();
