(() => {
  const app = document.querySelector('#messenger-app');
  if (!app) return;

  const list = app.querySelector('[data-inbox-list]');
  let inboxMarkup = list.innerHTML;
  const title = app.querySelector('[data-view-title]');
  const eyebrow = app.querySelector('[data-view-eyebrow]');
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

  let toastTimer = 0;
  let searchTimer = 0;
  let currentView = 'inbox';
  let activeChatId = 1;
  let pendingInboxId = null;
  let serverState = null;

  const staticViews = {
    spaces: {
      title: 'Пространства',
      eyebrow: 'Команды и темы',
      html: `
        <p class="section-label">Ваши пространства</p>
        <article class="space-card" tabindex="0" data-space="Работа"><span>▣</span><div><strong>Работа</strong><small>5 тем · 24 участника</small></div><span>›</span></article>
        <article class="space-card" tabindex="0" data-space="Дизайн‑команда"><span>◈</span><div><strong>Дизайн‑команда</strong><small>4 темы · 12 участников</small></div><span>›</span></article>
        <article class="space-card" tabindex="0" data-space="Маркетинг"><span>⌁</span><div><strong>Маркетинг</strong><small>3 темы · 18 участников</small></div><span>›</span></article>
        <article class="space-card" tabindex="0" data-space="Личный проект"><span>□</span><div><strong>Личный проект</strong><small>2 темы · 3 участника</small></div><span>›</span></article>
        <p class="section-label">Темы с обновлениями</p>
        <article class="view-card" tabindex="0"><div class="avatar avatar-mint">О</div><div class="view-card-copy"><div class="view-card-heading"><strong>Общее</strong><time>12</time></div><span>86 новых сообщений · 2 решения</span></div></article>
        <article class="view-card" tabindex="0"><div class="avatar avatar-lilac">В</div><div class="view-card-copy"><div class="view-card-heading"><strong>Вопросы</strong><time>3</time></div><span>Сергей упомянул вас</span></div></article>`
    },
    calls: {
      title: 'Звонки',
      eyebrow: 'История и встречи',
      html: `
        <p class="section-label">Запланировано</p>
        <article class="space-card" tabindex="0"><span>◷</span><div><strong>Сверка макетов</strong><small>Сегодня, 16:30 · Дизайн‑команда</small></div><span>›</span></article>
        <p class="section-label">Недавние</p>
        <article class="call-card"><div class="avatar avatar-peach">М</div><div class="call-card-copy"><strong>Мама</strong><span>Пропущенный · сегодня, 9:47</span></div><button type="button" data-action="call">Позвонить</button></article>
        <article class="call-card"><div class="avatar avatar-blue">ИП</div><div class="call-card-copy"><strong>Илья Попов</strong><span>12 минут · вчера</span></div><button type="button" data-action="call">Позвонить</button></article>
        <article class="call-card"><div class="avatar avatar-lilac">РГ</div><div class="call-card-copy"><strong>Рабочая группа</strong><span>Встреча · 43 минуты</span></div><button type="button" data-action="summary">Расшифровка</button></article>`
    }
  };

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const showToast = (text) => {
    window.clearTimeout(toastTimer);
    toast.textContent = text;
    toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2800);
  };

  const requestJson = async (url, options = {}) => {
    const response = await fetch(url, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Не удалось выполнить запрос');
    return data;
  };

  const formatTime = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  };

  const setInboxCount = () => {
    const count = list.querySelectorAll('.inbox-card:not([hidden])').length;
    const badge = app.querySelector('[data-view="inbox"] b');
    const ring = app.querySelector('.summary-ring strong');
    const chip = app.querySelector('[data-filter="all"] span');
    [badge, ring, chip].forEach((node) => { if (node) node.textContent = String(count); });
    if (badge) badge.hidden = count === 0;
    if (!count && currentView === 'inbox') {
      list.hidden = true;
      filterRow.hidden = true;
      attention.hidden = true;
      caughtUp.hidden = false;
    }
  };

  const createInboxCard = (item) => {
    const card = make('article', 'inbox-card');
    card.tabIndex = 0;
    card.dataset.inboxId = String(item.id);
    card.dataset.chatId = String(item.chat_id);
    card.dataset.kind = item.kind;

    const avatar = make('div', `avatar avatar-${item.accent || 'blue'}`, item.avatar);
    const main = make('div', 'card-main');
    const heading = make('div', 'card-heading');
    heading.append(make('strong', '', item.title), make('time', '', formatTime(item.created_at)));
    main.append(heading, make('p', '', item.body || 'Требует внимания'));

    if (item.kind === 'reply') {
      const actions = make('div', 'quick-actions');
      const reply = make('button', 'primary-mini', 'Ответить');
      reply.type = 'button'; reply.dataset.action = 'reply';
      const later = make('button', '', 'Позже');
      later.type = 'button'; later.dataset.action = 'later';
      const done = make('button', '', 'Готово');
      done.type = 'button'; done.dataset.action = 'done';
      actions.append(reply, later, done);
      main.append(actions);
    } else if (item.kind === 'summary') {
      const context = make('div', 'context-line');
      ['2 решения', '1 упоминание', '1 файл'].forEach((label) => context.append(make('span', '', label)));
      const summary = make('button', 'summary-link', 'Показать кратко →');
      summary.type = 'button'; summary.dataset.action = 'summary';
      main.append(context, summary);
    } else if (item.kind === 'call') {
      const call = make('button', 'summary-link', 'Перезвонить →');
      call.type = 'button'; call.dataset.action = 'call';
      main.append(call);
    } else {
      const context = make('div', 'context-line');
      context.append(make('span', '', 'Вернулось во входящие'));
      main.append(context);
    }
    card.append(avatar, main);
    return card;
  };

  const renderInbox = () => {
    if (!serverState) return;
    list.replaceChildren(...serverState.inbox.map(createInboxCard));
    inboxMarkup = list.innerHTML;
    caughtUp.hidden = serverState.inbox.length > 0;
    setInboxCount();
  };

  const createChatCard = (chat) => {
    const card = make('article', `view-card${chat.id === activeChatId ? ' is-active' : ''}`);
    card.tabIndex = 0;
    card.dataset.chatId = String(chat.id);
    card.dataset.chatName = chat.title;
    const avatar = make('div', `avatar avatar-${chat.accent || 'blue'}`, chat.avatar);
    const copy = make('div', 'view-card-copy');
    const heading = make('div', 'view-card-heading');
    heading.append(make('strong', '', chat.title), make('time', '', formatTime(chat.updated_at)));
    copy.append(heading, make('span', '', chat.last_kind === 'voice' ? 'Голосовое сообщение' : (chat.last_message || 'Новый диалог')));
    card.append(avatar, copy);
    if (chat.attention_count) card.append(make('span', 'view-card-count', String(chat.attention_count)));
    return card;
  };

  const renderChats = () => {
    list.replaceChildren(make('p', 'section-label', 'Все разговоры'), ...serverState.chats.map(createChatCard));
  };

  const switchView = (view) => {
    currentView = view;
    app.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.view === view));
    caughtUp.hidden = true;
    list.hidden = false;
    if (view === 'inbox') {
      title.textContent = 'Входящие';
      eyebrow.textContent = 'Только важное';
      if (serverState) renderInbox(); else list.innerHTML = inboxMarkup;
      attention.hidden = false;
      filterRow.hidden = false;
      setInboxCount();
      return;
    }
    attention.hidden = true;
    filterRow.hidden = true;
    if (view === 'chats') {
      title.textContent = 'Чаты';
      eyebrow.textContent = 'Все разговоры';
      if (serverState) renderChats();
      return;
    }
    title.textContent = staticViews[view].title;
    eyebrow.textContent = staticViews[view].eyebrow;
    list.innerHTML = staticViews[view].html;
  };

  const createVoicePlayer = (message) => {
    const wrapper = make('div', 'voice-player');
    const play = make('button', '', '▶');
    play.type = 'button'; play.dataset.action = 'play-voice'; play.setAttribute('aria-label', 'Воспроизвести');
    const wave = make('div', 'waveform');
    wave.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 16; i += 1) wave.append(document.createElement('i'));
    wrapper.append(play, wave, make('span', '', '0:36'));
    const toggle = make('button', 'transcript-toggle', 'Показать расшифровку');
    toggle.type = 'button'; toggle.dataset.action = 'transcript';
    const transcript = make('div', 'transcript');
    transcript.hidden = true; transcript.dataset.transcript = '';
    transcript.append(make('p', '', message.body));
    return [wrapper, toggle, transcript];
  };

  const createMessageRow = (message) => {
    const row = make('article', `message-row ${message.mine ? 'outgoing' : 'incoming'}${message.kind === 'voice' ? ' voice-message' : ''}`);
    const bubble = make('div', 'message-bubble');
    if (message.kind === 'voice') bubble.append(...createVoicePlayer(message));
    else bubble.append(make('p', '', message.body));
    const meta = make('div', 'message-meta');
    if (!message.mine) meta.append(make('span', '', message.sender));
    meta.append(make('time', '', formatTime(message.created_at)));
    if (message.mine) meta.append(make('span', '', '✓'));
    bubble.append(meta);
    row.append(bubble);
    return row;
  };

  const openChat = async (chatId) => {
    try {
      const data = await requestJson(`/api/chats/${chatId}/messages`);
      activeChatId = chatId;
      headerName.textContent = data.chat.title;
      headerStatus.textContent = data.chat.kind === 'group' ? 'группа · сообщения сохраняются' : 'личный чат · сообщения сохраняются';
      headerAvatar.className = `avatar avatar-${data.chat.accent || 'blue'}`;
      headerAvatar.textContent = data.chat.avatar;
      const date = make('div', 'date-divider');
      date.append(make('span', '', 'Сегодня'));
      messageArea.replaceChildren(date, ...data.messages.map(createMessageRow));
      messageArea.scrollTop = messageArea.scrollHeight;
      app.classList.add('chat-open');
      if (currentView === 'chats') renderChats();
    } catch (error) {
      showToast(error.message);
    }
  };

  const openSearch = () => {
    if (!searchDialog.open) searchDialog.showModal();
    window.setTimeout(() => globalSearch.focus(), 40);
  };

  const renderSearch = async (query) => {
    const value = query.trim();
    if (!value) {
      searchResults.innerHTML = '<div class="search-empty"><span>⌕</span><p>Поиск работает по сообщениям в локальной базе и показывает исходный чат.</p></div>';
      return;
    }
    searchResults.innerHTML = '<div class="search-empty"><span>···</span><p>Ищем в переписке…</p></div>';
    try {
      const data = await requestJson(`/api/search?q=${encodeURIComponent(value)}`);
      searchResults.replaceChildren();
      if (!data.results.length) {
        const empty = make('div', 'search-empty');
        empty.append(make('span', '', '⌕'), make('p', '', 'Совпадений пока нет. Попробуйте ключевое слово из сообщения.'));
        searchResults.append(empty);
        return;
      }
      data.results.forEach((result) => {
        const source = make('article', 'search-source');
        source.tabIndex = 0;
        source.dataset.chatId = String(result.chat_id);
        source.append(make('div', 'avatar avatar-blue', result.avatar));
        const copy = make('div');
        copy.append(make('strong', '', result.chat_title), make('span', '', result.body));
        source.append(copy, make('time', '', formatTime(result.created_at)));
        searchResults.append(source);
      });
    } catch (error) {
      searchResults.replaceChildren(make('div', 'search-empty', error.message));
    }
  };

  const openLater = (target) => {
    const card = target?.closest('.inbox-card') || list.querySelector('.inbox-card.is-active');
    pendingInboxId = card?.dataset.inboxId ? Number(card.dataset.inboxId) : null;
    if (!laterDialog.open) laterDialog.showModal();
  };

  const sendMessage = async () => {
    const text = messageInput.value.trim();
    if (!text) {
      showToast('Напишите сообщение');
      return;
    }
    messageInput.disabled = true;
    try {
      const data = await requestJson(`/api/chats/${activeChatId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: text })
      });
      messageArea.append(createMessageRow(data.message));
      messageInput.value = '';
      replying.hidden = true;
      messageInput.style.height = '';
      messageArea.scrollTo({ top: messageArea.scrollHeight, behavior: 'smooth' });
      await loadState(false);
    } catch (error) {
      showToast(error.message);
    } finally {
      messageInput.disabled = false;
      messageInput.focus();
    }
  };

  const updateInbox = async (itemId, status, note = '', remindAt = '') => {
    if (!itemId) return;
    await requestJson(`/api/inbox/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note, remind_at: remindAt })
    });
  };

  const markDone = async (target) => {
    const card = target.closest('.inbox-card');
    const itemId = card?.dataset.inboxId ? Number(card.dataset.inboxId) : pendingInboxId;
    try {
      if (itemId) await updateInbox(itemId, 'done');
      if (card) card.remove();
      const focus = app.querySelector('.focus-card');
      if (!card && focus) focus.innerHTML = '<div class="completed-mark">✓</div><h3>Готово</h3><p>Личный статус сохранён в базе.</p>';
      if (serverState && itemId) serverState.inbox = serverState.inbox.filter((item) => item.id !== itemId);
      setInboxCount();
      showToast('Отмечено как готовое · сохранено');
    } catch (error) {
      showToast(error.message);
    }
  };

  const handleAction = (action, target) => {
    if (!action) return;
    if (action === 'mobile-back') app.classList.remove('chat-open');
    if (action === 'info') app.classList.add('detail-open');
    if (action === 'close-detail') app.classList.remove('detail-open');
    if (action === 'search') openSearch();
    if (action === 'quiet') {
      const dark = document.documentElement.dataset.theme !== 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      try { localStorage.setItem('takt.theme', dark ? 'dark' : 'light'); } catch {}
      showToast(dark ? 'Тёмная тема включена' : 'Светлая тема включена');
    }
    if (action === 'profile') profilePopover.hidden = !profilePopover.hidden;
    if (['sessions', 'notifications', 'privacy'].includes(action)) showToast({ sessions: 'Локальный сеанс активен', notifications: 'Спокойные уведомления включены', privacy: 'Локальные данные не покидают устройство' }[action]);
    if (action === 'reply') {
      const card = target.closest('.inbox-card');
      if (card?.dataset.chatId) void openChat(Number(card.dataset.chatId));
      replying.hidden = false;
      messageInput.focus();
    }
    if (action === 'cancel-reply') replying.hidden = true;
    if (action === 'later') openLater(target);
    if (action === 'done') void markDone(target);
    if (action === 'clear-all') {
      const cards = [...list.querySelectorAll('.inbox-card')];
      void Promise.all(cards.map((card) => updateInbox(Number(card.dataset.inboxId), 'done')))
        .then(() => loadState(true))
        .then(() => showToast('Все важные сообщения разобраны'))
        .catch((error) => showToast(error.message));
    }
    if (action === 'summary') {
      app.classList.add('detail-open');
      showToast('Сводка связана с исходными сообщениями');
    }
    if (action === 'source') {
      app.classList.remove('detail-open');
      messageArea.querySelector('.incoming')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (action === 'refresh-summary') showToast('Сводка актуальна');
    if (action === 'transcript') {
      const transcript = target.closest('.message-bubble')?.querySelector('[data-transcript]');
      if (!transcript) return;
      transcript.hidden = !transcript.hidden;
      target.textContent = transcript.hidden ? 'Показать расшифровку' : 'Скрыть расшифровку';
    }
    if (action === 'play-voice') {
      const playing = target.dataset.playing === 'true';
      target.dataset.playing = String(!playing);
      target.textContent = playing ? '▶' : 'Ⅱ';
      target.closest('.voice-player')?.classList.toggle('is-playing', !playing);
      if (!playing) window.setTimeout(() => { target.dataset.playing = 'false'; target.textContent = '▶'; target.closest('.voice-player')?.classList.remove('is-playing'); }, 3600);
    }
    if (action === 'attach') attachmentPopover.hidden = !attachmentPopover.hidden;
    if (action === 'emoji') { messageInput.value += ' ✨'; messageInput.focus(); }
    if (action === 'send') void sendMessage();
    if (action === 'call') showToast('Звонки ещё не подключены к транспортному серверу');
    if (action === 'message-menu') showToast('Ответить · Позже · Реакция · Ещё');
  };

  app.addEventListener('click', (event) => {
    const viewButton = event.target.closest('[data-view]');
    if (viewButton) switchView(viewButton.dataset.view);

    const filter = event.target.closest('[data-filter]');
    if (filter) {
      app.querySelectorAll('[data-filter]').forEach((item) => item.classList.toggle('is-active', item === filter));
      list.querySelectorAll('.inbox-card').forEach((card) => { card.hidden = filter.dataset.filter !== 'all' && card.dataset.kind !== filter.dataset.filter; });
    }

    const chatCard = event.target.closest('[data-chat-id]');
    if (chatCard && !event.target.closest('button')) {
      if (searchDialog.open) searchDialog.close();
      void openChat(Number(chatCard.dataset.chatId));
    }
    const space = event.target.closest('[data-space]');
    if (space) showToast(`Пространство «${space.dataset.space}» будет подключено на следующем этапе`);

    const actionTarget = event.target.closest('[data-action]');
    handleAction(actionTarget?.dataset.action, actionTarget);

    const hint = event.target.closest('[data-search-query]');
    if (hint) {
      globalSearch.value = hint.dataset.searchQuery;
      void renderSearch(globalSearch.value);
    }

    const laterOption = event.target.closest('[data-later-value]');
    if (laterOption) {
      const note = app.querySelector('[data-later-note]').value.trim();
      const remindAt = laterOption.dataset.laterValue;
      laterDialog.close();
      void updateInbox(pendingInboxId, 'later', note, remindAt)
        .then(() => loadState(true))
        .then(() => showToast(`Вернём во входящие: ${remindAt}`))
        .catch((error) => showToast(error.message));
    }

    const attachment = event.target.closest('[data-attachment]');
    if (attachment) {
      attachmentPopover.hidden = true;
      if (attachment.dataset.attachment === 'voice') showToast('Запись голоса будет подключена вместе с загрузкой медиа');
      else fileInput.click();
    }
  });

  app.addEventListener('keydown', (event) => {
    const card = event.target.closest('.inbox-card, .view-card, .space-card, .search-source');
    if (card && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      card.click();
    }
  });

  globalSearch.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void renderSearch(globalSearch.value), 220);
  });

  messageInput.addEventListener('input', () => {
    messageInput.style.height = 'auto';
    messageInput.style.height = `${Math.min(120, messageInput.scrollHeight)}px`;
  });
  messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    messageInput.value = `Файл: ${file.name}`;
    void sendMessage();
    fileInput.value = '';
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('[data-attachment-popover], [data-action="attach"]')) attachmentPopover.hidden = true;
    if (!event.target.closest('[data-profile-popover], [data-action="profile"]')) profilePopover.hidden = true;
  });
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openSearch();
    }
    if (event.key === 'Escape') {
      attachmentPopover.hidden = true;
      profilePopover.hidden = true;
    }
  });

  const loadState = async (renderCurrent = true) => {
    try {
      serverState = await requestJson('/api/state');
      if (renderCurrent) switchView(currentView);
      const profileName = profilePopover.querySelector('header strong');
      const profileHandle = profilePopover.querySelector('header span');
      if (profileName) profileName.textContent = serverState.current_user.display_name;
      if (profileHandle) profileHandle.textContent = `@${serverState.current_user.username}`;
      return serverState;
    } catch (error) {
      showToast('Сервер данных недоступен · показан резервный интерфейс');
      return null;
    }
  };

  try { document.documentElement.dataset.theme = localStorage.getItem('takt.theme') || 'light'; } catch {}
  void loadState(true).then((state) => { if (state) void openChat(activeChatId); });
})();
