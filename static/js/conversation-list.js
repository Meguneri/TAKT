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
      heading.append(make('small', 'feed-card-source', feed.source_name));
      copy.append(heading);
      header.append(emblem, copy);
      if (chat?.unread_count) {
        const count = make('b', 'view-card-count', String(chat.unread_count));
        count.setAttribute('aria-label', `${tr('Непрочитанных сообщений', 'Unread messages')}: ${chat.unread_count}`);
        count.title = tr('Непрочитанные сообщения', 'Unread messages');
        header.append(count);
      }
      const description = feed.key === 'news'
        ? tr('События дня', 'Top stories')
        : tr('Мемы и картинки', 'Memes and pictures');
      // The catalog has no access to posts before the user subscribes.
      const headline = chat?.last_message?.split('\n', 1)[0].trim();
      const summary = headline || description;
      copy.append(make('span', 'feed-card-summary', summary));
      header.title = summary;
      card.setAttribute('aria-description', summary);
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

  let callFilter = 'all';
  const renderCalls = () => {
    list.removeAttribute('aria-busy');
    list.hidden = false;
    list.replaceChildren();
    const state = getState(), calls = state?.calls || [];
    const incoming = call => Number(call.initiator_id) !== Number(state.current_user?.id);
    const missed = call => incoming(call) && (call.missed || call.status === 'declined');
    const day = date => {
      const now = new Date();
      if (date.toDateString() === now.toDateString()) return tr('Сегодня','Today');
      now.setDate(now.getDate() - 1);
      if (date.toDateString() === now.toDateString()) return tr('Вчера','Yesterday');
      return date.toLocaleDateString(getLocale(), {day:'numeric',month:'long',...(date.getFullYear() !== new Date().getFullYear() && {year:'numeric'})});
    };
    const detail = call => {
      const mode = call.mode === 'video' ? tr('Видео', 'Video') : tr('Аудио', 'Audio');
      if (missed(call)) return tr('Пропущенный','Missed') + ' · ' + mode;
      if (call.status === 'ringing') return tr('Ожидает ответа','Ringing');
      if (call.status === 'active') return tr('Идёт сейчас','In progress');
      if (call.status === 'declined') return tr('Отклонён','Declined');
      if (call.missed) return tr('Без ответа','No answer');
      const seconds = Math.floor((Date.parse(call.ended_at)-Date.parse(call.answered_at))/1000);
      const duration = Number.isFinite(seconds) && seconds >= 0 ? ' · ' + Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0') : '';
      return mode + duration;
    };
    const dial = async call => {
      const id = Number(call.chat_id);
      try {
        await navigateToChat(id);
        if (Number(getActiveChatId()) === id && state.current_user?.id === getState()?.current_user?.id) {
          app.querySelector('[data-action="call"]')?.click();
        }
      } catch (error) { showToast(error.message); }
    };
    const profile = call => {
      const dialog = make('dialog','call-details');
      dialog.setAttribute('aria-label',tr('Об абоненте','Call details'));
      const shell = make('section','dialog-shell');
      const close = make('button','','×'); close.type = 'button';
      close.setAttribute('aria-label',tr('Закрыть','Close'));
      close.onclick = () => dialog.close();
      const header = make('header','dialog-header');
      header.append(make('h2','',tr('Об абоненте','Call details')),close);
      const hero = make('div','caller-hero');
      const phone = make('button','',tr('Позвонить','Call'));
      const chat = make('button','',tr('Написать','Message'));
      phone.type = chat.type = 'button';
      phone.onclick = () => { dialog.close(); void dial(call); };
      chat.onclick = () => { dialog.close(); void navigateToChat(Number(call.chat_id)); };
      hero.append(makeAvatar('avatar avatar-blue',call.avatar || 'Т',call.title),make('strong','',call.title),phone,chat);
      shell.append(header,hero,make('h3','',tr('История звонков','Call history')));
      for (const item of calls.filter(c => c.chat_id === call.chat_id)) {
        const entry = make('div','caller-entry' + (missed(item) ? ' missed' : ''));
        entry.append(make('strong','',missed(item) ? tr('Пропущенный','Missed') : incoming(item) ? tr('Входящий','Incoming') : tr('Исходящий','Outgoing')),
          make('span','',day(new Date(item.created_at)) + ' · ' + formatTime(item.created_at)),make('small','',detail(item)));
        shell.append(entry);
      }
      dialog.append(shell); app.append(dialog);
      dialog.addEventListener('close', () => dialog.remove(), {once:true}); dialog.showModal();
    };
    if (calls.length) {
      const tabs = make('div','call-filters');
      for (const [filter,label] of [['all',tr('Все','All')],['missed',tr('Пропущенные','Missed')],['video',tr('Видео','Video')]]) {
        const tab = make('button','',label); tab.type = 'button';
        tab.setAttribute('aria-pressed',String(callFilter === filter));
        tab.onclick = () => { callFilter = filter; renderCalls(); list.querySelector('.call-filters [aria-pressed=true]')?.focus(); };
        tabs.append(tab);
      }
      list.append(tabs);
    }
    const visible = calls.filter(c => callFilter === 'all' || (callFilter === 'missed' ? missed(c) : c.mode === 'video'));
    if (!visible.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = '<span>' + iconMarkup('phone') + '</span>';
      empty.append(make('strong','',tr('Звонков пока нет','No calls yet')));
      if (!calls.length) empty.append(make('p','',tr('Откройте личный чат и нажмите кнопку звонка.', 'Open a direct chat and press the call button.')));
      list.append(empty); return;
    }
    let previous;
    visible.forEach(call => {
      const date = day(new Date(call.created_at));
      if (date !== previous) list.append(make('h3','call-date',date));
      previous = date;
      const card = make('article', 'call-card history-call' + (missed(call) ? ' missed' : ''));
      const info = make('button','caller-info'); info.type = 'button';
      const copy = make('span', 'call-card-copy');
      copy.append(make('strong', '', call.title), make('span', '', (incoming(call) ? '↙ ' : '↗ ') + detail(call)));
      info.append(makeAvatar('avatar avatar-' + (call.accent || 'blue'), call.avatar || 'Т', call.title),copy,make('time','',formatTime(call.created_at)));
      info.onclick = () => profile(call);
      const button = make('button','redial'); button.type = 'button';
      button.setAttribute('aria-label',tr('Позвонить','Call') + ' · ' + call.title);
      button.innerHTML = iconMarkup('phone');
      button.onclick = () => void dial(call);
      card.append(info, button); list.append(card);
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
