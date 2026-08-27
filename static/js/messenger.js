(() => {
  const app = document.querySelector('#messenger-app');
  if (!app) return;

  const list = app.querySelector('[data-inbox-list]');
  const title = app.querySelector('[data-view-title]');
  const eyebrow = app.querySelector('[data-view-eyebrow]');
  const listHeader = app.querySelector('.list-header');
  const attention = app.querySelector('[data-attention-summary]');
  const filterRow = app.querySelector('[data-filter-row]');
  const caughtUp = app.querySelector('[data-caught-up]');
  const messageArea = app.querySelector('.message-area');
  const messageInput = app.querySelector('[data-message-input]');
  const replying = app.querySelector('[data-replying]');
  const toast = app.querySelector('[data-toast]');
  const laterDialog = app.querySelector('[data-later-dialog]');
  const searchDialog = app.querySelector('[data-search-dialog]');
  const globalSearch = app.querySelector('[data-global-search]');
  const searchResults = app.querySelector('[data-search-results]');
  const attachmentPopover = app.querySelector('[data-attachment-popover]');
  const profilePopover = app.querySelector('[data-profile-popover]');
  const fileInput = app.querySelector('[data-file-input]');
  const headerAvatar = app.querySelector('.chat-header .avatar');
  const headerName = app.querySelector('.chat-person strong');
  const headerStatus = app.querySelector('.chat-person span');
  const authDialog = app.querySelector('[data-auth-dialog]');
  const authForm = app.querySelector('[data-auth-form]');
  const authError = app.querySelector('[data-auth-error]');
  const newChatDialog = app.querySelector('[data-new-chat-dialog]');
  const newChatForm = app.querySelector('[data-new-chat-form]');
  const peopleInput = app.querySelector('[data-people-input]');
  const peopleResults = app.querySelector('[data-people-results]');
  const demoAuth = app.querySelector('[data-demo-auth]');

  let currentView = 'chats';
  let currentInboxFilter = 'all';
  let activeChatId = null;
  let replyTarget = null;
  let pendingInboxId = null;
  let serverState = null;
  let csrfToken = '';
  let authMode = 'login';
  let toastTimer = 0;
  let searchTimer = 0;
  let peopleTimer = 0;
  let pollBusy = false;
  let pollTimer = 0;
  let lastMessageId = 0;
  const pendingSendsByChat = new Map();
  const failedSendsByChat = new Map();
  let lastKnownInboxIds = new Set();
  let recorder = null;
  let recordingStream = null;
  let recordingParts = [];
  let recordingTimer = 0;

  const staticViews = {
    spaces: {
      title: 'Пространства', eyebrow: 'Команды и темы',
      html: '<div class="empty-state"><span><svg class="ui-icon"><use href="#icon-grid"></use></svg></span><strong>Пространства готовятся</strong><p>Групповые чаты уже работают. Темы и роли появятся после beta.</p></div>'
    },
    calls: {
      title: 'Звонки', eyebrow: 'Встречи и аудио',
      html: '<div class="empty-state"><span><svg class="ui-icon"><use href="#icon-phone"></use></svg></span><strong>Звонки ещё не подключены</strong><p>Голосовые сообщения работают. Для звонков нужен отдельный защищённый транспорт.</p></div>'
    }
  };

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const iconMarkup = (name) => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

  const showToast = (text) => {
    window.clearTimeout(toastTimer);
    toast.textContent = text;
    toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3200);
  };

  const clearReply = () => {
    replyTarget = null;
    replying.hidden = true;
  };

  const showReplyTarget = (message) => {
    if (!message?.id) return;
    replyTarget = { id: Number(message.id), body: String(message.body || ''), sender: String(message.sender || 'сообщение') };
    replying.querySelector('strong').textContent = `Ответ: ${replyTarget.sender}`;
    replying.querySelector('small').textContent = replyTarget.body || 'Вложение';
    replying.hidden = false;
    messageInput.focus();
  };

  const requestJson = async (url, options = {}) => {
    const headers = new Headers(options.headers || {});
    const method = String(options.method || 'GET').toUpperCase();
    if (options.body && !(options.body instanceof FormData) && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    if (!['GET', 'HEAD'].includes(method) && csrfToken) headers.set('X-CSRF-Token', csrfToken);
    const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && !url.startsWith('/api/auth/')) showAuth();
      throw new Error(data.error || 'Не удалось выполнить запрос');
    }
    return data;
  };

  const formatTime = (value) => {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' }).format(date);
  };

  const formatSize = (bytes) => {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} Б`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
    return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
  };

  const formatReminder = (value) => {
    if (!value) return '';
    if (value.startsWith('next-session:')) return 'при следующем открытии Такта';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('ru', {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    }).format(date);
  };

  const reminderFromOption = (option) => {
    const now = new Date();
    const label = option.querySelector('strong')?.textContent || 'позже';
    if (option.dataset.laterNextSession === 'true') {
      return { label, remindAt: `next-session:${now.toISOString()}` };
    }
    const target = new Date(now);
    if (option.dataset.laterMinutes) {
      target.setMinutes(target.getMinutes() + Number(option.dataset.laterMinutes));
    } else if (option.dataset.laterTime === 'evening') {
      target.setHours(19, 0, 0, 0);
      if (target <= now) target.setDate(target.getDate() + 1);
    } else if (option.dataset.laterTime === 'tomorrow') {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 0, 0, 0);
    } else {
      return null;
    }
    return { label, remindAt: target.toISOString() };
  };

  const showAuth = () => {
    app.classList.add('is-locked');
    if (!authDialog.open) authDialog.showModal();
  };

  const hideAuth = () => {
    app.classList.remove('is-locked');
    if (authDialog.open) authDialog.close();
    authError.hidden = true;
  };

  const setAuthMode = (mode) => {
    authMode = mode;
    authForm.querySelectorAll('[data-auth-mode]').forEach((button) => button.classList.toggle('is-active', button.dataset.authMode === mode));
    app.querySelector('[data-auth-name]').hidden = mode !== 'register';
    app.querySelector('[data-auth-submit]').textContent = mode === 'register' ? 'Создать аккаунт' : 'Войти';
    authForm.elements.password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
    authError.hidden = true;
  };

  const establishFrontendSession = async () => {
    const sessionData = await requestJson('/api/session');
    if (demoAuth) demoAuth.hidden = !sessionData.demo_available;
    if (!sessionData.authenticated) {
      csrfToken = '';
      showAuth();
      return false;
    }
    csrfToken = sessionData.csrf_token || '';
    hideAuth();
    return true;
  };

  const syncAttentionIndicator = () => {
    const count = (serverState?.inbox || []).filter((item) => item.status === 'active').length;
    app.querySelectorAll('[data-attention-badge]').forEach((badge) => {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    });
  };

  const renderInbox = () => {
    const allItems = serverState?.inbox || [];
    const activeItems = allItems.filter((item) => item.status === 'active');
    const laterItems = allItems.filter((item) => item.status === 'later');
    const items = currentInboxFilter === 'later'
      ? laterItems
      : activeItems.filter((item) => currentInboxFilter === 'all' || item.kind === currentInboxFilter);
    list.replaceChildren();
    const selectedChatId = activeChatId || items[0]?.chat_id;
    items.forEach((item) => {
      const card = make('article', `inbox-card${item.chat_id === selectedChatId ? ' is-active' : ''}`);
      card.tabIndex = 0;
      card.dataset.chatId = item.chat_id;
      card.dataset.inboxId = item.id;
      card.dataset.kind = item.kind;
      card.dataset.status = item.status;
      const avatar = make('div', `avatar avatar-${item.accent || 'blue'}`, item.avatar);
      const main = make('div', 'card-main');
      const heading = make('div', 'card-heading');
      heading.append(make('strong', '', item.title), make('time', '', formatTime(item.created_at)));
      main.append(heading, make('p', '', item.body || 'Новое событие'));
      const actions = make('div', 'quick-actions');
      const done = make('button', '', 'Готово');
      done.type = 'button'; done.dataset.action = 'done';
      if (item.status === 'later') {
        const reminder = make('div', 'context-line');
        reminder.append(make('span', '', `Напомним ${formatReminder(item.remind_at)}`));
        if (item.note) reminder.append(make('span', '', 'Есть личная заметка'));
        main.append(reminder);
        const restore = make('button', 'primary-mini', 'Вернуть сейчас');
        restore.type = 'button'; restore.dataset.action = 'restore';
        actions.append(restore, done);
      } else {
        const reply = make('button', 'primary-mini', 'Ответить');
        reply.type = 'button'; reply.dataset.action = 'reply';
        const later = make('button', '', 'Позже');
        later.type = 'button'; later.dataset.action = 'later';
        actions.append(reply, later, done);
      }
      main.append(actions);
      card.append(avatar, main);
      list.append(card);
    });
    if (!items.length) {
      const empty = make('div', 'empty-state');
      const emptyIcon = make('span');
      emptyIcon.innerHTML = iconMarkup(currentInboxFilter === 'later' ? 'bell' : 'inbox');
      const isCaughtUp = currentInboxFilter === 'all' && activeItems.length === 0;
      empty.append(
        emptyIcon,
        make('strong', '', isCaughtUp ? 'Всё важное разобрано' : 'Здесь пока пусто'),
        make('p', '', isCaughtUp
          ? 'Новые вопросы и сообщения, требующие ответа, появятся здесь.'
          : currentInboxFilter === 'later' ? 'Отложенные сообщения появятся в этом разделе.' : 'Для этого фильтра нет сообщений.')
      );
      list.append(empty);
    }
    attention.hidden = true;
    filterRow.hidden = allItems.length === 0;
    list.hidden = false;
    caughtUp.hidden = true;
    const count = attention.querySelector('.summary-ring strong');
    if (count) count.textContent = String(activeItems.length);
    syncAttentionIndicator();
    const filterCounts = { all: activeItems.length, reply: activeItems.filter((item) => item.kind === 'reply').length, later: laterItems.length };
    app.querySelectorAll('[data-filter]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.filter === currentInboxFilter);
      button.setAttribute('aria-selected', String(button.dataset.filter === currentInboxFilter));
      const filterCount = button.querySelector('[data-filter-count]');
      if (filterCount) filterCount.textContent = String(filterCounts[button.dataset.filter] || 0);
    });
  };

  const renderChats = () => {
    syncAttentionIndicator();
    list.hidden = false;
    list.replaceChildren();
    const chats = serverState?.chats || [];
    if (!chats.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('chat')}</span><strong>Пока нет чатов</strong><p>Нажмите кнопку нового чата сверху и найдите человека по логину.</p>`;
      list.append(empty);
      return;
    }
    chats.forEach((chat) => {
      const card = make('article', `view-card${chat.id === activeChatId ? ' is-active' : ''}${chat.unread_count ? ' has-unread' : ''}`);
      card.tabIndex = 0;
      card.dataset.chatId = chat.id;
      const avatar = make('div', `avatar avatar-${chat.accent || 'blue'}`, chat.avatar);
      const copy = make('div', 'view-card-copy');
      const heading = make('div', 'view-card-heading');
      heading.append(make('strong', '', chat.title), make('time', '', formatTime(chat.updated_at)));
      const senderPrefix = !chat.last_message
        ? ''
        : chat.last_sender_id === serverState.current_user.id ? 'Вы: '
          : chat.kind === 'group' && chat.last_sender ? `${chat.last_sender}: ` : '';
      copy.append(heading, make('span', '', chat.last_message ? `${senderPrefix}${chat.last_message}` : 'Начните разговор'));
      card.append(avatar, copy);
      if (chat.unread_count) {
        const count = make('b', 'view-card-count', String(chat.unread_count));
        count.setAttribute('aria-label', `Непрочитанных сообщений: ${chat.unread_count}`);
        count.title = 'Непрочитанные сообщения';
        card.append(count);
      }
      list.append(card);
    });
  };

  const switchView = (view) => {
    currentView = view;
    listHeader.dataset.listView = view;
    app.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.view === view));
    app.querySelector('.list-panel').setAttribute('aria-label', view === 'inbox' ? 'Важное' : view === 'chats' ? 'Чаты' : staticViews[view]?.title || 'Раздел');
    if (view === 'inbox') {
      title.textContent = 'Важное'; eyebrow.textContent = 'Требует ответа';
      renderInbox();
    } else if (view === 'chats') {
      title.textContent = 'Чаты'; eyebrow.textContent = 'Все разговоры';
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderChats();
    } else {
      title.textContent = staticViews[view].title; eyebrow.textContent = staticViews[view].eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; list.hidden = false; list.innerHTML = staticViews[view].html;
    }
  };

  const messageAttachment = (message) => {
    if (!message.attachment) return null;
    if (message.attachment.kind === 'voice') {
      const player = make('div', 'native-voice');
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = message.attachment.url;
      player.append(audio);
      return player;
    }
    const link = make('a', 'file-card');
    link.href = message.attachment.url;
    link.innerHTML = `<span>${iconMarkup('file')}</span>`;
    const copy = make('div');
    copy.append(make('strong', '', message.attachment.name), make('small', '', formatSize(message.attachment.size)));
    link.append(copy);
    return link;
  };

  const messageRow = (message, chatKind = 'direct') => {
    const stateClass = message.pending ? ' is-pending' : message.failed ? ' is-failed' : '';
    const row = make('article', `message-row ${message.mine ? 'outgoing' : 'incoming'}${message.kind === 'voice' ? ' voice-message' : ''}${stateClass}`);
    row.dataset.messageId = message.id;
    row.dataset.messageSender = message.sender || (message.mine ? 'Вы' : 'Собеседник');
    row.dataset.messageBody = message.body || '';
    if (message.failed) {
      row.dataset.chatId = message.chat_id;
      row.dataset.retryBody = message.body;
      if (message.reply?.id) {
        row.dataset.retryReplyId = message.reply.id;
        row.dataset.retryReplySender = message.reply.sender || '';
        row.dataset.retryReplyBody = message.reply.body || '';
      }
    }
    const bubble = make('div', 'message-bubble');
    if (!message.mine && chatKind === 'group') bubble.append(make('small', 'message-sender', message.sender));
    if (message.reply) {
      const quote = make('div', 'message-quote');
      quote.append(make('strong', '', message.reply.sender || 'Сообщение'), make('span', '', message.reply.body || 'Вложение'));
      bubble.append(quote);
    }
    const attachment = messageAttachment(message);
    if (attachment) bubble.append(attachment);
    if (!message.attachment || (message.body && message.attachment.kind !== 'voice')) bubble.append(make('p', '', message.body));
    const meta = make('div', 'message-meta');
    meta.append(make('time', '', formatTime(message.created_at)));
    if (!message.pending && !message.failed) {
      const replyButton = make('button', 'message-reply-action', 'Ответить');
      replyButton.type = 'button';
      replyButton.dataset.action = 'reply-message';
      meta.append(replyButton);
    }
    if (message.mine) {
      if (message.failed) {
        const retry = make('button', 'message-retry', 'Повторить');
        retry.type = 'button';
        retry.dataset.action = 'retry-message';
        meta.append(retry);
      }
      const receiptText = message.pending ? '…' : message.failed ? '!' : message.read_at ? '✓✓' : '✓';
      const receiptLabel = message.pending ? 'Отправляется' : message.failed ? 'Не отправлено' : message.read_at ? 'Прочитано' : 'Сохранено на сервере';
      const receipt = make('span', 'message-receipt', receiptText);
      receipt.setAttribute('aria-label', receiptLabel);
      receipt.title = receiptLabel;
      meta.append(receipt);
    }
    bubble.append(meta);
    row.append(bubble);
    return row;
  };

  const renderMessages = (payload, preserveScroll = false) => {
    const nearBottom = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight < 100;
    const oldTop = messageArea.scrollTop;
    messageArea.replaceChildren();
    const divider = make('div', 'date-divider');
    divider.append(make('span', '', 'Переписка'));
    messageArea.append(divider);
    payload.messages.forEach((message) => {
      messageArea.append(messageRow(message, payload.chat.kind));
    });
    const failedMessages = failedSendsByChat.get(Number(payload.chat.id)) || [];
    failedMessages.forEach((message) => messageArea.append(messageRow(message, payload.chat.kind)));
    if (!payload.messages.length && !failedMessages.length) {
      const empty = make('div', 'empty-conversation');
      const emptyIcon = make('span');
      emptyIcon.innerHTML = iconMarkup('chat');
      empty.append(emptyIcon, make('strong', '', 'Начните разговор'), make('p', '', 'Первое сообщение останется в истории чата.'));
      messageArea.append(empty);
    }
    lastMessageId = payload.messages.at(-1)?.id || 0;
    if (!preserveScroll || nearBottom) messageArea.scrollTop = messageArea.scrollHeight;
    else messageArea.scrollTop = oldTop;
  };

  const openChat = async (chatId, preserveScroll = false, reveal = true) => {
    if (!chatId) return;
    try {
      if (activeChatId && activeChatId !== chatId) clearReply();
      const payload = await requestJson(`/api/chats/${chatId}/messages`);
      activeChatId = chatId;
      const stateChat = serverState?.chats.find((chat) => chat.id === chatId);
      if (stateChat) stateChat.unread_count = 0;
      headerAvatar.childNodes[0].nodeValue = payload.chat.avatar;
      headerAvatar.className = `avatar avatar-${payload.chat.accent || 'blue'}`;
      headerName.textContent = payload.chat.title;
      headerStatus.textContent = payload.chat.test_companion
        ? 'тестовый собеседник · отвечает сразу'
        : payload.chat.kind === 'group' ? 'групповой чат' : 'личный чат';
      app.querySelector('.chat-panel').setAttribute('aria-label', `Переписка: ${payload.chat.title}`);
      renderMessages(payload, preserveScroll);
      if (reveal) app.classList.add('chat-open');
      if (currentView === 'inbox') renderInbox();
      if (currentView === 'chats') renderChats();
    } catch (error) { showToast(error.message); }
  };

  const loadState = async (renderCurrent = true) => {
    serverState = await requestJson('/api/state');
    syncAttentionIndicator();
    const currentIds = new Set(serverState.inbox.filter((item) => item.status === 'active').map((item) => `${item.id}:${item.message_id || 0}`));
    if (lastKnownInboxIds.size && document.hidden) {
      const incoming = serverState.inbox.find((item) => item.status === 'active' && !lastKnownInboxIds.has(`${item.id}:${item.message_id || 0}`));
      if (incoming && Notification.permission === 'granted') new Notification(`Такт · ${incoming.title}`, { body: incoming.body || 'Новое сообщение' });
    }
    lastKnownInboxIds = currentIds;
    if (renderCurrent) switchView(currentView);
    const profileName = profilePopover.querySelector('header strong');
    const profileHandle = profilePopover.querySelector('header span');
    const avatars = app.querySelectorAll('.user-avatar');
    profileName.textContent = serverState.current_user.display_name;
    profileHandle.textContent = `@${serverState.current_user.username}`;
    avatars.forEach((avatar) => { avatar.childNodes[0].nodeValue = serverState.current_user.avatar; });
    if (!activeChatId && serverState.chats.length) activeChatId = serverState.inbox.find((item) => item.status === 'active')?.chat_id || serverState.chats[0].id;
    return serverState;
  };

  const bootAuthenticated = async () => {
    const state = await loadState(true);
    if (state.chats.length) {
      const revealChat = !window.matchMedia('(max-width: 820px)').matches;
      await openChat(activeChatId || state.chats[0].id, false, revealChat);
    }
    else {
      messageArea.innerHTML = `<div class="empty-conversation"><span>${iconMarkup('chat')}</span><strong>Создайте первый чат</strong><p>Нажмите кнопку нового чата в колонке слева.</p></div>`;
    }
  };

  const sendMessage = async (retryMessage = null) => {
    const body = String(retryMessage?.body ?? messageInput.value).trim();
    const chatId = Number(retryMessage?.chatId || activeChatId);
    if (!body || !chatId) return;
    const replySnapshot = retryMessage?.reply || replyTarget;
    const chatKind = serverState?.chats.find((chat) => chat.id === chatId)?.kind || 'direct';
    const pendingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const pendingMessage = {
      id: pendingId, body, kind: 'text', mine: true, attachment: null,
      created_at: new Date().toISOString(), read_at: null, pending: true,
      reply_to_id: replySnapshot?.id || null, reply: replySnapshot || null,
    };
    messageArea.querySelector('.empty-conversation')?.remove();
    messageArea.append(messageRow(pendingMessage, chatKind));
    messageArea.scrollTop = messageArea.scrollHeight;
    pendingSendsByChat.set(chatId, (pendingSendsByChat.get(chatId) || 0) + 1);
    if (!retryMessage) {
      messageInput.value = '';
      messageInput.style.height = 'auto';
      clearReply();
    }
    try {
      const payload = await requestJson(`/api/chats/${chatId}/messages`, {
        method: 'POST', body: JSON.stringify({ body, reply_to_id: replySnapshot?.id || null })
      });
      if (activeChatId === chatId) {
        const pendingRow = messageArea.querySelector(`[data-message-id="${pendingId}"]`);
        pendingRow?.replaceWith(messageRow(payload.message, chatKind));
        if (payload.reply) messageArea.append(messageRow(payload.reply, chatKind));
        lastMessageId = Math.max(lastMessageId, Number(payload.reply?.id || payload.message.id) || 0);
        messageArea.scrollTop = messageArea.scrollHeight;
      }
      void loadState(true).catch(() => {});
    } catch (error) {
      const failedMessage = { ...pendingMessage, chat_id: chatId, pending: false, failed: true };
      const failedMessages = failedSendsByChat.get(chatId) || [];
      failedMessages.push(failedMessage);
      failedSendsByChat.set(chatId, failedMessages);
      if (activeChatId === chatId) {
        messageArea.querySelector(`[data-message-id="${pendingId}"]`)?.replaceWith(messageRow(failedMessage, chatKind));
      }
      showToast(`${error.message}. Сообщение сохранено — нажмите «Повторить».`);
    } finally {
      const remaining = Math.max(0, (pendingSendsByChat.get(chatId) || 1) - 1);
      if (remaining) pendingSendsByChat.set(chatId, remaining);
      else pendingSendsByChat.delete(chatId);
      if (activeChatId === chatId) messageInput.focus();
    }
  };

  const uploadAttachment = async (file, kind = 'file') => {
    if (!file || !activeChatId) return;
    const form = new FormData();
    form.append('file', file, file.name || `voice-${Date.now()}.webm`);
    form.append('kind', kind);
    showToast(kind === 'voice' ? 'Отправляем голосовое…' : 'Загружаем файл…');
    try {
      await requestJson(`/api/chats/${activeChatId}/attachments`, { method: 'POST', body: form });
      await Promise.all([openChat(activeChatId), loadState(false)]);
      showToast(kind === 'voice' ? 'Голосовое отправлено' : 'Файл отправлен');
    } catch (error) { showToast(error.message); }
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast('Запись голоса не поддерживается этим браузером'); return;
    }
    if (recorder?.state === 'recording') { recorder.stop(); return; }
    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingParts = [];
      recorder = new MediaRecorder(recordingStream);
      recorder.addEventListener('dataavailable', (event) => { if (event.data.size) recordingParts.push(event.data); });
      recorder.addEventListener('stop', () => {
        window.clearTimeout(recordingTimer);
        recordingStream?.getTracks().forEach((track) => track.stop());
        const blob = new Blob(recordingParts, { type: recorder.mimeType || 'audio/webm' });
        const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type });
        recorder = null; recordingStream = null;
        void uploadAttachment(file, 'voice');
      });
      recorder.start();
      recordingTimer = window.setTimeout(() => { if (recorder?.state === 'recording') recorder.stop(); }, 120000);
      showToast('Идёт запись · нажмите «Голосовое» ещё раз, чтобы отправить');
    } catch { showToast('Разрешите доступ к микрофону в настройках браузера'); }
  };

  const updateInbox = (itemId, status, note = '', remindAt = '') => requestJson(`/api/inbox/${itemId}`, {
    method: 'PATCH', body: JSON.stringify({ status, note, remind_at: remindAt })
  });

  const openLater = (target) => {
    const card = target.closest('.inbox-card');
    pendingInboxId = Number(card?.dataset.inboxId || serverState?.inbox.find((item) => item.chat_id === activeChatId)?.id);
    if (!pendingInboxId) { showToast('Для этого сообщения напоминание уже не нужно'); return; }
    const item = serverState?.inbox.find((candidate) => candidate.id === pendingInboxId);
    app.querySelector('[data-later-note]').value = item?.note || '';
    laterDialog.showModal();
  };

  const markDone = async (target) => {
    const card = target.closest('.inbox-card');
    const id = Number(card?.dataset.inboxId || serverState?.inbox.find((item) => item.chat_id === activeChatId)?.id);
    if (!id) { showToast('Всё уже разобрано'); return; }
    try { await updateInbox(id, 'done'); await loadState(true); showToast('Отмечено как готовое'); }
    catch (error) { showToast(error.message); }
  };

  const openSearch = () => {
    searchDialog.showModal();
    window.setTimeout(() => globalSearch.focus(), 30);
  };

  const renderSearch = async (query) => {
    if (query.trim().length < 2) {
      searchResults.innerHTML = `<div class="search-empty"><span>${iconMarkup('search')}</span><p>Введите хотя бы два символа.</p></div>`; return;
    }
    try {
      const data = await requestJson(`/api/search?q=${encodeURIComponent(query)}`);
      searchResults.replaceChildren();
      if (!data.results.length) {
        searchResults.innerHTML = `<div class="search-empty"><span>${iconMarkup('search')}</span><p>В доступных вам чатах ничего не найдено.</p></div>`; return;
      }
      data.results.forEach((result) => {
        const card = make('button', 'search-source');
        card.type = 'button'; card.dataset.chatId = result.chat_id;
        const avatar = make('div', 'avatar avatar-blue', result.avatar);
        const copy = make('div');
        copy.append(make('strong', '', `${result.chat_title} · ${result.sender}`), make('span', '', result.body));
        card.append(avatar, copy, make('time', '', formatTime(result.created_at)));
        searchResults.append(card);
      });
    } catch (error) { showToast(error.message); }
  };

  const renderPeople = async () => {
    const query = peopleInput.value.split(',').at(-1).trim().replace(/^@/, '');
    if (!query) { peopleResults.innerHTML = '<p>Введите имя — Такт покажет зарегистрированных пользователей.</p>'; return; }
    try {
      const data = await requestJson(`/api/users?q=${encodeURIComponent(query)}`);
      peopleResults.replaceChildren();
      if (!data.users.length) { peopleResults.append(make('p', '', 'Никого не нашли. Проверьте логин.')); return; }
      data.users.forEach((user) => {
        const button = make('button', 'person-result');
        button.type = 'button'; button.dataset.personUsername = user.username;
        button.append(make('span', 'avatar avatar-blue', user.avatar));
        const copy = make('span'); copy.append(make('strong', '', user.display_name), make('small', '', `@${user.username}`));
        button.append(copy); peopleResults.append(button);
      });
    } catch (error) { showToast(error.message); }
  };

  const addPerson = (username) => {
    const current = peopleInput.value.split(',').slice(0, -1).map((value) => value.trim()).filter(Boolean);
    const kind = newChatForm.elements.kind.value;
    const values = kind === 'direct' ? [`@${username}`] : [...new Set([...current, `@${username}`])];
    peopleInput.value = `${values.join(', ')}${kind === 'group' ? ', ' : ''}`;
    peopleResults.innerHTML = '<p>Участник добавлен. Можно создать чат.</p>';
    peopleInput.focus();
  };

  const poll = async () => {
    if (pollBusy || !serverState) return;
    pollBusy = true;
    try {
      const state = await loadState(true);
      const activeChat = state.chats.find((chat) => chat.id === activeChatId);
      const sentReceipt = activeChat?.last_sent_message_id
        ? messageArea.querySelector(`[data-message-id="${activeChat.last_sent_message_id}"] .message-receipt`)
        : null;
      const receiptNeedsRefresh = Boolean(activeChat?.last_sent_read_at && sentReceipt?.getAttribute('aria-label') !== 'Прочитано');
      if (!document.hidden && !pendingSendsByChat.has(activeChatId) && ((activeChat?.last_message_id || 0) !== lastMessageId || receiptNeedsRefresh)) {
        await openChat(activeChatId, true, app.classList.contains('chat-open'));
      }
    } catch { /* the next cycle retries */ }
    finally { pollBusy = false; }
  };

  const schedulePoll = () => {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(async () => {
      await poll();
      schedulePoll();
    }, document.hidden ? 10000 : 1000);
  };

  const handleAction = (action, target) => {
    if (!action) return;
    if (action === 'mobile-back') app.classList.remove('chat-open');
    if (action === 'info') app.classList.add('detail-open');
    if (action === 'close-detail') app.classList.remove('detail-open');
    if (action === 'search') openSearch();
    if (action === 'new-chat') { newChatForm.reset(); app.querySelector('[data-group-title]').hidden = true; newChatDialog.showModal(); window.setTimeout(() => peopleInput.focus(), 30); }
    if (action === 'close-new-chat') newChatDialog.close();
    if (action === 'quiet') {
      const dark = document.documentElement.dataset.theme !== 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      try { localStorage.setItem('takt.theme', dark ? 'dark' : 'light'); } catch {}
      showToast(dark ? 'Тёмная тема включена' : 'Светлая тема включена');
    }
    if (action === 'profile') profilePopover.hidden = !profilePopover.hidden;
    if (action === 'sessions') showToast('Сеанс защищён cookie HttpOnly');
    if (action === 'privacy') showToast('Доступ к чатам проверяется на сервере');
    if (action === 'notifications') {
      if (!('Notification' in window)) showToast('Уведомления не поддерживаются');
      else void Notification.requestPermission().then((value) => showToast(value === 'granted' ? 'Уведомления включены' : 'Уведомления не разрешены'));
    }
    if (action === 'logout') void requestJson('/api/auth/logout', { method: 'POST' }).then(() => { serverState = null; csrfToken = ''; profilePopover.hidden = true; showAuth(); });
    if (action === 'demo-login') void requestJson('/api/auth/demo', { method: 'POST' }).then(async (data) => { csrfToken = data.csrf_token || ''; hideAuth(); await bootAuthenticated(); }).catch((error) => { authError.textContent = error.message; authError.hidden = false; });
    if (action === 'reply') {
      const card = target.closest('.inbox-card');
      const item = serverState?.inbox.find((candidate) => candidate.id === Number(card?.dataset.inboxId));
      if (card?.dataset.chatId) {
        void openChat(Number(card.dataset.chatId)).then(() => showReplyTarget({
          id: item?.message_id, body: item?.body, sender: item?.title,
        }));
      }
    }
    if (action === 'reply-message') {
      const row = target.closest('.message-row');
      showReplyTarget({ id: row?.dataset.messageId, body: row?.dataset.messageBody, sender: row?.dataset.messageSender });
    }
    if (action === 'cancel-reply') clearReply();
    if (action === 'later') openLater(target);
    if (action === 'restore') {
      const id = Number(target.closest('.inbox-card')?.dataset.inboxId);
      if (id) void updateInbox(id, 'active').then(() => loadState(true)).then(() => showToast('Сообщение возвращено в важное')).catch((error) => showToast(error.message));
    }
    if (action === 'done') void markDone(target);
    if (action === 'clear-all') {
      const activeIds = (serverState?.inbox || []).filter((item) => item.status === 'active').map((item) => item.id);
      void Promise.all(activeIds.map((id) => updateInbox(id, 'done')))
        .then(() => loadState(true)).then(() => showToast('Все важные сообщения разобраны')).catch((error) => showToast(error.message));
    }
    if (action === 'attach') attachmentPopover.hidden = !attachmentPopover.hidden;
    if (action === 'emoji') { messageInput.value += ' ✨'; messageInput.focus(); }
    if (action === 'send') void sendMessage();
    if (action === 'retry-message') {
      const row = target.closest('.message-row');
      const chatId = Number(row?.dataset.chatId);
      const body = row?.dataset.retryBody || '';
      if (chatId && body) {
        failedSendsByChat.set(chatId, (failedSendsByChat.get(chatId) || []).filter((message) => String(message.id) !== row.dataset.messageId));
        row.remove();
        const replyId = Number(row.dataset.retryReplyId) || null;
        const reply = replyId ? { id: replyId, sender: row.dataset.retryReplySender || '', body: row.dataset.retryReplyBody || '' } : null;
        void sendMessage({ chatId, body, reply });
      }
    }
    if (action === 'call') showToast('Звонки ещё не подключены');
    if (action === 'summary' || action === 'refresh-summary') showToast('Автоматические сводки появятся после подключения модели');
    if (action === 'source') app.classList.remove('detail-open');
  };

  app.addEventListener('click', (event) => {
    const viewButton = event.target.closest('[data-view]');
    if (viewButton) { switchView(viewButton.dataset.view); app.classList.remove('detail-open'); }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      currentInboxFilter = filter.dataset.filter;
      renderInbox();
    }
    const chatCard = event.target.closest('[data-chat-id]');
    if (chatCard && !event.target.closest('[data-action]')) {
      if (searchDialog.open) searchDialog.close();
      void openChat(Number(chatCard.dataset.chatId));
    }
    const actionTarget = event.target.closest('[data-action]');
    handleAction(actionTarget?.dataset.action, actionTarget);
    const authTab = event.target.closest('[data-auth-mode]');
    if (authTab) setAuthMode(authTab.dataset.authMode);
    const hint = event.target.closest('[data-search-query]');
    if (hint) { globalSearch.value = hint.dataset.searchQuery; void renderSearch(globalSearch.value); }
    const laterOption = event.target.closest('[data-later-option]');
    if (laterOption) {
      const note = app.querySelector('[data-later-note]').value.trim();
      const reminder = reminderFromOption(laterOption);
      if (!reminder) { showToast('Не удалось определить время напоминания'); return; }
      laterDialog.close();
      void updateInbox(pendingInboxId, 'later', note, reminder.remindAt)
        .then(() => loadState(true)).then(() => showToast(`Вернём в важное: ${reminder.label}`)).catch((error) => showToast(error.message));
    }
    const attachment = event.target.closest('[data-attachment]');
    if (attachment) {
      attachmentPopover.hidden = true;
      if (attachment.dataset.attachment === 'voice') void startRecording(); else fileInput.click();
    }
    const person = event.target.closest('[data-person-username]');
    if (person) addPerson(person.dataset.personUsername);
  });

  app.addEventListener('keydown', (event) => {
    const card = event.target.closest?.('[data-chat-id]');
    if (!card || event.target.closest('[data-action]') || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    void openChat(Number(card.dataset.chatId));
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = app.querySelector('[data-auth-submit]');
    submit.disabled = true; authError.hidden = true;
    const payload = { username: authForm.elements.username.value, password: authForm.elements.password.value };
    if (authMode === 'register') payload.display_name = authForm.elements.display_name.value;
    try {
      const data = await requestJson(`/api/auth/${authMode}`, { method: 'POST', body: JSON.stringify(payload) });
      csrfToken = data.csrf_token || ''; authForm.reset(); hideAuth(); await bootAuthenticated();
    } catch (error) { authError.textContent = error.message; authError.hidden = false; }
    finally { submit.disabled = false; }
  });

  newChatForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = app.querySelector('[data-new-chat-error]');
    const button = newChatForm.querySelector('[type="submit"]');
    const usernames = newChatForm.elements.usernames.value.split(',').map((value) => value.trim().replace(/^@/, '')).filter(Boolean);
    button.disabled = true; errorBox.hidden = true;
    try {
      const data = await requestJson('/api/chats', { method: 'POST', body: JSON.stringify({ kind: newChatForm.elements.kind.value, title: newChatForm.elements.title.value, usernames }) });
      newChatDialog.close(); await loadState(false); switchView('chats'); await openChat(data.chat.id); showToast(data.existing ? 'Этот чат уже существует' : 'Чат создан');
    } catch (error) { errorBox.textContent = error.message; errorBox.hidden = false; }
    finally { button.disabled = false; }
  });

  newChatForm.addEventListener('change', (event) => {
    if (event.target.name === 'kind') {
      app.querySelector('[data-group-title]').hidden = event.target.value !== 'group';
      peopleInput.value = '';
    }
  });

  peopleInput.addEventListener('input', () => {
    window.clearTimeout(peopleTimer);
    peopleTimer = window.setTimeout(() => void renderPeople(), 180);
  });
  globalSearch.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void renderSearch(globalSearch.value), 220);
  });
  messageInput.addEventListener('input', () => {
    messageInput.style.height = 'auto';
    messageInput.style.height = `${Math.min(120, messageInput.scrollHeight)}px`;
    messageInput.style.overflowY = messageInput.scrollHeight > 120 ? 'auto' : 'hidden';
  });
  messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendMessage(); }
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) void uploadAttachment(file);
    fileInput.value = '';
  });
  authDialog.addEventListener('cancel', (event) => event.preventDefault());
  document.addEventListener('click', (event) => {
    if (!event.target.closest('[data-attachment-popover], [data-action="attach"]')) attachmentPopover.hidden = true;
    if (!event.target.closest('[data-profile-popover], [data-action="profile"]')) profilePopover.hidden = true;
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && serverState) { event.preventDefault(); openSearch(); }
    if (event.key === 'Escape') { attachmentPopover.hidden = true; profilePopover.hidden = true; }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void poll();
    schedulePoll();
  });

  try { document.documentElement.dataset.theme = localStorage.getItem('takt.theme') || 'light'; } catch {}
  setAuthMode('login');
  void establishFrontendSession().then((authenticated) => { if (authenticated) return bootAuthenticated(); return null; }).catch(() => showAuth());
  schedulePoll();
})();
