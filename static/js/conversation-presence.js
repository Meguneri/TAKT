(() => {
'use strict';

window.TaktConversationPresence = ({
  app, chatPanel, headerAvatar, headerName, headerStatus, profileTrigger, typingIndicatorLabel, headerMenu,
  remoteTypingByChat, tr, formatTime, setAvatar, getLocale, getState, getChatId, getView,
  syncChatCardStatus, syncVisibleChatCardStatuses, conversationCanMarkRead, closeReadInboxItems,
  syncAppBadge, syncTabNotification, syncFeedNotificationControl,
}) => {
  let typingExpiryTimer = 0;

  const formatPresence = (chat) => {
    if (!chat) return tr('личный чат', 'direct chat');
    if (chat.saved) return tr('Личные заметки и файлы', 'Private notes and files');
    if (chat.feed_key) return `${tr('Автоматическая лента', 'Automatic feed')} · ${chat.source_name || (chat.feed_key === 'news' ? 'Коммерсантъ' : 'Пикабу')}`;
    if (chat.test_companion) return tr('тестовый собеседник · отвечает сразу', 'test contact · replies immediately');
    if (chat.kind === 'group') {
      const online = Number(chat.online_count || 0);
      const members = Number(chat.member_count || 0);
      const last = members % 10;
      const noun = members % 100 >= 11 && members % 100 <= 14 ? 'участников'
        : last === 1 ? 'участник' : last >= 2 && last <= 4 ? 'участника' : 'участников';
      const size = members + ' ' + tr(noun, members === 1 ? 'member' : 'members');
      if (chat.current_role === 'admin' && chat.pending_requests > 0) {
        return tr('Заявки', 'Requests') + ' · ' + Number(chat.pending_requests) + ' · ' + size;
      }
      return online > 0 ? online + ' ' + tr('в сети', 'online') + ' · ' + size : size;
    }
    if (chat.online) return tr('в сети', 'online');
    if (!chat.last_seen) return tr('не в сети', 'offline');
    const seen = new Date(chat.last_seen);
    if (Number.isNaN(seen.getTime())) return tr('не в сети', 'offline');
    const elapsed = Date.now() - seen.getTime();
    if (elapsed < 90000) return tr('в сети только что', 'last seen just now');
    if (elapsed < 3600000) return tr('в сети', 'last seen') + ' ' + Math.max(1, Math.floor(elapsed / 60000)) + ' ' + tr('мин назад', 'min ago');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (seen < today) {
      const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
      const day = seen >= yesterday ? tr('вчера', 'yesterday') : formatPresenceDay(seen, seen.getFullYear() !== today.getFullYear());
      return `${tr('в сети', 'last seen')} ${day} ${tr('в', 'at')} ${formatTime(chat.last_seen)}`;
    }
    return tr('в сети сегодня в', 'last seen today at') + ' ' + formatTime(chat.last_seen);
  };

  const presenceDates = new Map();
  const formatPresenceDay = (date, withYear) => {
    const locale = getLocale();
    const key = `${locale}:${withYear}`;
    if (!presenceDates.has(key)) presenceDates.set(key, new Intl.DateTimeFormat(locale, {
      day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}),
    }));
    return presenceDates.get(key).format(date);
  };

  const syncHeaderPresence = (chat) => {
    const dot = headerAvatar.querySelector('.online-dot');
    if (!dot) return;
    const isOnline = chat?.kind === 'direct' && Boolean(chat.online);
    if (dot.hidden !== !isOnline) dot.hidden = !isOnline;
    headerAvatar.classList.toggle('is-online', isOnline);
  };

  const activeRemoteTypers = (chatId) => {
    const entries = remoteTypingByChat.get(Number(chatId));
    if (!entries) return [];
    const now = Date.now();
    for (const [userId, item] of entries) {
      const expiresAt = Date.parse(item.expires_at || '');
      if (!item.typing || !Number.isFinite(expiresAt) || expiresAt <= now) entries.delete(userId);
    }
    if (!entries.size) remoteTypingByChat.delete(Number(chatId));
    return [...entries.values()];
  };

  const syncGroupAction = chat => {
    const action = app?.querySelector('[data-group-action]');
    if (!action) return;
    action.hidden = chat.kind !== 'group' || Boolean(chat.feed_key);
    if (!action.hidden) {
      const label = chat.current_role === 'admin' && chat.pending_requests > 0
        ? tr('Участники и заявки', 'Members and requests') + ' · ' + Number(chat.pending_requests)
        : tr('Участники', 'Members');
      if (action.textContent !== label) action.textContent = label;
    }
  };
  const refreshHeaderStatus = () => {
    const chat = getState()?.chats.find((item) => Number(item.id) === Number(getChatId()));
    if (!chat) { chatPanel.classList.remove('is-peer-composing'); return; }
    if (chat.kind === 'group') syncGroupAction(chat);
    syncHeaderPresence(chat);
    const typers = activeRemoteTypers(getChatId());
    chatPanel.classList.toggle('is-peer-composing', typers.length > 0);
    const typingNames = chat.kind === 'group'
      ? typers.slice(0, 2).map((item) => item.name).join(', ') + (typers.length > 2 ? ` +${typers.length - 2}` : '')
      : chat.title;
    const typingVerb = typers.length > 1 ? tr('печатают', 'are typing') : tr('печатает', 'is typing');
    if (typers.length) typingIndicatorLabel.textContent = tr('печатает', 'typing');
    headerStatus.classList.toggle('is-typing', typers.length > 0);
    const statusText = typers.length
      ? (chat.kind === 'group'
        ? `${typingNames} ${typingVerb}`
        : tr('печатает', 'typing'))
      : formatPresence(chat);
    if (typers.length && headerStatus.ownerDocument) {
      const existingLabel = headerStatus.firstElementChild;
      if (existingLabel?.className === 'chat-header-typing-label') {
        if (existingLabel.textContent !== statusText) existingLabel.textContent = statusText;
        return;
      }
      const label = headerStatus.ownerDocument.createElement('span');
      label.className = 'chat-header-typing-label';
      label.textContent = statusText;
      const dots = headerStatus.ownerDocument.createElement('span');
      dots.className = 'chat-header-typing-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let index = 0; index < 3; index += 1) dots.append(headerStatus.ownerDocument.createElement('i'));
      headerStatus.replaceChildren(label, dots);
    } else if (headerStatus.textContent !== statusText || headerStatus.firstElementChild) {
      headerStatus.textContent = statusText;
    }
  };

  const settleRemoteTyping = (chatId, messages, previousLastId) => {
    const entries = remoteTypingByChat.get(Number(chatId));
    if (!entries) return;
    let changed = false;
    for (const message of messages) {
      // History pagination, edits and our own sends do not finish a peer's turn.
      const typer = entries.get(Number(message.sender_id));
      if (message.mine || Number(message.id) <= Math.max(previousLastId, Number(typer?.after_message_id || 0))) continue;
      changed = entries.delete(Number(message.sender_id)) || changed;
    }
    if (!entries.size) remoteTypingByChat.delete(Number(chatId));
    if (changed && Number(chatId) === Number(getChatId())) refreshHeaderStatus();
    if (changed && getView() === 'chats') syncChatCardStatus(Number(chatId));
  };

  const scheduleTypingExpiry = () => {
    window.clearTimeout(typingExpiryTimer);
    const now = Date.now();
    let nextExpiry = Infinity;
    for (const entries of remoteTypingByChat.values()) {
      for (const item of entries.values()) nextExpiry = Math.min(nextExpiry, Date.parse(item.expires_at || '') || now);
    }
    if (nextExpiry === Infinity) return;
    typingExpiryTimer = window.setTimeout(() => {
      for (const chatId of remoteTypingByChat.keys()) activeRemoteTypers(chatId);
      if (getView() === 'chats') syncVisibleChatCardStatuses();
      refreshHeaderStatus();
      scheduleTypingExpiry();
    }, Math.max(60, nextExpiry - Date.now() + 50));
  };

  const syncOpenChatChrome = (chat, { markRead = conversationCanMarkRead(chat?.id), readThrough = Number(chat?.last_message_id || 0) } = {}) => {
    if (!chat) return;
    const stateChat = getState()?.chats.find((item) => Number(item.id) === Number(chat.id));
    if (stateChat) {
      // A cached window or an older /messages request can arrive after
      // /state has changed a role. Keep the ordered membership snapshot.
      if (stateChat.kind === 'group' && !stateChat.feed_key && stateChat.current_role) {
        const {current_role, read_only, history_after, events_after, pending_requests, ...summary} = chat;
        Object.assign(stateChat, summary);
      } else Object.assign(stateChat, chat);
      if (markRead && Number(stateChat.last_message_id || 0) <= readThrough) stateChat.unread_count = 0;
    }
    if (markRead) {
      closeReadInboxItems(Number(chat.id), readThrough);
      void syncAppBadge();
      syncTabNotification();
    }
    headerAvatar.className = `avatar avatar-${chat.accent || 'blue'} ${chat.saved ? 'is-saved' : chat.kind === 'group' ? 'is-group' : 'is-person'}`;
    setAvatar(headerAvatar, chat.avatar, chat.title, chat.saved ? 0 : chat.kind === 'direct' ? chat.peer_user_id : 0);
    headerName.textContent = chat.title;
    headerName.title = chat.title;
    profileTrigger.disabled = Boolean(chat.saved || chat.feed_key);
    profileTrigger.setAttribute('aria-label', chat.saved
      ? tr('Избранное', 'Saved Messages')
      : chat.kind === 'group' ? tr('Открыть профиль группы', 'Open group profile')
      : tr('Открыть профиль собеседника', 'Open contact profile'));
    const callsHidden = Boolean(chat.saved || chat.feed_key || chat.kind === 'group' || chat.read_only);
    app.querySelector('[data-action="call"]').hidden = callsHidden;
    syncFeedNotificationControl(chat);
    headerMenu.querySelector('[data-action="video-call"]').hidden = callsHidden;
    headerMenu.querySelector('[data-action="summary"]').hidden = Boolean(chat.saved);
    if (!stateChat || Number(stateChat.id) !== Number(getChatId())) {
      const presenceChat = stateChat || chat;
      syncHeaderPresence(presenceChat);
      headerStatus.textContent = formatPresence(presenceChat);
    }
    refreshHeaderStatus();
    syncGroupAction(stateChat || chat);
    chatPanel.setAttribute('aria-label', `${tr('Переписка', 'Conversation')}: ${chat.title}`);
  };

  return { formatPresence, activeRemoteTypers, refreshHeaderStatus, settleRemoteTyping, scheduleTypingExpiry, syncOpenChatChrome };
};
})();
