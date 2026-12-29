(() => {
'use strict';

window.TaktComposerControls = ({
  app, composerRow, composerCharacterCount, messageInput, messageArea, sendButton, composerSpelling,
  messageTextLimit, mobileLayoutPreference, tr, make, getChatId, getState, getReply, isReady,
  composerDraftAttachments, composerSendLocks, composerKey, localComposerDrafts, hasHotsEmoji, messageBodyElement,
}) => {
  // These controls share the lifetime of the composer, including chat switches.
  const composer = app.querySelector('.composer');
  const feedNotice = app.querySelector('[data-feed-notice]');
  const attachButton = app.querySelector('.attach-button');
  const emojiButton = app.querySelector('.emoji-button');
  const messageTextLength = (value) => {
    if (typeof value === 'string' && !/[\uD800-\uDBFF]/.test(value)) return value.length;
    let count = 0;
    for (const _ of String(value || '')) count++;
    return count;
  };

  const syncComposerCharacterCount = () => {
    const count = messageTextLength(messageInput.value);
    const visible = count >= messageTextLimit - 400;
    const text = visible ? `${count}/${messageTextLimit}` : '';
    if (composerCharacterCount.hidden !== !visible) composerCharacterCount.hidden = !visible;
    if (composerCharacterCount.textContent !== text) composerCharacterCount.textContent = text;
    composerCharacterCount.classList.toggle('is-over-limit', count > messageTextLimit);
    composerRow.classList.toggle('has-character-count', visible);
    const invalid = String(count > messageTextLimit);
    if (messageInput.getAttribute?.('aria-invalid') !== invalid) messageInput.setAttribute('aria-invalid', invalid);
    return count;
  };

  const syncComposerState = () => {
    const files = composerDraftAttachments();
    const hasContent = Boolean(messageInput.value.trim() || getReply()?.id) || files.length > 0;
    const textTooLong = syncComposerCharacterCount() > messageTextLimit;
    const chatId = getChatId();
    const state = getState();
    const chat = state?.chats?.find((item) => Number(item.id) === Number(chatId));
    const contactBlocked = Boolean(chat?.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me));
    const readOnly = Boolean(chat?.read_only || chat?.feed_key);
    composer?.classList?.toggle('is-read-only', readOnly);
    if (feedNotice) {
      if (feedNotice.hidden !== !readOnly) feedNotice.hidden = !readOnly;
      const notice = chat?.current_role === 'restricted'
        ? tr('В этой группе вам доступно только чтение.', 'You can only read messages in this group.')
        : chat?.peer_deleted ? tr('Собеседник удалил аккаунт. История переписки сохранена.', 'This account was deleted. Your conversation history is preserved.')
        : tr('В этой ленте публикуются только автоматические подборки.', 'Only automated posts appear in this feed.');
      if (feedNotice.textContent !== notice) feedNotice.textContent = notice;
    }
    composerRow.classList.toggle('has-content', hasContent);
    composerRow.classList.toggle('is-blocked', contactBlocked);
    const preparing = composerSendLocks.has(composerKey(chatId));
    const transfer = localComposerDrafts.get(composerKey(chatId));
    const resume = Boolean(transfer?.pendingItems && transfer.retryTransfer);
    const pending = !resume && transfer?.pendingItems;
    // Keep the focused Android composer mounted during an in-flight send.
    // Disabling a textarea dismisses the keyboard and makes the mobile chat
    // briefly appear to close while the visual viewport is being resized.
    const disabled = contactBlocked || readOnly || !isReady();
    if (messageInput.disabled !== disabled || (messageInput.isRich && !messageInput.hasAttribute('aria-disabled'))) {
      messageInput.disabled = disabled;
    }
    composerSpelling?.sync();
    let placeholder = tr('Напишите сообщение...', 'Write a message...');
    if (contactBlocked) {
      placeholder = tr('Переписка недоступна из-за блокировки', 'Messaging is unavailable because of a block');
    } else if (mobileLayoutPreference?.matches && files.length && files.every(file => file.kind === 'image')) {
      placeholder = files.length > 1
        ? tr('Подпись к альбому…', 'Album caption…')
        : tr('Подпись к фото…', 'Photo caption…');
    }
    if (messageInput.placeholder !== placeholder) messageInput.placeholder = placeholder;
    const sendDisabled = (!resume && (!hasContent || textTooLong)) || messageInput.disabled || preparing || Boolean(pending);
    // The close button dismisses the explanation, never the only way to
    // resume an already prepared batch with the same idempotency keys.
    if (sendButton.toggleAttribute && sendButton.hasAttribute?.('data-resume-transfer') !== resume) {
      sendButton.toggleAttribute('data-resume-transfer', resume);
      sendButton.querySelector?.('use')?.setAttribute('href', resume ? '#icon-resume-send' : '#icon-send');
      sendButton.setAttribute('aria-label', resume ? tr('Повторить отправку', 'Retry sending') : tr('Отправить', 'Send'));
    }
    if (sendButton.disabled !== sendDisabled) sendButton.disabled = sendDisabled;
    if (sendButton.getAttribute?.('aria-disabled') !== String(sendDisabled)) sendButton.setAttribute('aria-disabled', String(sendDisabled));
    if (sendButton.getAttribute?.('aria-busy') !== String(preparing)) sendButton.setAttribute('aria-busy', String(preparing));
    attachButton?.toggleAttribute('disabled', messageInput.disabled || preparing || Boolean(transfer?.pendingItems));
    emojiButton?.toggleAttribute('disabled', messageInput.disabled);
  };

  const focusComposer = ({ force = false, immediate = false } = {}) => {
    const requestedFocus = document.activeElement;
    const apply = () => {
      if (!getChatId() || document.hidden || messageInput.disabled || !app.classList.contains('chat-open')) return;
      if (document.querySelector('dialog[open]')) return;
      // Sending can settle after the user has already selected another
      // message. Delayed keyboard restoration must not erase that selection.
      const selection = window.getSelection?.();
      if (!immediate && selection && !selection.isCollapsed
        && (messageArea.contains(selection.anchorNode) || messageArea.contains(selection.focusNode))) return;
      const active = document.activeElement;
      if (!immediate && active?.matches?.('.view-card[data-chat-id], .inbox-card[data-chat-id]')) return;
      if (!immediate && active && active !== document.body && active !== messageInput && active !== requestedFocus) return;
      const editingElsewhere = active && active !== document.body && active !== messageInput
        && active.matches?.('input, textarea, select, [contenteditable="true"]');
      if (!force && editingElsewhere) return;
      messageInput.focus({ preventScroll: true });
    };
    if (immediate) apply();
    else {
      window.requestAnimationFrame(apply);
      window.setTimeout(apply, 80);
    }
  };

  const dismissMobileKeyboard = () => {
    if (!mobileLayoutPreference.matches) return;
    const active = document.activeElement;
    if (active?.matches?.('input, textarea, select, [contenteditable="true"]')) active.blur();
    messageInput.blur();
  };

  // A touch on the send control must not move focus away from the composer.
  // Otherwise Android closes its IME, resizes the WebView, then reopens the IME
  // when sendMessage focuses the composer again after the async transfer.
  sendButton.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' && mobileLayoutPreference.matches
        && document.activeElement === messageInput) event.preventDefault();
  });

  const syncHotsComposerPreview = () => {
    const composer = composerRow.closest('.composer');
    let preview = composer.querySelector('[data-hots-composer-preview]');
    if (messageInput.isRich) { preview?.remove(); return; }
    const body = messageInput.value;
    const active = [...body.matchAll(/:(?:hots|takt)_[a-z]+_[a-z]+:/g)].some(([token]) => hasHotsEmoji(token));
    if (!active) { preview?.remove(); return; }
    if (!preview) {
      preview = make('div', 'hots-composer-preview'); preview.dataset.hotsComposerPreview = '';
      composer.querySelector('.composer-row').before(preview);
    }
    preview.replaceChildren(make('small', '', tr('Так будет выглядеть сообщение', 'Message preview')), messageBodyElement(body));
  };

  return { messageTextLength, syncComposerCharacterCount, syncComposerState, focusComposer, dismissMobileKeyboard, syncHotsComposerPreview };
};
})();
