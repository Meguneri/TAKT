(() => {
'use strict';

window.TaktInboxActions = ({
  app, list, laterDialog, tr, getState, getChatId, getMenuMessage, getLocale, getSessionGeneration,
  showToast, requestJson, openAppDialog, requestAppConfirmation, loadState,
}) => {
  const attentionBadges = app.querySelectorAll('[data-attention-badge]');
  const syncAttentionIndicator = (count) => {
    if (count === undefined) {
      count = 0;
      for (const item of getState()?.inbox || []) if (item.status === 'active') count++;
    }
    const text = String(count);
    const hidden = count === 0;
    for (const badge of attentionBadges) {
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.hidden !== hidden) badge.hidden = hidden;
    }
  };

  const closeReadInboxItems = (chatId, readThrough) => {
    for (const item of getState()?.inbox || []) {
      if (item.chat_id === chatId && item.status === 'active' && item.kind !== 'reminder' && Number(item.message_id || 0) <= readThrough) item.status = 'done';
    }
    syncAttentionIndicator();
  };

  const formatReminder = (value) => {
    if (!value) return '';
    if (value.startsWith('next-session:')) return tr('при следующем открытии Такта', 'when Takt opens again');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(getLocale(), {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    }).format(date);
  };

  const reminderFromOption = (option) => {
    const now = new Date();
    if (option.dataset.laterNextSession === 'true') {
      return `next-session:${now.toISOString()}`;
    }
    const target = new Date(now);
    if (option.dataset.laterMinutes) {
      // A relative delay stays thirty minutes even across a clock change.
      target.setTime(now.getTime() + Number(option.dataset.laterMinutes) * 60000);
    } else if (option.dataset.laterTime === 'evening') {
      target.setHours(19, 0, 0, 0);
      if (target <= now) target.setDate(target.getDate() + 1);
    } else if (option.dataset.laterTime === 'tomorrow') {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 0, 0, 0);
    } else {
      return null;
    }
    return target.toISOString();
  };

  const updateInbox = (itemId, status, note = '', remindAt = '') => requestJson(`/api/inbox/${itemId}`, {
    method: 'PATCH', body: JSON.stringify({ status, note, remind_at: remindAt })
  });

  let pendingInboxId = null;
  let pendingLaterMessageId = null;
  let reminderOwner = 0;

  const openLater = (target) => {
    const card = target.closest('.inbox-card');
    pendingLaterMessageId = Number(target.closest('.message-row')?.dataset.messageId || getMenuMessage()?.id || 0) || null;
    const items = getState()?.inbox || [];
    const matchingInbox = pendingLaterMessageId ? items.find((item) => Number(item.message_id) === pendingLaterMessageId) : null;
    pendingInboxId = Number(card?.dataset.inboxId || matchingInbox?.id || (!pendingLaterMessageId && items.find((item) => item.chat_id === getChatId())?.id));
    if (!pendingInboxId && !pendingLaterMessageId) { showToast(tr('Для этого сообщения напоминание уже не нужно', 'This message no longer needs a reminder')); return; }
    const item = matchingInbox?.id === pendingInboxId ? matchingInbox : items.find((candidate) => candidate.id === pendingInboxId);
    app.querySelector('[data-later-note]').value = item?.note || '';
    // Show calendar dates even when the next evening falls on another day.
    for (const option of laterDialog.querySelectorAll('[data-later-option]')) {
      const time = option.querySelector('small');
      if (time) time.textContent = formatReminder(reminderFromOption(option));
    }
    reminderOwner = getSessionGeneration();
    openAppDialog(laterDialog);
  };

  const dismissActive = async (id, messageId) => {
    try {
      await requestJson(`/api/inbox/${id}`, {
        method:'PATCH', body:JSON.stringify({status:'done', expected_status:'active', expected_message_id:messageId}),
      });
      return true;
    } catch (error) {
      if (error.status === 409 && error.code === 'INBOX_STATUS_CHANGED') return false;
      throw error;
    }
  };
  const inboxChanged = () => tr('Новые и изменённые записи остались во входящих', 'New and changed items are still in Inbox');
  const markDone = async (target) => {
    const owner = getSessionGeneration();
    const card = target.closest('.inbox-card');
    const item = card ? null : getState()?.inbox.find((item) => item.chat_id === getChatId() && item.status === 'active');
    const id = Number(card?.dataset.inboxId || item?.id);
    if (!id) { showToast(tr('Всё уже разобрано', 'Everything is already handled')); return; }
    const cancel = card?.dataset.status === 'later';
    const messageId = card ? Number(card.dataset.inboxRevision) || null : item.message_id ?? null;
    card?.classList.add('is-resolving');
    try {
      const handled = cancel ? await updateInbox(id, 'done') : await dismissActive(id, messageId);
      if (owner !== getSessionGeneration()) return;
      await loadState(true);
      if (owner !== getSessionGeneration()) return;
      const message = cancel ? tr('Напоминание отменено', 'Reminder cancelled')
        : handled ? tr('Убрано из входящих. Сообщение осталось в чате.', 'Dismissed from Inbox. The message is still in the chat.')
          : inboxChanged();
      showToast(message, {inbox:true});
    } catch (error) {
      if (owner === getSessionGeneration()) showToast(error.message);
    } finally {
      card?.classList.remove('is-resolving');
    }
  };

  const restoreInboxItem = (target) => {
    const id = Number(target.closest('.inbox-card')?.dataset.inboxId);
    if (id) void updateInbox(id, 'active').then(() => loadState(true)).then(() => showToast(tr('Сообщение возвращено во входящие', 'Message returned to Inbox'), {inbox:true})).catch((error) => showToast(error.message));
  };

  let clearingOwner = null;
  const clearInbox = async () => {
    const owner = getSessionGeneration();
    if (owner === clearingOwner) return;
    const snapshot = (getState()?.inbox || []).filter(item => item.status === 'active')
      .map(item => ({id:item.id, messageId:item.message_id ?? null}));
    if (!snapshot.length) { showToast(tr('Всё уже разобрано', 'Everything is already handled')); return; }
    clearingOwner = owner;
    const cards = [];
    try {
      const accepted = await requestAppConfirmation({
        title: tr('Разобрать все новые входящие?', 'Clear all new inbox items?'),
        message: tr('Отложенные останутся во входящих. Сообщения сохранятся в чатах.', 'Snoozed items stay in Inbox. Messages stay in their chats.'),
        acceptLabel: tr('Разобрать', 'Clear'), cancelLabel: tr('Отмена', 'Cancel'),
      });
      if (!accepted || owner !== getSessionGeneration()) return;
      const ids = new Map(snapshot.map(({id,messageId}) => [id,messageId]));
      for (const card of list.querySelectorAll('.inbox-card')) {
        if (card.dataset.status !== 'active' || ids.get(Number(card.dataset.inboxId)) !== (Number(card.dataset.inboxRevision) || null)) continue;
        cards.push(card);
        card.classList.add('is-resolving');
      }
      let changed = false;
      let failure;
      // Reconcile even a partially completed batch before reporting an error.
      for (let i = 0; i < snapshot.length; i += 4) {
        const results = await Promise.allSettled(snapshot.slice(i,i+4).map(({id,messageId}) => dismissActive(id,messageId)));
        if (owner !== getSessionGeneration()) return;
        changed = changed || results.some(result => result.status === 'fulfilled' && !result.value);
        failure = results.find(result => result.status === 'rejected');
        if (failure) break;
      }
      await loadState(true);
      if (owner !== getSessionGeneration()) return;
      if (failure) throw failure.reason;
      const remaining = changed || getState()?.inbox?.some(item => item.status === 'active');
      showToast(remaining ? inboxChanged() : tr('Все входящие разобраны', 'All inbox messages are handled'), {inbox:true});
    } catch (error) {
      if (owner === getSessionGeneration()) showToast(error.message);
    } finally {
      cards.forEach(card => card.classList.remove('is-resolving'));
      if (clearingOwner === owner) clearingOwner = null;
    }
  };

  const saveReminder = (laterOption) => {
    if (reminderOwner !== getSessionGeneration() || (!pendingInboxId && !pendingLaterMessageId)) return;
    const note = app.querySelector('[data-later-note]').value.trim();
    const reminder = reminderFromOption(laterOption);
    if (!reminder) { showToast(tr('Не удалось определить время напоминания', 'Could not determine the reminder time')); return; }
    laterDialog.close();
    const operation = pendingInboxId
      ? updateInbox(pendingInboxId, 'later', note, reminder)
      : requestJson(`/api/messages/${pendingLaterMessageId}/later`, { method: 'POST', body: JSON.stringify({ note, remind_at: reminder }) });
    void operation
      .then(() => loadState(true))
      .then(() => showToast(`${tr('Напоминание', 'Reminder')} · ${formatReminder(reminder)}`))
      .catch((error) => showToast(error.message));
    pendingInboxId = null; pendingLaterMessageId = null;
  };

  return { syncAttentionIndicator, closeReadInboxItems, formatReminder, openLater, markDone, restoreInboxItem, clearInbox, saveReminder };
};
})();
