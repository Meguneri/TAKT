(() => {
  const app = document.querySelector('#messenger-app');
  if (!app) return;

  const list = app.querySelector('[data-inbox-list]');
  const originalInbox = list.innerHTML;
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
  let toastTimer = 0;
  let searchTimer = 0;
  let currentView = 'inbox';

  const views = {
    chats: {
      title: 'Чаты',
      eyebrow: 'Все разговоры',
      html: `
        <p class="section-label">Закреплённые</p>
        <article class="view-card is-active" tabindex="0" data-chat-name="Антон"><div class="avatar avatar-blue">А</div><div class="view-card-copy"><div class="view-card-heading"><strong>Антон</strong><time>10:36</time></div><span>Голосовое сообщение · 0:36</span></div></article>
        <article class="view-card" tabindex="0" data-chat-name="Семья"><div class="avatar avatar-peach">С</div><div class="view-card-copy"><div class="view-card-heading"><strong>Семья</strong><time>10:12</time></div><span>Мама: Окей, завтра в 19:00</span></div><span class="view-card-count">5</span></article>
        <p class="section-label">Недавние</p>
        <article class="view-card" tabindex="0" data-chat-name="Рабочая группа"><div class="avatar avatar-lilac">РГ</div><div class="view-card-copy"><div class="view-card-heading"><strong>Рабочая группа</strong><time>9:58</time></div><span>Сергей: Прикрепил файл</span></div><span class="view-card-count">12</span></article>
        <article class="view-card" tabindex="0" data-chat-name="Дизайн‑проект"><div class="avatar avatar-mint">ДП</div><div class="view-card-copy"><div class="view-card-heading"><strong>Дизайн‑проект</strong><time>9:41</time></div><span>Андрей: Согласен с правками</span></div></article>
        <article class="view-card" tabindex="0" data-chat-name="Маркетинг"><div class="avatar avatar-blue">М</div><div class="view-card-copy"><div class="view-card-heading"><strong>Маркетинг</strong><time>вчера</time></div><span>Ксения: Запланировал встречу</span></div></article>
        <article class="view-card" tabindex="0" data-chat-name="Ира Смирнова"><div class="avatar avatar-peach">ИС</div><div class="view-card-copy"><div class="view-card-heading"><strong>Ира Смирнова</strong><time>вчера</time></div><span>Поняла, спасибо!</span></div></article>`
    },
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

  const showToast = (text) => {
    window.clearTimeout(toastTimer);
    toast.textContent = text;
    toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2600);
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

  const switchView = (view) => {
    currentView = view;
    app.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', button.dataset.view === view));
    caughtUp.hidden = true;
    list.hidden = false;
    if (view === 'inbox') {
      title.textContent = 'Входящие';
      eyebrow.textContent = 'Среда, 26 августа';
      list.innerHTML = originalInbox;
      attention.hidden = false;
      filterRow.hidden = false;
      setInboxCount();
    } else {
      title.textContent = views[view].title;
      eyebrow.textContent = views[view].eyebrow;
      list.innerHTML = views[view].html;
      attention.hidden = true;
      filterRow.hidden = true;
    }
  };

  const openSearch = () => {
    if (!searchDialog.open) searchDialog.showModal();
    window.setTimeout(() => globalSearch.focus(), 40);
  };

  const renderSearch = (query) => {
    const value = query.trim();
    if (!value) {
      searchResults.innerHTML = '<div class="search-empty"><span>⌕</span><p>Поиск понимает обычные фразы и всегда показывает исходные сообщения.</p></div>';
      return;
    }
    const isVoice = /голос|расход/i.test(value);
    const isMeeting = /встреч|перенес/i.test(value);
    const answer = isVoice
      ? 'Антон просил проверить вкладку с расходами и отправить финальную версию до 17:00.'
      : isMeeting
        ? 'Встречу дизайн‑команды перенесли на четверг, 16:30. Решение подтверждено Ксенией.'
        : 'Итоговая таблица обсуждалась сегодня с Антоном. Он ждёт файл после финальной сверки.';
    const source = isMeeting ? 'Рабочая группа' : 'Антон';
    searchResults.innerHTML = `<div class="search-answer"><small>Нашлось по смыслу</small><p>${answer}</p></div><article class="search-source"><div class="avatar ${isMeeting ? 'avatar-lilac' : 'avatar-blue'}">${isMeeting ? 'РГ' : 'А'}</div><div><strong>${source}</strong><span>${isMeeting ? 'Тогда фиксируем четверг, 16:30.' : 'Сможешь сегодня прислать итоговую таблицу?'}</span></div><time>сегодня</time></article>`;
  };

  const openLater = () => {
    if (!laterDialog.open) laterDialog.showModal();
  };

  const addOutgoingMessage = (text, note = '') => {
    const row = document.createElement('article');
    row.className = 'message-row outgoing';
    const now = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `<div class="message-bubble">${note ? `<div class="message-quote">${note}</div>` : ''}<p></p><div class="message-meta"><time>${now}</time><span>✓</span></div></div>`;
    row.querySelector('p').textContent = text;
    messageArea.append(row);
    messageArea.scrollTo({ top: messageArea.scrollHeight, behavior: 'smooth' });
  };

  const sendMessage = () => {
    const text = messageInput.value.trim();
    if (!text) {
      showToast('Напишите сообщение или удерживайте кнопку для голосового');
      return;
    }
    const note = replying.hidden ? '' : 'Ответ на просьбу прислать итоговую таблицу';
    addOutgoingMessage(text, note);
    messageInput.value = '';
    replying.hidden = true;
    messageInput.style.height = '';
  };

  const markDone = (target) => {
    const card = target.closest('.inbox-card');
    if (card) {
      card.style.opacity = '0';
      card.style.transform = 'translateX(-8px)';
      window.setTimeout(() => { card.remove(); setInboxCount(); }, 180);
    } else {
      const focus = app.querySelector('.focus-card');
      focus.innerHTML = '<div class="completed-mark">✓</div><h3>Готово</h3><p>Личный статус обновлён. Антон этого не увидит.</p>';
    }
    showToast('Отмечено как готовое · статус виден только вам');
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
      try { localStorage.setItem('ticho.theme', dark ? 'dark' : 'light'); } catch {}
      showToast(dark ? 'Тёмная тема включена' : 'Светлая тема включена');
    }
    if (action === 'profile') profilePopover.hidden = !profilePopover.hidden;
    if (['sessions', 'notifications', 'privacy'].includes(action)) showToast({ sessions: '2 активных устройства · всё в порядке', notifications: 'Открыты спокойные уведомления', privacy: 'Приватность настроена по умолчанию' }[action]);
    if (action === 'reply') {
      replying.hidden = false;
      messageInput.focus();
      app.classList.add('chat-open');
    }
    if (action === 'cancel-reply') replying.hidden = true;
    if (action === 'later') openLater();
    if (action === 'done') markDone(target);
    if (action === 'clear-all') {
      list.querySelectorAll('.inbox-card').forEach((card, index) => window.setTimeout(() => { card.remove(); setInboxCount(); }, index * 70));
    }
    if (action === 'summary') {
      app.classList.add('detail-open');
      showToast('Сводка собрана из исходных сообщений');
    }
    if (action === 'source') {
      app.classList.remove('detail-open');
      messageArea.querySelector('.incoming')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast('Показано исходное сообщение');
    }
    if (action === 'refresh-summary') showToast('Сводка актуальна · обновлено сейчас');
    if (action === 'transcript') {
      const transcript = app.querySelector('[data-transcript]');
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
    if (action === 'emoji') {
      messageInput.value += ' ✨';
      messageInput.focus();
    }
    if (action === 'send') sendMessage();
    if (action === 'call') showToast('Вызов начнётся после подтверждения собеседника');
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

    const card = event.target.closest('.inbox-card, .view-card, .space-card');
    if (card && !event.target.closest('button')) {
      list.querySelectorAll('.inbox-card, .view-card, .space-card').forEach((item) => item.classList.toggle('is-active', item === card));
      app.classList.add('chat-open');
      if (card.dataset.chatName && card.dataset.chatName !== 'Антон') showToast(`Открыт демо‑диалог «${card.dataset.chatName}»`);
      if (card.dataset.space) showToast(`Открыто пространство «${card.dataset.space}»`);
    }

    const actionTarget = event.target.closest('[data-action]');
    handleAction(actionTarget?.dataset.action, actionTarget);

    const hint = event.target.closest('[data-search-query]');
    if (hint) {
      globalSearch.value = hint.dataset.searchQuery;
      renderSearch(globalSearch.value);
    }

    const laterOption = event.target.closest('[data-later-value]');
    if (laterOption) {
      const note = app.querySelector('[data-later-note]').value.trim();
      laterDialog.close();
      showToast(`Вернём во входящие: ${laterOption.dataset.laterValue}${note ? ' · заметка сохранена' : ''}`);
    }

    const attachment = event.target.closest('[data-attachment]');
    if (attachment) {
      attachmentPopover.hidden = true;
      if (attachment.dataset.attachment === 'voice') showToast('Удерживайте кнопку отправки, чтобы записать голосовое');
      else fileInput.click();
    }
  });

  app.addEventListener('keydown', (event) => {
    const card = event.target.closest('.inbox-card, .view-card, .space-card');
    if (card && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      card.click();
    }
  });

  globalSearch.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => renderSearch(globalSearch.value), 180);
  });

  messageInput.addEventListener('input', () => {
    messageInput.style.height = 'auto';
    messageInput.style.height = `${Math.min(100, messageInput.scrollHeight)}px`;
  });
  messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    addOutgoingMessage(`Прикреплён файл: ${file.name}`);
    showToast('Файл добавлен локально · загрузка на сервер не выполнялась');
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

  try {
    document.documentElement.dataset.theme = localStorage.getItem('ticho.theme') || 'light';
  } catch {}
  messageArea.scrollTop = messageArea.scrollHeight;
})();
