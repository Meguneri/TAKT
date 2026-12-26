(() => {
'use strict';

window.TaktInboxActions = ({
  app, list, laterDialog, tr, getState, getChatId, getMenuMessage, getLocale, getSessionGeneration,
  showToast, requestJson, openAppDialog, loadState,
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

  const markDone = async (target) => {
    const card = target.closest('.inbox-card');
    const id = Number(card?.dataset.inboxId || getState()?.inbox.find((item) => item.chat_id === getChatId())?.id);
    if (!id) { showToast(tr('Всё уже разобрано', 'Everything is already handled')); return; }
    card?.classList.add('is-resolving');
    try {
      await updateInbox(id, 'done');
      await loadState(true);
      showToast(card?.dataset.status === 'later'
        ? tr('Напоминание отменено', 'Reminder cancelled')
        : tr('Убрано из входящих. Сообщение осталось в чате.', 'Dismissed from Inbox. The message is still in the chat.'), {inbox:true});
    }
    catch (error) { card?.classList.remove('is-resolving'); showToast(error.message); }
  };

  const restoreInboxItem = (target) => {
    const id = Number(target.closest('.inbox-card')?.dataset.inboxId);
    if (id) void updateInbox(id, 'active').then(() => loadState(true)).then(() => showToast(tr('Сообщение возвращено во входящие', 'Message returned to Inbox'), {inbox:true})).catch((error) => showToast(error.message));
  };

  const clearInbox = () => {
    const activeIds = (getState()?.inbox || []).filter((item) => item.status === 'active').map((item) => item.id);
    list.querySelectorAll('.inbox-card').forEach((card) => card.classList.add('is-resolving'));
    void Promise.all(activeIds.map((id) => updateInbox(id, 'done')))
      .then(() => loadState(true)).then(() => showToast(tr('Все входящие разобраны', 'All inbox messages are handled'), {inbox:true})).catch((error) => {
        list.querySelectorAll('.inbox-card').forEach((card) => card.classList.remove('is-resolving'));
        showToast(error.message);
      });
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
