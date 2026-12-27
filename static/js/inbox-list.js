(() => {
'use strict';

window.TaktInboxList = ({
  app, list, attention, filterRow, caughtUp, getState, getInboxFilter, getActiveChatId, getSourceResultsContext,
  make, tr, formatTime, formatReminder, messageSummaryText, iconMarkup,
  captureListAvatars, reuseListAvatar, syncAttentionIndicator,
}) => {
  const renderInbox = () => {
    list.removeAttribute('aria-busy');
    const filter = getInboxFilter();
    const selectedConversationId = getActiveChatId();
    const filterCounts = { all: 0, reply: 0, later: 0 };
    const items = [];
    for (const item of getState()?.inbox || []) {
      if (item.status === 'active') {
        filterCounts.all++;
        if (item.kind === 'reply') filterCounts.reply++;
        if (filter === 'all' || filter === item.kind && filter !== 'later') items.push(item);
      } else if (item.status === 'later') {
        filterCounts.later++;
        if (filter === 'later') items.push(item);
      }
    }
    const retainedAvatars = captureListAvatars('.inbox-card');
    const nextCards = [];
    const selectedChatId = Number(selectedConversationId);
    const source = selectedConversationId ? getSourceResultsContext?.() : null;
    const inSelectedChat = (item) => Number(item.chat_id) === selectedChatId;
    const focused = source?.kind === 'inbox' && source.chatId === selectedChatId
      ? items.find(item => inSelectedChat(item) && Number(item.message_id) === source.messageId) : null;
    const selected = focused || items.find(inSelectedChat);
    items.forEach((item) => {
      const card = make('article', `inbox-card${item === selected ? ' is-active' : ''}`);
      card.tabIndex = 0;
      if (item === selected && selectedConversationId) card.setAttribute('aria-current', 'true');
      card.dataset.chatId = item.chat_id;
      card.dataset.inboxId = item.id;
      card.dataset.kind = item.kind;
      card.dataset.status = item.status;
      if (item.status === 'active') card.dataset.inboxRevision = String(item.message_id ?? '');
      const avatar = reuseListAvatar(retainedAvatars, item.chat_id, `avatar avatar-${item.accent || 'blue'}`, item.avatar, item.title, item.peer_user_id);
      const main = make('div', 'card-main');
      const heading = make('div', 'card-heading');
      heading.append(make('strong', '', item.title), make('time', '', formatTime(item.created_at)));
      const summary = item.body ? messageSummaryText(item) : tr('Новое событие', 'New event');
      const author = item.chat_kind === 'group' && item.sender ? item.sender + ' · ' : '';
      main.append(heading, make('p', '', author + summary));
      const actions = make('div', 'quick-actions');
      const done = make('button', '', item.status === 'later' ? tr('Отменить', 'Cancel') : tr('Убрать', 'Dismiss'));
      done.title = item.status === 'later'
        ? tr('Отменить напоминание. Сообщение останется в чате.', 'Cancel the reminder. The message stays in the chat.')
        : tr('Убрать из входящих. Сообщение останется в чате.', 'Dismiss from Inbox. The message stays in the chat.');
      done.setAttribute('aria-label', done.title);
      done.type = 'button'; done.dataset.action = 'done';
      if (item.status === 'later' || item.kind === 'reminder') {
        const messageId = Number(item.message_id);
        if (Number.isSafeInteger(messageId) && messageId > 0) card.dataset.inboxMessageId = String(messageId);
        const reminder = make('div', 'context-line');
        const label = tr('Напоминание', 'Reminder');
        reminder.append(make('span', '', item.status === 'later' ? `${label} · ${formatReminder(item.remind_at)}` : label));
        main.append(reminder);
      }
      if (item.note) {
        // Private text stays folded on the shared list, including after restore.
        const note = make('details', 'inbox-note');
        note.append(make('summary', '', tr('Личная заметка', 'Private note')), make('p', '', item.note));
        main.append(note);
      }
      if (item.status === 'later') {
        const restore = make('button', 'primary-mini', tr('Вернуть сейчас', 'Restore now'));
        restore.type = 'button'; restore.dataset.action = 'restore';
        actions.append(restore, done);
      } else {
        const reply = make('button', 'primary-mini', tr('Ответить', 'Reply'));
        reply.type = 'button'; reply.dataset.action = 'reply';
        const later = make('button', '', tr('Напомнить', 'Remind me'));
        later.type = 'button'; later.dataset.action = 'later';
        actions.append(reply, later, done);
      }
      main.append(actions);
      card.append(avatar, main);
      nextCards.push(card);
    });
    if (!items.length) {
      const empty = make('div', 'empty-state');
      const emptyIcon = make('span');
      emptyIcon.innerHTML = iconMarkup(filter === 'later' ? 'bell' : 'inbox');
      const isCaughtUp = filter === 'all' && filterCounts.all === 0;
      empty.append(
        emptyIcon,
        make('strong', '', isCaughtUp ? tr('Во входящих пока пусто', 'Your inbox is empty') : filter === 'later' ? tr('Нет напоминаний', 'No reminders') : tr('Нет сообщений к ответу', 'No messages to reply to')),
        make('p', '', isCaughtUp
          ? tr('Здесь появятся личные сообщения, ответы и упоминания.', 'Direct messages, replies and mentions will appear here.')
          : filter === 'later' ? tr('Нажмите «Напомнить» под сообщением во входящих и выберите время.', 'Choose “Remind me” under an inbox message and pick a time.')
            : tr('Остальные сообщения можно посмотреть в разделе «Новые».', 'See other messages in New.'))
      );
      nextCards.push(empty);
    }
    list.replaceChildren(...nextCards);
    attention.hidden = true;
    filterRow.hidden = false;
    const guide = app.querySelector('[data-inbox-guide]');
    if (guide) {
      guide.hidden = !items.length;
      const clear = guide.querySelector('[data-action="clear-all"]');
      clear.hidden = filter !== 'all' || filterCounts.all < 2;
      clear.textContent = tr('Разобрать', 'Clear');
      guide.querySelector('[data-inbox-guide-text]').textContent = !clear.hidden
        ? tr('Сообщения останутся в чатах.', 'Messages stay in their chats.')
        : filter === 'later'
          ? tr('Когда придёт время, сообщение вернётся в «Новые».', 'When the reminder is due, the message returns to New.')
          : filter === 'reply'
            ? tr('Нажмите «Ответить», чтобы открыть чат с цитатой.', 'Choose Reply to quote the message in the chat.')
            : items.some(item => item.kind === 'reminder')
              ? tr('Напоминания остаются здесь, пока вы не нажмёте «Убрать».', 'Reminders stay here until you choose Dismiss.')
              : tr('Личные сообщения, ответы и упоминания. «Убрать» скроет карточку только здесь.', 'Direct messages, replies and mentions. Dismiss hides the card only here.');
    }
    list.hidden = false;
    caughtUp.hidden = true;
    const count = attention.querySelector('.summary-ring strong');
    if (count) count.textContent = String(filterCounts.all);
    syncAttentionIndicator(filterCounts.all);
    app.querySelectorAll('[data-filter]').forEach((button) => {
      // Most accounts receive only items of kind "reply". Two identical
      // tabs are confusing. Keep an active filter reachable while it drains.
      button.hidden = button.dataset.filter === 'reply' && filter !== 'reply'
        && (!filterCounts.reply || filterCounts.reply === filterCounts.all);
      button.classList.toggle('is-active', button.dataset.filter === filter);
      button.setAttribute('aria-selected', String(button.dataset.filter === filter));
      const filterCount = button.querySelector('[data-filter-count]');
      if (filterCount) {
        const count = filterCounts[button.dataset.filter] || 0;
        filterCount.textContent = String(count);
        filterCount.hidden = count === 0;
      }
    });
  };

  return { renderInbox };
};
})();
