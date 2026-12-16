(() => {
'use strict';

window.TaktConversationList = ({
  app, list, getState, getCurrentView, getLocale, getNavigationEpoch, getActiveChatId,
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
    const cache = renderChatCardStatus.cache || (renderChatCardStatus.cache = new WeakMap());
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
    const hidden = chat.kind !== 'direct' || !chat.online;
    if (dot && dot.hidden !== hidden) dot.hidden = hidden;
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

  const { renderChats, renderSpaces } = window.TaktConversationCards({
    list, getState, getActiveChatId, getLocale, make, tr, iconMarkup, formatTime,
    chatCardMediaPreview, captureListAvatars, reuseListAvatar, syncAttentionIndicator,
    chatShownInChats, chatListStatus, renderChatCardStatus,
  });

  const renderFeeds = () => {
    const activeChatId = getActiveChatId();
    list.removeAttribute('aria-busy');
    list.hidden = false;
    const feeds = getState()?.feeds || [];
    const intro = make('p', 'feed-catalog-intro', tr('Обновляются автоматически', 'Updated automatically'));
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
      const description = feed.key === 'news'
        ? tr('Главное из России и мира', 'News from Russia and around the world')
        : tr('Мемы и смешные картинки', 'Memes and funny pictures');
      header.title = description;
      card.setAttribute('aria-description', description);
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
      card.append(header, footer);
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
      const button = make('button', ''); button.type = 'button'; button.dataset.chatId = call.chat_id;
      copy.title = [call.title, copy.lastChild.textContent].join(' · ');
      button.title = tr('Открыть чат', 'Open chat');
      button.setAttribute('aria-label', button.title + ' · ' + call.title);
      button.innerHTML = iconMarkup('chat');
      card.append(avatar, copy, button); list.append(card);
    });
  };

  const bindFeedVisibility = () => {
    app.addEventListener('change', (event) => {
      const choice = event.target.closest('[data-feed-show-in-chats]');
      if (!choice) return;
      if (!setFeedShownInChats(choice.dataset.feedShowInChats, choice.checked)) {
        showToast(tr('Выбор сохранится только до закрытия приложения.', 'This choice will last until the app closes.'));
      }
    });
  };

  return { renderChats, renderSpaces, renderFeeds, renderCalls, syncChatCardStatus, syncVisibleChatCardStatuses, setFeedShownInChats, subscribeFeed, bindFeedVisibility };
};
})();
