(() => {
'use strict';

window.TaktConversationList = ({
  list, getState, getCurrentView, getLocale, getNavigationEpoch, getActiveChatId,
  make, makeAvatar, tr, formatTime, formatPresence, activeRemoteTypers, iconMarkup, chatCardMediaPreview,
  captureListAvatars, reuseListAvatar, syncAttentionIndicator, requestJson, loadState, navigateToChat, showToast,
}) => {
  const feedSubscriptionsPending = new Set();

  const chatListStatus = (chat) => {
    const typers = activeRemoteTypers(chat.id);
    if (typers.length) return {
      typing: true,
      text: chat.kind === 'group'
        ? `${typers.slice(0, 2).map((item) => item.name).join(', ')} ${tr('печатает', 'typing')}`
        : tr('печатает', 'typing'),
    };
    return { typing: false, text: formatPresence(chat) };
  };

  const renderChatCardStatus = (status, state) => {
    const cache = renderChatCardStatus.cache ||= new WeakMap();
    const previous = cache.get(status);
    if (previous?.text === state.text && previous.typing === state.typing) return;
    cache.set(status, { text: state.text, typing: state.typing });
    status.classList.toggle('is-typing', state.typing);
    status.textContent = state.text;
    if (!state.typing) return;
    const dots = status.ownerDocument.createElement('span');
    dots.className = 'chat-header-typing-dots';
    dots.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 3; index += 1) dots.append(status.ownerDocument.createElement('i'));
    status.append(dots);
  };

  const updateChatCardStatus = (card, chat) => {
    const state = chatListStatus(chat);
    card.classList.toggle('is-peer-composing', state.typing);
    const status = card.querySelector('[data-chat-status]');
    if (status) renderChatCardStatus(status, state);
    const dot = card.querySelector('.avatar .online-dot');
    if (dot) dot.hidden = chat.kind !== 'direct' || !chat.online;
  };

  const syncChatCardStatus = (chatId) => {
    const id = Number(chatId);
    const card = list.querySelector(`.view-card[data-chat-id="${id}"]`);
    if (!card) return;
    const chat = getState()?.chats.find((item) => Number(item.id) === id);
    if (chat) updateChatCardStatus(card, chat);
  };

  const syncVisibleChatCardStatuses = () => {
    const cards = list.querySelectorAll('.view-card[data-chat-id]');
    if (!cards.length) return;
    const chats = new Map((getState()?.chats || []).map(chat => [Number(chat.id), chat]));
    for (const card of cards) {
      const chat = chats.get(Number(card.dataset.chatId));
      if (chat) updateChatCardStatus(card, chat);
    }
  };

  const feedChatListFallback = new Map();
  const feedChatListKey = (key) => {
    const userId = Number(getState()?.current_user?.id);
    return userId && ['news', 'memes'].includes(key) ? `takt.feed.chat-list.${userId}.${key}` : '';
  };
  const feedShownInChats = (key) => {
    const storageKey = feedChatListKey(key);
    if (!storageKey) return false;
    if (feedChatListFallback.has(storageKey)) return feedChatListFallback.get(storageKey);
    try { return localStorage.getItem(storageKey) === '1'; } catch { return false; }
  };
  const setFeedShownInChats = (key, shown) => {
    const storageKey = feedChatListKey(key);
    if (!storageKey) return false;
    let persisted = true;
    try { localStorage.setItem(storageKey, shown ? '1' : '0'); feedChatListFallback.delete(storageKey); }
    catch { feedChatListFallback.set(storageKey, Boolean(shown)); persisted = false; }
    if (getCurrentView() === 'chats') renderChats();
    return persisted;
  };
  const chatShownInChats = (chat) => !chat.feed_key || feedShownInChats(chat.feed_key);

  const renderChats = () => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    syncAttentionIndicator();
    list.hidden = false;
    const chats = (getState()?.chats || []).filter(chatShownInChats);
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
      const signature = JSON.stringify([chat, listStatus, getLocale(), updatedTime]);
      const className = `view-card${chat.saved ? ' is-saved' : ''}${chat.id === activeChatId ? ' is-active' : ''}${chat.unread_count ? ' has-unread' : ''}${chat.feed_key || chat.notification_mode === 'muted' ? ' has-quiet-unread' : ''}${listStatus?.typing ? ' is-peer-composing' : ''}`;
      if (existing?.dataset.chatRenderSignature === signature && existing.className === className) return existing;
      const card = make('article', className);
      card.dataset.chatRenderSignature = signature;
      card.tabIndex = 0;
      card.dataset.chatId = chat.id;
      if (Number(chat.id) === Number(activeChatId)) card.setAttribute('aria-current', 'true');
      card.dataset.kind = chat.kind;
      retainedAvatars ||= captureListAvatars('.view-card');
      const avatar = reuseListAvatar(retainedAvatars, chat.id, `avatar avatar-${chat.accent || 'blue'} ${chat.saved ? 'is-saved' : chat.kind === 'group' ? 'is-group' : 'is-person'}`, chat.avatar, chat.title, chat.saved ? 0 : chat.kind === 'direct' ? chat.peer_user_id : 0);
      if (!chat.saved) {
        const onlineDot = make('span', 'online-dot'); onlineDot.hidden = chat.kind !== 'direct' || !chat.online; onlineDot.setAttribute('aria-hidden', 'true'); avatar.append(onlineDot);
      }
      const copy = make('div', 'view-card-copy');
      const heading = make('div', 'view-card-heading');
      heading.append(make('strong', '', chat.title));
      if (chat.saved) {
        copy.append(heading);
      } else {
        heading.append(make('time', '', updatedTime));
        const preview = chatCardMediaPreview(chat, chat.feed_key ? tr('Ожидаем свежую подборку', 'Waiting for fresh posts') : tr('Начните разговор', 'Start a conversation'));
        const presence = make('small', 'chat-card-status'); presence.dataset.chatStatus = '';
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
      if (!existing) return card;
      existing.dataset.chatRenderSignature = signature;
      // Retain the card node across state refreshes so its typing glow can
      // transition in either direction instead of popping on a new element.
      existing.className = card.className;
      existing.tabIndex = card.tabIndex;
      existing.dataset.kind = card.dataset.kind;
      if (Number(chat.id) === Number(activeChatId)) existing.setAttribute('aria-current', 'true');
      else existing.removeAttribute('aria-current');
      existing.replaceChildren(...card.childNodes);
      return existing;
    });
    cards.forEach((card, index) => {
      if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
    });
    while (list.children.length > cards.length) list.lastElementChild.remove();
  };

  const renderSpaces = () => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    list.hidden = false;
    const spaces = (getState()?.chats || []).filter((chat) => chat.kind === 'group' && !chat.feed_key);
    let retainedAvatars;
    const existingCards = new Map([...list.querySelectorAll(':scope > .view-card[data-chat-id]')].map(card => [String(card.dataset.chatId), card]));
    if (!spaces.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('grid')}</span><strong>${tr('Пока нет групп', 'No groups yet')}</strong><p>${tr('Создайте группу — она появится здесь без отдельной сложной настройки.', 'Create a group and it will appear here without extra setup.')}</p>`;
      list.replaceChildren(empty); return;
    }
    const cards = spaces.map((space) => {
      const signature = JSON.stringify([space, getLocale()]);
      const existing = existingCards.get(String(space.id));
      const className = `view-card${space.id === activeChatId ? ' is-active' : ''}`;
      if (existing?.dataset.spaceRenderSignature === signature) {
        if (existing.className !== className) existing.className = className;
        const current = Number(space.id) === Number(activeChatId);
        if (current !== existing.hasAttribute('aria-current')) {
          if (current) existing.setAttribute('aria-current', 'true');
          else existing.removeAttribute('aria-current');
        }
        return existing;
      }
      const card = make('article', className);
      card.dataset.spaceRenderSignature = signature;
      card.tabIndex = 0; card.dataset.chatId = space.id;
      if (Number(space.id) === Number(activeChatId)) card.setAttribute('aria-current', 'true');
      retainedAvatars ||= captureListAvatars('.view-card');
      const avatar = reuseListAvatar(retainedAvatars, space.id, `avatar avatar-${space.accent || 'blue'} is-group`, space.avatar, space.title);
      const copy = make('div', 'view-card-copy');
      const heading = make('div', 'view-card-heading');
      heading.append(make('strong', '', space.title), make('time', '', `${space.member_count || 1}`));
      copy.append(heading, chatCardMediaPreview(space, tr('Начните обсуждение', 'Start a discussion')));
      const menu = make('button', 'view-card-menu-button');
      menu.type = 'button'; menu.dataset.action = 'chat-card-menu'; menu.dataset.chatId = space.id;
      menu.setAttribute('aria-label', tr('Действия с диалогом', 'Chat actions'));
      menu.setAttribute('aria-haspopup', 'menu'); menu.setAttribute('aria-expanded', 'false');
      menu.innerHTML = iconMarkup('more');
      card.append(avatar, copy, menu); return card;
    });
    cards.forEach((card, index) => { if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null); });
    while (list.children.length > cards.length) list.lastElementChild.remove();
  };

  const renderFeeds = () => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    list.hidden = false;
    const feeds = getState()?.feeds || [];
    const intro = make('p', 'feed-catalog-intro', tr('Новые публикации появляются автоматически.', 'New posts arrive automatically.'));
    const cards = feeds.map((feed) => {
      const subscribed = Boolean(feed.subscribed);
      const chat = subscribed ? getState()?.chats.find((item) => Number(item.id) === Number(feed.chat_id)) : null;
      const card = make('article', `view-card feed-card has-quiet-unread${chat?.unread_count ? ' has-unread' : ''}${subscribed && Number(activeChatId) === Number(feed.chat_id) ? ' is-active' : ''}`);
      card.dataset.feedKey = feed.key;
      if (subscribed) { card.dataset.chatId = feed.chat_id; card.tabIndex = 0; }
      if (subscribed && Number(feed.chat_id) === Number(activeChatId)) card.setAttribute('aria-current', 'true');
      const header = make('div', 'feed-card-header');
      const emblem = make('span', 'feed-card-icon'); emblem.setAttribute('aria-hidden', 'true');
      emblem.innerHTML = iconMarkup(feed.key === 'news' ? 'feed' : 'smile');
      const copy = make('div', 'view-card-copy');
      const heading = make('div', 'view-card-heading');
      heading.append(make('strong', '', feed.title));
      copy.append(heading, make('small', 'feed-card-source', feed.source_name));
      header.append(emblem, copy);
      if (chat?.unread_count) {
        const count = make('b', 'view-card-count', String(chat.unread_count));
        count.setAttribute('aria-label', `${tr('Непрочитанных сообщений', 'Unread messages')}: ${chat.unread_count}`);
        count.title = tr('Непрочитанные сообщения', 'Unread messages');
        header.append(count);
      }
      const description = make('p', 'feed-card-description', feed.key === 'news'
        ? tr('Главное из России и мира', 'News from Russia and around the world')
        : tr('Мемы и смешные картинки', 'Memes and funny pictures'));
      const footer = make('div', 'feed-card-footer');
      const actionLabel = subscribed ? tr('Открыть', 'Open') : tr('Подписаться', 'Subscribe');
      const button = make('button', 'feed-subscribe-button');
      const actionIcon = make('span', 'feed-action-icon'); actionIcon.setAttribute('aria-hidden', 'true');
      actionIcon.innerHTML = iconMarkup(subscribed ? 'chevron-right' : 'plus');
      button.append(make('span', '', actionLabel), actionIcon);
      button.type = 'button';
      button.dataset.action = subscribed ? 'open-feed' : 'subscribe-feed';
      button.dataset.feedKey = feed.key;
      button.dataset.chatId = feed.chat_id;
      button.disabled = feedSubscriptionsPending.has(`${getState()?.current_user?.id}:${feed.key}`);
      button.setAttribute('aria-busy', String(button.disabled));
      button.setAttribute('aria-label', `${actionLabel}: ${feed.title}`);
      card.append(header, description, footer);
      if (subscribed) {
        const choice = make('label', 'feed-chat-visibility');
        choice.dataset.action = 'feed-chat-visibility';
        choice.title = tr('Показывать ленту в общем списке чатов', 'Show this feed in the main chat list');
        const checkbox = make('input'); checkbox.type = 'checkbox'; checkbox.checked = feedShownInChats(feed.key);
        checkbox.setAttribute('role', 'switch');
        checkbox.dataset.feedShowInChats = feed.key;
        checkbox.setAttribute('aria-label', `${tr('Показывать в чатах', 'Show in Chats')}: ${feed.title}`);
        const track = make('span', 'feed-toggle-track'); track.setAttribute('aria-hidden', 'true');
        choice.append(checkbox, track, make('span', 'feed-toggle-label', tr('В чатах', 'In Chats')));
        footer.append(choice);
      }
      footer.append(button);
      return card;
    });
    if (!cards.length) intro.textContent = tr('Ленты пока недоступны. Попробуйте обновить приложение.', 'Feeds are not available yet. Try updating the app.');
    list.replaceChildren(intro, ...cards);
  };

  const subscribeFeed = async (key) => {
    if (!['news', 'memes'].includes(key)) return;
    const userId = Number(getState()?.current_user?.id);
    if (!userId) return;
    const pendingKey = `${userId}:${key}`;
    if (feedSubscriptionsPending.has(pendingKey)) return;
    const navigationEpoch = getNavigationEpoch();
    feedSubscriptionsPending.add(pendingKey);
    if (getCurrentView() === 'feeds') renderFeeds();
    try {
      const payload = await requestJson(`/api/feeds/${key}/subscribe`, { method: 'POST', body: '{}' });
      if (Number(getState()?.current_user?.id) !== userId) return;
      await loadState(false);
      if (Number(getState()?.current_user?.id) !== userId) return;
      if (payload.chat?.id && getCurrentView() === 'feeds' && getNavigationEpoch() === navigationEpoch) await navigateToChat(Number(payload.chat.id));
    } catch (error) { if (Number(getState()?.current_user?.id) === userId) showToast(error.message); }
    finally {
      feedSubscriptionsPending.delete(pendingKey);
      if (getCurrentView() === 'feeds' && Number(getState()?.current_user?.id) === userId) renderFeeds();
    }
  };

  const renderCalls = () => {
    list.removeAttribute('aria-busy');
    list.hidden = false;
    list.replaceChildren();
    const calls = getState()?.calls || [];
    if (!calls.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('phone')}</span><strong>${tr('Звонков пока нет', 'No calls yet')}</strong><p>${tr('Откройте личный чат и нажмите кнопку звонка.', 'Open a direct chat and press the call button.')}</p>`;
      list.append(empty); return;
    }
    calls.forEach((call) => {
      const card = make('article', 'call-card');
      const avatar = makeAvatar(`avatar avatar-${call.accent || 'blue'}`, call.avatar || 'Т', call.title);
      const copy = make('div', 'call-card-copy');
      const result = call.status === 'declined' ? tr('Отклонён', 'Declined') : call.status === 'ended' ? tr('Завершён', 'Ended') : call.status === 'active' ? tr('Идёт сейчас', 'In progress') : tr('Ожидает ответа', 'Waiting for answer');
      copy.append(make('strong', '', call.title), make('span', '', `${call.mode === 'video' ? tr('Видео', 'Video') : tr('Аудио', 'Audio')} · ${result} · ${formatTime(call.created_at)}`));
      const button = make('button', '', tr('Открыть чат', 'Open chat')); button.type = 'button'; button.dataset.chatId = call.chat_id;
      card.append(avatar, copy, button); list.append(card);
    });
  };

  return { renderChats, renderSpaces, renderFeeds, renderCalls, syncChatCardStatus, syncVisibleChatCardStatuses, setFeedShownInChats, subscribeFeed };
};
})();
