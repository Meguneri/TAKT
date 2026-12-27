(() => {
'use strict';

window.TaktInlineMessageEdit = ({
  getState, getActiveChatId, messageArea, messagesById, mobileLayoutPreference, messageTextLength, messageTextLimit,
  messageBodyElement, messageRow, enqueueOutboxOperation, releaseConversationEnd, closeFloatingMenus, make, tr, iconMarkup, showToast,
}) => {
  let editingMessageId = null;

  const resizeInlineMessageEditor = (input) => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(220, Math.max(54, input.scrollHeight))}px`;
    input.style.overflowY = input.scrollHeight > 220 ? 'auto' : 'hidden';
  };

  // Small text-only journals are separate from the evictable conversation DOM
  // and ordinary composer drafts. Save synchronously before a mobile process
  // can be suspended; never copy another account's record into the editor.
  const inlineMessageDrafts = new Map();
  const inlineMessageDraftUsers = new Set();
  const editAllowed = (chatId, messageId, eventsAfter) => {
    const chats = getState()?.chats;
    if (!chats) return true;
    const chat = chats.find(item => Number(item.id) === Number(chatId));
    return Boolean(chat && !chat.read_only && chat.current_role !== 'restricted'
      && Number(messageId) > Number(chat.history_after || 0)
      && Number(eventsAfter || 0) === Number(chat.events_after || 0));
  };
  const inlineMessageDraftKey = (userId, chatId, messageId) => `takt.message-edit.${userId}:${chatId}:${messageId}`;
  const readInlineMessageDraft = (chatId, messageId = null) => {
    const userId = Number(getState()?.current_user?.id);
    if (!userId || !Number(chatId)) return null;
    if (!inlineMessageDraftUsers.has(userId)) {
      inlineMessageDraftUsers.add(userId);
      try {
        const prefix = `takt.message-edit.${userId}:`;
        for (let index = 0; index < localStorage.length; index++) {
          const key = localStorage.key(index);
          if (!key?.startsWith(prefix)) continue;
          try {
            const draft = JSON.parse(localStorage.getItem(key));
            if (draft?.userId !== userId || !Number.isSafeInteger(draft.chatId) || draft.chatId <= 0
              || !Number.isSafeInteger(draft.messageId) || draft.messageId <= 0 || typeof draft.body !== 'string'
              || typeof draft.originalBody !== 'string' || draft.body.length > 100000
              || key !== inlineMessageDraftKey(userId, draft.chatId, draft.messageId)) continue;
            inlineMessageDrafts.set(key, draft);
          } catch { /* A malformed record must not prevent opening other chats. */ }
        }
      } catch { /* The in-memory copy still survives conversation eviction. */ }
    }
    const id = Number(chatId);
    if (messageId) {
      const draft = inlineMessageDrafts.get(inlineMessageDraftKey(userId, id, messageId));
      return draft && editAllowed(id, messageId, draft.eventsAfter) ? draft : null;
    }
    let latest = null;
    for (const draft of inlineMessageDrafts.values()) {
      if (draft.userId === userId && draft.chatId === id && (!latest || draft.updatedAt > latest.updatedAt)
          && editAllowed(id, draft.messageId, draft.eventsAfter)) latest = draft;
    }
    return latest;
  };
  const writeInlineMessageDraft = (draft) => {
    if (!draft || draft.userId !== Number(getState()?.current_user?.id)) return;
    const key = inlineMessageDraftKey(draft.userId, draft.chatId, draft.messageId);
    inlineMessageDrafts.set(key, draft);
    try { localStorage.setItem(key, JSON.stringify(draft)); }
    catch {
      if (!writeInlineMessageDraft.warned) showToast(tr('Правка сохранена до закрытия приложения: хранилище недоступно.', 'This edit is saved until the app closes: storage is unavailable.'));
      writeInlineMessageDraft.warned = true;
    }
  };
  const captureInlineMessageDraft = (form) => {
    if (!form?.isConnected || form.dataset.editClosed === 'true' || form.dataset.saving === 'true'
      || Number(form.dataset.editOwner) !== Number(getState()?.current_user?.id)
      || !editAllowed(form.dataset.chatId, form.dataset.messageId, form.dataset.eventsAfter)) return null;
    const input = form.querySelector('.inline-message-edit-input');
    if (!input) return null;
    const previous = readInlineMessageDraft(Number(form.dataset.chatId), Number(form.dataset.messageId));
    const draft = { ...previous, userId: Number(form.dataset.editOwner), chatId: Number(form.dataset.chatId),
      eventsAfter: Number(form.dataset.eventsAfter || 0),
      messageId: Number(form.dataset.messageId), originalBody: form.dataset.originalBody || '', body: input.value,
      selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, selectionDirection: input.selectionDirection,
      updatedAt: Date.now() };
    if (previous && ['originalBody', 'body', 'selectionStart', 'selectionEnd', 'selectionDirection'].every(key => previous[key] === draft[key])) return previous;
    writeInlineMessageDraft(draft);
    return draft;
  };
  const removeInlineMessageDraft = (draft) => {
    if (!draft || draft.userId !== Number(getState()?.current_user?.id)) return;
    const key = inlineMessageDraftKey(draft.userId, draft.chatId, draft.messageId);
    inlineMessageDrafts.delete(key);
    try { localStorage.removeItem(key); } catch {}
  };
  const markInlineMessageDraftDeleted = (chatId, messageId) => {
    const draft = readInlineMessageDraft(chatId, messageId);
    if (draft) writeInlineMessageDraft({ ...draft, deleted: true });
  };
  const restoreInlineMessageDraft = (chatId, { focus = false } = {}) => {
    if (Number(getActiveChatId()) !== Number(chatId)) return;
    const draft = readInlineMessageDraft(chatId);
    if (!draft) { messageArea.querySelector('.inline-edit-recovery')?.remove(); return; }
    const form = messageArea.querySelector('[data-inline-message-editor]');
    if (form?.dataset.messageId === String(draft.messageId)) {
      syncInlineMessageEditConflict(form);
      return;
    }
    messageArea.querySelector('.inline-edit-recovery')?.remove();
    const message = messagesById.get(String(draft.messageId));
    if (message && isEditableOwnMessage(message) && !draft.deleted) startInlineMessageEdit(message, { draft, focus });
    else {
      cancelInlineMessageEdit({ discard: false });
      const recovery = make('div', 'inline-edit-recovery');
      recovery.setAttribute('role', 'region');
      recovery.setAttribute('aria-label', tr('Сохранённая правка', 'Saved edit'));
      recovery.append(make('strong', '', tr('Сохранённая правка', 'Saved edit')), make('div', 'message-body'));
      messageArea.append(recovery);
      startInlineMessageEdit({ id: draft.messageId, chat_id: draft.chatId, body: draft.originalBody }, { draft, focus: false, recovery });
    }
  };
  const syncInlineMessageEditConflict = (form) => {
    const current = messagesById.get(form.dataset.messageId);
    const draft = readInlineMessageDraft(Number(form.dataset.chatId), Number(form.dataset.messageId));
    const unavailable = draft?.deleted || !isEditableOwnMessage(current);
    const conflict = unavailable || current.body !== form.dataset.originalBody;
    form.dataset.conflict = conflict ? 'true' : 'false';
    const notice = form.querySelector('[data-inline-message-conflict]');
    notice.hidden = !conflict;
    notice.querySelector('span').textContent = unavailable
      ? tr('Исходное сообщение недоступно. Ваша правка сохранена — её можно скопировать.', 'The original message is unavailable. Your edit is saved and can be copied.')
      : tr('Сообщение изменено на другом устройстве. Ваша правка сохранена.', 'This message changed on another device. Your edit is saved.');
    notice.querySelector('[data-inline-accept-latest]').hidden = unavailable;
    const latest = notice.querySelector('[data-inline-latest-text]');
    latest.hidden = unavailable;
    latest.textContent = unavailable ? '' : current.body;
    form.querySelector('button[type="submit"]').disabled = Boolean(conflict);
  };

  const cancelInlineMessageEdit = ({ restoreFocus = false, discard = true } = {}) => {
    const editor = messageArea.querySelector('[data-inline-message-editor]');
    if (!editor) { editingMessageId = null; return; }
    const draft = captureInlineMessageDraft(editor);
    // Removing a focused textarea can synchronously blur it while still connected.
    // Retire the form before deletion so that blur/select cannot recreate the draft.
    editor.dataset.editClosed = 'true';
    if (discard) removeInlineMessageDraft(draft);
    const row = editor.closest('.message-row');
    const message = messagesById.get(String(editor.dataset.messageId));
    editor.replaceWith(messageBodyElement(message?.body ?? editor.dataset.originalBody ?? ''));
    row?.classList.remove('is-editing');
    messageArea.querySelector('.inline-edit-recovery')?.remove();
    editingMessageId = null;
    if (restoreFocus && !mobileLayoutPreference.matches) {
      row?.querySelector('[data-action="message-menu"]')?.focus({ preventScroll: true });
    }
  };

  const saveInlineMessageEdit = (form) => {
    if (!form || form.dataset.saving === 'true') return;
    if (Number(form.dataset.editOwner) !== Number(getState()?.current_user?.id)) return;
    if (!editAllowed(form.dataset.chatId, form.dataset.messageId, form.dataset.eventsAfter)) return;
    syncInlineMessageEditConflict(form);
    if (form.dataset.conflict === 'true') return;
    const input = form.querySelector('.inline-message-edit-input');
    const errorBox = form.querySelector('[data-inline-message-error]');
    const body = input.value.trim();
    if (!body || messageTextLength(body) > messageTextLimit) {
      errorBox.textContent = tr('Текст должен содержать от 1 до 12000 символов', 'Text must contain 1 to 12000 characters');
      errorBox.hidden = false;
      input.focus();
      return;
    }
    const messageId = Number(form.dataset.messageId);
    const current = messagesById.get(String(messageId));
    if (!current) { cancelInlineMessageEdit(); return; }
    if (body === current.body) { cancelInlineMessageEdit({ restoreFocus: true }); return; }
    const draft = captureInlineMessageDraft(form);
    removeInlineMessageDraft(draft);
    form.dataset.saving = 'true';
    form.setAttribute('aria-busy', 'true');
    form.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    const chatId = Number(current.chat_id || getActiveChatId());
    const row = form.closest('.message-row');
    const showIdentity = row?.dataset.messageGroupStart !== 'false';
    const optimistic = { ...current, body, edited_at: new Date().toISOString() };
    messagesById.set(String(messageId), optimistic);
    editingMessageId = null;
    if (row) row.replaceWith(messageRow(optimistic, getState()?.chats.find((chat) => chat.id === chatId)?.kind || 'direct', showIdentity));
    void enqueueOutboxOperation({
      key: `edit-${messageId}`, chatId, method: 'PATCH', url: `/api/messages/${messageId}`,
      payload: { body }, operation: 'edit',
    }).catch((error) => {
      writeInlineMessageDraft(draft);
      restoreInlineMessageDraft(chatId);
      showToast(error.message);
    });
  };

  const isEditableOwnMessage = (message) => Boolean(
    message?.mine && !message.pending && !message.failed && !message.deleted
      && !getState()?.chats?.some(chat => chat.current_role === 'restricted'
        && Number(chat.id) === Number(message.chat_id || getActiveChatId()))
      && message.kind !== 'system' && message.kind !== 'voice' && !Boolean(message.media)
      && String(message.body || '').trim(),
  );

  const startInlineMessageEdit = (message, { draft = null, focus = true, recovery = null } = {}) => {
    if (!isEditableOwnMessage(message) && !recovery) return false;
    const messageId = Number(message.id);
    const row = recovery || messageArea.querySelector(`[data-message-id="${messageId}"]`);
    const bodyElement = row?.querySelector('.message-body');
    if (!row || !bodyElement) return false;
    if (focus) closeFloatingMenus();
    if (!recovery) cancelInlineMessageEdit({ discard: false });
    if (!draft) draft = readInlineMessageDraft(Number(message.chat_id || getActiveChatId()), messageId);
    const form = make('form', 'inline-message-editor');
    form.dataset.inlineMessageEditor = '';
    form.dataset.messageId = String(messageId);
    form.dataset.originalBody = draft?.originalBody ?? message.body ?? '';
    form.dataset.chatId = String(message.chat_id || getActiveChatId());
    const chat = getState()?.chats?.find(item => Number(item.id) === Number(form.dataset.chatId));
    form.dataset.eventsAfter = String(chat?.events_after || 0);
    form.dataset.editOwner = String(getState()?.current_user?.id || '');
    form.setAttribute('aria-label', tr('Изменить текст', 'Edit text'));
    let input = make('textarea', 'inline-message-edit-input');
    input.value = draft?.body ?? message.body ?? '';
    input.rows = 2;
    input.setAttribute('aria-label', tr('Текст', 'Text'));
    const error = make('small', 'inline-message-edit-error');
    error.dataset.inlineMessageError = '';
    error.hidden = true;
    const conflict = make('div', 'inline-message-edit-conflict');
    conflict.dataset.inlineMessageConflict = ''; conflict.hidden = true; conflict.setAttribute('role', 'status');
    const latest = make('blockquote', ''); latest.dataset.inlineLatestText = '';
    const accept = make('button', '', tr('Заменить моей правкой', 'Replace with my edit'));
    accept.type = 'button'; accept.dataset.inlineAcceptLatest = '';
    accept.addEventListener('click', () => {
      const current = messagesById.get(String(messageId));
      if (!isEditableOwnMessage(current) || Number(form.dataset.editOwner) !== Number(getState()?.current_user?.id)) return;
      form.dataset.originalBody = current.body;
      captureInlineMessageDraft(form); syncInlineMessageEditConflict(form);
    });
    const copy = make('button', '', tr('Скопировать правку', 'Copy my edit')); copy.type = 'button';
    copy.addEventListener('click', () => void Promise.resolve().then(() => navigator.clipboard.writeText(input.isRich ? input.plainValue : input.value))
      .then(() => showToast(tr('Правка скопирована', 'Edit copied'))).catch(() => { input.focus(); input.select(); }));
    conflict.append(make('span'), latest, accept, copy);
    const footer = make('div', 'inline-message-edit-footer');
    footer.append(make('span', 'inline-message-edit-hint', mobileLayoutPreference.matches
      ? tr('Сохраните кнопкой справа', 'Use the button on the right to save')
      : tr('Enter — сохранить · Shift+Enter — новая строка', 'Enter to save · Shift+Enter for a new line')));
    const actions = make('span', 'inline-message-edit-actions');
    const cancel = make('button', 'inline-message-edit-cancel');
    cancel.type = 'button'; cancel.dataset.action = 'inline-edit-cancel'; cancel.innerHTML = iconMarkup('close');
    cancel.setAttribute('aria-label', tr('Отменить редактирование', 'Cancel editing'));
    cancel.title = tr('Отмена', 'Cancel');
    const save = make('button', 'inline-message-edit-save');
    save.type = 'submit'; save.innerHTML = iconMarkup('check');
    save.setAttribute('aria-label', tr('Сохранить изменения', 'Save changes'));
    save.title = tr('Сохранить', 'Save');
    actions.append(cancel, save); footer.append(actions);
    form.append(input, error, conflict, footer);
    input = window.TaktRichEditor?.upgrade(input) || input;
    globalThis.TaktTextFormatting?.bind(input, {notify: showToast, owner: () => `${Number(getState()?.current_user?.id)}:${Number(getActiveChatId())}:edit:${messageId}`});
    form.addEventListener('submit', (event) => { event.preventDefault(); saveInlineMessageEdit(form); });
    let inlineIsComposing = false;
    let inlineCompositionEndedAt = 0;
    input.addEventListener('compositionstart', () => { inlineIsComposing = true; });
    input.addEventListener('compositionend', () => { inlineIsComposing = false; inlineCompositionEndedAt = Date.now(); });
    input.addEventListener('input', () => {
      captureInlineMessageDraft(form);
      const count = messageTextLength(input.value);
      error.textContent = count > messageTextLimit ? tr('Сообщение длиннее 12000 символов', 'The message is longer than 12000 characters') : '';
      error.hidden = count <= messageTextLimit;
      resizeInlineMessageEditor(input);
    });
    input.addEventListener('select', () => captureInlineMessageDraft(form));
    input.addEventListener('blur', () => captureInlineMessageDraft(form));
    input.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      const compositionJustEnded = Date.now() - inlineCompositionEndedAt < 80;
      if (inlineIsComposing || event.isComposing || event.keyCode === 229 || compositionJustEnded) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); cancelInlineMessageEdit({ restoreFocus: true }); return; }
      if (event.key === 'Enter' && !event.shiftKey && !mobileLayoutPreference.matches) {
        event.preventDefault(); event.stopImmediatePropagation(); form.requestSubmit();
      }
    }, true);
    bodyElement.replaceWith(form);
    row.classList.add('is-editing');
    editingMessageId = messageId;
    if (draft) input.setSelectionRange(draft.selectionStart ?? input.value.length, draft.selectionEnd ?? input.value.length, draft.selectionDirection || 'none');
    captureInlineMessageDraft(form);
    syncInlineMessageEditConflict(form);
    window.requestAnimationFrame(() => {
      if (!input.isConnected || editingMessageId !== messageId) return;
      resizeInlineMessageEditor(input);
      if (!focus) return;
      releaseConversationEnd();
      // Do not move the caret after a fast tap, paste or accessibility action
      // has already focused and changed the editor in this same frame.
      if (document.activeElement !== input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(draft?.selectionStart ?? input.value.length, draft?.selectionEnd ?? input.value.length, draft?.selectionDirection || 'none');
      }
      row.scrollIntoView({ block: 'nearest' });
    });
    return true;
  };

  const latestEditableOwnMessage = () => {
    const rows = messageArea.querySelectorAll('.message-row[data-message-id]');
    for (let index = rows.length - 1; index >= 0; index--) {
      const message = messagesById.get(rows[index].dataset.messageId);
      if (isEditableOwnMessage(message)) return message;
    }
    return null;
  };

  const resetInlineEditDrafts = (userId) => {
    for (const [key, draft] of inlineMessageDrafts) if (draft.userId === userId) inlineMessageDrafts.delete(key);
    inlineMessageDraftUsers.delete(userId);
  };

  return { readInlineMessageDraft, captureInlineMessageDraft, markInlineMessageDraftDeleted, restoreInlineMessageDraft,
    cancelInlineMessageEdit, isEditableOwnMessage, startInlineMessageEdit, latestEditableOwnMessage, resetInlineEditDrafts };
};
})();
