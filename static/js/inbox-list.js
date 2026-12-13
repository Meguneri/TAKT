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
    const selectedChatId = Number(selectedConversationId || items[0]?.chat_id);
    const source = filter === 'later' && selectedConversationId ? getSourceResultsContext() : null;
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
      const avatar = reuseListAvatar(retainedAvatars, item.chat_id, `avatar avatar-${item.accent || 'blue'}`, item.avatar, item.title, item.peer_user_id);
      const main = make('div', 'card-main');
      const heading = make('div', 'card-heading');
      heading.append(make('strong', '', item.title), make('time', '', formatTime(item.created_at)));
      main.append(heading, make('p', '', item.body ? messageSummaryText(item) : tr('Новое событие', 'New event')));
      const actions = make('div', 'quick-actions');
      const done = make('button', '', tr('Готово', 'Done'));
      done.type = 'button'; done.dataset.action = 'done';
      if (item.status === 'later') {
        const messageId = Number(item.message_id);
        if (Number.isSafeInteger(messageId) && messageId > 0) card.dataset.inboxMessageId = String(messageId);
        const reminder = make('div', 'context-line');
        reminder.append(make('span', '', `${tr('Напомним', 'Reminder')}: ${formatReminder(item.remind_at)}`));
        if (item.note) reminder.append(make('span', '', tr('Есть личная заметка', 'Has a private note')));
        main.append(reminder);
        const restore = make('button', 'primary-mini', tr('Вернуть сейчас', 'Restore now'));
        restore.type = 'button'; restore.dataset.action = 'restore';
        actions.append(restore, done);
      } else {
        const reply = make('button', 'primary-mini', tr('Ответить', 'Reply'));
        reply.type = 'button'; reply.dataset.action = 'reply';
        const later = make('button', '', tr('Позже', 'Later'));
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
        make('strong', '', isCaughtUp ? tr('Новых входящих нет', 'No new messages') : tr('Здесь пока пусто', 'Nothing here yet')),
        make('p', '', isCaughtUp
          ? tr('Новые сообщения появятся здесь и исчезнут после прочтения.', 'New messages appear here and leave after you read them.')
          : filter === 'later' ? tr('Отложенные сообщения появятся в этом разделе.', 'Reminded messages will appear here.') : tr('Для этого фильтра нет сообщений.', 'There are no messages for this filter.'))
      );
      nextCards.push(empty);
    }
    list.replaceChildren(...nextCards);
    attention.hidden = true;
    filterRow.hidden = filterCounts.all === 0 && filterCounts.later === 0;
    list.hidden = false;
    caughtUp.hidden = true;
    const count = attention.querySelector('.summary-ring strong');
    if (count) count.textContent = String(filterCounts.all);
    syncAttentionIndicator(filterCounts.all);
    app.querySelectorAll('[data-filter]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.filter === filter);
      button.setAttribute('aria-selected', String(button.dataset.filter === filter));
      const filterCount = button.querySelector('[data-filter-count]');
      if (filterCount) filterCount.textContent = String(filterCounts[button.dataset.filter] || 0);
    });
  };

  return { renderInbox };
};
})();
