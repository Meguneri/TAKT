(() => {
'use strict';

window.TaktConversationCards = ({
  list, getState, getActiveChatId, getLocale, make, tr, iconMarkup, formatTime,
  chatCardMediaPreview, captureListAvatars, reuseListAvatar, syncAttentionIndicator,
  chatShownInChats, chatListStatus, renderChatCardStatus,
}) => {
  const renderedCards = new WeakMap();

  // Three groups of five fit on the narrowest card. The tooltip and the
  // long-press menu retain the exact value, however large the conversation.
  const markLimit = 15;
  const unreadMarks = value => {
    const count = make('b', 'view-card-count unread-marks');
    const description = `${tr('Непрочитанных сообщений', 'Unread messages')}: ${value}`;
    count.setAttribute('role', 'img');
    count.setAttribute('aria-label', description);
    count.title = description;
    if (value > markLimit) count.dataset.more = '';
    for (let i = 0; i < Math.min(value, markLimit); i++) count.append(make('i'));
    return count;
  };

  const previewSignature = chat => [
    chat.last_message_id, chat.last_message, chat.last_sender_id, chat.last_sender,
    chat.last_attachment_count, chat.last_attachment, chat.last_media, chat.last_reply_to_id, chat.last_reply,
  ];

  const updateCurrentCard = (card, active) => {
    if (active && card.getAttribute('aria-current') !== 'true') card.setAttribute('aria-current', 'true');
    else if (!active && card.hasAttribute('aria-current')) card.removeAttribute('aria-current');
  };

  const placeCards = cards => {
    cards.forEach((card, index) => {
      if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
    });
    while (list.children.length > cards.length) list.lastElementChild.remove();
  };

  const renderChats = (groupsOnly = false) => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    if (!groupsOnly) syncAttentionIndicator();
    list.hidden = false;
    const state = getState();
    const chats = (state?.chats || []).filter(groupsOnly
      ? chat => chat.kind === 'group' && !chat.feed_key
      : chatShownInChats);
    const locale = getLocale();
    const existingCards = new Map([...list.querySelectorAll(':scope > .view-card[data-chat-id]')]
      .map((card) => [String(card.dataset.chatId), card]));
    let retainedAvatars;
    if (!chats.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = groupsOnly
        ? `<span>${iconMarkup('grid')}</span><strong>${tr('Пока нет групп', 'No groups yet')}</strong><p>${tr('Создайте группу — она появится здесь без отдельной сложной настройки.', 'Create a group and it will appear here without extra setup.')}</p>`
        : `<span>${iconMarkup('chat')}</span><strong>${tr('Пока нет чатов', 'No chats yet')}</strong><p>${tr('Нажмите кнопку нового чата сверху и найдите человека по логину.', 'Use the new chat button above to find someone by username.')}</p>`;
      list.replaceChildren(empty);
      return;
    }
    const cards = chats.map((chat) => {
      const listStatus = chat.saved ? null : chatListStatus(chat);
      const existing = existingCards.get(String(chat.id));
      const updatedTime = chat.saved ? '' : formatTime(chat.updated_at);
      const signature = JSON.stringify([
        'chat', locale, state?.current_user?.id, chat.kind, chat.title, chat.accent, chat.avatar, chat.peer_user_id,
        chat.saved, chat.feed_key, chat.unread_count, updatedTime, ...(chat.saved ? [] : previewSignature(chat)),
      ]);
      const className = `view-card${chat.saved ? ' is-saved' : ''}${chat.id === activeChatId ? ' is-active' : ''}${chat.unread_count ? ' has-unread' : ''}${chat.feed_key || chat.notification_mode === 'muted' ? ' has-quiet-unread' : ''}${listStatus?.typing ? ' is-peer-composing' : ''}`;
      const active = Number(chat.id) === Number(activeChatId);
      const cached = existing && renderedCards.get(existing);
      // Read receipts can remove the indicator in place before the next
      // render. Marking the same conversation unread must restore it.
      if (cached?.signature === signature && (!cached.marks || existing.contains?.(cached.marks) !== false)) {
        if (existing.className !== className) existing.className = className;
        updateCurrentCard(existing, active);
        if (cached.presence) renderChatCardStatus(cached.presence, listStatus);
        if (cached.dot) {
          const hidden = chat.kind !== 'direct' || !chat.online;
          if (cached.dot.hidden !== hidden) cached.dot.hidden = hidden;
        }
        return existing;
      }
      const card = make('article', className);
      card.tabIndex = 0;
      card.dataset.chatId = chat.id;
      card.dataset.kind = chat.kind;
      if (!retainedAvatars) retainedAvatars = captureListAvatars('.view-card');
      const avatar = reuseListAvatar(retainedAvatars, chat.id, `avatar avatar-${chat.accent || 'blue'} ${chat.saved ? 'is-saved' : chat.kind === 'group' ? 'is-group' : 'is-person'}`, chat.avatar, chat.title, chat.saved ? 0 : chat.kind === 'direct' ? chat.peer_user_id : 0);
      let dot = null;
      if (!chat.saved) {
        dot = make('span', 'online-dot');
        dot.hidden = chat.kind !== 'direct' || !chat.online;
        dot.setAttribute('aria-hidden', 'true');
        avatar.append(dot);
      }
      const copy = make('div', 'view-card-copy');
      const heading = make('div', 'view-card-heading');
      const title = make('strong', '', chat.title); title.title = chat.title;
      heading.append(title);
      let presence = null;
      if (chat.saved) {
        copy.append(heading);
      } else {
        heading.append(make('time', '', updatedTime));
        const preview = chatCardMediaPreview(chat, chat.feed_key ? tr('Ожидаем свежую подборку', 'Waiting for fresh posts') : tr('Начните разговор', 'Start a conversation'));
        presence = make('small', 'chat-card-status'); presence.dataset.chatStatus = '';
        renderChatCardStatus(presence, listStatus);
        copy.append(heading, preview, presence);
      }
      card.append(avatar, copy);
      const marks = chat.unread_count > 0 ? unreadMarks(chat.unread_count) : null;
      if (marks) heading.append(marks);
      const menu = make('button', 'view-card-menu-button');
      menu.type = 'button'; menu.dataset.action = 'chat-card-menu'; menu.dataset.chatId = chat.id;
      menu.setAttribute('aria-label', tr('Действия с диалогом', 'Chat actions'));
      menu.setAttribute('aria-haspopup', 'menu'); menu.setAttribute('aria-expanded', 'false');
      menu.innerHTML = iconMarkup('more');
      menu.hidden = Boolean(chat.saved);
      card.append(menu);
      const target = existing || card;
      updateCurrentCard(target, active);
      renderedCards.set(target, { signature, presence, dot, marks });
      if (!existing) return card;
      // Retain the card node across state refreshes so its typing glow can
      // transition in either direction instead of popping on a new element.
      existing.className = card.className;
      existing.tabIndex = card.tabIndex;
      existing.dataset.kind = card.dataset.kind;
      existing.replaceChildren(...card.childNodes);
      return existing;
    });
    placeCards(cards);
  };

  const renderSpaces = () => renderChats(true);

  return { renderChats, renderSpaces };
};
})();
