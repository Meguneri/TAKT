(() => {
'use strict';

window.TaktConversationCards = ({
  list, getState, getActiveChatId, getLocale, make, tr, iconMarkup, formatTime,
  chatCardMediaPreview, captureListAvatars, reuseListAvatar, syncAttentionIndicator,
  chatShownInChats, chatListStatus, renderChatCardStatus,
}) => {
  const renderedCards = new WeakMap();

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

  const renderChats = () => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    syncAttentionIndicator();
    list.hidden = false;
    const state = getState();
    const chats = (state?.chats || []).filter(chatShownInChats);
    const locale = getLocale();
    const existingCards = new Map([...list.querySelectorAll(':scope > .view-card[data-chat-id]')]
      .map((card) => [String(card.dataset.chatId), card]));
    let retainedAvatars;
    if (!chats.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('chat')}</span><strong>${tr('Пока нет чатов', 'No chats yet')}</strong><p>${tr('Нажмите кнопку нового чата сверху и найдите человека по логину.', 'Use the new chat button above to find someone by username.')}</p>`;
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
      if (cached?.signature === signature) {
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
      if (chat.unread_count) {
        const count = make('b', 'view-card-count', String(chat.unread_count));
        count.setAttribute('aria-label', `${tr('Непрочитанных сообщений', 'Unread messages')}: ${chat.unread_count}`);
        count.title = tr('Непрочитанные сообщения', 'Unread messages');
        heading.append(count);
      }
      const menu = make('button', 'view-card-menu-button');
      menu.type = 'button'; menu.dataset.action = 'chat-card-menu'; menu.dataset.chatId = chat.id;
      menu.setAttribute('aria-label', tr('Действия с диалогом', 'Chat actions'));
      menu.setAttribute('aria-haspopup', 'menu'); menu.setAttribute('aria-expanded', 'false');
      menu.innerHTML = iconMarkup('more');
      menu.hidden = Boolean(chat.saved);
      card.append(menu);
      const target = existing || card;
      updateCurrentCard(target, active);
      renderedCards.set(target, { signature, presence, dot });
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

  const renderSpaces = () => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    list.hidden = false;
    const state = getState();
    const spaces = (state?.chats || []).filter(chat => chat.kind === 'group' && !chat.feed_key);
    const locale = getLocale();
    let retainedAvatars;
    const existingCards = new Map([...list.querySelectorAll(':scope > .view-card[data-chat-id]')].map(card => [String(card.dataset.chatId), card]));
    if (!spaces.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('grid')}</span><strong>${tr('Пока нет групп', 'No groups yet')}</strong><p>${tr('Создайте группу — она появится здесь без отдельной сложной настройки.', 'Create a group and it will appear here without extra setup.')}</p>`;
      list.replaceChildren(empty); return;
    }
    const cards = spaces.map((space) => {
      const signature = JSON.stringify(['space', locale, state?.current_user?.id, space.title, space.accent, space.avatar,
        space.member_count, ...previewSignature(space)]);
      const existing = existingCards.get(String(space.id));
      const className = `view-card${space.id === activeChatId ? ' is-active' : ''}`;
      const active = Number(space.id) === Number(activeChatId);
      if (existing && renderedCards.get(existing)?.signature === signature) {
        if (existing.className !== className) existing.className = className;
        updateCurrentCard(existing, active);
        return existing;
      }
      const card = make('article', className);
      renderedCards.set(card, { signature });
      card.tabIndex = 0; card.dataset.chatId = space.id;
      updateCurrentCard(card, active);
      if (!retainedAvatars) retainedAvatars = captureListAvatars('.view-card');
      const avatar = reuseListAvatar(retainedAvatars, space.id, `avatar avatar-${space.accent || 'blue'} is-group`, space.avatar, space.title);
      const copy = make('div', 'view-card-copy');
      const heading = make('div', 'view-card-heading');
      const title = make('strong', '', space.title); title.title = space.title;
      heading.append(title, make('time', '', `${space.member_count || 1}`));
      copy.append(heading, chatCardMediaPreview(space, tr('Начните обсуждение', 'Start a discussion')));
      const menu = make('button', 'view-card-menu-button');
      menu.type = 'button'; menu.dataset.action = 'chat-card-menu'; menu.dataset.chatId = space.id;
      menu.setAttribute('aria-label', tr('Действия с диалогом', 'Chat actions'));
      menu.setAttribute('aria-haspopup', 'menu'); menu.setAttribute('aria-expanded', 'false');
      menu.innerHTML = iconMarkup('more');
      card.append(avatar, copy, menu); return card;
    });
    placeCards(cards);
  };

  return { renderChats, renderSpaces };
};
})();
