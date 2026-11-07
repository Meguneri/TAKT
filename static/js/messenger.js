(() => {
  const app = document.querySelector('#messenger-app');
  if (!app) return;

  // Local metadata only: error messages, stacks, URLs and payloads can contain
  // private chat content. Keep diagnostics bounded and never upload them.
  const recordRuntimeFault = (kind) => {
    try {
      const key = 'takt.runtime-faults.v1';
      const previous = JSON.parse(localStorage.getItem(key) || '[]');
      const entries = Array.isArray(previous) ? previous.filter((entry) =>
        entry && ['script-error', 'unhandled-rejection'].includes(entry.kind)
        && Number.isFinite(entry.time)).map(({ kind, time }) => ({ kind, time })) : [];
      entries.push({ kind, time: Date.now() });
      localStorage.setItem(key, JSON.stringify(entries.slice(-32)));
    } catch { /* Diagnostics must never interrupt the messenger. */ }
  };
  window.addEventListener?.('error', () => recordRuntimeFault('script-error'));
  window.addEventListener?.('unhandledrejection', () => recordRuntimeFault('unhandled-rejection'));

  // Only the selected chat survives a reload. Browser-restored scroll offsets
  // must not compete with our initial positioning at its newest message.
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

  const themeSequence = ['dark', 'graphite', 'cosmos', 'kda-firestar', 'light'];
  const themeMetaColors = { dark: '#0d1525', graphite: '#090a0c', cosmos: '#10051f', 'kda-firestar': '#20121b', light: '#f4f6fb' };
  const themeIcons = { dark: 'moon', graphite: 'moon', cosmos: 'stars', 'kda-firestar': 'stars', light: 'sun' };
  const normalizeTheme = (value) => themeSequence.includes(value) ? value : 'dark';
  const applyThemeAttributes = (theme) => {
    if (theme === 'kda-firestar') globalThis.TaktWallpaperPreferences?.ensure?.();
    if (theme === 'kda-firestar' && !['evelynn', 'kaisa', 'ahri', 'akali', 'nebula', 'milky-way', 'stars'].includes(document.documentElement.dataset.mobileWallpaper)) {
      // Native startup/recovery must not depend on the early boot script
      // having painted device preferences before the account theme arrives.
      let selected = 'evelynn';
      try { selected = localStorage.getItem('takt.wallpaper.selected') || selected; } catch {}
      document.documentElement.dataset.mobileWallpaper = ['evelynn', 'kaisa', 'ahri', 'akali', 'nebula', 'milky-way', 'stars'].includes(selected) ? selected : 'evelynn';
    }
    document.documentElement.dataset.theme = ['cosmos', 'graphite', 'kda-firestar'].includes(theme) ? 'dark' : theme;
    if (['cosmos', 'graphite', 'kda-firestar'].includes(theme)) document.documentElement.dataset.themeVariant = theme;
    else delete document.documentElement.dataset.themeVariant;
    globalThis.TaktCustomAppearance?.apply?.();
  };
  const initialTheme = (() => {
    try { return normalizeTheme(localStorage.getItem('takt.theme') || 'dark'); }
    catch { return 'dark'; }
  })();
  applyThemeAttributes(initialTheme);
  const initialThemeMeta = document.querySelector('meta[name="theme-color"]');
  if (initialThemeMeta) initialThemeMeta.content = document.documentElement.style.getPropertyValue('--native-chrome-bg') || themeMetaColors[initialTheme];

  const messageColorSequence = ['auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum'];
  const normalizeMessageColor = (value) => messageColorSequence.includes(value) ? value : 'auto';
  const initialMessageColor = (() => {
    try { return normalizeMessageColor(localStorage.getItem('takt.message-color') || 'auto'); }
    catch { return 'auto'; }
  })();
  const applyMessageColorAttribute = (color) => {
    const normalized = normalizeMessageColor(color);
    if (normalized === 'auto') delete document.documentElement.dataset.messageColor;
    else document.documentElement.dataset.messageColor = normalized;
    return normalized;
  };
  applyMessageColorAttribute(initialMessageColor);

  const appIconUrl = document.querySelector('link[rel="apple-touch-icon"]')?.href
    || document.querySelector('link[rel="icon"]')?.href;
  const clientRelease = String(app.dataset.release || 'dev');
  const bootScreen = app.querySelector('[data-boot-screen]');
  let initialBootSettled = false;
  app.classList.add('is-initializing');

  const beginInitialBoot = () => {
    app.classList.add('is-booting');
    app.setAttribute('aria-busy', 'true');
    bootScreen?.setAttribute('aria-hidden', 'false');
  };

  const completeInitialBoot = () => {
    app.classList.remove('is-booting');
    app.removeAttribute('aria-busy');
    bootScreen?.setAttribute('aria-hidden', 'true');
    if (!initialBootSettled) {
      initialBootSettled = true;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        app.classList.remove('is-initializing');
      }));
    }
  };

  let currentLocale = (() => {
    try { return localStorage.getItem('takt.locale') === 'en' ? 'en' : 'ru'; }
    catch { return 'ru'; }
  })();
  const tr = (ru, en) => currentLocale === 'en' ? en : ru;
  const uiTranslations = new Map([
    ['Запись голосового сообщения', 'Voice recording'], ['Длительность записи', 'Recording duration'],
    ['Прослушать запись перед отправкой', 'Listen before sending'],
    ['Качество', 'Quality'], ['Скорость', 'Speed'], ['Качество видео', 'Video quality'],
    ['Скорость воспроизведения', 'Playback speed'], ['Позиция видео', 'Video position'],
    ['Повторить загрузку', 'Retry loading'], ['Полный экран', 'Fullscreen'],
    ['Такт — анонимный мессенджер без лишнего.', 'Takt is an anonymous messenger without the clutter.'],
    ['Анонимный мессенджер без лишнего.', 'An anonymous messenger without the clutter.'],
    ['Основная навигация', 'Main navigation'], ['Чаты', 'Chats'], ['Группы', 'Groups'], ['Ленты', 'Feeds'], ['Звонки', 'Calls'],
    ['Режим тишины', 'Quiet mode'], ['Сменить тему', 'Change theme'], ['Профиль', 'Profile'], ['Все разговоры', 'All conversations'], ['Входящие', 'Inbox'],
    ['Загрузка переписок', 'Loading conversations'], ['Загружаем ваши чаты…', 'Loading your chats…'],
    ['Новый чат', 'New chat'], ['Поиск', 'Search'], ['Требуют внимания', 'Need attention'], ['Остальное может подождать', 'Everything else can wait'],
    ['Разобрать', 'Review'], ['Фильтр входящих сообщений', 'Inbox filters'], ['Все', 'All'], ['Ответить', 'Reply'], ['Позже', 'Later'],
    ['Непрочитано одно сообщение', 'One unread message'], ['Новых входящих нет', 'No new messages'],
    ['Настройки', 'Settings'], ['Закрыть настройки', 'Close settings'], ['Мой профиль', 'My profile'], ['Все настройки', 'All settings'], ['Аккаунт', 'Account'], ['Настройки устройства', 'Device settings'], ['Данные и поддержка', 'Data and support'], ['Корзина диалогов', 'Chat trash'], ['Корзина', 'Trash'],
    ['Диалоги скрыты только у вас. Их можно восстановить или удалить окончательно.', 'Chats are hidden only for you. You can restore or permanently delete them.'],
    ['Действия с диалогом', 'Chat actions'], ['Открыть чат', 'Open chat'], ['Открыть профиль', 'Open profile'], ['Пометить непрочитанным', 'Mark as unread'],
    ['Переместить в корзину', 'Move to trash'], ['Восстановить', 'Restore'], ['Удалить навсегда', 'Delete permanently'],
    ['Можно спокойно вернуться к своим делам', 'You can calmly return to what you were doing'], ['Назад', 'Back'], ['Позвонить', 'Call'],
    ['К последнему сообщению', 'Jump to latest message'],
    ['Действия чата', 'Chat actions'], ['Сегодня', 'Today'], ['Похоже, это просьба', 'Looks like a request'],
    ['Прислать итоговую таблицу сегодня', 'Send the final spreadsheet today'], ['Ответить позже', 'Reply later'],
    ['Сохранено на сервере', 'Saved on server'], ['Доставлено, не прочитано', 'Delivered, unread'], ['Воспроизвести', 'Play'], ['Показать расшифровку', 'Show transcript'],
    ['Фото или видео', 'Photo or video'], ['До 100 МБ на файл', 'Up to 100 MB per file'], ['До 100 МБ', 'Up to 100 MB'], ['Файл', 'File'], ['Голосовое', 'Voice message'],
    ['Запись с микрофона', 'Record with microphone'], ['GIF и стикеры', 'GIFs and stickers'], ['Каталог GIPHY', 'GIPHY catalog'],
    ['Оптимизировать фотографии', 'Optimize photos'], ['Высокое качество, меньше размер. Выключите, чтобы отправлять фото без изменений.', 'High quality, smaller files. Turn off to send photos unchanged.'],
    ['Отпустите файлы, чтобы отправить', 'Drop files to send'],
    ['Эмодзи, GIF и стикеры', 'Emoji, GIFs and stickers'], ['Тип содержимого', 'Content type'], ['Эмодзи', 'Emoji'], ['Стикеры', 'Stickers'], ['Избранное', 'Favorites'],
    ['Найти эмодзи', 'Find emoji'], ['Поиск эмодзи, GIF и стикеров', 'Search emoji, GIFs and stickers'], ['Категории эмодзи', 'Emoji categories'],
    ['Наборы стикеров', 'Sticker packs'], ['Герои HoTS', 'HoTS heroes'],
    ['Вложение', 'Attachment'], ['Напишите сообщение…', 'Write a message…'],
    ['Сообщение', 'Message'], ['Эмодзи', 'Emoji'], ['Отправить', 'Send'], ['Поиск по вашей истории', 'Search your history'],
    ['Поиск сообщений', 'Search messages'], ['Область поиска', 'Search scope'], ['Этот чат', 'This chat'],
    ['Что вы хотите найти?', 'What do you want to find?'], ['Закрыть', 'Close'], ['Например: отчёт сентябрь', 'For example: September report'],
    ['Файлы', 'Files'], ['Ссылки', 'Links'], ['Все чаты', 'All chats'],
    ['Поиск всегда показывает исходные сообщения.', 'Search always links to the original messages.'], ['Поиск доступен только внутри ваших чатов', 'Search is limited to your chats'],
    ['Когда напомнить?', 'When should we remind you?'], ['Через 30 минут', 'In 30 minutes'], ['точное время рассчитает Такт', 'Takt will calculate the exact time'],
    ['Вечером', 'This evening'], ['в ближайшие 19:00', 'at the next 7:00 PM'], ['Завтра', 'Tomorrow'], ['в 09:00', 'at 9:00 AM'],
    ['Когда снова открою Такт', 'When I open Takt again'], ['при следующем входе', 'on your next visit'], ['Личная заметка', 'Private note'],
    ['видна только вам', 'only you can see it'], ['Например: проверить расходы перед ответом', 'For example: check expenses before replying'],
    ['Новая переписка', 'New conversation'], ['С кем поговорить?', 'Who do you want to talk to?'], ['Тип чата', 'Chat type'],
    ['Личный чат', 'Direct chat'], ['Группа', 'Group'], ['Название группы', 'Group name'], ['Например, Команда продукта', 'For example, Product team'],
    ['Логины участников', 'Member usernames'], ['Начните вводить имя или @логин', 'Enter a name or @username'],
    ['Введите имя — Такт покажет зарегистрированных пользователей.', 'Enter a name to find registered Takt users.'], ['Создать чат', 'Create chat'],
    ['Изменить текст', 'Edit text'], ['Текст', 'Text'], ['Сохранить', 'Save'], ['По исходным сообщениям', 'From original messages'],
    ['Enter — сохранить · Shift+Enter — новая строка', 'Enter to save · Shift+Enter for a new line'],
    ['Отменить редактирование', 'Cancel editing'], ['Сохранить изменения', 'Save changes'],
    ['Кратко о разговоре', 'Conversation summary'], ['Участники', 'Members'], ['@логин нового участника', '@username of new member'],
    ['Добавить', 'Add'], ['Скопировать приглашение', 'Copy invite link'], ['Выйти из группы', 'Leave group'],
    ['Модерация группы', 'Group moderation'], ['Жалобы участников и активные приглашения', 'Member reports and active invites'],
    ['Очередь жалоб', 'Report queue'], ['Приглашения', 'Invites'], ['Пожаловаться на сообщение', 'Report message'],
    ['Жалоба попадёт администраторам группы. В личном чате она сохранится для модерации сервиса.', 'Group admins will receive this report. In a direct chat it will be saved for service moderation.'],
    ['Причина', 'Reason'], ['Спам', 'Spam'], ['Мошенничество', 'Scam'], ['Оскорбления или травля', 'Harassment or bullying'], ['Другое', 'Other'],
    ['Комментарий', 'Comment'], ['необязательно, до 500 символов', 'optional, up to 500 characters'], ['Коротко опишите проблему', 'Briefly describe the issue'],
    ['Отправить жалобу', 'Send report'],
    ['Безопасность', 'Security'], ['Активные сеансы', 'Active sessions'],
    ['Безопасность аккаунта', 'Account security'], ['Забыли пароль?', 'Forgot password?'], ['Код восстановления', 'Recovery code'],
    ['Нужен код, который вы заранее сохранили в настройках безопасности. Если кода нет, но вход сохранился на другом устройстве, создайте код там.', 'Use the code you previously saved in security settings. If you do not have one but are still signed in on another device, create a code there.'],
    ['Для этого устройства создаётся отдельный ключ. Сквозное шифрование переписки ещё не включено.', 'This device has a separate key. End-to-end message encryption is not enabled yet.'],
    ['Защита доступа', 'Access protection'], ['Доступ к аккаунту и чатам проверяется сервером.', 'Access to your account and chats is verified by the server.'],
    ['Ключ устройства', 'Device key'], ['Для каждого активного сеанса создаётся отдельный ключ устройства.', 'A separate device key is created for every active session.'],
    ['Шифрование переписки', 'Message encryption'], ['Сквозное шифрование ещё не включено. Не отправляйте данные, которым нужна такая защита.', 'End-to-end encryption is not enabled yet. Do not send data that requires this protection.'],
    ['Проверить активные сеансы', 'Review active sessions'],
    ['Звонок', 'Call'], ['Подключение…', 'Connecting…'], ['Аудио', 'Audio'], ['Видео', 'Video'], ['Завершить', 'End'],
    ['Анонимный мессенджер', 'An anonymous messenger'], ['Войти в Такт', 'Sign in to Takt'],
    ['Вход', 'Sign in'], ['Регистрация', 'Create account'], ['Ваше имя', 'Your name'], ['Логин', 'Username'], ['Пароль', 'Password'],
    ['Не меньше 8 символов', 'At least 8 characters'], ['Войти', 'Sign in'], ['Начать новый сеанс', 'Start a new session'],
    ['Открыть демо без регистрации', 'Open demo without signing up'], ['Установить приложение', 'Install app'], ['Приложение установлено', 'App installed'], ['Уведомления', 'Notifications'], ['Приватность', 'Privacy'],
    ['Применять тему и цвет сообщений', 'Apply theme and message color'],
    ['На всех устройствах', 'On all devices'], ['Только на этом устройстве', 'Only on this device'],
    ['В локальном режиме оформление других устройств не меняется. При выборе всех устройств текущее оформление синхронизируется.', 'Local mode keeps other devices unchanged. Selecting all devices synchronizes the current appearance.'],
    ['Оформление', 'Appearance'], ['Тёмная', 'Dark'], ['Графит', 'Graphite'], ['Космос', 'Cosmos'], ['Светлая', 'Light'],
    ['Цвет моих сообщений', 'My message color'], ['Применяется ко всем вашим сообщениям.', 'Applies to all your messages.'],
    ['По теме', 'Theme default'], ['Синий', 'Blue'], ['Фиолетовый', 'Violet'], ['Бирюзовый', 'Teal'], ['Зелёный', 'Green'], ['Коралловый', 'Coral'], ['Графитовый', 'Graphite'],
    ['Иконка приложения', 'App icon'], ['Фирменная', 'Brand'], ['Глубокая', 'Deep'], ['Воздушная', 'Airy'],
    ['Иконка изменена', 'App icon changed'], ['Не удалось изменить иконку', 'Could not change the app icon'],
    ['Иконка на главном экране может обновиться через несколько секунд.', 'The home screen icon may take a few seconds to update.'],
    ['Ваш профиль', 'Your profile'], ['Настройки профиля', 'Profile settings'], ['Фото профиля', 'Profile photo'],
    ['Выбрать аватар', 'Choose avatar'], ['Открыть фотографию профиля', 'Open profile photo'], ['JPG, PNG, WebP или GIF · до 4 МБ', 'JPG, PNG, WebP, or GIF · up to 4 MB'],
    ['GIF сохраняется с анимацией, без кадрирования', 'GIF keeps its animation, without cropping'],
    ['Выбрать фото', 'Choose photo'], ['Имя', 'Name'], ['О себе', 'About'], ['до 160 символов', 'up to 160 characters'],
    ['Пара слов о себе', 'A few words about you'], ['Настройки сохранены', 'Settings saved'], ['Аватар удалён', 'Avatar removed'],
    ['Кадрирование', 'Crop photo'], ['Область кадрирования. Перетаскивайте фотографию или используйте стрелки', 'Crop area. Drag the photo or use the arrow keys'],
    ['Предпросмотр фотографии профиля', 'Profile photo preview'], ['Перетащите фотографию, чтобы выбрать область', 'Drag the photo to choose the visible area'],
    ['Масштаб', 'Zoom'], ['Отмена', 'Cancel'], ['Готово', 'Done'],
    ['Не пропустить важное', 'Do not miss what matters'], ['Проверяем это устройство…', 'Checking this device…'],
    ['Сверяем разрешение браузера и подписку Такта.', 'Checking browser permission and the Takt subscription.'],
    ['Включить', 'Enable'], ['Проверка доставки', 'Delivery test'],
    ['Такт отправит одно системное уведомление на это устройство.', 'Takt will send one system notification to this device.'],
    ['Отправить тест', 'Send test'], ['Тихие часы', 'Quiet hours'],
    ['В это время Такт не будет присылать push.', 'Takt will not send push notifications during this time.'],
    ['С', 'From'], ['До', 'Until'], ['Часовой пояс устройства', 'Device time zone'], ['Текущий чат', 'Current chat'],
    ['Настройка действует на всех ваших устройствах.', 'This setting applies to all your devices.'],
    ['Все сообщения', 'All messages'], ['Только упоминания', 'Mentions only'], ['Не уведомлять', 'Mute'],
    ['Сохранить настройки', 'Save settings'],
    ['Экспортировать данные', 'Export data'], ['Сменить аккаунт', 'Switch account'], ['Остаться в текущем аккаунте', 'Stay in current account'], ['Выйти', 'Sign out'], ['Такт · рабочая beta', 'Takt · working beta'],
    ['Что я пропустил?', 'What did I miss?'], ['Видеозвонок', 'Video call'], ['Реакции', 'Reactions'], ['Напомнить позже', 'Remind me later'],
    ['Сводка разговора', 'Conversation excerpts'], ['Фото', 'Photos'],
    ['Копировать', 'Copy'], ['Переслать', 'Forward'], ['Пожаловаться', 'Report'], ['Изменить', 'Edit'], ['Удалить', 'Delete'], ['Создать аккаунт', 'Create account'],
    ['Закрепить', 'Pin'], ['Открепить', 'Unpin'], ['Закреплённое сообщение', 'Pinned message'], ['Открепить сообщение', 'Unpin message'],
    ['Кэш сейчас', 'Cache now'], ['Считаем…', 'Calculating…'], ['Недоступно', 'Unavailable'],
    ['Профиль', 'Profile'], ['Переслать сообщение', 'Forward message'], ['Выберите чат', 'Choose a chat'],
    ['Доступно обновление — обновить страницу', 'Update available — refresh page'],
    ['Обновить', 'Refresh'], ['Повторить подключение', 'Retry connection'], ['Поиск (Ctrl/⌘+F)', 'Search (Ctrl/⌘+F)'],
    ['Обновление приложения', 'App updates'], ['Проверить обновления', 'Check for updates'], ['Загрузка обновления', 'Downloading update'],
    ['Общение', 'Communication'], ['Выход из аккаунта', 'Sign out'],
    ['Скачать новую версию', 'Download latest version'], ['Медиа', 'Media'], ['В избранное', 'Add to favorites'], ['Открыть оригинал', 'Open original'], ['Скачать', 'Download'],
    ['Предыдущее медиа', 'Previous media'], ['Следующее медиа', 'Next media'], ['Двойное нажатие — увеличить', 'Double click to zoom'],
    ['Переписка с Антоном', 'Conversation with Anton'], ['в сети · уведомления спокойные', 'online · calm notifications'],
    ['Ответ Антону', 'Reply to Anton'], ['Демо:', 'Demo:'], ['· пароль', '· password'],
  ]);
  const staticTextNodes = [];
  const staticAttributes = [];

  const captureStaticTranslations = () => {
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const key = node.nodeValue?.trim();
        return key && uiTranslations.has(key) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    let node;
    while ((node = walker.nextNode())) {
      const key = node.nodeValue.trim();
      staticTextNodes.push({ node, ru: node.nodeValue, en: node.nodeValue.replace(key, uiTranslations.get(key)) });
    }
    for (const element of document.querySelectorAll('*')) {
      for (const name of ['placeholder', 'aria-label', 'title', 'content', 'data-search-query']) {
        const value = element.getAttribute(name);
        if (value && uiTranslations.has(value)) staticAttributes.push({ element, name, ru: value, en: uiTranslations.get(value) });
      }
    }
  };

  const applyStaticLocale = () => {
    document.documentElement.lang = currentLocale;
    for (const item of staticTextNodes) item.node.nodeValue = currentLocale === 'en' ? item.en : item.ru;
    for (const item of staticAttributes) item.element.setAttribute(item.name, currentLocale === 'en' ? item.en : item.ru);
    for (const button of app.querySelectorAll('[data-language-toggle]')) button.textContent = currentLocale === 'en' ? 'Русский' : 'English';
    for (const label of app.querySelectorAll('[data-language-label]')) label.textContent = currentLocale === 'en' ? 'Русский' : 'English';
    for (const code of app.querySelectorAll('[data-language-code]')) code.textContent = currentLocale === 'en' ? 'RU' : 'EN';
  };

  captureStaticTranslations();
  applyStaticLocale();

  const list = app.querySelector('[data-inbox-list]');
  const title = app.querySelector('[data-view-title]');
  const eyebrow = app.querySelector('[data-view-eyebrow]');
  const listHeader = app.querySelector('.list-header');
  const attention = app.querySelector('[data-attention-summary]');
  const filterRow = app.querySelector('[data-filter-row]');
  const caughtUp = app.querySelector('[data-caught-up]');
  const navRail = app.querySelector('.nav-rail');
  const listPanel = app.querySelector('.list-panel');
  const chatPanel = app.querySelector('.chat-panel');
  const messageArea = app.querySelector('.message-area');
  const typingIndicatorLabel = app.querySelector('[data-chat-typing-label]');
  const conversationJumpBottom = app.querySelector('[data-conversation-jump-bottom]');
  const dateScrollIndicator = app.querySelector('[data-date-scroll-indicator]');
  const pinnedMessageBar = app.querySelector('[data-pinned-message]');
  const pinnedMessageCopy = app.querySelector('[data-pinned-message-copy]');
  const pinnedMessageCount = app.querySelector('[data-pinned-message-count]');
  const pinnedListDialog = app.querySelector('[data-pinned-list-dialog]');
  const pinnedListItems = app.querySelector('[data-pinned-list-items]');
  const messageInputSource = app.querySelector('[data-message-input]');
  const messageInput = window.TaktRichEditor?.upgrade(messageInputSource) || messageInputSource;
  const composerSpelling = window.TaktSpelling?.attach(messageInput);
  const composerRow = app.querySelector('.composer-row');
  const composerCharacterCount = app.querySelector('[data-composer-character-count]');
  const composerAttachments = app.querySelector('[data-composer-attachments]');
  const sendButton = app.querySelector('.send-button');
  const replying = app.querySelector('[data-replying]');
  const toast = app.querySelector('[data-toast]');
  const laterDialog = app.querySelector('[data-later-dialog]');
  const searchDialog = app.querySelector('[data-search-dialog]');
  const globalSearch = app.querySelector('[data-global-search]');
  const searchResults = app.querySelector('[data-search-results]');
  const searchFilters = [...app.querySelectorAll('[data-search-filter]')];
  const searchStatus = app.querySelector('[data-search-status]');
  const searchMore = app.querySelector('[data-search-more]');
  let searchController = null;
  let searchCursor = null;
  let searchSpecKey = '';
  const sharedDialog = app.querySelector('[data-shared-dialog]');
  const sharedResults = app.querySelector('[data-shared-results]');
  const sharedStatus = app.querySelector('[data-shared-status]');
  const sharedMore = app.querySelector('[data-shared-more]');
  let sharedChatId = null;
  let sharedKind = 'media';
  let sharedBefore = null;
  let sharedRequestToken = 0;
  let sharedController = null;
  let sourceResultsContext = null;
  const attachmentPopover = app.querySelector('[data-attachment-popover]');
  const attachmentDropZone = app.querySelector('[data-attachment-drop-zone]');
  const compressUploadsInput = app.querySelector('[data-compress-uploads]');
  const mediaPicker = app.querySelector('[data-media-picker]');
  const mediaSearch = app.querySelector('[data-media-search]');
  const mediaResults = app.querySelector('[data-media-results]');
  const mediaTabs = [...app.querySelectorAll('[data-media-tab]')];
  const emojiCategories = app.querySelector('[data-emoji-categories]');
  const stickerSources = app.querySelector('[data-sticker-sources]');
  const giphyAttribution = app.querySelector('[data-giphy-attribution]');
  const profilePopover = app.querySelector('[data-profile-popover]');
  const settingsDialog = app.querySelector('[data-settings-dialog]');
  const privacyDialog = app.querySelector('[data-privacy-dialog]');
  const installAppButton = app.querySelector('[data-install-app]');
  const chatCardMenu = app.querySelector('[data-chat-card-menu]');
  const trashDialog = app.querySelector('[data-trash-dialog]');
  const trashList = app.querySelector('[data-trash-list]');
  const trashCount = app.querySelector('[data-trash-count]');
  const peerProfileDialog = app.querySelector('[data-peer-profile-dialog]');
  const peerProfileAvatar = app.querySelector('[data-peer-profile-avatar]');
  const peerProfileName = app.querySelector('[data-peer-profile-name]');
  const peerProfileDisplayName = app.querySelector('[data-peer-profile-display-name]');
  const peerProfileUsername = app.querySelector('[data-peer-profile-username]');
  const peerProfilePresence = app.querySelector('[data-peer-profile-presence]');
  const peerProfileBio = app.querySelector('[data-peer-profile-bio]');
  const peerProfileMaterials = app.querySelector('[data-peer-profile-materials]');
  const peerProfileResults = app.querySelector('[data-peer-profile-results]');
  const peerProfileStatus = app.querySelector('[data-peer-profile-status]');
  const peerProfileRetry = app.querySelector('[data-peer-profile-retry]');
  const peerProfileWrite = app.querySelector('[data-peer-profile-write]');
  const peerBlockButton = app.querySelector('[data-peer-block-action]');
  const forwardDialog = app.querySelector('[data-forward-dialog]');
  const forwardPreview = app.querySelector('[data-forward-preview]');
  const forwardList = app.querySelector('[data-forward-list]');
  const updateBanners = app.querySelectorAll('[data-update-banner]');
  const soundsLabel = app.querySelector('[data-sounds-label]');
  const cosmosParallax = document.querySelector('[data-cosmos-parallax]');
  const cosmosPanorama = document.querySelector('[data-cosmos-panorama]');
  const cosmosStarfield = document.querySelector('[data-cosmos-starfield]');
  const cosmosContext = cosmosStarfield?.getContext('2d', { alpha: true });
  const themeControl = app.querySelector('[data-theme-control]');
  const themePicker = app.querySelector('[data-theme-picker]');
  const themeToggle = app.querySelector('[data-theme-toggle]');
  const themeToggleIcon = app.querySelector('[data-theme-icon]');
  const themeLabels = [...app.querySelectorAll('[data-theme-label]')];
  const themeChoices = [...app.querySelectorAll('[data-theme-choice]')];
  const mobileThemeChoices = [...app.querySelectorAll('[data-mobile-theme-choice]')];
  const messageColorChoices = [...app.querySelectorAll('[data-message-color-choice]')];
  const launcherIconSettings = app.querySelector('[data-launcher-icon-settings]');
  const nativeUpdateSettings = app.querySelector('[data-native-update-settings]');
  const nativeUpdateVersion = app.querySelector('[data-native-update-version]');
  const nativeUpdateDialog = app.querySelector('[data-native-update-dialog]');
  const nativeUpdateStatus = app.querySelector('[data-native-update-status]');
  const nativeUpdateProgress = app.querySelector('[data-native-update-progress]');
  const nativeUpdateApply = app.querySelector('[data-native-update-apply]');
  const launcherIconChoices = [...app.querySelectorAll('[data-launcher-icon-choice]')];
  const profileDialog = app.querySelector('[data-profile-dialog]');
  const profileForm = app.querySelector('[data-profile-form]');
  const profileAvatarInput = app.querySelector('[data-profile-avatar-input]');
  const profileAvatarPreview = app.querySelector('[data-profile-avatar-preview]');
  const profileError = app.querySelector('[data-profile-error]');
  const avatarCropDialog = app.querySelector('[data-avatar-crop-dialog]');
  const avatarCropViewport = app.querySelector('[data-avatar-crop-viewport]');
  const avatarCropImage = app.querySelector('[data-avatar-crop-image]');
  const avatarCropZoom = app.querySelector('[data-avatar-crop-zoom]');
  const fileInput = app.querySelector('[data-file-input]');
  const headerAvatar = app.querySelector('.chat-header .avatar');
  const headerName = app.querySelector('.chat-person strong');
  const headerStatus = app.querySelector('.chat-person span');
  const profileTrigger = app.querySelector('.chat-profile-trigger');
  profileTrigger?.addEventListener('pointerdown', () => {
    profileTrigger.dataset.pointerFocus = 'true';
  });
  document.addEventListener('keydown', () => {
    if (profileTrigger) delete profileTrigger.dataset.pointerFocus;
  }, { capture: true });
  const authDialog = app.querySelector('[data-auth-dialog]');
  const authForm = app.querySelector('[data-auth-form]');
  const authError = app.querySelector('[data-auth-error]');
  const newChatDialog = app.querySelector('[data-new-chat-dialog]');
  const newChatForm = app.querySelector('[data-new-chat-form]');
  const peopleInput = app.querySelector('[data-people-input]');
  const peopleResults = app.querySelector('[data-people-results]');
  const demoAuth = app.querySelector('[data-demo-auth]');
  const messageMenu = app.querySelector('[data-message-menu]');
  const headerMenu = app.querySelector('[data-header-menu]');
  const summaryDialog = app.querySelector('[data-summary-dialog]');
  const summaryResults = app.querySelector('[data-summary-results]');
  const groupDialog = app.querySelector('[data-group-dialog]');
  const memberList = app.querySelector('[data-member-list]');
  const memberAddForm = app.querySelector('[data-member-add-form]');
  const groupModeration = app.querySelector('[data-group-moderation]');
  const moderationList = app.querySelector('[data-moderation-list]');
  const moderationCount = app.querySelector('[data-moderation-count]');
  const inviteList = app.querySelector('[data-invite-list]');
  const reportDialog = app.querySelector('[data-report-dialog]');
  const reportForm = app.querySelector('[data-report-form]');
  const reportError = app.querySelector('[data-report-error]');
  const confirmDialog = app.querySelector('[data-confirm-dialog]');
  const confirmTitle = app.querySelector('[data-confirm-title]');
  const confirmMessage = app.querySelector('[data-confirm-message]');
  const confirmCancel = app.querySelector('[data-confirm-cancel]');
  const confirmAccept = app.querySelector('[data-confirm-accept]');
  const sessionsDialog = app.querySelector('[data-sessions-dialog]');
  const sessionList = app.querySelector('[data-session-list]');
  const notificationsDialog = app.querySelector('[data-notifications-dialog]');
  const notificationStatus = app.querySelector('[data-notification-status]');
  const notificationStatusTitle = app.querySelector('[data-notification-status-title]');
  const notificationStatusCopy = app.querySelector('[data-notification-status-copy]');
  const notificationToggle = app.querySelector('[data-notification-toggle]');
  const notificationTest = app.querySelector('[data-notification-test]');
  const notificationSettingsForm = app.querySelector('[data-notification-settings-form]');
  const quietEnabled = app.querySelector('[data-quiet-enabled]');
  const quietHours = app.querySelector('[data-quiet-hours]');
  const quietStart = app.querySelector('[data-quiet-start]');
  const quietEnd = app.querySelector('[data-quiet-end]');
  const notificationTimezone = app.querySelector('[data-notification-timezone]');
  const chatNotificationSettings = app.querySelector('[data-chat-notification-settings]');
  const chatNotificationTitle = app.querySelector('[data-chat-notification-title]');
  const chatNotificationMode = app.querySelector('[data-chat-notification-mode]');
  const callDialog = app.querySelector('[data-call-dialog]');
  const remoteVideo = app.querySelector('[data-remote-video]');
  const localVideo = app.querySelector('[data-local-video]');
  const callStatus = app.querySelector('[data-call-status]');
  const callTitle = app.querySelector('[data-call-title]');
  const callAvatar = app.querySelector('[data-call-avatar]');
  const mediaViewer = app.querySelector('[data-media-viewer]');
  const mediaViewerStage = app.querySelector('[data-media-viewer-stage]');
  const mediaViewerImage = app.querySelector('[data-media-viewer-image]');
  const mediaViewerVideo = app.querySelector('[data-media-viewer-video]');
  const mediaViewerVideoControls = app.querySelector('[data-media-viewer-video-controls]');
  const mediaViewerVideoProgress = app.querySelector('[data-viewer-video-progress]');
  const mediaViewerVideoTime = app.querySelector('[data-viewer-video-time]');
  const mediaViewerVideoSpeed = app.querySelector('[data-viewer-video-speed]');
  const mediaViewerVideoQuality = app.querySelector('[data-viewer-video-quality]');
  const mediaViewerVideoNotice = app.querySelector('[data-viewer-video-notice]');
  const mediaViewerVideoRetry = app.querySelector('[data-viewer-video-retry]');
  const mediaViewerVideoPlay = app.querySelector('[data-viewer-video-play]');
  const mediaViewerCenterPlayIcon = app.querySelector('[data-viewer-center-play-icon]');
  const mediaViewerVideoDownload = app.querySelector('[data-viewer-video-download]');
  const mediaViewerPlayIcon = app.querySelector('[data-viewer-play-icon]');
  const mediaViewerVolumeIcon = app.querySelector('[data-viewer-volume-icon]');
  const mediaViewerTitle = app.querySelector('[data-media-viewer-title]');
  const mediaViewerMeta = app.querySelector('[data-media-viewer-meta]');
  const mediaViewerCounter = app.querySelector('[data-media-viewer-counter]');
  const mediaViewerHint = app.querySelector('[data-media-viewer-hint]');
  const mediaViewerFavorite = app.querySelector('[data-viewer-favorite]');
  const mediaViewerOpen = app.querySelector('[data-viewer-open]');
  const mediaViewerDownload = app.querySelector('[data-viewer-download]');
  const mediaViewerError = app.querySelector('[data-media-viewer-error]');
  const backdropDismissibleDialogs = [...app.querySelectorAll(
    'dialog:not([data-auth-dialog]):not([data-call-dialog]):not([data-media-viewer])',
  )];

  const dialogStack = [];
  const openAppDialog = (dialog) => {
    if (dialog.open) return;
    dialog.showModal();
    const oldIndex = dialogStack.indexOf(dialog);
    if (oldIndex >= 0) dialogStack.splice(oldIndex, 1);
    dialogStack.push(dialog);
    globalThis.requestAnimationFrame?.(() => {
      if (!dialog.open || (document.activeElement !== dialog && dialog.contains(document.activeElement))) return;
      dialog.querySelector('[autofocus], .dialog-header button, input:not([type="hidden"]), select, textarea, button')?.focus({ preventScroll: true });
    });
  };
  const topAppDialog = () => {
    while (dialogStack.length && !dialogStack.at(-1).open) dialogStack.pop();
    return dialogStack.at(-1) || null;
  };
  app.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      const index = dialogStack.indexOf(dialog);
      if (index >= 0) dialogStack.splice(index, 1);
    });
  });

  let appConfirmationResolve = null;
  const settleAppConfirmation = (accepted, closeDialog = true) => {
    const resolve = appConfirmationResolve;
    appConfirmationResolve = null;
    if (closeDialog && confirmDialog.open) confirmDialog.close();
    resolve?.(accepted);
  };
  const requestAppConfirmation = ({ title, message, acceptLabel, cancelLabel, tone = 'primary' }) => new Promise((resolve) => {
    if (appConfirmationResolve) settleAppConfirmation(false, false);
    confirmTitle.textContent = title;
    confirmMessage.textContent = message;
    confirmAccept.textContent = acceptLabel;
    confirmCancel.textContent = cancelLabel;
    confirmAccept.classList.toggle('is-danger', tone === 'danger');
    appConfirmationResolve = resolve;
    openAppDialog(confirmDialog);
  });
  confirmCancel.addEventListener('click', () => settleAppConfirmation(false));
  confirmAccept.addEventListener('click', () => settleAppConfirmation(true));
  confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    settleAppConfirmation(false);
  });
  confirmDialog.addEventListener('close', () => settleAppConfirmation(false, false));

  let currentView = 'chats';
  const feedSubscriptionsPending = new Set();
  let currentInboxFilter = 'all';
  let activeChatId = null;
  let replyTarget = null;
  let pendingInboxId = null;
  let pendingLaterMessageId = null;
  let reportingMessage = null;
  let serverState = null;
  let cachedStartupPending = false;
  let cachedStartupLocalReady = true;
  let cachedStartupRestoreTask = null;
  let startupSessionTask = null;
  let startupViewGeneration = 0;
  let appearanceSyncUserId = null;
  let appearanceDirty = false;
  let appearanceSaveRunning = false;
  let appearanceSaveTimer = 0;
  let appearanceRetryMs = 1000;
  let csrfToken = '';
  let hostedAuth = false;
  let authMode = 'login';
  let accountSecurityUI = null;
  let accountSwitchPending = false;
  let toastTimer = 0;
  let searchTimer = 0;
  let peopleTimer = 0;
  let textareaFrame = 0;
  const messageTextLimit = 12000;
  let composerIsComposing = false;
  let composerCompositionEndedAt = 0;
  const composerPreparationStates = new Map();
  let messagePointerGesture = null;
  let conversationSwipeGesture = null;
  let themeTimer = 0;
  let themeTransitionToken = 0;
  let activeThemeTransition = null;
  let searchRequestToken = 0;
  let mediaRequestToken = 0;
  let mediaSearchTimer = 0;
  let mediaTab = 'emoji';
  let stickerSource = 'heroes';
  let emojiGroup = 'recent';
  let mediaConfig = null;
  let giphyResults = new Map();
  let favoriteMedia = new Map();
  let favoritesLoaded = false;
  let favoritesUserId = null;
  let favoriteLoadPromise = null;
  let favoriteRequestToken = 0;
  let favoritesAccountVersion = 0;
  const favoriteMutations = new Set();
  let peopleRequestToken = 0;
  let profilePreviewUrl = '';
  let avatarCropSourceUrl = '';
  let avatarCropState = null;
  let avatarCropDrag = null;
  let pendingProfileAvatarFile = null;
  let pendingProfileAvatarCrop = null;
  let chatRequestToken = 0;
  let chatNavigationToken = 0;
  let swipeCloseInteractionDeadline = 0;
  let historyNavigationEpoch = 0;
  const historyPageRequests = new Map();
  const laterHistoryPageRequests = new Map();
  const historyLoadErrors = new Set();
  const laterHistoryLoadErrors = new Set();
  const conversationCache = new Map();
  const conversationCacheLimit = 12;
  const mediaDimensionCacheLimit = 1024;
  const conversationViewCache = new Map();
  const conversationViewCacheLimit = window.matchMedia('(max-width: 820px)').matches ? 3 : 6;
  const conversationRenderChunkSize = 18;
  const conversationRenderStart = new Map();
  const conversationWindows = new Map();
  const conversationRenderLimit = window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)').matches ? 48 : 72;
  let conversationWindowFrame = 0;
  const conversationViewportStorageKey = 'takt.conversation.viewport.v1';
  const conversationDirty = new Set();
  const conversationWarmRequests = new Map();
  const conversationWarmControllers = new Map();
  let foregroundHistoryRequests = 0;
  let conversationWarmTimer = 0;
  const mediaDimensionCache = new Map();
  // A mounted/session-cached preview never changes shape after decoding or a
  // server refresh. Newly discovered dimensions are used after the next reload.
  const mediaPreviewLayoutCache = new Map();
  const reportedMediaDimensions = new Set();
  let conversationCacheUserId = null;
  let conversationHydrationGeneration = 0;
  let conversationDatabasePromise = null;
  let pendingConversationViewport = null;
  let conversationEndFrame = 0;
  let conversationViewportFrame = 0;
  let conversationFollowsEnd = true;
  let conversationTouchY = null;
  let conversationTouchX = null;
  let pollBusy = false;
  let pollTimer = 0;
  let realtimeCursor = 0;
  let realtimeAbort = null;
  let realtimeRunning = false;
  let realtimeConnected = false;
  let realtimeRetryMs = 500;
  let realtimeEverConnected = false;
  let realtimeReconnectPending = false;
  let catchupNotification = null;
  let catchupNotificationTimer = 0;
  const operationalMetricQueue = [];
  let operationalMetricFlushTimer = 0;
  let operationalMetricFlushing = false;
  let presenceTimer = 0;
  let presenceInactiveTimer = 0;
  let presenceHeartbeatBusy = false;
  let nativeAppForeground = true;
  let lastPresenceActivityAt = Date.now();
  const presenceIdleMs = 60_000;
  let typingTimer = 0;
  let typingExpiryTimer = 0;
  const typingReadConfirmed = new Map();
  const typingReadPending = new Map();
  let serviceWorkerRegistration = null;
  let deferredInstallPrompt = null;
  let backgroundPushEnabled = false;
  let notificationDeviceState = 'loading';
  let notificationDeviceChannel = 'web';
  let notificationPreferences = null;
  let localTypingChatId = null;

  const standaloneDisplay = window.matchMedia('(display-mode: standalone)');
  const isInstalledApp = () => standaloneDisplay.matches || window.navigator.standalone === true;
  const syncInstallAppButton = () => {
    if (installAppButton) installAppButton.hidden = isInstalledApp() || !deferredInstallPrompt;
  };
  const installApp = async () => {
    if (!deferredInstallPrompt) return;
    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    profilePopover.hidden = true;
    syncInstallAppButton();
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice?.outcome === 'accepted') showToast(tr('Приложение установлено', 'App installed'));
  };
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    syncInstallAppButton();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    syncInstallAppButton();
  });
  standaloneDisplay.addEventListener?.('change', syncInstallAppButton);

  const syncLauncherIconSettings = () => {
    const bridge = window.TaktLauncherIcons;
    const supported = Boolean(bridge && typeof bridge.getCurrent === 'function' && typeof bridge.setCurrent === 'function');
    if (launcherIconSettings) launcherIconSettings.hidden = !supported;
    if (!supported) return;
    const current = String(bridge.getCurrent() || 'default');
    for (const choice of launcherIconChoices) {
      const active = choice.dataset.launcherIconChoice === current;
      choice.classList.toggle('is-active', active);
      choice.setAttribute('aria-checked', String(active));
    }
  };

  const setLauncherIcon = (icon) => {
    const bridge = window.TaktLauncherIcons;
    if (!bridge || !launcherIconChoices.some((choice) => choice.dataset.launcherIconChoice === icon)) return;
    launcherIconChoices.forEach((choice) => { choice.disabled = true; });
    try {
      if (!bridge.setCurrent(icon)) throw new Error('launcher icon rejected');
      syncLauncherIconSettings();
      showToast(tr('Иконка изменена', 'App icon changed'));
    } catch {
      showToast(tr('Не удалось изменить иконку', 'Could not change the app icon'));
    } finally {
      launcherIconChoices.forEach((choice) => { choice.disabled = false; });
    }
  };
  const nativeUpdateBridge = () => window.TaktAppUpdates;
  const nativeShellDetected = document.documentElement.dataset.appShell === 'native'
    || Boolean(window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke);
  const packagedAndroid = nativeShellDetected && /Android/i.test(navigator.userAgent || '');
  const packagedDesktop = nativeShellDetected && !/Android/i.test(navigator.userAgent);
  const packagedMac = packagedDesktop && /Macintosh|Mac OS X/i.test(navigator.userAgent);
  const pinterestEntry = app.querySelector('[data-action="pinterest-open"]');
  if (pinterestEntry) pinterestEntry.hidden = !packagedMac;
  let pinterestUserId = null;
  let pinterestShareUrl = '';
  const pinterestShareDialog = app.querySelector('[data-pinterest-share-dialog]');
  const pinterestShareList = app.querySelector('[data-pinterest-share-list]');
  const pinterestSpace = app.querySelector('[data-pinterest-space]');
  const pinterestSurface = app.querySelector('[data-pinterest-surface]');
  const pinterestStatus = app.querySelector('[data-pinterest-status]');
  const pinterestError = app.querySelector('[data-pinterest-error]');
  let pinterestActive = false;
  let pinterestReady = false;
  let pinterestSurfaceQueue = Promise.resolve();
  let pinterestSurfaceKey = '';
  const packagedVersion = packagedDesktop ? String(document.documentElement.dataset.shellVersion || '') : '';
  let desktopUpdateState = { status: 'idle', installed_version: packagedVersion, version: '' };
  const nativeUpdateState = () => {
    try { return JSON.parse(nativeUpdateBridge()?.getState() || 'null'); } catch { return null; }
  };
  const nativeUpdatePresentation = (state) => {
    const installed = state.installed_version || '';
    const version = state.version || '';
    const busy = ['checking', 'downloading', 'verifying', 'installing'].includes(state.status);
    let label = tr('Проверить обновления', 'Check for updates');
    let message = tr(`Установлена версия ${installed}.`, `Version ${installed} is installed.`);
    let action = 'check';
    if (state.status === 'current') message = tr(`У вас актуальная версия ${installed}.`, `You have the latest version, ${installed}.`);
    if (state.status === 'checking') message = tr('Проверяем обновления…', 'Checking for updates…');
    if (state.status === 'available') {
      message = tr(`Доступна версия ${version}. Можно обновить приложение, сохранив данные.`, `Version ${version} is available. Your data will be kept.`);
      label = tr('Обновить приложение', 'Update app'); action = 'download';
    }
    if (state.status === 'downloading') message = tr(`Загружаем обновление: ${Math.max(0, Math.min(100, Number(state.progress) || 0))}%`, `Downloading update: ${Math.max(0, Math.min(100, Number(state.progress) || 0))}%`);
    if (state.status === 'verifying') message = tr('Проверяем загруженное обновление…', 'Verifying the downloaded update…');
    if (state.status === 'ready') { message = tr(`Версия ${version} готова к установке.`, `Version ${version} is ready to install.`); label = tr('Установить обновление', 'Install update'); action = 'install'; }
    if (state.status === 'ready' && ['cancelled', 'interrupted'].includes(state.error)) {
      message = tr('Установка не завершилась. Обновление сохранено — повторная загрузка не нужна.', 'Installation did not finish. The update is saved; no new download is needed.');
      label = tr('Повторить установку', 'Retry installation');
    }
    if (state.status === 'permission') { message = tr('Разрешите «Такту» устанавливать обновления в настройках Android, затем вернитесь в приложение.', 'Allow Takt to install updates in Android settings, then return to the app.'); label = tr('Разрешить установку', 'Allow installation'); action = 'install'; }
    if (state.status === 'installing') message = tr('Устанавливаем обновление. Приложение может перезапуститься или попросить подтверждение.', 'Installing the update. The app may restart or ask for confirmation.');
    if (state.status === 'error') {
      const messages = {
        auth: tr('Войдите в аккаунт, чтобы скачать обновление.', 'Sign in to download the update.'),
        storage: tr('Недостаточно свободного места. Освободите место и повторите попытку.', 'Not enough free space. Free up storage and try again.'),
        invalid: tr('Не удалось проверить обновление. Попробуйте скачать его ещё раз.', 'The update could not be verified. Try downloading it again.'),
        installer: tr('Не удалось открыть установку. Попробуйте ещё раз.', 'Could not open the installer. Try again.'),
        blocked: tr('Android не разрешил установку обновления. Проверьте разрешение на установку для «Такта».', 'Android blocked the update. Check Takt’s installation permission.'),
        incompatible: tr('Android сообщил, что обновление несовместимо с этим устройством.', 'Android reported that the update is incompatible with this device.'),
      };
      message = messages[state.error] || tr('Не удалось загрузить обновление. Проверьте соединение и повторите попытку.', 'Could not load the update. Check your connection and try again.');
      label = tr('Повторить', 'Retry');
      if (version && (['installer', 'blocked'].includes(state.error)
        || (state.apk_ready === true && ['storage', 'network'].includes(state.error)))) action = 'install';
      else if (version && ['storage', 'invalid', 'network'].includes(state.error)) action = 'download';
    }
    return { message, label, action, busy, offered: Boolean(version) && !['idle', 'current'].includes(state.status) };
  };
  const syncNativeUpdateUI = () => {
    const state = nativeUpdateState();
    nativeUpdateSettings.hidden = !state && !packagedDesktop;
    if (!state) {
      if (packagedDesktop) nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${packagedVersion}`;
      return;
    }
    const view = nativeUpdatePresentation(state);
    nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${state.installed_version || state.version || ''}`.trim();
    nativeUpdateStatus.textContent = view.message;
    nativeUpdateApply.textContent = view.label;
    nativeUpdateApply.disabled = view.busy;
    nativeUpdateApply.dataset.updateAction = view.action;
    nativeUpdateProgress.hidden = !['downloading', 'verifying'].includes(state.status);
    if (state.status === 'downloading') nativeUpdateProgress.value = Math.max(0, Math.min(100, Number(state.progress) || 0));
    else nativeUpdateProgress.removeAttribute('value');
    for (const banner of updateBanners) {
      banner.hidden = !webUpdateAvailable && !view.offered;
      const button = banner.querySelector('button');
      button.dataset.action = view.offered ? 'native-update' : 'reload-app';
      button.setAttribute('aria-label', view.offered ? tr('Доступно обновление приложения', 'App update available') : tr('Доступно обновление — обновить страницу', 'Update available — refresh page'));
      button.title = tr('Доступно обновление', 'Update available');
    }
  };
  const checkNativeAppUpdate = (force = false) => {
    if (!serverState?.current_user || document.hidden) return;
    try { nativeUpdateBridge()?.checkForUpdate(force); } catch { /* retried on the next foreground event */ }
  };
  const desktopVersionParts = (value) => String(value || '').split('.').map(Number);
  const newerDesktopVersion = (candidate, installed) => {
    const left = desktopVersionParts(candidate), right = desktopVersionParts(installed);
    if (left.length !== 3 || right.length !== 3 || !left.every(Number.isSafeInteger) || !right.every(Number.isSafeInteger)) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return left[index] > right[index];
    }
    return false;
  };
  const renderDesktopUpdate = () => {
    const state = desktopUpdateState;
    nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${state.installed_version}`;
    nativeUpdateProgress.hidden = true;
    nativeUpdateApply.disabled = state.status === 'checking';
    nativeUpdateApply.dataset.updateAction = state.status === 'available' ? 'downloads' : 'desktop-check';
    nativeUpdateApply.textContent = state.status === 'checking' ? tr('Проверяем…', 'Checking…')
      : state.status === 'available' ? tr(`Скачать ${state.version}`, `Download ${state.version}`)
        : state.status === 'manual' ? tr('Скачать переходную версию', 'Download bridge version')
        : state.status === 'error' ? tr('Повторить', 'Retry') : tr('Проверить обновления', 'Check for updates');
    nativeUpdateStatus.textContent = state.status === 'checking' ? tr('Проверяем новую версию…', 'Checking for a new version…')
      : state.status === 'available' ? tr(`Доступна версия ${state.version}.`, `Version ${state.version} is available.`)
        : state.status === 'manual' ? tr('Для этой версии macOS нужен один ручной переход. Дальше обновления будут устанавливаться внутри приложения.', 'This macOS version needs one manual bridge update. Later updates will install in the app.')
        : state.status === 'current' ? tr(`У вас актуальная версия ${state.installed_version}.`, `You have the latest version, ${state.installed_version}.`)
          : state.status === 'error' ? tr('Не удалось проверить обновления. Проверьте соединение.', 'Could not check for updates. Check your connection.')
            : tr(`Установлена версия ${state.installed_version}.`, `Version ${state.installed_version} is installed.`);
  };
  const checkDesktopAppUpdate = async () => {
    if (!packagedDesktop || desktopUpdateState.status === 'checking') return;
    if (packagedMac) {
      desktopUpdateState = { ...desktopUpdateState, status: 'manual' };
      renderDesktopUpdate();
      return;
    }
    desktopUpdateState = { ...desktopUpdateState, status: 'checking' }; renderDesktopUpdate();
    try {
      const payload = await requestJson('/api/app-updates/windows');
      const version = String(payload.update?.version || '');
      desktopUpdateState = { installed_version: packagedVersion, version,
        status: newerDesktopVersion(version, packagedVersion) ? 'available' : 'current' };
    } catch { desktopUpdateState = { ...desktopUpdateState, status: 'error' }; }
    renderDesktopUpdate();
  };
  const openDesktopDownload = async () => {
    const controller = new AbortController();
    const grant = await waitForClientOperation(requestJson('/api/downloads/link', { method: 'POST', body: '{}', signal: controller.signal }), 8000, () => controller.abort());
    if (typeof grant.token !== 'string' || !grant.token) throw new Error('Invalid download grant');
    const url = new URL('https://151.243.181.177/downloads'); url.hash = grant.token;
    await waitForClientOperation(window.__TAURI__?.core?.invoke('open_external_url', { url: url.href }), 8000);
  };
  const openNativeUpdate = () => {
    if (!nativeUpdateState() && !packagedDesktop) return;
    profilePopover.hidden = true;
    dismissMobileKeyboard();
    if (packagedDesktop && !nativeUpdateState()) renderDesktopUpdate(); else syncNativeUpdateUI();
    if (!nativeUpdateDialog.open) openAppDialog(nativeUpdateDialog);
    if (packagedDesktop && !nativeUpdateState()) void checkDesktopAppUpdate();
    else if (['idle', 'current', 'error'].includes(nativeUpdateState()?.status)) checkNativeAppUpdate(true);
  };
  let lastTypingSentAt = 0;
  const remoteTypingByChat = new Map();
  let lastMessageId = 0;
  const pendingSendsByChat = new Map();
  const optimisticMessagesByChat = new Map();
  const failedSendsByChat = new Map();
  const outboxOperationsByChat = new Map();
  const outboxObjectUrls = new Map();
  const activeUploadRequests = new Map();
  let outboxSessionPaused = false;
  let outboxStorageErrorShown = false;
  const cancelledUploadIds = new Set();
  const outboxMemory = new Map();
  const composerAttachmentDrafts = new Map();
  const localComposerDrafts = new Map();
  const composerWriteChains = new Map();
  const composerSendLocks = new Set();
  let composerDatabasePromise = null;
  let composerHydratedUserId = null;
  let composerRestoreToken = 0;
  let applyingComposerDraft = false;
  const draftSyncChains = new Map();
  const outboxTabId = crypto.randomUUID();
  const outboxChannel = 'BroadcastChannel' in window ? new BroadcastChannel('takt-outbox-v1') : null;
  let outboxDatabasePromise = null;
  let outboxFlushPromise = null;
  let outboxFlushWake = null;
  let outboxRestoreToken = 0;
  let outboxRetryTimer = 0;
  let outboxRetryAt = 0;
  let outboxFlushRequested = false;
  let lastKnownInboxIds = new Set();
  let recorder = null;
  let recordingStream = null;
  let recordingParts = [];
  let recordingTimer = 0;
  let recordingTranscript = '';
  let recordingOwnerEpoch = 0;
  let recordingPermissionPending = false;
  let recordingSession = null;
  let speechRecognition = null;
  let draftTimer = 0;
  let menuMessage = null;
  let forwardMessage = null;
  let peerProfileUser = null;
  let peerProfilePreview = null;
  let peerProfilePreviewRevision = 0;
  const peerProfilePages = new Map();
  let peerProfileWarm = null;
  let peerProfileCacheEpoch = 0;
  let menuChatId = null;
  let trashedChatItems = [];
  let editingMessageId = null;
  let groupPayload = null;
  let currentCall = null;
  let audioContext = null;
  let audioMaster = null;
  let audioUnlocked = false;
  let soundsEnabled = (() => {
    try { return localStorage.getItem('takt.sounds') !== 'off'; }
    catch { return true; }
  })();
  let compressUploads = (() => {
    try { return localStorage.getItem('takt.compressUploads') !== 'off'; }
    catch { return true; }
  })();
  let fileDragDepth = 0;
  if (compressUploadsInput) compressUploadsInput.checked = compressUploads;
  let versionTimer = 0;
  let versionCheckBusy = false;
  let webUpdateAvailable = false;
  let latestTabSender = '';
  let rtcPeer = null;
  let callStream = null;
  let signalTimer = 0;
  let lastSignalId = 0;
  let pendingIceCandidates = [];
  const dismissedCallIds = new Set();
  let devicePublicKey = '';
  let renderedChatId = null;
  let loadingEarlierMessages = false;
  let earlierMessagesFrame = 0;
  let viewerItems = [];
  let viewerIndex = -1;
  let viewerSource = null;
  let viewerPointerStart = null;
  let viewerSuppressClick = false;
  let viewerClickMedia = null;
  let viewerScale = 1;
  let viewerTranslateX = 0;
  let viewerTranslateY = 0;
  let viewerGesture = null;
  let viewerLastTap = null;
  let viewerPointerType = '';
  const viewerPointers = new Map();
  let viewerRenderToken = 0;
  let viewerVideoControlsTimer = 0;
  const messagesById = new Map();
  const pinnedMessageIds = new Set();
  let activePinnedMessages = [];
  const manuallyUnreadChats = new Set();
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let cosmosParallaxFrame = 0;
  let cosmosResizeFrame = 0;
  let cosmosPointerX = 0;
  let cosmosPointerY = 0;
  let cosmosTargetX = 0;
  let cosmosTargetY = 0;
  let cosmosWidth = 0;
  let cosmosHeight = 0;
  let cosmosPixelRatio = 1;
  let cosmosLastDrawTime = 0;
  const cosmosAnimationStartedAt = performance.now();
  let cosmosStars = [];
  let cosmosLuminaries = [];
  let cosmosCatalog = [];
  let cosmosCatalogLoadStarted = false;
  let cosmosSceneDirty = true;
  let cosmosStaticLayer = null;
  let cosmosInteractionTimer = 0;
  let cosmosWindowFocused = document.hasFocus();
  const cosmosHaloCache = new Map();
  let cosmosRetainedPanorama = null;
  const activeAnimations = new WeakMap();
  let cosmosPanoramaPromise = null;
  let mobileChatDismissed = false;

  const syncNativeSafeArea = () => {
    const bridge = window.TaktNativeInsets;
    if (!bridge || typeof bridge.isReady !== 'function' || !bridge.isReady()) return;
    const root = document.documentElement;
    const values = {
      top: Number(bridge.getTop()), right: Number(bridge.getRight()),
      bottom: Number(bridge.getBottom()), left: Number(bridge.getLeft()),
    };
    if (Object.values(values).some((value) => !Number.isFinite(value) || value < 0)) return;
    for (const [edge, value] of Object.entries(values)) {
      root.style.setProperty(`--takt-native-safe-${edge}`, `${value}px`);
    }
  };

  const waitForCosmosImage = (image) => new Promise((resolve) => {
    if (!image) { resolve(false); return; }
    if (image.complete) { resolve(Boolean(image.naturalWidth)); return; }
    image.addEventListener('load', () => resolve(true), { once: true });
    image.addEventListener('error', () => resolve(false), { once: true });
  });

  const loadCosmosPanorama = () => {
    if (!cosmosPanorama || mobileLayoutPreference.matches) return Promise.resolve(false);
    if (cosmosPanoramaPromise) return cosmosPanoramaPromise;
    const attempt = (async () => {
      cosmosPanorama.fetchPriority = 'high';
      // Match the eager preload and choose one image before starting the request.
      // Sizes include the existing overscan, cover crop and parallax scale.
      if (cosmosPanorama.dataset.cosmosSrcset) {
        cosmosPanorama.sizes = cosmosPanorama.dataset.cosmosSizes;
        cosmosPanorama.srcset = cosmosPanorama.dataset.cosmosSrcset;
      }
      if (!cosmosPanorama.getAttribute('src') || (cosmosPanorama.complete && !cosmosPanorama.naturalWidth)) cosmosPanorama.src = cosmosPanorama.dataset.cosmosSrc;
      const loaded = await waitForCosmosImage(cosmosPanorama);
      if (!loaded) return false;
      try { await cosmosPanorama.decode?.(); } catch { /* load already confirmed usable pixels */ }
      cosmosPanorama.classList.add('is-ready');
      void retainCosmosDuringResize();
      return true;
    })();
    cosmosPanoramaPromise = attempt;
    void attempt.then((loaded) => {
      if (!loaded && cosmosPanoramaPromise === attempt) cosmosPanoramaPromise = null;
    });
    return attempt;
  };

  const retainCosmosDuringResize = async () => {
    if (!cosmosPanorama?.currentSrc || typeof Image !== 'function' || cosmosRetainedPanorama) return;
    const frame = () => {
      // Starting from a clone with src/srcset would briefly request the small
      // fallback even when the eager preload chose a larger candidate.
      const image = new Image(); image.className = cosmosPanorama.className; image.alt = ''; image.decoding = 'async';
      image.dataset.cosmosRetained = ''; image.style.cssText = cosmosPanorama.style.cssText; image.style.visibility = 'hidden';
      return image;
    };
    let retained = frame(); retained.src = cosmosPanorama.currentSrc; cosmosRetainedPanorama = retained;
    cosmosPanorama.before(retained);
    try { await retained.decode(); } catch { retained.remove(); cosmosRetainedPanorama = null; return; }
    let revision = 0;
    window.addEventListener('resize', () => {
      if (mobileLayoutPreference.matches || !retained.complete || !retained.naturalWidth) return;
      const token = ++revision;
      retained.style.transform = cosmosPanorama.style.transform;
      retained.style.visibility = 'visible'; cosmosPanorama.style.visibility = 'hidden';
      // Native maximize starts a new responsive candidate request. Keep an
      // independently decoded frame while selection, transfer and decode settle.
      window.requestAnimationFrame(() => window.requestAnimationFrame(async () => {
        if (!await waitForCosmosImage(cosmosPanorama)) return;
        try { await cosmosPanorama.decode(); } catch { return; }
        if (token !== revision) return;
        cosmosPanorama.style.visibility = ''; retained.style.visibility = 'hidden';
        if (retained.src !== cosmosPanorama.currentSrc) {
          const updated = frame(); updated.src = cosmosPanorama.currentSrc;
          try { await updated.decode(); } catch { return; }
          if (token !== revision) return;
          updated.style.transform = cosmosPanorama.style.transform;
          retained.replaceWith(updated); retained = updated; cosmosRetainedPanorama = updated;
        }
      }));
    }, {passive: true});
  };

  const mobileLayoutPreference = window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)');
  let mobileViewportFrame = 0;
  let mobileWallpaperWidth = 0;
  let mobileWallpaperHeight = 0;
  const syncMobileViewport = () => {
    mobileViewportFrame = 0;
    const root = document.documentElement;
    if (!mobileLayoutPreference.matches) {
      delete root.dataset.composerKeyboard;
      for (const name of ['height', 'top', 'bottom']) root.style.removeProperty(`--takt-viewport-${name}`);
      root.style.removeProperty('--takt-wallpaper-height');
      mobileWallpaperWidth = mobileWallpaperHeight = 0;
      return;
    }
    const viewport = window.visualViewport;
    // Pinch zoom must keep the existing layout, rather than shrinking the app
    // and moving controls away from the point being magnified.
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
    const layoutHeight = window.innerHeight;
    if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return;
    const visibleHeight = viewport?.height;
    const height = Number.isFinite(visibleHeight) && visibleHeight > 0
      ? Math.min(layoutHeight, visibleHeight) : layoutHeight;
    const offset = Number.isFinite(viewport?.offsetTop) ? viewport.offsetTop : 0;
    const top = Math.max(0, Math.min(layoutHeight - height, offset));
    // Android can resize the layout viewport itself when the keyboard opens.
    // Keep the full wallpaper canvas until the screen width changes.
    if (window.innerWidth !== mobileWallpaperWidth) {
      mobileWallpaperWidth = window.innerWidth;
      mobileWallpaperHeight = 0;
    }
    mobileWallpaperHeight = Math.max(mobileWallpaperHeight, layoutHeight);
    // Works with both visualViewport resizing (browser) and adjustResize (APK).
    // Focus alone must not compact the UI when a hardware keyboard is in use.
    const editing = Boolean(document.activeElement?.closest('.composer'));
    const keyboardOpen = editing && mobileWallpaperHeight - height > 120;
    root.toggleAttribute('data-composer-keyboard', keyboardOpen);
    root.style.setProperty('--takt-wallpaper-height', `${mobileWallpaperHeight}px`);
    root.style.setProperty('--takt-viewport-height', `${height}px`);
    root.style.setProperty('--takt-viewport-top', `${top}px`);
    root.style.setProperty('--takt-viewport-bottom', `${Math.max(0, layoutHeight - height - top)}px`);
  };
  const scheduleMobileViewport = () => {
    if (!mobileViewportFrame) mobileViewportFrame = window.requestAnimationFrame(syncMobileViewport);
  };
  const syncMobileNavigationHeight = () => {
    const root = document.documentElement;
    if (!mobileLayoutPreference.matches) {
      root.style.removeProperty('--takt-navigation-height');
      return;
    }
    const height = Math.ceil(navRail.getBoundingClientRect().height);
    if (height > 0) root.style.setProperty('--takt-navigation-height', `${height}px`);
  };
  const nativeAppIsForeground = () => {
    try {
      if (window.TaktNativeAppState?.isForeground) return Boolean(window.TaktNativeAppState.isForeground());
    } catch { /* the web fallback below remains authoritative */ }
    return nativeAppForeground;
  };
  const hasNativeAppStateBridge = () => typeof window.TaktNativeAppState?.isForeground === 'function';
  const presenceSurfaceActive = () => !document.hidden && nativeAppIsForeground()
    && (hasNativeAppStateBridge() || document.hasFocus());
  const presenceRecentlyActive = (now = Date.now()) => now - lastPresenceActivityAt < presenceIdleMs;
  const presenceWindowActive = () => presenceSurfaceActive() && presenceRecentlyActive();
  const conversationCanMarkRead = (chatId = activeChatId) => Boolean(
    !cachedStartupPending && chatId && Number(chatId) === Number(activeChatId) && presenceWindowActive() && conversationFollowsEnd && !pinterestActive
    && !conversationCache.get(Number(chatId))?.focus_message_id
    && !document.querySelector('dialog[open]') && profilePopover.hidden
    && (!mobileLayoutPreference.matches || app.classList.contains('chat-open'))
  );
  const syncMobilePanelAccessibility = () => {
    const mobile = mobileLayoutPreference.matches;
    const chatOpen = mobile && app.classList.contains('chat-open');
    const setInactive = (panel, inactive) => {
      if (!panel) return;
      panel.inert = Boolean(inactive);
      if (inactive) panel.setAttribute('inert', '');
      else panel.removeAttribute('inert');
      if (mobile) panel.setAttribute('aria-hidden', String(Boolean(inactive)));
      else panel.removeAttribute('aria-hidden');
    };
    setInactive(navRail, chatOpen);
    setInactive(listPanel, chatOpen);
    setInactive(chatPanel, mobile && !chatOpen);
  };

  const setChatPanelOpen = (open, { restoreFocus = false, userInitiated = false } = {}) => {
    const mobile = mobileLayoutPreference.matches;
    if (mobile && open && mobileChatDismissed && !userInitiated) return false;
    if (mobile && userInitiated) mobileChatDismissed = !open;
    app.classList.toggle('chat-open', Boolean(open));
    syncMobilePanelAccessibility();
    syncNativeVisibleConversation();
    if (!open && restoreFocus) {
      window.requestAnimationFrame(() => {
        list.querySelector(`[data-chat-id="${Number(activeChatId)}"]`)?.focus({ preventScroll: true });
      });
    }
    return true;
  };

  const makeCosmosRandom = (initialSeed) => {
    let seed = initialSeed >>> 0;
    return () => {
      seed += 0x6d2b79f5;
      let value = seed;
      value = Math.imul(value ^ value >>> 15, value | 1);
      value ^= value + Math.imul(value ^ value >>> 7, value | 61);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  };

  const cosmosColor = (colorIndex) => colorIndex < .15
    ? '174,202,255'
    : colorIndex < .65
      ? '211,224,255'
      : colorIndex < 1.2
        ? '244,241,224'
        : colorIndex < 1.85
          ? '255,222,187'
          : '255,184,145';

  const buildCosmosLuminaries = (random) => {
    const targetCount = Math.max(7, Math.min(12, Math.round(cosmosWidth / 190)));
    if (cosmosCatalog.length) {
      const selected = [];
      for (let bucket = 0; bucket < targetCount; bucket += 1) {
        const start = bucket / targetCount;
        const end = (bucket + 1) / targetCount;
        const brightest = cosmosCatalog
          .filter((record) => {
            const x = (record.ra % 360) / 360;
            return x >= start && x < end;
          })
          .sort((left, right) => left.magnitude - right.magnitude)[0];
        if (brightest) selected.push(brightest);
      }
      cosmosLuminaries = selected.map((record, index) => {
        const brightness = Math.max(0, Math.min(1, (8.1 - record.magnitude) / 6.2));
        const depth = Math.max(.24, Math.min(1, .26 + Math.log2(Math.max(1, record.parallax) / 10) * .2));
        const companion = index % 4 === 1 || index % 7 === 3;
        const behavior = index % 4;
        return {
          x: (record.ra % 360) / 360,
          y: Math.max(0, Math.min(1, (90 - record.dec) / 180)),
          depth,
          radius: 1.25 + brightness * 1.35,
          halo: 15 + brightness * 18 + random() * 7,
          alpha: .55 + brightness * .3,
          color: cosmosColor(record.colorIndex),
          phase: random() * Math.PI * 2,
          pulseSpeed: .18 + random() * .22,
          pulseDepth: .13 + behavior * .045 + random() * .08,
          fadeSpeed: .055 + random() * .07,
          fadeDepth: behavior === 2 ? .48 : .14 + random() * .18,
          flare: behavior !== 2,
          flarePeriod: 18 + random() * 32,
          flareStrength: behavior === 0 ? .72 : .34 + random() * .28,
          motionRadius: 2.4 + depth * 4.8 + random() * 2.6,
          motionSpeed: .026 + random() * .032,
          motionPhase: random() * Math.PI * 2,
          rayAngle: random() * Math.PI,
          companion,
          companionColor: index % 2 ? '176,205,255' : '255,211,174',
          companionDistance: companion ? 5 + random() * 6 : 0,
          companionAngle: random() * Math.PI * 2,
        };
      });
      return;
    }
    const colors = ['173,205,255', '232,238,255', '255,226,195', '205,185,255', '255,194,158'];
    cosmosLuminaries = Array.from({ length: targetCount }, (_, index) => ({
      x: (index / targetCount + .035 + random() * .055) % 1,
      y: .08 + random() * .84,
      depth: .28 + random() * .72,
      radius: 1.3 + random() * 1.45,
      halo: 16 + random() * 22,
      alpha: .58 + random() * .3,
      color: colors[index % colors.length],
      phase: random() * Math.PI * 2,
      pulseSpeed: .18 + random() * .22,
      pulseDepth: .14 + (index % 4) * .045 + random() * .07,
      fadeSpeed: .055 + random() * .07,
      fadeDepth: index % 4 === 2 ? .48 : .14 + random() * .18,
      flare: index % 3 !== 2,
      flarePeriod: 18 + random() * 32,
      flareStrength: index % 4 === 0 ? .72 : .34 + random() * .28,
      motionRadius: 2.4 + random() * 7.2,
      motionSpeed: .026 + random() * .032,
      motionPhase: random() * Math.PI * 2,
      rayAngle: random() * Math.PI,
      companion: index % 4 === 1,
      companionColor: index % 2 ? '176,205,255' : '255,211,174',
      companionDistance: 5 + random() * 6,
      companionAngle: random() * Math.PI * 2,
    }));
  };

  const buildCosmosStars = () => {
    if (!cosmosWidth || !cosmosHeight) return;
    const random = makeCosmosRandom(0x74616b74 ^ Math.round(cosmosWidth * 7) ^ Math.round(cosmosHeight * 13));
    if (cosmosCatalog.length) {
      cosmosStars = cosmosCatalog.map((record, index) => {
        const depth = Math.max(.16, Math.min(1, .18 + Math.log2(Math.max(1, record.parallax) / 10) * .2));
        const brightness = Math.max(0, Math.min(1, (8.1 - record.magnitude) / 6.2));
        const color = cosmosColor(record.colorIndex);
        const flares = brightness > .28 && index % 13 === 0;
        const fading = index % 11 === 0 || index % 19 === 4;
        return {
          x: (record.ra % 360) / 360,
          y: Math.max(0, Math.min(1, (90 - record.dec) / 180)),
          depth,
          radius: .32 + Math.pow(brightness, 1.35) * 1.85,
          alpha: .28 + brightness * .68,
          color,
          spikes: brightness > .72,
          phase: random() * Math.PI * 2,
          twinkleSpeed: .34 + random() * .72,
          twinkleDepth: .045 + brightness * .12 + random() * .035,
          fadeSpeed: .05 + random() * .09,
          fadeDepth: fading ? .26 + random() * .42 : .03 + random() * .08,
          fadePhase: random() * Math.PI * 2,
          wanderRadius: .55 + depth * 2.7 + random() * 1.4,
          wanderSpeed: .022 + random() * .045,
          wanderPhase: random() * Math.PI * 2,
          flareStrength: flares ? .24 + brightness * .36 : 0,
          flarePeriod: flares ? 12 + random() * 14 : 1,
          flarePhase: random() * Math.PI * 2,
        };
      });
      buildCosmosLuminaries(random);
      cacheCosmosStars();
      return;
    }
    const count = Math.max(380, Math.min(1800, Math.round(cosmosWidth * cosmosHeight / 1500)));
    const colors = ['238,242,255', '238,242,255', '218,225,255', '211,218,255', '184,175,255', '145,190,255', '255,225,197'];
    const clusterCenters = Array.from({ length: 7 }, () => ({ x: .08 + random() * .84, y: .08 + random() * .84 }));
    cosmosStars = Array.from({ length: count }, (_, index) => {
      const depth = .14 + random() * .86;
      const inCluster = random() < .22;
      let x;
      let y;
      if (inCluster) {
        const center = clusterCenters[Math.floor(random() * clusterCenters.length)];
        const angle = random() * Math.PI * 2;
        const distance = Math.pow(random(), 2.25) * (.025 + random() * .065);
        x = (center.x + Math.cos(angle) * distance + 1) % 1;
        y = (center.y + Math.sin(angle) * distance + 1) % 1;
      } else {
        x = random();
        y = random();
      }
      if (!inCluster && random() < .34) {
        const spread = (random() + random() + random() - 1.5) * .14;
        y = (.16 + x * .52 + Math.sin(x * Math.PI * 2.2) * .035 + spread + 1) % 1;
      }
      const bright = index < 16 || random() > .99;
      const dust = !bright && random() < .55;
      const flares = !dust && random() < .085;
      const fading = !dust && (index % 11 === 0 || random() < .055);
      return {
        x,
        y,
        depth,
        radius: bright ? 1.5 + random() * 1.15 : dust ? .18 + random() * .42 : .36 + Math.pow(random(), 2.1) * 1.18,
        alpha: bright ? .82 + random() * .18 : dust ? .15 + random() * .38 : .34 + random() * .58,
        color: colors[Math.min(colors.length - 1, Math.floor(random() * colors.length))],
        spikes: bright,
        phase: random() * Math.PI * 2,
        twinkleSpeed: .4 + random() * .82,
        twinkleDepth: bright ? .12 + random() * .12 : dust ? .035 + random() * .055 : .06 + random() * .11,
        fadeSpeed: .05 + random() * .1,
        fadeDepth: fading ? .25 + random() * .45 : .03 + random() * .08,
        fadePhase: random() * Math.PI * 2,
        wanderRadius: .45 + depth * 2.9 + random() * 1.5,
        wanderSpeed: .022 + random() * .048,
        wanderPhase: random() * Math.PI * 2,
        flareStrength: flares ? .45 + random() * .5 : 0,
        flarePeriod: flares ? 8 + random() * 9 : 1,
        flarePhase: random() * Math.PI * 2,
      };
    });
    buildCosmosLuminaries(random);
    cacheCosmosStars();
  };

  const cacheCosmosStars = () => {
    // The dense, faint sky is a single reusable bitmap. Only a bounded set of
    // bright stars twinkles; the entire catalogue need not run trigonometry,
    // allocate gradients and submit paths on every animation frame.
    const animatedCount = cosmosWidth <= 820 ? 36 : 72;
    const ordered = [...cosmosStars].sort((a, b) => b.radius - a.radius);
    const layer = document.createElement('canvas');
    layer.width = Math.ceil((cosmosWidth + 128) * cosmosPixelRatio);
    layer.height = Math.ceil((cosmosHeight + 128) * cosmosPixelRatio);
    const context = layer.getContext('2d');
    if (context) {
      context.setTransform(cosmosPixelRatio, 0, 0, cosmosPixelRatio, 0, 0);
      for (const star of ordered.slice(animatedCount)) {
        context.fillStyle = `rgba(${star.color}, ${star.alpha})`;
        context.beginPath();
        context.arc(star.x * cosmosWidth + 64, star.y * cosmosHeight + 64, star.radius * (.7 + star.depth * .46), 0, Math.PI * 2);
        context.fill();
      }
      cosmosStaticLayer = layer;
    } else cosmosStaticLayer = null;
    cosmosStars = ordered.slice(0, animatedCount);
    cosmosSceneDirty = false;
  };

  const drawCosmosHalo = (x, y, radius, color, alpha, luminary = false) => {
    const key = `${color}:${luminary}`;
    let halo = cosmosHaloCache.get(key);
    if (!halo) {
      halo = document.createElement('canvas');
      halo.width = 128; halo.height = 128;
      const context = halo.getContext('2d');
      if (!context) return;
      const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
      gradient.addColorStop(0, `rgba(${color}, 1)`);
      if (luminary) {
        gradient.addColorStop(.16, `rgba(${color}, .55)`);
        gradient.addColorStop(.52, `rgba(${color}, .12)`);
      } else gradient.addColorStop(.34, `rgba(${color}, .34)`);
      gradient.addColorStop(1, `rgba(${color}, 0)`);
      context.fillStyle = gradient; context.fillRect(0, 0, 128, 128);
      cosmosHaloCache.set(key, halo);
    }
    cosmosContext.globalAlpha = alpha;
    cosmosContext.drawImage(halo, x - radius, y - radius, radius * 2, radius * 2);
    cosmosContext.globalAlpha = 1;
  };

  const drawCosmosLuminaries = (elapsed, passiveX, passiveY) => {
    cosmosContext.save();
    cosmosContext.globalCompositeOperation = 'screen';
    for (const luminary of cosmosLuminaries) {
      const driftX = (passiveX * 37 + cosmosPointerX * 46) * luminary.depth;
      const driftY = (passiveY * 27 + cosmosPointerY * 33) * luminary.depth;
      const orbit = elapsed * luminary.motionSpeed + luminary.motionPhase;
      const wanderX = Math.sin(orbit) * luminary.motionRadius;
      const wanderY = Math.cos(orbit * .73 + luminary.phase) * luminary.motionRadius * .62;
      const rawX = luminary.x * cosmosWidth - driftX + wanderX;
      const rawY = luminary.y * cosmosHeight - driftY + wanderY;
      const x = (rawX % cosmosWidth + cosmosWidth) % cosmosWidth;
      const y = Math.max(-42, Math.min(cosmosHeight + 42, rawY));
      const pulse = 1 + Math.sin(elapsed * luminary.pulseSpeed + luminary.phase) * luminary.pulseDepth;
      const fadeWave = (Math.sin(elapsed * luminary.fadeSpeed + luminary.motionPhase) + 1) / 2;
      const fade = 1 - Math.pow(fadeWave, 2.6) * luminary.fadeDepth;
      const flareWave = (Math.sin(elapsed * Math.PI * 2 / luminary.flarePeriod + luminary.phase * 1.7) + 1) / 2;
      const flare = luminary.flare ? Math.pow(flareWave, 12) * luminary.flareStrength : 0;
      const life = Math.max(.26, pulse * fade * (1 + flare));
      const radius = luminary.radius * (.78 + luminary.depth * .34) * (1 + flare * .18);
      const haloRadius = luminary.halo * (.82 + luminary.depth * .3) * (1 + flare * .34);
      const haloAlpha = luminary.alpha * (.13 + life * .13);
      drawCosmosHalo(x, y, haloRadius, luminary.color, haloAlpha, true);
      cosmosContext.fillStyle = `rgba(${luminary.color}, ${Math.min(1, luminary.alpha * life)})`;
      cosmosContext.beginPath();
      cosmosContext.arc(x, y, radius, 0, Math.PI * 2);
      cosmosContext.fill();
      if (luminary.flare) {
        const flareLength = radius * (4.4 + luminary.depth * 2.2) * (1 + flare * .65);
        const rayX = Math.cos(luminary.rayAngle) * flareLength;
        const rayY = Math.sin(luminary.rayAngle) * flareLength;
        cosmosContext.strokeStyle = `rgba(${luminary.color}, ${luminary.alpha * (.14 + life * .12)})`;
        cosmosContext.lineWidth = Math.max(.45, radius * .2);
        cosmosContext.beginPath();
        cosmosContext.moveTo(x - rayX, y - rayY);
        cosmosContext.lineTo(x + rayX, y + rayY);
        cosmosContext.moveTo(x + rayY * .62, y - rayX * .62);
        cosmosContext.lineTo(x - rayY * .62, y + rayX * .62);
        cosmosContext.stroke();
      }
      if (!luminary.companion) continue;
      const companionAngle = luminary.companionAngle + elapsed * .0035 * (.55 + luminary.depth);
      const companionX = x + Math.cos(companionAngle) * luminary.companionDistance;
      const companionY = y + Math.sin(companionAngle) * luminary.companionDistance * .62;
      cosmosContext.fillStyle = `rgba(${luminary.companionColor}, ${Math.min(1, luminary.alpha * (.42 + (2 - life) * .24))})`;
      cosmosContext.beginPath();
      cosmosContext.arc(companionX, companionY, Math.max(.7, radius * .46), 0, Math.PI * 2);
      cosmosContext.fill();
    }
    cosmosContext.restore();
  };

  const loadCosmosCatalog = async () => {
    const url = cosmosStarfield?.dataset.cosmosCatalogUrl;
    if (!url || cosmosCatalogLoadStarted) return;
    cosmosCatalogLoadStarted = true;
    try {
      const response = await fetch(url, { cache: 'force-cache' });
      if (!response.ok) throw new Error('Gaia catalog unavailable');
      const rows = (await response.text()).trim().split(/\r?\n/).slice(1);
      const parsed = rows.map((row) => {
        const [ra, dec, parallax, magnitude, colorIndex] = row.split(',').map(Number);
        return { ra, dec, parallax, magnitude, colorIndex };
      }).filter((star) => Object.values(star).every(Number.isFinite) && star.parallax > 0);
      if (!parsed.length) return;
      cosmosCatalog = parsed;
      cosmosSceneDirty = true;
      if (document.documentElement.dataset.themeVariant === 'cosmos' && !document.hidden) resizeCosmosStarfield();
    } catch {
      cosmosCatalogLoadStarted = false;
    }
  };

  const cosmosMotionAt = (timestamp = performance.now()) => {
    const elapsed = motionPreference.matches ? 0 : Math.max(0, timestamp - cosmosAnimationStartedAt) / 1000;
    const passiveX = Math.sin(elapsed * .074) * .72 + Math.sin(elapsed * .029 + 1.7) * .34;
    const passiveY = Math.sin(elapsed * .057 + .8) * .56 + Math.sin(elapsed * .021) * .24;
    return { elapsed, passiveX, passiveY };
  };

  const renderCosmosPanorama = ({ passiveX, passiveY }) => {
    const x = -(passiveX * 13 + cosmosPointerX * 7);
    const y = -(passiveY * 9 + cosmosPointerY * 5);
    if (cosmosPanorama) cosmosPanorama.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(1.08)`;
    if (cosmosRetainedPanorama) cosmosRetainedPanorama.style.transform = cosmosPanorama.style.transform;
  };

  const drawCosmosStarfield = (timestamp = performance.now(), motion = cosmosMotionAt(timestamp)) => {
    if (!cosmosContext || !cosmosWidth || !cosmosHeight) return;
    const { elapsed, passiveX, passiveY } = motion;
    cosmosContext.setTransform(cosmosPixelRatio, 0, 0, cosmosPixelRatio, 0, 0);
    cosmosContext.clearRect(0, 0, cosmosWidth, cosmosHeight);
    if (cosmosStaticLayer) cosmosContext.drawImage(cosmosStaticLayer,
      -64 - passiveX * 12 - cosmosPointerX * 14, -64 - passiveY * 9 - cosmosPointerY * 10,
      cosmosStaticLayer.width / cosmosPixelRatio, cosmosStaticLayer.height / cosmosPixelRatio);
    for (const star of cosmosStars) {
      const driftX = (passiveX * 31 + cosmosPointerX * 34) * star.depth;
      const driftY = (passiveY * 23 + cosmosPointerY * 25) * star.depth;
      const wander = elapsed * star.wanderSpeed + star.wanderPhase;
      const rawX = star.x * cosmosWidth - driftX + Math.sin(wander) * star.wanderRadius;
      const rawY = star.y * cosmosHeight - driftY + Math.cos(wander * .71 + star.phase) * star.wanderRadius * .58;
      const x = (rawX % cosmosWidth + cosmosWidth) % cosmosWidth;
      const y = Math.max(-18, Math.min(cosmosHeight + 18, rawY));
      const twinkle = 1 + Math.sin(elapsed * star.twinkleSpeed + star.phase) * star.twinkleDepth;
      const fadeWave = (Math.sin(elapsed * star.fadeSpeed + star.fadePhase) + 1) / 2;
      const fade = 1 - Math.pow(fadeWave, 2.4) * star.fadeDepth;
      const flareWave = star.flareStrength ? (Math.sin(elapsed * Math.PI * 2 / star.flarePeriod + star.flarePhase) + 1) / 2 : 0;
      const flare = star.flareStrength ? Math.pow(flareWave, 7) * star.flareStrength : 0;
      const alpha = Math.max(.035, Math.min(1, star.alpha * twinkle * fade * (1 + flare)));
      const radius = star.radius * (.7 + star.depth * .46) * (1 + flare * .1);
      if (star.spikes || flare > .12) {
        const haloRadius = radius * (star.spikes ? 5.4 : 3.8 + flare * 1.8);
        const haloAlpha = star.spikes ? alpha * .16 : alpha * flare * .12;
        drawCosmosHalo(x, y, haloRadius, star.color, haloAlpha);
      }
      cosmosContext.fillStyle = `rgba(${star.color}, ${alpha})`;
      cosmosContext.beginPath();
      cosmosContext.arc(x, y, radius, 0, Math.PI * 2);
      cosmosContext.fill();
      if (!star.spikes) continue;
      const length = radius * 3.1;
      cosmosContext.strokeStyle = `rgba(${star.color}, ${alpha * .42})`;
      cosmosContext.lineWidth = Math.max(.45, radius * .25);
      cosmosContext.beginPath();
      cosmosContext.moveTo(x - length, y);
      cosmosContext.lineTo(x + length, y);
      cosmosContext.moveTo(x, y - length);
      cosmosContext.lineTo(x, y + length);
      cosmosContext.stroke();
    }
    drawCosmosLuminaries(elapsed, passiveX, passiveY);
  };

  const resizeCosmosStarfield = () => {
    if (!cosmosStarfield || !cosmosContext || document.hidden || mediaViewer.open || cosmosInteractionTimer || document.documentElement.dataset.themeVariant !== 'cosmos') return;
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    // Bound both backing stores, including on high-DPI and 4K displays.
    const pixelRatio = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1), Math.sqrt(2000000 / ((width + 128) * (height + 128))));
    if (!cosmosSceneDirty && width === cosmosWidth && height === cosmosHeight && pixelRatio === cosmosPixelRatio) return;
    cosmosWidth = width; cosmosHeight = height; cosmosPixelRatio = pixelRatio;
    cosmosStarfield.width = Math.round(cosmosWidth * cosmosPixelRatio);
    cosmosStarfield.height = Math.round(cosmosHeight * cosmosPixelRatio);
    buildCosmosStars();
    const motion = cosmosMotionAt();
    renderCosmosPanorama(motion);
    drawCosmosStarfield(performance.now(), motion);
  };

  const shouldAnimateCosmos = () => document.documentElement.dataset.themeVariant === 'cosmos'
    && !motionPreference.matches && !navigator.connection?.saveData && !document.hidden
    && cosmosWindowFocused && !mediaViewer.open && !cosmosInteractionTimer;

  const renderCosmosParallax = (timestamp) => {
    cosmosParallaxFrame = 0;
    if (!shouldAnimateCosmos()) return;
    const easing = .14;
    cosmosPointerX += (cosmosTargetX - cosmosPointerX) * easing;
    cosmosPointerY += (cosmosTargetY - cosmosPointerY) * easing;
    const motion = cosmosMotionAt(timestamp);
    // Keep the cheap compositor transform responsive at the display refresh rate.
    renderCosmosPanorama(motion);
    if (!cosmosLastDrawTime || timestamp - cosmosLastDrawTime >= 32) {
      cosmosLastDrawTime = timestamp;
      drawCosmosStarfield(timestamp, motion);
    }
    cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
  };

  const scheduleCosmosParallax = (x, y) => {
    if (!shouldAnimateCosmos()) return;
    cosmosTargetX = Math.max(-1, Math.min(1, x));
    cosmosTargetY = Math.max(-1, Math.min(1, y));
    if (!cosmosParallaxFrame) cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
  };

  const resetCosmosParallax = () => {
    cosmosTargetX = 0;
    cosmosTargetY = 0;
    if (shouldAnimateCosmos()) {
      if (!cosmosParallaxFrame) cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
      return;
    }
    cosmosPointerX = 0;
    cosmosPointerY = 0;
    syncCosmosAnimation();
  };

  const syncCosmosAnimation = () => {
    // Keep a single static scene sized correctly even with reduced motion.
    resizeCosmosStarfield();
    if (shouldAnimateCosmos()) {
      if (!cosmosParallaxFrame) cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
      return;
    }
    if (cosmosParallaxFrame) window.cancelAnimationFrame(cosmosParallaxFrame);
    cosmosParallaxFrame = 0;
  };

  const pauseCosmosForInteraction = () => {
    if (document.documentElement.dataset.themeVariant !== 'cosmos') return;
    window.clearTimeout(cosmosInteractionTimer);
    cosmosInteractionTimer = window.setTimeout(() => {
      cosmosInteractionTimer = 0;
      syncCosmosAnimation();
    }, 180);
    syncCosmosAnimation();
  };

  const scheduleCosmosResize = () => {
    if (cosmosResizeFrame) return;
    cosmosResizeFrame = window.requestAnimationFrame(() => {
      cosmosResizeFrame = 0;
      resizeCosmosStarfield();
    });
  };

  const updateCosmosParallax = (event) => {
    if (!cosmosParallax || !shouldAnimateCosmos() || event.pointerType === 'touch') return;
    scheduleCosmosParallax((event.clientX / Math.max(1, window.innerWidth) - .5) * 2, (event.clientY / Math.max(1, window.innerHeight) - .5) * 2);
  };
  const loadFullMediaImage = (image) => {
    const fullUrl = image?.dataset.fullMediaUrl;
    if (!fullUrl || image.getAttribute('src') === fullUrl || image.dataset.fullMediaLoading === 'true') return;
    image.dataset.fullMediaLoading = 'true';
    const requestToken = `${Date.now()}-${Math.random()}`;
    image.dataset.fullMediaRequest = requestToken;
    const fullImage = new Image();
    fullImage.decoding = 'async'; fullImage.referrerPolicy = 'no-referrer';
    fullImage.addEventListener('load', () => {
      if (image.isConnected && image.dataset.fullMediaRequest === requestToken && image.dataset.fullMediaVisible !== 'false') image.src = fullUrl;
      delete image.dataset.fullMediaLoading;
    }, { once: true });
    fullImage.addEventListener('error', () => { delete image.dataset.fullMediaLoading; }, { once: true });
    fullImage.src = fullUrl;
  };
  const mediaFullObserver = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      entry.target.dataset.fullMediaVisible = String(entry.isIntersecting);
      if (entry.isIntersecting) {
        if (!motionPreference.matches) loadFullMediaImage(entry.target);
        return;
      }
      const previewUrl = entry.target.dataset.previewMediaUrl;
      if (previewUrl && entry.target.src !== previewUrl) entry.target.src = previewUrl;
    });
  }, { root: messageArea, rootMargin: '260px 0px' }) : null;
  const releaseObservedMedia = (root) => root?.querySelectorAll?.('[data-full-media-url]').forEach((image) => mediaFullObserver?.unobserve(image));

  const deviceId = (() => {
    try {
      const saved = localStorage.getItem('takt.device.id');
      if (saved) return saved;
      const created = crypto.randomUUID().replaceAll('-', '');
      localStorage.setItem('takt.device.id', created);
      return created;
    } catch { return crypto.randomUUID().replaceAll('-', ''); }
  })();

  const deviceLabel = (() => {
    const ua = navigator.userAgent;
    const packaged = document.documentElement.dataset.appShell === 'native';
    const browser = packaged ? 'Takt' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const system = /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'device';
    // Fetch header values must remain ASCII in every WebView implementation.
    return `${browser} / ${system}`;
  })();

  const staticViews = () => ({
    spaces: { title: tr('Группы', 'Groups'), eyebrow: tr('До 100 участников', 'Up to 100 members') },
    feeds: { title: tr('Ленты', 'Feeds'), eyebrow: tr('Новости и мемы на русском', 'News and memes in Russian') },
    calls: { title: tr('Звонки', 'Calls'), eyebrow: tr('Аудио и видео', 'Audio and video') },
  });

  const listStateSignature = (state, view = currentView) => {
    if (!state) return '';
    const data = view === 'inbox'
      ? state.inbox
      : view === 'calls'
        ? state.calls
        : view === 'spaces'
          ? state.chats.filter((chat) => chat.kind === 'group' && !chat.feed_key)
          : view === 'feeds'
            ? [state.feeds || [], state.chats.filter((chat) => chat.feed_key)]
          : state.chats;
    return JSON.stringify([view, currentInboxFilter, currentLocale, data]);
  };

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const isAvatarImage = (value) => /^(?:blob:|data:image\/|(?:(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost))?\/api\/users\/\d+\/avatar(?:\?|$))/i.test(String(value || ''));
  const avatarUserId = (value) => {
    const match = String(value || '').match(/^(?:(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost))?\/api\/users\/(\d+)\/avatar(?:\?|$)/i);
    return match ? Number(match[1]) : 0;
  };
  const isNativeApiImageSource = (value) => /^(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost)\/api\//i.test(String(value || ''));
  const isNativeApiResource = (value) => isNativeApiImageSource(value);
  // Share concurrent copies only; release the URL after every consumer loads.
  // Revision and authentication parameters remain part of the exact cache key.
  const protectedImageLoads = new Map();
  const acquireProtectedImage = (source) => {
    let entry = protectedImageLoads.get(source);
    if (!entry) {
      entry = { users: 0, url: '', promise: null };
      protectedImageLoads.set(source, entry);
      entry.promise = fetch(source, { cache: 'force-cache', credentials: 'include' }).then(async (response) => {
        if (!response.ok) throw new Error(`Image request failed (${response.status})`);
        const blob = await response.blob();
        if (!String(blob.type || '').toLowerCase().startsWith('image/') || !Number(blob.size) || Number(blob.size) > 4 * 1024 * 1024) {
          throw new Error('Invalid protected image response');
        }
        entry.url = URL.createObjectURL(blob);
        if (!entry.users) URL.revokeObjectURL(entry.url);
        return entry.url;
      }).catch((error) => {
        if (protectedImageLoads.get(source) === entry) protectedImageLoads.delete(source);
        throw error;
      });
    }
    entry.users += 1;
    let released = false;
    return { promise: entry.promise, release: () => {
      if (released) return;
      released = true;
      if (--entry.users) return;
      if (protectedImageLoads.get(source) === entry) protectedImageLoads.delete(source);
      if (entry.url) URL.revokeObjectURL(entry.url);
    } };
  };
  const loadImageSource = (image, value, options = {}) => {
    const token = crypto.randomUUID();
    image.dataset.imageLoadToken = token;
    let retries = Math.max(0, Number(options.retries ?? 2));
    const attempt = () => {
      if (image.dataset.imageLoadToken !== token) return;
      let imageLease = null;
      const releaseObjectUrl = () => {
        imageLease?.release();
        imageLease = null;
      };
      const loaded = () => {
        image.removeEventListener?.('error', failed);
        if (imageLease) window.setTimeout(releaseObjectUrl, 0);
      };
      const failed = () => {
        image.removeEventListener?.('load', loaded);
        image.removeEventListener?.('error', failed);
        releaseObjectUrl();
        if (image.dataset.imageLoadToken !== token) return;
        if (retries > 0) {
          retries -= 1;
          window.setTimeout(attempt, 240 * (3 - retries));
        } else options.onError?.();
      };
      const source = String(value || '');
      if (!options.protectedBlob || (!isNativeApiImageSource(source) && !/^\/api\/users\/\d+\/avatar(?:\?|$)/i.test(source))) {
        image.addEventListener('load', loaded, { once: true });
        image.addEventListener('error', failed, { once: true });
        image.src = source;
        return;
      }
      imageLease = acquireProtectedImage(source);
      void imageLease.promise.then((objectUrl) => {
        if (!imageLease) return;
        if (image.dataset.imageLoadToken !== token) {
          releaseObjectUrl();
          return;
        }
        image.addEventListener('load', loaded, { once: true });
        image.addEventListener('error', failed, { once: true });
        image.src = objectUrl;
      }).catch(failed);
    };
    attempt();
    return image;
  };
  const rasterImageExtensions = {
    jpe:'image/jpeg', pjpeg:'image/jpeg', jpg:'image/jpeg', jpeg:'image/jpeg', jfif:'image/jpeg', png:'image/png', apng:'image/png',
    gif:'image/gif', webp:'image/webp', avif:'image/avif', heic:'image/heic', heif:'image/heic',
    bmp:'image/bmp', dib:'image/bmp', tif:'image/tiff', tiff:'image/tiff',
    ico:'image/vnd.microsoft.icon', cur:'image/vnd.microsoft.icon', jp2:'image/jp2', j2k:'image/jp2',
    jpc:'image/jp2', jpx:'image/jp2', jpf:'image/jp2', pcx:'image/x-pcx', tga:'image/x-tga',
    ppm:'image/x-portable-pixmap', pgm:'image/x-portable-pixmap', pbm:'image/x-portable-pixmap',
    pnm:'image/x-portable-pixmap', qoi:'image/qoi', dds:'image/vnd-ms.dds', psd:'image/vnd.adobe.photoshop',
  };
  const imageMimeAliases = {
    'image/jpg':'image/jpeg', 'image/pjpeg':'image/jpeg', 'image/x-png':'image/png', 'image/apng':'image/png',
    'image/x-heic':'image/heic', 'image/x-heif':'image/heic', 'application/heic':'image/heic', 'application/heif':'image/heic', 'image/heif':'image/heic', 'image/heif-sequence':'image/heic', 'image/heic-sequence':'image/heic',
    'image/x-windows-bmp':'image/bmp', 'image/x-ms-bmp':'image/bmp', 'image/x-bmp':'image/bmp', 'image/x-tiff':'image/tiff',
    'image/x-icon':'image/vnd.microsoft.icon', 'image/ico':'image/vnd.microsoft.icon',
    'image/jpeg2000':'image/jp2', 'image/jpx':'image/jp2', 'image/x-pcx':'image/x-pcx',
    'image/x-portable-bitmap':'image/x-portable-pixmap', 'image/x-portable-graymap':'image/x-portable-pixmap',
    'image/x-portable-anymap':'image/x-portable-pixmap', 'image/tga':'image/x-tga', 'image/x-targa':'image/x-tga',
    'image/vnd.adobe.photoshop':'image/vnd.adobe.photoshop', 'application/vnd.adobe.photoshop':'image/vnd.adobe.photoshop',
    'image/dds':'image/vnd-ms.dds',
  };
  const imageAttachmentType = (value) => {
    const raw = typeof value === 'string' ? value : value?.content_type || value?.fileType || value?.type || '';
    const type = String(raw).toLowerCase().split(';', 1)[0].trim();
    if (type && !['application/octet-stream', 'binary/octet-stream', 'application/unknown'].includes(type)) return imageMimeAliases[type] || type;
    const name = typeof value === 'object' ? value?.name || value?.fileName || '' : '';
    return rasterImageExtensions[String(name).split('.').at(-1).toLowerCase()] || type;
  };
  const normalizedImageFile = (file) => {
    const type = imageAttachmentType(file);
    return file && type && type !== file.type && Object.values(rasterImageExtensions).includes(type)
      ? new File([file], file.name, {type, lastModified:file.lastModified}) : file;
  };
  const previewableAttachmentTypes = new Set([
    ...Object.values(rasterImageExtensions),
    'video/mp4', 'video/webm', 'video/quicktime',
  ]);
  const previewableAttachmentKind = (contentType) => {
    const normalized = imageAttachmentType(contentType);
    if (normalized.startsWith('video/')) return 'video';
    if (!previewableAttachmentTypes.has(normalized)) return '';
    return 'image';
  };
  const videoThumbnailCache = new Map();
  const attachmentPreviewUrl = (attachment, variant = 'display') => {
    // Prepared outbox previews keep a large original available to the viewer
    // without decoding it again in every pending bubble. They are local-only.
    if (String(attachment?.local_preview_url || '').startsWith('blob:')) return attachment.local_preview_url;
    const value = String(attachment?.url || '');
    if (!/\/api\/attachments\/\d+(?:\?|$)/.test(value)) return value;
    const url = new URL(value, location.href);
    url.searchParams.set('preview', variant === 'thumb' ? 'thumb' : 'display');
    return url.href;
  };
  const attachmentViewUrl = (attachment) => {
    const value = String(attachment?.url || '');
    const type = imageAttachmentType(attachment);
    if (previewableAttachmentKind(type) !== 'image' || ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'].includes(type)
        || !/\/api\/attachments\/\d+(?:\?|$)/.test(value)) return value;
    const url = new URL(value, location.href);
    url.searchParams.set('preview', 'full');
    return url.href;
  };
  const attachmentPlaybackUrl = (attachment) => {
    const value = String(attachment?.url || '');
    if (!/\/api\/attachments\/\d+(?:\?|$)/.test(value)) return value;
    const url = new URL(value, location.href);
    url.searchParams.set('playback', '1');
    return url.href;
  };
  const outboxPreparedFrames = new Map();
  const readyMediaPreviews = new Map();
  let readyMediaPreviewBytes = 0;
  let readyMediaPreviewEpoch = 0;
  const clearReadyMediaPreviews = () => {
    readyMediaPreviews.clear(); readyMediaPreviewBytes = 0; readyMediaPreviewEpoch += 1;
    outboxPreparedFrames.clear();
  };
  const cachedMediaPreview = (url) => {
    const cached = readyMediaPreviews.get(url);
    if (!cached) return null;
    readyMediaPreviews.delete(url);
    if (Date.now() - cached.at > 86400000) { readyMediaPreviewBytes -= cached.bytes; return null; }
    readyMediaPreviews.set(url, cached);
    return cached.image;
  };
  const rememberMediaPreview = (url, image, epoch) => {
    // Outbox Blob URLs are revoked on acknowledgement. Keeping a second Image
    // here cannot warm a later visit and needlessly retains its decoded frame.
    if (String(url).startsWith('blob:')) return;
    const bytes = image.naturalWidth * image.naturalHeight * 4;
    if (epoch !== readyMediaPreviewEpoch || !bytes || bytes > 16 * 1024 * 1024) return;
    const previous = readyMediaPreviews.get(url);
    if (previous) readyMediaPreviewBytes -= previous.bytes;
    readyMediaPreviews.delete(url);
    // Never retain a message DOM node (or an animated original) through this cache.
    const retained = new Image(); retained.decoding = 'async'; retained.src = url;
    readyMediaPreviews.set(url, { image: retained, bytes, at: Date.now() });
    readyMediaPreviewBytes += bytes;
    while (readyMediaPreviewBytes > 16 * 1024 * 1024 || readyMediaPreviews.size > 64) {
      const oldest = readyMediaPreviews.keys().next().value;
      readyMediaPreviewBytes -= readyMediaPreviews.get(oldest).bytes;
      readyMediaPreviews.delete(oldest);
    }
  };
  const attachmentPreviewImage = (attachment, variant, onLoad, onUnavailable, videoFallback) => {
    const cacheEpoch = readyMediaPreviewEpoch;
    const previewUrl = attachmentPreviewUrl(attachment, variant);
    const prepared = outboxPreparedFrames.get(previewUrl);
    outboxPreparedFrames.delete(previewUrl);
    const image = prepared || document.createElement('img');
    image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
    if (previewableAttachmentKind(attachment.content_type) === 'video') image.className = 'video-thumbnail';
    const initialUrl = !prepared && variant === 'display' && !cachedMediaPreview(previewUrl) ? attachmentPreviewUrl(attachment, 'thumb') : previewUrl;
    image.dataset.previewQuality = initialUrl !== previewUrl ? 'thumb' : 'display';
    let thumbnailReady = false;
    let readyNotified = false;
    const notifyReady = (loaded) => {
      if (readyNotified) return;
      readyNotified = true;
      onLoad?.(loaded);
    };
    const current = () => cacheEpoch === readyMediaPreviewEpoch && image.isConnected !== false;
    const originalVisible = () => previewUrl !== attachment.url && image.getAttribute('src')
      && new URL(image.getAttribute('src'), location.href).href === new URL(attachment.url, location.href).href;
    const retryPreview = async (operation, attempt, exhausted, url, retryLimit = 3) => {
      if (!current() || originalVisible()) return;
      // Local/provider URLs already are originals; they have no server preview
      // to prepare and must keep the existing immediate unavailable/fallback.
      if (url === attachment.url || String(url).startsWith('blob:')) { exhausted?.(); return; }
      let response;
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const probeDeadline = window.setTimeout(() => controller?.abort(), 2500);
      try {
        // Image error events hide the HTTP status. A bodyless authenticated
        // probe distinguishes temporary preparation from a missing legacy
        // poster, without downloading an original or changing access checks.
        response = await fetch(url, { method: 'HEAD', credentials: 'include', cache: 'no-store', signal: controller?.signal });
      } catch {}
      finally { window.clearTimeout(probeDeadline); }
      if (!current() || originalVisible()) return;
      if (response?.ok) {
        // Preparation may have completed after the initial 503. Retry once
        // immediately; a repeat decoding error still uses the legacy fallback.
        if (!attempt) operation(1);
        else exhausted?.();
        return;
      }
      const transient = !response || response.status >= 500 || [408, 429].includes(response.status);
      if (!transient) { exhausted?.(); return; }
      // The server keeps only eight preparation jobs and asks cold callers to
      // retry after two seconds. Preserve this bound instead of downloading a
      // large original immediately when a nine-photo album fills that queue.
      if (attempt < retryLimit) window.setTimeout(() => {
        if (current() && !originalVisible()) operation(attempt + 1);
      }, 2000 * (attempt + 1));
      else exhausted?.(true);
    };
    const upgradeDisplay = (attempt = 0) => queueAttachmentPreviewUpgrade((release) => {
      if (!current() || originalVisible()) { release(); return; }
      const display = new Image();
      display.decoding = 'async';
      let settled = false;
      let stopObserving = () => {};
      const finish = () => {
        if (settled) return false;
        settled = true;
        window.clearTimeout(deadline);
        stopObserving();
        release();
        return true;
      };
      const failed = () => {
        if (!finish()) return;
        // A removed/stalled detached image must not retain a queue slot or
        // deliver a late frame after a newer request has already succeeded.
        display.dataset.imageLoadToken = '';
        display.removeAttribute('src');
        // The already loaded thumbnail remains on screen throughout recovery.
        void retryPreview(upgradeDisplay, attempt, (temporary) => {
          if (thumbnailReady) { onUnavailable?.(true); return; }
          // A cold queue stays retryable without downloading a full original.
          // Existing figure controls provide the explicit next attempt.
          if (temporary) onUnavailable?.();
          else useOriginal();
        }, previewUrl, thumbnailReady ? 3 : 2);
      };
      const deadline = window.setTimeout(failed, 20000);
      stopObserving = observeAttachmentPreviewConsumer(image, failed);
      display.addEventListener('load', async () => {
        try { await display.decode?.(); } catch {}
        if (!finish() || !current()) return;
        rememberMediaPreview(previewUrl, display, cacheEpoch);
        image.closest?.('.message-media')?.classList.remove('is-preview-retry');
        // A visible animated GIF may already have upgraded to its original.
        if (!originalVisible()) {
          const parent = image.parentElement;
          if (attachment.content_type !== 'image/gif' && parent?.classList.contains('message-media-open') && window.requestAnimationFrame) {
            // Crossfade a fully decoded frame above the existing thumbnail.
            // Keeping that thumbnail intact avoids a blank/progressive repaint
            // while the visible image switches its source on Android WebView.
            display.alt = ''; display.className = image.className; display.classList.add('attachment-preview-upgrade');
            display.dataset.previewQuality = 'display'; display.style.opacity = '0';
            display.style.objectFit = window.getComputedStyle(image).objectFit;
            display.setAttribute('aria-hidden', 'true'); parent.append(display);
            // Reconciliation can hand this decoded frame to a newer row while
            // either callback waits. Its old animation no longer owns it.
            const ownsDisplay = () => display.parentElement === parent && display.classList.contains('attachment-preview-upgrade');
            window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
              if (!ownsDisplay()) return;
              if (!current()) { display.remove(); return; }
              display.style.opacity = '1';
              window.setTimeout(() => {
                if (!ownsDisplay()) return;
                if (!current() || originalVisible()) { display.remove(); return; }
                // Promote the decoded, already painted frame itself. Copying
                // its URL back to the thumbnail starts another image load and
                // can discard the only visible frame on a cache/network miss.
                display.classList.remove('attachment-preview-upgrade');
                display.removeAttribute('aria-hidden');
                image.replaceWith(display);
                // A failed thumbnail never fired its load callback. Promoting
                // the decoded display must still settle the reserved figure.
                notifyReady(display);
                parent.dispatchEvent(new Event('takt-preview-ready'));
              }, window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 220);
            }));
          } else {
            image.dataset.previewQuality = 'display';
            image.src = previewUrl;
          }
        }
      }, { once: true });
      loadImageSource(display, previewUrl, { retries: 0, onError: failed });
    });
    // Retry only the clear frame. Rebuilding the figure would discard the
    // thumbnail already on screen and bring back the empty-frame flash.
    image.retryClearPreview = () => {
      if (current() && thumbnailReady && image.dataset.previewQuality === 'thumb') upgradeDisplay();
    };
    image.addEventListener('load', async () => {
      thumbnailReady = true;
      if (initialUrl !== previewUrl && image.dataset.previewQuality === 'thumb') upgradeDisplay();
      try { await image.decode?.(); } catch {}
      if (!current()) return;
      const timing = performance.getEntriesByName(image.currentSrc || image.src, 'resource').at(-1);
      if (timing) recordUiMetric('media_preview_ms', previewableAttachmentKind(attachment.content_type), timing.duration);
      notifyReady(image);
      if (image.src === previewUrl && image.dataset.previewQuality === 'display') rememberMediaPreview(previewUrl, image, cacheEpoch);
    }, { once: true });
    const useOriginal = () => {
      image.dataset.previewQuality = 'display';
      if (previewableAttachmentKind(attachment.content_type) === 'video') {
        const video = document.createElement('video');
        video.preload = 'metadata'; video.muted = true; video.playsInline = true;
        video.addEventListener('error', () => onUnavailable?.(), { once: true });
        image.replaceWith(video);
        videoFallback?.(video);
        video.src = attachmentPlaybackUrl(attachment);
        prepareVideoThumbnail(video);
      } else loadImageSource(image, attachment.url, { onError: onUnavailable });
    };
    const loadPreview = (url, attempt = 0) => loadImageSource(image, url, { retries: 0, onError: () => {
      if (url !== previewUrl) {
        // Display previews may already be available even when the tiny file
        // failed. Try them immediately, using the same four-request queue.
        upgradeDisplay(); return;
      }
      void retryPreview((next) => loadPreview(url, next), attempt, (temporary) => {
        if (temporary) { onUnavailable?.(); return; }
        if (url === attachment.url && previewableAttachmentKind(attachment.content_type) !== 'video') {
          onUnavailable?.(); return;
        }
        image.dataset.previewQuality = 'display';
        // A missing tiny thumbnail does not imply the display preview is absent.
        // Try that bounded image before downloading a potentially huge original.
        if (url !== previewUrl) loadPreview(previewUrl);
        else useOriginal();
      }, url, 2);
    } });
    if (prepared) {
      // The composer remains visible until this bounded frame is decoded.
      // Use that exact node; reassigning src would restart the first paint.
      thumbnailReady = true;
      notifyReady(image);
    } else loadPreview(initialUrl);
    return image;
  };
  const attachmentPreviewUpgrades = [];
  let activeAttachmentPreviewUpgrades = 0;
  const queueAttachmentPreviewUpgrade = (operation) => {
    attachmentPreviewUpgrades.push(operation);
    const drain = () => {
      while (activeAttachmentPreviewUpgrades < 4 && attachmentPreviewUpgrades.length) {
        const next = attachmentPreviewUpgrades.shift();
        activeAttachmentPreviewUpgrades += 1;
        let released = false;
        next(() => {
          if (released) return;
          released = true;
          activeAttachmentPreviewUpgrades -= 1;
          drain();
        });
      }
    };
    drain();
  };
  const attachmentPreviewConsumers = new Map();
  const attachmentPreviewRemovalObserver = typeof MutationObserver === 'function' ? new MutationObserver(() => {
    // Only the four active upgrades are retained and inspected. Removing an
    // album frees its slots immediately instead of waiting for network timers.
    [...attachmentPreviewConsumers].forEach(([image, cancel]) => {
      if (!image.isConnected) cancel();
    });
  }) : null;
  const observeAttachmentPreviewConsumer = (image, cancel) => {
    if (!attachmentPreviewRemovalObserver) return () => {};
    if (!attachmentPreviewConsumers.size) attachmentPreviewRemovalObserver.observe(document.body, { childList: true, subtree: true });
    attachmentPreviewConsumers.set(image, cancel);
    return () => {
      if (attachmentPreviewConsumers.get(image) === cancel) attachmentPreviewConsumers.delete(image);
      if (!attachmentPreviewConsumers.size) attachmentPreviewRemovalObserver.disconnect();
    };
  };
  const prepareVideoThumbnail = (video) => {
    const source = video.src;
    video.style.opacity = '0';
    video.preload = 'metadata';
    const host = () => video.closest('figure, .compact-media-preview');
    const reveal = (url) => {
      const image = document.createElement('img');
      image.alt = ''; image.src = url; image.className = 'video-thumbnail';
      const commit = () => {
        host()?.classList.remove('is-loading', 'is-unavailable');
        video.replaceWith(image);
        video.pause(); video.removeAttribute('src'); video.load();
      };
      if (image.decode) void image.decode().then(commit, commit);
      else if (image.addEventListener) image.addEventListener('load', commit, { once: true });
      else commit();
    };
    if (videoThumbnailCache.has(source)) {
      window.queueMicrotask(() => reveal(videoThumbnailCache.get(source)));
      return;
    }
    let captured = false;
    const capture = () => {
      if (captured || video.seeking || video.readyState < 2 || !video.videoWidth) return;
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      try {
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL('image/jpeg', .85);
        captured = true;
        videoThumbnailCache.set(source, url);
        if (videoThumbnailCache.size > 48) videoThumbnailCache.delete(videoThumbnailCache.keys().next().value);
        reveal(url);
      } catch { host()?.classList.add('is-unavailable'); }
    };
    video.addEventListener('loadedmetadata', () => {
      try {
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        video.currentTime = Math.min(1, Math.max(.12, duration * .04 || .12));
      } catch {}
    }, { once: true });
    video.addEventListener('seeked', capture, { once: true });
    video.addEventListener('loadeddata', capture, { once: true });
    video.addEventListener('canplay', capture, { once: true });
    video.addEventListener('error', () => host()?.classList.add('is-unavailable'), { once: true });
  };

  const compactMediaPreview = (source, className = 'compact-media-preview') => {
    const attachment = source?.attachment || source?.attachments?.[0] || null;
    const media = source?.media || null;
    const previewKind = attachment ? previewableAttachmentKind(attachment.content_type) : (media ? 'image' : '');
    const previewUrl = attachment ? attachmentPreviewUrl(attachment, 'thumb') : media?.preview_url || media?.url || '';
    if (!attachment && !media) return null;
    const preview = make('span', `compact-media-preview ${className} is-${previewKind || 'file'}`);
    preview.setAttribute('aria-hidden', 'true');
    if (attachment?.spoiler) {
      preview.classList.add('is-spoiler-preview');
      preview.textContent = '✦';
    } else if (attachment && previewKind && previewUrl) {
      preview.append(attachmentPreviewImage(attachment, 'thumb'));
      if (previewKind === 'video') preview.append(make('i', 'compact-media-play'));
    } else if (previewKind === 'image' && previewUrl) {
      const image = document.createElement('img');
      image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
      loadImageSource(image, previewUrl);
      preview.append(image);
    } else if (previewKind === 'video' && previewUrl) {
      const video = document.createElement('video');
      video.src = previewUrl; video.muted = true; video.playsInline = true; video.preload = 'metadata';
      video.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          try { video.currentTime = Math.min(.08, Math.max(.001, video.duration / 1000)); } catch {}
        }
      }, { once: true });
      preview.append(video, make('i', 'compact-media-play'));
      prepareVideoThumbnail(video);
    } else {
      preview.innerHTML = iconMarkup(attachment?.kind === 'voice' || String(attachment?.content_type || '').startsWith('audio/') ? 'mic' : 'file');
    }
    return preview;
  };
  const attachmentPreviewLabel = (attachment, count = 1) => {
    if (count > 1) return `${tr('Медиа', 'Media')} · ${count}`;
    if (!attachment) return tr('Вложение', 'Attachment');
    const kind = previewableAttachmentKind(attachment.content_type);
    if (kind === 'image') return tr('Фото', 'Photo');
    if (kind === 'video') return tr('Видео', 'Video');
    if (attachment.kind === 'voice') return tr('Голосовое сообщение', 'Voice message');
    if (String(attachment.content_type || '').startsWith('audio/')) return tr('Аудио', 'Audio');
    return tr('Файл', 'File');
  };
  const compactMessagePreviewText = (message) => {
    let body = String(message?.body || '');
    if (globalThis.TaktTextFormatting) body = globalThis.TaktTextFormatting.plain(globalThis.TaktTextFormatting.parse(body), {hideSpoilers: true, hiddenLabel: tr('Скрытый текст', 'Hidden text')});
    const attachments = message?.attachments || (message?.attachment ? [message.attachment] : []);
    const attachment = message?.attachment || attachments[0] || null;
    const attachmentCount = Number(message?.attachment_count || attachments.length || (attachment ? 1 : 0));
    const generatedAttachmentText = attachment && (
      body === attachment.name || (attachment.name?.length > 240 && body === attachment.name.slice(0, 240))
      || /^Медиа · \d+$/.test(body) || /^Media · \d+$/.test(body)
    );
    if (attachment && (!body || generatedAttachmentText)) return attachmentPreviewLabel(attachment, attachmentCount || 1);
    if (message?.media && (!body || body === 'GIF' || body === 'Стикер')) return body || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF');
    if (!body && message?.reply) return `${tr('Ответ', 'Reply')}: ${compactMessagePreviewText({...message.reply, body: message.reply.quote || message.reply.body})}`;
    if (!body && message?.reply_to_id) return tr('Ответ на сообщение', 'Reply to a message');
    return body || (message?.id ? tr('Сообщение', 'Message') : tr('Вложение', 'Attachment'));
  };

  const quoteNeedsExpansion = (text) => String(text || '').length > 100 || /\r|\n/.test(String(text || ''));

  // Only summaries use this plain-text label. Message bodies and full quotes
  // retain the original tokens so the pack renderer can display the artwork.
  const messageSummaryText = (message) => {
    const text = compactMessagePreviewText(message);
    const token = /:hots_[a-z0-9_-]+:/g;
    if (!token.test(text)) return text;
    if (!text.replace(token, '').trim()) return tr('Эмодзи', 'Emoji');
    return text.replace(token, tr('Эмодзи', 'Emoji'));
  };

  const isGeneratedAlbumBody = (message, body) => {
    const attachmentCount = Number(message?.attachments?.length || 0);
    if (attachmentCount < 2) return false;
    const normalized = String(body || '').trim();
    return /^(?:Медиа|Media)(?: · \d+)?$/.test(normalized);
  };
  const chatCardMediaPreview = (chat, emptyText) => {
    const senderPrefix = !(chat.last_message || chat.last_message_id)
      ? ''
      : chat.last_sender_id === serverState.current_user.id ? `${tr('Вы', 'You')}: `
        : chat.kind === 'group' && chat.last_sender ? `${chat.last_sender}: ` : '';
    const rawPreview = chat.last_message || '';
    const previewText = rawPreview || chat.last_attachment || chat.last_media || chat.last_message_id
      ? messageSummaryText({ body: rawPreview, attachment: chat.last_attachment,
        id: chat.last_message_id, reply: chat.last_reply, reply_to_id: chat.last_reply_to_id,
        attachment_count: Number(chat.last_attachment_count || 1), media: chat.last_media }) : '';
    const hasMedia = Boolean(chat.last_attachment || chat.last_media);
    const preview = make('span', `chat-card-preview${hasMedia ? ' has-media-preview' : ''}`);
    const mediaThumb = compactMediaPreview(hasMedia ? { attachment: chat.last_attachment, media: chat.last_media } : null, 'chat-card-media-thumb');
    if (mediaThumb) preview.append(mediaThumb);
    const copy = make('span', 'chat-card-preview-copy');
    const formatting = globalThis.TaktTextFormatting;
    const plainBody = formatting?.plain(formatting.parse(rawPreview), {hideSpoilers: true, hiddenLabel: tr('Скрытый текст', 'Hidden text')});
    if (rawPreview && formatting && previewText === plainBody?.replace(/:hots_[a-z0-9_-]+:/g, tr('Эмодзи', 'Emoji'))) {
      copy.append(document.createTextNode(senderPrefix));
      formatting.render(copy, rawPreview, (node, text) => node.append(document.createTextNode(text.replace(/:hots_[a-z0-9_-]+:/g, tr('Эмодзи', 'Emoji')))),
        {summary: true, hiddenLabel: tr('Скрытый текст', 'Hidden text')});
    } else copy.textContent = previewText ? `${senderPrefix}${previewText}` : emptyText;
    preview.append(copy);
    return preview;
  };
  const avatarInitials = (value) => {
    const name = String(value || '?').trim();
    if (!name) return '?';
    if (!/\s/.test(name) && name.length <= 2) return name.toUpperCase();
    return name.split(/\s+/).slice(0, 2).map((word) => word[0] || '').join('').toUpperCase() || '?';
  };
  const decodedAvatarCopies = new WeakMap();
  const setAvatar = (node, value, fallback = '?', expectedUserId = 0) => {
    if (!node) return node;
    const safeFallback = avatarInitials(fallback);
    const avatarValue = isAvatarImage(value) ? String(value) : String(value || safeFallback);
    const imageValue = isAvatarImage(avatarValue);
    const sourceUserId = avatarUserId(avatarValue);
    const ownerUserId = Number(expectedUserId) || 0;
    if (ownerUserId) node.dataset.avatarExpectedUserId = String(ownerUserId);
    else delete node.dataset.avatarExpectedUserId;
    if (sourceUserId) node.dataset.avatarUserId = String(sourceUserId);
    else delete node.dataset.avatarUserId;
    if (node.dataset.avatarValue === avatarValue && (!ownerUserId || !sourceUserId || ownerUserId === sourceUserId)) return node;
    node.dataset.avatarValue = avatarValue;
    delete node.dataset.avatarRetryValue;
    const token = crypto.randomUUID();
    node.dataset.avatarLoadToken = token;
    const currentDot = () => [...node.children].find((child) => child.classList.contains('online-dot')) || null;
    const commitFallback = () => {
      if (node.dataset.avatarLoadToken !== token) return;
      const dot = currentDot();
      node.classList.remove('has-avatar-image');
      node.replaceChildren(document.createTextNode(imageValue ? safeFallback : avatarValue));
      if (dot) node.append(dot);
    };
    if (!imageValue) {
      node.dataset.avatarState = 'fallback';
      commitFallback();
      return node;
    }
    if (ownerUserId && sourceUserId && ownerUserId !== sourceUserId) {
      node.dataset.avatarState = 'mismatch';
      commitFallback();
      return node;
    }
    // A displayed image may outlive its revoked blob URL. Copy its decoded
    // pixels, never its src; cache by image identity so revisions stay isolated.
    let reusableAvatar = '';
    if (node.classList.contains('reaction-face')) {
      const warm = [...app.querySelectorAll('[data-avatar-state="visible"]')].find(candidate =>
        candidate !== node && candidate.dataset.avatarValue === avatarValue
        && (!ownerUserId || Number(candidate.dataset.avatarExpectedUserId || candidate.dataset.avatarUserId) === ownerUserId)
        && candidate.querySelector('img')?.complete && candidate.querySelector('img')?.naturalWidth > 0);
      const decoded = warm?.querySelector('img');
      if (decoded) {
        try {
          reusableAvatar = decodedAvatarCopies.get(decoded) || '';
          if (!reusableAvatar) {
            const canvas = document.createElement('canvas');
            canvas.width = decoded.naturalWidth; canvas.height = decoded.naturalHeight;
            canvas.getContext('2d').drawImage(decoded, 0, 0);
            reusableAvatar = canvas.toDataURL('image/png');
            decodedAvatarCopies.set(decoded, reusableAvatar);
          }
        } catch { /* Tainted or unavailable pixels use the authenticated loader. */ }
      }
    }
    node.dataset.avatarState = 'loading';
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.addEventListener('load', () => {
      if (node.dataset.avatarLoadToken !== token) return;
      const dot = currentDot();
      if (reusableAvatar && image.src === reusableAvatar) decodedAvatarCopies.set(image, reusableAvatar);
      node.classList.add('has-avatar-image');
      node.dataset.avatarState = 'visible';
      node.replaceChildren(image);
      if (dot) node.append(dot);
    }, { once: true });
    const loadOriginalAvatar = () => loadImageSource(image, avatarValue, { protectedBlob: true, onError: () => {
      if (node.dataset.avatarLoadToken !== token) return;
      delete node.dataset.avatarValue;
      node.dataset.avatarRetryValue = avatarValue;
      node.classList.remove('has-avatar-image');
      node.dataset.avatarState = 'error';
      commitFallback();
    } });
    if (reusableAvatar) {
      image.addEventListener('error', () => {
        if (node.dataset.avatarLoadToken === token) loadOriginalAvatar();
      }, { once: true });
      image.src = reusableAvatar;
    } else loadOriginalAvatar();
    if (!node.childNodes.length) commitFallback();
    return node;
  };
  let lastImageRecoveryAt = -Infinity;
  const retryVisibleImages = () => {
    if (document.hidden || !canReachServer() || Date.now() - lastImageRecoveryAt < 1000) return;
    lastImageRecoveryAt = Date.now();
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
        && rect.top < window.innerHeight && rect.left < window.innerWidth;
    };
    // Do not wait for state/history to change: unchanged rows are deliberately
    // retained during sync, including images which failed while offline.
    app.querySelectorAll('[data-avatar-retry-value]').forEach((node) => {
      if (visible(node)) setAvatar(node, node.dataset.avatarRetryValue, node.textContent, node.dataset.avatarExpectedUserId);
    });
    app.querySelectorAll('.message-media.is-unavailable .media-load-retry, .message-media.is-preview-retry .media-load-retry').forEach((button) => {
      if (visible(button) && !button.closest('.is-spoiler')) button.click();
    });
    app.querySelectorAll('.youtube-preview-media.is-unavailable').forEach((media) => {
      if (visible(media)) loadYoutubePreview(media);
    });
  };
  const makeAvatar = (className, value, fallback = '?') => setAvatar(make('div', className), value, fallback);

  const captureListAvatars = (cardSelector) => {
    const retained = new Map();
    list.querySelectorAll(cardSelector).forEach((card) => {
      const avatar = [...card.children].find((child) => child.classList.contains('avatar'));
      if (!avatar || !card.dataset.chatId) return;
      const key = String(card.dataset.chatId);
      const avatars = retained.get(key) || [];
      avatars.push(avatar);
      retained.set(key, avatars);
    });
    return retained;
  };

  const reuseListAvatar = (retained, chatId, className, value, fallback = '?', expectedUserId = 0) => {
    const avatars = retained.get(String(chatId));
    const avatar = avatars?.shift() || make('div');
    avatar.querySelector('.online-dot')?.remove();
    avatar.className = className;
    return setAvatar(avatar, value, fallback, expectedUserId);
  };

  const iconMarkup = (name) => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

  const motionValue = (name, fallback) => {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (!value) return fallback;
    if (value.endsWith('ms')) return Number.parseFloat(value) || fallback;
    if (value.endsWith('s')) return (Number.parseFloat(value) || 0) * 1000 || fallback;
    return fallback;
  };

  const easingValue = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

  const playMotion = (element, keyframes, options = {}) => {
    if (!element || document.hidden || app.classList.contains('is-initializing') || motionPreference.matches || typeof element.animate !== 'function') return null;
    activeAnimations.get(element)?.cancel();
    const animation = element.animate(keyframes, {
      duration: options.duration ?? motionValue('--motion-short', 160),
      easing: options.easing ?? easingValue('--ease-soft', 'cubic-bezier(.22, .8, .24, 1)'),
      ...options,
    });
    activeAnimations.set(element, animation);
    const clear = () => { if (activeAnimations.get(element) === animation) activeAnimations.delete(element); };
    animation.addEventListener('finish', clear, { once: true });
    animation.addEventListener('cancel', clear, { once: true });
    return animation;
  };

  const animateCollection = (element = list) => {
    if (motionPreference.matches || document.hidden || app.classList.contains('is-initializing')) return;
    // Animate only the visible first few cards, and only at explicit navigation
    // call sites. Background updates and long lists keep their settled geometry.
    const bounds = element.getBoundingClientRect();
    const cards = [];
    for (let index = 0; index < Math.min(element.children.length, 12); index++) {
      const card = element.children[index];
      const rect = card.getBoundingClientRect();
      if (rect.top >= bounds.bottom) break;
      if (rect.bottom > bounds.top && rect.height > 0) cards.push(card);
      if (cards.length === 6) break;
    }
    const timing = { duration: motionValue('--motion-reveal', 240), easing: easingValue('--ease-soft', 'cubic-bezier(.22, .8, .24, 1)') };
    cards.forEach((card, index) => playMotion(card, [
      { opacity: .35, transform: 'translateY(7px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { ...timing, delay: index * 22, fill: 'backwards' }));
  };

  const animateConversation = () => {
    // Mobile already moves the entire panel and preserves interactive back swipes.
    if (mobileLayoutPreference.matches) return;
    playMotion(messageArea, [
      { opacity: .55, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: motionValue('--motion-surface', 300) });
    playMotion(app.querySelector('.chat-profile-trigger'), [
      { opacity: .5, transform: 'translateY(3px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: motionValue('--motion-reveal', 240) });
  };

  const animateConversationClose = (_chatId, swipeOffset = 0) => {
    if (!mobileLayoutPreference.matches || motionPreference.matches || document.hidden) return null;
    const panel = chatPanel.getBoundingClientRect();
    if (!panel.width || !panel.height) return null;
    const startX = Math.max(0, Math.min(Number(swipeOffset) || 0, panel.width));
    const endX = panel.width + 16;
    const progress = startX / panel.width;
    const baseDuration = motionValue('--motion-surface', 300);
    const duration = Math.max(110, Math.round(baseDuration * Math.max(.35, 1 - progress)));
    return playMotion(chatPanel, [
      { transform: `translate3d(${startX}px, 0, 0)`, opacity: 1 },
      { transform: `translate3d(${endX}px, 0, 0)`, opacity: 1 },
    ], { duration, easing: easingValue('--ease-panel-exit', 'cubic-bezier(.32, 0, .2, 1)'), fill: 'both' });
  };

  const animateMessage = (row, incoming = false, timing = {}) => playMotion(row, [
    { opacity: 0, transform: `translateY(8px) translateX(${incoming ? '-3px' : '3px'}) scale(.985)` },
    { opacity: 1, transform: 'translateY(0) translateX(0) scale(1)' },
  ], { ...timing, duration: timing.duration ?? motionValue('--motion-reveal', 240) });

  const animateMessages = (rows) => {
    if (!rows.length || motionPreference.matches || document.hidden || app.classList.contains('is-initializing')) return;
    const bounds = messageArea.getBoundingClientRect();
    // A history response can add an entire window of rows. Read all geometry
    // before starting effects, and animate only messages the user can see.
    const visibleRows = rows.filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    const timing = { duration: motionValue('--motion-reveal', 240), easing: easingValue('--ease-soft', 'cubic-bezier(.22, .8, .24, 1)') };
    visibleRows.forEach((row) => animateMessage(row, row.classList.contains('incoming'), timing));
  };

  const readConversationViewport = (userId) => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(conversationViewportStorageKey) || 'null');
      if (!saved || saved.version !== 1 || Number(saved.userId) !== Number(userId) || !Number(saved.chatId)) return null;
      return {
        version: 1,
        userId: Number(saved.userId),
        chatId: Number(saved.chatId),
        // Ignore reading anchors written by older releases as well.
        atEnd: true,
        messageId: '',
        offset: 0,
      };
    } catch { return null; }
  };

  const writeConversationViewport = (viewport) => {
    if (!viewport?.userId || !viewport?.chatId) return;
    try { sessionStorage.setItem(conversationViewportStorageKey, JSON.stringify({ version: 1, ...viewport })); } catch {}
  };

  const captureConversationViewport = () => {
    const userId = Number(serverState?.current_user?.id);
    const chatId = Number(activeChatId);
    if (!userId || !chatId || Number(renderedChatId) !== chatId || !messageArea.querySelector('.message-row')) return null;
    // In-session chat switching keeps its own DOM/scroll cache. A full reload
    // always opens this chat at the end, even if the user was reading history.
    const viewport = { userId, chatId, atEnd: true, messageId: '', offset: 0 };
    writeConversationViewport(viewport);
    return viewport;
  };

  const scheduleConversationViewportCapture = () => {
    window.cancelAnimationFrame(conversationViewportFrame);
    conversationViewportFrame = window.requestAnimationFrame(captureConversationViewport);
  };

  const syncConversationJumpBottom = () => {
    if (!conversationJumpBottom) return;
    const chatId = Number(activeChatId);
    const distance = Math.max(0, messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight);
    const focusedHistory = Boolean(chatId && conversationCache.get(chatId)?.focus_message_id);
    const visible = Boolean(chatId && Number(renderedChatId) === chatId && messageArea.querySelector('.message-row')
      && (focusedHistory || distance > 72));
    conversationJumpBottom.toggleAttribute('hidden', !visible);
  };

  let conversationHasLeftEnd = false;
  const scrollConversationToEnd = (smooth = false) => {
    const chatId = Number(activeChatId);
    conversationFollowsEnd = true;
    conversationHasLeftEnd = false;
    conversationJumpBottom?.setAttribute('hidden', '');
    const distance = Math.max(0, messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight);
    // Native smooth scrolling over hundreds of messages can take tens of
    // seconds. Keep nearby motion pleasant and make a distant jump immediate.
    const useSmoothScroll = smooth && !motionPreference.matches && distance <= messageArea.clientHeight * 2.5;
    window.cancelAnimationFrame(conversationEndFrame);
    if (useSmoothScroll) {
      messageArea.scrollTo({ top: messageArea.scrollHeight, behavior: 'smooth' });
      scheduleConversationViewportCapture();
      return;
    }
    const applyEndPosition = () => {
      if (!conversationFollowsEnd || Number(activeChatId) !== chatId || Number(renderedChatId) !== chatId) return;
      messageArea.scrollTop = messageArea.scrollHeight;
    };
    applyEndPosition();
    // A virtualized jump can replace its estimated spacer with measured rows,
    // increasing scrollHeight after the first frame. Follow that short layout
    // convergence so the user reaches the real last message, not the old max.
    let settlingFrames = 6;
    const settleEndPosition = () => {
      applyEndPosition();
      settlingFrames -= 1;
      if (settlingFrames > 0 && conversationFollowsEnd
          && Number(activeChatId) === chatId && Number(renderedChatId) === chatId) {
        conversationEndFrame = window.requestAnimationFrame(settleEndPosition);
      } else {
        conversationEndFrame = 0;
        scheduleConversationViewportCapture();
      }
    };
    conversationEndFrame = window.requestAnimationFrame(settleEndPosition);
  };

  const releaseConversationEnd = () => {
    conversationFollowsEnd = false;
    // Input arrives before the browser applies its default scroll. A queued
    // event from the old bottom position must not cancel that reading intent.
    conversationHasLeftEnd = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight > 2;
    pendingConversationViewport = null;
    window.cancelAnimationFrame(conversationEndFrame);
  };

  const stabilizeConversationEnd = () => {
    if (conversationFollowsEnd && !loadingEarlierMessages && Number(activeChatId) === Number(renderedChatId)) {
      scrollConversationToEnd(false);
    }
    syncConversationJumpBottom();
  };

  // scrollHeight also changes when media/fonts finish loading, not just when
  // the viewport resizes. Observe the rendered rows as well as the scrollport.
  const conversationResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(stabilizeConversationEnd) : null;
  const observeConversationGeometry = () => {
    conversationResizeObserver?.disconnect();
    conversationResizeObserver?.observe(messageArea);
    for (const row of messageArea.children) conversationResizeObserver?.observe(row);
  };

  const restoreStoredConversationViewport = (chatId) => {
    const viewport = pendingConversationViewport;
    if (!viewport || Number(viewport.chatId) !== Number(chatId)) return false;
    pendingConversationViewport = null;
    scrollConversationToEnd(false);
    return true;
  };

  const showPopover = (popover) => {
    popover.getAnimations().forEach((animation) => animation.cancel());
    delete popover.dataset.closing;
    popover.hidden = false;
  };

  const hidePopover = (popover) => {
    if (!popover || popover.hidden) return;
    if (motionPreference.matches || typeof popover.animate !== 'function') { popover.hidden = true; return; }
    popover.getAnimations().forEach((animation) => animation.cancel());
    popover.dataset.closing = 'true';
    const animation = popover.animate([
      { opacity: 1, transform: 'translateY(0) scale(1)' },
      { opacity: 0, transform: 'translateY(3px) scale(.985)' },
    ], { duration: motionValue('--motion-fast', 140), easing: 'cubic-bezier(.4, 0, 1, 1)' });
    animation.addEventListener('finish', () => {
      if (popover.dataset.closing === 'true') popover.hidden = true;
      delete popover.dataset.closing;
      animation.cancel();
    }, { once: true });
  };

  const togglePopover = (popover) => {
    if (popover.hidden || popover.dataset.closing === 'true') showPopover(popover); else hidePopover(popover);
  };

  const composerDraftAttachments = (chatId = activeChatId) => composerAttachmentDrafts.get(Number(chatId)) || [];

  const messageTextLength = (value) => Array.from(String(value || '')).length;

  const syncComposerCharacterCount = () => {
    const count = messageTextLength(messageInput.value);
    const visible = count >= messageTextLimit - 400;
    composerCharacterCount.hidden = !visible;
    composerCharacterCount.textContent = visible ? `${count}/${messageTextLimit}` : '';
    composerCharacterCount.classList.toggle('is-over-limit', count > messageTextLimit);
    composerRow.classList.toggle('has-character-count', visible);
    messageInput.setAttribute('aria-invalid', String(count > messageTextLimit));
    return count;
  };

  const syncComposerState = () => {
    const hasContent = Boolean(messageInput.value.trim() || replyTarget?.id) || composerDraftAttachments().length > 0;
    const textTooLong = syncComposerCharacterCount() > messageTextLimit;
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    const contactBlocked = Boolean(chat?.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me));
    const readOnly = Boolean(chat?.read_only || chat?.feed_key);
    app.querySelector('.composer')?.classList?.toggle('is-read-only', readOnly);
    const feedNotice = app.querySelector('[data-feed-notice]');
    if (feedNotice) {
      feedNotice.hidden = !readOnly;
      feedNotice.textContent = chat?.peer_deleted ? tr('Собеседник удалил аккаунт. История переписки сохранена.', 'This account was deleted. Your conversation history is preserved.')
        : tr('В этой ленте публикуются только автоматические подборки.', 'Only automated posts appear in this feed.');
    }
    composerRow.classList.toggle('has-content', hasContent);
    composerRow.classList.toggle('is-blocked', contactBlocked);
    const preparing = composerSendLocks.has(composerKey(activeChatId));
    const pending = localComposerDrafts.get(`${serverState?.current_user?.id}:${Number(activeChatId)}`)?.pendingItems;
    // Keep the focused Android composer mounted during an in-flight send.
    // Disabling a textarea dismisses the keyboard and makes the mobile chat
    // briefly appear to close while the visual viewport is being resized.
    messageInput.disabled = contactBlocked || readOnly || !cachedStartupLocalReady;
    composerSpelling?.sync();
    messageInput.placeholder = contactBlocked
      ? tr('Переписка недоступна из-за блокировки', 'Messaging is unavailable because of a block')
      : tr('Напишите сообщение...', 'Write a message...');
    sendButton.disabled = !hasContent || textTooLong || messageInput.disabled || preparing || Boolean(pending);
    sendButton.setAttribute('aria-disabled', String(sendButton.disabled));
    sendButton.setAttribute('aria-busy', String(preparing));
    app.querySelector('.attach-button')?.toggleAttribute('disabled', messageInput.disabled || preparing || Boolean(pending));
    app.querySelector('.emoji-button')?.toggleAttribute('disabled', messageInput.disabled);
  };

  const focusComposer = ({ force = false, immediate = false } = {}) => {
    const apply = () => {
      if (!activeChatId || document.hidden || messageInput.disabled || !app.classList.contains('chat-open')) return;
      if (document.querySelector('dialog[open]')) return;
      const active = document.activeElement;
      const editingElsewhere = active && active !== document.body && active !== messageInput
        && active.matches?.('input, textarea, select, [contenteditable="true"]');
      if (!force && editingElsewhere) return;
      messageInput.focus({ preventScroll: true });
    };
    if (immediate) apply();
    else {
      window.requestAnimationFrame(apply);
      window.setTimeout(apply, 80);
    }
  };

  const dismissMobileKeyboard = () => {
    if (!mobileLayoutPreference.matches) return;
    const active = document.activeElement;
    if (active?.matches?.('input, textarea, select, [contenteditable="true"]')) active.blur();
    messageInput.blur();
  };

  // A touch on the send control must not move focus away from the composer.
  // Otherwise Android closes its IME, resizes the WebView, then reopens the IME
  // when sendMessage focuses the composer again after the async transfer.
  sendButton.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' && mobileLayoutPreference.matches
        && document.activeElement === messageInput) event.preventDefault();
  });

  const syncTabNotification = () => {
    const unread = (serverState?.chats || []).reduce((total, chat) => total
      + ((chat.notification_mode || (chat.feed_key ? 'muted' : 'all')) === 'muted' ? 0 : Number(chat.unread_count || 0)), 0);
    const base = 'Такт';
    document.title = unread
      ? `(${unread > 99 ? '99+' : unread}) ${latestTabSender ? `${latestTabSender} · ` : ''}${tr('новое сообщение', 'new message')} — Такт`
      : base;
    if (!unread) latestTabSender = '';
  };

  const waitForClientOperation = (operation, timeoutMs = 12000, cancel = () => {}) => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const error = new Error(tr('Загрузка не завершилась вовремя. Нажмите «Повторить».', 'Loading timed out. Please retry.'));
      error.code = 'CLIENT_TIMEOUT';
      reject(error);
      cancel();
    }, timeoutMs);
    Promise.resolve(operation).then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
  const clientDatabases = new Set();
  const openClientDatabase = (name, upgrade) => new Promise((resolve, reject) => {
    let finished = false;
    const request = indexedDB.open(name, 1);
    const timer = window.setTimeout(() => finish(new Error('Local storage did not respond')), 8000);
    const finish = (error, database) => {
      if (finished) { database?.close(); return; }
      finished = true;
      window.clearTimeout(timer);
      if (error) reject(error);
      else {
        clientDatabases.add(database);
        database.addEventListener('versionchange', () => { database.close(); clientDatabases.delete(database); });
        resolve(database);
      }
    };
    request.addEventListener('upgradeneeded', () => {
      if (finished) { request.transaction.abort(); return; }
      upgrade(request.result);
    });
    request.addEventListener('success', () => finish(null, request.result));
    request.addEventListener('error', () => finish(request.error));
    request.addEventListener('blocked', () => finish(new Error('Local storage is busy. Please retry.')));
  });
  let startupDatabasePromise = null;
  const openStartupDatabase = () => {
    startupDatabasePromise ||= openClientDatabase('takt-startup', (db) => db.createObjectStore('accounts'))
      .catch((error) => { startupDatabasePromise = null; throw error; });
    return startupDatabasePromise;
  };
  const startupCache = window.TaktStartupCache?.create({
    storage: { getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value), removeItem: (key) => localStorage.removeItem(key) },
    read: async (userId) => waitForClientOperation(indexedRequest((await openStartupDatabase()).transaction('accounts').objectStore('accounts').get(userId))),
    write: async (userId, snapshot) => {
      const database = await openStartupDatabase();
      const transaction = database.transaction('accounts', 'readwrite');
      await waitForClientOperation(new Promise((resolve, reject) => {
        transaction.objectStore('accounts').put(snapshot, userId);
        transaction.addEventListener('complete', resolve, { once: true });
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true });
        transaction.addEventListener('error', () => reject(transaction.error), { once: true });
      }), 12000, () => { try { transaction.abort(); } catch {} });
    },
  });
  const startupJsonRequests = new Set();
  let startupJsonGeneration = 0;
  const cancelStartupJson = () => {
    ++startupJsonGeneration;
    startupJsonRequests.forEach((controller) => controller.abort());
    startupJsonRequests.clear();
  };
  const requestStartupJson = async (url) => {
    const generation = startupJsonGeneration;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (generation !== startupJsonGeneration) throw new DOMException('Synchronization superseded', 'AbortError');
      const controller = new AbortController();
      startupJsonRequests.add(controller);
      let rejectCancelled;
      const cancelled = new Promise((resolve, reject) => { rejectCancelled = reject; });
      const onAbort = () => rejectCancelled(new DOMException('Synchronization superseded', 'AbortError'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The native transport allows up to 15 seconds just to establish a
        // connection. Keep enough room for TLS and the JSON body on weak links.
        const result = await waitForClientOperation(Promise.race([
          requestJson(url, { signal: controller.signal, cache: 'no-store' }), cancelled,
        ]), 20000, () => controller.abort());
        if (controller.signal.aborted || generation !== startupJsonGeneration) throw new DOMException('Synchronization superseded', 'AbortError');
        return result;
      } catch (error) {
        lastError = error;
        const retryable = error?.name !== 'AbortError' && error?.code !== 'CLIENT_TIMEOUT' && generation === startupJsonGeneration
          && (!error?.status || [408, 425, 429].includes(error.status) || error.status >= 500);
        // One bounded retry is worthwhile even when the platform's offline
        // flag is stale; the actual request is the source of truth.
        if (attempt || !retryable) throw error;
        await Promise.race([wait(250 + Math.round(Math.random() * 200)), cancelled]);
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
        startupJsonRequests.delete(controller);
      }
    }
    throw lastError;
  };

  const prepareDeviceKey = async () => {
    // Packaged clients keep their cryptographic identity in the native vault.
    // Avoid asking macOS WebKit to unlock its unrelated IndexedDB master key.
    if (document.documentElement.dataset.appShell === 'native') return;
    if (!crypto.subtle || !window.indexedDB) return;
    try {
      const database = await openClientDatabase('takt-security', (db) => db.createObjectStore('keys'));
      let keyPair = await new Promise((resolve, reject) => {
        const request = database.transaction('keys').objectStore('keys').get('device-identity');
        request.addEventListener('success', () => resolve(request.result || null));
        request.addEventListener('error', () => reject(request.error));
      });
      if (!keyPair) {
        keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
        await new Promise((resolve, reject) => {
          const transaction = database.transaction('keys', 'readwrite');
          transaction.objectStore('keys').put(keyPair, 'device-identity');
          transaction.addEventListener('complete', resolve);
          transaction.addEventListener('error', () => reject(transaction.error));
        });
      }
      const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
      devicePublicKey = JSON.stringify(publicJwk);
      database.close();
    } catch { devicePublicKey = ''; }
  };

  const hideToast = () => {
    window.clearTimeout(toastTimer);
    activeAnimations.get(toast)?.cancel();
    toast.classList.remove('is-visible');
    toastTimer = window.setTimeout(() => {
      if (!toast.classList.contains('is-visible') && toast.hasAttribute('popover') && toast.matches(':popover-open')) toast.hidePopover?.();
    }, motionPreference.matches ? 0 : motionValue('--motion-ui', 200));
  };
  const scheduleToastDismiss = () => {
    if (!toast.classList.contains('is-visible')) return;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(hideToast, Number(toast.dataset.duration) || 3200);
  };
  const showToast = (text, { tone = 'info' } = {}) => {
    window.clearTimeout(toastTimer);
    toast.querySelector('[data-toast-copy]').textContent = String(text);
    toast.querySelector('[data-toast-icon]').innerHTML = iconMarkup(tone === 'success' ? 'check' : 'bell');
    toast.querySelector('[data-toast-dismiss]').setAttribute('aria-label', tr('Закрыть уведомление', 'Dismiss notification'));
    toast.dataset.tone = tone;
    toast.dataset.duration = String(Math.min(8000, Math.max(3200, String(text).length * 38)));
    const host = topAppDialog() || app;
    if (toast.parentElement !== host) host.append(toast);
    const dialogToast = host !== app;
    toast.classList.toggle('is-dialog-toast', dialogToast);
    if (dialogToast) {
      if (toast.hasAttribute('popover') && toast.matches(':popover-open')) toast.hidePopover?.();
      // Safari/WKWebView can stretch a popover nested in a modal dialog to the
      // dialog's full box. The dialog is already top-layer and owns this card.
      toast.removeAttribute('popover');
    } else {
      toast.setAttribute('popover', 'manual');
    }
    if (!dialogToast && typeof toast.showPopover === 'function') {
      if (!toast.matches(':popover-open')) toast.showPopover();
    }
    toast.classList.add('is-visible');
    playMotion(toast, [{ opacity: 0, transform: 'translateY(-8px) scale(.97)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { duration: motionValue('--motion-reveal', 240) });
    scheduleToastDismiss();
  };
  toast.querySelector('[data-toast-dismiss]').addEventListener('click', hideToast);
  toast.addEventListener('pointerenter', () => window.clearTimeout(toastTimer));
  toast.addEventListener('pointerleave', scheduleToastDismiss);
  toast.addEventListener('focusin', () => window.clearTimeout(toastTimer));
  toast.addEventListener('focusout', scheduleToastDismiss);

  const syncSoundControl = () => {
    if (soundsLabel) soundsLabel.textContent = soundsEnabled ? tr('Вкл', 'On') : tr('Выкл', 'Off');
  };

  const unlockSounds = () => {
    audioUnlocked = true;
    if (!soundsEnabled) return;
    try {
      audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audioContext.state === 'suspended') void audioContext.resume();
    } catch { audioContext = null; }
  };

  const soundOutput = () => {
    if (!audioContext) return null;
    if (audioMaster?.context === audioContext) return audioMaster.node;
    const compressor = audioContext.createDynamicsCompressor?.();
    if (!compressor) return audioContext.destination;
    compressor.threshold.value = -24;
    compressor.knee.value = 18;
    compressor.ratio.value = 2.5;
    compressor.attack.value = .012;
    compressor.release.value = .28;
    compressor.connect(audioContext.destination);
    audioMaster = { context: audioContext, node: compressor };
    return compressor;
  };

  const playSound = (kind, classicFallback = false) => {
    // Native playback is primary; its fallback must also work behind a game.
    const backgroundIncoming = packagedDesktop && kind === 'incoming';
    if (!soundsEnabled || !audioUnlocked || (document.hidden && kind !== 'call' && !backgroundIncoming)) return;
    const tones = globalThis.TaktNotificationSounds;
    if (kind === 'incoming' && !classicFallback && tones && !['classic', 'system'].includes(tones.selected())) {
      void tones.play().catch(error => { if (error?.name !== 'AbortError' && soundsEnabled) playSound(kind, true); });
      return;
    }
    unlockSounds();
    if (!audioContext) return;
    const now = audioContext.currentTime;
    const output = soundOutput();
    if (!output) return;
    const incomingScale = /Android|iPhone|iPad/i.test(globalThis.navigator?.userAgent || '') ? 1 : .32;
    const incomingVolumes = (packagedMac ? [.42, .30] : packagedDesktop ? [.22, .16] : [.105, .075]).map(volume => volume * incomingScale);
    const sentVolumes = packagedMac ? [.42, .30] : [.026, .018];
    const notes = kind === 'call'
      ? [[440, 0, .17, .28], [587.33, .19, .24, .32]]
      : kind === 'sent'
        ? [[392, 0, .14, sentVolumes[0]], [523.25, .035, .17, sentVolumes[1]]]
        : [[523.25, 0, .32, incomingVolumes[0]], [659.25, .085, .38, incomingVolumes[1]]];
    const toneFilter = kind === 'call' ? null : audioContext.createBiquadFilter?.();
    if (toneFilter) {
      toneFilter.type = 'lowpass';
      toneFilter.Q.value = .55;
      toneFilter.frequency.setValueAtTime(kind === 'sent' ? 1250 : 1850, now);
      toneFilter.frequency.exponentialRampToValueAtTime(kind === 'sent' ? 760 : 1050, now + .42);
      toneFilter.connect(output);
    }
    for (const [frequency, delay, duration, volume] of notes) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = kind === 'sent' ? 'triangle' : 'sine'; oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(volume, now + delay + (kind === 'incoming' ? .045 : .024));
      gain.gain.exponentialRampToValueAtTime(.0001, now + delay + duration);
      oscillator.connect(gain).connect(toneFilter || output);
      oscillator.start(now + delay); oscillator.stop(now + delay + duration + .03);
    }
  };

  const clearReply = () => {
    replyTarget = null;
    replying.hidden = true;
    replying.classList.remove('is-expanded');
    const expand = replying.querySelector('[data-action="toggle-reply-preview"]');
    if (expand) { expand.hidden = true; expand.setAttribute('aria-expanded', 'false'); }
    const preview = replying.querySelector('[data-replying-media]');
    if (preview) { preview.replaceChildren(); preview.hidden = true; }
  };

  const showReplyTarget = (message, focus = true) => {
    if (!message?.id) return;
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    if (chat?.read_only || chat?.feed_key) return;
    replyTarget = {
      id: Number(message.id), body: String(message.body || ''), sender: String(message.sender || tr('сообщение', 'message')),
      attachment: message.attachment || message.attachments?.[0] || null,
      attachments: message.attachments || (message.attachment ? [message.attachment] : []),
      media: message.media || null,
      quote: String(message.quote ?? (focus && typeof selectedReplyFragment === 'function' ? selectedReplyFragment(message)?.quote : '') ?? ''),
    };
    replying.querySelector('strong').textContent = `${tr('Ответ', 'Reply')}: ${replyTarget.sender}`;
    const replyPreviewText = replyTarget.quote ? compactMessagePreviewText({body: replyTarget.quote}) : compactMessagePreviewText(replyTarget);
    const copy = replying.querySelector('small'); copy.replaceChildren(); appendHotsText(copy, replyPreviewText);
    replying.classList.remove('is-expanded');
    const expand = replying.querySelector('[data-action="toggle-reply-preview"]');
    if (expand) {
      expand.hidden = !quoteNeedsExpansion(replyPreviewText);
      expand.textContent = tr('Развернуть', 'Expand');
      expand.setAttribute('aria-expanded', 'false');
    }
    const previewSlot = replying.querySelector('[data-replying-media]');
    const preview = compactMediaPreview(replyTarget, 'replying-media-preview');
    if (previewSlot) {
      previewSlot.replaceChildren(...(preview ? [preview] : []));
      previewSlot.hidden = !preview;
    }
    replying.hidden = false;
    syncComposerState();
    if (focus) { messageInput.focus(); scheduleDraftSave(); }
  };

  let connectionState = 'connecting';
  let connectionProbe = null;
  let connectionGeneration = 0;
  let connectionNoticeTimer = 0;
  let connectionDisplayState = null;
  let connectionHadDisruption = false;
  let connectionRetryTimer = 0;
  const connectionBrandSpins = new WeakMap();
  const syncConnectionBrandAnimation = (lost = app.classList.contains('is-connection-lost')) => {
    app.querySelectorAll('.brand-icon, .mobile-list-brand .takt-brand').forEach(element => {
      if (typeof element.animate !== 'function') return;
      const current = connectionBrandSpins.get(element);
      if (document.hidden || motionPreference.matches) { current?.spin?.cancel(); current?.settle?.cancel(); connectionBrandSpins.delete(element); return; }
      const spinning = lost && !document.hidden && !motionPreference.matches;
      if (spinning) {
        if (current?.spin) return;
        const angle = parseFloat(window.getComputedStyle(element).rotate) || 0;
        current?.settle?.cancel();
        const spin = element.animate([{rotate: `${angle}deg`}, {rotate: `${angle + 360}deg`}], {duration: 4200, iterations: Infinity, easing: 'linear'});
        connectionBrandSpins.set(element, {spin, angle});
      } else if (current?.spin) {
        const angle = (current.angle + (Number(current.spin.currentTime) || 0) / 4200 * 360) % 360;
        current.spin.cancel();
        const target = angle > 180 ? 360 : 0;
        if (motionPreference.matches || document.hidden) { connectionBrandSpins.delete(element); return; }
        const settle = element.animate([{rotate: `${angle}deg`}, {rotate: `${target}deg`}], {duration: Math.max(240, Math.min(900, Math.abs(target - angle) * 6)), easing: 'cubic-bezier(.16,.72,.25,1)'});
        connectionBrandSpins.set(element, {settle});
        settle.finished.then(() => { if (connectionBrandSpins.get(element)?.settle === settle) { settle.cancel(); connectionBrandSpins.delete(element); } }).catch(() => {});
      }
    });
  };
  function canReachServer() {
    // Android WebView and desktop network monitors can report offline while
    // the app's actual API transport still reaches the server.
    return navigator.onLine !== false || connectionState === 'connected';
  }
  const renderConnectionState = (state, { refresh = false } = {}) => {
    connectionState = state;
    app.classList.toggle('is-offline', state === 'offline');
    app.classList.toggle('is-connection-lost', state === 'offline' || state === 'unavailable' || (state === 'connecting' && connectionHadDisruption));
    syncConnectionBrandAnimation(state === 'offline' || state === 'unavailable' || (state === 'connecting' && connectionHadDisruption));
    // Routine probes must not replay an announcement or restart its timers.
    if (connectionDisplayState === state && !refresh) return;
    connectionDisplayState = state;
    window.clearTimeout(connectionNoticeTimer);
    const notices = [...app.querySelectorAll('[data-connection-notice]')];
    const alreadyVisible = notices.some((notice) => !notice.hidden);
    const recovered = state === 'connected' && (connectionHadDisruption || (refresh && alreadyVisible));
    if (state === 'offline' || state === 'unavailable') connectionHadDisruption = true;
    if (state === 'connected') connectionHadDisruption = false;
    const labels = {
      offline: tr('Нет интернета', 'You’re offline'),
      unavailable: tr('Связь прервалась', 'Connection interrupted'),
      connecting: tr('Подключаемся…', 'Connecting…'),
      connected: tr('Снова на связи', 'Back online'),
    };
    const details = {
      offline: tr('Сообщения в очереди', 'Messages are queued'),
      unavailable: tr('Сообщения в очереди', 'Messages are queued'),
      connecting: tr('Восстанавливаем связь', 'Restoring connection'),
      connected: '',
    };
    notices.forEach((notice) => {
      activeAnimations.get(notice)?.cancel();
      notice.dataset.state = state;
      notice.querySelector('[data-connection-copy]').textContent = labels[state] || '';
      notice.querySelector('[data-connection-detail]').textContent = details[state] || '';
      const retry = notice.querySelector('button');
      retry.disabled = state === 'connecting';
      retry.hidden = state === 'connected';
      const retryLabel = retry.querySelector('span');
      if (retryLabel) retryLabel.textContent = tr('Повторить', 'Retry');
      retry.setAttribute('aria-label', state === 'connecting' ? labels.connecting : tr('Повторить подключение', 'Retry connection'));
      retry.title = details[state] || '';
      notice.hidden = (state === 'connected' && !recovered) || (state === 'connecting' && !alreadyVisible);
    });
    if (state === 'connecting' && !alreadyVisible) {
      // A fast startup or successful check needs no flashing connection warning.
      connectionNoticeTimer = window.setTimeout(() => {
        if (connectionState === 'connecting') notices.forEach((notice) => { notice.hidden = false; });
      }, 1200);
    }
    if (recovered) {
      connectionNoticeTimer = window.setTimeout(() => {
        notices.forEach((notice) => {
          const animation = playMotion(notice, [{ opacity: 1 }, { opacity: 0 }], { duration: 180 });
          const finish = () => { if (connectionState === 'connected') notice.hidden = true; };
          if (animation) animation.addEventListener('finish', finish, { once: true });
          else finish();
        });
      }, 0);
    }
  };
  const checkConnection = async ({interactive = false} = {}) => {
    if (connectionProbe) {
      if (!interactive) return;
      ++connectionGeneration; connectionProbe.abort(); connectionProbe = null;
    }
    window.clearTimeout(connectionRetryTimer); connectionRetryTimer = 0;
    const generation = ++connectionGeneration;
    const controller = new AbortController(); connectionProbe = controller;
    const wasDisconnected = connectionState !== 'connected';
    if (wasDisconnected && (interactive || connectionState === 'connecting')) renderConnectionState('connecting');
    try {
      const response = await waitForClientOperation((async () => {
        const result = await fetch(`/api/version?connection=${Date.now()}`, { cache: 'no-store', signal: controller.signal, credentials: 'same-origin' });
        if (!result.ok) throw new Error('Server unavailable');
        const data = await result.json();
        if (typeof data.release !== 'string' || !data.release) throw new Error('Invalid server response');
        return data;
      })(), 3000, () => controller.abort());
      if (generation !== connectionGeneration || !response) return;
      renderConnectionState('connected');
      if (cachedStartupPending) { void resumeStartupSession(); return; }
      if (wasDisconnected && serverState?.current_user) {
        scheduleOutboxFlush(); void poll();
        restartRealtime();
      }
    } catch {
      if (generation === connectionGeneration) renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
    } finally {
      if (connectionProbe === controller) connectionProbe = null;
      if (generation === connectionGeneration && connectionState !== 'connected') {
        connectionRetryTimer = window.setTimeout(() => { if (!document.hidden) void checkConnection(); }, 2000);
      }
    }
  };
  globalThis.TaktConnectionStatus = {
    success() {
      if (connectionState === 'connected') return;
      ++connectionGeneration; connectionProbe?.abort(); connectionProbe = null;
      window.clearTimeout(connectionRetryTimer); connectionRetryTimer = 0;
      renderConnectionState('connected');
      if (serverState?.current_user && !cachedStartupPending) {
        const userId = Number(serverState.current_user.id); scheduleOutboxFlush();
        // Let the successful event response finish applying its cursor before
        // waking a stream that might still be sleeping in reconnect backoff.
        window.setTimeout(() => {
          if (connectionState === 'connected' && !cachedStartupPending && Number(serverState?.current_user?.id) === userId) { restartRealtime(); void poll(); }
        }, 0);
      }
    },
    failure() {
      if (connectionState !== 'connected') return;
      renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
      window.clearTimeout(connectionRetryTimer);
      connectionRetryTimer = window.setTimeout(() => { if (!document.hidden) void checkConnection(); }, 1000);
    },
  };

  const requestJson = async (url, options = {}) => {
    const generation = startupViewGeneration;
    // A cached account is not proof that the current cookie still belongs to
    // it. Keep reads/receipts and mutations local until /state verifies it.
    if (cachedStartupPending && !/^\/api\/(session$|state$|auth\/|sessions\/renew$|health$)/.test(url)) {
      const error = new Error(tr('Подключаемся. Сообщение будет отправлено после восстановления связи.', 'Connecting. Your message will be sent when the connection returns.'));
      error.code = 'SESSION_PENDING';
      throw error;
    }
    const headers = new Headers(options.headers || {});
    const method = String(options.method || 'GET').toUpperCase();
    if (options.body && !(options.body instanceof FormData) && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
    headers.set('X-Takt-Features', 'feeds-v1');
    headers.set('X-Takt-Device-Id', deviceId);
    headers.set('X-Takt-Device-Label', deviceLabel);
    if (devicePublicKey) headers.set('X-Takt-Device-Key', devicePublicKey);
    let response;
    try { response = await fetch(url, { ...options, headers, credentials: 'same-origin' }); }
    catch (error) {
      if (error.name === 'AbortError') throw error;
      globalThis.TaktConnectionStatus?.failure();
      const networkError = new Error(tr('Не удалось связаться с сервером. Проверьте соединение и повторите попытку.', 'Could not reach the server. Check your connection and retry.'));
      networkError.code = 'NETWORK_UNAVAILABLE';
      throw networkError;
    }
    const data = await response.json().catch(() => ({}));
    // A native transport can finish after cancellation. An old account's 401
    // must not lock a newly authenticated session or reactivate its login UI.
    if (options.signal?.aborted || generation !== startupViewGeneration) {
      throw new DOMException('Request superseded', 'AbortError');
    }
    if (response.status < 500) globalThis.TaktConnectionStatus?.success();
    if (!response.ok) {
      if (response.status === 401 && data.code === 'SESSION_REVOKED') {
        if (!hostedAuth) setAuthMode('login');
        app.querySelector('[data-renew-session]').hidden = !hostedAuth;
        app.querySelector('[data-auth-submit]').hidden = hostedAuth;
        authError.textContent = tr('Этот сеанс завершён. Войдите заново, чтобы продолжить.', 'This session was ended. Sign in again to continue.');
        authError.hidden = false;
        showAuth();
      } else if (response.status === 401 && !url.startsWith('/api/auth/')) showAuth();
      const error = new Error(data.error || tr('Не удалось выполнить запрос', 'The request could not be completed'));
      error.status = response.status;
      error.code = data.code || '';
      if (error.code === 'APPEARANCE_CONFLICT') error.appearance = data.appearance;
      error.retryAfter = retryAfterSeconds(data.retry_after ?? response.headers.get('Retry-After'));
      throw error;
    }
    return data;
  };

  const flushOperationalMetrics = async (keepalive = false) => {
    window.clearTimeout(operationalMetricFlushTimer);
    operationalMetricFlushTimer = 0;
    if (operationalMetricFlushing || !operationalMetricQueue.length || !serverState?.current_user?.id || !navigator.onLine) return;
    const samples = operationalMetricQueue.splice(0, 20);
    operationalMetricFlushing = true;
    try {
      const platform = packagedAndroid ? 'android' : packagedMac ? 'macos'
        : packagedDesktop ? (/Windows/i.test(navigator.userAgent || '') ? 'windows' : 'linux')
        : mobileLayoutPreference.matches ? 'web-mobile' : 'web-desktop';
      const rawRelease = nativeShellDetected ? String(document.documentElement.dataset.shellVersion || '') : clientRelease;
      const release = /^(?:[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,6}|sha256-[a-f0-9]{64})$/.test(rawRelease) ? rawRelease : 'unknown';
      await requestJson('/api/metrics', { method: 'POST', body: JSON.stringify({ samples, platform, release }), keepalive });
    } catch (error) {
      if (!error.status || error.status >= 500) operationalMetricQueue.unshift(...samples);
    } finally {
      operationalMetricFlushing = false;
      if (operationalMetricQueue.length) {
        operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 15000);
      }
    }
  };

  const recordOperationalMetric = (metric, dimension, value = 1) => {
    operationalMetricQueue.push({ metric, dimension, value });
    if (operationalMetricQueue.length > 50) operationalMetricQueue.splice(0, operationalMetricQueue.length - 50);
    if (operationalMetricQueue.length >= 10) void flushOperationalMetrics();
    else if (!operationalMetricFlushTimer) {
      operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 2000);
    }
  };

  const recordUiMetric = (metric, dimension, value) => {
    if (!serverState?.current_user?.id || !Number.isFinite(value) || document.visibilityState !== 'visible') return;
    const samples = recordUiMetric.samples ||= new Map();
    const key = `${metric}:${dimension}`, now = Date.now();
    if (now - (samples.get(key) || 0) < 15000) return;
    samples.set(key, now);
    // Aggregate durations only: no message text, URLs, account or chat identifiers.
    recordOperationalMetric(metric, dimension, Math.max(0, Math.min(60000, Math.round(value))));
  };
  if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver((list) => list.getEntries().forEach((entry) =>
      recordUiMetric('ui_long_task_ms', mobileLayoutPreference.matches ? 'mobile' : 'desktop', entry.duration)
    )).observe({ type: 'longtask' });
  }

  const uploadErrorDimension = (error) => {
    const status = Number(error?.status || 0);
    if (!status) return 'network';
    if (status >= 500) return '5xx';
    if (status >= 400) return '4xx';
    return 'unknown';
  };

  const openConversationDatabase = () => {
    if (!window.indexedDB) return Promise.resolve(null);
    conversationDatabasePromise ||= openClientDatabase('takt-conversations', (database) => {
        if (!database.objectStoreNames.contains('snapshots')) {
          const snapshots = database.createObjectStore('snapshots', { keyPath: 'key' });
          snapshots.createIndex('userId', 'userId');
        }
        if (!database.objectStoreNames.contains('mediaDimensions')) {
          const dimensions = database.createObjectStore('mediaDimensions', { keyPath: 'key' });
          dimensions.createIndex('userId', 'userId');
        }
    }).catch(() => null);
    return conversationDatabasePromise;
  };

  const indexedRequest = (request) => new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error));
  });

  const conversationSnapshotKey = (userId, chatId) => `${Number(userId)}:${Number(chatId)}`;
  const mediaDimensionKey = (message) => {
    if (message?.attachment?.id) return `attachment:${message.attachment.id}`;
    if (message?.media?.provider_id) return `provider:${message.media.provider || 'giphy'}:${message.media.provider_id}`;
    const url = message?.attachment?.url || message?.media?.url || '';
    return url ? `url:${url}` : '';
  };

  const persistConversationSnapshot = async (payload) => {
    const userId = Number(serverState?.current_user?.id);
    const chatId = Number(payload?.chat?.id);
    if (!userId || !chatId) return;
    if (payload.messages.length > 500) {
      const messages = payload.messages.slice(-500);
      payload = { ...payload, messages, next_before: messages[0].id };
    }
    const database = await openConversationDatabase();
    if (!database) return;
    const transaction = database.transaction('snapshots', 'readwrite');
    transaction.objectStore('snapshots').put({
      key: conversationSnapshotKey(userId, chatId), userId, chatId,
      payload, updatedAt: Date.now(),
    });
    await new Promise((resolve) => {
      transaction.addEventListener('complete', resolve, { once: true });
      transaction.addEventListener('error', resolve, { once: true });
      transaction.addEventListener('abort', resolve, { once: true });
    });
    const count = await indexedRequest(database.transaction('snapshots').objectStore('snapshots').index('userId').count(userId)).catch(() => 0);
    if (count <= conversationCacheLimit) return;
    const records = await indexedRequest(database.transaction('snapshots').objectStore('snapshots').index('userId').getAll(userId)).catch(() => []);
    const stale = records.sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0)).slice(conversationCacheLimit);
    if (!stale.length) return;
    const prune = database.transaction('snapshots', 'readwrite');
    stale.forEach((record) => prune.objectStore('snapshots').delete(record.key));
  };

  const persistMediaDimensions = async (key, width, height) => {
    const userId = Number(serverState?.current_user?.id);
    if (!userId || !key) return;
    const database = await openConversationDatabase();
    if (!database) return;
    database.transaction('mediaDimensions', 'readwrite').objectStore('mediaDimensions').put({
      key: `${userId}:${key}`, userId, mediaKey: key, width, height, updatedAt: Date.now(),
    });
  };

  const deletePersistedMediaDimensions = async (key) => {
    const userId = Number(serverState?.current_user?.id);
    if (!userId || !key) return;
    const database = await openConversationDatabase();
    if (!database) return;
    database.transaction('mediaDimensions', 'readwrite').objectStore('mediaDimensions').delete(`${userId}:${key}`);
  };

  const hydrateConversationCache = async (userId, chats, { priorityChatId = null } = {}) => {
    const normalizedUserId = Number(userId);
    if (!normalizedUserId || Number(serverState?.current_user?.id) !== normalizedUserId) return;
    const generation = ++conversationHydrationGeneration;
    if (conversationCacheUserId !== normalizedUserId) {
      clearReadyMediaPreviews(); revealedSpoilers.clear();
      clearConversationViewCache();
      conversationCache.clear();
      conversationRenderStart.clear();
      conversationWindows.clear();
      conversationDirty.clear();
      mediaDimensionCache.clear();
      mediaPreviewLayoutCache.clear();
      reportedMediaDimensions.clear();
      conversationCacheUserId = normalizedUserId;
    }
    const current = () => generation === conversationHydrationGeneration
      && conversationCacheUserId === normalizedUserId && Number(serverState?.current_user?.id) === normalizedUserId;
    const database = await openConversationDatabase();
    if (!database || !current()) return;
    const chatIds = new Set((chats || []).map((chat) => Number(chat.id)));
    const eligible = (record) => record && chatIds.has(Number(record.chatId))
      && Number(record.payload?.chat?.id) === Number(record.chatId)
      && serverState.chats.some((chat) => Number(chat.id) === Number(record.chatId))
      && !conversationCache.has(Number(record.chatId)) && !conversationDirty.has(Number(record.chatId));
    const restoreSnapshot = (record) => {
      if (current() && eligible(record) && conversationCache.size < conversationCacheLimit) {
        conversationCache.set(Number(record.chatId), window.taktNativeNormalizeApiUrls?.(record.payload) || record.payload);
      }
    };
    const restoreRemaining = async () => {
      if (!current()) return;
      const snapshotsRequest = database.transaction('snapshots').objectStore('snapshots').index('userId').getAll(normalizedUserId);
      const dimensionsRequest = database.transaction('mediaDimensions').objectStore('mediaDimensions').index('userId').getAll(normalizedUserId);
      await Promise.all([
        indexedRequest(snapshotsRequest).then((snapshots) => {
          if (!current()) return;
          const slots = Math.max(0, conversationCacheLimit - conversationCache.size);
          if (!slots) return;
          const recentEntries = [...conversationCache];
          snapshots.filter(eligible)
            .sort((left, right) => Number(left.updatedAt || 0) - Number(right.updatedAt || 0))
            .slice(-slots).forEach(restoreSnapshot);
          // Old disk snapshots must stay behind already-used chats in the LRU.
          recentEntries.forEach(([key, payload]) => { conversationCache.delete(key); conversationCache.set(key, payload); });
        }).catch(() => {}),
        indexedRequest(dimensionsRequest).then((dimensions) => {
          if (!current()) return;
          const recentDimensions = dimensions
            .filter((record) => record.mediaKey && Number(record.width) > 0 && Number(record.height) > 0)
            .sort((left, right) => Number(left.updatedAt || 0) - Number(right.updatedAt || 0))
            .slice(-mediaDimensionCacheLimit);
          // Dimensions learned from newly loaded media take precedence over disk.
          const slots = Math.max(0, mediaDimensionCacheLimit - mediaDimensionCache.size);
          const recentEntries = [...mediaDimensionCache];
          if (slots) recentDimensions.filter((record) => !mediaDimensionCache.has(record.mediaKey)).slice(-slots).forEach((record) => {
            mediaDimensionCache.set(record.mediaKey, { width: Number(record.width), height: Number(record.height) });
          });
          recentEntries.forEach(([key, dimensions]) => { mediaDimensionCache.delete(key); mediaDimensionCache.set(key, dimensions); });
          if (dimensions.length > recentDimensions.length) {
            const retained = new Set(recentDimensions.map((record) => record.key));
            const prune = database.transaction('mediaDimensions', 'readwrite');
            dimensions.forEach((record) => {
              if (!retained.has(record.key) && !mediaDimensionCache.has(record.mediaKey)) prune.objectStore('mediaDimensions').delete(record.key);
            });
          }
        }).catch(() => {}),
      ]);
    };
    if (priorityChatId !== null) {
      // A point read lets the visible conversation and realtime start before a
      // large archive or image metadata has finished loading on a slow device.
      if (chatIds.has(Number(priorityChatId))) {
        const request = database.transaction('snapshots').objectStore('snapshots').get(conversationSnapshotKey(normalizedUserId, priorityChatId));
        restoreSnapshot(await indexedRequest(request).catch(() => null));
      }
      void restoreRemaining().catch(() => {});
      return;
    }
    await restoreRemaining();
  };

  const knownMediaDimensions = (message) => {
    const source = message?.attachment || message?.media;
    const width = Number(source?.width);
    const height = Number(source?.height);
    if (width > 0 && height > 0) return { width, height };
    return mediaDimensionCache.get(mediaDimensionKey(message)) || null;
  };

  const learnMediaDimensions = (message, rawWidth, rawHeight) => {
    const source = message?.attachment || message?.media;
    if (Number(source?.width) > 0 && Number(source?.height) > 0) return;
    const width = Math.round(Number(rawWidth));
    const height = Math.round(Number(rawHeight));
    const key = mediaDimensionKey(message);
    if (!key || !(width > 0) || !(height > 0) || width > 8192 || height > 8192) return;
    const previous = mediaDimensionCache.get(key);
    if (previous?.width === width && previous?.height === height) return;
    mediaDimensionCache.delete(key);
    mediaDimensionCache.set(key, { width, height });
    while (mediaDimensionCache.size > mediaDimensionCacheLimit) {
      const staleKey = mediaDimensionCache.keys().next().value;
      mediaDimensionCache.delete(staleKey);
      void deletePersistedMediaDimensions(staleKey).catch(() => {});
    }
    void persistMediaDimensions(key, width, height).catch(() => {});
    const attachmentId = Number(message?.attachment?.id);
    if (!attachmentId || (Number(message.attachment.width) > 0 && Number(message.attachment.height) > 0) || reportedMediaDimensions.has(attachmentId)) return;
    reportedMediaDimensions.add(attachmentId);
    void requestJson(`/api/attachments/${attachmentId}/dimensions`, {
      method: 'PATCH', body: JSON.stringify({ width, height }),
    }).catch(() => reportedMediaDimensions.delete(attachmentId));
  };

  const checkForUpdate = async () => {
    // Packaged clients ship their own static UI. A server web-release identifier
    // is therefore not an installable app update and must not offer a reload loop.
    if (document.documentElement?.dataset.appShell === 'native') return;
    if (versionCheckBusy) return;
    versionCheckBusy = true;
    window.clearTimeout(versionTimer);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`/api/version?t=${Date.now()}`, {
        cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
      });
      if (!response.ok) return;
      const data = await response.json();
      if (typeof data.release === 'string' && data.release && clientRelease !== 'dev' && data.release !== clientRelease) {
        webUpdateAvailable = true;
        updateBanners.forEach((banner) => { banner.hidden = false; });
        if (typeof syncNativeUpdateUI === 'function') syncNativeUpdateUI();
      }
    } catch { /* the next check retries */ }
    finally {
      window.clearTimeout(timeout);
      versionCheckBusy = false;
      versionTimer = window.setTimeout(checkForUpdate, 45000);
    }
  };

  const resumeUpdateChecks = () => { if (!document.hidden) void checkForUpdate(); };
  document.addEventListener('visibilitychange', resumeUpdateChecks);
  window.addEventListener('focus', resumeUpdateChecks);
  window.addEventListener('pageshow', resumeUpdateChecks);
  window.addEventListener('online', resumeUpdateChecks);

  const openOutboxDatabase = () => {
    if (!window.indexedDB) return Promise.resolve(null);
    outboxDatabasePromise ||= openClientDatabase('takt-outbox', (database) => {
      const store = database.createObjectStore('items', { keyPath: 'clientId' });
      store.createIndex('userId', 'userId');
      store.createIndex('userChat', ['userId', 'chatId']);
    });
    // Retain a rejected promise: never silently replace a persisted outbox with an empty one.
    return outboxDatabasePromise;
  };

  const outboxStoreOperation = async (mode, operation) => {
    const database = await openOutboxDatabase();
    if (!database) return operation(null);
    const transaction = database.transaction('items', mode);
    const complete = new Promise((resolve, reject) => {
      let result;
      try { result = operation(transaction.objectStore('items')); }
      catch (error) { transaction.abort(); reject(error); return; }
      transaction.addEventListener('complete', () => resolve(result));
      transaction.addEventListener('error', () => reject(transaction.error));
      transaction.addEventListener('abort', () => reject(transaction.error || new Error('Outbox transaction aborted')));
    });
    return waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
  };

  const putOutboxItem = async (item, announce = true) => {
    if (!item.volatile) await outboxStoreOperation('readwrite', (store) => store?.put(item));
    outboxMemory.set(item.clientId, item);
    if (announce) outboxChannel?.postMessage({ type: 'changed', userId: item.userId, source: outboxTabId });
    return item;
  };

  const deleteOutboxItem = async (item, announce = true) => {
    if (!item.volatile) await outboxStoreOperation('readwrite', (store) => store?.delete(item.clientId));
    outboxMemory.delete(item.clientId);
    if (announce) outboxChannel?.postMessage({ type: 'changed', userId: item.userId, source: outboxTabId });
  };

  const listOutboxItems = async (userId) => {
    const database = await openOutboxDatabase();
    if (!database) return [...outboxMemory.values()].filter((item) => item.userId === userId);
    const persisted = await new Promise((resolve, reject) => {
      const request = database.transaction('items').objectStore('items').index('userId').getAll(userId);
      request.addEventListener('success', () => resolve(request.result || []));
      request.addEventListener('error', () => reject(request.error));
    });
    const merged = new Map(persisted.map((item) => [item.clientId, item]));
    // IndexedDB is authoritative for durable items. Another tab can settle or
    // advance one while this tab still holds an older in-memory copy.
    for (const item of outboxMemory.values()) if (item.userId === userId && item.volatile) merged.set(item.clientId, item);
    return [...merged.values()];
  };

  const outboxPreviewUrl = (item, attachment = item, prepared = false) => {
    const usePrepared = prepared && attachment.preview instanceof Blob && attachment.fileType !== 'image/gif';
    const file = usePrepared ? attachment.preview : attachment.file;
    if (!file) return '';
    const key = `${item.clientId}:${attachment.clientId || ''}${usePrepared ? ':display' : ''}`;
    if (!outboxObjectUrls.has(key)) outboxObjectUrls.set(key, URL.createObjectURL(file));
    return outboxObjectUrls.get(key);
  };

  const releaseOutboxPreview = (clientId) => {
    const prefix = `${clientId}:`;
    for (const [key, url] of outboxObjectUrls) {
      if (!key.startsWith(prefix)) continue;
      outboxPreparedFrames.delete(url);
      URL.revokeObjectURL(url);
      outboxObjectUrls.delete(key);
    }
  };

  const prepareOutboxPreviewFrames = async (item) => {
    if (Number(activeChatId) !== Number(item.chatId)
      || Number(serverState?.current_user?.id) !== Number(item.userId)) return;
    const epoch = readyMediaPreviewEpoch;
    const attachments = item.type === 'album' ? item.attachments : item.type === 'attachment' ? [item] : [];
    // Decode the source the bubble will actually use. Detailed photos can
    // exceed the prepared-preview size cap; those still use their original.
    // GIF playback and videos without a poster keep their existing path.
    await Promise.all(attachments.filter(attachment => attachment.fileType !== 'image/gif'
      && (attachment.preview instanceof Blob || previewableAttachmentKind(attachment.fileType) === 'image')).map(async attachment => {
      const url = outboxPreviewUrl(item, attachment, true);
      if (outboxPreparedFrames.has(url)) return;
      const image = new Image(); image.decoding = 'async'; image.src = url;
      try { await waitForClientOperation(image.decode(), 2500); }
      catch { image.removeAttribute('src'); return; }
      if (epoch !== readyMediaPreviewEpoch || Number(activeChatId) !== Number(item.chatId)
        || Number(serverState?.current_user?.id) !== Number(item.userId)
        || ![...outboxObjectUrls.values()].includes(url)) return;
      outboxPreparedFrames.set(url, image);
      while (outboxPreparedFrames.size > 16) outboxPreparedFrames.delete(outboxPreparedFrames.keys().next().value);
    }));
  };

  const registerOutboxOperation = (item) => {
    if (item.type !== 'operation' || item.operation === 'draft') return;
    const operations = outboxOperationsByChat.get(item.chatId) || [];
    const next = operations.filter((operation) => operation.clientId !== item.clientId);
    next.push(item); next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    outboxOperationsByChat.set(item.chatId, next);
  };

  const removeOutboxOperation = (item) => {
    if (item.type !== 'operation') return;
    const operations = (outboxOperationsByChat.get(item.chatId) || []).filter((operation) => operation.clientId !== item.clientId);
    if (operations.length) outboxOperationsByChat.set(item.chatId, operations); else outboxOperationsByChat.delete(item.chatId);
  };

  const withReactionState = (message, emoji, active, user) => {
    const reactions = (message.reactions || []).map(reaction => ({ ...reaction, users: [...(reaction.users || [])] }));
    let reaction = reactions.find(item => item.emoji === emoji);
    if (!reaction && !active) return message;
    if (!reaction) { reaction = { emoji, count: 0, mine: false, users: [] }; reactions.push(reaction); }
    if (Boolean(reaction.mine) !== Boolean(active)) reaction.count = Math.max(0, reaction.count + (active ? 1 : -1));
    reaction.mine = Boolean(active);
    if (user?.id) {
      reaction.users = reaction.users.filter(person => Number(person.id) !== Number(user.id));
      if (active) reaction.users.unshift({ id: user.id, display_name: user.display_name || user.username || '', avatar: user.avatar || '' });
    }
    return { ...message, reactions: reactions.filter(item => item.count > 0) };
  };

  const applyOutboxOperations = (message, chatId) => {
    let result = message;
    for (const item of outboxOperationsByChat.get(chatId) || []) {
      const messageId = Number(item.url.match(/\/api\/messages\/(\d+)/)?.[1] || 0);
      if (messageId !== Number(message.id)) continue;
      if (item.operation === 'edit') result = { ...result, body: item.payload.body, edited_at: item.createdAt };
      if (item.operation === 'delete') return null;
      if (item.operation === 'reaction') {
        result = withReactionState(result, item.payload.emoji, item.payload.active, serverState?.current_user);
      }
    }
    return result;
  };

  const outboxMessage = (item) => {
    const pending = item.status !== 'failed';
    const message = {
      id: `pending-${item.clientId}`,
      chat_id: item.chatId,
      body: item.body,
      kind: item.kind === 'voice' ? 'voice' : 'text',
      mine: true,
      sender_id: serverState?.current_user?.id || null,
      sender: serverState?.current_user?.display_name || tr('Вы', 'You'),
      avatar: serverState?.current_user?.avatar || '',
      attachment: null,
      attachments: [],
      media: item.type === 'media' ? item.media : null,
      created_at: item.createdAt,
      client_id: item.clientId,
      read_at: null,
      pending,
      queued: item.status === 'queued',
      failed: item.status === 'failed',
      upload_progress: Number(item.progress || 0),
      upload_index: Number(item.uploadIndex || 1),
      upload_total: item.attachments?.length || 1,
      send_error: item.error || '',
      reply_to_id: item.reply?.id || null,
      reply: item.reply || null,
      transcript: item.transcript || '',
    };
    if (item.type === 'attachment') {
      message.attachment = {
        kind: item.kind,
        url: outboxPreviewUrl(item),
        local_preview_url: outboxPreviewUrl(item, item, true),
        name: item.fileName,
        content_type: item.fileType,
        size: item.fileSize,
        width: item.width || null,
        height: item.height || null, spoiler: Boolean(item.spoiler),
        upload_state: item.uploadState || (item.status === 'failed' ? 'failed' : item.status === 'queued' ? 'queued' : 'uploading'),
        upload_progress: Number(item.uploadProgress || item.progress || 0),
      };
      message.attachments = [message.attachment];
    }
    if (item.type === 'album') {
      message.attachments = item.attachments.map((attachment) => ({
        kind: attachment.kind,
        url: outboxPreviewUrl(item, attachment),
        local_preview_url: outboxPreviewUrl(item, attachment, true),
        name: attachment.fileName,
        content_type: attachment.fileType,
        size: attachment.fileSize,
        width: attachment.width || null,
        height: attachment.height || null, spoiler: Boolean(attachment.spoiler),
        upload_state: attachment.uploadState || (item.status === 'failed' ? 'failed' : item.status === 'queued' ? 'queued' : 'uploading'),
        upload_progress: Number(attachment.uploadProgress || 0),
      }));
      message.attachment = message.attachments[0] || null;
    }
    return message;
  };

  const removeOutboxVisual = (item) => {
    const optimistic = optimisticMessagesByChat.get(item.chatId);
    optimistic?.delete(`pending-${item.clientId}`);
    if (optimistic && !optimistic.size) optimisticMessagesByChat.delete(item.chatId);
    const failures = (failedSendsByChat.get(item.chatId) || []).filter((message) => message.client_id !== item.clientId);
    if (failures.length) failedSendsByChat.set(item.chatId, failures); else failedSendsByChat.delete(item.chatId);
  };

  const renderOutboxItem = (item, animate = false) => {
    conversationDirty.add(Number(item.chatId));
    removeOutboxVisual(item);
    const message = outboxMessage(item);
    if (message.failed) failedSendsByChat.set(item.chatId, [...(failedSendsByChat.get(item.chatId) || []), message]);
    else {
      const optimistic = optimisticMessagesByChat.get(item.chatId) || new Map();
      optimistic.set(message.id, message); optimisticMessagesByChat.set(item.chatId, optimistic);
    }
    if (activeChatId !== item.chatId) return;
    const chatKind = serverState?.chats.find((chat) => chat.id === item.chatId)?.kind || 'direct';
    const current = messageArea.querySelector(`[data-message-id="${message.id}"]`);
    const previousRow = [...messageArea.querySelectorAll('.message-row[data-message-id]')].at(-1) || null;
    const showIdentity = current ? current.dataset.messageGroupStart !== 'false' : isMessageGroupStartAfterRow(message, previousRow);
    if (current && current.dataset.messageSignature === messageSignature(message)) {
      syncMessageRowState(current, message, chatKind);
      return;
    }
    const nextRow = messageRow(message, chatKind, showIdentity);
    if (current) { retainMessageMedia(current, nextRow, message); releaseObservedMedia(current); current.replaceWith(nextRow); } else {
      messageArea.querySelector('.empty-conversation')?.remove(); messageArea.append(nextRow);
      // The composer has already collapsed. Keep the end anchored while the
      // row animates instead of racing native smooth scroll with resize events.
      if (animate) { animateMessage(nextRow); scrollConversationToEnd(false); }
    }
  };

  const applyConfirmedOutboxResponse = (item, response) => {
    const confirmed = [response?.message, response?.reply]
      .filter((message) => message?.id && Number(message.chat_id || item.chatId) === Number(item.chatId));
    if (!confirmed.length) return false;
    const chatId = Number(item.chatId);
    const current = conversationCache.get(chatId) || {
      chat: serverState?.chats?.find((chat) => Number(chat.id) === chatId) || { id: chatId, kind: 'direct' },
      messages: [], next_before: null, focus_message_id: 0,
    };
    const confirmedIds = new Set(confirmed.map((message) => String(message.id)));
    const confirmedClientIds = new Set(confirmed.map((message) => message.client_id).filter(Boolean));
    const messages = current.messages.filter((message) =>
      !confirmedIds.has(String(message.id)) && !confirmedClientIds.has(message.client_id));
    messages.push(...confirmed);
    const next = { ...current, messages: messages.sort(compareMessagesChronologically) };
    rememberConversation(next);
    if (Number(activeChatId) === chatId && Number(renderedChatId) === chatId) renderMessages(next, true);
    return true;
  };

  const retryDelay = (attempts) => Math.min(30000, 800 * (2 ** Math.min(5, Math.max(0, attempts - 1))));
  const transientOutboxError = (error) => !error.status || [408, 425, 429].includes(error.status) || error.status >= 500;
  // Keep transient sends visibly queued while a mobile connection settles.
  // After this threshold the retry control appears, but background retries continue.
  const TRANSIENT_ATTEMPT_LIMIT = 12;
  // A 429 tells us exactly how long to wait. Without it the retry budget burns in
  // milliseconds while the server window is still closed.
  const retryAfterSeconds = (value) => {
    const seconds = Number(String(value ?? '').trim());
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(3600, Math.ceil(seconds)) : 0;
  };

  const appleWebKitUpload = /(?:Macintosh|iPhone|iPad|iPod)/i.test(navigator.userAgent);
  const androidWebViewUpload = /Android/i.test(navigator.userAgent);
  const materializeUploadBlob = async (value, fileName = '') => {
    if (!(value instanceof Blob)
      || (!appleWebKitUpload && !(androidWebViewUpload && value.size <= 16 * 1024 * 1024))) return value;
    // WebViews can restore a File with valid metadata but an unreadable backing
    // store. Verify and detach ordinary photos just before multipart encoding;
    // avoid another full in-memory copy for large videos and files.
    let bytes;
    try { bytes = await value.arrayBuffer(); }
    catch {
      const error = new Error(tr('Устройство не смогло прочитать файл. Удалите неотправленное вложение и выберите его заново.', 'The device could not read this file. Remove the unsent attachment and select it again.'));
      error.status = 422; error.code = 'LOCAL_FILE_UNREADABLE'; throw error;
    }
    if (bytes.byteLength !== value.size) {
      const error = new Error(tr('Не удалось восстановить файл для отправки. Выберите его заново.', 'The file could not be restored for upload. Select it again.'));
      error.status = 422; error.code = 'LOCAL_FILE_UNREADABLE'; throw error;
    }
    const options = { type: value.type || 'application/octet-stream' };
    return fileName
      ? new File([bytes], fileName, { ...options, lastModified: Number(value.lastModified) || Date.now() })
      : new Blob([bytes], options);
  };

  const uploadOutboxAttachment = async (item, onProgress, attachment = item, position = 0, total = 1) => {
    if (cancelledUploadIds.has(item.clientId)) { const error = new Error('Upload cancelled'); error.cancelled = true; throw error; }
    const uploadFile = await materializeUploadBlob(attachment.file, attachment.fileName);
    const uploadPreview = await materializeUploadBlob(attachment.preview);
    const uploadThumbnail = await materializeUploadBlob(attachment.thumbnail);
    if (cancelledUploadIds.has(item.clientId)) { const error = new Error('Upload cancelled'); error.cancelled = true; throw error; }
    return new Promise((resolve, reject) => {
    if (cancelledUploadIds.has(item.clientId)) { const error = new Error('Upload cancelled'); error.cancelled = true; reject(error); return; }
    const request = new XMLHttpRequest();
    let stalled = false;
    let idleTimer;
    const resetIdleTimer = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => { stalled = true; request.abort(); }, 45000);
    };
    request.addEventListener('loadend', () => window.clearTimeout(idleTimer));
    activeUploadRequests.set(item.clientId, request);
    request.open('POST', `/api/chats/${item.chatId}/attachments`);
    request.responseType = 'json'; request.withCredentials = true;
    if (csrfToken) request.setRequestHeader('X-CSRF-Token', csrfToken);
    request.setRequestHeader('X-Takt-Device-Id', deviceId);
    request.setRequestHeader('X-Takt-Device-Label', deviceLabel);
    if (devicePublicKey) request.setRequestHeader('X-Takt-Device-Key', devicePublicKey);
    request.upload.addEventListener('progress', (event) => {
      resetIdleTimer();
      if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
    });
    request.addEventListener('load', () => {
      activeUploadRequests.delete(item.clientId);
      const data = request.response || {};
      if (request.status >= 200 && request.status < 300) resolve(data);
      else {
        const error = new Error(data.error || tr('Не удалось загрузить файл', 'The file could not be uploaded'));
        error.status = request.status;
        error.retryAfter = retryAfterSeconds(data.retry_after ?? request.getResponseHeader('Retry-After'));
        reject(error);
      }
    });
    request.addEventListener('error', () => {
      activeUploadRequests.delete(item.clientId);
      const unreadable = request.taktTransportFailureCode === 'UPLOAD_BODY_READ';
      const error = new TypeError(unreadable
        ? tr('Устройство не смогло прочитать файл. Удалите неотправленное вложение и выберите его заново.', 'The device could not read the file. Remove the unsent attachment and select it again.')
        : tr('Сбой сети при отправке файла. Такт повторит попытку.', 'Network error while sending the file. Takt will retry.'));
      if (unreadable) { error.status = 422; error.code = 'LOCAL_FILE_UNREADABLE'; }
      reject(error);
    });
    request.addEventListener('abort', () => {
      activeUploadRequests.delete(item.clientId);
      const error = new Error(stalled ? tr('Сервер не отвечает на загрузку. Повторим отправку.', 'Upload stalled. Sending will be retried.') : tr('Загрузка отменена', 'Upload cancelled'));
      if (stalled) error.status = 408; else error.cancelled = true;
      reject(error);
    });
    const form = new FormData();
    form.append('file', uploadFile, attachment.fileName);
    if (uploadPreview) form.append('preview', uploadPreview, 'preview.webp');
    if (uploadThumbnail) form.append('thumbnail', uploadThumbnail, 'thumbnail.webp');
    form.append('kind', attachment.kind);
    if (attachment.spoiler) form.append('spoiler', '1');
    form.append('client_id', attachment.clientId || item.clientId);
    form.append('message_client_id', item.clientId);
    form.append('position', String(position));
    form.append('total', String(total));
    if (position === 0 && item.body) form.append('body', item.body);
    if (position === 0 && item.reply?.id) form.append('reply_to_id', String(item.reply.id));
    if (position === 0 && item.reply?.quote) form.append('reply_quote', item.reply.quote);
    if (attachment.width) form.append('width', String(attachment.width));
    if (attachment.height) form.append('height', String(attachment.height));
    if (attachment.transcript) form.append('transcript', attachment.transcript);
    resetIdleTimer();
    try { request.send(form); } catch (error) { window.clearTimeout(idleTimer); activeUploadRequests.delete(item.clientId); reject(error); }
    });
  };

  const requestOutboxJson = (url, options) => {
    const controller = new AbortController();
    return waitForClientOperation(requestJson(url, { ...options, signal: controller.signal }), 20000, () => controller.abort());
  };
  const albumUploadProgress = (attachments) => {
    let total = 0, uploaded = 0;
    for (const attachment of attachments) {
      const bytes = Math.max(1, Number(attachment.fileSize || attachment.file?.size) || 1);
      const progress = attachment.uploadState === 'sent' ? 100 : Math.max(0, Math.min(99, Number(attachment.uploadProgress) || 0));
      total += bytes; uploaded += bytes * progress;
    }
    return total ? Math.min(99, Math.round(uploaded / total)) : 0;
  };
  const sendOutboxItem = async (item) => {
    const ownsSession = () => !outboxSessionPaused && Number(item.userId) === Number(serverState?.current_user?.id);
    const requireOwner = () => {
      if (!ownsSession()) { const error = new Error('Outbox session changed'); error.cancelled = true; throw error; }
    };
    requireOwner();
    if (item.type === 'operation') {
      return requestOutboxJson(item.url, {
        method: item.method,
        body: item.payload === undefined ? undefined : JSON.stringify(item.payload),
      });
    }
    if (item.type === 'attachment') {
      item.uploadState = 'uploading';
      renderOutboxItem(item);
      return uploadOutboxAttachment(item, (progress) => {
        if (!ownsSession()) return;
        item.progress = progress; item.uploadProgress = progress; renderOutboxItem(item);
      });
    }
    if (item.type === 'album') {
      let response = null;
      const total = item.attachments.length;
      for (const [position, attachment] of item.attachments.entries()) {
        requireOwner();
        if (attachment.uploadState === 'sent') continue;
        item.uploadIndex = position + 1;
        item.attachments.forEach((candidate, index) => {
          if (candidate.uploadState === 'sent') return;
          candidate.uploadState = index === position ? 'uploading' : 'queued';
        });
        renderOutboxItem(item);
        response = await uploadOutboxAttachment(item, (progress) => {
          if (!ownsSession()) return;
          attachment.uploadProgress = progress;
          item.progress = albumUploadProgress(item.attachments);
          renderOutboxItem(item);
        }, attachment, position, total);
        attachment.uploadState = 'sent'; attachment.uploadProgress = 100;
        item.progress = albumUploadProgress(item.attachments); renderOutboxItem(item);
        // Keep the confirmed positions across an app restart without re-uploading
        // them (which can consume the mobile upload rate-limit again).
        await putOutboxItem(item, false);
      }
      return response;
    }
    const endpoint = item.type === 'media' ? 'media' : 'messages';
    const body = item.type === 'media'
      ? { ...item.mediaPayload, client_id: item.clientId }
      : { body: item.body, reply_to_id: item.reply?.id || null, reply_quote: item.reply?.quote || '', client_id: item.clientId };
    return requestOutboxJson(`/api/chats/${item.chatId}/${endpoint}`, { method: 'POST', body: JSON.stringify(body) });
  };

  const scheduleOutboxFlush = (delay = 0) => {
    const target = Date.now() + Math.max(0, delay);
    if (outboxRetryAt && target >= outboxRetryAt) return;
    window.clearTimeout(outboxRetryTimer); outboxRetryAt = target;
    outboxRetryTimer = window.setTimeout(() => {
      outboxRetryAt = 0;
      if (outboxFlushPromise) { outboxFlushRequested = true; outboxFlushWake?.(); return; }
      void flushOutbox().then(() => { outboxStorageErrorShown = false; }).catch(() => {
        if (!outboxStorageErrorShown) showToast(tr('Очередь отправки временно недоступна. Сообщения сохранены; повторим попытку.', 'The outbox is temporarily unavailable. Saved messages will be retried.'));
        outboxStorageErrorShown = true;
        scheduleOutboxFlush(30000);
      });
    }, Math.max(0, delay));
  };

  const withOutboxLock = async (operation) => {
    if (navigator.locks?.request) {
      let result;
      await navigator.locks.request('takt-outbox-flush', { ifAvailable: true }, async (lock) => {
        if (lock) result = await operation(); else scheduleOutboxFlush(250);
      });
      return result;
    }
    const key = 'takt.outbox.lease';
    const now = Date.now();
    try {
      const lease = JSON.parse(localStorage.getItem(key) || 'null');
      if (lease?.expiresAt > now && lease.owner !== outboxTabId) { scheduleOutboxFlush(250); return undefined; }
      localStorage.setItem(key, JSON.stringify({ owner: outboxTabId, expiresAt: now + 120000 }));
      return await operation();
    } finally {
      try { const lease = JSON.parse(localStorage.getItem(key) || 'null'); if (lease?.owner === outboxTabId) localStorage.removeItem(key); } catch {}
    }
  };

  async function flushOutbox() {
    if (outboxFlushPromise) { outboxFlushWake?.(); return outboxFlushPromise; }
    if (outboxSessionPaused || !serverState?.current_user?.id || !canReachServer()) return null;
    const userId = Number(serverState.current_user.id);
    const ownsSession = () => !outboxSessionPaused && Number(serverState?.current_user?.id) === userId;
    outboxFlushPromise = withOutboxLock(async () => {
      let changed = false;
      const blockedChats = new Set();
      const activeChats = new Map();
      const failures = [];
      let activeUploads = 0;
      const send = async (item) => {
        item.status = 'sending'; item.progress = ['attachment', 'album'].includes(item.type) ? Number(item.progress || 0) : 0;
        await putOutboxItem(item, false);
        if (!ownsSession()) return;
        if (item.type !== 'operation') renderOutboxItem(item);
        pendingSendsByChat.set(item.chatId, (pendingSendsByChat.get(item.chatId) || 0) + 1);
        try {
          const response = await sendOutboxItem(item);
          if (!ownsSession()) return;
          markComposerDraftSynced(item, response);
          if (item.type !== 'operation') playSound('sent');
          if (item.type !== 'operation') {
            removeOutboxVisual(item);
            applyConfirmedOutboxResponse(item, response);
          }
          await deleteOutboxItem(item, false); removeOutboxVisual(item); removeOutboxOperation(item); releaseOutboxPreview(item.clientId); changed = true;
        } catch (error) {
          if (!ownsSession()) return;
          if (error.cancelled) return;
          if (['attachment', 'album'].includes(item.type)) {
            recordOperationalMetric('upload_error', uploadErrorDimension(error));
          }
          item.attempts = Number(item.attempts || 0) + 1;
          const retryable = transientOutboxError(error);
          item.autoRetry = retryable;
          if (item.type === 'operation' && !retryable) {
            await deleteOutboxItem(item, false); removeOutboxOperation(item); changed = true;
            showToast(error.message); blockedChats.add(item.chatId); return;
          }
          item.status = retryable && item.attempts < TRANSIENT_ATTEMPT_LIMIT ? 'queued' : 'failed';
          if (item.type === 'operation' && retryable) item.status = 'queued';
          if (item.type === 'attachment') item.uploadState = item.status;
          if (item.type === 'album' && item.attachments?.length) {
            const currentAttachment = item.attachments[Math.max(0, Number(item.uploadIndex || 1) - 1)];
            if (currentAttachment) currentAttachment.uploadState = item.status;
          }
          // Honour the server's Retry-After: a rate-limited upload retried after
          // 800 ms is just another wasted attempt against a closed window.
          const waitMs = Math.max(retryDelay(item.attempts), retryAfterSeconds(error.retryAfter) * 1000);
          item.error = error.message; item.nextAttemptAt = retryable ? Date.now() + waitMs : 0;
          await putOutboxItem(item, false); if (item.type !== 'operation') renderOutboxItem(item);
          if (!retryable) blockedChats.add(item.chatId);
          if (retryable) scheduleOutboxFlush(waitMs);
        } finally {
          const remaining = Math.max(0, (pendingSendsByChat.get(item.chatId) || 1) - 1);
          if (remaining) pendingSendsByChat.set(item.chatId, remaining); else pendingSendsByChat.delete(item.chatId);
        }
      };
      // One ordered lane per chat. Two media uploads leave capacity for text in
      // other chats, including messages queued after this flush already began.
      try {
        while (ownsSession() && !failures.length) {
          let wake;
          const awakened = new Promise((resolve) => { wake = resolve; });
          outboxFlushWake = wake;
          const items = (await listOutboxItems(userId)).sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
          if (!ownsSession()) break;
          const visitedChats = new Set(blockedChats);
          for (const item of items) {
            if (cancelledUploadIds.has(item.clientId)) continue;
            if (visitedChats.has(item.chatId) || (item.status === 'failed' && !item.autoRetry)) continue;
            visitedChats.add(item.chatId);
            if (activeChats.has(item.chatId)) continue;
            const retryIn = Number(item.nextAttemptAt || 0) - Date.now();
            if (retryIn > 0) { scheduleOutboxFlush(retryIn); continue; }
            const upload = ['attachment', 'album'].includes(item.type);
            if (activeChats.size >= 4 || (upload && activeUploads >= 2)) continue;
            if (upload) activeUploads += 1;
            const pending = send(item).catch((error) => { failures.push(error); }).finally(() => {
              activeChats.delete(item.chatId);
              if (upload) activeUploads -= 1;
            });
            activeChats.set(item.chatId, pending);
          }
          if (!activeChats.size) break;
          await Promise.race([...activeChats.values(), awakened]);
        }
      } finally {
        outboxFlushWake = null;
        // Do not release the cross-tab lock while a sibling lane still writes.
        await Promise.all(activeChats.values());
      }
      if (failures.length) throw failures[0];
      if (changed && ownsSession()) {
        outboxChannel?.postMessage({ type: 'settled', userId, source: outboxTabId });
        await loadState(true).catch(() => {});
        const refreshChatId = Number(activeChatId);
        if (refreshChatId) await openChat(refreshChatId, true, app.classList.contains('chat-open')).catch(() => {});
      }
    }).finally(() => {
      outboxFlushPromise = null;
      if (outboxFlushRequested) { outboxFlushRequested = false; scheduleOutboxFlush(); }
    });
    return outboxFlushPromise;
  }

  const restoreOutbox = async () => {
    const userId = Number(serverState?.current_user?.id || 0);
    if (!userId) return;
    const token = ++outboxRestoreToken;
    const generation = startupViewGeneration;
    const ownsRestore = () => token === outboxRestoreToken && generation === startupViewGeneration
      && Number(serverState?.current_user?.id || 0) === userId;
    const items = (await listOutboxItems(userId)).sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
    if (!ownsRestore()) return;
    optimisticMessagesByChat.clear(); failedSendsByChat.clear(); outboxOperationsByChat.clear();
    for (const item of items) {
      if (item.status === 'sending') { item.status = 'queued'; item.nextAttemptAt = 0; await putOutboxItem(item, false); }
      if (!ownsRestore()) return;
      if (item.type === 'operation' && item.operation === 'draft') {
        const drafts = serverState.drafts || (serverState.drafts = []);
        const draftIndex = drafts.findIndex((draft) => draft.chat_id === item.chatId);
        if (item.method === 'DELETE') { if (draftIndex >= 0) drafts.splice(draftIndex, 1); }
        else {
          const draft = { chat_id: item.chatId, body: item.payload?.body || '', reply_to_id: item.payload?.reply_to_id || null, reply: item.reply || null, updated_at: item.createdAt };
          if (draftIndex >= 0) drafts[draftIndex] = draft; else drafts.push(draft);
        }
      }
      registerOutboxOperation(item);
      if (item.type !== 'operation') renderOutboxItem(item);
    }
  };

  const enqueueOutboxItem = async (item) => {
    // An already running flush can consume a durable item immediately.
    // Publish it only after its first visible frame is ready.
    await prepareOutboxPreviewFrames(item); await putOutboxItem(item);
    if (Number(serverState?.current_user?.id) !== Number(item.userId)) return;
    renderOutboxItem(item, true); scheduleOutboxFlush();
    if (Number(activeChatId) === Number(item.chatId) && conversationCache.get(Number(item.chatId))?.focus_message_id) {
      void openChat(item.chatId, false, true, true, 0);
    }
  };

  const reactionOperationWrites = new Map();
  const enqueueOutboxOperation = async ({ key, chatId, method, url, payload, operation, reply = null, draftRevision = null }) => {
    const userId = Number(serverState.current_user.id);
    const item = {
      clientId: crypto.randomUUID(), coalesceKey: key || '', userId, chatId: Number(chatId || 0),
      type: 'operation', operation, method, url, payload, reply, draftRevision, createdAt: new Date().toISOString(),
      status: 'queued', attempts: 0, nextAttemptAt: 0,
    };
    // Protect the painted reaction from history/SSE while IndexedDB is still writing.
    if (operation === 'reaction') registerOutboxOperation(item);
    const writeKey = `${userId}:${key}`;
    const previous = operation === 'reaction' ? reactionOperationWrites.get(writeKey) : null;
    const persist = async () => {
      if (previous) await previous.catch(() => {});
      if (key) {
        const superseded = (await listOutboxItems(userId)).filter(candidate => candidate.coalesceKey === key && candidate.status !== 'sending');
        await Promise.all(superseded.map(async candidate => { await deleteOutboxItem(candidate, false); removeOutboxOperation(candidate); }));
      }
      await putOutboxItem(item);
      if (Number(serverState?.current_user?.id) !== userId) return;
      if (operation !== 'reaction') registerOutboxOperation(item);
      scheduleOutboxFlush();
    };
    const writing = persist();
    if (operation === 'reaction') reactionOperationWrites.set(writeKey, writing);
    try { await writing; }
    catch (error) { removeOutboxOperation(item); throw error; }
    finally { if (reactionOperationWrites.get(writeKey) === writing) reactionOperationWrites.delete(writeKey); }
  };

  const retryOutboxItem = async (clientId) => {
    cancelledUploadIds.delete(clientId);
    const item = (await listOutboxItems(Number(serverState?.current_user?.id || 0))).find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    item.status = 'queued'; item.attempts = 0; item.nextAttemptAt = 0; item.error = ''; item.progress = 0; item.autoRetry = true;
    item.uploadState = 'queued'; item.uploadProgress = 0;
    item.attachments?.forEach((attachment) => {
      if (attachment.uploadState === 'sent') return;
      attachment.uploadState = 'queued'; attachment.uploadProgress = 0;
    });
    await putOutboxItem(item); renderOutboxItem(item); scheduleOutboxFlush();
  };

  const cancelOutboxItem = async (clientId) => {
    const items = await listOutboxItems(Number(serverState?.current_user?.id || 0));
    const item = items.find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    cancelledUploadIds.add(clientId);
    activeUploadRequests.get(clientId)?.abort();
    item.status = 'failed'; item.autoRetry = false; item.error = tr('Отменено — можно повторить', 'Cancelled — ready to retry'); item.nextAttemptAt = 0;
    item.uploadState = 'failed';
    if (item.attachments?.length) {
      const current = item.attachments[Math.max(0, Number(item.uploadIndex || 1) - 1)];
      if (current) current.uploadState = 'failed';
    }
    await putOutboxItem(item); renderOutboxItem(item);
    void (outboxFlushPromise || Promise.resolve()).finally(() => cancelledUploadIds.delete(clientId)).catch(() => {});
  };

  const discardOutboxItem = async (clientId) => {
    const items = await listOutboxItems(Number(serverState?.current_user?.id || 0));
    const item = items.find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    cancelledUploadIds.add(clientId);
    activeUploadRequests.get(clientId)?.abort();
    await deleteOutboxItem(item); removeOutboxVisual(item); releaseOutboxPreview(clientId);
    void (outboxFlushPromise || Promise.resolve()).finally(() => cancelledUploadIds.delete(clientId)).catch(() => {});
    messageArea.querySelector(`[data-message-id="pending-${clientId}"]`)?.remove();
    if (Number(activeChatId) === Number(item.chatId)) await openChat(item.chatId, true, false).catch(() => {});
  };

  const waitForNotification = (operation, timeoutMs = 10000, onTimeout = () => {}) => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(tr('Не удалось дождаться ответа. Проверьте подключение и повторите попытку.', 'No response in time. Check your connection and try again.')));
      onTimeout();
    }, timeoutMs);
    Promise.resolve(operation).then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
  const requestNotificationJson = (url, options = {}) => {
    const controller = new AbortController();
    return waitForNotification(requestJson(url, { ...options, signal: controller.signal }), 10000, () => controller.abort());
  };

  const pushKeyBytes = (value) => {
    const source = String(value || '').replaceAll('-', '+').replaceAll('_', '/');
    const padded = source + '='.repeat((4 - source.length % 4) % 4);
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  };

  const ensureServiceWorker = async () => {
    if (!('serviceWorker' in navigator)) return null;
    serviceWorkerRegistration ||= await navigator.serviceWorker.register(`/service-worker.js?v=${encodeURIComponent(clientRelease)}`, { scope: '/' });
    return serviceWorkerRegistration;
  };
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const nativeNotificationInvoke = () => window.__TAURI__?.core?.invoke;
  const nativeNotificationsSupported = () => typeof nativeNotificationInvoke() === 'function';
  const nativeFcmBridge = () => window.TaktFirebasePush;
  const nativeFcmSupported = () => {
    try { return nativeFcmBridge()?.isConfigured?.() === true; } catch { return false; }
  };
  const nativeFcmCanPost = () => {
    try { return nativeFcmBridge()?.canPostNotifications?.() !== false; } catch { return false; }
  };
  function syncNativeVisibleConversation() {
    const bridge = nativeFcmBridge();
    if (typeof bridge?.setVisibleConversation !== 'function') return;
    const userId = Number(serverState?.current_user?.id || 0);
    const chatId = Number(activeChatId || 0);
    const visible = userId > 0 && chatId > 0 && presenceSurfaceActive()
      && (!mobileLayoutPreference.matches || app.classList.contains('chat-open'));
    try { bridge.setVisibleConversation(String(userId), String(chatId), visible); } catch {}
  }
  const storedNativeFcmToken = () => {
    try { return localStorage.getItem('takt.native-fcm-token') || ''; } catch { return ''; }
  };
  const setStoredNativeFcmToken = (token = '') => {
    try {
      if (token) localStorage.setItem('takt.native-fcm-token', token);
      else localStorage.removeItem('takt.native-fcm-token');
    } catch {}
  };
  const requestNativeFcmToken = () => new Promise((resolve, reject) => {
    const bridge = nativeFcmBridge();
    if (!nativeFcmSupported() || typeof bridge?.requestToken !== 'function') {
      reject(new Error(tr('FCM недоступен в этой сборке', 'FCM is unavailable in this build')));
      return;
    }
    let timeout = 0;
    const finish = (event) => {
      window.clearTimeout(timeout);
      window.removeEventListener('takt-fcm-token', finish);
      const token = String(event?.detail?.token || '').trim();
      if (token) resolve(token);
      else reject(new Error(String(event?.detail?.error || tr('Не удалось получить FCM-токен', 'Could not obtain an FCM token'))));
    };
    window.addEventListener('takt-fcm-token', finish);
    timeout = window.setTimeout(() => finish({ detail: { error: tr('Firebase не ответил вовремя', 'Firebase did not respond in time') } }), 12000);
    try {
      if (bridge.requestToken() !== true) finish({ detail: { error: tr('FCM недоступен в этой сборке', 'FCM is unavailable in this build') } });
    } catch (error) {
      finish({ detail: { error: error.message } });
    }
  });
  const syncNativeFcmSubscription = async (config = null) => {
    const ownerId = serverState?.current_user?.id;
    const ownerEpoch = recordingOwnerEpoch; // changes at every authenticated session boundary
    if (!ownerId) throw new Error(tr('Сначала войдите в аккаунт', 'Sign in first'));
    const pushConfig = config || await requestNotificationJson('/api/push/config');
    if (!pushConfig.native_android_enabled) {
      throw new Error(tr('FCM ещё не подключён на сервере', 'FCM is not configured on the server yet'));
    }
    if (!nativeFcmCanPost()) {
      throw new Error(tr('Уведомления Такта заблокированы в настройках Android', 'Takt notifications are blocked in Android settings'));
    }
    const token = await requestNativeFcmToken();
    if (serverState?.current_user?.id !== ownerId || recordingOwnerEpoch !== ownerEpoch) return false;
    const bridge = nativeFcmBridge();
    const readSync = bridge?.supportsReadSync?.() === true;
    const registration = await requestNotificationJson('/api/push/native', {
      method: 'PUT', body: JSON.stringify({ platform: 'android', token, read_sync: readSync }),
    });
    if (serverState?.current_user?.id !== ownerId || recordingOwnerEpoch !== ownerEpoch) return false;
    const remembered = bridge?.rememberRegistration?.(deviceId, token, registration.registration_key, String(ownerId));
    if (remembered !== true) throw new Error(tr('Не удалось сохранить FCM-регистрацию', 'Could not save the FCM registration'));
    setStoredNativeFcmToken(token);
    return true;
  };
  const nativeNotificationsOptedOut = () => {
    try { return localStorage.getItem('takt.native-notifications') === 'off'; } catch { return false; }
  };
  const setNativeNotificationsOptedOut = (disabled) => {
    try { localStorage.setItem('takt.native-notifications', disabled ? 'off' : 'on'); } catch {}
  };
  const nativeNotificationPromptNeeded = () => {
    if (nativeNotificationsOptedOut()) return false;
    try {
      if (localStorage.getItem('takt.native-notification-prompted-v2') === 'yes') return false;
      localStorage.setItem('takt.native-notification-prompted-v2', 'yes');
      return true;
    } catch { return false; }
  };
  const nativeNotificationPermission = async (interactive = false) => {
    // 0.8.4 and older execute these plugin calls on the native UI thread.
    // A JS timeout cannot unblock that thread: never enter the broken command.
    const installed = nativeUpdateState()?.installed_version;
    if (nativeFcmSupported() && (!installed || /^0\.8\.[0-4]$/.test(installed))) {
      if (storedNativeFcmToken()) return 'granted';
      if (interactive) throw new Error(tr('Обновите приложение до 0.8.5, чтобы включить уведомления.', 'Update the app to 0.8.5 to enable notifications.'));
      return 'default';
    }
    const invoke = nativeNotificationInvoke();
    if (typeof invoke !== 'function') return 'unsupported';
    // Android's plugin leaves requestPermissions unresolved when permission
    // is already granted. Disabling in Takt does not revoke that OS permission.
    const permission = await waitForNotification(invoke('native_notification_permission'));
    if (!interactive || permission === 'granted') return permission;
    return waitForNotification(invoke('request_native_notification_permission'), 60000);
  };
  const nativeNotificationAvatar = async (avatarUrl) => {
    if (!avatarUrl) return '';
    const cache = nativeNotificationAvatar.requests ||= new Map();
    const key = `${packagedMac ? 'mac' : 'native'}:${avatarUrl}`;
    const existing = cache.get(key);
    if (existing && existing.expires > Date.now()) return existing.promise;
    const promise = (async () => {
      // Reuse a decoded portrait already shown in the app. Native protected
      // images can use blob URLs, so another network request is unnecessary.
      if (packagedDesktop && !packagedMac) {
        const nodes = document.querySelectorAll?.('[data-avatar-value]') || [];
        const node = [...nodes].find(node => node.dataset.avatarValue === avatarUrl && node.dataset.avatarState === 'visible');
        const image = node?.querySelector('img');
        if (image?.complete && image.naturalWidth > 0) {
          try {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 192;
            const context = canvas.getContext('2d');
            const size = Math.min(image.naturalWidth, image.naturalHeight);
            if (context) {
              context.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 192, 192);
              return canvas.toDataURL('image/png');
            }
          } catch { /* Cross-origin portraits retain the authenticated fetch path. */ }
        }
      }
      const response = await fetch(avatarUrl, { cache: 'force-cache' });
      if (!response.ok) return '';
      const blob = await response.blob();
      if (!blob.type.startsWith('image/') || blob.size > 768 * 1024) return '';
      const avatar = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
      if (!avatar) return '';
      // Windows toast images do not support WebP. Keep JPEG/PNG untouched;
      // normalize other browser-decodable portraits before passing them to OS.
      const windowsPortrait = packagedDesktop && !packagedMac && !/^image\/(png|jpeg)$/i.test(blob.type);
      if (!packagedMac && !windowsPortrait) return avatar;
      const loadImage = (source) => new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = source;
      });
      const [portrait, takt] = await Promise.all([
        loadImage(avatar),
        packagedMac ? loadImage('/static/icons/favicon.svg') : null,
      ]);
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 192;
      const context = canvas.getContext('2d');
      if (!context) return windowsPortrait ? '' : avatar;
      const sourceSize = Math.min(portrait.naturalWidth, portrait.naturalHeight);
      const sourceX = (portrait.naturalWidth - sourceSize) / 2;
      const sourceY = (portrait.naturalHeight - sourceSize) / 2;
      if (windowsPortrait) {
        context.drawImage(portrait, sourceX, sourceY, sourceSize, sourceSize, 0, 0, 192, 192);
        return canvas.toDataURL('image/png');
      }
      context.save();
      context.beginPath();
      context.arc(92, 92, 84, 0, Math.PI * 2);
      context.clip();
      context.drawImage(portrait, sourceX, sourceY, sourceSize, sourceSize, 8, 8, 168, 168);
      context.restore();
      context.beginPath();
      context.arc(150, 150, 37, 0, Math.PI * 2);
      context.fillStyle = '#f7f7fb';
      context.fill();
      context.lineWidth = 6;
      context.strokeStyle = '#ffffff';
      context.stroke();
      context.drawImage(takt, 123, 123, 54, 54);
      return canvas.toDataURL('image/png');
    })();
    const entry = { promise, expires: Date.now() + 60000 };
    cache.delete(key); cache.set(key, entry);
    while (cache.size > 24) cache.delete(cache.keys().next().value);
    const discard = () => { if (cache.get(key) === entry) cache.delete(key); };
    promise.then(value => { if (!value) discard(); else entry.expires = Date.now() + 10 * 60000; }, discard);
    return promise;
  };
  const desktopNativeSoundSupported = () => packagedDesktop
    && nativeNotificationsSupported() && !nativeFcmSupported();
  const playNativeNotificationSound = async () => {
    if (!soundsEnabled || !desktopNativeSoundSupported()) return false;
    await waitForNotification(nativeNotificationInvoke()('play_native_notification_sound', {tone: globalThis.TaktNotificationSounds?.selected() || 'classic'}));
    return true;
  };
  const boundedNativeNotificationAvatar = async (avatarUrl, timeoutMs = 1200) => {
    let timeout = 0;
    try {
      return await Promise.race([
        nativeNotificationAvatar(avatarUrl).catch(() => ''),
        new Promise((resolve) => { timeout = window.setTimeout(() => resolve(''), timeoutMs); }),
      ]);
    } finally {
      if (timeout) window.clearTimeout(timeout);
    }
  };
  const showNativeNotification = async (title, body, avatarUrl = '', chatId = 0, withSound = true, deliveryAllowed = () => true) => {
    const installed = nativeUpdateState()?.installed_version;
    if (nativeFcmSupported() && (!installed || /^0\.8\.[0-4]$/.test(installed))) return false;
    const invoke = nativeNotificationInvoke();
    if (typeof invoke !== 'function' || nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
    const permission = await nativeNotificationPermission(false);
    if (permission !== 'granted' || !deliveryAllowed()) return false;
    // A slow or unavailable avatar endpoint must never hold the notification
    // itself. The original request remains cached for the next notification.
    const avatar = packagedDesktop && !packagedMac
      ? await boundedNativeNotificationAvatar(avatarUrl)
      : await nativeNotificationAvatar(avatarUrl).catch(() => '');
    // Settings or the active account can change while permission/portrait I/O
    // is pending. Recheck immediately before handing the popup to the OS.
    if (nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
    // Native JSON rejects lone UTF-16 surrogates. Slice Unicode code points,
    // not code units, and repair already-malformed input only in this copy.
    const notificationText = (value, fallback, limit) => Array.from(String(value || fallback),
      (character) => /[\ud800-\udfff]/u.test(character) ? '\ufffd' : character).slice(0, limit).join('');
    const notificationTitle = notificationText(title, tr('Такт', 'Takt'), 120);
    const notificationBody = notificationText(body, tr('Новое сообщение', 'New message'), 500);
    const showVisibleFallback = () => {
      if (deliveryAllowed() && !nativeNotificationsOptedOut() && packagedDesktop && !packagedMac && !document.hidden) {
        showToast(`${notificationTitle}: ${notificationBody}`);
      }
    };
    let systemPopup;
    try {
      for (let attempt = 0; ; attempt += 1) {
        if (nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
        try {
          systemPopup = await waitForNotification(invoke('show_native_notification', {
            title: notificationTitle,
            body: notificationBody,
            avatar,
            sound: soundsEnabled && withSound,
            tone: globalThis.TaktNotificationSounds?.selected() || 'classic',
            chatId: Number(chatId) || null,
          }));
          break;
        } catch (error) {
          // Only the new Windows shell can confirm the post itself failed.
          // A timeout or a legacy error may follow a successful toast: do not
          // replay those or a separate audio failure as a second notification.
          if (!packagedDesktop || packagedMac || attempt >= 2
              || !String(error).includes('notification-show-failed:')) throw error;
          await new Promise((resolve) => window.setTimeout(resolve, attempt === 0 ? 250 : 1000));
        }
      }
    } catch (error) {
      // A failed OS notification must not leave the visible app with sound only.
      // Keep the error for the test button and the caller's existing audio path.
      showVisibleFallback();
      throw error;
    }
    // Windows can accept a toast into its history while suppressing the popup
    // because our own foreground window is considered busy. Keep the system
    // notification and its single sound, but make the message visible here too.
    // Older shells return null: only an explicit fallback request is actionable.
    // The native result already checks our foreground window. WebView focus
    // can lag behind the OS window and must not veto its fallback request.
    if (systemPopup === false || systemPopup?.systemPopup === false) showVisibleFallback();
    if (systemPopup?.soundFailed && soundsEnabled && withSound
        && !nativeNotificationsOptedOut() && deliveryAllowed()) playSound('incoming');
    return true;
  };
  const requireNotificationTestDelivery = async (operation) => {
    const delivered = await operation;
    if (delivered === false) throw new Error(tr('Тестовое уведомление не было отправлено', 'The test notification was not sent'));
    return true;
  };
  const pushKeyMatches = (subscription, publicKey) => {
    const current = subscription?.options?.applicationServerKey;
    if (!current) return true;
    const expected = pushKeyBytes(publicKey);
    const actual = new Uint8Array(current);
    return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
  };

  const currentPushSubscription = async () => {
    if (!pushSupported()) return null;
    serviceWorkerRegistration ||= await waitForNotification(navigator.serviceWorker.getRegistration('/')) || await waitForNotification(ensureServiceWorker());
    return waitForNotification(serviceWorkerRegistration?.pushManager.getSubscription() || null);
  };

  const syncPushSubscription = async (interactive = false) => {
    if (!nativeNotificationsSupported() && document.documentElement.dataset.appShell === 'native') {
      if (interactive) throw new Error(tr('Для уведомлений Windows установите новую версию приложения со страницы загрузки.', 'Install the latest app from Downloads to use Windows notifications.'));
      return false;
    }
    if (nativeNotificationsSupported()) {
      if (!interactive && nativeNotificationsOptedOut()) return false;
      const permission = await nativeNotificationPermission(interactive);
      if (permission !== 'granted') {
        if (interactive) throw new Error(tr('Разрешение на уведомления не выдано', 'Notification permission was not granted'));
        return false;
      }
      if (nativeFcmSupported()) {
        if (!nativeFcmCanPost()) {
          if (interactive) throw new Error(tr('Уведомления Такта заблокированы в настройках Android', 'Takt notifications are blocked in Android settings'));
          return false;
        }
        if (await syncNativeFcmSubscription() === false) return false;
        notificationDeviceChannel = 'fcm';
      } else notificationDeviceChannel = 'native';
      setNativeNotificationsOptedOut(false);
      backgroundPushEnabled = true;
      return true;
    }
    if (!pushSupported()) {
      if (interactive) throw new Error(tr('Фоновые уведомления не поддерживаются этим браузером', 'Background notifications are not supported by this browser'));
      return false;
    }
    const config = await requestNotificationJson('/api/push/config');
    if (!config.enabled || !config.public_key) {
      if (interactive) throw new Error(tr('Фоновые уведомления ещё не подключены на сервере', 'Background notifications are not configured on the server yet'));
      return false;
    }
    let permission = Notification.permission;
    if (interactive && permission === 'default') permission = await waitForNotification(Notification.requestPermission(), 60000);
    if (permission !== 'granted') {
      if (interactive) throw new Error(tr('Разрешение на уведомления не выдано', 'Notification permission was not granted'));
      return false;
    }
    serviceWorkerRegistration ||= await waitForNotification(ensureServiceWorker());
    await waitForNotification(navigator.serviceWorker.ready);
    let subscription = await waitForNotification(serviceWorkerRegistration.pushManager.getSubscription());
    if (subscription && !pushKeyMatches(subscription, config.public_key)) {
      await requestNotificationJson('/api/push/subscription', {
        method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }),
      }).catch(() => {});
      await waitForNotification(subscription.unsubscribe());
      subscription = null;
    }
    if (!subscription) {
      subscription = await waitForNotification(serviceWorkerRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pushKeyBytes(config.public_key),
      }));
    }
    await requestNotificationJson('/api/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });
    backgroundPushEnabled = true;
    return true;
  };

  const disablePushSubscription = async () => {
    if (nativeNotificationsSupported()) {
      if (nativeFcmSupported()) {
        await requestNotificationJson('/api/push/native', { method: 'DELETE', body: JSON.stringify({}) });
        nativeFcmBridge()?.clearRegistration?.();
        setStoredNativeFcmToken('');
      }
      setNativeNotificationsOptedOut(true);
      backgroundPushEnabled = false;
      return;
    }
    const subscription = await currentPushSubscription();
    if (subscription) {
      await requestNotificationJson('/api/push/subscription', {
        method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      await waitForNotification(subscription.unsubscribe());
    }
    backgroundPushEnabled = false;
  };

  const syncAppBadge = async (explicitCount = null) => {
    const rawCount = explicitCount === null
      ? (serverState?.chats || []).reduce((total, chat) => total
        + ((chat.notification_mode || (chat.feed_key ? 'muted' : 'all')) === 'muted' ? 0 : Number(chat.unread_count || 0)), 0)
      : Math.max(0, Number(explicitCount || 0));
    const count = Math.min(999, Math.max(0, Math.trunc(rawCount)));
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke === 'function') {
      try { await invoke('set_unread_badge', { count }); } catch { /* Older shells may lack the badge command. */ }
      return;
    }
    try {
      if (count > 0 && typeof navigator.setAppBadge === 'function') await navigator.setAppBadge(count);
      else if (count === 0 && typeof navigator.clearAppBadge === 'function') await navigator.clearAppBadge();
    } catch { /* Badge API is optional and can be blocked by the platform. */ }
  };

  const renderNotificationDeviceState = (state) => {
    notificationDeviceState = state;
    notificationStatus.dataset.state = state;
    const copy = {
      loading: [tr('Проверяем это устройство…', 'Checking this device…'), tr('Сверяем разрешение браузера и подписку Такта.', 'Checking browser permission and the Takt subscription.')],
      enabled: [tr('Включены на этом устройстве', 'Enabled on this device'), notificationDeviceChannel === 'native'
        ? tr('Приложение покажет системное уведомление, когда оно свёрнуто.', 'The app will show a system notification while it is minimized.')
        : notificationDeviceChannel === 'fcm'
          ? tr('FCM доставит сообщение, даже когда Android выгрузил приложение.', 'FCM can deliver messages after Android removes the app from memory.')
        : tr('Сообщения придут, даже когда вкладка Такта закрыта.', 'Messages can arrive even when the Takt tab is closed.')],
      disabled: [tr('Выключены в Такте', 'Disabled in Takt'), tr('Браузер готов — включение займёт одно нажатие.', 'The browser is ready — enabling takes one click.')],
      denied: [tr('Заблокированы системой', 'Blocked by the system'), tr('Разрешите уведомления в настройках приложения или сайта в системе.', 'Allow notifications in the system settings for this app or site.')],
      error: [tr('Не удалось проверить уведомления', 'Could not check notifications'), tr('Проверьте соединение и повторите проверку.', 'Check your connection and retry.')],
      unsupported: [tr('Не поддерживаются', 'Not supported'), tr('Этот браузер не умеет принимать фоновые push-уведомления.', 'This browser cannot receive background push notifications.')],
      unavailable: [tr('Уведомления пока недоступны', 'Notifications are currently unavailable'), tr('Попробуйте позже. Пока уведомления недоступны, новые сообщения можно проверять в Такте.', 'Try again later. Until notifications are available, check new messages in Takt.')],
    }[state] || [];
    notificationStatusTitle.textContent = copy[0] || '';
    notificationStatusCopy.textContent = copy[1] || '';
    notificationToggle.textContent = state === 'enabled' ? tr('Выключить', 'Disable') : tr('Включить', 'Enable');
    notificationToggle.disabled = !['enabled', 'disabled'].includes(state);
    notificationTest.disabled = state !== 'enabled';
    const retry = app.querySelector('[data-action="retry-notification-device"]');
    if (retry) retry.hidden = !['error', 'denied', 'unavailable'].includes(state);
  };

  const renderNotificationPreferences = (payload) => {
    notificationPreferences = payload;
    const settings = payload?.settings || {};
    quietEnabled.checked = Boolean(settings.quiet_enabled);
    quietStart.value = settings.quiet_start || '22:00';
    quietEnd.value = settings.quiet_end || '08:00';
    quietHours.classList.toggle('is-disabled', !quietEnabled.checked);
    quietStart.disabled = quietEnd.disabled = !quietEnabled.checked;
    notificationTimezone.textContent = `${tr('Часовой пояс', 'Time zone')}: ${settings.timezone || 'UTC'}`;
    chatNotificationSettings.hidden = !payload?.chat;
    if (payload?.chat) {
      chatNotificationTitle.textContent = `${tr('Уведомления', 'Notifications')}: ${payload.chat.title}`;
      chatNotificationMode.value = payload.chat.mode || 'all';
    }
  };

  const syncFeedNotificationControl = (chat) => {
    const button = app.querySelector('[data-feed-notifications]');
    if (!button) return;
    button.hidden = !chat || Boolean(chat.saved);
    const mode = chat?.notification_mode || (chat?.feed_key ? 'muted' : 'all');
    const label = mode === 'muted'
      ? tr('Уведомления выключены. Настроить', 'Notifications are off. Configure')
      : mode === 'mentions'
        ? tr('Уведомления только об упоминаниях. Настроить', 'Mention notifications only. Configure')
        : tr('Уведомления включены. Настроить', 'Notifications are on. Configure');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.querySelector('use')?.setAttribute('href', mode === 'muted' ? '#icon-bell-off' : '#icon-bell');
  };

  const chatMessageNotificationAllowed = (chat, event) => {
    if (!chat) return false;
    const mode = chat.notification_mode || (chat.feed_key ? 'muted' : 'all');
    if (mode === 'muted') return false;
    if (mode !== 'mentions') return true;
    if (typeof (event.payload?.mentioned ?? event.mentioned) === 'boolean') return event.payload?.mentioned ?? event.mentioned;
    const username = String(serverState.current_user?.username || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return Boolean(username) && new RegExp(`(?:^|[^\\p{L}\\p{N}_])@${username}(?![\\p{L}\\p{N}_])`, 'iu')
      .test(String(event.payload?.body || event.body || ''));
  };

  const notificationModeCursors = new Map();
  const deferredChatNotifications = new Map();
  let realtimeCatchingUp = false;
  const notificationModeKey = (chatId, userId = serverState?.current_user?.id) => `${Number(userId)}:${Number(chatId)}`;
  const applyChatNotificationMode = (chatId, mode, cursor = 0) => {
    if (!['all', 'mentions', 'muted'].includes(mode)) return;
    const id = Number(chatId);
    const committedCursor = typeof stateCommittedEventCursor === 'number' ? stateCommittedEventCursor : 0;
    if (Number(cursor) > 0 && Number(cursor) <= Math.max(notificationModeCursors.get(notificationModeKey(id))?.cursor || 0, committedCursor)) return;
    if (Number(cursor) > 0) notificationModeCursors.set(notificationModeKey(id), { cursor: Number(cursor), mode });
    const chat = serverState?.chats?.find((item) => Number(item.id) === id);
    if (chat) chat.notification_mode = mode;
    const cached = conversationCache.get(id);
    if (cached?.chat) cached.chat.notification_mode = mode;
    if (id === Number(activeChatId)) syncFeedNotificationControl(chat || cached?.chat);
    app.querySelectorAll(`.view-card[data-chat-id="${id}"]`).forEach((card) => {
      card.classList.toggle('has-quiet-unread', Boolean(chat?.feed_key || cached?.chat?.feed_key) || mode === 'muted');
    });
    void syncAppBadge();
    syncTabNotification();
  };
  const preserveAcknowledgedNotificationModes = (nextState) => {
    for (const chat of nextState.chats || []) {
      const saved = notificationModeCursors.get(notificationModeKey(chat.id, nextState.current_user?.id));
      if (saved && Number(nextState.event_cursor || 0) < saved.cursor) chat.notification_mode = saved.mode;
    }
  };
  const flushDeferredChatNotifications = async () => {
    const events = [];
    let deferred = false;
    for (const [key, saved] of deferredChatNotifications) {
      if (saved.userId !== Number(serverState?.current_user?.id)) { deferredChatNotifications.delete(key); continue; }
      if (!serverState?.chats?.some((chat) => Number(chat.id) === Number(saved.event.chat_id))) continue;
      deferredChatNotifications.delete(key);
      events.push(saved.event);
      deferred ||= saved.deferNotification;
    }
    if (!events.length) return;
    const notification = await handleRealtimeEvents(events, { notificationOnly: true, deferNotification: deferred,
      previousNotification: deferred ? catchupNotification : null });
    if (deferred && notification) {
      catchupNotification = notification;
      if (!realtimeCatchingUp && !catchupNotificationTimer) catchupNotificationTimer = window.setTimeout(flushCatchupNotification, 2500);
    }
  };

  // Startup registration and manual changes must not overwrite each other.
  let notificationOperation = Promise.resolve();
  const runNotificationOperation = (operation) => {
    const pending = notificationOperation.then(operation, operation);
    notificationOperation = pending.catch(() => {});
    return pending;
  };
  let notificationToggleBusy = false;
  const toggleDeviceNotifications = async () => {
    if (notificationToggleBusy || !['enabled', 'disabled'].includes(notificationDeviceState)) return;
    const previousState = notificationDeviceState;
    ++notificationDeviceRequest;
    notificationToggleBusy = true;
    renderNotificationDeviceState('loading');
    notificationToggle.textContent = previousState === 'enabled' ? tr('Выключаем…', 'Disabling…') : tr('Включаем…', 'Enabling…');
    notificationStatusTitle.textContent = notificationToggle.textContent;
    notificationStatusCopy.textContent = tr('Дождитесь завершения операции.', 'Please wait for the operation to finish.');
    let resultState = previousState;
    let failureMessage = '';
    try {
      const changed = await runNotificationOperation(() => previousState === 'enabled' ? disablePushSubscription() : syncPushSubscription(true));
      resultState = previousState === 'enabled' || changed === false ? 'disabled' : 'enabled';
    } catch (error) {
      failureMessage = error.message;
      showToast(error.message);
    } finally {
      notificationToggleBusy = false;
      renderNotificationDeviceState(resultState);
      if (failureMessage) notificationStatusCopy.textContent = failureMessage;
    }
  };

  const refreshNotificationDeviceState = async (config = null, isCurrent = () => true) => {
    if (nativeNotificationsSupported()) {
      const pushConfig = config || await requestNotificationJson('/api/push/config');
      if (!isCurrent()) return;
      notificationDeviceChannel = nativeFcmSupported() ? 'fcm' : 'native';
      if (nativeFcmSupported() && !pushConfig.native_android_enabled) {
        backgroundPushEnabled = false;
        renderNotificationDeviceState('unavailable');
        return;
      }
      const permission = await nativeNotificationPermission(false);
      if (!isCurrent()) return;
      if (permission === 'denied') { backgroundPushEnabled = false; renderNotificationDeviceState('denied'); return; }
      if (nativeFcmSupported() && !nativeFcmCanPost()) {
        backgroundPushEnabled = false;
        renderNotificationDeviceState('denied');
        return;
      }
      const registered = !nativeFcmSupported() || Boolean(storedNativeFcmToken());
      const enabled = permission === 'granted' && !nativeNotificationsOptedOut() && registered;
      backgroundPushEnabled = enabled;
      renderNotificationDeviceState(enabled ? 'enabled' : 'disabled');
      return;
    }
    if (document.documentElement.dataset.appShell === 'native') {
      backgroundPushEnabled = false;
      renderNotificationDeviceState('unsupported');
      notificationStatusCopy.textContent = tr('Эта оболочка не предоставляет системные уведомления. Установите новую версию приложения со страницы загрузки.', 'This shell has no native notification bridge. Install the latest app from Downloads.');
      return;
    }
    notificationDeviceChannel = 'web';
    if (!pushSupported()) { backgroundPushEnabled = false; renderNotificationDeviceState('unsupported'); return; }
    const pushConfig = config || await requestNotificationJson('/api/push/config');
    if (!isCurrent()) return;
    if (!pushConfig.enabled || !pushConfig.public_key) { backgroundPushEnabled = false; renderNotificationDeviceState('unavailable'); return; }
    if (Notification.permission === 'denied') { backgroundPushEnabled = false; renderNotificationDeviceState('denied'); return; }
    const subscription = await currentPushSubscription();
    if (!isCurrent()) return;
    const enabled = Boolean(subscription && pushKeyMatches(subscription, pushConfig.public_key));
    backgroundPushEnabled = enabled;
    renderNotificationDeviceState(enabled ? 'enabled' : 'disabled');
  };

  let notificationSettingsRequest = 0;
  let notificationDeviceRequest = 0;
  let notificationPreferencesReady = false;
  let notificationSettingsChatId = null;
  const loadNotificationPreferences = async () => {
    const generation = ++notificationSettingsRequest;
    notificationPreferencesReady = false;
    const status = notificationSettingsForm.querySelector('[data-notification-settings-status]');
    const retry = notificationSettingsForm.querySelector('[data-action="retry-notification-settings"]');
    const submit = notificationSettingsForm.querySelector('[data-save-notification-settings]');
    submit.disabled = true;
    notificationSettingsForm.querySelectorAll('fieldset').forEach((field) => { field.disabled = true; });
    status.textContent = tr('Загружаем настройки…', 'Loading settings…');
    retry.textContent = tr('Повторить загрузку настроек', 'Retry loading settings');
    retry.hidden = true;
    try {
      const preferences = await requestNotificationJson(`/api/notifications/settings${notificationSettingsChatId ? `?chat_id=${notificationSettingsChatId}` : ''}`);
      if (generation !== notificationSettingsRequest) return;
      if (!preferences.settings.timezone || preferences.settings.timezone === 'UTC') {
        preferences.settings.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      }
      renderNotificationPreferences(preferences);
      notificationPreferencesReady = true;
      status.textContent = '';
      notificationSettingsForm.querySelectorAll('fieldset').forEach((field) => { field.disabled = false; });
      submit.disabled = false;
    } catch (error) {
      if (generation !== notificationSettingsRequest) return;
      status.textContent = error.message;
      retry.hidden = false;
    }
  };

  const openNotificationSettings = async () => {
    profilePopover.hidden = true;
    if (notificationToggleBusy) { if (!notificationsDialog.open) openAppDialog(notificationsDialog); return; }
    const generation = ++notificationDeviceRequest;
    notificationSettingsChatId = activeChatId;
    renderNotificationDeviceState('loading');
    if (!notificationsDialog.open) openAppDialog(notificationsDialog);
    void loadNotificationPreferences();
    try {
      await refreshNotificationDeviceState(null, () => generation === notificationDeviceRequest);
    } catch (error) {
      if (generation !== notificationDeviceRequest) return;
      renderNotificationDeviceState('error');
      notificationStatusCopy.textContent = error.message;
    }
  };

  let notificationRefreshPending = false;
  const refreshOpenNotificationStatus = async () => {
    if (!notificationsDialog.open || notificationToggleBusy || notificationRefreshPending) return;
    notificationRefreshPending = true;
    const generation = ++notificationDeviceRequest;
    const current = () => generation === notificationDeviceRequest && notificationsDialog.open && !notificationToggleBusy;
    try { await runNotificationOperation(() => refreshNotificationDeviceState(null, current)); }
    catch (error) { if (current()) { renderNotificationDeviceState('error'); notificationStatusCopy.textContent = error.message; } }
    finally { notificationRefreshPending = false; }
  };

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'takt-open-chat' && event.data.chat_id) {
        void navigateToChat(Number(event.data.chat_id));
      } else if (event.data?.type === 'takt-push') {
        if (event.data.payload?.badge_count !== undefined) void syncAppBadge(event.data.payload.badge_count);
        void poll();
      }
    });
  }

  const formatTime = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    if (formatTime.locale !== currentLocale) {
      formatTime.locale = currentLocale;
      formatTime.formatter = new Intl.DateTimeFormat(currentLocale, { hour: '2-digit', minute: '2-digit' });
    }
    return formatTime.formatter.format(date);
  };

  const calendarDateKey = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };

  const formatConversationDate = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const target = new Date(date); target.setHours(0, 0, 0, 0);
    const days = Math.round((today.getTime() - target.getTime()) / 86400000);
    if (days === 0) return tr('Сегодня', 'Today');
    if (days === 1) return tr('Вчера', 'Yesterday');
    const withYear = date.getFullYear() !== today.getFullYear();
    const key = `${currentLocale}:${withYear}`;
    const formatters = formatConversationDate.formatters ||= new Map();
    if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(currentLocale, {
      day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}),
    }));
    return formatters.get(key).format(date);
  };

  const formatPresence = (chat) => {
    if (!chat) return tr('личный чат', 'direct chat');
    if (chat.saved) return tr('Личные заметки и файлы', 'Private notes and files');
    if (chat.feed_key) return `${tr('Автоматическая лента', 'Automatic feed')} · ${chat.source_name || (chat.feed_key === 'news' ? 'Коммерсантъ' : 'Пикабу')}`;
    if (chat.test_companion) return tr('тестовый собеседник · отвечает сразу', 'test contact · replies immediately');
    if (chat.kind === 'group') {
      const online = Number(chat.online_count || 0);
      const members = Number(chat.member_count || 0);
      return online > 0
        ? online + ' ' + tr('в сети', 'online') + ' · ' + members + ' ' + tr('участников', 'members')
        : members + ' ' + tr('участников', 'members');
    }
    if (chat.online) return tr('в сети', 'online');
    if (!chat.last_seen) return tr('не в сети', 'offline');
    const seen = new Date(chat.last_seen);
    if (Number.isNaN(seen.getTime())) return tr('не в сети', 'offline');
    const elapsed = Date.now() - seen.getTime();
    if (elapsed < 90000) return tr('был(а) в сети только что', 'last seen just now');
    if (elapsed < 3600000) return tr('был(а) в сети', 'last seen') + ' ' + Math.max(1, Math.round(elapsed / 60000)) + ' ' + tr('мин назад', 'min ago');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (seen < today) {
      const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
      const day = seen >= yesterday ? tr('вчера', 'yesterday') : new Intl.DateTimeFormat(currentLocale, {
        day: 'numeric', month: 'short', ...(seen.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
      }).format(seen);
      return `${tr('был(а) в сети', 'last seen')} ${day} ${tr('в', 'at')} ${formatTime(chat.last_seen)}`;
    }
    return tr('был(а) в сети', 'last seen') + ' ' + formatTime(chat.last_seen);
  };

  const syncHeaderPresence = (chat) => {
    const dot = headerAvatar.querySelector('.online-dot');
    if (!dot) return;
    const isOnline = chat?.kind === 'direct' && Boolean(chat.online);
    dot.hidden = !isOnline;
    headerAvatar.classList.toggle('is-online', isOnline);
  };

  const activeRemoteTypers = (chatId) => {
    const entries = remoteTypingByChat.get(Number(chatId));
    if (!entries) return [];
    const now = Date.now();
    for (const [userId, item] of entries) {
      if (!item.typing || Date.parse(item.expires_at || '') <= now) entries.delete(userId);
    }
    if (!entries.size) remoteTypingByChat.delete(Number(chatId));
    return [...entries.values()];
  };

  const refreshHeaderStatus = () => {
    const chat = serverState?.chats.find((item) => Number(item.id) === Number(activeChatId));
    if (!chat) { chatPanel.classList.remove('is-peer-composing'); return; }
    syncHeaderPresence(chat);
    const typers = activeRemoteTypers(activeChatId);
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
    headerStatus.textContent = statusText;
    if (typers.length && headerStatus.ownerDocument) {
      const label = headerStatus.ownerDocument.createElement('span');
      label.className = 'chat-header-typing-label';
      label.textContent = statusText;
      const dots = headerStatus.ownerDocument.createElement('span');
      dots.className = 'chat-header-typing-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let index = 0; index < 3; index += 1) dots.append(headerStatus.ownerDocument.createElement('i'));
      headerStatus.replaceChildren(label, dots);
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
    if (changed && Number(chatId) === Number(activeChatId)) refreshHeaderStatus();
    if (changed && currentView === 'chats') syncChatCardStatus(Number(chatId));
  };

  const formatSize = (bytes) => {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} ${tr('Б', 'B')}`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${tr('КБ', 'KB')}`;
    return `${(bytes / 1024 / 1024).toFixed(1)} ${tr('МБ', 'MB')}`;
  };

  // Stable shortcodes are ordinary message text, so drafts, editing, search,
  // forwarding and the existing outbox keep their original behavior.
  const hotsCatalog = window.TaktHotsCatalog;
  const hotsEmojis = new Map((hotsCatalog?.heroes || []).flatMap((hero) => hotsCatalog.emotions.map(([emotion, ru, en], index) => {
    const token = `:hots_${hero.id}_${emotion}:`;
    return [token, {token, hero: hero.id, ru: `${hero.ru} · ${ru}`, en: `${hero.en} · ${en}`,
      url: `/static/packs/hots/${hero.emojiPack || 'emojis-v1.svg'}#${hero.id}-${index}`}];
  })));
  const hotsEmojiImage = (emoji) => {
    const image = make('img', 'hots-emoji');
    image.src = emoji.url; image.alt = emoji.token; image.title = currentLocale === 'en' ? emoji.en : emoji.ru;
    image.setAttribute('aria-label', image.title);
    image.width = 48; image.height = 32; image.decoding = 'async'; image.draggable = false;
    return image;
  };
  const appendHotsText = (node, text) => {
    let cursor = 0;
    for (const match of text.matchAll(/:hots_[a-z]+_[a-z]+:/g)) {
      const emoji = hotsEmojis.get(match[0]);
      if (!emoji) continue;
      if (match.index > cursor) node.append(document.createTextNode(text.slice(cursor, match.index)));
      node.append(hotsEmojiImage(emoji)); cursor = match.index + match[0].length;
    }
    if (cursor < text.length) node.append(document.createTextNode(text.slice(cursor)));
  };
  const hotsSticker = (hero) => ({
    provider: 'takt', provider_id: `hots-${hero.id}`, kind: 'sticker',
    url: window.taktNativeApiResourceUrl?.(`/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`) || `/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`,
    preview_url: window.taktNativeApiResourceUrl?.(`/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`) || `/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`,
    title: `${currentLocale === 'en' ? hero.en : hero.ru} · ${hero.emotion}`, width: 512, height: 512,
  });
  const heroStickerBlob = async (url) => {
    // Export only the selected view. Downloading the source SVG would save the
    // entire atlas and lose the fragment that selected this hero.
    const image = new Image(); image.src = url; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 512;
    canvas.getContext('2d').drawImage(image, 0, 0, 512, 512);
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(tr('Не удалось сохранить стикер', 'Could not save sticker'))), 'image/png'));
  };
  const renderHotsResults = () => {
    const query = mediaSearch.value.trim().toLocaleLowerCase(currentLocale);
    mediaResults.replaceChildren(); mediaResults.className = 'media-results emoji-sections';
    mediaResults.append(make('p', 'hots-pack-note', tr('Оригинальные эмодзи из Heroes of the Storm', 'Original Heroes of the Storm emoji')));
    (hotsCatalog?.heroes || []).forEach((hero) => {
      const items = [...hotsEmojis.values()].filter((emoji) => emoji.hero === hero.id
        && (!query || `${emoji.ru} ${emoji.en} ${emoji.token}`.toLocaleLowerCase(currentLocale).includes(query)));
      if (!items.length) return;
      const section = make('section', 'emoji-section');
      section.append(make('h3', 'emoji-section-title', currentLocale === 'en' ? hero.en : hero.ru));
      const grid = make('div', 'emoji-grid');
      items.forEach((emoji) => {
        grid.append(emojiFavoriteTile(emoji.token));
      });
      section.append(grid); mediaResults.append(section);
    });
    if (mediaResults.childElementCount === 1) mediaResults.append(make('p', 'media-empty', tr('Ничего не нашлось', 'Nothing found')));
  };
  const renderHeroStickers = () => {
    const query = mediaSearch.value.trim().toLocaleLowerCase(currentLocale);
    mediaResults.replaceChildren(); mediaResults.className = 'media-results';
    mediaResults.append(make('p', 'hots-pack-note', tr('Герои HoTS · авторские стикеры Такта', 'HoTS heroes · Takt fan-art stickers')));
    const grid = make('div', 'hero-sticker-grid');
    giphyResults = new Map();
    (hotsCatalog?.heroes || []).filter((hero) => !query || `${hero.ru} ${hero.en} ${hero.emotion}`.toLocaleLowerCase(currentLocale).includes(query)).forEach((hero) => {
      const button = make('button', 'hero-sticker-option'); button.type = 'button'; button.dataset.heroSticker = hero.id;
      const label = currentLocale === 'en' ? hero.en : hero.ru;
      button.setAttribute('aria-label', `${tr('Отправить стикер', 'Send sticker')}: ${label}`);
      const image = make('img'); image.src = hotsSticker(hero).url; image.alt = ''; image.loading = 'lazy'; image.decoding = 'async'; image.width = 128; image.height = 128;
      const item = favoriteItem(hotsSticker(hero));
      const key = mediaFavoriteKey(item);
      giphyResults.set(key, item);
      const tile = make('div', 'hero-sticker-tile');
      button.dataset.mediaFavoriteKey = key;
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-keyshortcuts', 'Shift+F10');
      button.append(image, make('span', '', label)); tile.append(button); grid.append(tile);
    });
    mediaResults.append(grid);
    if (!grid.childElementCount) mediaResults.append(make('p', 'media-empty', tr('Ничего не нашлось', 'Nothing found')));
  };

  const emojiGroups = [
    { id: 'recent', icon: '◷', ru: 'Недавние', en: 'Recent', items: [] },
    { id: 'faces', icon: '😀', ru: 'Эмоции', en: 'Faces', items: '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😋 😛 😜 🤪 🤨 🧐 🤓 😎 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 🤗 🤔 🫡 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😮 😲 🥱 😴 🤤 😪 😵 🤐 🤢 🤮 🤧 😷 🤒 🤕'.split(' ') },
    { id: 'gestures', icon: '👋', ru: 'Жесты', en: 'Gestures', items: '👋 🤚 🖐️ ✋ 🖖 🫱 🫲 🫳 🫴 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪'.split(' ') },
    { id: 'hearts', icon: '❤️', ru: 'Сердца', en: 'Hearts', items: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 🩷 🩵 🩶 💔 ❤️‍🔥 ❤️‍🩹 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💌 💋 🫂'.split(' ') },
    { id: 'people', icon: '🧑', ru: 'Люди', en: 'People', items: '👶 🧒 👦 👧 🧑 👱 👨 🧔 👩 🧓 👴 👵 👮 👷 💂 🕵️ 👩‍⚕️ 👨‍🎓 👩‍🏫 👨‍⚖️ 👩‍🌾 👨‍🍳 👩‍🔧 👨‍💻 👩‍🎨 👨‍🚀 👩‍🚒 🧙 🧚 🧛 🧜 🧝 🧞 🧟'.split(' ') },
    { id: 'animals', icon: '🐶', ru: 'Животные', en: 'Animals', items: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐻‍❄️ 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦄 🐝 🦋 🐌 🐞 🐢 🐍 🦎 🐙 🦑 🦀 🐠 🐟 🐬 🐳 🐊 🐆 🦓 🦍 🐘 🦒 🦘'.split(' ') },
    { id: 'food', icon: '🍕', ru: 'Еда', en: 'Food', items: '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥝 🍅 🥑 🥦 🥕 🌽 🌶️ 🥐 🍞 🧀 🥚 🍳 🥞 🧇 🍔 🍟 🍕 🌭 🥪 🌮 🌯 🥗 🍝 🍜 🍣 🍱 🍤 🍪 🎂 🍰 🍫 🍿 ☕️ 🧋 🍺 🍷'.split(' ') },
    { id: 'activity', icon: '⚽️', ru: 'Занятия', en: 'Activity', items: '⚽️ 🏀 🏈 ⚾️ 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🥊 🥋 ⛳️ ⛸️ 🎣 🤿 🎽 🎿 🛷 🥌 🎯 🪁 🛹 🛼 🚴 🏆 🥇 🎮 🎲 🎨 🎭 🎤 🎧 🎸 🎹'.split(' ') },
    { id: 'travel', icon: '✈️', ru: 'Места', en: 'Travel', items: '🚗 🚕 🚌 🚎 🏎️ 🚓 🚑 🚒 🚚 🚲 🛴 🚨 🚥 🚧 ⚓️ ⛵️ 🚤 🚢 ✈️ 🚀 🛸 🚁 🗺️ 🗿 🗽 🗼 🏰 🏯 🎡 🎢 ⛲️ 🏖️ 🏝️ 🏜️ 🌋 ⛰️ 🏕️ 🌅 🌆 🌃 🌌'.split(' ') },
    { id: 'objects', icon: '💡', ru: 'Предметы', en: 'Objects', items: '⌚️ 📱 💻 ⌨️ 🖥️ 🖨️ 📷 🎥 📞 📺 📻 ⏰ ⌛️ 💡 🔦 🕯️ 🧯 💸 💳 💎 ⚖️ 🔧 🔨 🛠️ 🧲 🧪 🔬 💊 🩹 🔑 🎁 🎈 🎉 ✉️ 📦 📌 📎 ✏️ 🔍 🔒'.split(' ') },
    { id: 'symbols', icon: '✨', ru: 'Символы', en: 'Symbols', items: '✨ ⭐️ 🌟 💫 ⚡️ 🔥 💥 ☀️ 🌤️ 🌈 ☁️ ❄️ ☂️ ✅ ☑️ ✔️ ❌ ❗️ ❓ 💯 ♻️ ⚠️ 🚫 🔴 🟠 🟡 🟢 🔵 🟣 ⚫️ ⚪️ 🟤 🔺 🔻 🔸 🔹 ♠️ ♥️ ♦️ ♣️ 🎵 ➕ ➖ ➗'.split(' ') },
  ];
  const emojiKeywords = new Map([
    ['❤️', 'сердце любовь heart love'], ['😂', 'смех слезы laughter tears'], ['🤣', 'смешно rolling laugh'], ['😊', 'улыбка smile happy'],
    ['😍', 'любовь глаза love eyes'], ['🥰', 'нежность love hearts'], ['😭', 'плач грусть cry sad'], ['😢', 'слеза грусть tear sad'],
    ['😡', 'злость anger'], ['🤔', 'думаю think'], ['👍', 'да хорошо класс yes good like'], ['👎', 'нет плохо dislike no'],
    ['🙏', 'спасибо пожалуйста thank please pray'], ['👏', 'аплодисменты clap'], ['👋', 'привет пока hello bye'], ['🔥', 'огонь fire hot'],
    ['✨', 'блеск магия sparkle magic'], ['🎉', 'праздник party celebration'], ['✅', 'готово да done check'], ['❌', 'нет ошибка no error'],
    ['💯', 'сто идеально perfect hundred'], ['🚀', 'ракета запуск rocket launch'], ['🎂', 'день рождения birthday cake'], ['☕️', 'кофе coffee'],
  ]);

  const recentEmoji = () => {
    try {
      const value = JSON.parse(localStorage.getItem('takt.emoji.recent') || '[]');
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 24) : [];
    } catch { return []; }
  };

  const rememberEmoji = (emoji) => {
    try { localStorage.setItem('takt.emoji.recent', JSON.stringify([emoji, ...recentEmoji().filter((item) => item !== emoji)].slice(0, 24))); }
    catch {}
  };

  const renderEmojiCategories = () => {
    if (emojiGroup === 'recent' && !recentEmoji().length) emojiGroup = 'faces';
    emojiCategories.replaceChildren();
    emojiGroups.forEach((group) => {
      if (group.id === 'recent' && !recentEmoji().length) return;
      const button = make('button', group.id === emojiGroup ? 'is-active' : '', group.icon);
      button.type = 'button'; button.dataset.emojiGroup = group.id;
      button.title = currentLocale === 'en' ? group.en : group.ru;
      button.setAttribute('aria-label', button.title);
      emojiCategories.append(button);
    });
  };

  const renderEmojiResults = () => {
    const query = mediaSearch.value.trim().toLocaleLowerCase(currentLocale);
    const groups = emojiGroups.map((group) => {
      const items = group.id === 'recent' ? (query ? [] : recentEmoji()) : group.items;
      return { group, items: items.filter((emoji) => !query ||
        `${emoji} ${group.ru} ${group.en} ${emojiKeywords.get(emoji) || ''}`.toLocaleLowerCase(currentLocale).includes(query)) };
    }).filter(({ items }) => items.length);
    mediaResults.replaceChildren();
    mediaResults.className = 'media-results emoji-sections';
    if (!groups.length) {
      mediaResults.append(make('p', 'media-empty', tr('Ничего не нашлось', 'Nothing found')));
      return;
    }
    groups.forEach(({ group, items }) => {
      const section = make('section', 'emoji-section');
      section.dataset.emojiSection = group.id;
      section.append(make('h3', 'emoji-section-title', currentLocale === 'en' ? group.en : group.ru));
      const grid = make('div', 'emoji-grid');
      items.forEach((emoji) => {
        grid.append(emojiFavoriteTile(emoji));
      });
      section.append(grid);
      mediaResults.append(section);
    });
    if (!query) mediaResults.scrollTop = 0;
  };

  const insertEmoji = (emoji) => {
    const start = messageInput.selectionStart ?? messageInput.value.length;
    const end = messageInput.selectionEnd ?? start;
    messageInput.setRangeText(emoji, start, end, 'end');
    rememberEmoji(emoji);
    renderEmojiCategories();
    if (!mobileLayoutPreference.matches) messageInput.focus();
    if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input'));
  };

  const giphyRendition = (item, preview = false, kind = mediaTab) => {
    const images = item?.images || {};
    const candidates = preview
      ? motionPreference.matches
        ? ['fixed_width_small_still', 'fixed_height_small_still', 'fixed_width_still', 'fixed_width_small', 'fixed_width']
        : ['fixed_width_small', 'fixed_width', 'fixed_height_small', 'downsized']
      : kind === 'sticker'
        ? ['original', 'downsized', 'fixed_width']
        : ['downsized_medium', 'downsized', 'original'];
    for (const name of candidates) {
      const rendition = images[name];
      const value = rendition?.webp || rendition?.url;
      if (!preview && kind === 'sticker' && Number(rendition?.webp ? rendition.webp_size : rendition?.size) > 8 * 1024 * 1024) continue;
      if (typeof value === 'string' && value.startsWith('https://')) return {
        url: value,
        width: Number(rendition.width) || null,
        height: Number(rendition.height) || null,
      };
    }
    return null;
  };

  const giphyPoster = (item) => {
    const images = item?.images || {};
    for (const name of ['downsized_still', 'original_still', 'fixed_width_still', 'fixed_width_small_still', 'fixed_height_small_still']) {
      const rendition = images[name];
      const value = rendition?.url;
      if (Number(rendition?.size) > 1024 * 1024) continue;
      if (typeof value === 'string' && value.startsWith('https://')) return {
        url: value, width: Number(rendition.width) || null, height: Number(rendition.height) || null,
      };
    }
    return null;
  };

  const normalizeGiphyItem = (item, kind) => {
    const preview = giphyRendition(item, true, kind);
    const poster = giphyPoster(item) || preview;
    const media = giphyRendition(item, false, kind);
    if (!preview?.url || !media?.url || !item?.id) return null;
    return {
      id: String(item.id), title: String(item.title || ''), url: media.url, previewUrl: poster.url,
      catalogPreviewUrl: preview.url, kind, width: media.width || poster.width, height: media.height || poster.height,
      analytics: item.analytics?.onsent?.url || '',
    };
  };

  const mediaFavoriteKey = (item) => {
    const id = String(item?.provider_id || item?.id || '');
    if (item?.provider === 'emoji') return `emoji:${encodeURIComponent(id)}`;
    return id && item?.provider === 'takt' ? `takt:${id}` : id;
  };
  const favoriteItem = (item) => ({
    provider: item.provider === 'emoji' ? 'emoji' : item.provider === 'takt' ? 'takt' : 'giphy',
    id: String(item.provider_id), title: String(item.title || ''), url: String(item.url || ''),
    previewUrl: String(item.preview_url || item.url || ''), kind: item.kind === 'emoji' ? 'emoji' : item.kind === 'sticker' ? 'sticker' : 'gif',
    width: Number(item.width) || null, height: Number(item.height) || null, analytics: '',
  });
  const heroFavoriteItem = (key) => {
    const hero = hotsCatalog?.heroes.find((entry) => key === `takt:hots-${entry.id}`);
    return hero ? favoriteItem(hotsSticker(hero)) : null;
  };
  const emojiFavoriteItem = (value) => {
    const emoji = hotsEmojis.get(value);
    if (!emoji && !emojiGroups.some((group) => group.items.includes(value))) return null;
    return {provider: 'emoji', id: value, kind: 'emoji', title: emoji ? (currentLocale === 'en' ? emoji.en : emoji.ru) : value};
  };
  const emojiFavoriteTile = (value) => {
    const item = emojiFavoriteItem(value);
    const tile = make('div', 'emoji-tile');
    const button = make('button', 'emoji-option', value);
    button.type = 'button'; button.dataset.emojiValue = value;
    button.setAttribute('aria-label', item?.title || value);
    const emoji = hotsEmojis.get(value);
    if (emoji) {const image = hotsEmojiImage(emoji); image.loading = 'lazy'; button.replaceChildren(image);}
    tile.append(button);
    if (item) {
      button.dataset.mediaFavoriteKey = mediaFavoriteKey(item);
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-keyshortcuts', 'Shift+F10');
    }
    return tile;
  };

  const favoriteItemFromControl = (control) => {
    const id = String(control?.dataset.favoriteId || '');
    if (!id) return null;
    const known = giphyResults.get(id) || favoriteMedia.get(id);
    if (known) return known;
    if (id.startsWith('emoji:')) {
      try {return emojiFavoriteItem(decodeURIComponent(id.slice(6)));} catch {return null;}
    }
    if (id.startsWith('takt:')) return heroFavoriteItem(id);
    const media = control.closest('.provider-media')?.querySelector('[data-open-media]');
    if (!media?.dataset.mediaUrl) return null;
    return {
      id,
      title: media.dataset.mediaTitle || 'GIF',
      url: media.dataset.mediaUrl,
      previewUrl: media.dataset.mediaPreviewUrl || media.dataset.mediaUrl,
      kind: media.dataset.mediaKind === 'sticker' ? 'sticker' : 'gif',
      width: Number(media.dataset.mediaWidth) || null,
      height: Number(media.dataset.mediaHeight) || null,
      analytics: '',
    };
  };

  const syncFavoriteMessageMenu = () => {
    if (!menuMessage?.media?.provider_id) return;
    const label = messageMenu.querySelector('[data-menu-favorite-label]');
    if (label) label.textContent = favoriteMedia.has(mediaFavoriteKey(menuMessage.media))
      ? tr('Убрать из избранного', 'Remove from favorites') : tr('В избранное', 'Add to favorites');
  };

  const syncFavoriteButtons = (providerId) => {
    syncFavoriteMessageMenu();
    const active = favoriteMedia.has(String(providerId));
    app.querySelectorAll(`[data-favorite-id="${providerId}"]`).forEach((button) => {
      button.classList.toggle('is-favorite', active);
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-label', active ? tr('Убрать из избранного', 'Remove from favorites') : tr('В избранное', 'Add to favorites'));
      button.title = button.getAttribute('aria-label');
    });
    if (mediaViewer.open && viewerItems[viewerIndex]?.providerId === String(providerId)) {
      mediaViewerFavorite.classList.toggle('is-favorite', active);
      mediaViewerFavorite.setAttribute('aria-pressed', String(active));
      const label = mediaViewerFavorite.querySelector('span');
      if (label) label.textContent = active ? tr('В избранном', 'Favorited') : tr('В избранное', 'Add to favorites');
    }
  };

  const renderGiphyTiles = (items) => {
    giphyResults = new Map();
    mediaResults.replaceChildren();
    mediaResults.className = `media-results giphy-grid${items.every((item) => item.kind === 'sticker') && items.length ? ' is-stickers' : ''}`;
    items.forEach((item) => {
      if (!item?.previewUrl || !item?.url || !item.id) return;
      const key = mediaFavoriteKey(item);
      giphyResults.set(key, item);
      const tile = make('div', `giphy-tile${item.kind === 'sticker' ? ' is-sticker' : ''}`);
      const button = make('button', 'giphy-option');
      button.type = 'button'; button.dataset.giphyId = key; button.setAttribute('aria-label', item.title || tr('Отправить', 'Send'));
      const image = document.createElement('img');
      image.src = item.catalogPreviewUrl || item.previewUrl; image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
      if (item.width && item.height) image.style.aspectRatio = `${item.width} / ${item.height}`;
      button.dataset.mediaFavoriteKey = key;
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-keyshortcuts', 'Shift+F10');
      button.append(image); tile.append(button); mediaResults.append(tile);
    });
    if (!mediaResults.childElementCount) mediaResults.append(make('p', 'media-empty', tr('Ничего не нашлось', 'Nothing found')));
  };

  const renderGiphyResults = (items, kind) => renderGiphyTiles(items.map((item) => normalizeGiphyItem(item, kind)).filter(Boolean));

  const loadFavoriteMedia = (force = false) => {
    if (favoritesLoaded && !force) return Promise.resolve(favoriteMedia);
    if (favoriteLoadPromise && !force) return favoriteLoadPromise;
    const userId = favoritesUserId;
    const token = ++favoriteRequestToken;
    const promise = requestJson('/api/media/favorites?include=takt&emoji=1').then((payload) => {
      if (token !== favoriteRequestToken || userId !== favoritesUserId) return favoriteMedia;
      const nextFavorites = new Map((payload.favorites || []).map((item) => [mediaFavoriteKey(item), favoriteItem(item)]));
      favoriteMutations.forEach((id) => {
        if (favoriteMedia.has(id)) nextFavorites.set(id, favoriteMedia.get(id));
        else nextFavorites.delete(id);
      });
      favoriteMedia = nextFavorites;
      favoritesLoaded = true;
      const visibleFavoriteIds = new Set([...app.querySelectorAll('[data-favorite-id]')]
        .map((button) => button.dataset.favoriteId).filter(Boolean));
      visibleFavoriteIds.forEach(syncFavoriteButtons);
      syncFavoriteMessageMenu();
      if (mediaTab === 'favorite' && mediaPicker && !mediaPicker.hidden) renderFavoriteResults();
      return favoriteMedia;
    }).finally(() => {
      if (favoriteLoadPromise === promise) favoriteLoadPromise = null;
    });
    favoriteLoadPromise = promise;
    return promise;
  };

  const renderFavoriteResults = () => {
    const query = mediaSearch.value.trim().toLocaleLowerCase(currentLocale);
    const items = [...favoriteMedia.values()].filter((item) => !query || `${item.title} ${item.kind} ${item.id}`.toLocaleLowerCase(currentLocale).includes(query));
    const emojis = items.filter((item) => item.kind === 'emoji');
    const media = items.filter((item) => item.kind !== 'emoji');
    renderGiphyTiles(media);
    const mediaGrid = make('div', 'giphy-grid favorite-media-grid');
    while (mediaResults.firstChild) mediaGrid.append(mediaResults.firstChild);
    mediaResults.className = 'media-results favorite-results';
    if (emojis.length) {
      const section = make('section', 'emoji-section');
      section.append(make('h3', 'emoji-section-title', tr('Эмодзи', 'Emoji')));
      const grid = make('div', 'emoji-grid');
      emojis.forEach((item) => grid.append(emojiFavoriteTile(item.id)));
      section.append(grid); mediaResults.append(section);
    }
    if (media.length) mediaResults.append(mediaGrid);
    giphyAttribution.hidden = !media.some((item) => item.provider !== 'takt');
    if (!items.length) {
      const empty = make('div', 'media-empty favorite-empty');
      empty.innerHTML = iconMarkup('star');
      empty.append(make('strong', '', query ? tr('В избранном ничего не найдено', 'Nothing found in favorites') : tr('Здесь появятся любимые эмодзи, GIF и стикеры', 'Favorite emoji, GIFs and stickers will appear here')));
      mediaResults.replaceChildren(empty);
    }
  };

  const toggleMediaFavorite = async (item) => {
    if (!item?.id) return;
    const id = mediaFavoriteKey(item);
    if (favoriteMutations.has(id)) return;
    const accountVersion = favoritesAccountVersion;
    const sameAccount = () => accountVersion === favoritesAccountVersion;
    try { await loadFavoriteMedia(); }
    catch (error) { if (sameAccount()) showToast(error.message); return; }
    if (!sameAccount() || favoriteMutations.has(id)) return;
    const previous = favoriteMedia.get(id) || null;
    favoriteMutations.add(id);
    if (previous) favoriteMedia.delete(id); else favoriteMedia.set(id, item);
    syncFavoriteButtons(id);
    if (mediaTab === 'favorite' && mediaPicker && !mediaPicker.hidden) renderFavoriteResults();
    const provider = item.provider === 'takt' ? 'takt' : 'giphy';
    const endpoint = item.kind === 'emoji' ? '/api/emoji/favorites' : `/api/media/favorites/${provider}/${encodeURIComponent(item.id)}`;
    const body = item.kind === 'emoji' ? JSON.stringify({emoji: item.id}) : undefined;
    try {
      if (previous) await requestJson(endpoint, { method: 'DELETE', ...(body ? {body} : {}) });
      else {
        const payload = await requestJson(endpoint, {
          method: 'PUT',
          body: body || JSON.stringify({ kind: item.kind, url: item.url, preview_url: item.previewUrl || item.url, title: String(item.title || '').slice(0, 160), width: item.width, height: item.height }),
        });
        if (!sameAccount()) return;
        favoriteMedia.set(id, favoriteItem(payload.favorite));
      }
      if (!sameAccount()) return;
      syncFavoriteButtons(id);
    } catch (error) {
      if (!sameAccount()) return;
      if (previous) favoriteMedia.set(id, previous); else favoriteMedia.delete(id);
      syncFavoriteButtons(id);
      if (mediaTab === 'favorite' && mediaPicker && !mediaPicker.hidden) renderFavoriteResults();
      showToast(error.message);
    } finally { if (sameAccount()) favoriteMutations.delete(id); }
  };

  const bindMediaFavoriteGestures = () => {
    const selector = '[data-media-favorite-key]';
    let hold = null;
    let menu = null;
    let trigger = null;
    let suppressed = null;
    const clearHold = () => { if (hold) clearTimeout(hold.timer); hold = null; };
    const close = (restoreFocus = false) => {
      const previous = trigger;
      menu?.remove(); menu = null; trigger = null;
      if (restoreFocus && previous?.isConnected && !mediaPicker.hidden) previous.focus({ preventScroll: true });
    };
    const open = (control, point = null) => {
      clearHold(); close();
      if (!control?.isConnected || mediaPicker.hidden || mediaPicker.dataset.closing) return;
      const key = control.dataset.mediaFavoriteKey;
      const item = favoriteItemFromControl({ dataset: { favoriteId: key }, closest: value => control.closest(value) });
      if (!item) return;
      const accountVersion = favoritesAccountVersion;
      trigger = control;
      menu = make('div', 'media-favorite-menu');
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', tr('Избранное', 'Favorites'));
      const action = make('button', 'media-favorite-menu-action', favoriteMedia.has(key)
        ? tr('Убрать из избранного', 'Remove from favorites') : tr('В избранное', 'Add to favorites'));
      action.type = 'button'; action.setAttribute('role', 'menuitem');
      action.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation(); close(true);
        if (accountVersion === favoritesAccountVersion) void toggleMediaFavorite(item);
      });
      menu.append(action); app.append(menu);
      const bounds = control.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
      const width = viewport?.width || window.innerWidth, height = viewport?.height || window.innerHeight;
      const size = menu.getBoundingClientRect();
      const x = point?.x ?? bounds.left;
      const y = point?.y ?? bounds.top - size.height - 6;
      menu.style.left = `${Math.max(left + 8, Math.min(x, left + width - size.width - 8))}px`;
      menu.style.top = `${Math.max(top + 8, Math.min(y, top + height - size.height - 8))}px`;
      action.focus({ preventScroll: true });
    };
    mediaResults.addEventListener('pointerdown', event => {
      suppressed = null;
      if (hold) { clearHold(); return; }
      if (!['touch', 'pen'].includes(event.pointerType) || event.button !== 0 || event.isPrimary === false) return;
      const control = event.target.closest(selector);
      if (!control) return;
      hold = { id: event.pointerId, x: event.clientX, y: event.clientY, control, timer: setTimeout(() => {
        suppressed = { control, until: Date.now() + 1200 };
        open(control);
      }, 480) };
    }, { passive: true });
    document.addEventListener('pointermove', event => {
      if (hold && event.pointerId === hold.id && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) clearHold();
    }, { passive: true });
    for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, clearHold, { passive: true });
    mediaResults.addEventListener('click', event => {
      if (suppressed && Date.now() < suppressed.until && event.target.closest(selector) === suppressed.control) {
        event.preventDefault(); event.stopImmediatePropagation(); suppressed = null;
      }
    }, true);
    mediaResults.addEventListener('contextmenu', event => {
      const control = event.target.closest(selector);
      if (!control) return;
      event.preventDefault(); event.stopPropagation();
      if (menu && trigger === control) return;
      open(control, event.pointerType === 'touch' ? null : { x: event.clientX, y: event.clientY });
    });
    mediaResults.addEventListener('keydown', event => {
      if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
      const control = event.target.closest(selector);
      if (!control) return;
      event.preventDefault(); event.stopPropagation(); open(control);
    });
    document.addEventListener('keydown', event => {
      if (!menu) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(true); }
      else if (event.key === 'Tab') close(true);
    }, true);
    document.addEventListener('pointerdown', event => {
      if (hold && event.pointerId !== hold.id) clearHold();
      if (menu && !menu.contains(event.target)) close();
    }, true);
    mediaResults.addEventListener('scroll', () => { clearHold(); close(); }, { passive: true });
    for (const type of ['blur', 'pagehide', 'resize']) window.addEventListener(type, () => { clearHold(); close(); });
    window.visualViewport?.addEventListener('resize', () => { clearHold(); close(); });
    new MutationObserver(() => {
      if (mediaPicker.hidden || mediaPicker.dataset.closing || (trigger && !trigger.isConnected)) { clearHold(); close(); }
    }).observe(mediaPicker, { attributes: true, attributeFilter: ['hidden', 'data-closing'], childList: true, subtree: true });
  };

  const loadGiphyResults = async () => {
    const token = ++mediaRequestToken;
    const requestedTab = mediaTab;
    mediaResults.className = 'media-results is-loading';
    mediaResults.replaceChildren(make('p', 'media-empty', tr('Загружаем каталог…', 'Loading catalog…')));
    try {
      mediaConfig ||= await requestJson('/api/media/config');
      if (!mediaConfig.enabled) throw new Error(tr('Каталог GIPHY пока не подключён', 'The GIPHY catalog is not connected yet'));
      const query = mediaSearch.value.trim().slice(0, 50);
      const parameters = new URLSearchParams({ kind: requestedTab === 'sticker' ? 'sticker' : 'gif', lang: currentLocale });
      if (query) parameters.set('q', query);
      const data = await requestJson(`/api/media/giphy?${parameters}`);
      if (token !== mediaRequestToken || mediaTab !== requestedTab) return;
      renderGiphyResults(Array.isArray(data.data) ? data.data : [], requestedTab);
    } catch (error) {
      if (token !== mediaRequestToken || mediaTab !== requestedTab) return;
      mediaResults.className = 'media-results';
      mediaResults.replaceChildren(make('p', 'media-empty', error.message));
    }
  };

  const renderMediaPicker = () => {
    mediaTabs.forEach((tab) => {
      const active = tab.dataset.mediaTab === mediaTab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    const localStickers = mediaTab === 'sticker' && stickerSource === 'heroes';
    const providerTab = ['gif', 'favorite'].includes(mediaTab) || (mediaTab === 'sticker' && !localStickers);
    emojiCategories.hidden = mediaTab !== 'emoji';
    giphyAttribution.hidden = !providerTab;
    stickerSources.hidden = mediaTab !== 'sticker';
    stickerSources.querySelectorAll('[data-sticker-source]').forEach((button) => {
      const active = button.dataset.stickerSource === stickerSource;
      button.classList.toggle('is-active', active); button.setAttribute('aria-pressed', String(active));
    });
    mediaSearch.placeholder = mediaTab === 'favorite'
      ? tr('Поиск в избранном', 'Search favorites')
      : mediaTab === 'sticker' ? tr('Найти стикер', 'Find sticker')
      : providerTab ? tr('Найти GIF', 'Find GIF') : tr('Найти эмодзи', 'Find emoji');
    if (mediaTab === 'hots' || localStickers) {
      ++mediaRequestToken;
      if (localStickers) renderHeroStickers(); else renderHotsResults();
    } else if (mediaTab === 'favorite') {
      ++mediaRequestToken;
      const requestedTab = mediaTab;
      mediaResults.className = 'media-results is-loading';
      mediaResults.replaceChildren(make('p', 'media-empty', tr('Загружаем избранное…', 'Loading favorites…')));
      void loadFavoriteMedia().then(() => {
        if (mediaTab === requestedTab && mediaPicker && !mediaPicker.hidden) renderFavoriteResults();
      }).catch((error) => {
        if (mediaTab === requestedTab && mediaPicker && !mediaPicker.hidden) mediaResults.replaceChildren(make('p', 'media-empty', error.message));
      });
    } else if (providerTab) void loadGiphyResults();
    else { ++mediaRequestToken; renderEmojiCategories(); renderEmojiResults(); }
  };

  const openMediaPicker = (tab = 'emoji') => {
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    if (chat?.read_only || chat?.feed_key) return;
    mediaTab = ['emoji', 'hots', 'gif', 'sticker', 'favorite'].includes(tab) ? tab : 'emoji';
    dismissMobileKeyboard();
    hidePopover(attachmentPopover);
    showPopover(mediaPicker);
    renderMediaPicker();
    if (!mobileLayoutPreference.matches) window.setTimeout(() => mediaSearch.focus(), 40);
  };

  const sendGiphyMedia = async (item) => {
    if (!item || !activeChatId) return;
    const chatId = Number(activeChatId);
    const chat = serverState?.chats?.find((entry) => Number(entry.id) === chatId);
    if (chat?.read_only || chat?.feed_key) return;
    hidePopover(mediaPicker);
    const clientId = crypto.randomUUID();
    const media = {
      provider: 'giphy', provider_id: item.id, kind: item.kind, url: item.url,
      preview_url: item.previewUrl || item.url, title: item.title || '', width: item.width, height: item.height,
    };
    await enqueueOutboxItem({
      clientId, userId: Number(serverState.current_user.id), chatId, type: 'media',
      body: item.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF', media,
      mediaPayload: {
        provider: 'giphy', provider_id: item.id, kind: item.kind, url: item.url,
        preview_url: item.previewUrl || item.url, title: String(item.title || '').slice(0, 160),
        width: item.width, height: item.height,
      },
      createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0,
    });
    if (typeof item.analytics === 'string' && /^https:\/\/[^/]*\.giphy\.com\//i.test(item.analytics)) void fetch(item.analytics, { mode: 'no-cors', keepalive: true }).catch(() => {});
    if (!mobileLayoutPreference.matches) messageInput.focus();
  };

  const sendHeroSticker = async (id) => {
    const hero = hotsCatalog?.heroes.find((item) => item.id === id);
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    if (!hero || !chat || chat.read_only || chat.feed_key) return;
    const media = hotsSticker(hero);
    hidePopover(mediaPicker);
    await enqueueOutboxItem({
      clientId: crypto.randomUUID(), userId: Number(serverState.current_user.id), chatId: Number(activeChatId), type: 'media',
      body: tr('Стикер', 'Sticker'), media, mediaPayload: {provider: 'takt', provider_id: media.provider_id, kind: 'sticker'},
      createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0,
    });
    if (!mobileLayoutPreference.matches) messageInput.focus();
  };
  const sendCatalogMedia = (item) => {
    if (item?.provider === 'takt') {
      const hero = hotsCatalog?.heroes.find((entry) => `hots-${entry.id}` === item.id);
      return hero ? sendHeroSticker(hero.id) : undefined;
    }
    return sendGiphyMedia(item);
  };

  const formatReminder = (value) => {
    if (!value) return '';
    if (value.startsWith('next-session:')) return tr('при следующем открытии Такта', 'when Takt opens again');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(currentLocale, {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    }).format(date);
  };

  const reminderFromOption = (option) => {
    const now = new Date();
    const label = option.querySelector('strong')?.textContent || tr('позже', 'later');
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
    ++startupViewGeneration;
    cancelStartupJson();
    stateCommittedSequence = ++stateRequestSequence;
    startupCache?.clear(serverState?.current_user?.id ?? null);
    if (cachedStartupPending) {
      cachedStartupPending = false;
      serverState = null;
      activeChatId = null;
      ++chatRequestToken;
      clearConversationViewCache(); conversationCache.clear(); conversationCacheUserId = null;
      renderNoActiveChat();
    }
    accountSecurityUI?.reset();
    cancelVoiceRecording();
    outboxSessionPaused = true;
    app.classList.add('is-locked');
    if (!authDialog.open) openAppDialog(authDialog);
    completeInitialBoot();
  };

  const hideAuth = () => {
    app.classList.remove('is-locked');
    if (authDialog.open) authDialog.close();
    authError.hidden = true;
    window.TaktNativeAppState?.persistSession?.();
  };

  const handleStartupFailure = (error) => {
    // Only the session endpoint or an actual 401 may ask for credentials.
    // Network/storage failures must not masquerade as a signed-out session.
    if (authDialog.open) return;
    console.error('Takt startup failed', error);
    if (cachedStartupPending && serverState?.current_user) {
      completeInitialBoot();
      syncStartupConnection();
      return;
    }
    beginInitialBoot();
    const message = document.createElement('p');
    const genericMessage = tr('Не удалось загрузить приложение. Проверьте подключение и повторите попытку.', 'Could not load the app. Check your connection and try again.');
    const nativeReason = document.documentElement?.dataset?.appShell === 'native' && error instanceof Error
      ? String(error.message || '').trim().slice(0, 240)
      : '';
    message.textContent = nativeReason ? `${genericMessage} ${nativeReason}` : genericMessage;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.dataset.action = 'retry-startup';
    retry.textContent = tr('Повторить', 'Retry');
    bootScreen?.replaceChildren(message, retry);
  };

  const setAuthMode = (mode) => {
    if (mode !== authMode && (mode === 'recover' || authMode === 'recover')) authForm.elements.password.value = '';
    authMode = mode;
    authForm.querySelectorAll('[data-auth-mode]').forEach((button) => button.classList.toggle('is-active', button.dataset.authMode === mode));
    app.querySelector('#auth-title').textContent = mode === 'recover' ? tr('Восстановить доступ', 'Recover account') : mode === 'register' ? tr('Создать аккаунт', 'Create account') : tr('Войти в Такт', 'Sign in to Takt');
    app.querySelector('[data-auth-name]').hidden = mode !== 'register';
    app.querySelector('[data-auth-submit]').textContent = mode === 'recover' ? tr('Восстановить и войти', 'Recover and sign in') : mode === 'register' ? tr('Создать аккаунт', 'Create account') : tr('Войти', 'Sign in');
    authForm.elements.password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    const recovery = mode === 'recover';
    app.querySelector('[data-auth-recovery]').hidden = !recovery;
    app.querySelector('[data-auth-recover-link]').hidden = recovery || hostedAuth;
    app.querySelector('[data-auth-password-label]').textContent = recovery ? tr('Новый пароль', 'New password') : tr('Пароль', 'Password');
    authForm.elements.recovery_code.disabled = !recovery;
    authForm.elements.recovery_code.required = recovery;
    if (!recovery) authForm.elements.recovery_code.value = '';
    authForm.scrollTop = 0;
    authError.hidden = true;
  };

  const syncStartupConnection = () => renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
  const restoreCachedStartup = async () => {
    const generation = startupViewGeneration;
    const state = await startupCache?.load();
    if (!state || serverState || authDialog.open || generation !== startupViewGeneration) return false;
    serverState = window.taktNativeNormalizeApiUrls?.(state) || state;
    cachedStartupPending = true;
    cachedStartupLocalReady = false;
    outboxSessionPaused = true;
    syncCurrentUserUI(serverState.current_user);
    switchView(currentView);
    syncAttentionIndicator(); syncTabNotification();
    renderNoActiveChat();
    const viewport = readConversationViewport(state.current_user.id);
    if (viewport && state.chats.some((chat) => Number(chat.id) === Number(viewport.chatId))) {
      activeChatId = Number(viewport.chatId); pendingConversationViewport = viewport;
    }
    completeInitialBoot();
    syncStartupConnection();
    const current = () => cachedStartupPending && generation === startupViewGeneration
      && Number(serverState?.current_user?.id) === Number(state.current_user.id);
    const drafts = Promise.all([restoreOutbox(), restoreComposerDrafts()]).then(() => null, (error) => error);
    await waitForClientOperation(hydrateConversationCache(state.current_user.id, state.chats, { priorityChatId: Number(activeChatId) || 0 }));
    if (!current()) return false;
    if (activeChatId) void openChat(activeChatId, false, !window.matchMedia('(max-width: 820px)').matches).catch(() => {});
    const error = await waitForClientOperation(drafts);
    if (error) throw error;
    if (!current()) return false;
    cachedStartupLocalReady = true;
    if (activeChatId) applyDraft(activeChatId);
    syncComposerState();
    return true;
  };

  const establishFrontendSession = async () => {
    const sessionData = await requestStartupJson('/api/session');
    hostedAuth = Boolean(sessionData.hosted_auth);
    app.querySelector('[data-action="account-security"]').hidden = hostedAuth;
    app.querySelector('[data-auth-recover-link]').hidden = hostedAuth || authMode === 'recover';
    if (demoAuth) demoAuth.hidden = !sessionData.demo_available;
    if (!sessionData.authenticated) {
      csrfToken = '';
      if (sessionData.session_revoked) {
        if (!hostedAuth) setAuthMode('login');
        app.querySelector('[data-renew-session]').hidden = !hostedAuth;
        app.querySelector('[data-auth-submit]').hidden = hostedAuth;
        authError.textContent = tr('Этот сеанс завершён. Войдите заново, чтобы продолжить.', 'This session was ended. Sign in again to continue.');
        authError.hidden = false;
      }
      showAuth();
      return false;
    }
    csrfToken = sessionData.csrf_token || '';
    app.querySelector('[data-renew-session]').hidden = true;
    app.querySelector('[data-auth-submit]').hidden = false;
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

  const closeReadInboxItems = (chatId, readThrough) => {
    for (const item of serverState?.inbox || []) {
      if (item.chat_id === chatId && item.status === 'active' && Number(item.message_id || 0) <= readThrough) item.status = 'done';
    }
    syncAttentionIndicator();
  };

  const renderInbox = () => {
    list.removeAttribute('aria-busy');
    const allItems = serverState?.inbox || [];
    const activeItems = allItems.filter((item) => item.status === 'active');
    const laterItems = allItems.filter((item) => item.status === 'later');
    const items = currentInboxFilter === 'later'
      ? laterItems
      : activeItems.filter((item) => currentInboxFilter === 'all' || item.kind === currentInboxFilter);
    const retainedAvatars = captureListAvatars('.inbox-card');
    const nextCards = [];
    const selectedChatId = activeChatId || items[0]?.chat_id;
    items.forEach((item) => {
      const card = make('article', `inbox-card${item.chat_id === selectedChatId ? ' is-active' : ''}`);
      card.tabIndex = 0;
      if (Number(item.chat_id) === Number(activeChatId)) card.setAttribute('aria-current', 'true');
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
      emptyIcon.innerHTML = iconMarkup(currentInboxFilter === 'later' ? 'bell' : 'inbox');
      const isCaughtUp = currentInboxFilter === 'all' && activeItems.length === 0;
      empty.append(
        emptyIcon,
        make('strong', '', isCaughtUp ? tr('Новых входящих нет', 'No new messages') : tr('Здесь пока пусто', 'Nothing here yet')),
        make('p', '', isCaughtUp
          ? tr('Новые сообщения появятся здесь и исчезнут после прочтения.', 'New messages appear here and leave after you read them.')
          : currentInboxFilter === 'later' ? tr('Отложенные сообщения появятся в этом разделе.', 'Reminded messages will appear here.') : tr('Для этого фильтра нет сообщений.', 'There are no messages for this filter.'))
      );
      nextCards.push(empty);
    }
    list.replaceChildren(...nextCards);
    attention.hidden = true;
    filterRow.hidden = activeItems.length === 0 && laterItems.length === 0;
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
    status.classList.toggle('is-typing', state.typing);
    status.textContent = state.text;
    if (!state.typing) return;
    const dots = status.ownerDocument.createElement('span');
    dots.className = 'chat-header-typing-dots';
    dots.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 3; index += 1) dots.append(status.ownerDocument.createElement('i'));
    status.append(dots);
  };

  const syncChatCardStatus = (chatId) => {
    const chat = serverState?.chats.find((item) => Number(item.id) === Number(chatId));
    const card = list.querySelector(`.view-card[data-chat-id="${Number(chatId)}"]`);
    if (!chat || !card) return;
    const state = chatListStatus(chat);
    card.classList.toggle('is-peer-composing', state.typing);
    const status = card.querySelector('[data-chat-status]');
    if (status) renderChatCardStatus(status, state);
    const dot = card.querySelector('.avatar .online-dot');
    if (dot) dot.hidden = chat.kind !== 'direct' || !chat.online;
  };

  const feedChatListFallback = new Map();
  const feedChatListKey = (key) => {
    const userId = Number(serverState?.current_user?.id);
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
    if (currentView === 'chats') renderChats();
    return persisted;
  };
  const chatShownInChats = (chat) => !chat.feed_key || feedShownInChats(chat.feed_key);

  const renderChats = () => {
    list.removeAttribute('aria-busy');
    syncAttentionIndicator();
    list.hidden = false;
    const chats = (serverState?.chats || []).filter(chatShownInChats);
    const existingCards = new Map([...list.querySelectorAll(':scope > .view-card[data-chat-id]')]
      .map((card) => [String(card.dataset.chatId), card]));
    const retainedAvatars = captureListAvatars('.view-card');
    if (!chats.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('chat')}</span><strong>${tr('Пока нет чатов', 'No chats yet')}</strong><p>${tr('Нажмите кнопку нового чата сверху и найдите человека по логину.', 'Use the new chat button above to find someone by username.')}</p>`;
      list.replaceChildren(empty);
      return;
    }
    const cards = chats.map((chat) => {
      const listStatus = chat.saved ? null : chatListStatus(chat);
      const card = make('article', `view-card${chat.saved ? ' is-saved' : ''}${chat.id === activeChatId ? ' is-active' : ''}${chat.unread_count ? ' has-unread' : ''}${chat.feed_key || chat.notification_mode === 'muted' ? ' has-quiet-unread' : ''}${listStatus?.typing ? ' is-peer-composing' : ''}`);
      card.tabIndex = 0;
      card.dataset.chatId = chat.id;
      if (Number(chat.id) === Number(activeChatId)) card.setAttribute('aria-current', 'true');
      card.dataset.kind = chat.kind;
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
        heading.append(make('time', '', formatTime(chat.updated_at)));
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
      const existing = existingCards.get(String(chat.id));
      if (!existing) return card;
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
    list.removeAttribute('aria-busy');
    list.hidden = false;
    const spaces = (serverState?.chats || []).filter((chat) => chat.kind === 'group' && !chat.feed_key);
    const retainedAvatars = captureListAvatars('.view-card');
    if (!spaces.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('grid')}</span><strong>${tr('Пока нет групп', 'No groups yet')}</strong><p>${tr('Создайте группу — она появится здесь без отдельной сложной настройки.', 'Create a group and it will appear here without extra setup.')}</p>`;
      list.replaceChildren(empty); return;
    }
    const cards = spaces.map((space) => {
      const card = make('article', `view-card${space.id === activeChatId ? ' is-active' : ''}`);
      card.tabIndex = 0; card.dataset.chatId = space.id;
      if (Number(space.id) === Number(activeChatId)) card.setAttribute('aria-current', 'true');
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
    list.replaceChildren(...cards);
  };

  const renderFeeds = () => {
    list.removeAttribute('aria-busy');
    list.hidden = false;
    const feeds = serverState?.feeds || [];
    const intro = make('p', 'feed-catalog-intro', tr('Новые публикации появляются автоматически.', 'New posts arrive automatically.'));
    const cards = feeds.map((feed) => {
      const subscribed = Boolean(feed.subscribed);
      const chat = subscribed ? serverState?.chats.find((item) => Number(item.id) === Number(feed.chat_id)) : null;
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
      button.disabled = feedSubscriptionsPending.has(`${serverState?.current_user?.id}:${feed.key}`);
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
    const userId = Number(serverState?.current_user?.id);
    if (!userId) return;
    const pendingKey = `${userId}:${key}`;
    if (feedSubscriptionsPending.has(pendingKey)) return;
    const navigationEpoch = historyNavigationEpoch;
    feedSubscriptionsPending.add(pendingKey);
    if (currentView === 'feeds') renderFeeds();
    try {
      const payload = await requestJson(`/api/feeds/${key}/subscribe`, { method: 'POST', body: '{}' });
      if (Number(serverState?.current_user?.id) !== userId) return;
      await loadState(false);
      if (Number(serverState?.current_user?.id) !== userId) return;
      if (payload.chat?.id && currentView === 'feeds' && historyNavigationEpoch === navigationEpoch) await navigateToChat(Number(payload.chat.id));
    } catch (error) { if (Number(serverState?.current_user?.id) === userId) showToast(error.message); }
    finally {
      feedSubscriptionsPending.delete(pendingKey);
      if (currentView === 'feeds' && Number(serverState?.current_user?.id) === userId) renderFeeds();
    }
  };

  const renderCalls = () => {
    list.removeAttribute('aria-busy');
    list.hidden = false;
    list.replaceChildren();
    const calls = serverState?.calls || [];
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

  const syncNavigationSemantics = () => {
    const settingsOpen = mobileLayoutPreference.matches && (!profilePopover.hidden || settingsDialog.open);
    const update = (button, active) => {
      if (!button) return;
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    };
    app.querySelectorAll('[data-view]').forEach(button => update(button,
      !settingsOpen && !pinterestActive && button.dataset.view === currentView));
    update(app.querySelector('.mobile-settings-button'), settingsOpen);
    update(pinterestEntry, pinterestActive && !settingsOpen);
  };

  const switchView = (view) => {
    const viewChanged = currentView !== view;
    currentView = view;
    listHeader.dataset.listView = view;
    app.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', !pinterestActive && button.dataset.view === view));
    syncNavigationSemantics();
    const views = staticViews();
    app.querySelector('.list-panel').setAttribute('aria-label', view === 'inbox' ? tr('Входящие', 'Inbox') : view === 'chats' ? tr('Чаты', 'Chats') : views[view]?.title || tr('Раздел', 'Section'));
    if (view === 'inbox') {
      title.textContent = tr('Входящие', 'Inbox'); eyebrow.textContent = tr('Новые сообщения', 'New messages');
      renderInbox();
    } else if (view === 'chats') {
      title.textContent = tr('Чаты', 'Chats'); eyebrow.textContent = tr('Все разговоры', 'All conversations');
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderChats();
    } else if (view === 'spaces') {
      title.textContent = views.spaces.title; eyebrow.textContent = views.spaces.eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderSpaces();
    } else if (view === 'feeds') {
      title.textContent = views.feeds.title; eyebrow.textContent = views.feeds.eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderFeeds();
    } else {
      title.textContent = views[view].title; eyebrow.textContent = views[view].eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderCalls();
    }
    if (viewChanged) {
      animateCollection(list);
      playMotion(listHeader.firstElementChild, [
        { opacity: .55, transform: 'translateY(3px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 160 });
    }
  };

  const applyAdaptiveMediaSize = (figure, rawWidth, rawHeight, { sticker = false } = {}) => {
    if (figure.dataset.mediaSized === 'true') return;
    const width = Number(rawWidth);
    const height = Number(rawHeight);
    const hasNaturalSize = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
    const image = !sticker && figure.classList.contains('attachment-image');
    const maxPreviewWidth = sticker ? 240 : image && hasNaturalSize ? 380 : 340;
    const maxPreviewHeight = sticker ? 280 : image && hasNaturalSize ? 380 : 420;
    const previewScale = hasNaturalSize
      ? Math.min(1, maxPreviewWidth / width, maxPreviewHeight / height)
      : 1;
    const fallbackRatio = figure.classList.contains('attachment-video') ? 16 / 9 : 1;
    // Keep fractional pixels: rounding a narrow panorama to 1px must not turn
    // its reserved height into thousands of pixels through the natural ratio.
    const previewWidth = hasNaturalSize ? Math.max(1, width * previewScale) : maxPreviewWidth;
    const previewHeight = hasNaturalSize ? Math.max(1, height * previewScale) : maxPreviewWidth / fallbackRatio;
    const previewRatio = previewWidth / previewHeight;
    figure.style.setProperty('--media-preview-width', `${previewWidth}px`);
    figure.dataset.mediaPreviewWidth = String(previewWidth);
    const bubbleStack = figure.closest('.message-bubble-stack');
    if (!figure.closest('.message-media-album')) bubbleStack?.style.setProperty('--media-preview-width', `${previewWidth}px`);
    figure.style.setProperty('--media-aspect-ratio', String(previewRatio));
    figure.dataset.mediaAspectRatio = String(previewRatio);
    if (hasNaturalSize) {
      figure.dataset.mediaNaturalWidth = String(width);
      figure.dataset.mediaNaturalHeight = String(height);
    }
    figure.dataset.mediaSized = 'true';
  };

  const prepareAdaptiveMedia = (figure, message, options = {}) => {
    const key = mediaDimensionKey(message);
    const cached = mediaPreviewLayoutCache.get(key);
    if (cached) {
      figure.style.setProperty('--media-preview-width', `${cached.width}px`);
      figure.style.setProperty('--media-aspect-ratio', String(cached.ratio));
      figure.dataset.mediaPreviewWidth = String(cached.width);
      figure.dataset.mediaAspectRatio = String(cached.ratio);
      figure.dataset.mediaSized = 'true';
      return;
    }
    const dimensions = knownMediaDimensions(message);
    applyAdaptiveMediaSize(figure, dimensions?.width, dimensions?.height, options);
    if (key) mediaPreviewLayoutCache.set(key, {
      width: Number(figure.dataset.mediaPreviewWidth), ratio: Number(figure.dataset.mediaAspectRatio),
    });
  };

  const discoverAdaptiveMedia = (figure, message, rawWidth, rawHeight, options = {}) => {
    // A low-resolution provider thumbnail is not the size of the original.
    if (!options.preview) learnMediaDimensions(message, rawWidth, rawHeight);
    figure.dataset.mediaDiscovered = 'true';
  };

  const attachmentDownloadUrl = (value) => {
    const url = new URL(value, location.href);
    if (url.origin === location.origin || (url.protocol === 'takt-api:' && url.hostname === 'localhost')
      || (['http:', 'https:'].includes(url.protocol) && url.hostname === 'takt-api.localhost')) url.searchParams.set('download', '1');
    return url.href;
  };

  const attachmentUploadState = (attachment) => {
    const state = String(attachment?.upload_state || '');
    if (!['queued', 'uploading', 'sent', 'failed'].includes(state)) return null;
    const progress = Math.max(0, Math.min(99, Number(attachment.upload_progress || 0)));
    const label = state === 'sent' ? tr('Загружено', 'Uploaded')
      : state === 'failed' ? tr('Ошибка загрузки', 'Upload failed')
        : state === 'queued' ? tr('Ожидает загрузки', 'Waiting to upload')
          : `${tr('Загрузка', 'Uploading')} · ${progress}%`;
    const badge = make('span', `message-attachment-upload-state is-${state}`, state === 'sent' ? '✓' : state === 'failed' ? '!' : state === 'queued' ? '…' : `${progress}%`);
    badge.dataset.attachmentUploadState = '';
    badge.setAttribute('aria-label', label); badge.title = label;
    return badge;
  };

  const appendAttachmentUploadState = (element, attachment) => {
    const badge = attachmentUploadState(attachment);
    if (badge) element.append(badge);
    return element;
  };

  const revealedSpoilers = new Set();
  const spoilerKey = (attachment) => String(attachment.id || attachment.url || '');
  const concealedSpoiler = (attachment) => Boolean(attachment?.spoiler && !revealedSpoilers.has(spoilerKey(attachment)));
  const applyMediaSpoiler = (figure, attachment) => {
    if (!concealedSpoiler(attachment)) return figure;
    figure.classList.add('is-spoiler');
    const open = figure.querySelector('.message-media-open, .shared-preview');
    if (open) open.disabled = true;
    const cover = make('button', 'media-spoiler-cover');
    cover.type = 'button';
    cover.setAttribute('aria-label', tr('Спойлер. Показать фото', 'Spoiler. Reveal photo'));
    const label = make('span', 'media-spoiler-label');
    label.innerHTML = iconMarkup('shield');
    label.append(make('span', '', tr('Спойлер', 'Spoiler')));
    cover.append(label);
    cover.addEventListener('click', (event) => {
      event.stopPropagation();
      revealedSpoilers.add(spoilerKey(attachment));
      if (revealedSpoilers.size > 2048) revealedSpoilers.delete(revealedSpoilers.values().next().value);
      figure.classList.remove('is-spoiler');
      if (open) open.disabled = false;
      figure.classList.add('is-spoiler-revealing');
      cover.remove();
      figure.querySelector('.message-media-open, .shared-preview')?.focus({ preventScroll: true });
    });
    figure.append(cover);
    return figure;
  };

  const appendMediaRetry = (figure, message) => {
    const retry = make('button', 'media-load-retry', tr('Повторить загрузку', 'Retry loading'));
    retry.type = 'button';
    retry.addEventListener('click', (event) => {
      event.stopPropagation();
      if (figure.classList.contains('is-preview-retry')) {
        const image = figure.querySelector('img[data-preview-quality="thumb"]');
        if (image?.retryClearPreview) {
          figure.classList.remove('is-preview-retry');
          image.retryClearPreview();
          return;
        }
      }
      releaseObservedMedia(figure);
      figure.querySelectorAll('video').forEach((video) => { video.pause(); video.removeAttribute('src'); video.load(); });
      const replacement = messageAttachment(message);
      if (figure.classList.contains('message-media-album-item')) {
        replacement.classList.add('message-media-album-item');
        replacement.dataset.albumPosition = figure.dataset.albumPosition;
        for (const name of ['--album-item-span', '--album-tile-ratio']) {
          const value = figure.style?.getPropertyValue(name);
          if (value) replacement.style.setProperty(name, value);
        }
      }
      figure.replaceWith(replacement);
    });
    figure.append(retry);
    return figure;
  };

  const messageAttachment = (message) => {
    if (message.deleted || !message.attachment) return null;
    if (message.attachment.kind === 'voice') {
      const player = make('div', 'native-voice');
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = message.attachment.url;
      player.append(audio);
      return appendAttachmentUploadState(player, message.attachment);
    }
    const previewKind = previewableAttachmentKind(message.attachment?.content_type);
    if (previewKind === 'image') {
      const figure = make('figure', 'message-media attachment-image is-loading');
      const open = make('button', 'message-media-open');
      open.type = 'button'; open.dataset.openMedia = ''; open.dataset.mediaUrl = attachmentViewUrl(message.attachment);
      open.dataset.mediaOriginalUrl = message.attachment.url; open.dataset.mediaMime = imageAttachmentType(message.attachment);
      open.dataset.mediaPreviewUrl = attachmentPreviewUrl(message.attachment); open.dataset.mediaKind = 'image';
      open.dataset.mediaTitle = message.attachment.name || tr('Изображение', 'Image');
      open.dataset.mediaDownload = message.attachment.name || 'takt-media';
      open.setAttribute('aria-label', tr('Открыть изображение', 'Open image'));
      const image = attachmentPreviewImage(message.attachment, 'display', (image) => {
        figure.classList.remove('is-loading', 'is-unavailable');
        discoverAdaptiveMedia(figure, message, image.naturalWidth, image.naturalHeight, { preview: true });
      }, (partial) => {
        figure.classList.remove('is-loading');
        figure.classList.add(partial === true ? 'is-preview-retry' : 'is-unavailable');
      });
      if (message.attachment.content_type === 'image/gif') {
        image.dataset.fullMediaUrl = message.attachment.url;
        image.dataset.previewMediaUrl = attachmentPreviewUrl(message.attachment);
        if (!mediaFullObserver) { image.dataset.fullMediaVisible = 'true'; loadFullMediaImage(image); }
        else mediaFullObserver.observe(image);
      }
      prepareAdaptiveMedia(figure, message);
      open.append(image); figure.append(open);
      return appendAttachmentUploadState(appendMediaRetry(applyMediaSpoiler(figure, message.attachment), message), message.attachment);
    }
    if (previewKind === 'video') {
      const figure = make('figure', 'message-media attachment-video is-loading');
      const open = make('button', 'message-media-open');
      open.type = 'button'; open.dataset.openMedia = ''; open.dataset.mediaUrl = attachmentPlaybackUrl(message.attachment);
      open.dataset.mediaOriginalUrl = message.attachment.url;
      open.dataset.mediaPreviewUrl = attachmentPreviewUrl(message.attachment); open.dataset.mediaKind = 'video';
      open.dataset.mediaTitle = message.attachment.name || tr('Видео', 'Video');
      open.dataset.mediaDownload = message.attachment.name || 'takt-video';
      open.dataset.mediaMime = message.attachment.content_type || '';
      open.setAttribute('aria-label', tr('Открыть видео', 'Open video'));
      const image = attachmentPreviewImage(message.attachment, 'display', () => {
        figure.classList.remove('is-loading', 'is-unavailable');
      }, (partial) => {
        figure.classList.remove('is-loading');
        figure.classList.add(partial === true ? 'is-preview-retry' : 'is-unavailable');
      }, (video) => video.addEventListener('loadedmetadata', () =>
        discoverAdaptiveMedia(figure, message, video.videoWidth, video.videoHeight), { once: true }));
      prepareAdaptiveMedia(figure, message);
      const play = make('span', 'video-play-indicator'); play.setAttribute('aria-hidden', 'true');
      const caption = make('span', 'video-preview-meta', `${tr('Видео', 'Video')} · ${formatSize(message.attachment.size)}`);
      caption.title = message.attachment.name || tr('Видео', 'Video');
      open.append(image, play, caption); figure.append(open);
      return appendAttachmentUploadState(appendMediaRetry(applyMediaSpoiler(figure, message.attachment), message), message.attachment);
    }
    const link = make('a', 'file-card');
    link.href = attachmentDownloadUrl(message.attachment.url);
    link.download = message.attachment.name || '';
    link.addEventListener('click', (event) => {
      if (!window.TaktNativeDownloads || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void downloadViewerMedia({ url: message.attachment.url, download: message.attachment.name,
        mime: message.attachment.content_type, kind: 'file' }, link);
    });
    link.innerHTML = `<span>${iconMarkup('file')}</span>`;
    const copy = make('div');
    copy.append(make('strong', '', message.attachment.name), make('small', '', formatSize(message.attachment.size)));
    link.append(copy);
    return appendAttachmentUploadState(link, message.attachment);
  };

  const mediaAlbumLayout = (attachments) => {
    const count = attachments.length;
    const rows = Math.ceil(count / (count === 4 ? 2 : 3));
    const perRow = Math.floor(count / rows);
    const extra = count % rows;
    const layout = [];
    let offset = 0;
    for (let row = 0; row < rows; row++) {
      const size = perRow + (row < extra ? 1 : 0);
      const ratios = attachments.slice(offset, offset + size).map(attachment => Number(attachment.width) / Number(attachment.height))
        .filter(ratio => Number.isFinite(ratio) && ratio > 0);
      const fallback = count === 2 ? .8 : count === 3 ? .76 : count === 4 ? 1.12 : .88;
      const ratio = ratios.length ? Math.max(.68, Math.min(1.7, ratios.reduce((sum, value) => sum + value, 0) / ratios.length)) : fallback;
      for (let item = 0; item < size; item++) layout.push({ span: 6 / size, ratio });
      offset += size;
    }
    return layout;
  };

  const messageAttachmentAlbum = (message) => {
    if (message.deleted || !Array.isArray(message.attachments) || message.attachments.length < 2) return null;
    const album = make('div', `message-media-album media-count-${message.attachments.length}`);
    const layout = mediaAlbumLayout(message.attachments);
    album.classList.toggle('has-video', message.attachments.some(attachment => previewableAttachmentKind(attachment.content_type) === 'video'));
    album.setAttribute('aria-label', currentLocale === 'en'
      ? `${message.attachments.length} media attachments`
      : `Медиагруппа: ${message.attachments.length}`);
    message.attachments.forEach((attachment, index) => {
      const item = messageAttachment({ ...message, attachment, attachments: [] });
      if (!item) return;
      item.classList.add('message-media-album-item');
      item.dataset.albumPosition = String(index);
      item.style.setProperty('--album-item-span', String(layout[index].span));
      item.style.setProperty('--album-tile-ratio', String(layout[index].ratio));
      album.append(item);
    });
    return album.children.length > 1 ? album : null;
  };

  const providerMedia = (message) => {
    if (message.deleted || !message.media?.url) return null;
    const figure = make('figure', `message-media provider-media is-${message.media.kind || 'gif'} is-loading`);
    const open = make('button', 'message-media-open');
    open.type = 'button'; open.dataset.openMedia = ''; open.dataset.mediaUrl = message.media.url;
    open.dataset.mediaPreviewUrl = message.media.preview_url || message.media.url;
    open.dataset.mediaKind = message.media.kind || 'gif'; open.dataset.providerId = mediaFavoriteKey(message.media);
    open.dataset.mediaTitle = message.media.title || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF');
    if (message.media.width) open.dataset.mediaWidth = message.media.width;
    if (message.media.height) open.dataset.mediaHeight = message.media.height;
    open.setAttribute('aria-label', message.media.kind === 'sticker' ? tr('Открыть стикер', 'Open sticker') : tr('Открыть GIF', 'Open GIF'));
    const image = document.createElement('img');
    const previewUrl = message.media.preview_url || '';
    const initialUrl = previewUrl || message.media.url;
    image.alt = message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF';
    image.loading = 'lazy'; image.decoding = 'async'; image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => {
      figure.classList.remove('is-loading', 'is-unavailable');
      image.hidden = false;
      figure.querySelector('.media-unavailable')?.remove();
      discoverAdaptiveMedia(figure, message, image.naturalWidth, image.naturalHeight, {
        preview: Boolean(previewUrl && image.getAttribute('src') !== message.media.url),
      });
    });
    image.addEventListener('error', () => {
      figure.classList.remove('is-loading');
      figure.classList.add('is-unavailable');
      image.hidden = true;
      if (!figure.querySelector('.media-unavailable')) figure.append(make('span', 'media-unavailable', message.media.kind === 'sticker'
        ? tr('Стикер пока не загрузился', 'Sticker is not available yet') : tr('GIF пока не загрузилась', 'GIF is not available yet')));
    });
    image.src = initialUrl;
    prepareAdaptiveMedia(figure, message, { sticker: message.media.kind === 'sticker' });
    open.append(image);
    if ((message.media.kind || 'gif') === 'gif' && message.media.provider_id) {
      const favorite = make('button', 'message-gif-favorite giphy-favorite');
      favorite.type = 'button'; favorite.dataset.favoriteId = String(message.media.provider_id);
      favorite.innerHTML = iconMarkup('star');
      figure.append(open, favorite); syncFavoriteButtons(message.media.provider_id);
    } else figure.append(open);
    if (previewUrl && previewUrl !== message.media.url) {
      image.dataset.fullMediaUrl = message.media.url;
      image.dataset.previewMediaUrl = previewUrl;
      if (!motionPreference.matches) {
        if (message.pending || !mediaFullObserver) { image.dataset.fullMediaVisible = 'true'; loadFullMediaImage(image); }
        else mediaFullObserver.observe(image);
      }
    }
    return figure;
  };

  const mediaItemsIn = (container) => [...container.querySelectorAll('[data-open-media]')].filter(trigger => !trigger.closest('.is-spoiler')).map((trigger) => ({
    trigger,
    url: trigger.dataset.mediaUrl,
    originalUrl: trigger.dataset.mediaOriginalUrl || trigger.dataset.mediaUrl,
    previewUrl: trigger.dataset.mediaPreviewUrl || trigger.dataset.mediaUrl,
    posterUrl: trigger.querySelector('img.video-thumbnail')?.currentSrc || trigger.querySelector('img.video-thumbnail')?.src || '',
    kind: trigger.dataset.mediaKind || 'image',
    title: trigger.dataset.mediaTitle || tr('Медиа', 'Media'),
    providerId: trigger.dataset.providerId || '',
    width: Number(trigger.dataset.mediaWidth) || null,
    height: Number(trigger.dataset.mediaHeight) || null,
    download: trigger.dataset.mediaDownload || '',
    mime: trigger.dataset.mediaMime || '',
  })).filter((item) => item.url);

  const mediaItemsInConversation = () => {
    const visible = mediaItemsIn(messageArea);
    const messages = conversationWindows.get(Number(activeChatId))?.messages;
    if (!messages) return visible;
    return messages.flatMap((message) => {
      if (message.deleted) return [];
      const items = (message.attachments?.length ? message.attachments : [message.attachment].filter(Boolean))
        .filter((attachment) => previewableAttachmentKind(attachment.content_type) && !concealedSpoiler(attachment))
        .map((attachment) => ({ url: previewableAttachmentKind(attachment.content_type) === 'video' ? attachmentPlaybackUrl(attachment) : attachmentViewUrl(attachment),
          originalUrl: attachment.url, previewUrl: attachmentPreviewUrl(attachment),
          posterUrl: previewableAttachmentKind(attachment.content_type) === 'video' ? attachmentPreviewUrl(attachment) : '',
          kind: previewableAttachmentKind(attachment.content_type), title: attachment.name || tr('Медиа', 'Media'),
          width: attachment.width, height: attachment.height, mime: imageAttachmentType(attachment), download: attachment.name || '' }));
      if (message.media) items.push({ url: message.media.url, previewUrl: message.media.preview_url || message.media.url,
        kind: message.media.kind, title: message.media.title || 'GIF', providerId: mediaFavoriteKey(message.media),
        width: message.media.width, height: message.media.height, download: '' });
      return items.map((item) => visible.find((shown) => shown.url === item.url
        && shown.trigger.closest('.message-row')?.dataset.messageId === String(message.id)) || item);
    });
  };

  const viewerFavoriteItem = () => {
    const item = viewerItems[viewerIndex];
    if (!item?.providerId) return null;
    if (item.providerId.startsWith('takt:')) return heroFavoriteItem(item.providerId);
    return {
      id: item.providerId, title: item.title, url: item.url, previewUrl: item.previewUrl,
      kind: item.kind === 'sticker' ? 'sticker' : 'gif', width: item.width, height: item.height,
    };
  };

  const animateViewerMediaFrom = (source, target) => {
    if (!source || motionPreference.matches) return;
    const sourceMedia = source.querySelector('img, video');
    const sourceRect = sourceMedia?.getBoundingClientRect();
    const targetRect = target?.getBoundingClientRect();
    if (!sourceRect?.width || !targetRect.width) return;
    const scale = Math.max(.08, Math.min(1, Math.min(sourceRect.width / targetRect.width, sourceRect.height / targetRect.height)));
    const sourceX = sourceRect.left + sourceRect.width / 2;
    const sourceY = sourceRect.top + sourceRect.height / 2;
    const targetX = targetRect.left + targetRect.width / 2;
    const targetY = targetRect.top + targetRect.height / 2;
    playMotion(target, [
      { opacity: .72, transform: `translate(${sourceX - targetX}px, ${sourceY - targetY}px) scale(${scale})` },
      { opacity: 1, transform: 'translate(0, 0) scale(1)' },
    ], { duration: motionValue('--motion-long', 320), easing: easingValue('--ease-enter', 'cubic-bezier(.05, .7, .1, 1)') });
  };

  const formatPlaybackTime = (seconds) => {
    const value = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  };

  const waitForVideoPlayback = async (source, signal, onPreparing) => {
    const url = new URL(source, location.href);
    if (!['1', 'compat', 'full'].includes(url.searchParams.get('playback'))) return;
    url.searchParams.set('playback_status', '1');
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const state = await requestJson(url.href, { signal });
      if (state.state === 'ready') return;
      if (!['preparing', 'queued'].includes(state.state)) {
        throw new Error(tr('Не удалось подготовить выбранное качество. Повторите позже или выберите другое разрешение.',
          'This quality could not be prepared. Try again later or choose another resolution.'));
      }
      onPreparing?.();
      await new Promise((resolve, reject) => {
        const cancel = () => { window.clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); };
        const timer = window.setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, 3000);
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
      });
    }
    throw new Error(tr('Подготовка занимает больше времени. Повторите позже или выберите другое разрешение.',
      'Preparation is taking longer. Retry later or choose another resolution.'));
  };

  const loadVideoQualities = async (item, signal) => {
    const original = item.originalUrl || item.url;
    if (!/\/api\/attachments\/\d+(?:\?|$)/.test(original)) return null;
    const url = new URL(original, location.href);
    url.searchParams.delete('playback'); url.searchParams.set('playback_options', '1');
    const data = await requestJson(url.href, { signal });
    return Array.isArray(data.qualities) ? data.qualities : null;
  };

  const viewerVideoQualities = (item) => {
    const original = item.originalUrl || item.url;
    const qualities = [{ id: 'original', url: original, label: item.height > 0 ? `${item.height}p` : tr('Авто', 'Auto') }];
    if (/\/api\/attachments\/\d+(?:\?|$)/.test(original)) {
      if (item.preferCompatibleSource) {
        const url = new URL(original, location.href);
        url.searchParams.set('playback', 'full'); url.searchParams.set('playback_ready', '1');
        qualities[0].url = url.href;
      }
      for (const [id, playback, label] of [['hd', '1', '720p'], ['low', 'compat', '480p']]) {
        const url = new URL(original, location.href);
        url.searchParams.set('playback', playback);
        url.searchParams.set('playback_ready', '1');
        qualities.push({ id, url: url.href, label });
      }
    }
    return qualities;
  };

  const syncVideoQualitySelect = (select, qualities, selected) => {
    // Keep existing options alive while Android's native select popup is open.
    const choices = qualities.filter(quality => !qualities.some(other => other.label === quality.label
      && other !== quality && (other.id === selected.id || (quality.id !== selected.id && qualities.indexOf(other) < qualities.indexOf(quality)))));
    if (select.options.length !== choices.length || choices.some((quality, index) => select.options[index]?.value !== quality.id)) {
      select.replaceChildren(...choices.map(quality => { const option = make('option', '', quality.label); option.value = quality.id; return option; }));
    }
    choices.forEach((quality, index) => { select.options[index].textContent = quality.label; select.options[index].title = quality.label; });
    if (select.value !== selected.id) select.value = selected.id;
    select.disabled = choices.length < 2;
  };

  // Each source attempt owns its callbacks. Late play/fetch failures cannot
  // downgrade a newer selection, and transport errors never diagnose hardware.
  const createViewerVideoPlayback = ({ item, video, prepare, isCurrent, onReady, onError, onQuality, onPreparing, onOptions, onBlocked, onWaiting, initialState, preferCompatibleSource = false, checkPrepared = waitForVideoPlayback, discoverQualities = loadVideoQualities }) => {
    let qualities = viewerVideoQualities({ ...item, preferCompatibleSource });
    let generation = 0, index = 0, disposed = false, ready = false, restoring = false;
    let automaticRecoveries = 0, hasPlaybackProgress = false;
    let preparationController, playbackTimer, detachEvents = () => {};
    let playCurrent = () => Promise.resolve();
    const playbackDocument = typeof document === 'undefined' ? null : document;
    const playbackHidden = () => Boolean(playbackDocument?.hidden);
    let resume = {
      time: Number.isFinite(initialState?.time) ? Math.max(0, initialState.time) : 0,
      paused: initialState?.paused === true,
      rate: Number.isFinite(initialState?.rate) && initialState.rate > 0 ? initialState.rate : video.playbackRate || 1,
    };
    if (typeof initialState?.muted === 'boolean') video.muted = initialState.muted;
    if (Number.isFinite(initialState?.volume)) video.volume = Math.max(0, Math.min(1, initialState.volume));
    const clearPlaybackTimer = () => { window.clearTimeout(playbackTimer); playbackTimer = null; };
    const capture = () => {
      if (ready && !restoring) resume = { time: video.currentTime || 0, paused: video.paused && !video.error, rate: video.playbackRate || 1 };
    };
    const select = async (id, fallback = false, force = false, automaticRecovery = false) => {
      const next = qualities.findIndex((quality) => quality.id === id);
      if (next < 0 || disposed) return;
      if (!force && !fallback && ready && next === index && !video.error) return;
      if (!force && !fallback) { automaticRecoveries = 0; hasPlaybackProgress = false; }
      preparationController?.abort();
      preparationController = new AbortController();
      const preparation = preparationController;
      capture(); ready = false; restoring = false; index = next;
      const selected = qualities[index];
      const attempt = ++generation;
      const current = () => !disposed && isCurrent() && attempt === generation;
      clearPlaybackTimer(); detachEvents();
      playCurrent = () => Promise.resolve();
      video.pause(); video.removeAttribute('src');
      onQuality(qualities, selected, fallback);
      let failed = false, blocked = false, visibilityResumePending = false, lastTime = resume.time;
      const reveal = () => {
        if (!current() || failed || ready || restoring || video.seeking) return;
        ready = true; onReady();
      };
      const fail = (error, mediaFailure = false) => {
        if (!current() || failed || error?.name === 'AbortError') return;
        if (error?.name === 'NotAllowedError') {
          blocked = true; onWaiting?.(false);
          if (video.readyState >= 1) { clearPlaybackTimer(); reveal(); }
          onBlocked?.(error);
          return;
        }
        failed = true;
        clearPlaybackTimer(); onWaiting?.(false);
        const decodeFailure = error?.name === 'NotSupportedError' || (mediaFailure && [3, 4].includes(video.error?.code));
        // Keep the user's playback intent for retry, then stop media that
        // might recover late behind the visible error surface.
        capture(); ready = false; video.pause();
        if (decodeFailure && index + 1 < qualities.length) {
          void select(qualities[index + 1].id, true);
        } else onError(error);
      };
      const watchPlayback = () => {
        // Repeated waiting/stalled events must not postpone this deadline.
        if (playbackTimer != null || playbackHidden() || video.ended || (ready && video.paused)) return;
        const watchedTimer = window.setTimeout(() => {
          if (playbackTimer !== watchedTimer) return;
          playbackTimer = null;
          if (!current() || failed || playbackHidden() || video.ended || ((ready || restoring) && video.paused)) return;
          // Some WebViews stop emitting progress events before reporting an
          // error. Check the clock as well, without treating a live decoder as
          // stalled merely because its timeupdate notification was delayed.
          if (!restoring && !video.seeking && video.currentTime > lastTime) {
            lastTime = video.currentTime; hasPlaybackProgress = true; capture(); watchPlayback(); return;
          }
          if (hasPlaybackProgress && !blocked && !resume.paused && automaticRecoveries < 2) {
            automaticRecoveries += 1;
            // Retry the same source and keep the playback intent captured
            // before select pauses/removes it. A slow link is not a codec error.
            void select(selected.id, false, true, true);
            return;
          }
          fail(new Error(tr('Видео долго не отвечает. Повторите загрузку или выберите другое качество.',
            'Video is taking too long. Retry loading or choose another quality.')));
        }, 20000);
        playbackTimer = watchedTimer;
      };
      try {
        await waitForClientOperation(checkPrepared(selected.url, preparation.signal, () => {
          if (current()) onPreparing?.();
        }), 135000, () => preparation.abort());
        if (!current()) return;
        const source = await waitForClientOperation(prepare(selected.url, preparation.signal), 30000, () => preparation.abort());
        if (!current()) return;
        if (!source) throw new Error(tr('Не удалось загрузить видео. Повторите загрузку.', 'Could not load video. Retry loading.'));
        const events = {
          onloadedmetadata: () => {
            if (!current() || failed) return;
            video.playbackRate = resume.rate;
            // The same element retains its live mute/volume values across src
            // changes, including user adjustments made while preparation waits.
            if (resume.time > 0) {
              const time = Number.isFinite(video.duration) ? Math.min(resume.time, Math.max(0, video.duration - .05)) : resume.time;
              restoring = Math.abs(video.currentTime - time) > .01;
              video.currentTime = time;
            }
            if (Number.isFinite(video.videoHeight) && video.videoHeight > 0) {
              const option = qualities.find(quality => quality.id === selected.id) || selected;
              option.height = video.videoHeight;
              option.label = `${video.videoHeight}p`;
              onOptions?.(qualities, option);
            }
            if (resume.paused || blocked) { clearPlaybackTimer(); reveal(); }
          },
          onloadeddata: () => { if (current()) { reveal(); if (resume.paused || blocked) clearPlaybackTimer(); } },
          oncanplay: reveal,
          onplaying: () => {
            if (!current() || failed) return;
            onWaiting?.(false); reveal(); watchPlayback();
          },
          ontimeupdate: () => {
            if (!current() || failed || video.currentTime === lastTime) return;
            if (!restoring && !video.seeking && !video.paused && video.currentTime > lastTime) hasPlaybackProgress = true;
            lastTime = video.currentTime;
            clearPlaybackTimer(); onWaiting?.(false); reveal();
            capture(); watchPlayback();
          },
          onpause: () => {
            if (!current()) return;
            if (restoring) resume.paused = true;
            else if (ready) { capture(); clearPlaybackTimer(); onWaiting?.(false); }
          },
          onended: () => { if (current() && !failed) { capture(); resume.paused = true; clearPlaybackTimer(); onWaiting?.(false); } },
          onseeking: () => { if (current() && !failed && !resume.paused) { onWaiting?.(true); watchPlayback(); } },
          onseeked: () => {
            if (!current() || failed) return;
            restoring = false;
            if (resume.paused || blocked) { clearPlaybackTimer(); onWaiting?.(false); reveal(); }
            else void playCurrent();
          },
          onwaiting: () => {
            if (!current() || failed || video.paused) return;
            onWaiting?.(true); watchPlayback();
          },
          onstalled: () => {
            if (!current() || failed || video.paused) return;
            if (video.readyState < 3) onWaiting?.(true);
            watchPlayback();
          },
          onerror: () => fail(null, true),
        };
        for (const [name, handler] of Object.entries(events)) video[name] = handler;
        const visibilityChanged = () => {
          if (!current() || failed) return;
          if (playbackHidden()) clearPlaybackTimer();
          else if (visibilityResumePending && !resume.paused && !blocked && !video.ended) {
            visibilityResumePending = false;
            void playCurrent();
          }
          else if (!video.paused && !video.ended) watchPlayback();
        };
        playbackDocument?.addEventListener?.('visibilitychange', visibilityChanged);
        detachEvents = () => {
          for (const [name, handler] of Object.entries(events)) if (video[name] === handler) video[name] = null;
          playbackDocument?.removeEventListener?.('visibilitychange', visibilityChanged);
        };
        // Opening a player is an explicit request to play. Metadata-only
        // preload can withhold loadeddata indefinitely in mobile WebViews.
        video.preload = 'auto';
        video.src = source; video.load();
        playCurrent = async () => {
          if (!current() || failed) return;
          if (playbackHidden()) {
            // Only an interrupted automatic recovery may carry a deferred
            // play intent across the background. User pause/ended/current()
            // guards still decide whether returning can resume this attempt.
            visibilityResumePending = automaticRecovery && !resume.paused && !blocked && !video.ended;
            return;
          }
          visibilityResumePending = false;
          blocked = false;
          resume.paused = false;
          watchPlayback();
          try {
            const started = video.play();
            // play() changes paused synchronously, before its promise resolves.
            // Arm now too: a ready paused source can skip the earlier guard,
            // then wait forever for playing/seeked after returning from hiding.
            watchPlayback();
            await started;
          } catch (error) { fail(error); }
        };
        watchPlayback();
        if (!resume.paused) void playCurrent();
      } catch (error) { fail(error); }
    };
    const discovery = new AbortController();
    void waitForClientOperation(discoverQualities(item, discovery.signal), 8000, () => discovery.abort()).then((available) => {
      if (disposed || !available?.some(quality => quality.id === 'original')) return;
      const selectedId = qualities[index]?.id;
      qualities = qualities.filter(quality => available.some(option => option.id === quality.id)).map(quality => {
        const option = available.find(candidate => candidate.id === quality.id);
        const height = quality.height || Number(option.height);
        return { ...quality, height, label: height > 0 ? `${height}p` : quality.label };
      });
      index = qualities.findIndex(quality => quality.id === selectedId);
      if (index < 0) { index = 0; void select('original'); }
      else onOptions?.(qualities, qualities[index]);
    }).catch(() => { /* Older servers keep the established quality menu. */ });
    return { select, retry() {
      automaticRecoveries = 0;
      return select(qualities[index]?.id || 'original', false, true);
    }, setRate(value) {
      const rate = Number(value);
      if (disposed || !Number.isFinite(rate) || rate <= 0) return;
      video.playbackRate = rate;
      // Unlike mute/volume, media load may reset the rate. Record the explicit
      // choice even while preparation/restoration prevents capture().
      resume.rate = rate;
    }, play() {
      if (disposed) return Promise.resolve();
      // A play command can arrive while a replacement source is still being
      // prepared. Keep that latest intent even before playCurrent is attached.
      resume.paused = false;
      return playCurrent();
    }, pause() {
      // User intent must survive metadata loading and an outstanding seek.
      resume.paused = true; video.pause(); clearPlaybackTimer(); onWaiting?.(false);
    }, dispose() {
      disposed = true; generation += 1;
      clearPlaybackTimer(); detachEvents(); preparationController?.abort(); discovery.abort();
    } };
  };
  let viewerVideoPlayback = null;

  let viewerVideoBlobUrl = '';
  let viewerVideoAbortController = null;
  const streamNativeVideoSource = (source) => {
    if (!packagedAndroid || !isNativeApiResource(source)) return source;
    const url = new URL(source, location.href);
    // Same original bytes, but bound the first native read even when Android's
    // media loader omits Range. Never wait for the entire original in memory.
    if (!url.searchParams.has('playback')) url.searchParams.set('playback', 'original');
    return url.href;
  };
  const fetchMacVideoBlobSource = async (source, signal) => {
    const url = new URL(source, location.href);
    url.searchParams.set('__takt_native_complete', '1');
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal });
    if (!response.ok || !String(response.headers.get('content-type') || '').toLowerCase().startsWith('video/')) {
      throw new Error('Native video is unavailable');
    }
    return URL.createObjectURL(await response.blob());
  };
  const releaseViewerVideoSource = () => {
    viewerVideoAbortController?.abort();
    viewerVideoAbortController = null;
    if (viewerVideoBlobUrl) URL.revokeObjectURL(viewerVideoBlobUrl);
    viewerVideoBlobUrl = '';
  };
  const prepareViewerVideoSource = async (item, token, signal) => {
    releaseViewerVideoSource();
    if (!packagedMac || !isNativeApiResource(item.url)) return streamNativeVideoSource(item.url);
    const controller = new AbortController();
    viewerVideoAbortController = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    // WKWebView does not reliably hand a custom URI scheme to AVFoundation.
    // Fetch the server-normalized MP4 through the authenticated native bridge,
    // then give WebKit a local blob it can seek and decode normally.
    let objectUrl;
    try { objectUrl = await fetchMacVideoBlobSource(item.url, controller.signal); }
    finally { signal?.removeEventListener('abort', cancel); }
    if (token !== viewerRenderToken || controller.signal.aborted) {
      URL.revokeObjectURL(objectUrl);
      return '';
    }
    viewerVideoAbortController = null;
    viewerVideoBlobUrl = objectUrl;
    return objectUrl;
  };

  const syncViewerVideoControls = () => {
    const duration = Number.isFinite(mediaViewerVideo.duration) ? mediaViewerVideo.duration : 0;
    const currentTime = Number.isFinite(mediaViewerVideo.currentTime) ? mediaViewerVideo.currentTime : 0;
    mediaViewerVideoProgress.value = duration > 0 ? String(Math.round((currentTime / duration) * 1000)) : '0';
    mediaViewerVideoProgress.disabled = !(duration > 0);
    mediaViewerVideoProgress.style.setProperty('--video-progress', `${duration > 0 ? currentTime / duration * 100 : 0}%`);
    let buffered = 0;
    for (let index = 0; index < mediaViewerVideo.buffered.length; index += 1) {
      if (mediaViewerVideo.buffered.start(index) <= currentTime + .25) buffered = Math.max(buffered, mediaViewerVideo.buffered.end(index));
    }
    mediaViewerVideoProgress.style.setProperty('--video-buffered', `${duration > 0 ? Math.min(100, buffered / duration * 100) : 0}%`);
    mediaViewerVideoProgress.setAttribute('aria-valuetext', `${formatPlaybackTime(currentTime)} / ${formatPlaybackTime(duration)}`);
    mediaViewerVideoTime.textContent = `${formatPlaybackTime(currentTime)} / ${formatPlaybackTime(duration)}`;
    mediaViewerPlayIcon.setAttribute('href', mediaViewerVideo.paused ? '#icon-play' : '#icon-pause');
    mediaViewerCenterPlayIcon.setAttribute('href', mediaViewerVideo.paused ? '#icon-play' : '#icon-pause');
    mediaViewerVideoPlay.classList.toggle('shows-play', mediaViewerVideo.paused);
    mediaViewerVolumeIcon.setAttribute('href', mediaViewerVideo.muted || mediaViewerVideo.volume === 0 ? '#icon-volume-off' : '#icon-volume');
    mediaViewerVideoSpeed.value = String(mediaViewerVideo.playbackRate);
    mediaViewerVideoPlay.hidden = mediaViewerStage.classList.contains('has-error')
      || (mediaViewerStage.classList.contains('is-loading') && !mediaViewerVideo.paused);
    const playButton = mediaViewerVideoControls.querySelector('[data-action="viewer-toggle-play"]');
    const muteButton = mediaViewerVideoControls.querySelector('[data-action="viewer-toggle-mute"]');
    playButton.setAttribute('aria-label', mediaViewerVideo.paused ? tr('Воспроизвести', 'Play') : tr('Пауза', 'Pause'));
    muteButton.setAttribute('aria-label', mediaViewerVideo.muted || mediaViewerVideo.volume === 0 ? tr('Включить звук', 'Unmute') : tr('Выключить звук', 'Mute'));
    mediaViewerVideoPlay.setAttribute('aria-label', mediaViewerVideo.paused ? tr('Воспроизвести', 'Play') : tr('Пауза', 'Pause'));
  };

  const showViewerVideoControls = (persistent = false) => {
    window.clearTimeout(viewerVideoControlsTimer);
    mediaViewer.classList.remove('video-controls-hidden');
    if (persistent || mediaViewerVideo.paused || !mediaViewer.open || mediaViewerStage.classList.contains('is-loading')
      || mediaViewerVideoControls.querySelector(':focus-visible') || mediaViewerVideoControls.dataset.selecting) return;
    viewerVideoControlsTimer = window.setTimeout(() => {
      if (mediaViewer.open && !mediaViewerVideo.paused && !mediaViewerVideoControls.querySelector(':focus-visible')
        && !mediaViewerVideoControls.dataset.selecting) mediaViewer.classList.add('video-controls-hidden');
    }, 2200);
  };

  const toggleViewerVideoPlayback = () => {
    if (mediaViewerStage.classList.contains('has-error')) {
      void viewerVideoPlayback?.retry(); return;
    }
    if (mediaViewerVideo.paused) viewerVideoPlayback?.play();
    else viewerVideoPlayback?.pause();
    showViewerVideoControls(mediaViewerVideo.paused);
  };

  let videoOrientationGeneration = 0, videoOrientationOwned = false;
  const setVideoFullscreenOrientation = async (video, expanded) => {
    const generation = ++videoOrientationGeneration;
    const landscape = Number(video?.videoWidth) > Number(video?.videoHeight);
    if (packagedAndroid && window.TaktVideoLayout?.setFullscreen) {
      window.TaktVideoLayout.setFullscreen(expanded, landscape);
      return;
    }
    if (!expanded || !landscape) {
      if (videoOrientationOwned) window.screen?.orientation?.unlock?.();
      videoOrientationOwned = false;
      return;
    }
    if (!window.matchMedia('(pointer: coarse)').matches || !window.screen?.orientation?.lock) return;
    try {
      await window.screen.orientation.lock('landscape');
      if (generation !== videoOrientationGeneration) { if (!videoOrientationOwned) window.screen.orientation.unlock(); return; }
      videoOrientationOwned = true;
    } catch { /* Browser/device policy may forbid orientation locking. */ }
  };
  let viewerFullscreenTransition = null;
  const openViewerVideoFullscreen = async () => {
    if (!mediaViewer.open || mediaViewer.dataset.closing === 'true' || viewerFullscreenTransition) return;
    const fullscreen = document.fullscreenElement || document.webkitFullscreenElement;
    const shell = mediaViewer.querySelector('.media-viewer-shell');
    const leaving = fullscreen === shell || mediaViewer.dataset.videoFullscreen === 'true';
    const transition = {cancelled:false};
    viewerFullscreenTransition = transition;
    mediaViewer.dataset.fullscreenTransition = leaving ? 'leaving' : 'entering';
    try {
      if (leaving) {
        delete mediaViewer.dataset.videoFullscreen;
        void setVideoFullscreenOrientation(mediaViewerVideo, false);
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
      } else {
        mediaViewer.dataset.videoFullscreen = 'true';
        // Request the complete player: video-only fullscreen loses our quality menu.
        const request = shell.requestFullscreen || shell.webkitRequestFullscreen;
        if (request) await Promise.resolve(request.call(shell)).catch(() => {
          if (mediaViewer.open && !transition.cancelled) showToast(tr('Видео уже развёрнуто в приложении', 'Video already fills the app'));
        });
        else showToast(tr('Видео уже развёрнуто в приложении', 'Video already fills the app'));
        // A late platform request must not reopen a viewer already closed by Esc.
        if (!mediaViewer.open || mediaViewer.dataset.closing === 'true' || transition.cancelled) {
          if ((document.fullscreenElement || document.webkitFullscreenElement) === shell) {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
          }
          return;
        }
        void setVideoFullscreenOrientation(mediaViewerVideo, true);
        if (mediaViewer.dataset.inlineVideoExpanded === 'true') playMotion(shell, [
          {opacity:.7}, {opacity:1},
        ], {duration:motionValue('--motion-fast',160),easing:'ease-out'});
      }
      showViewerVideoControls();
      syncViewerFullscreen();
    } finally {
      if (viewerFullscreenTransition === transition) {
        viewerFullscreenTransition = null;
        delete mediaViewer.dataset.fullscreenTransition;
      }
    }
  };

  const renderMediaViewer = (direction = 0, animateFromSource = false) => {
    const item = viewerItems[viewerIndex];
    if (!item) return;
    const token = ++viewerRenderToken;
    viewerVideoPlayback?.dispose(); viewerVideoPlayback = null;
    delete mediaViewerVideoControls.dataset.selecting;
    mediaViewerVideoNotice.hidden = true;
    mediaViewerVideoRetry.hidden = true;
    const isVideo = item.kind === 'video';
    mediaViewerImage.onload = null; mediaViewerImage.onerror = null;
    mediaViewerVideo.onloadeddata = null; mediaViewerVideo.onerror = null;
    mediaViewerVideo.pause(); mediaViewerVideo.removeAttribute('src');
    releaseViewerVideoSource();
    mediaViewerStage.classList.add('is-loading');
    mediaViewerStage.classList.remove('has-error');
    mediaViewerStage.setAttribute('aria-busy', 'true');
    mediaViewerStage.classList.toggle('is-sticker', item.kind === 'sticker');
    mediaViewerStage.classList.toggle('is-video', isVideo);
    mediaViewer.classList.toggle('is-video-viewer', isVideo);
    mediaViewer.classList.remove('video-controls-hidden');
    window.clearTimeout(viewerVideoControlsTimer);
    resetViewerTransform();
    mediaViewerImage.classList.toggle('is-video-poster', isVideo);
    if (isVideo) {
      mediaViewerVideo.poster = item.posterUrl || '';
      if (item.posterUrl) mediaViewerImage.src = item.posterUrl;
      else mediaViewerImage.removeAttribute('src');
      if (item.previewUrl && item.previewUrl !== item.url && item.previewUrl !== item.originalUrl
        && item.previewUrl !== item.posterUrl) {
        const poster = new Image(); poster.decoding = 'async';
        poster.onload = () => {
          if (token !== viewerRenderToken || !mediaViewer.open) return;
          // Opening while the chat tile still has its tiny thumbnail should
          // not stretch that thumbnail across the whole player.
          mediaViewerVideo.poster = poster.currentSrc || poster.src;
          if (!mediaViewerImage.hidden) mediaViewerImage.src = poster.currentSrc || poster.src;
        };
        loadImageSource(poster, item.previewUrl, { retries: 0 });
      }
    }
    mediaViewerImage.hidden = isVideo ? !item.posterUrl : false;
    mediaViewerVideo.hidden = !isVideo;
    mediaViewerVideoControls.hidden = true;
    mediaViewerVideoPlay.hidden = true;
    mediaViewerVideoDownload.hidden = !isVideo;
    mediaViewerError.hidden = true;
    mediaViewerImage.alt = item.title;
    mediaViewerTitle.textContent = item.title || tr('Медиа', 'Media');
    mediaViewerMeta.textContent = item.kind === 'sticker' ? tr('Стикер', 'Sticker') : item.kind === 'gif' ? 'GIF' : isVideo ? tr('Видео', 'Video') : tr('Изображение', 'Image');
    mediaViewerCounter.textContent = `${viewerIndex + 1} / ${viewerItems.length}`;
    mediaViewerHint.textContent = mobileLayoutPreference.matches
      ? tr('Сведите или разведите пальцы, чтобы изменить масштаб', 'Pinch to zoom')
      : isVideo
        ? tr('Двойное нажатие — полноэкранный режим', 'Double click for fullscreen')
        : item.providerId && !item.providerId.startsWith('takt:')
          ? `Powered by GIPHY · ${tr('нажмите медиа, чтобы увеличить', 'click media to zoom')}`
          : tr('Нажмите медиа, чтобы увеличить', 'Click media to zoom');
    mediaViewerOpen.href = item.originalUrl || item.url;
    mediaViewerDownload.disabled = Boolean(mediaViewerDownload.dataset.downloadBusy);
    mediaViewerFavorite.hidden = !item.providerId;
    if (item.providerId) {
      mediaViewerFavorite.dataset.favoriteId = item.providerId;
      syncFavoriteButtons(item.providerId);
    } else delete mediaViewerFavorite.dataset.favoriteId;
    const previous = mediaViewer.querySelector('[data-action="viewer-previous"]');
    const next = mediaViewer.querySelector('[data-action="viewer-next"]');
    previous.disabled = viewerIndex <= 0; next.disabled = viewerIndex >= viewerItems.length - 1;
    const viewerMedia = isVideo ? mediaViewerVideo : mediaViewerImage;
    let revealed = false;
    let attemptedOriginal = false;
    let attemptedCompatibility = false;
    const reveal = () => {
      if (token !== viewerRenderToken) return;
      if (isVideo) {
        mediaViewerVideo.hidden = false;
        mediaViewerImage.hidden = true;
        mediaViewerVideoControls.hidden = false;
      }
      mediaViewerStage.classList.remove('is-loading');
      mediaViewerStage.setAttribute('aria-busy', 'false');
      mediaViewerStage.classList.remove('has-error');
      mediaViewerError.hidden = true;
      mediaViewerVideoRetry.hidden = true;
      if (revealed) return;
      revealed = true;
      if (animateFromSource && !item.resumeInline && !(isVideo && mobileLayoutPreference.matches)) animateViewerMediaFrom(item.trigger, viewerMedia);
      else if (direction) playMotion(viewerMedia, [
        { opacity: .45, transform: `translateX(${direction > 0 ? '18px' : '-18px'}) scale(.99)` },
        { opacity: 1, transform: 'translateX(0) scale(1)' },
      ], { duration: motionValue('--motion-base', 200) });
    };
    const showError = (error) => {
      if (token !== viewerRenderToken) return;
      if (!isVideo && !attemptedOriginal && item.url && mediaViewerImage.src !== item.url) {
        attemptedOriginal = true;
        mediaViewerImage.src = item.url;
        return;
      }
      mediaViewerStage.classList.remove('is-loading');
      mediaViewerStage.classList.add('has-error');
      mediaViewerStage.setAttribute('aria-busy', 'false');
      mediaViewerImage.hidden = true;
      mediaViewerVideo.hidden = true;
      if (isVideo) mediaViewerVideoNotice.hidden = true;
      mediaViewerError.textContent = error?.message || tr('Не удалось загрузить медиа', 'Could not load this media');
      mediaViewerError.hidden = false;
      mediaViewerVideoRetry.hidden = !isVideo;
      mediaViewerVideoPlay.hidden = true;
      showViewerVideoControls(true);
    };
    if (isVideo) {
      let fallbackNotice = '';
      const syncQualityOptions = (qualities, selected) => {
        syncVideoQualitySelect(mediaViewerVideoQuality, qualities, selected);
      };
      viewerVideoPlayback = createViewerVideoPlayback({ item, video: mediaViewerVideo, initialState: item.playbackState,
        preferCompatibleSource: packagedAndroid,
        prepare: (url, signal) => prepareViewerVideoSource({ ...item, url }, token, signal),
        isCurrent: () => token === viewerRenderToken && mediaViewer.open,
        onReady: () => {
          mediaViewerVideoNotice.textContent = fallbackNotice;
          mediaViewerVideoNotice.hidden = !fallbackNotice;
          reveal(); syncViewerVideoControls(); showViewerVideoControls();
        },
        onError: showError,
        onBlocked: () => {
          mediaViewerStage.classList.remove('is-loading');
          mediaViewerStage.setAttribute('aria-busy', 'false');
          mediaViewerVideoNotice.textContent = tr('Нажмите ▶, чтобы начать просмотр', 'Press ▶ to start watching');
          mediaViewerVideoNotice.dataset.autoplayBlocked = 'true';
          mediaViewerVideoNotice.hidden = false;
          syncViewerVideoControls(); showViewerVideoControls(true);
        },
        onWaiting: (waiting) => {
          // Playback emits timeupdate repeatedly. Only a buffering transition
          // should reveal controls or restart their idle timer.
          if (mediaViewerStage.classList.contains('is-loading') === waiting) return;
          mediaViewerStage.classList.toggle('is-loading', waiting);
          mediaViewerStage.setAttribute('aria-busy', String(waiting));
          syncViewerVideoControls();
          showViewerVideoControls(waiting);
        },
        onOptions: syncQualityOptions,
        onPreparing: () => {
          mediaViewerVideoNotice.textContent = tr('Готовим выбранное разрешение…', 'Preparing this resolution…');
          mediaViewerVideoNotice.hidden = false;
        },
        onQuality: (qualities, selected, fallback) => {
          syncQualityOptions(qualities, selected);
          delete mediaViewerVideoNotice.dataset.autoplayBlocked;
          fallbackNotice = fallback
            ? tr('Более высокое качество не удалось воспроизвести на этом устройстве. Включена совместимая версия.',
              'Higher quality could not play on this device. A compatible version is now selected.') : '';
          mediaViewerVideoNotice.textContent = fallbackNotice;
          mediaViewerVideoNotice.hidden = !fallback;
          mediaViewerStage.classList.add('is-loading');
          mediaViewerStage.classList.remove('has-error');
          mediaViewerStage.setAttribute('aria-busy', 'true');
          mediaViewerError.hidden = true;
          mediaViewerVideoRetry.hidden = true;
          mediaViewerVideo.hidden = false;
          mediaViewerVideoControls.hidden = false;
          showViewerVideoControls(true);
        },
      });
      void viewerVideoPlayback.select(item.playbackState?.quality || 'original');
      delete item.playbackState;
      syncViewerVideoControls();
    } else {
      mediaViewerImage.onload = reveal;
      mediaViewerImage.onerror = null;
      loadImageSource(mediaViewerImage, item.previewUrl || item.url, { onError: showError });
      if (mediaViewerImage.complete && mediaViewerImage.naturalWidth) reveal();
    }
    if (!isVideo && item.previewUrl && item.previewUrl !== item.url) {
      const full = new Image();
      full.decoding = 'async'; full.referrerPolicy = 'no-referrer';
      full.addEventListener('load', async () => {
        if (token !== viewerRenderToken || typeof full.decode !== 'function') return;
        // A loaded original can still be decoding. Keep the already visible
        // preview until the replacement is ready to paint; a failed decode
        // must not discard that usable preview.
        try { await full.decode(); } catch { return; }
        if (token !== viewerRenderToken) return;
        attemptedOriginal = true;
        mediaViewerImage.src = item.url;
      }, { once: true });
      loadImageSource(full, item.url);
    }
  };

  const downloadViewerMedia = async (providedItem = null, downloadButton = mediaViewerDownload) => {
    const item = providedItem || viewerItems[viewerIndex];
    const downloadButtons = providedItem ? [downloadButton] : [mediaViewerDownload, mediaViewerVideoDownload];
    const bundledSticker = item?.kind === 'sticker' && /\/(?:api|static)\/packs\/hots\/stickers-(?:v1|heroes-v2-0[1-7])\.svg#/.test(item.url || '');
    if (!item?.url || downloadButtons.some((button) => button.disabled)) return;
    const originalTitles = downloadButtons.map((button) => button.title);
    downloadButtons.forEach((button) => { button.disabled = true; button.dataset.downloadBusy = 'true'; });
    try {
      const sourceUrl = new URL(item.originalUrl || item.url, location.href);
      const extensionByMime = {
        'image/gif': 'gif', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png',
        'video/mp4': 'mp4', 'video/webm': 'webm',
      };
      const guessedExtension = item.kind === 'video' ? 'mp4' : item.kind === 'gif' ? 'gif' : 'jpg';
      const guessedMime = item.mime || (item.kind === 'video' ? 'video/mp4' : item.kind === 'gif' ? 'image/gif' : 'image/jpeg');
      const rawName = String(item.download || item.title || `takt-${item.kind}`);
      const safeBaseName = rawName.replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'takt-media';
      const existingExtension = rawName.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      const nativeFileName = item.kind === 'file' ? rawName : `${safeBaseName}.${existingExtension || guessedExtension}`;
      const nativeResult = await window.TaktNativeDownloads?.download?.(sourceUrl.href, nativeFileName, ({ received, total }) => {
        const progress = total ? `${Math.min(100, Math.round(received / total * 100))}%` : formatSize(received);
        downloadButtons.forEach((button) => {
          button.title = `${tr('Скачивание', 'Downloading')} · ${progress}`;
          button.dataset.downloadProgress = progress;
        });
      });
      if (nativeResult) {
        if (nativeResult.status === 'saved') showToast(tr('Файл сохранён в выбранное место или папку «Загрузки»', 'File saved to the selected location or Downloads'));
        return;
      }
      const nativeUrl = new URL(sourceUrl);
      if (nativeUrl.origin === location.origin) nativeUrl.searchParams.set('download', '1');
      if (nativeUrl.origin === location.origin && /^\/api\/attachments\/\d+$/.test(nativeUrl.pathname)) {
        const controller = new AbortController();
        const metadata = await waitForClientOperation(fetch(nativeUrl, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal: controller.signal }), 15000, () => controller.abort());
        if (!metadata.ok || /(?:json|text\/html)/i.test(metadata.headers.get('content-type') || '')) throw new Error('Attachment unavailable');
        const mime = metadata.headers.get('content-type')?.split(';')[0] || guessedMime;
        if (!window.TaktDownloads?.download?.(nativeUrl.href, nativeFileName, mime)) {
          const link = document.createElement('a'); link.href = nativeUrl.href; link.download = nativeFileName;
          document.body.append(link); link.click(); link.remove();
        }
        showToast(tr('Файл передан системному загрузчику', 'File handed to the system download manager'));
        return;
      }
      if (!bundledSticker && window.TaktDownloads?.download?.(nativeUrl.href, nativeFileName, guessedMime)) {
        showToast(tr('Скачивание началось', 'Download started'));
        return;
      }
      const controller = new AbortController();
      const blob = bundledSticker ? await waitForClientOperation(heroStickerBlob(item.url), 15000) : await waitForClientOperation((async () => {
        const response = await fetch(sourceUrl, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('download');
        return response.blob();
      })(), 60000, () => controller.abort());
      const extension = extensionByMime[blob.type] || existingExtension || guessedExtension;
      const fileName = `${safeBaseName}.${extension}`;
      if (bundledSticker) {
        const result = await window.TaktNativeDownloads?.saveStickerPng?.(blob, fileName);
        if (result) {
          if (result.status === 'saved') showToast(tr('Стикер сохранён в «Загрузки/Такт»', 'Sticker saved to Downloads/Takt'));
          return;
        }
      }
      if (typeof File === 'function' && navigator.share && navigator.canShare) {
        const file = new File([blob], fileName, { type: blob.type || guessedMime });
        if (navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: fileName });
            return;
          } catch (error) {
            if (error?.name === 'AbortError') return;
          }
        }
      }
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl; link.download = fileName;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch {
      showToast(tr('Не удалось скачать файл. Проверьте соединение и повторите попытку.', 'Could not download the file. Check your connection and retry.'));
    } finally {
      downloadButtons.forEach((button, index) => {
        button.disabled = false;
        button.title = originalTitles[index] || '';
        delete button.dataset.downloadProgress;
        delete button.dataset.downloadBusy;
      });
    }
  };

  const openMediaViewer = (trigger, playbackState = null, resumeInline = null) => {
    if (mediaViewer.open || mediaViewer.dataset.closing === 'true') return;
    const shared = trigger.closest('[data-shared-dialog], [data-peer-profile-results]');
    viewerItems = shared ? mediaItemsIn(shared) : mediaItemsInConversation();
    viewerIndex = viewerItems.findIndex((item) => item.trigger === trigger);
    if (viewerIndex < 0) return;
    if (playbackState) viewerItems[viewerIndex].playbackState = playbackState;
    if (resumeInline) {
      viewerItems[viewerIndex].resumeInline = resumeInline;
      mediaViewer.dataset.inlineVideoExpanded = 'true';
    } else delete mediaViewer.dataset.inlineVideoExpanded;
    stopInlineYoutube?.();
    viewerSource = trigger;
    viewerPointerStart = null; viewerSuppressClick = false;
    document.body.classList.add('media-viewer-open');
    openAppDialog(mediaViewer);
    syncCosmosAnimation();
    renderMediaViewer(0, true);
  };

  const openStandaloneMedia = ({ trigger, url, title, download = '' }) => {
    if (!isAvatarImage(url)) {
      showToast(tr('Фотография профиля не установлена', 'No profile photo is set'));
      return;
    }
    viewerItems = [{ trigger, url, previewUrl: url, kind: 'image', title, providerId: '', width: null, height: null, download }];
    delete mediaViewer.dataset.inlineVideoExpanded;
    viewerIndex = 0;
    viewerSource = trigger;
    viewerPointerStart = null; viewerSuppressClick = false;
    document.body.classList.add('media-viewer-open');
    openAppDialog(mediaViewer);
    syncCosmosAnimation();
    renderMediaViewer(0, true);
  };

  const navigateMediaViewer = (direction) => {
    const nextIndex = Math.max(0, Math.min(viewerItems.length - 1, viewerIndex + direction));
    if (nextIndex === viewerIndex) return;
    viewerIndex = nextIndex; viewerSource = viewerItems[viewerIndex].trigger;
    renderMediaViewer(direction);
  };

  const closeMediaViewer = () => {
    if (!mediaViewer.open || mediaViewer.dataset.closing === 'true') return;
    mediaViewer.dataset.closing = 'true';
    if (viewerFullscreenTransition) viewerFullscreenTransition.cancelled = true;
    const resumeInline = viewerItems[viewerIndex]?.resumeInline;
    const playbackState = resumeInline && viewerItems[viewerIndex]?.kind === 'video' ? {
      time: mediaViewerVideo.currentTime, paused: mediaViewerVideo.paused, rate: mediaViewerVideo.playbackRate,
      quality: mediaViewerVideoQuality.value, muted: mediaViewerVideo.muted, volume: mediaViewerVideo.volume,
    } : null;
    delete mediaViewer.dataset.inlineVideoExpanded;
    delete mediaViewer.dataset.videoFullscreen;
    void setVideoFullscreenOrientation(mediaViewerVideo, false);
    if ((document.fullscreenElement || document.webkitFullscreenElement) === mediaViewer.querySelector('.media-viewer-shell')) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) void Promise.resolve(exit.call(document)).catch(() => {});
    }
    const finish = () => {
      if (!mediaViewer.open) return;
      mediaViewer.close(); document.body.classList.remove('media-viewer-open');
      delete mediaViewer.dataset.closing;
      mediaViewerImage.onload = null; mediaViewerImage.onerror = null;
      mediaViewerImage.removeAttribute('src'); mediaViewerImage.hidden = false;
      mediaViewerImage.classList.remove('is-video-poster');
      viewerVideoPlayback?.dispose(); viewerVideoPlayback = null;
      mediaViewerVideo.onloadedmetadata = null;
      mediaViewerVideo.onloadeddata = null; mediaViewerVideo.onerror = null;
      mediaViewerVideo.pause(); mediaViewerVideo.removeAttribute('src'); mediaViewerVideo.load(); mediaViewerVideo.hidden = true;
      releaseViewerVideoSource();
      mediaViewerVideoControls.hidden = true;
      mediaViewerVideoPlay.hidden = true;
      mediaViewerVideoRetry.hidden = true;
      mediaViewerError.hidden = true; mediaViewerStage.setAttribute('aria-busy', 'false');
      resetViewerTransform();
      mediaViewerStage.classList.remove('is-loading', 'is-video', 'has-error');
      mediaViewer.classList.remove('is-video-viewer', 'video-controls-hidden');
      window.clearTimeout(viewerVideoControlsTimer);
      viewerItems.forEach(item => { if (item.ownedPreviewUrl) URL.revokeObjectURL(item.ownedPreviewUrl); });
      viewerItems = []; viewerIndex = -1; viewerSource = null; ++viewerRenderToken;
      viewerPointerStart = null; viewerSuppressClick = false;
      syncCosmosAnimation();
      if (playbackState) resumeInline(playbackState);
    };
    const shell = mediaViewer.querySelector('.media-viewer-shell');
    const animation = playMotion(shell, playbackState ? [
      { opacity: 1 }, { opacity: 0 },
    ] : [
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: 'scale(.985)' },
    ], { duration: motionValue('--motion-fast', 120), easing: easingValue('--ease-exit', 'cubic-bezier(.3, 0, .8, .15)') });
    if (animation) animation.finished.then(finish).catch(finish); else finish();
  };

  const attachmentContentSignature = (attachment) => {
    if (!attachment) return attachment;
    // Geometry and upload progress are mutable presentation state. Rebuilding
    // the media subtree for every progress event visibly flashes images/video.
    const { width, height, upload_state, upload_progress, ...content } = attachment;
    return content;
  };

  const trimMessageUrl = (value) => {
    let url = String(value || '');
    let suffix = '';
    const pairs = { ')': '(', ']': '[' };
    while (url) {
      const last = url.at(-1), opener = pairs[last];
      const unbalanced = opener && url.split(last).length > url.split(opener).length;
      if (!/[,.!?;:\u2026]$/.test(url) && !unbalanced) break;
      suffix = url.at(-1) + suffix;
      url = url.slice(0, -1);
    }
    return { url, suffix };
  };

  const safeMessageUrl = (value) => {
    try {
      if (/[\p{Cc}\p{Cf}]/u.test(String(value))) return null;
      const parsed = new URL(String(value || ''));
      return ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname && !parsed.username && !parsed.password ? parsed : null;
    } catch { return null; }
  };

  // IANA IDN root zones, snapshot 2026-09-30. No network lookup of chat text.
  const messageIdnZones = new Set('11b4c3d 1ck2e1b 1qqw23a 2scrj9c 30rr7y 3bst00m 3ds443g 3e0b707e 3hcrj9c 3pxu8k 42c2d9a 45br5cyl 45brj9c 45q11c 4dbrk0ce 4gbrim 54b7fta0cc 55qw42g 55qx5d 5su34j936bgsg 5tzm5g 6frz82g 6qq986b3xl 80adxhks 80ao21a 80aqecdr1a 80asehdb 80aswg 8y0a063a 90a3ac 90ae 90ais 9dbq2a 9et52u 9krt00a b4w605ferd bck1b9a5dre4c c1avg c2br7g cck2b3b cckwcxetd cg4bki clchc0ea0b2g2a9gcd czr694b czrs0t czru2d d1acj3b d1alf e1a4c eckvdtc9d efvy88h fct429k fhbei fiq228c5hs fiq64b fiqs8s fiqz9s fjq720a flw351e fpcrj9c3d fzc2c9e2c fzys8d69uvgm g2xx48c gckr3f0f gecrj9c gk3at1e h2breg3eve h2brj9c h2brj9c8c hxt814e i1b6b1a6a2e imr513n io0a7i j1aef j1amh j6w193g jlq480n2rg jvr189m kcrx77d1x4a kprw13d kpry57d kput3i l1acc lgbbat1ad8j mgb9awbf mgba3a3ejt mgba3a4f16a mgba7c0bbn0a mgbaam7a8h mgbab2bd mgbah1a3hjkrd mgbai9azgqp6j mgbayh7gpa mgbbh1a mgbbh1a71e mgbc0a9azcg mgbca7dzdo mgbcpq6gpa1a mgberp4a5d4ar mgbgu82a mgbi4ecexp mgbpl2fh mgbt3dhd mgbtx2b mgbx4cd0ab mix891f mk1bu44c mxtq1m ngbc5azd ngbe9e0a ngbrx node nqv7f nqv7fs00ema nyqy26a o3cw4h ogbpf8fl otu796d p1acf p1ai pgbs0dh pssy2u q7ce6a q9jyb4c qcka1pmc qxa6a qxam rhqv96g rovu88b rvc1e0am3e s9brj9c ses554g t60b56a tckwe tiq49xqyj unup4y vermgensberater-ctb vermgensberatung-pwb vhquv vuq861b w4r85el8fhu5dnra w4rs40l wgbh1c wgbl6a xhq521b xkc2al3hye2a xkc2dl3a5ee0h y9a3aq yfro4i67o ygbi2ammx zfr164b'.split(' ').map(zone => `xn--${zone}`));
  const extractMessageLinks = (body) => {
    const value = String(body || ''), links = [];
    const pattern = /https?:\/\/[^\s<>{}"'«»“”‘’]+|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(?:xn--[a-z0-9-]{2,59}|[\p{L}]{2,24})(?::\d{1,5})?(?:[/?#][^\s<>{}"'«»“”‘’]*)?/giu;
    const fileExtensions = new Set('txt pdf doc docx xls xlsx csv json xml yaml yml png jpg jpeg gif webp svg mp3 mp4 zip rar apk exe mjs js ts css html md log py'.split(' '));
    for (const match of value.matchAll(pattern)) {
      const before = value.slice(0, match.index), after = value[match.index + match[0].length] || '';
      if (/[\p{L}\p{N}_@./\\\-\p{Cf}]$/u.test(before) || /[a-z][a-z0-9+.-]*:$/iu.test(before)
          || /^[\p{L}\p{N}_\-\p{Cf}]/u.test(after)) continue;
      const { url } = trimMessageUrl(match[0]);
      const explicit = /^https?:\/\//iu.test(url);
      const parsed = safeMessageUrl(explicit ? url : `https://${url}`);
      if (!parsed) continue;
      const zone = parsed.hostname.split('.').at(-1).toLowerCase();
      if (!explicit && zone.startsWith('xn--') && !messageIdnZones.has(zone)) continue;
      // A bare Cyrillic «Название.Ком» is also ordinary prose/branding. Only
      // auto-link it when the author supplies an address marker. ASCII/punycode
      // domains and established .рф/.рус recognition keep their behavior.
      if (!explicit && zone === 'xn--j1aef' && /[^\x00-\x7f]/u.test(url)
          && !/^www\./iu.test(url) && !/[:/?#]/.test(url)) continue;
      if (!explicit && !/^www\./iu.test(url) && fileExtensions.has(parsed.hostname.split('.').at(-1))) continue;
      links.push({ text: url, href: parsed.href, index: match.index, end: match.index + url.length });
    }
    return links;
  };

  const firstMessageUrl = (body) => safeMessageUrl(extractMessageLinks(body)[0]?.href);
  const replyLinkPresentation = (message) => {
    // Only a standalone URL gets a compact representation. Captions and normal
    // quotes remain complete; the original message/address is never rewritten.
    if (message?.attachment || message?.attachments?.length || message?.media) return null;
    const body = String(message?.body || '').trim();
    const links = extractMessageLinks(body);
    if (links.length !== 1 || links[0].index !== 0 || links[0].end !== body.length) return null;
    const url = safeMessageUrl(links[0].href);
    if (!url) return null;
    let path = url.pathname.split('/').filter(Boolean).at(-1) || '';
    try { path = decodeURIComponent(path); } catch {}
    const label = path.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\.(?:html?|php|aspx?)$/i, '')
      .replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return {host: url.host.replace(/^www\./, ''), label: label || tr('Ссылка', 'Link'), original: body};
  };
  const safeInlineVideoUrl = (value) => {
    const web = safeMessageUrl(value);
    if (web) return web;
    try {
      const parsed = new URL(String(value || ''));
      return packagedDesktop && isNativeApiResource(parsed.href)
        && /^\/api\/attachments\/\d+(?:\/|$)/.test(parsed.pathname)
        && !parsed.username && !parsed.password ? parsed : null;
    } catch { return null; }
  };

  const hasSelectedTextWithin = (element) => {
    const selection = window.getSelection?.();
    if (!element || !selection || selection.isCollapsed) return false;
    try { if (!selection.toString()) return false; } catch { return false; }
    for (let index = 0; index < selection.rangeCount; index += 1) {
      try {
        const range = selection.getRangeAt(index);
        if (element.contains(range.commonAncestorContainer)
          || range.intersectsNode?.(element)) return true;
      } catch {}
    }
    return false;
  };

  const clearMobileMessageSelection = () => {
    if (!mobileLayoutPreference.matches) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  };

  const handleExternalMessageLink = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && ![0, 1].includes(event.button))) return;
    const link = event.target.closest?.('a.message-link, a.message-link-preview, .shared-links a, a.settings-download-link');
    if (!link || link.hasAttribute('download')) return;
    if (typeof hasSelectedTextWithin === 'function' && hasSelectedTextWithin(link.closest?.('.message-row') || link)) return;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') return; // Browser links retain normal navigation and modifiers.
    event.preventDefault();
    const url = safeMessageUrl(link.href);
    if (!url || url.username || url.password) { showToast(tr('Эту ссылку открыть нельзя', 'This link cannot be opened')); return; }
    const isDownloadLink = link.matches?.('a.settings-download-link') === true;
    const controller = isDownloadLink ? new AbortController() : null;
    let openingBrowser = false;
    const prepare = isDownloadLink
      ? requestJson('/api/downloads/link', { method: 'POST', body: '{}', signal: controller.signal }).then((grant) => {
          if (typeof grant.token !== 'string' || !grant.token) throw new Error(tr('Не удалось создать ссылку', 'Could not create a link'));
          url.pathname = '/downloads';
          url.hash = grant.token;
          return url.href;
        })
      : Promise.resolve(url.href);
    void waitForClientOperation(prepare.then((externalUrl) => {
      openingBrowser = true;
      return invoke('open_external_url', { url: externalUrl });
    }), 8000, () => controller?.abort())
      .catch((error) => {
        const unsupported = openingBrowser && /not found|unknown command|not allowed|not permitted/i.test(String(error?.message || error));
        showToast(unsupported
          ? tr('Для открытия ссылок обновите приложение «Такт» до 0.8.6 или новее.', 'Update the Takt app to 0.8.6 or newer to open links.')
          : isDownloadLink
            ? tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.')
            : tr('Не удалось открыть браузер. Попробуйте ещё раз или скопируйте ссылку.', 'Could not open the browser. Retry or copy the link.'));
      });
  };

  const youtubeVideoId = (url) => {
    if (!url) return '';
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    let candidate = '';
    if (hostname === 'youtu.be') candidate = url.pathname.split('/').filter(Boolean)[0] || '';
    if (hostname === 'youtube.com') {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'watch') candidate = url.searchParams.get('v') || '';
      if (['shorts', 'embed', 'live'].includes(parts[0])) candidate = parts[1] || '';
    }
    return /^[A-Za-z0-9_-]{6,15}$/.test(candidate) ? candidate : '';
  };

  const youtubePreviewTitleRequests = new Map();
  const youtubePreviewTitle = (videoId) => {
    if (!videoId) return Promise.resolve('');
    if (!youtubePreviewTitleRequests.has(videoId)) {
      const request = requestJson(`/api/link-preview/youtube/${videoId}/metadata`)
        .then((payload) => String(payload?.title || '').replace(/\s+/g, ' ').trim().slice(0, 300))
        .catch(() => { youtubePreviewTitleRequests.delete(videoId); return ''; });
      youtubePreviewTitleRequests.set(videoId, request);
    }
    return youtubePreviewTitleRequests.get(videoId);
  };

  const loadYoutubePreview = (media) => {
    const videoId = media.dataset.youtubePreviewId;
    const image = media.querySelector('img');
    if (!image || !videoId) return;
    media.classList.remove('is-unavailable');
    const path = `/api/link-preview/youtube/${videoId}`;
    // WebViews load protected thumbnails through the same authenticated Blob
    // path as avatars. Keep the node so focus/online recovery can retry it.
    loadImageSource(image, window.taktNativeApiResourceUrl?.(path) || path, {
      protectedBlob: true,
      onError: () => media.classList.add('is-unavailable'),
    });
    void youtubePreviewTitle(videoId).then((title) => {
      const card = media.closest('.youtube-preview');
      const heading = card?.querySelector('.youtube-preview-title');
      if (!title || !heading) return;
      heading.textContent = title;
      heading.title = title;
      card.setAttribute('aria-label', `${tr('Открыть видео на YouTube', 'Open video on YouTube')}: ${title}`);
    });
  };

  const youtubeDialog = app.querySelector('[data-youtube-dialog]');
  const youtubePlayer = app.querySelector('[data-youtube-player]');
  const youtubePlay = app.querySelector('[data-youtube-play]');
  const youtubeExternal = app.querySelector('[data-youtube-external]');
  const youtubeHint = app.querySelector('[data-youtube-hint]');
  const youtubeRemember = app.querySelector('[data-youtube-remember]');
  const youtubePreference = app.querySelector('[data-youtube-preference]');
  const youtubeTools = app.querySelector('[data-youtube-tools]');
  const youtubeComments = app.querySelector('[data-youtube-comments]');
  const youtubeFullscreen = app.querySelector('[data-youtube-fullscreen]');
  const youtubeSettings = app.querySelector('[data-youtube-settings-dialog]');
  const youtubeSetting = app.querySelector('[data-youtube-setting]');
  const youtubeSettingsStatus = app.querySelector('[data-youtube-settings-status]');
  const readYoutubeChoice = () => {
    try { const value = localStorage.getItem('takt-youtube-opening'); return ['inline', 'external'].includes(value) ? value : 'ask'; }
    catch { return 'ask'; }
  };
  const saveYoutubeChoice = (value, status = youtubeHint) => {
    try { localStorage.setItem('takt-youtube-opening', value); return true; }
    catch { status.textContent = tr('Не удалось запомнить выбор на этом устройстве.', 'Could not save the preference on this device.'); return false; }
  };
  youtubeSetting.addEventListener('change', () => {
    youtubeSettingsStatus.textContent = '';
    if (!saveYoutubeChoice(youtubeSetting.value, youtubeSettingsStatus)) youtubeSetting.value = readYoutubeChoice();
  });
  let selectedYoutubeUrl = null;

  const youtubeEmbedUrl = (url) => {
    const videoId = youtubeVideoId(url);
    if (!videoId) return '';
    // YouTube requires a meaningful HTTPS Referer for WebView embeds. The native
    // bundle has a local Tauri origin, so it uses the narrowly scoped production
    // embed document; the browser keeps its direct, already working iframe.
    const nativeEmbed = nativeShellDetected;
    const embed = new URL(nativeEmbed
      ? `https://151.243.181.177/embed/youtube/${videoId}`
      : `https://www.youtube.com/embed/${videoId}`);
    if (!nativeEmbed) {
      embed.searchParams.set('playsinline', '1');
      embed.searchParams.set('autoplay', '1');
      embed.searchParams.set('controls', '1');
      embed.searchParams.set('fs', '1');
      embed.searchParams.set('origin', window.location.origin);
    }
    const time = url.searchParams.get('t') || url.searchParams.get('start') || url.hash.match(/^#t=(.+)$/)?.[1] || '';
    const parts = time.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    const seconds = /^\d+$/.test(time) ? Number(time) : parts ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0) : 0;
    if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 2147483647) embed.searchParams.set('start', String(seconds));
    return embed.href;
  };

  const youtubeFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const syncYoutubeFullscreenButton = () => {
    const expanded = youtubeDialog.classList.contains('is-app-fullscreen') || Boolean(youtubeFullscreenElement());
    youtubeFullscreen.textContent = expanded ? tr('Свернуть', 'Collapse') : tr('На весь экран', 'Fullscreen');
    youtubeFullscreen.setAttribute('aria-label', expanded ? tr('Свернуть видео', 'Collapse video') : tr('Развернуть видео', 'Expand video'));
  };
  const setYoutubeAppFullscreen = (expanded) => {
    youtubeDialog.classList.toggle('is-app-fullscreen', expanded);
    document.body.classList.toggle('youtube-app-fullscreen-open', expanded);
    syncYoutubeFullscreenButton();
  };
  const clearYoutubePlayer = () => {
    setYoutubeAppFullscreen(false);
    youtubePlayer.replaceChildren();
    youtubePlayer.hidden = true;
    youtubeTools.hidden = true;
    youtubeDialog.classList.remove('is-playing', 'is-short', 'has-open-error');
  };

  let stopInlineYoutube = null;
  let exitInlineVideoFullscreen = null;
  const playYoutubeCard = (card, url, nativeVideo = false, initialPlaybackState = null) => {
    stopInlineYoutube?.();
    releaseConversationEnd();
    const chatId = activeChatId;
    const mediaTrigger = card.matches?.('[data-open-media]') ? card : card.querySelector?.('[data-open-media]');
    const bubble = card.closest('.message-bubble');
    const bubbleStack = bubble?.closest('.message-bubble-stack');
    const album = nativeVideo ? card.closest('.message-media-album') : null;
    const player = make('div', 'message-youtube-player');
    player.classList.add('is-loading');
    const mobileInlinePlayer = mobileLayoutPreference.matches;
    const previewRect = nativeVideo ? card.getBoundingClientRect?.() : null;
    const thumbnail = card.querySelector?.('img.video-thumbnail, img');
    const decodedRatio = thumbnail?.naturalWidth > 0 && thumbnail?.naturalHeight > 0 ? thumbnail.naturalWidth / thumbnail.naturalHeight : 0;
    const previewRatio = decodedRatio || Number(card.dataset?.mediaAspectRatio || mediaTrigger?.dataset?.mediaAspectRatio
      || card.querySelector?.('[data-media-aspect-ratio]')?.dataset?.mediaAspectRatio);
    player.classList.toggle('is-mobile-inline', mobileInlinePlayer);
    player.classList.toggle('is-short', url.pathname.startsWith('/shorts/'));
    if (Number.isFinite(previewRatio) && previewRatio > 0) {
      player.style.setProperty('--inline-video-aspect-ratio', String(previewRatio));
      player.classList.toggle('is-short', previewRatio < 1);
    }
    const sizeDesktopInlineVideo = (ratio) => {
      if (!nativeVideo || mobileInlinePlayer) return;
      const height = Math.min(420, window.innerHeight * .56);
      const width = Number.isFinite(ratio) && ratio < 1 ? Math.max(240, Math.min(420, Math.round(height * ratio))) : 560;
      player.style.setProperty('--inline-player-width', `${width}px`);
      bubbleStack?.style.setProperty('--inline-player-width', `${width}px`);
    };
    sizeDesktopInlineVideo(previewRatio);
    if (mobileInlinePlayer && previewRect?.height >= 120) {
      player.style.setProperty('--inline-player-width', `${Math.round(previewRect.width)}px`);
      player.style.setProperty('--inline-player-height', `${Math.round(previewRect.height)}px`);
      bubbleStack?.style.setProperty('--inline-player-width', `${Math.round(previewRect.width)}px`);
      player.classList.add('has-preserved-size');
    }
    const ambient = make('span', 'message-video-ambient');
    ambient.setAttribute('aria-hidden', 'true');
    if (thumbnail?.currentSrc || thumbnail?.src) {
      ambient.style.backgroundImage = `url("${thumbnail.currentSrc || thumbnail.src}")`;
      player.classList.add('has-video-ambient');
    }
    const frame = make(nativeVideo ? 'video' : 'iframe');
    const requiresMacVideoBlob = nativeVideo && packagedMac && isNativeApiResource(url.href);
    frame.title = nativeVideo ? tr('Видеоплеер', 'Video player') : tr('Видеоплеер YouTube', 'YouTube video player');
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    if (!nativeVideo) frame.src = youtubeEmbedUrl(url);
    if (nativeVideo) {
      frame.controls = true; frame.playsInline = true; frame.preload = 'metadata';
      frame.addEventListener('loadedmetadata', () => {
        if (!frame.videoWidth || !frame.videoHeight) return;
        const ratio = frame.videoWidth / frame.videoHeight;
        player.style.setProperty('--inline-video-aspect-ratio', String(ratio));
        player.classList.toggle('is-short', ratio < 1);
        sizeDesktopInlineVideo(ratio);
      });
    }
    const actionMenu = make('details', 'message-video-menu');
    const actionToggle = make('summary');
    actionToggle.setAttribute('aria-label', tr('Действия с видео', 'Video actions'));
    actionToggle.title = tr('Действия с видео', 'Video actions');
    actionToggle.innerHTML = iconMarkup('more');
    const actions = make('div', 'message-youtube-actions');
    actions.setAttribute('role', 'menu');
    let originalUrl = url;
    if (nativeVideo && mediaTrigger?.dataset?.mediaOriginalUrl) {
      try { originalUrl = safeMessageUrl(new URL(mediaTrigger.dataset.mediaOriginalUrl, window.location.href).href) || url; }
      catch { originalUrl = url; }
    }
    const external = make('a', 'message-link', nativeVideo ? tr('Открыть ↗', 'Open ↗') : 'YouTube ↗');
    external.href = originalUrl.href;
    external.target = '_blank';
    external.rel = 'noopener noreferrer';
    external.setAttribute('data-youtube-external', '');
    external.setAttribute('role', 'menuitem');
    const close = make('button', '', tr('Свернуть', 'Collapse'));
    close.type = 'button';
    close.setAttribute('role', 'menuitem');
    const fullscreen = make('button', '', tr('На весь экран', 'Fullscreen'));
    fullscreen.type = 'button';
    fullscreen.setAttribute('aria-label', tr('На весь экран', 'Fullscreen'));
    fullscreen.title = tr('На весь экран', 'Fullscreen');
    fullscreen.setAttribute('role', 'menuitem');
    fullscreen.innerHTML = `${iconMarkup('expand')}<span>${tr('На весь экран', 'Fullscreen')}</span>`;
    const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
    let disposed = false;
    let inlineVideoBlobUrl = '';
    let inlineVideoAbortController = null;
    const releaseInlineVideoSource = () => {
      inlineVideoAbortController?.abort();
      inlineVideoAbortController = null;
      if (inlineVideoBlobUrl) URL.revokeObjectURL(inlineVideoBlobUrl);
      inlineVideoBlobUrl = '';
    };
    const syncFullscreenButton = () => {
      const expanded = player.classList.contains('is-app-fullscreen') || Boolean(fullscreenElement());
      const label = expanded ? tr('Выйти из полного экрана', 'Exit fullscreen') : tr('На весь экран', 'Fullscreen');
      fullscreen.setAttribute('aria-label', label); fullscreen.title = label;
      fullscreen.innerHTML = `${iconMarkup(expanded ? 'close' : 'expand')}<span>${label}</span>`;
    };
    const leaveAppFullscreen = () => {
      player.classList.remove('is-app-fullscreen');
      document.body.classList.remove('inline-video-fullscreen-open');
      if (exitInlineVideoFullscreen === leaveAppFullscreen) exitInlineVideoFullscreen = null;
      syncFullscreenButton();
    };
    const enterAppFullscreen = () => {
      if (disposed || !player.isConnected) return;
      player.classList.add('is-app-fullscreen');
      document.body.classList.add('inline-video-fullscreen-open');
      exitInlineVideoFullscreen = leaveAppFullscreen;
      actionMenu.open = false;
      syncFullscreenButton();
    };
    let expandingInlineVideo = false;
    const expandInlineVideo = async (leaveNativeFullscreen = false) => {
      if (disposed || expandingInlineVideo || !mediaTrigger) return;
      expandingInlineVideo = true;
      const state = { time: frame.currentTime, paused: frame.paused, rate: frame.playbackRate,
        quality: selectedQuality, muted: frame.muted, volume: frame.volume };
      try {
        // The bottom browser control expands the video alone. Hand it to the
        // same complete player as the upper button, retaining quality/speed.
        // Exit first so disposal cannot close the new viewer's fullscreen.
        if (leaveNativeFullscreen && fullscreenElement() === frame) {
          const exit = document.exitFullscreen || document.webkitExitFullscreen;
          if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
        }
        if (disposed || !player.isConnected || activeChatId !== chatId) return;
        openMediaViewer(mediaTrigger, state, (playbackState) => {
          if (activeChatId !== chatId || !card.isConnected || app.classList.contains('is-locked')) return;
          playYoutubeCard(card, url, true, playbackState);
          card.parentElement?.querySelector('[data-inline-video-expand]')?.focus({ preventScroll: true });
        });
        await openViewerVideoFullscreen();
      } finally { expandingInlineVideo = false; }
    };
    const onFullscreenChange = () => {
      syncFullscreenButton();
      if (nativeVideo && !mobileInlinePlayer && fullscreenElement() === frame) void expandInlineVideo(true);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    fullscreen.addEventListener('click', async () => {
      actionMenu.open = false;
      if (nativeVideo && mediaTrigger) {
        await expandInlineVideo();
        return;
      }
      if (player.classList.contains('is-app-fullscreen')) { leaveAppFullscreen(); return; }
      if (fullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
        return;
      }
      const request = player.requestFullscreen || player.webkitRequestFullscreen;
      if (request) {
        try {
          await Promise.race([
            Promise.resolve(request.call(player)),
            new Promise((_, reject) => window.setTimeout(() => reject(new Error('fullscreen-timeout')), 900)),
          ]);
          if (fullscreenElement()) return;
        } catch { /* Android WebView commonly rejects or ignores this API. */ }
      } else if (nativeVideo && typeof frame.webkitEnterFullscreen === 'function') {
        try { frame.webkitEnterFullscreen(); return; }
        catch { /* Continue with the in-app fullscreen surface. */ }
      }
      enterAppFullscreen();
    });
    actions.append(external, fullscreen, close);
    if (nativeVideo) {
      frame.setAttribute('controlslist', mobileInlinePlayer ? 'nodownload nofullscreen' : 'nodownload');
      const download = make('button', '', tr('Скачать', 'Download')); download.type = 'button';
      download.setAttribute('role', 'menuitem');
      download.addEventListener('click', () => { void downloadViewerMedia({ url: url.href, originalUrl: originalUrl.href, kind: 'video', download: mediaTrigger?.dataset?.mediaDownload || '', title: mediaTrigger?.dataset?.mediaTitle || 'takt-video', mime: mediaTrigger?.dataset?.mediaMime || '' }, download); });
      actions.insertBefore(download, fullscreen);
    }
    actionMenu.append(actionToggle, actions);
    actions.addEventListener('click', (event) => { if (!event.target.closest('select, label')) actionMenu.open = false; });
    const status = make('p', 'inline-video-error'); status.hidden = true;
    status.setAttribute('role', 'status');
    const retry = make('button', 'inline-video-retry', tr('Повторить загрузку', 'Retry loading'));
    retry.type = 'button'; retry.hidden = true;
    if (!nativeVideo) {
      const titleLink = make('a', 'message-link message-youtube-title', card.querySelector?.('.youtube-preview-title')?.textContent || 'YouTube');
      titleLink.href = url.href;
      titleLink.target = '_blank';
      titleLink.rel = 'noopener noreferrer';
      titleLink.setAttribute('data-youtube-external', '');
      player.append(titleLink);
      void youtubePreviewTitle(youtubeVideoId(url)).then((title) => { if (title && !disposed) titleLink.textContent = title; });
    }
    player.append(ambient, frame, actionMenu, status, retry);
    if (nativeVideo && mediaTrigger) {
      const expand = make('button', 'inline-video-expand');
      expand.type = 'button'; expand.dataset.inlineVideoExpand = '';
      expand.setAttribute('aria-label', tr('Развернуть видео', 'Expand video'));
      expand.title = tr('Развернуть видео', 'Expand video'); expand.innerHTML = iconMarkup('expand');
      expand.addEventListener('click', () => fullscreen.click());
      player.append(expand);
    }
    let retryCount = 0;
    let inlinePlayback = null;
    let selectedQuality = initialPlaybackState?.quality || 'original';
    let compatibilityFallback = false;
    let loadingTimer;
    const loaded = () => {
      if (disposed) return;
      window.clearTimeout(loadingTimer); player.classList.remove('is-loading'); retry.hidden = true;
      status.textContent = compatibilityFallback
        ? tr('Более высокое качество не удалось воспроизвести на этом устройстве. Включена совместимая версия.',
          'Higher quality could not play on this device. A compatible version is now selected.') : '';
      status.hidden = !compatibilityFallback;
    };
    const waiting = () => {
      if (disposed) return;
      window.clearTimeout(loadingTimer); status.hidden = true; retry.hidden = true;
      loadingTimer = window.setTimeout(() => {
        status.textContent = tr('Видео долго не отвечает. Можно повторить или открыть снаружи.', 'Video is taking too long. Retry or open externally.');
        status.hidden = false; retry.hidden = retryCount >= 2;
      }, 12000);
    };
    waiting();
    if (nativeVideo) {
      const qualityLabel = make('label', 'inline-video-quality', tr('Качество', 'Quality'));
      const qualitySelect = make('select'); qualitySelect.setAttribute('aria-label', tr('Качество видео', 'Video quality'));
      qualityLabel.append(qualitySelect); actions.prepend(qualityLabel);
      const syncQualityOptions = (qualities, selected) => {
        syncVideoQualitySelect(qualitySelect, qualities, selected);
      };
      inlinePlayback = createViewerVideoPlayback({
        item: { originalUrl: originalUrl.href, url: url.href }, video: frame,
        initialState: initialPlaybackState,
        preferCompatibleSource: packagedAndroid,
        isCurrent: () => !disposed && player.isConnected,
        prepare: async (sourceUrl, signal) => {
          releaseInlineVideoSource();
          if (!requiresMacVideoBlob) return streamNativeVideoSource(sourceUrl);
          const controller = new AbortController(); inlineVideoAbortController = controller;
          const cancel = () => controller.abort();
          signal?.addEventListener('abort', cancel, { once: true });
          if (signal?.aborted) cancel();
          let source;
          try { source = await fetchMacVideoBlobSource(sourceUrl, controller.signal); }
          finally { signal?.removeEventListener('abort', cancel); }
          if (disposed || controller.signal.aborted) { URL.revokeObjectURL(source); return ''; }
          inlineVideoAbortController = null; inlineVideoBlobUrl = source;
          return source;
        },
        onReady: loaded,
        onBlocked: () => {
          window.clearTimeout(loadingTimer); player.classList.remove('is-loading');
          status.textContent = tr('Нажмите ▶, чтобы начать просмотр', 'Press ▶ to start watching');
          status.hidden = false;
        },
        onOptions: syncQualityOptions,
        onPreparing: () => {
          window.clearTimeout(loadingTimer);
          status.textContent = tr('Готовим видео…', 'Preparing video…');
          status.hidden = false; retry.hidden = true;
        },
        onError: (error) => {
          window.clearTimeout(loadingTimer); player.classList.remove('is-loading'); status.hidden = false;
          status.textContent = error?.message || tr('Не удалось воспроизвести видео. Повторите загрузку или откройте оригинал снаружи.',
            'Could not play video. Retry loading or open the original externally.');
          retry.hidden = retryCount >= 2;
        },
        onQuality: (qualities, selected, fallback) => {
          selectedQuality = selected.id; compatibilityFallback = fallback;
          qualitySelect.replaceChildren(...qualities.map((quality) => {
            const option = make('option', '', quality.label); option.value = quality.id; return option;
          }));
          qualitySelect.value = selected.id; qualitySelect.disabled = qualities.length < 2;
          waiting();
        },
      });
      qualitySelect.addEventListener('change', () => { actionMenu.open = false; void inlinePlayback.select(qualitySelect.value); });
      frame.addEventListener('playing', loaded); frame.addEventListener('waiting', waiting);
    } else frame.addEventListener('load', loaded);
    retry.addEventListener('click', () => {
      if (retryCount >= 2) return;
      retryCount++; retry.hidden = true; waiting();
      if (nativeVideo) void inlinePlayback.retry();
      else frame.src = youtubeEmbedUrl(url);
    });
    card.hidden = true;
    card.after(player);
    album?.querySelectorAll('.attachment-image').forEach(figure => {
      const image = figure.querySelector('img');
      if (image?.naturalWidth > 0 && image?.naturalHeight > 0) figure.style.setProperty('--inline-album-image-ratio', String(image.naturalWidth / image.naturalHeight));
    });
    album?.classList.add('has-inline-video');
    if (mobileInlinePlayer) enterAppFullscreen();
    if (nativeVideo) void inlinePlayback.select(selectedQuality);
    bubble?.classList.add('has-youtube-player');
    bubble?.classList.toggle('has-native-video-player', nativeVideo);
    const stop = () => {
      if (disposed) return;
      disposed = true;
      inlinePlayback?.dispose();
      window.clearTimeout(loadingTimer);
      observer.disconnect();
      leaveAppFullscreen();
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      if (fullscreenElement() && (fullscreenElement() === player || player.contains(fullscreenElement()))) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) void Promise.resolve(exit.call(document)).catch(() => {});
      }
      if (nativeVideo) { frame.pause(); frame.removeAttribute('src'); frame.load(); }
      releaseInlineVideoSource();
      player.remove();
      card.hidden = false;
      album?.classList.remove('has-inline-video');
      album?.querySelectorAll('.attachment-image').forEach(figure => figure.style.removeProperty('--inline-album-image-ratio'));
      bubble?.classList.remove('has-youtube-player', 'has-native-video-player');
      bubbleStack?.style.removeProperty('--inline-player-width');
      if (stopInlineYoutube === stop) stopInlineYoutube = null;
    };
    const observer = new MutationObserver(() => { if (!player.isConnected || activeChatId !== chatId || app.classList.contains('is-locked')) stop(); });
    observer.observe(messageArea, { childList: true, subtree: true });
    observer.observe(app, { attributes: true, attributeFilter: ['class'] });
    stopInlineYoutube = stop;
    close.addEventListener('click', () => { stop(); card.focus({ preventScroll: true }); });
    window.requestAnimationFrame(() => {
      if (!player.isConnected) return;
      player.classList.add('is-visible');
      if (!mobileInlinePlayer) player.scrollIntoView({ block: 'nearest' });
    });
  };

  const handleYoutubeMessageLink = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && event.button !== 0) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a.message-link, a.message-link-preview, .shared-links a');
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-youtube-external')) return;
    if (typeof hasSelectedTextWithin === 'function' && hasSelectedTextWithin(link.closest?.('.message-row') || link)) return;
    const url = safeMessageUrl(link.href);
    if (url && /\.(mp4|webm|ogv|mov|m4v)$/i.test(url.pathname) && link.closest?.('.message-row')) {
      event.preventDefault(); clearYoutubePlayer();
      const card = link.matches?.('.message-link-preview') ? link : link.closest('.message-bubble')?.querySelector('.message-link-preview') || link;
      playYoutubeCard(card, url, true);
      return;
    }
    if (!youtubeVideoId(url)) return;
    const titleOpensExternally = Boolean(event.target.closest?.('.youtube-preview-title'));
    if (packagedAndroid || titleOpensExternally) {
      const invoke = window.__TAURI__?.core?.invoke;
      if (typeof invoke !== 'function') return; // Browser keeps native link navigation.
      event.preventDefault();
      clearYoutubePlayer();
      stopInlineYoutube?.();
      void waitForClientOperation(invoke('open_external_url', { url: url.href }), 8000)
        .catch(() => showToast(tr('Не удалось открыть YouTube. Проверьте приложение и повторите попытку.', 'Could not open YouTube. Check the app and retry.')));
      return;
    }
    if (readYoutubeChoice() === 'external') return;
    event.preventDefault();
    clearYoutubePlayer();
    if (link.matches?.('.message-link-preview') && link.closest('.message-row')) {
      playYoutubeCard(link, url);
      return;
    }
    stopInlineYoutube?.();
    selectedYoutubeUrl = url;
    youtubeExternal.href = url.href;
    youtubeComments.href = `https://www.youtube.com/watch?v=${youtubeVideoId(url)}`;
    youtubePlay.hidden = false;
    youtubeRemember.checked = false;
    youtubePreference.hidden = false;
    youtubeHint.textContent = '';
    openAppDialog(youtubeDialog);
    if (readYoutubeChoice() === 'inline') playYoutube();
  };

  const playYoutube = () => {
    if (!youtubeDialog.open || !selectedYoutubeUrl || youtubePlayer.childElementCount) return;
    const src = youtubeEmbedUrl(selectedYoutubeUrl);
    if (!src) return;
    const frame = make('iframe');
    frame.title = tr('Видеоплеер YouTube', 'YouTube video player');
    frame.referrerPolicy = 'strict-origin';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    frame.src = src;
    youtubePlayer.append(frame);
    youtubePlayer.hidden = false;
    youtubePlay.hidden = true;
    youtubeTools.hidden = false;
    youtubePreference.hidden = true;
    youtubeDialog.classList.add('is-playing');
    youtubeDialog.classList.toggle('is-short', selectedYoutubeUrl.pathname.startsWith('/shorts/'));
    if (mobileLayoutPreference.matches) setYoutubeAppFullscreen(true);
    youtubeHint.textContent = tr('Управление воспроизведением — в плеере. Комментарии и канал — на YouTube.', 'Playback controls are in the player. Comments and the channel are on YouTube.');
    if (youtubeRemember.checked) saveYoutubeChoice('inline');
  };
  youtubePlay.addEventListener('click', playYoutube);
  const openYoutubeExternal = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && ![0, 1].includes(event.button))) return;
    const link = event.currentTarget;
    const url = safeMessageUrl(link.href);
    if (!url) { event.preventDefault(); return; }
    youtubeHint.textContent = '';
    const remember = !youtubePreference.hidden && youtubeRemember.checked;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') {
      if (remember) saveYoutubeChoice('external');
      return; // Keep the browser's synchronous link activation.
    }
    event.preventDefault();
    const failure = (error) => {
      if (!youtubeDialog.open || selectedYoutubeUrl?.href !== activeUrl) return;
      youtubeDialog.classList.add('has-open-error');
      youtubeTools.hidden = false;
      youtubeHint.textContent = /not found|unknown command|not allowed|not permitted/i.test(String(error?.message || error))
        ? tr('Открытие браузера требует оболочки Такта 0.8.6 или новее. Пока можно скопировать ссылку.', 'Opening a browser requires Takt 0.8.6 or newer. You can copy the link instead.')
        : tr('Браузер не открылся. Повторите попытку или скопируйте ссылку.', 'The browser did not open. Retry or copy the link.');
    };
    const activeUrl = selectedYoutubeUrl?.href;
    // Handle this dialog directly; report errors inside the modal, above its backdrop.
    void waitForClientOperation(Promise.resolve().then(() => invoke('open_external_url', { url: url.href })), 8000)
      .then(() => { if (remember) saveYoutubeChoice('external'); }).catch(failure);
  };
  youtubeExternal.addEventListener('click', openYoutubeExternal);
  youtubeExternal.addEventListener('auxclick', openYoutubeExternal);
  youtubeComments.addEventListener('click', openYoutubeExternal);
  youtubeComments.addEventListener('auxclick', openYoutubeExternal);
  app.querySelector('[data-youtube-copy]').addEventListener('click', () => {
    if (!selectedYoutubeUrl) return;
    void navigator.clipboard.writeText(selectedYoutubeUrl.href).then(() => {
      youtubeHint.textContent = tr('Ссылка скопирована', 'Link copied');
    }).catch(() => { youtubeHint.textContent = tr('Не удалось скопировать ссылку.', 'Could not copy the link.'); });
  });
  youtubeFullscreen.addEventListener('click', async () => {
    const frame = youtubePlayer.querySelector('iframe');
    if (!frame) return;
    if (youtubeDialog.classList.contains('is-app-fullscreen')) { setYoutubeAppFullscreen(false); return; }
    if (mobileLayoutPreference.matches) { setYoutubeAppFullscreen(true); return; }
    const activeFullscreen = youtubeFullscreenElement();
    if (activeFullscreen) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
      syncYoutubeFullscreenButton();
      return;
    }
    const request = youtubePlayer.requestFullscreen || youtubePlayer.webkitRequestFullscreen;
    if (request) {
      try {
        await Promise.race([
          Promise.resolve(request.call(youtubePlayer)),
          new Promise((_, reject) => window.setTimeout(() => reject(new Error('fullscreen-timeout')), 900)),
        ]);
        if (youtubeFullscreenElement()) { syncYoutubeFullscreenButton(); return; }
      } catch { /* Fall back to the application fullscreen surface. */ }
    }
    setYoutubeAppFullscreen(true);
  });
  document.addEventListener('fullscreenchange', syncYoutubeFullscreenButton);
  document.addEventListener('webkitfullscreenchange', syncYoutubeFullscreenButton);
  youtubeDialog.addEventListener('close', () => {
    if (youtubeDialog.open) return;
    clearYoutubePlayer();
    selectedYoutubeUrl = null;
    youtubeExternal.removeAttribute('href');
    youtubeComments.removeAttribute('href');
  });
  const suspendYoutubePlayback = () => {
    stopInlineYoutube?.();
    if (!youtubePlayer.childElementCount) return;
    clearYoutubePlayer();
    youtubePlay.hidden = false;
    youtubeHint.textContent = tr('Просмотр остановлен. Нажмите «Смотреть в Такте», чтобы запустить снова.', 'Playback stopped. Choose Watch in Takt to start again.');
  };

  const messageBodyElement = (body) => {
    const paragraph = make('p', 'message-body');
    if (globalThis.TaktTextFormatting) return globalThis.TaktTextFormatting.render(paragraph, body, (target, text) => {
      let cursor = 0;
      for (const match of extractMessageLinks(text)) {
        appendHotsText(target, text.slice(cursor, match.index));
        const link = make('a', 'message-link', match.text); link.href = match.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        target.append(link); cursor = match.end;
      }
      appendHotsText(target, text.slice(cursor));
    });
    const value = String(body || '');
    let cursor = 0;
    for (const match of extractMessageLinks(value)) {
      if (match.index > cursor) {
        const text = value.slice(cursor, match.index);
        if (text.includes(':hots_')) appendHotsText(paragraph, text); else paragraph.append(document.createTextNode(text));
      }
      const link = make('a', 'message-link', match.text);
      link.href = match.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `${tr('Открыть ссылку', 'Open link')}: ${match.text}`);
      paragraph.append(link);
      cursor = match.end;
    }
    if (cursor < value.length) {
      const text = value.slice(cursor);
      if (text.includes(':hots_')) appendHotsText(paragraph, text); else paragraph.append(document.createTextNode(text));
    }
    return paragraph;
  };

  const syncHotsComposerPreview = () => {
    const composer = composerRow.closest('.composer');
    let preview = composer.querySelector('[data-hots-composer-preview]');
    if (messageInput.isRich) { preview?.remove(); return; }
    const body = messageInput.value;
    const active = [...body.matchAll(/:hots_[a-z]+_[a-z]+:/g)].some(([token]) => hotsEmojis.has(token));
    if (!active) { preview?.remove(); return; }
    if (!preview) {
      preview = make('div', 'hots-composer-preview'); preview.dataset.hotsComposerPreview = '';
      composer.querySelector('.composer-row').before(preview);
    }
    preview.replaceChildren(make('small', '', tr('Так будет выглядеть сообщение', 'Message preview')), messageBodyElement(body));
  };

  const messageLinkPreview = (body) => {
    const url = firstMessageUrl(body);
    if (!url) return null;
    const card = make('a', 'message-link-preview');
    card.href = url.href;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
    const videoId = youtubeVideoId(url);
    const directVideo = /\.(mp4|webm|ogv|mov|m4v)$/i.test(url.pathname);
    if (videoId) {
      card.classList.add('youtube-preview');
      const media = make('span', 'youtube-preview-media');
      media.dataset.youtubePreviewId = videoId;
      const play = make('span', 'youtube-preview-play');
      play.setAttribute('aria-hidden', 'true');
      const image = make('img');
      image.alt = '';
      image.width = 480;
      image.height = 270;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('load', () => media.classList.add('is-ready'), { once: true });
      media.append(image, play);
      card.append(media);
    } else if (directVideo) {
      card.classList.add('youtube-preview');
      const preview = make('span', 'direct-video-preview');
      preview.setAttribute('aria-hidden', 'true');
      const play = make('span', 'youtube-preview-play');
      play.setAttribute('aria-hidden', 'true');
      card.append(preview, play);
    } else {
      card.append(make('span', 'message-link-preview-icon', '↗'));
      card.classList.add('without-image');
    }
    const copy = make('span', 'message-link-preview-copy');
    const isShort = videoId && url.pathname.startsWith('/shorts/');
    const title = make('strong', videoId ? 'youtube-preview-title' : '', videoId ? (isShort ? 'YouTube Shorts' : 'YouTube') : directVideo ? tr('Видео', 'Video') : url.hostname.replace(/^www\./, ''));
    copy.append(
      title,
      make('small', '', `${url.hostname.replace(/^www\./, '')}${url.pathname === '/' ? '' : url.pathname}`),
    );
    // Keep the video title at the top of the card. It remains a direct link
    // to YouTube while the thumbnail opens the in-chat player.
    if (videoId) card.prepend(copy);
    else card.append(copy);
    if (videoId) {
      loadYoutubePreview(card.querySelector('.youtube-preview-media'));
    }
    return card;
  };

  const messageSignature = (message) => JSON.stringify({
    id: message.id, body: message.body, kind: message.kind, mine: message.mine,
    sender_id: message.sender_id, sender: message.sender, avatar: message.avatar,
    edited_at: message.edited_at, deleted_at: message.deleted_at,
    deleted: message.deleted, pending: message.pending, queued: message.queued, failed: message.failed, send_error: message.send_error,
    attachment: attachmentContentSignature(message.attachment),
    attachments: message.attachments?.map(attachmentContentSignature),
    media: message.media ? {
      provider: message.media.provider, provider_id: message.media.provider_id,
      kind: message.media.kind, url: message.media.url, preview_url: message.media.preview_url,
      title: message.media.title,
    } : null,
    reply: message.reply, forward: message.forward, transcript: message.transcript,
  });

  const isSingleEmoji = (value) => /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)$/u.test(String(value || '').trim())
    || (typeof hotsEmojis !== 'undefined' && hotsEmojis.has(String(value || '').trim()));
  const isCompactMessage = (message, chatKind, visibleBody) => chatKind === 'direct'
    && !message.deleted && !message.failed && !message.attachment && !message.attachments?.length && !message.media && !message.reply
    && !message.transcript && !message.reactions?.length && !firstMessageUrl(visibleBody) && !String(visibleBody || '').includes('\n')
    && String(visibleBody || '').length <= 72;

  const messageAuthorKey = (message) => String(message.sender_id || `${message.mine ? 'mine' : 'peer'}:${message.sender || ''}`);

  const retainMessageMedia = (currentRow, nextRow, message) => {
    const sameClient = Boolean(message.client_id && currentRow?.dataset.outboxClientId === message.client_id);
    if (!currentRow || currentRow.dataset.messageAuthorKey !== messageAuthorKey(message)
      || (currentRow.dataset.messageId !== String(message.id) && !sameClient)) return;
    const previous = [...currentRow.querySelectorAll('.message-media > .message-media-open')];
    const replacements = [...nextRow.querySelectorAll('.message-media > .message-media-open')];
    if (previous.length !== replacements.length) return;
    replacements.forEach((button, index) => {
      const old = previous[index], figure = button.parentElement;
      if (old.dataset.mediaKind !== button.dataset.mediaKind
        || old.parentElement.classList.contains('is-spoiler') !== figure.classList.contains('is-spoiler')
        // Upload names are limited to 240 characters by the server. The same
        // confirmed client/album position must keep its local frame even when
        // that harmless normalization changes the displayed title.
        || (old.dataset.mediaUrl !== button.dataset.mediaUrl && (!sameClient
          || String(old.dataset.mediaTitle || '').slice(0, 240) !== String(button.dataset.mediaTitle || '').slice(0, 240)))) return;
      const frame = old.querySelector('.attachment-preview-retained')
        || old.querySelector('img.attachment-preview-upgrade') || old.querySelector('img');
      const image = button.querySelector('img');
      if (!image || !frame?.complete || !frame.naturalWidth) return;
      // Move the decoded node itself: its local Blob URL may be revoked as soon
      // as the send is acknowledged. Never reuse it for another message/author.
      mediaFullObserver?.unobserve(frame);
      delete frame.dataset.fullMediaUrl; delete frame.dataset.fullMediaVisible;
      frame.classList.remove('attachment-preview-upgrade'); frame.classList.add('attachment-preview-retained');
      frame.style.opacity = '1'; frame.setAttribute('aria-hidden', 'true'); button.append(frame);
      figure.classList.remove('is-loading', 'is-unavailable');
      const retire = async () => {
        const ready = button.querySelector('img:not(.attachment-preview-retained):not(.attachment-preview-upgrade)');
        if (!ready || (ready.dataset.previewQuality === 'thumb' && ready.dataset.fullMediaVisible !== 'true')) return;
        try { await ready.decode?.(); } catch { return; }
        if (frame.parentElement !== button || !ready.naturalWidth) return;
        image.removeEventListener('load', retire);
        button.removeEventListener('takt-preview-ready', retire);
        frame.style.opacity = '0';
        window.setTimeout(() => { if (frame.parentElement === button) frame.remove(); },
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 260);
      };
      image.addEventListener('load', retire);
      button.addEventListener('takt-preview-ready', retire);
      if (image.complete && image.naturalWidth) void retire();
    });
  };

  const retainMessageAvatar = (currentRow, nextRow, message) => {
    const current = currentRow?.querySelector?.(':scope > .message-author-avatar');
    const replacement = nextRow?.querySelector?.(':scope > .message-author-avatar');
    if (!current || !replacement || currentRow.dataset.messageAuthorKey !== messageAuthorKey(message)) return;
    current.className = replacement.className;
    current.type = replacement.type;
    for (const name of ['action', 'profileMessageId']) {
      if (replacement.dataset[name]) current.dataset[name] = replacement.dataset[name];
      else delete current.dataset[name];
    }
    const label = replacement.getAttribute('aria-label');
    if (label) current.setAttribute('aria-label', label); else current.removeAttribute('aria-label');
    const senderName = message.mine ? tr('Вы', 'You') : (message.sender || tr('Собеседник', 'Contact'));
    const avatarValue = message.avatar || (message.mine ? serverState?.current_user?.avatar : '') || senderName;
    const avatarFallback = message.mine ? (serverState?.current_user?.display_name || senderName) : senderName;
    setAvatar(current, avatarValue, avatarFallback, message.sender_id);
    replacement.replaceWith(current);
  };

  const compareMessagesChronologically = (left, right) => {
    // Server IDs define history order. An unacknowledged local send has no
    // server clock yet, and must not precede messages already received.
    const leftId = Number(left?.sort_id || left?.id);
    const rightId = Number(right?.sort_id || right?.id);
    const leftConfirmed = Number.isSafeInteger(leftId) && leftId > 0;
    const rightConfirmed = Number.isSafeInteger(rightId) && rightId > 0;
    if (leftConfirmed && rightConfirmed && leftId !== rightId) return leftId - rightId;
    if (leftConfirmed !== rightConfirmed) return leftConfirmed ? -1 : 1;
    const leftTime = Date.parse(left?.created_at || '');
    const rightTime = Date.parse(right?.created_at || '');
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
    return String(left?.client_id || left?.id || '').localeCompare(String(right?.client_id || right?.id || ''));
  };

  const isMessageGroupStart = (message, previousMessage) => {
    if (message?.kind === 'system' || previousMessage?.kind === 'system') return true;
    if (!previousMessage || messageAuthorKey(message) !== messageAuthorKey(previousMessage)) return true;
    if (calendarDateKey(message.created_at) !== calendarDateKey(previousMessage.created_at)) return true;
    const createdAt = Date.parse(message.created_at || '');
    const previousCreatedAt = Date.parse(previousMessage.created_at || '');
    return !Number.isFinite(createdAt) || !Number.isFinite(previousCreatedAt) || createdAt - previousCreatedAt > 5 * 60 * 1000;
  };

  const isMessageGroupStartAfterRow = (message, previousRow) => {
    if (message?.kind === 'system' || previousRow?.classList.contains('is-system')) return true;
    if (!previousRow || previousRow.dataset.messageAuthorKey !== messageAuthorKey(message)) return true;
    if (calendarDateKey(message.created_at) !== calendarDateKey(previousRow.dataset.messageCreatedAt)) return true;
    const createdAt = Date.parse(message.created_at || '');
    const previousCreatedAt = Date.parse(previousRow.dataset.messageCreatedAt || '');
    return !Number.isFinite(createdAt) || !Number.isFinite(previousCreatedAt) || createdAt - previousCreatedAt > 5 * 60 * 1000;
  };

  const messageReactions = (message, existing = null) => {
    if (!message.reactions?.length) return null;
    const reactions = existing || make('div', 'message-reactions');
    const previous = new Map([...reactions.children].map(button => [button.dataset.messageReaction, button]));
    const desired = [];
    message.reactions.forEach((reaction) => {
      const old = previous.get(reaction.emoji);
      if (old?.dataset.reactionSignature === JSON.stringify(reaction)) { desired.push(old); return; }
      const button = old || make('button', 'message-reaction');
      const retainedFaces = new Map([...button.querySelectorAll('.reaction-face')].map(face => [face.dataset.avatarExpectedUserId, face]));
      button.classList.toggle('is-mine', Boolean(reaction.mine));
      button.textContent = `${reaction.emoji} ${reaction.count}`;
      button.title = '';
      button.dataset.reactionSignature = JSON.stringify(reaction);
      button.setAttribute('aria-pressed', String(Boolean(reaction.mine)));
      button.setAttribute('aria-label', `${reaction.emoji} · ${reaction.count}`);
      button.type = 'button'; button.dataset.messageReaction = reaction.emoji; button.dataset.messageId = message.id;
      const users = reaction.users || [];
      if (users.length) {
        button.textContent = reaction.emoji;
        const faces = make('span', 'reaction-faces');
        users.slice(0, 3).forEach(user => {
          const face = setAvatar(retainedFaces.get(String(user.id)) || make('span', 'reaction-face'), user.avatar || user.display_name, user.display_name, user.id);
          face.setAttribute('aria-hidden', 'true'); faces.append(face);
        });
        button.append(faces);
        if (reaction.count > 3) button.append(make('span', 'reaction-count', String(reaction.count)));
        button.title = users.slice(0, 8).map(user => user.display_name).join(', ');
      }
      desired.push(button);
    });
    for (const button of previous.values()) if (!desired.includes(button)) { animateReactionRemoval(button); button.remove(); }
    desired.forEach((button, index) => {
      if (reactions.children[index] !== button) reactions.insertBefore(button, reactions.children[index] || null);
    });
    return reactions;
  };

  const animateReactionRemoval = button => {
    if (motionPreference.matches || !button?.isConnected) return;
    const rect = button.getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
    const ghost = button.cloneNode(true);
    ghost.removeAttribute('data-message-reaction'); ghost.removeAttribute('data-message-id');
    ghost.setAttribute('aria-hidden', 'true'); ghost.tabIndex = -1;
    Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', pointerEvents: 'none', zIndex: '20', animation: 'none' });
    app.append(ghost);
    const animation = ghost.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.88)' }], { duration: 140, easing: 'ease-out' });
    animation.finished.catch(() => {}).finally(() => ghost.remove());
  };
  let reactionPress = null;
  let suppressReactionClickUntil = 0;
  const showReactionPeople = (button) => {
    const message = messagesById.get(String(button.dataset.messageId));
    const reaction = message?.reactions?.find(item => item.emoji === button.dataset.messageReaction);
    if (!reaction) return;
    const dialog = make('dialog', 'reaction-people-dialog');
    dialog.setAttribute('aria-label', tr('Реакции', 'Reactions'));
    const header = make('div', 'reaction-people-header');
    header.append(make('strong', '', `${reaction.emoji} · ${reaction.count}`));
    const close = make('button', '', '×'); close.type = 'button';
    close.setAttribute('aria-label', tr('Закрыть', 'Close'));
    close.addEventListener('click', () => dialog.close()); header.append(close); dialog.append(header);
    const list = make('div', 'reaction-people-list'); dialog.append(list);
    const users = reaction.users || []; let shown = 0;
    const more = make('button', 'reaction-people-more', tr('Показать ещё', 'Show more')); more.type = 'button';
    const appendPeople = () => {
      users.slice(shown, shown + 50).forEach(user => {
        const row = make('div', 'reaction-person');
        row.append(setAvatar(make('span', 'reaction-person-avatar'), user.avatar || user.display_name, user.display_name, user.id), make('span', '', user.display_name));
        list.append(row);
      });
      shown += 50; more.hidden = shown >= users.length;
    };
    more.addEventListener('click', appendPeople); dialog.append(more); appendPeople();
    if (!users.length) list.append(make('p', '', tr('Список участников пока недоступен', 'Participants are not available yet')));
    dialog.addEventListener('close', () => { releaseObservedMedia(dialog); dialog.remove(); }, { once: true });
    app.append(dialog); dialog.showModal();
  };
  messageArea.addEventListener('pointerdown', event => {
    const button = event.target.closest('.message-reaction');
    if (!button || event.pointerType === 'mouse') return;
    const press = { x: event.clientX, y: event.clientY, timer: 0 };
    reactionPress = press;
    press.timer = window.setTimeout(() => {
      reactionPress = null; suppressReactionClickUntil = Date.now() + 900;
      showReactionPeople(button);
    }, 500);
  });
  const cancelReactionPress = () => { if (reactionPress) window.clearTimeout(reactionPress.timer); reactionPress = null; };
  messageArea.addEventListener('pointermove', event => {
    if (reactionPress && Math.hypot(event.clientX - reactionPress.x, event.clientY - reactionPress.y) > 10) cancelReactionPress();
  });
  for (const name of ['pointerup', 'pointercancel', 'scroll']) messageArea.addEventListener(name, cancelReactionPress);
  messageArea.addEventListener('click', event => {
    if (Date.now() < suppressReactionClickUntil && event.target.closest('.message-reaction')) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  messageArea.addEventListener('contextmenu', event => {
    const button = event.target.closest('.message-reaction');
    if (!button) return;
    event.preventDefault(); event.stopPropagation(); cancelReactionPress();
    if (Date.now() >= suppressReactionClickUntil) showReactionPeople(button);
  });

  const syncMessageQuickActions = (bubble, message) => {
    if (!bubble) return;
    const current = [...bubble.children].find((child) => child.classList.contains('message-quick-actions')) || null;
    const available = !message.pending && !message.failed && !message.deleted;
    if (!available) { current?.remove(); return; }
    if (current) return;
    const actions = make('div', 'message-quick-actions');
    const menuButton = make('button', 'message-menu-trigger');
    const menuLabel = tr('Ещё действия', 'More actions');
    menuButton.innerHTML = iconMarkup('more');
    menuButton.type = 'button';
    menuButton.dataset.action = 'message-menu';
    menuButton.dataset.tooltip = menuLabel;
    menuButton.setAttribute('aria-label', menuLabel);
    actions.append(menuButton);
    bubble.append(actions);
  };

  const syncAttachmentUploadStates = (row, message) => {
    if (!row?.querySelectorAll) return;
    const attachments = message.attachments?.length ? message.attachments : [message.attachment].filter(Boolean);
    const badges = [...row.querySelectorAll('[data-attachment-upload-state]')];
    badges.forEach((badge, index) => {
      const next = attachmentUploadState(attachments[index]);
      if (next) {
        // Preserve the badge's visual state during frequent byte progress events.
        // Replacing the DOM node restarted its transition on every callback.
        if (badge.className !== next.className) badge.className = next.className;
        if (badge.textContent !== next.textContent) badge.textContent = next.textContent;
        if (badge.title !== next.title) { badge.title = next.title; badge.setAttribute('aria-label', next.title); }
      } else badge.remove();
    });
  };

  const messageUploadStatusLabel = (message) => {
    if (message.queued) return typeof navigator === 'undefined' || canReachServer() ? tr('В очереди', 'Queued') : tr('Ждёт сети', 'Waiting for network');
    const value = Math.max(0, Math.min(99, Number(message.upload_progress || 0)));
    return (message.upload_total > 1 ? `${tr('Файл', 'File')} ${message.upload_index}/${message.upload_total} · ` : '') + `${value}%`;
  };

  const syncMessageRowState = (row, message, chatKind = 'direct') => {
    if (!row) return;
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
    const signatures = syncMessageRowState.signatures ||= new WeakMap();
    const stateSignature = JSON.stringify([currentLocale, chatKind, typeof navigator === 'undefined' ? true : canReachServer(), message]);
    if (signatures.get(row) === stateSignature) return;
    signatures.set(row, stateSignature);
    const visibleBody = message.body;
    row.dataset.messageId = message.id;
    row.dataset.messageSignature = messageSignature(message);
    row.dataset.messageCreatedAt = message.created_at || row.dataset.messageCreatedAt || '';
    if (message.client_id) row.dataset.outboxClientId = message.client_id;
    row.classList.toggle('is-pending', Boolean(message.pending));
    row.classList.toggle('is-failed', Boolean(message.failed));
    row.classList.toggle('has-reactions', Boolean(message.reactions?.length));
    row.dataset.messageSignature = messageSignature(message);
    row.classList.toggle('is-compact', isCompactMessage(message, chatKind, visibleBody));
    row.classList.toggle('is-hero-sticker', !message.deleted && message.media?.provider === 'takt');
    row.classList.toggle('is-single-emoji', !message.deleted && !message.attachment && !message.attachments?.length && !message.media && !message.reply && !message.forward && isSingleEmoji(visibleBody));
    const bubble = row.querySelector('.message-bubble');
    const bubbleStack = row.querySelector('.message-bubble-stack');
    const meta = row.querySelector('.message-meta');
    const oldFooter = row.querySelector('.message-footer');
    const oldReactions = row.querySelector('.message-reactions');
    const nextReactions = messageReactions(message, oldReactions);
    syncMessageQuickActions(bubble, message);
    syncAttachmentUploadStates(row, message);
    if (nextReactions) {
      const footer = oldFooter || make('div', 'message-footer');
      if (!oldReactions) footer.prepend(nextReactions);
      if (meta && bubble) bubble.insertBefore(meta, bubble.querySelector('.message-quick-actions'));
      if (!oldFooter) bubbleStack?.append(footer);
    } else {
      oldReactions?.querySelectorAll('.message-reaction').forEach(animateReactionRemoval);
      oldReactions?.remove();
      if (meta && bubble && meta.parentElement !== bubble) {
        bubble.insertBefore(meta, bubble.querySelector('.message-quick-actions'));
      }
      oldFooter?.remove();
    }
    const progress = bubble?.querySelector('.message-upload-progress');
    if (progress) {
      const value = Math.max(0, Math.min(99, Number(message.upload_progress || 0)));
      const fill = progress.querySelector('i');
      const label = progress.querySelector('small');
      if (fill) fill.style.width = `${Math.max(3, value)}%`;
      if (label) label.textContent = messageUploadStatusLabel(message);
    }
    const receipt = row.querySelector('.message-receipt');
    if (receipt && message.mine) {
      const receiptStatus = message.failed ? 'failed' : message.queued ? 'queued' : message.pending ? 'sending' : message.read_at ? 'read' : message.delivered_at ? 'delivered' : 'sent';
      const receiptLabel = message.failed ? tr('Ошибка отправки', 'Send failed') : message.queued ? tr('В очереди', 'Queued') : message.pending ? tr('Отправляется', 'Sending') : message.read_at ? tr('Прочитано', 'Read') : message.delivered_at ? tr('Доставлено, не прочитано', 'Delivered, unread') : tr('Отправлено', 'Sent');
      receipt.dataset.status = receiptStatus;
      receipt.textContent = receiptStatus === 'failed' ? '!' : '';
      if (receiptStatus === 'sent' || receiptStatus === 'delivered') receipt.innerHTML = iconMarkup('mail');
      if (receiptStatus === 'read') receipt.innerHTML = iconMarkup('mail-open');
      receipt.setAttribute('aria-label', receiptLabel); receipt.title = receiptLabel;
    }
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
  };

  const messageRow = (message, chatKind = 'direct', showIdentity = true) => {
    const visibleBody = message.body;
    if (message.kind === 'system' && String(message.body || '').startsWith('__TAKT_CALL__:')) {
      const [, , mode = 'audio'] = String(message.body).split(':');
      const row = make('article', 'message-row is-system');
      row.dataset.messageId = message.id; row.dataset.messageSignature = messageSignature(message);
      row.dataset.messageAuthorKey = messageAuthorKey(message); row.dataset.messageCreatedAt = message.created_at || '';
      const notice = make('div', 'call-event-message');
      const icon = make('span'); icon.innerHTML = iconMarkup('phone');
      const copy = make('span');
      copy.append(
        make('strong', '', message.mine ? tr('Звонок не состоялся', 'Call not answered') : tr('Пропущенный звонок', 'Missed call')),
        make('small', '', `${mode === 'video' ? tr('Видеозвонок', 'Video call') : tr('Аудиозвонок', 'Audio call')} · ${formatTime(message.created_at)}`),
      );
      notice.append(icon, copy); row.append(notice);
      messagesById.set(String(message.id), message);
      return row;
    }
    if (message.kind === 'system' && String(message.body || '').startsWith('__TAKT_BLOCK__:')) {
      const [, rawBlockerId, action = 'blocked'] = String(message.body).split(':');
      const mine = Number(rawBlockerId) === Number(serverState?.current_user?.id);
      const row = make('article', 'message-row is-system');
      row.dataset.messageId = message.id; row.dataset.messageSignature = messageSignature(message);
      row.dataset.messageAuthorKey = messageAuthorKey(message); row.dataset.messageCreatedAt = message.created_at || '';
      const notice = make('div', 'call-event-message block-event-message');
      const icon = make('span'); icon.innerHTML = iconMarkup('shield');
      const copy = make('span');
      const label = action === 'unblocked'
        ? (mine ? tr('Вы разблокировали пользователя', 'You unblocked this user') : tr('Пользователь разблокировал вас', 'This user unblocked you'))
        : (mine ? tr('Вы заблокировали пользователя', 'You blocked this user') : tr('Пользователь заблокировал вас', 'This user blocked you'));
      copy.append(make('strong', '', label), make('small', '', formatTime(message.created_at)));
      notice.append(icon, copy); row.append(notice);
      messagesById.set(String(message.id), message);
      return row;
    }
    const compactText = isCompactMessage(message, chatKind, visibleBody);
    const visualAttachment = (message.attachments?.length ? message.attachments : [message.attachment])
      .filter(Boolean).some((attachment) => Boolean(previewableAttachmentKind(attachment.content_type)));
    const stateClass = message.pending ? ' is-pending' : message.failed ? ' is-failed' : '';
    const row = make('article', `message-row ${message.mine ? 'outgoing' : 'incoming'}${showIdentity ? ' has-identity' : ' is-continuation'}${message.kind === 'voice' ? ' voice-message' : ''}${message.media || visualAttachment ? ' has-media' : ''}${message.reactions?.length ? ' has-reactions' : ''}${message.deleted ? ' is-deleted' : ''}${compactText ? ' is-compact' : ''}${stateClass}`);
    row.dataset.messageId = message.id;
    row.classList.toggle('is-single-emoji', !message.deleted && !message.attachment && !message.attachments?.length && !message.media && !message.reply && !message.forward && isSingleEmoji(visibleBody));
    row.classList.toggle('is-hero-sticker', !message.deleted && message.media?.provider === 'takt');
    row.dataset.messageSignature = messageSignature(message);
    const senderName = message.mine ? tr('Вы', 'You') : (message.sender || tr('Собеседник', 'Contact'));
    row.dataset.messageSender = senderName;
    row.dataset.messageAuthorKey = messageAuthorKey(message);
    row.dataset.messageGroupStart = String(showIdentity);
    row.dataset.messageCreatedAt = message.created_at || '';
    row.dataset.messageBody = visibleBody || '';
    if (message.client_id && (message.pending || message.failed)) row.dataset.outboxClientId = message.client_id;
    if (message.failed) {
      row.dataset.chatId = message.chat_id;
      row.dataset.retryBody = message.body;
      row.dataset.retryClientId = message.client_id || '';
      if (message.reply?.id) {
        row.dataset.retryReplyId = message.reply.id;
        row.dataset.retryReplySender = message.reply.sender || '';
        row.dataset.retryReplyBody = message.reply.body || '';
      }
    }
    const content = make('div', 'message-content');
    if (showIdentity) {
      const author = make(message.mine ? 'div' : 'button', `message-author${message.mine ? ' is-mine' : ''}`);
      if (!message.mine) {
        author.type = 'button'; author.dataset.action = 'open-peer-profile'; author.dataset.profileMessageId = message.id;
        author.setAttribute('aria-label', `${tr('Открыть профиль', 'Open profile')}: ${senderName}`);
      }
      author.append(make('strong', '', senderName));
      content.append(author);
    }
    const bubbleStack = make('div', 'message-bubble-stack');
    const bubble = make('div', 'message-bubble');
    if (message.forward) {
      const forwarded = make('div', 'message-forwarded-label');
      forwarded.innerHTML = iconMarkup('forward');
      forwarded.append(make('span', '', `${tr('Переслано от', 'Forwarded from')} ${message.forward.sender || tr('пользователя', 'a user')}`));
      bubble.append(forwarded);
    }
    if (message.reply) {
      const quoteWrap = make('div', 'message-quote-wrap');
      const quote = make('button', 'message-quote');
      quote.type = 'button'; quote.dataset.action = 'jump-reply'; quote.dataset.replyId = message.reply.id;
      const replySender = message.reply.sender || tr('Сообщение', 'Message');
      const replyBody = message.reply.body;
      const quotePreview = compactMediaPreview(message.reply, 'message-quote-preview');
      const quoteIcon = make('span', 'message-quote-icon'); quoteIcon.innerHTML = iconMarkup('reply');
      quoteIcon.setAttribute('aria-hidden', 'true');
      const quoteCopy = make('span', 'message-quote-copy');
      const quoteText = message.reply.quote ? compactMessagePreviewText({body: message.reply.quote}) : compactMessagePreviewText({ ...message.reply, body: replyBody });
      const quoteHeading = make('strong', 'message-quote-heading');
      const quoteAuthor = make('span', 'message-quote-author', replySender);
      quoteAuthor.title = replySender;
      quoteHeading.append(quoteIcon, quoteAuthor);
      const quoteContent = make('span', 'message-quote-text'); appendHotsText(quoteContent, quoteText);
      const quoteLink = message.reply.quote ? null : replyLinkPresentation(message.reply);
      if (quoteLink) {
        quote.classList.add('is-link-quote');
        quote.title = quoteLink.original;
        quoteContent.classList.add('message-quote-link');
        quoteContent.replaceChildren(make('span', 'message-quote-link-host', quoteLink.host),
          make('span', 'message-quote-link-label', quoteLink.label));
      }
      quote.setAttribute('aria-label', `${tr('Перейти к исходному сообщению', 'Go to original message')}. ${replySender}: ${quoteLink?.original || quoteText}`);
      quoteCopy.append(quoteHeading, quoteContent);
      quote.append(quoteCopy);
      if (quotePreview) quote.append(quotePreview);
      quoteWrap.append(quote);
      bubble.append(quoteWrap);
    }
    const attachment = messageAttachmentAlbum(message) || messageAttachment(message);
    if (attachment) {
      bubble.append(attachment);
      if (attachment.matches?.('.message-media-album')) bubble.classList.add('has-media-album');
    }
    const media = providerMedia(message);
    if (media) bubble.append(media);
    const visualMedia = media || (attachment?.matches?.('.message-media, .message-media-album') ? attachment : null);
    if (visualMedia?.classList?.contains('attachment-image')) bubbleStack.classList.add('is-image-preview');
    if (visualMedia?.dataset.mediaPreviewWidth) {
      bubbleStack.style.setProperty('--media-preview-width', `${visualMedia.dataset.mediaPreviewWidth}px`);
    }
    if (attachment?.matches?.('.message-media-album')) {
      bubbleStack.style.setProperty('--media-preview-width', '440px');
      if (!attachment.classList.contains('has-video')) bubbleStack.classList.add('is-album-preview');
    }
    const attachmentCount = message.attachments?.length || 0;
    const repeatsAttachmentName = Boolean(
      isGeneratedAlbumBody(message, visibleBody)
      || (attachmentCount <= 1 && message.attachment && visibleBody && visibleBody === message.attachment.name)
    );
    if (!message.media && !repeatsAttachmentName && (visibleBody || !message.reply) && (!message.attachment || (visibleBody && message.attachment.kind !== 'voice'))) {
      const fallback = message.reply_to_id && message.provisional ? tr('Ответ на сообщение', 'Reply to a message') : tr('Сообщение недоступно', 'Message unavailable');
      bubble.append(messageBodyElement(visibleBody || fallback));
      const linkPreview = messageLinkPreview(visibleBody);
      if (linkPreview) bubble.append(linkPreview);
    }
    if (message.pending && message.attachment) {
      const progress = make('div', 'message-upload-progress');
      const track = make('span'); const fill = make('i'); fill.style.width = `${Math.max(3, Number(message.upload_progress || 0))}%`; track.append(fill);
      progress.append(track, make('small', '', messageUploadStatusLabel(message)));
      bubble.append(progress);
    }
    if (message.failed && message.send_error) {
      const error = make('small', 'message-send-error', message.send_error);
      error.setAttribute('role', 'status');
      bubble.append(error);
    }
    if (message.transcript) {
      const toggle = make('button', 'transcript-toggle', tr('Показать расшифровку', 'Show transcript'));
      toggle.type = 'button'; toggle.dataset.action = 'transcript'; toggle.setAttribute('aria-expanded', 'false');
      const transcript = make('div', 'transcript'); transcript.hidden = true; transcript.dataset.transcript = '';
      transcript.append(make('p', '', message.transcript));
      bubble.append(toggle, transcript);
    }
    const reactions = messageReactions(message);
    const meta = make('div', 'message-meta');
    meta.append(make('time', '', formatTime(message.created_at)));
    if (message.edited_at) meta.append(make('span', 'message-edited', tr('изменено', 'edited')));
    if (message.mine) {
      if (message.failed) {
        const retry = make('button', 'message-retry', tr('Повторить', 'Retry'));
        retry.type = 'button';
        retry.dataset.action = 'retry-message';
        const discard = make('button', 'message-discard', tr('Удалить', 'Delete'));
        discard.type = 'button'; discard.dataset.action = 'discard-failed-message';
        meta.append(retry, discard);
      }
      if (message.pending && message.attachment) {
        const cancel = make('button', 'message-cancel-upload', tr('Отменить', 'Cancel'));
        cancel.type = 'button'; cancel.dataset.action = 'cancel-outbox'; meta.append(cancel);
      }
      const receiptStatus = message.failed ? 'failed' : message.queued ? 'queued' : message.pending ? 'sending' : message.read_at ? 'read' : message.delivered_at ? 'delivered' : 'sent';
      const receiptLabel = message.failed ? tr('Ошибка отправки', 'Send failed') : message.queued ? tr('В очереди', 'Queued') : message.pending ? tr('Отправляется', 'Sending') : message.read_at ? tr('Прочитано', 'Read') : message.delivered_at ? tr('Доставлено, не прочитано', 'Delivered, unread') : tr('Отправлено', 'Sent');
      const receipt = make('span', 'message-receipt');
      receipt.dataset.status = receiptStatus;
      if (receiptStatus === 'failed') receipt.textContent = '!';
      if (receiptStatus === 'sent' || receiptStatus === 'delivered') receipt.innerHTML = iconMarkup('mail');
      if (receiptStatus === 'read') receipt.innerHTML = iconMarkup('mail-open');
      receipt.setAttribute('aria-label', receiptLabel);
      receipt.title = receiptLabel;
      meta.append(receipt);
    }
    bubble.append(meta);
    const bubbleLine = make('div', 'message-bubble-line');
    syncMessageQuickActions(bubble, message);
    bubbleStack.append(bubble);
    if (reactions) {
      const footer = make('div', 'message-footer');
      footer.append(reactions);
      bubbleStack.append(footer);
    }
    bubbleLine.append(bubbleStack);
    content.append(bubbleLine);
    if (showIdentity) {
      const avatarValue = message.avatar || (message.mine ? serverState?.current_user?.avatar : '') || senderName;
      const avatarFallback = message.mine ? (serverState?.current_user?.display_name || senderName) : senderName;
      const avatar = setAvatar(make('button', `message-author-avatar${message.mine ? ' is-mine' : ''}`), avatarValue, avatarFallback, message.sender_id);
      avatar.type = 'button';
      if (message.mine) {
        avatar.dataset.action = 'open-own-profile';
        avatar.setAttribute('aria-label', tr('Открыть свой профиль', 'Open your profile'));
      } else {
        avatar.type = 'button'; avatar.dataset.action = 'open-peer-profile'; avatar.dataset.profileMessageId = message.id;
        avatar.setAttribute('aria-label', `${tr('Открыть профиль', 'Open profile')}: ${senderName}`);
      }
      row.append(avatar, content);
    } else row.append(make('span', 'message-author-spacer'), content);
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
    return row;
  };

  const syncEarlierMessagesControl = (chatId, hiddenCount, nextBefore = null) => {
    const existing = messageArea.querySelector('.earlier-messages');
    if (!(hiddenCount > 0) && !nextBefore) {
      existing?.remove();
      return null;
    }
    const control = existing || make('button', 'earlier-messages');
    control.type = 'button';
    control.dataset.action = 'load-earlier-messages';
    control.dataset.chatId = String(chatId);
    const pending = nextBefore && historyPageRequests.get(Number(chatId))?.epoch === historyNavigationEpoch;
    control.disabled = Boolean(pending && !hiddenCount);
    control.dataset.loadFailed = String(Boolean(!hiddenCount && nextBefore && historyLoadErrors.has(Number(chatId))));
    control.textContent = hiddenCount > 0 ? tr(
      `Показать предыдущие сообщения · ${hiddenCount}`,
      `Show earlier messages · ${hiddenCount}`,
    ) : pending ? tr('Загружаем историю…', 'Loading history…')
      : historyLoadErrors.has(Number(chatId)) ? tr('Повторить загрузку истории', 'Retry loading history')
        : tr('Загрузить предыдущие сообщения', 'Load earlier messages');
    if (!existing) messageArea.prepend(control);
    return control;
  };

  const syncLaterMessagesControl = (chatId, nextAfter = null) => {
    const existing = messageArea.querySelector('.later-messages');
    if (!nextAfter) { existing?.remove(); return; }
    const control = existing || make('button', 'later-messages');
    control.type = 'button';
    control.dataset.action = 'load-later-messages';
    control.dataset.chatId = String(chatId);
    const pending = laterHistoryPageRequests.get(Number(chatId))?.epoch === historyNavigationEpoch;
    control.disabled = pending;
    control.textContent = pending ? tr('Загружаем следующие сообщения…', 'Loading newer messages…')
      : laterHistoryLoadErrors.has(Number(chatId)) ? tr('Повторить загрузку следующих сообщений', 'Retry loading newer messages')
        : tr('Показать следующие сообщения', 'Show newer messages');
    if (messageArea.lastElementChild !== control) messageArea.append(control);
  };

  const captureReadingAnchor = () => {
    const area = messageArea.getBoundingClientRect();
    for (const row of messageArea.querySelectorAll('.message-row[data-message-id]:not(.is-window-retained)')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > area.top + 1 && rect.top < area.bottom) {
        return { id: row.dataset.messageId, clientId: row.dataset.outboxClientId, offset: rect.top - area.top };
      }
    }
    return null;
  };

  const restoreReadingAnchor = (anchor, fallbackTop) => {
    const anchorId = anchor?.id ? CSS.escape(String(anchor.id)) : '';
    const clientId = anchor?.clientId ? CSS.escape(String(anchor.clientId)) : '';
    const row = (anchorId && messageArea.querySelector(`.message-row[data-message-id="${anchorId}"]:not(.is-window-retained)`))
      || (clientId && messageArea.querySelector(`.message-row[data-outbox-client-id="${clientId}"]:not(.is-window-retained)`));
    // Use the current position, not an old scrollTop: browser clamping or a
    // concurrent layout adjustment may already have moved the scrollport.
    messageArea.scrollTop = row
      ? messageArea.scrollTop + row.getBoundingClientRect().top - messageArea.getBoundingClientRect().top - anchor.offset
      : fallbackTop;
  };

  const syncConversationDateDividers = (messages) => {
    const state = syncConversationDateDividers.state ||= { widths: new Map(), locale: '', fontPending: false };
    if (state.locale !== currentLocale) {
      state.locale = currentLocale;
      state.widths.clear();
      state.formatter = new Intl.DateTimeFormat(currentLocale, { dateStyle: 'full' });
    }
    const existing = new Map([...messageArea.querySelectorAll('.date-divider')].map((divider) => [divider.dateTime, divider]));
    const rows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')]
      .map((row) => [row.dataset.messageId, row]));
    const dividers = [];
    const today = calendarDateKey(new Date());
    let changed = false;
    let previousDay = '';
    messages.forEach((message) => {
      const day = calendarDateKey(message.created_at);
      if (!day || day === previousDay) return;
      const row = rows.get(String(message.id));
      if (!row) return;
      previousDay = day;
      const divider = existing.get(day) || make('time', 'date-divider');
      existing.delete(day);
      const labelKey = `${currentLocale}:${today}:${day}`;
      if (divider.dataset.dateLabelKey !== labelKey) {
        const date = new Date(message.created_at);
        divider.dateTime = day;
        divider.textContent = formatConversationDate(date);
        divider.setAttribute('aria-label', state.formatter.format(date));
        divider.dataset.dateLabelKey = labelKey;
        changed = true;
      }
      if (divider.nextSibling !== row) { messageArea.insertBefore(divider, row); changed = true; }
      dividers.push(divider);
    });
    existing.forEach((divider) => { divider.remove(); changed = true; });
    const syncDividerWidths = (remeasure = false) => {
      if (remeasure) state.widths.clear();
      if (!state.measure) {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (context) {
          const style = getComputedStyle(dateScrollIndicator);
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
            + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) + 4;
          state.measure = (label) => Math.ceil(context.measureText(label).width + padding);
        }
      }
      const missing = dividers.filter((divider) => !state.widths.has(divider.textContent));
      // Text metrics do not trigger layout of the newly inserted history rows.
      if (!state.measure) missing.forEach((divider) => divider.style.removeProperty('--date-divider-inline-size'));
      missing.forEach((divider) => state.widths.set(divider.textContent, state.measure
        ? state.measure(divider.textContent) : Math.ceil(divider.scrollWidth + 4)));
      const widestDivider = Math.max(0, ...state.widths.values());
      if (!widestDivider) return;
      dividers.forEach((divider) => divider.style.setProperty('--date-divider-inline-size', `${widestDivider}px`));
      dateScrollIndicator.style.setProperty('--date-divider-inline-size', `${widestDivider}px`);
    };
    state.syncWidth = syncDividerWidths;
    if (changed) { dateScrollIndicator.hidden = true; syncDividerWidths(); }
    if (document.fonts?.status === 'loading' && !state.fontPending) {
      state.fontPending = true;
      document.fonts.ready.then(() => window.requestAnimationFrame(() => {
        state.fontPending = false;
        state.syncWidth?.(true);
      }));
    }
  };

  const syncConversationDateIndicator = () => {
    const dividers = [...messageArea.querySelectorAll('.date-divider')];
    if (!dividers.length) { dateScrollIndicator.hidden = true; return; }
    const scrollAnchor = messageArea.getBoundingClientRect().top + 12;
    let low = 0, high = dividers.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (dividers[mid].getBoundingClientRect().top <= scrollAnchor) low = mid;
      else high = mid - 1;
    }
    const activeDivider = dividers[low];
    dateScrollIndicator.textContent = activeDivider.textContent;
    dateScrollIndicator.dateTime = activeDivider.dateTime;
    dateScrollIndicator.setAttribute('aria-label', activeDivider.getAttribute('aria-label') || activeDivider.textContent);
    dateScrollIndicator.hidden = false;
  };

  const measureConversationWindow = (chatId) => {
    const state = conversationWindows.get(chatId);
    if (!state) return;
    const width = messageArea.clientWidth;
    if (state.width !== width) { state.heights.clear(); state.width = width; }
    const rows = [...messageArea.querySelectorAll('.message-row:not(.is-window-retained)')];
    const rects = rows.map((row) => row.getBoundingClientRect());
    const indexes = new Map(state.messages.map((message, index) => [String(message.id), index]));
    rows.forEach((row, index) => {
      const consecutive = rows[index + 1] && indexes.get(rows[index + 1].dataset.messageId) === indexes.get(row.dataset.messageId) + 1;
      state.heights.set(row.dataset.messageId,
        Math.max(1, (consecutive ? rects[index + 1].top : rects[index].bottom + 4) - rects[index].top));
    });
  };

  const conversationMessageHeight = (state, message) => state.heights.get(String(message.id))
    || (message.attachment || message.media ? 320 : 90 + Math.ceil(String(message.body || '').length / 40) * 18);

  const syncConversationWindowSpacers = (state) => {
    const height = (from, to) => state.messages.slice(from, to).reduce((sum, message) => sum + conversationMessageHeight(state, message), 0);
    const rows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')].map((row) => [row.dataset.messageId, row]));
    const insert = (from, to, before = null) => {
      const size = height(from, to);
      if (!size) return;
      const edge = from === 0 ? 'top' : before ? 'middle' : 'bottom';
      const spacer = make('div', `conversation-window-spacer is-${edge}`);
      spacer.setAttribute('aria-hidden', 'true'); spacer.style.height = `${size}px`;
      if (before?.previousElementSibling?.classList.contains('date-divider')) before = before.previousElementSibling;
      messageArea.insertBefore(spacer, before);
    };
    let previous = 0;
    state.visibleIndexes.forEach((index) => {
      insert(previous, index, rows.get(String(state.messages[index].id)));
      previous = index + 1;
    });
    insert(previous, state.messages.length);
  };

  const updateConversationWindow = () => {
    conversationWindowFrame = 0;
    const chatId = Number(activeChatId), state = conversationWindows.get(chatId);
    if (!state || loadingEarlierMessages || Number(renderedChatId) !== chatId || chatPanel.finishClose) return;
    const rows = [...messageArea.querySelectorAll('.message-row:not(.is-window-retained):not(.is-window-protected)')];
    if (!rows.length) return;
    const area = messageArea.getBoundingClientRect(), first = rows[0].getBoundingClientRect(), last = rows.at(-1).getBoundingClientRect();
    if (!(state.start > 0 && first.top > area.top - 450) && !(state.end < state.messages.length && last.bottom < area.bottom + 600)) return;
    const anchor = captureReadingAnchor();
    let index = anchor ? state.messages.findIndex((message) => String(message.id) === anchor.id) : -1;
    if (index < 0) {
      let position = messageArea.querySelector('.earlier-messages')?.offsetHeight || 0;
      index = state.messages.findIndex((message) => {
        position += conversationMessageHeight(state, message);
        return position > messageArea.scrollTop;
      });
      if (index < 0) index = state.messages.length - 1;
    }
    const start = Math.max(0, Math.min(index - 18, state.messages.length - conversationRenderLimit));
    if (start === state.start) return;
    const top = messageArea.scrollTop;
    loadingEarlierMessages = true;
    conversationRenderStart.set(chatId, start);
    renderMessages(conversationCache.get(chatId), true);
    restoreReadingAnchor(anchor, top);
    window.requestAnimationFrame(() => { loadingEarlierMessages = false; });
  };

  const scheduleConversationWindow = () => {
    if (!conversationWindowFrame) conversationWindowFrame = window.requestAnimationFrame(updateConversationWindow);
  };

  const renderPinnedList = () => {
    pinnedListItems.replaceChildren();
    activePinnedMessages.forEach((message) => {
      const item = make('button', 'pinned-list-item');
      item.type = 'button';
      item.dataset.action = 'jump-pinned-message';
      item.dataset.messageId = String(message.id);
      item.append(make('strong', '', compactMessagePreviewText(message)),
        make('small', '', [message.sender || '', formatTime(message.pinned_at || message.created_at)].filter(Boolean).join(' · ')));
      pinnedListItems.append(item);
    });
  };

  const syncPinnedMessages = (pinnedMessages = []) => {
    activePinnedMessages = pinnedMessages.filter((message) => message && !message.deleted);
    pinnedMessageIds.clear();
    activePinnedMessages.forEach((message) => pinnedMessageIds.add(String(message.id)));
    const current = activePinnedMessages[0];
    pinnedMessageBar.hidden = !current;
    if (!current) {
      delete pinnedMessageBar.dataset.messageId;
      pinnedMessageCopy.textContent = '';
      pinnedMessageCount.textContent = '';
      return;
    }
    pinnedMessageBar.dataset.messageId = String(current.id);
    pinnedMessageCopy.textContent = compactMessagePreviewText(current);
    pinnedMessageCount.textContent = activePinnedMessages.length > 1 ? `· ${activePinnedMessages.length}` : '';
    pinnedMessageBar.querySelector('.pinned-message-open')?.setAttribute('aria-label',
      `${tr('Показать закреплённые сообщения', 'Show pinned messages')}: ${activePinnedMessages.length}`);
    if (pinnedListDialog.open) renderPinnedList();
  };

  const combineConversationMessages = (confirmed, optimistic, failed) => {
    const localByClientId = new Map([...optimistic, ...failed].filter((message) => message.client_id)
      .map((message) => [message.client_id, message]));
    const visibleConfirmed = confirmed.filter((message) => {
      const local = message.mine && localByClientId.get(message.client_id);
      // An event can beat its POST response; an album is announced after its
      // first file. Keep the complete local bubble/progress until it settles.
      return !local || (!message.provisional && !((local.pending || local.failed) && local.attachments?.length));
    });
    const settledClientIds = new Set(visibleConfirmed.filter((message) => message.mine)
      .map((message) => message.client_id).filter(Boolean));
    const serverIds = new Map(confirmed.filter(message => message.mine && message.client_id)
      .map(message => [message.client_id, message.id]));
    const withServerOrder = message => serverIds.has(message.client_id)
      ? { ...message, sort_id: serverIds.get(message.client_id) } : message;
    const unsettled = (message) => !settledClientIds.has(message.client_id);
    // Sort by the provisional ID without changing local message identity or
    // payload: the existing decoded preview and row can be retained as-is.
    return [...visibleConfirmed, ...optimistic.filter(unsettled), ...failed.filter(unsettled)]
      .sort((left, right) => compareMessagesChronologically(withServerOrder(left), withServerOrder(right)));
  };

  const normalizeConversationWindowStart = (start, messageCount) => {
    // A refreshed bounded page can contain fewer messages than the previous
    // cached window. Never render only a spacer with no actual message rows.
    if (!Number.isInteger(start) || start >= messageCount) {
      return Math.max(0, messageCount - conversationRenderChunkSize);
    }
    return Math.max(0, start);
  };

  const renderMessages = (payload, preserveScroll = false, force = false) => {
    const renderStarted = Date.now();
    captureInlineMessageDraft(messageArea.querySelector('[data-inline-message-editor]'));
    messageArea.removeAttribute('aria-busy');
    syncPinnedMessages(payload.pinned_messages || []);
    payload = { ...payload, messages: payload.messages
      .map((message) => applyOutboxOperations(message, Number(payload.chat.id)))
      .filter((message) => message && !message.deleted) };
    const nearBottom = conversationFollowsEnd;
    const oldTop = messageArea.scrollTop;
    const anchor = preserveScroll && !nearBottom ? captureReadingAnchor() : null;
    const sameConversation = !force && renderedChatId === Number(payload.chat.id);
    const previousLastId = lastMessageId;
    const chatId = Number(payload.chat.id);
    if (sameConversation) measureConversationWindow(chatId);
    const combinedMessages = combineConversationMessages(payload.messages,
      [...(optimisticMessagesByChat.get(chatId)?.values() || [])], failedSendsByChat.get(chatId) || []);
    messageArea.classList.toggle('has-message-content', combinedMessages.length > 0);
    let windowStart = conversationRenderStart.get(chatId);
    if (!sameConversation) {
      windowStart = normalizeConversationWindowStart(undefined, combinedMessages.length);
    } else {
      windowStart = normalizeConversationWindowStart(windowStart, combinedMessages.length);
      if (nearBottom && !loadingEarlierMessages && combinedMessages.length > conversationRenderChunkSize
          && (combinedMessages.length - windowStart > conversationRenderChunkSize + 6
            || combinedMessages.length - windowStart < conversationRenderChunkSize)) {
        windowStart = Math.max(0, combinedMessages.length - conversationRenderChunkSize);
      }
    }
    conversationRenderStart.set(chatId, windowStart);
    const focusedIndex = payload.focus_message_id && combinedMessages.findIndex((message) => Number(message.id) === Number(payload.focus_message_id));
    if (payload.focus_message_id && focusedIndex >= 0 && !preserveScroll) {
      windowStart = Math.max(0, focusedIndex - 5);
      conversationRenderStart.set(chatId, windowStart);
    }
    const hasFocusedHistory = Boolean(payload.focus_message_id);
    const canReturnToResults = hasFocusedHistory && sourceResultsContext
      && Number(sourceResultsContext.chatId) === chatId && Number(sourceResultsContext.messageId) === Number(payload.focus_message_id);
    app.querySelector('[data-history-actions]')?.toggleAttribute('hidden', !hasFocusedHistory);
    const resultsReturn = app.querySelector('[data-history-return-context]');
    resultsReturn?.toggleAttribute('hidden', !canReturnToResults);
    if (canReturnToResults) resultsReturn.textContent = sourceResultsContext.kind === 'shared'
      ? tr('Назад к материалам', 'Back to shared items') : tr('Назад к поиску', 'Back to search');
    const windowEnd = Math.min(combinedMessages.length, windowStart + conversationRenderLimit);
    const visibleIndexes = new Set(Array.from({ length: windowEnd - windowStart }, (_, index) => windowStart + index));
    const editDraft = readInlineMessageDraft(chatId);
    const draftIndex = editDraft ? combinedMessages.findIndex((message) => Number(message.id) === editDraft.messageId) : -1;
    if (draftIndex >= 0) visibleIndexes.add(draftIndex);
    // Keep text selection and inline editing intact while the user works with them.
    const selection = window.getSelection?.();
    const savedSelection = sameConversation && selection && !selection.isCollapsed
      ? { anchorNode: selection.anchorNode, anchorOffset: selection.anchorOffset,
        focusNode: selection.focusNode, focusOffset: selection.focusOffset } : null;
    const activeEditor = sameConversation && document.activeElement?.closest?.('.inline-message-editor')
      ? document.activeElement : null;
    const editorSelection = typeof activeEditor?.setSelectionRange === 'function'
      ? [activeEditor.selectionStart, activeEditor.selectionEnd, activeEditor.selectionDirection] : null;
    const indexOfRow = (row) => row ? combinedMessages.findIndex((message) => String(message.id) === row.dataset.messageId) : -1;
    if (sameConversation) {
      const focused = indexOfRow(document.activeElement?.closest?.('.message-row'));
      if (focused >= 0) visibleIndexes.add(focused);
      const editing = indexOfRow(messageArea.querySelector('.message-row.is-editing'));
      if (editing >= 0) visibleIndexes.add(editing);
      if (selection && !selection.isCollapsed) {
        const start = indexOfRow(selection.anchorNode?.parentElement?.closest('.message-row'));
        const end = indexOfRow(selection.focusNode?.parentElement?.closest('.message-row'));
        if (start >= 0 && end >= 0) {
          for (let index = Math.min(start, end); index <= Math.max(start, end); index++) visibleIndexes.add(index);
        }
      }
    }
    conversationRenderStart.set(chatId, windowStart);
    const windowState = conversationWindows.get(chatId) || { heights: new Map(), width: messageArea.clientWidth };
    Object.assign(windowState, { messages: combinedMessages, start: windowStart, end: windowEnd,
      visibleIndexes: [...visibleIndexes].sort((a, b) => a - b) });
    conversationWindows.set(chatId, windowState);
    const visibleMessages = windowState.visibleIndexes.map((index) => combinedMessages[index]);
    const newRows = [];
    messagesById.clear();

    if (!sameConversation) {
      releaseObservedMedia(messageArea);
      messageArea.replaceChildren();
      syncEarlierMessagesControl(chatId, windowStart, payload.next_before);
      visibleMessages.forEach((message, index) => {
        const sourceIndex = windowState.visibleIndexes[index];
        messageArea.append(messageRow(message, payload.chat.kind, isMessageGroupStart(message, combinedMessages[sourceIndex - 1])));
      });
    } else {
      messageArea.querySelectorAll('.conversation-window-spacer').forEach((spacer) => spacer.remove());
      messageArea.querySelector('.empty-conversation')?.remove();
      messageArea.querySelector('.conversation-placeholder')?.remove();
      const earlierControl = syncEarlierMessagesControl(chatId, windowStart, payload.next_before);
      const existingRows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')].map((row) => [row.dataset.messageId, row]));
      const existingByClientId = new Map([...messageArea.querySelectorAll('.message-row[data-outbox-client-id]')]
        .map((row) => [row.dataset.outboxClientId, row]));
      const desiredIds = new Set(visibleMessages.map((message) => String(message.id)));
      const skipDateDividers = (node) => {
        // Rows about to leave the window are not insertion targets. Skipping
        // them keeps selected text, editors and players attached in place.
        while (node && (node.classList.contains('date-divider')
          || (node.classList.contains('message-row') && !desiredIds.has(node.dataset.messageId)))) node = node.nextSibling;
        return node;
      };
      let cursor = skipDateDividers(earlierControl?.nextSibling || messageArea.firstChild);
      visibleMessages.forEach((message, index) => {
        const id = String(message.id);
        let existing = existingRows.get(id);
        let settledOptimistic = false;
        if (!existing && message.client_id && existingByClientId.has(message.client_id)) {
          existing = existingByClientId.get(message.client_id);
          existingRows.delete(existing.dataset.messageId);
          settledOptimistic = true;
        }
        const sourceIndex = windowState.visibleIndexes[index];
        const showIdentity = isMessageGroupStart(message, combinedMessages[sourceIndex - 1]);
        let row = existing;
        if (settledOptimistic && !message.attachment && !message.media && existing.dataset.messageGroupStart === String(showIdentity)) {
          syncMessageRowState(existing, message, payload.chat.kind);
        } else if (!existing || existing.dataset.messageSignature !== messageSignature(message) || existing.dataset.messageGroupStart !== String(showIdentity)) {
          row = messageRow(message, payload.chat.kind, showIdentity);
          if (existing) {
            const replacesCursor = existing === cursor;
            retainMessageAvatar(existing, row, message);
            retainMessageMedia(existing, row, message);
            releaseObservedMedia(existing);
            existing.replaceWith(row);
            if (replacesCursor) cursor = row;
          } else newRows.push(row);
        } else syncMessageRowState(existing, message, payload.chat.kind);
        row.classList.remove('is-window-retained');
        row.classList.toggle('is-window-protected', sourceIndex < windowStart || sourceIndex >= windowEnd);
        if (row !== cursor) messageArea.insertBefore(row, cursor);
        cursor = skipDateDividers(row.nextSibling);
      });
      existingRows.forEach((row, id) => {
        if (!desiredIds.has(id)) {
          // A playing voice message keeps the same media element outside the window.
          if ([...row.querySelectorAll('audio, video')].some((media) => !media.paused && !media.ended)) {
            row.classList.add('is-window-retained');
          } else { releaseObservedMedia(row); row.remove(); }
        }
      });
    }

    syncConversationDateDividers(visibleMessages);
    syncConversationWindowSpacers(windowState);
    syncLaterMessagesControl(chatId, payload.next_after);
    // Moving an existing node with insertBefore may reset the browser's Range.
    if (savedSelection?.anchorNode?.isConnected && savedSelection.focusNode?.isConnected
      && (selection.anchorNode !== savedSelection.anchorNode || selection.anchorOffset !== savedSelection.anchorOffset
        || selection.focusNode !== savedSelection.focusNode || selection.focusOffset !== savedSelection.focusOffset)) {
      selection.setBaseAndExtent(savedSelection.anchorNode, savedSelection.anchorOffset,
        savedSelection.focusNode, savedSelection.focusOffset);
    }
    if (activeEditor?.isConnected && document.activeElement !== activeEditor) {
      activeEditor.focus({ preventScroll: true });
      if (editorSelection) activeEditor.setSelectionRange(...editorSelection);
    }

    if (!combinedMessages.length) {
      const empty = make('div', 'empty-conversation');
      const emptyIcon = make('span');
      emptyIcon.innerHTML = iconMarkup(payload.chat.saved ? 'star' : payload.chat.feed_key ? 'feed' : 'chat');
      empty.append(emptyIcon,
        make('strong', '', payload.chat.saved ? tr('Ваше личное пространство', 'Your private space') : payload.chat.feed_key ? tr('Ожидаем свежую подборку', 'Waiting for fresh posts') : tr('Начните разговор', 'Start a conversation')),
        make('p', '', payload.chat.saved ? tr('Сохраняйте сообщения, заметки и файлы для себя.', 'Keep messages, notes and files for yourself.') : payload.chat.feed_key ? tr('Новые публикации появятся здесь автоматически.', 'New posts will appear here automatically.') : tr('Первое сообщение останется в истории чата.', 'The first message will stay in this chat history.')));
      messageArea.append(empty);
    }
    renderedChatId = Number(payload.chat.id);
    restoreInlineMessageDraft(chatId, { focus: Boolean(activeEditor) });
    if (sameConversation) settleRemoteTyping(payload.chat.id, payload.messages, previousLastId);
    lastMessageId = latestConfirmedMessageId(payload.messages);
    const restoredStoredViewport = restoreStoredConversationViewport(chatId);
    if (restoredStoredViewport) { /* reload has already positioned the chat at its end */ }
    else if (loadingEarlierMessages) { /* revealEarlierMessages restores the exact visual anchor */ }
    else if (payload.focus_message_id && !preserveScroll) { /* openChat positions the requested source after render */ }
    else if (!preserveScroll) scrollConversationToEnd(false);
    else if (nearBottom) scrollConversationToEnd(newRows.length > 0);
    else restoreReadingAnchor(anchor, oldTop);
    observeConversationGeometry();
    syncConversationJumpBottom();
    if (!loadingEarlierMessages && nearBottom) animateMessages(newRows);
    recordUiMetric('ui_render_ms', mobileLayoutPreference.matches ? 'mobile' : 'desktop', Date.now() - renderStarted);
  };

  const mergeHistoryPage = (current, incoming) => {
    if (!current || Number(current.chat.id) !== Number(incoming.chat.id)
        || (current.focus_message_id || 0) !== (incoming.focus_message_id || 0)) return incoming;
    // A bounded latest page can be entirely newer than an old offline cache.
    // Keeping both would silently skip the messages between them while making
    // the "load earlier" cursor point past that gap.
    const newestConfirmed = current.messages.reduce((latest, message) => message.provisional
      ? latest : Math.max(latest, Number(message.id) || 0), 0);
    if (current.messages.length && incoming.messages.length && incoming.next_before
      && newestConfirmed < Number(incoming.messages[0].id)) return incoming;
    const messages = new Map(current.messages.map((message) => [Number(message.id), message]));
    incoming.messages.forEach((message) => messages.set(Number(message.id), message));
    const keepsEarlierCursor = current.messages.length && incoming.messages.length
      && Number(current.messages[0].id) < Number(incoming.messages[0].id);
    return { ...incoming, messages: [...messages.values()].sort(compareMessagesChronologically),
      next_before: keepsEarlierCursor ? current.next_before : incoming.next_before };
  };

  const mergeFocusedHistoryPage = (current, incoming) => {
    if (!current || Number(current.chat.id) !== Number(incoming.chat.id)
        || !current.focus_message_id || Number(current.focus_message_id) !== Number(incoming.focus_message_id)) return incoming;
    const messages = new Map(current.messages.map((message) => [Number(message.id), message]));
    incoming.messages.forEach((message) => messages.set(Number(message.id), message));
    const keepsEarlier = current.messages.length && incoming.messages.length
      && Number(current.messages[0].id) < Number(incoming.messages[0].id);
    const keepsLater = current.messages.length && incoming.messages.length
      && Number(current.messages.at(-1).id) > Number(incoming.messages.at(-1).id);
    return { ...incoming, messages: [...messages.values()].sort(compareMessagesChronologically),
      next_before: keepsEarlier ? current.next_before : incoming.next_before,
      next_after: keepsLater ? current.next_after : incoming.next_after };
  };

  const mergeHistoryDelta = (current, incoming, afterId) => {
    if (!current?.chat || Number(current.chat.id) !== Number(incoming?.chat?.id)
        || current.focus_message_id || incoming.next_after) return null;
    // An "after" page is complete only when the server says there is no next
    // page. Until then, keep the older cached conversation visible; do not
    // silently display a discontinuous history around the latest preview.
    // Reconcile the small overlapping tail too: edits and deletions made on
    // the other device must not be resurrected from a stale local snapshot.
    const messages = new Map(current.messages.filter((message) => !message.provisional && Number(message.id) <= afterId)
      .map((message) => [Number(message.id), message]));
    incoming.messages.forEach((message) => messages.set(Number(message.id), message));
    const ordered = [...messages.values()].sort(compareMessagesChronologically);
    const bounded = ordered.slice(-500);
    return { ...incoming, messages: bounded,
      next_before: ordered.length > bounded.length ? bounded[0].id : current.next_before };
  };

  const mergeLatestChatSummary = (payload, chat, currentUser = serverState?.current_user) => {
    const messageId = Number(chat?.last_message_id);
    if (!payload?.chat || !messageId || payload.messages.some((message) => Number(message.id) === messageId)) {
      return { payload, added: false };
    }
    const newestKnownId = Math.max(0, ...payload.messages.map((message) => Number(message.id) || 0));
    if (messageId <= newestKnownId) return { payload, added: false };
    const mine = Number(chat.last_sender_id) === Number(currentUser?.id);
    const attachment = chat.last_attachment || null;
    const attachments = Array.isArray(chat.last_attachments) && chat.last_attachments.length
      ? chat.last_attachments : attachment ? [attachment] : [];
    const message = {
      id: messageId, chat_id: Number(chat.id), body: String(chat.last_message || ''),
      client_id: chat.last_client_id || null,
      kind: chat.last_kind || 'text', created_at: chat.updated_at, mine,
      sender_id: chat.last_sender_id, sender: mine ? currentUser?.display_name : chat.last_sender,
      avatar: mine ? currentUser?.avatar : chat.kind === 'direct' ? chat.avatar : (chat.last_avatar || ''),
      attachment, attachments, media: chat.last_media || null,
      reactions: [], reply: chat.last_reply || null, reply_to_id: chat.last_reply_to_id || null,
      forward: null, provisional: true,
    };
    return {
      payload: { ...payload, chat: { ...payload.chat, ...chat },
        messages: [...payload.messages, message].sort(compareMessagesChronologically) },
      added: true,
    };
  };

  const mergePendingMessagePreviews = (current, incoming, expectedLatestMessageId = 0) => {
    if (!current?.chat || !incoming?.chat || Number(current.chat.id) !== Number(incoming.chat.id)) return incoming;
    const latestExpectedId = Number(expectedLatestMessageId) || 0;
    const newestIncomingId = Math.max(0, ...incoming.messages.map((message) => Number(message.id) || 0));
    const previews = current.messages.filter((message) => {
      const messageId = Number(message.id) || 0;
      return message.provisional && messageId > newestIncomingId
        && (!latestExpectedId || messageId <= latestExpectedId);
    });
    if (!previews.length) return incoming;
    const messages = new Map(incoming.messages.map((message) => [Number(message.id), message]));
    previews.forEach((message) => messages.set(Number(message.id), message));
    return { ...incoming, messages: [...messages.values()].sort(compareMessagesChronologically) };
  };

  const latestConfirmedMessageId = (messages = []) => messages.reduce(
    (latest, message) => message.provisional ? latest : (Number(message.id) || latest), 0,
  );

  const applyRealtimeMessagePreview = (event, { defer = false } = {}) => {
    // Oversized albums/quotes carry an invalidation instead of a partial media
    // snapshot. The event handler still refreshes history and sends notifications.
    if (event?.payload?.requires_history) return false;
    const chatId = Number(event?.chat_id);
    const messageId = Number(event?.payload?.message_id);
    if (!chatId || !messageId) return false;
    const stateChat = serverState?.chats?.find((chat) => Number(chat.id) === chatId);
    const current = conversationCache.get(chatId) || null;
    // An event can arrive from the durable backlog after a fresher state fetch.
    // Do not put its older attachment/body back into the chat or cache summary.
    if (messageId < Math.max(Number(stateChat?.last_message_id || 0), Number(current?.chat?.last_message_id || 0))) return false;
    const previewChat = {
      ...(stateChat || { id: chatId, kind: 'direct' }),
      last_message_id: messageId,
      last_client_id: event.payload.client_id || null,
      last_message: String(event.payload.body || ''),
      last_kind: String(event.payload.kind || 'text'),
      last_sender_id: Number(event.payload.sender_id) || null,
      last_sender: String(event.payload.sender || ''),
      last_avatar: String(event.payload.avatar || event.payload.avatar_url || ''),
      // A chat summary describes exactly one latest message. Never retain media
      // from the previous summary while the authoritative history is loading.
      last_attachment: event.payload.attachment || null,
      last_attachments: Array.isArray(event.payload.attachments) ? event.payload.attachments : [],
      last_attachment_count: Number(event.payload.attachment_count
        || event.payload.attachments?.length || (event.payload.attachment ? 1 : 0)),
      last_media: event.payload.media || null,
      last_reply: event.payload.reply || null,
      last_reply_to_id: Number(event.payload.reply_to_id) || null,
      updated_at: event.created_at || new Date().toISOString(),
    };
    // A fresh snapshot may already include newer messages from another device.
    // Replaying the durable event backlog must never move its summary backwards.
    if (stateChat && messageId >= Number(stateChat.last_message_id || 0)) Object.assign(stateChat, previewChat);
    const base = current || {
      chat: previewChat, messages: [], next_before: null, focus_message_id: 0,
    };
    const merged = mergeLatestChatSummary(base, previewChat);
    if (!merged.added) return false;
    rememberConversation(merged.payload, { persist: !defer });
    if (!defer && Number(activeChatId) === chatId && Number(renderedChatId) === chatId) {
      renderMessages(merged.payload, true);
    }
    return true;
  };

  const loadEarlierHistory = async (chatId) => {
    const initial = conversationCache.get(chatId);
    const epoch = historyNavigationEpoch;
    if (!initial?.next_before || historyPageRequests.get(chatId)?.epoch === epoch) return;
    const pending = { epoch }; historyPageRequests.set(chatId, pending); historyLoadErrors.delete(chatId);
    syncEarlierMessagesControl(chatId, conversationRenderStart.get(chatId), initial.next_before);
    try {
      const page = await requestStartupJson(`/api/chats/${chatId}/messages?peek=1&before=${initial.next_before}&limit=80`);
      if (Number(activeChatId) !== chatId || epoch !== historyNavigationEpoch) return;
      const current = conversationCache.get(chatId);
      if (!current || current.focus_message_id !== initial.focus_message_id
          || current.next_before !== initial.next_before) return;
      const oldStart = conversationRenderStart.get(chatId) || 0;
      const startId = current.messages[oldStart]?.id;
      const incoming = { ...page, focus_message_id: current.focus_message_id };
      const merged = current.focus_message_id ? mergeFocusedHistoryPage(current, incoming) : mergeHistoryPage(current, incoming);
      // Capture the reading position after the request: the user may have scrolled meanwhile.
      const anchor = captureReadingAnchor(), top = messageArea.scrollTop;
      const startIndex = merged.messages.findIndex((message) => message.id === startId);
      conversationRenderStart.set(chatId, Math.max(0, startIndex - conversationRenderChunkSize));
      rememberConversation(merged, { persist: false });
      loadingEarlierMessages = true;
      try { renderMessages(merged, true); restoreReadingAnchor(anchor, top); }
      finally { loadingEarlierMessages = false; }
    } catch (error) {
      if (error?.name !== 'AbortError' && Number(activeChatId) === chatId && epoch === historyNavigationEpoch) {
        historyLoadErrors.add(chatId); showToast(tr('Не удалось загрузить историю. Нажмите «Повторить».', 'Could not load history. Press Retry.'));
      }
    } finally {
      if (historyPageRequests.get(chatId) === pending) historyPageRequests.delete(chatId);
      if (Number(activeChatId) === chatId && epoch === historyNavigationEpoch) {
        syncEarlierMessagesControl(chatId, conversationRenderStart.get(chatId), conversationCache.get(chatId)?.next_before);
      }
    }
  };

  const loadLaterHistory = async (chatId) => {
    const initial = conversationCache.get(chatId);
    const epoch = historyNavigationEpoch;
    if (!initial?.focus_message_id || !initial.next_after || laterHistoryPageRequests.get(chatId)?.epoch === epoch) return;
    const pending = { epoch }; laterHistoryPageRequests.set(chatId, pending); laterHistoryLoadErrors.delete(chatId);
    syncLaterMessagesControl(chatId, initial.next_after);
    try {
      const page = await requestStartupJson(`/api/chats/${chatId}/messages?peek=1&after=${initial.next_after}&limit=80`);
      if (Number(activeChatId) !== chatId || epoch !== historyNavigationEpoch) return;
      const current = conversationCache.get(chatId);
      if (!current || Number(current.focus_message_id) !== Number(initial.focus_message_id)
          || Number(current.next_after) !== Number(initial.next_after)) return;
      const merged = mergeFocusedHistoryPage(current, { ...page, focus_message_id: current.focus_message_id });
      rememberConversation(merged, { persist: false });
      renderMessages(merged, true);
    } catch (error) {
      if (error?.name !== 'AbortError' && Number(activeChatId) === chatId && epoch === historyNavigationEpoch) {
        laterHistoryLoadErrors.add(chatId);
        showToast(tr('Не удалось загрузить следующие сообщения. Нажмите «Повторить».', 'Could not load newer messages. Press Retry.'));
      }
    } finally {
      if (laterHistoryPageRequests.get(chatId) === pending) laterHistoryPageRequests.delete(chatId);
      if (Number(activeChatId) === chatId && epoch === historyNavigationEpoch) {
        syncLaterMessagesControl(chatId, conversationCache.get(chatId)?.next_after);
      }
    }
  };

  const revealEarlierMessages = () => {
    const chatId = Number(activeChatId);
    const payload = conversationCache.get(chatId);
    const currentStart = conversationRenderStart.get(chatId);
    if (!payload || !Number.isInteger(currentStart) || loadingEarlierMessages) return;
    if (currentStart <= 0) { void loadEarlierHistory(chatId); return; }
    releaseConversationEnd();
    loadingEarlierMessages = true;
    const anchor = captureReadingAnchor();
    const previousHeight = messageArea.scrollHeight;
    const previousTop = messageArea.scrollTop;
    conversationRenderStart.set(chatId, Math.max(0, currentStart - conversationRenderChunkSize));
    renderMessages(payload, true, false);
    restoreReadingAnchor(anchor, previousTop + Math.max(0, messageArea.scrollHeight - previousHeight));
    window.requestAnimationFrame(() => { loadingEarlierMessages = false; });
  };

  const wait = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

  const publishTyping = async (chatId, typing) => {
    const targetChatId = Number(chatId);
    if (!targetChatId || !serverState) return;
    const chat = serverState.chats?.find((item) => Number(item.id) === targetChatId);
    if (chat?.read_only || chat?.feed_key) return;
    try {
      await requestJson('/api/chats/' + targetChatId + '/typing', {
        method: 'POST',
        body: JSON.stringify({ typing: Boolean(typing) }),
        keepalive: !typing,
      });
    } catch { /* typing is intentionally best-effort */ }
  };

  const acknowledgeConversationRead = (chatId, through, userId) => {
    if (!through || Number(serverState?.current_user?.id) !== userId || manuallyUnreadChats.has(chatId)) return false;
    const key = `${userId}:${chatId}`;
    if ((typingReadConfirmed.get(key)?.through || 0) > through) return true;
    typingReadConfirmed.set(key, { through, sequence: stateRequestSequence });
    const chat = serverState.chats.find((item) => Number(item.id) === chatId);
    if (chat && Number(chat.last_message_id || 0) <= through) {
      chat.unread_count = 0;
      const card = list.querySelector(`[data-chat-id="${chatId}"]`);
      card?.classList.remove('has-unread');
      card?.querySelector('.view-card-count')?.remove();
    }
    closeReadInboxItems(chatId, through);
    void syncAppBadge();
    syncTabNotification();
    clearNativeReadNotifications(chatId, through);
    return true;
  };

  const confirmConversationRead = (targetChatId, latestId, userId) => {
    if (Number(serverState?.current_user?.id) !== userId || manuallyUnreadChats.has(targetChatId)) return Promise.resolve(false);
    const key = `${userId}:${targetChatId}`;
    if ((typingReadConfirmed.get(key)?.through || 0) >= latestId) return Promise.resolve(true);
    const previous = typingReadPending.get(key);
    if (previous) return previous.then((confirmed) => confirmed && confirmConversationRead(targetChatId, latestId, userId));
    const chat = serverState.chats.find((item) => Number(item.id) === targetChatId);
    if (chat && Number(activeChatId) === targetChatId && Number(chat.last_message_id || 0) <= latestId) {
      chat.unread_count = 0;
      closeReadInboxItems(targetChatId, latestId);
      syncActiveConversationCard(targetChatId, { markRead: true });
      void syncAppBadge();
      syncTabNotification();
    }
    const pending = requestJson(`/api/chats/${targetChatId}/messages?read=1&through=${latestId}&limit=1`, { cache: 'no-store' })
      .then(() => acknowledgeConversationRead(targetChatId, latestId, userId))
      .catch(() => false)
      .finally(() => { if (typingReadPending.get(key) === pending) typingReadPending.delete(key); });
    typingReadPending.set(key, pending);
    return pending;
  };

  const confirmReadWhileComposing = (chatId) => {
    const targetChatId = Number(chatId);
    if (!conversationCanMarkRead(targetChatId) || Number(renderedChatId) !== targetChatId) return Promise.resolve(false);
    const userId = Number(serverState?.current_user?.id);
    // The painted history can already contain a newer message than /api/state.
    let latestId = 0;
    for (const id of messagesById.keys()) latestId = Math.max(latestId, Number(id) || 0);
    return userId && latestId ? confirmConversationRead(targetChatId, latestId, userId) : Promise.resolve(false);
  };

  const stopTyping = (chatId = localTypingChatId) => {
    window.clearTimeout(typingTimer);
    typingTimer = 0;
    if (!chatId) return;
    const targetChatId = Number(chatId);
    if (Number(localTypingChatId) === targetChatId) localTypingChatId = null;
    lastTypingSentAt = 0;
    void publishTyping(targetChatId, false);
  };

  const scheduleTyping = () => {
    const chatId = Number(activeChatId);
    const chat = serverState?.chats.find((item) => Number(item.id) === chatId);
    if (chat?.saved || chat?.read_only || chat?.feed_key) {
      stopTyping();
      return;
    }
    if (!chatId || !messageInput.value.trim()) {
      stopTyping();
      return;
    }
    const now = Date.now();
    if (Number(localTypingChatId) !== chatId || now - lastTypingSentAt > 3000) {
      if (localTypingChatId && Number(localTypingChatId) !== chatId) stopTyping(localTypingChatId);
      localTypingChatId = chatId;
      lastTypingSentAt = now;
      void publishTyping(chatId, true);
      void confirmReadWhileComposing(chatId);
    }
    window.clearTimeout(typingTimer);
    typingTimer = window.setTimeout(() => stopTyping(chatId), 1800);
  };

  const presenceId = (() => {
    const key = 'takt.presence.id';
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) return stored;
      const created = crypto.randomUUID();
      sessionStorage.setItem(key, created);
      return created;
    } catch { return crypto.randomUUID(); }
  })();
  const publishPresence = (active, keepalive = false) => requestJson('/api/presence', {
    method: 'POST', body: JSON.stringify({ active, presence_id: presenceId }), keepalive,
  });
  const heartbeatPresence = async () => {
    window.clearTimeout(presenceTimer);
    presenceTimer = 0;
    window.clearTimeout(presenceInactiveTimer);
    presenceInactiveTimer = 0;
    if (!serverState || presenceHeartbeatBusy) return;
    if (!presenceWindowActive()) { suspendPresence(true); return; }
    presenceHeartbeatBusy = true;
    try {
      await publishPresence(true);
    } catch { /* the realtime reconnect loop also detects connectivity */ }
    finally {
      presenceHeartbeatBusy = false;
      const activeFor = Date.now() - lastPresenceActivityAt;
      const idleRemaining = presenceIdleMs - activeFor;
      if (presenceSurfaceActive() && idleRemaining > 0) {
        presenceTimer = window.setTimeout(heartbeatPresence, Math.min(22000, idleRemaining + 25));
      }
    }
  };
  const notePresenceActivity = (event = null) => {
    if (!presenceSurfaceActive()) return;
    const wasIdle = !presenceRecentlyActive();
    lastPresenceActivityAt = Date.now();
    if (serverState && (wasIdle || (!presenceTimer && !presenceHeartbeatBusy))) void heartbeatPresence();
    if (wasIdle && event?.target?.closest?.('.chat-panel') && conversationCanMarkRead(activeChatId)
      && !manuallyUnreadChats.has(Number(activeChatId))) {
      void openChat(activeChatId, true, true).catch(() => {});
    }
  };
  const suspendPresence = (immediate = false) => {
    window.clearTimeout(presenceTimer);
    presenceTimer = 0;
    window.clearTimeout(presenceInactiveTimer);
    presenceInactiveTimer = 0;
    if (!serverState) return;
    const publishInactive = () => { if (immediate || !presenceWindowActive()) void publishPresence(false, immediate).catch(() => {}); };
    if (immediate) publishInactive();
    else presenceInactiveTimer = window.setTimeout(publishInactive, 1200);
  };

  const scheduleTypingExpiry = () => {
    window.clearTimeout(typingExpiryTimer);
    const expiries = [];
    for (const entries of remoteTypingByChat.values()) {
      for (const item of entries.values()) expiries.push(Date.parse(item.expires_at || '') || Date.now());
    }
    if (!expiries.length) return;
    typingExpiryTimer = window.setTimeout(() => {
      for (const chat of serverState?.chats || []) {
        activeRemoteTypers(chat.id);
        if (currentView === 'chats') syncChatCardStatus(chat.id);
      }
      refreshHeaderStatus();
      scheduleTypingExpiry();
    }, Math.max(60, Math.min(...expiries) - Date.now() + 50));
  };

  const applyRealtimeReceipt = (event) => {
    const chatId = Number(event.chat_id);
    const payload = event.payload || {};
    const chatKind = serverState?.chats.find((chat) => Number(chat.id) === chatId)?.kind || 'direct';
    const syncReceipt = (message, changes) => {
      const updated = { ...message, ...changes };
      messagesById.set(String(message.id), updated);
      syncMessageRowState(messageArea.querySelector(`[data-message-id="${message.id}"]`), updated, chatKind);
    };
    const syncCachedReceipts = (matches, changes) => {
      const cached = conversationCache.get(chatId);
      if (!cached) return;
      let changed = false;
      const messages = cached.messages.map((message) => {
        if (!message.mine || !matches(message)) return message;
        const next = { ...message,
          delivered_at: message.delivered_at || changes.delivered_at || null,
          read_at: message.read_at || changes.read_at || null };
        changed ||= next.delivered_at !== message.delivered_at || next.read_at !== message.read_at;
        return next;
      });
      if (changed) rememberConversation({ ...cached, messages }, { persist: false });
    };
    const deliveredMessageId = Number(payload.message_id || 0);
    if ((event.kind === 'delivery' || (event.kind === 'read' && !payload.last_read_message_id)) && deliveredMessageId) {
      const message = messagesById.get(String(deliveredMessageId));
      if (message?.mine && payload.delivered_at) syncReceipt(message, { delivered_at: payload.delivered_at });
      if (payload.delivered_at) syncCachedReceipts((candidate) => Number(candidate.id) === deliveredMessageId,
        { delivered_at: payload.delivered_at });
      return;
    }
    const readThrough = Number(payload.last_read_message_id || 0);
    if (event.kind !== 'read' || !readThrough || !payload.read_at) return;
    if (Number(payload.user_id) === Number(serverState?.current_user?.id)) return;
    // A peer can read the realtime preview before our send request returns.
    // Retain that bounded receipt even if the confirmed message is not here yet.
    const stateChat = serverState?.chats.find((chat) => Number(chat.id) === chatId);
    const cached = conversationCache.get(chatId) || { chat: stateChat || { id: chatId, kind: chatKind }, messages: [] };
    if (readThrough > Number(cached.peer_read_through || 0)) {
      rememberConversation({ ...cached, peer_read_through: readThrough, peer_read_at: payload.read_at }, { persist: false });
    }
    syncCachedReceipts((candidate) => Number(candidate.id) <= readThrough,
      { delivered_at: payload.read_at, read_at: payload.read_at });
    if (stateChat?.last_sent_message_id && Number(stateChat.last_sent_message_id) <= readThrough) {
      stateChat.last_sent_read_at ||= payload.read_at;
    }
    for (const message of messagesById.values()) {
      if (!message.mine || Number(message.chat_id) !== chatId || Number(message.id) > readThrough) continue;
      syncReceipt(message, { delivered_at: message.delivered_at || payload.read_at, read_at: message.read_at || payload.read_at });
    }
  };

  const removeConversationMessage = (chatId, messageId) => {
    const normalizedChatId = Number(chatId), normalizedMessageId = Number(messageId);
    if (!normalizedChatId || !normalizedMessageId) return false;
    markInlineMessageDraftDeleted(normalizedChatId, normalizedMessageId);
    const cached = conversationCache.get(normalizedChatId);
    if (!cached) {
      if (Number(activeChatId) !== normalizedChatId) return false;
      const row = messageArea.querySelector(`[data-message-id="${normalizedMessageId}"]`);
      if (row) { releaseObservedMedia(row); row.remove(); }
      messagesById.delete(String(normalizedMessageId));
      restoreInlineMessageDraft(normalizedChatId);
      if (Number(activeChatId) === normalizedChatId && pinnedMessageIds.has(String(normalizedMessageId))) {
        syncPinnedMessages(activePinnedMessages.filter((message) => Number(message.id) !== normalizedMessageId));
      }
      return Boolean(row);
    }
    const messages = cached.messages
      .filter((message) => Number(message.id) !== normalizedMessageId)
      .map((message) => Number(message.reply?.id) === normalizedMessageId
        ? { ...message, reply: null, reply_to_id: null } : message);
    const pinnedMessages = (cached.pinned_messages || []).filter((message) => Number(message.id) !== normalizedMessageId);
    if (messages.length === cached.messages.length && pinnedMessages.length === (cached.pinned_messages || []).length
      && !cached.messages.some((message) => Number(message.reply?.id) === normalizedMessageId)) return false;
    const updated = { ...cached, messages, pinned_messages: pinnedMessages,
      focus_message_id: Number(cached.focus_message_id) === normalizedMessageId ? 0 : cached.focus_message_id };
    discardConversationView(normalizedChatId);
    rememberConversation(updated);
    if (Number(activeChatId) === normalizedChatId) renderMessages(updated, true);
    return true;
  };

  const playIncomingRealtimeSound = () => {
    if (!desktopNativeSoundSupported()) { playSound('incoming'); return; }
    void playNativeNotificationSound().then((played) => { if (!played) playSound('incoming'); })
      .catch(() => playSound('incoming'));
  };

  const handleRealtimeEvents = async (events, { deferNotification = false, previousNotification = null, notificationOnly = false } = {}) => {
    if ((!events.length && !previousNotification) || !serverState) return previousNotification;
    const messageAlertAllowed = (event) => {
      const chat = serverState.chats?.find((item) => Number(item.id) === Number(event.chat_id));
      return chatMessageNotificationAllowed(chat, event);
    };
    const previewChats = new Set();
    let refreshState = false;
    let refreshConversation = false;
    let callSignal = false;
    let incomingMessage = Boolean(previousNotification && messageAlertAllowed(previousNotification));
    let incomingNotification = incomingMessage ? previousNotification : null;
    const notificationCandidates = incomingNotification ? [incomingNotification] : [];
    let shouldPlayIncomingSound = Boolean(incomingMessage && previousNotification?._playSound);
    const incomingConversationVisible = (chatId) => Number(chatId) > 0
      && Number(chatId) === Number(activeChatId)
      && (packagedDesktop || app.classList.contains('chat-open')) && presenceSurfaceActive() && !pinterestActive;
    for (const event of events) {
      if (event.kind === 'message' || (event.kind === 'chat' && ['message-edited', 'message-deleted'].includes(event.payload?.action))) {
        invalidatePeerProfilePages(event.chat_id);
      }
      if (event.kind === 'typing') {
        const chatId = Number(event.chat_id);
        const userId = Number(event.payload?.user_id);
        const entries = remoteTypingByChat.get(chatId) || new Map();
        if (event.payload?.typing) entries.set(userId, { ...event.payload,
          after_message_id: Number(serverState.chats.find((chat) => Number(chat.id) === chatId)?.last_message_id || 0) });
        else entries.delete(userId);
        if (entries.size) remoteTypingByChat.set(chatId, entries);
        else remoteTypingByChat.delete(chatId);
        if (chatId === Number(activeChatId)) refreshHeaderStatus();
        if (currentView === 'chats') syncChatCardStatus(chatId);
        scheduleTypingExpiry();
        continue;
      }
      if (event.kind === 'message' || (event.kind === 'chat' && event.payload?.action === 'reaction-notification')) {
        if (event.kind === 'message' && !notificationOnly && applyRealtimeMessagePreview(event, { defer: true })) previewChats.add(Number(event.chat_id));
        const ownMessage = Number(event.payload?.sender_id) === Number(serverState.current_user?.id);
        if (!ownMessage && !serverState.chats?.some((chat) => Number(chat.id) === Number(event.chat_id))) {
          const key = event.id ? `${Number(serverState.current_user?.id)}:${Number(event.id)}` : Symbol();
          deferredChatNotifications.set(key, { userId: Number(serverState.current_user?.id), event, deferNotification });
          if (deferredChatNotifications.size > 20) deferredChatNotifications.delete(deferredChatNotifications.keys().next().value);
        }
        if (!ownMessage && messageAlertAllowed(event)) {
          latestTabSender = String(event.payload?.sender || '');
          incomingMessage = true;
          incomingNotification = { ...(event.payload || {}), chat_id: Number(event.chat_id || 0),
            _playSound: !incomingConversationVisible(event.chat_id) };
          notificationCandidates.push(incomingNotification);
        }
        if (notificationOnly) continue;
      }
      if (event.kind === 'chat' && event.payload?.action === 'notification-settings-changed') {
        const savedCursor = notificationModeCursors.get(notificationModeKey(event.chat_id))?.cursor || 0;
        const committedCursor = typeof stateCommittedEventCursor === 'number' ? stateCommittedEventCursor : 0;
        if (event.id === undefined || Number(event.id) > Math.max(savedCursor, committedCursor)) {
          applyChatNotificationMode(event.chat_id, event.payload.mode, event.id);
        }
        refreshState = true;
        continue;
      }
      if (event.kind === 'read' && Number(event.payload?.user_id) === Number(serverState.current_user?.id)) {
        acknowledgeConversationRead(Number(event.chat_id), Number(event.payload.last_read_message_id || 0), Number(event.payload.user_id));
      }
      if (event.kind === 'chat' && event.payload?.action === 'draft-changed') {
        const draftChatId = Number(event.chat_id);
        if (!composerDraftEventIsCurrent(draftChatId, event.id)) continue;
        if (event.payload.requires_history) {
          // Older servers may send a shortened body with this flag. Keep the
          // current composer until the ordered state refresh returns full text.
          refreshState = true;
          continue;
        }
        const key = composerKey(draftChatId);
        const local = localComposerDrafts.get(key);
        if (!local?.dirty && !local?.pendingItems && !composerSendLocks.has(key)) {
          const priorReply = (serverState.drafts || []).find(draft => Number(draft.chat_id) === draftChatId)?.reply;
          const drafts = (serverState.drafts || []).filter((draft) => Number(draft.chat_id) !== draftChatId);
          const body = String(event.payload.body || '');
          const replyId = Number(event.payload.reply_to_id || 0);
          const reply = replyId ? [local?.reply, priorReply, ...(conversationCache.get(draftChatId)?.messages || [])].find(message => Number(message?.id) === replyId) : null;
          if (replyId && !reply) refreshState = true;
          if (body.trim() || replyId) drafts.push({ chat_id: draftChatId, body,
            reply_to_id: replyId || null, reply: replyId ? {...reply, id: replyId, quote: String(event.payload.reply_quote || '')} : null,
            reply_quote: String(event.payload.reply_quote || ''),
            updated_at: event.payload.updated_at });
          serverState.drafts = drafts;
          if (draftChatId === Number(activeChatId)) applyDraft(draftChatId);
        }
        // A draft changes only the composer. Do not rebuild the conversation
        // for every keystroke saved on this or another device.
        continue;
      }
      if (event.kind === 'chat' && event.payload?.action === 'message-deleted') {
        removeConversationMessage(event.chat_id, event.payload.message_id);
      }
      if (event.kind === 'chat' && ['message-pinned', 'message-unpinned'].includes(event.payload?.action)) {
        const chatId = Number(event.chat_id);
        const messageId = Number(event.payload?.message_id);
        conversationDirty.add(chatId);
        if (chatId === Number(activeChatId) && messageId) {
          if (event.payload.action === 'message-unpinned') {
            syncPinnedMessages(activePinnedMessages.filter((message) => Number(message.id) !== messageId));
          } else {
            const cachedMessage = messagesById.get(String(messageId))
              || conversationCache.get(chatId)?.messages?.find((message) => Number(message.id) === messageId);
            if (cachedMessage && !pinnedMessageIds.has(String(messageId))) {
              syncPinnedMessages([cachedMessage, ...activePinnedMessages]);
            }
          }
        }
      }
      if (event.kind === 'delivery' || event.kind === 'read') applyRealtimeReceipt(event);
      if (event.chat_id && ['message', 'chat', 'delivery', 'read'].includes(event.kind)) {
        conversationDirty.add(Number(event.chat_id));
      }
      if (event.kind === 'call') {
        callSignal = true;
        if (event.payload?.status === 'ringing') playSound('call');
      }
      refreshState = true;
      if (Number(event.chat_id) === Number(activeChatId) && ['message', 'chat', 'delivery', 'read'].includes(event.kind)) {
        refreshConversation = true;
      }
    }
    // Commit each changed conversation once per event page, rather than
    // rebuilding the DOM and writing the whole cache for every overnight message.
    for (const chatId of previewChats) {
      const payload = conversationCache.get(chatId);
      if (!payload) continue;
      if (!payload.focus_message_id) void persistConversationSnapshot(payload).catch(() => {});
      if (chatId === Number(activeChatId) && chatId === Number(renderedChatId)) renderMessages(payload, true);
    }
    if (previewChats.has(Number(activeChatId)) && conversationCanMarkRead(activeChatId)) {
      void confirmReadWhileComposing(activeChatId);
    }
    scheduleRealtimeRefresh(refreshConversation, refreshState);
    // Settings can change later in the same page. Choose the latest still
    // eligible candidate instead of letting a muted last chat erase another
    // chat's alert. Keep one notification/sound per batch, including catch-up.
    const eligibleNotifications = notificationCandidates.filter(messageAlertAllowed);
    const alertNotifications = eligibleNotifications.filter((candidate) => !incomingConversationVisible(candidate.chat_id));
    incomingNotification = alertNotifications.at(-1) || null;
    incomingMessage = Boolean(incomingNotification);
    shouldPlayIncomingSound = alertNotifications.some((candidate) => candidate._playSound);
    if (incomingNotification) incomingNotification = { ...incomingNotification, _playSound: shouldPlayIncomingSound };
    const windowsNativeNotification = packagedDesktop && !packagedMac;
    const useNativeSystemNotification = Boolean(
      incomingNotification && nativeNotificationsSupported() && !nativeFcmSupported()
      // Windows keeps foreground alerts for other conversations. The currently
      // visible conversation was excluded above, including catch-up batches.
      && (windowsNativeNotification || !presenceSurfaceActive() || pinterestActive)
    );
    if (eligibleNotifications.length && !deferNotification) {
      // A visible open conversation needs no alert sound. Other chats and a
      // minimized app keep their existing audio path and one sound per batch.
      if (shouldPlayIncomingSound && !useNativeSystemNotification) playIncomingRealtimeSound();
      animateBrandMessage();
    }
    if (useNativeSystemNotification && !deferNotification) {
      const notificationUserId = Number(serverState.current_user?.id);
      const deliveryAllowed = () => Number(serverState?.current_user?.id) === notificationUserId
        && messageAlertAllowed(incomingNotification)
        && !incomingConversationVisible(incomingNotification.chat_id);
      void showNativeNotification(incomingNotification.sender, messageSummaryText(incomingNotification), incomingNotification.avatar_url,
        incomingNotification.chat_id, shouldPlayIncomingSound, deliveryAllowed)
        .then((shown) => {
          if (!shown && shouldPlayIncomingSound && deliveryAllowed()) playIncomingRealtimeSound();
        })
        .catch(() => {
          if (shouldPlayIncomingSound && deliveryAllowed()) playIncomingRealtimeSound();
        });
    }
    if (callSignal && currentCall) void pollCallSignals();
    return incomingNotification;
  };

  let realtimeRefreshConversationPending = false;
  let realtimeRefreshStatePending = false;
  let realtimeRefreshConversationTask = null;
  let realtimeRefreshStateTask = null;
  const scheduleRealtimeRefresh = (refreshConversation, refreshState) => {
    realtimeRefreshConversationPending ||= Boolean(refreshConversation);
    realtimeRefreshStatePending ||= Boolean(refreshState);
    // Each resource stays ordered and coalesces bursts independently. A slow
    // conversation must never hold up unread counts or other chat updates.
    if (realtimeRefreshConversationPending && !realtimeRefreshConversationTask && !chatNavigationToken) {
      realtimeRefreshConversationTask = (async () => {
        while (realtimeRefreshConversationPending && !chatNavigationToken) {
          realtimeRefreshConversationPending = false;
          const chatId = Number(activeChatId);
          if (chatId && !document.hidden) {
            try { await openChat(chatId, true, app.classList.contains('chat-open')); }
            catch { /* Preserve the visible conversation fallback. */ }
          }
        }
      })().finally(() => {
        realtimeRefreshConversationTask = null;
        if (realtimeRefreshConversationPending && !chatNavigationToken) scheduleRealtimeRefresh(false, false);
      });
    }
    if (realtimeRefreshStatePending && !realtimeRefreshStateTask) {
      realtimeRefreshStateTask = (async () => {
        while (realtimeRefreshStatePending) {
          realtimeRefreshStatePending = false;
          try { await loadState(true); }
          catch { /* The durable event stream schedules the next state sync. */ }
        }
      })().finally(() => {
        realtimeRefreshStateTask = null;
        if (realtimeRefreshStatePending) scheduleRealtimeRefresh(false, false);
      });
    }
    return Promise.allSettled([realtimeRefreshConversationTask, realtimeRefreshStateTask]);
  };

  let realtimeGeneration = 0;
  const staleWindowsMessageBatch = (events, now = Date.now()) => packagedDesktop && !packagedMac
    && events.some((event) => event.kind === 'message'
      && Number(event.payload?.sender_id) !== Number(serverState?.current_user?.id)
      && Number.isFinite(Date.parse(event.created_at || ''))
      && now - Date.parse(event.created_at) > 15000);
  const flushCatchupNotification = () => {
    catchupNotificationTimer = 0;
    const latest = catchupNotification;
    catchupNotification = null;
    if (latest && serverState?.current_user) void handleRealtimeEvents([], { previousNotification: latest });
  };
  const startRealtime = () => {
    if (cachedStartupPending) return;
    if (realtimeRunning) return;
    const generation = ++realtimeGeneration;
    realtimeRunning = true;
    void (async () => {
      while (generation === realtimeGeneration && realtimeRunning && serverState) {
        const requestController = new AbortController();
        realtimeAbort = requestController;
        try {
          const payload = await waitForClientOperation(requestJson('/api/events?after=' + realtimeCursor + '&wait=20000', {
            signal: requestController.signal,
            cache: 'no-store',
          }), 30000, () => requestController.abort());
          if (generation !== realtimeGeneration || !realtimeRunning) break;
          const wasConnected = realtimeConnected;
          const pageCursor = Number(payload.cursor || 0);
          const catchingUp = Number(payload.latest_cursor || 0) > pageCursor;
          realtimeCatchingUp = catchingUp;
          // Windows can receive old messages in separate responses with no
          // advertised next page. Coalesce those after sleep until they quiet.
          const staleWindowsBatch = staleWindowsMessageBatch(payload.events || []);
          if (catchupNotificationTimer && catchingUp) {
            window.clearTimeout(catchupNotificationTimer);
            catchupNotificationTimer = 0;
          }
          const deferNotification = catchingUp || (packagedDesktop && !packagedMac
            && (staleWindowsBatch || Boolean(catchupNotification)));
          catchupNotification = await handleRealtimeEvents(payload.events || [], {
            deferNotification,
            previousNotification: catchupNotification,
          });
          if (!deferNotification) catchupNotification = null;
          // Once the backlog is drained, keep a bounded coalescing deadline.
          // Typing/read/empty responses must not restart it forever.
          if (deferNotification && !catchingUp && catchupNotification && !catchupNotificationTimer) {
            catchupNotificationTimer = window.setTimeout(flushCatchupNotification, 2500);
          }
          realtimeCursor = Math.max(realtimeCursor, Number(payload.cursor || 0));
          if (realtimeReconnectPending) recordOperationalMetric('realtime_reconnect', 'events');
          realtimeReconnectPending = false;
          realtimeEverConnected = true;
          realtimeConnected = true;
          realtimeRetryMs = 500;
          if (!wasConnected) schedulePoll();
        } catch (error) {
          if (generation !== realtimeGeneration || !realtimeRunning) break;
          const fallbackJustActivated = realtimeConnected;
          realtimeConnected = false;
          if (realtimeEverConnected) realtimeReconnectPending = true;
          if (fallbackJustActivated) {
            schedulePoll();
            void poll();
          }
          const retryCap = navigator.onLine === false || document.hidden ? 10000 : 4000;
          await wait(Math.min(realtimeRetryMs, retryCap) + Math.round(Math.random() * 250));
          realtimeRetryMs = Math.min(retryCap, realtimeRetryMs * 2);
        }
      }
      if (generation === realtimeGeneration) {
        realtimeConnected = false;
        realtimeAbort = null;
        realtimeRunning = false;
      }
    })();
  };

  const restartRealtime = () => {
    if (!serverState) return;
    realtimeRunning = false;
    realtimeAbort?.abort();
    startRealtime();
  };

  const composerKey = (chatId, userId = serverState?.current_user?.id) => `${Number(userId)}:${Number(chatId)}`;
  // A mutation acknowledgement can overtake both the event stream and a state
  // request. Fence only draft updates; unrelated realtime events must still run.
  const composerDraftCursors = new Map();
  const composerDraftEventIsCurrent = (chatId, cursor) => Number(cursor || 0) > Math.max(
    composerDraftCursors.get(composerKey(chatId)) || 0,
    typeof stateCommittedEventCursor === 'number' ? stateCommittedEventCursor : 0);
  const preserveAcknowledgedDrafts = (nextState) => {
    const userId = Number(nextState.current_user?.id);
    if (Number(serverState?.current_user?.id) !== userId) return;
    for (const chat of nextState.chats || []) {
      const key = composerKey(chat.id, userId);
      if (Number(nextState.event_cursor || 0) >= (composerDraftCursors.get(key) || 0)) continue;
      const acknowledged = (serverState?.drafts || []).find((draft) => Number(draft.chat_id) === Number(chat.id));
      nextState.drafts = (nextState.drafts || []).filter((draft) => Number(draft.chat_id) !== Number(chat.id));
      if (acknowledged) nextState.drafts.push(acknowledged);
    }
  };

  const composerJournalKey = (key) => `takt.composer.text.${key}`;
  const invalidBlobStorageError = (error) => /(?:InvalidBlob|write blobs)/i.test(`${error?.name || ''} ${error?.message || ''}`);
  const quotaStorageError = (error) => error?.name === 'QuotaExceededError'
    || /(?:quota|disk is full|not enough space|insufficient storage)/i.test(String(error?.message || ''));
  const attachmentStorageUnavailable = (error) => error?.code === 'LOCAL_BLOB_STAGING_FAILED'
    || invalidBlobStorageError(error) || quotaStorageError(error);
  const composerStorageErrorCopy = (error) => error?.code === 'INVALID_LOCAL_FILE'
    ? tr('Не удалось прочитать выбранный файл. Уберите его из черновика и прикрепите локальную копию. Текст сохранён.', 'Could not read the selected file. Remove it from the draft and attach a local copy. Your text is retained.')
    : quotaStorageError(error) || quotaStorageError(error?.cause)
      ? tr('Недостаточно места для сохранения файла. Очистите кэш или освободите место и повторите.', 'Not enough space to save the file. Clear the cache or free some space and retry.')
      : tr('Черновик не сохранён на устройстве. Нажмите «Повторить».', 'Draft not saved on this device. Press Retry.');
  const volatileAttachmentTransfer = (snapshot, error) => Boolean(
    snapshot?.pendingItems?.some((item) => ['attachment', 'album'].includes(item.type))
    && attachmentStorageUnavailable(error)
  );
  let volatileAttachmentWarningShown = false;
  const showVolatileAttachmentWarning = (sending = true) => {
    const copy = sending
      ? tr('Отправляем файл напрямую. Не закрывайте Такт до завершения.', 'Sending the file directly. Keep Takt open until it finishes.')
      : tr('Файл готов к отправке. Его копия не сохранится после закрытия Такта.', 'The file is ready to send. Its copy will not survive closing Takt.');
    const status = app.querySelector('[data-composer-save-status]');
    if (status) { status.hidden = false; status.textContent = copy; }
    app.querySelector('[data-composer-retry]')?.setAttribute('hidden', '');
    if (!sending || volatileAttachmentWarningShown) return;
    volatileAttachmentWarningShown = true;
    showToast(copy);
  };
  const showComposerSaveError = (error = null) => {
    const status = app.querySelector('[data-composer-save-status]');
    if (status) { status.hidden = false; status.textContent = composerStorageErrorCopy(error); }
    app.querySelector('[data-composer-retry]')?.removeAttribute('hidden');
  };
  const androidBlobStorage = /Android/i.test(navigator.userAgent || '');
  const durableBlobCopies = new WeakMap();
  const durableBlobChunkSize = 1024 * 1024;
  let durableBlobCopyChain = Promise.resolve();
  let durableBlobDatabasePromise = null;
  const durableBlobChunk = async (bytes) => {
    durableBlobDatabasePromise ||= openClientDatabase('takt-blob-staging', (database) => {
      database.createObjectStore('chunks', { keyPath: 'key' });
    }).then(async (database) => {
      if (!database) return database;
      // A terminated tab can leave its current scratch chunk behind. These
      // records never contain the only saved draft/outbox copy.
      const tx = database.transaction('chunks', 'readwrite');
      const complete = new Promise((resolve, reject) => {
        const request = tx.objectStore('chunks').openCursor();
        request.addEventListener('success', () => {
          const cursor = request.result;
          if (!cursor) return;
          if (Number(cursor.value.createdAt || 0) < Date.now() - 86400000) cursor.delete();
          cursor.continue();
        });
        tx.addEventListener('complete', resolve);
        tx.addEventListener('abort', () => reject(tx.error || new Error('File scratch cleanup aborted')));
        tx.addEventListener('error', () => reject(tx.error));
      });
      await waitForClientOperation(complete, 12000, () => { try { tx.abort(); } catch {} });
      return database;
    }).catch((error) => { durableBlobDatabasePromise = null; throw error; });
    const database = await durableBlobDatabasePromise;
    if (!database) throw new Error('Local file storage unavailable');
    const key = crypto.randomUUID();
    const transaction = (mode, operation) => {
      const tx = database.transaction('chunks', mode);
      const complete = new Promise((resolve, reject) => {
        let request;
        try { request = operation(tx.objectStore('chunks')); }
        catch (error) { tx.abort(); reject(error); return; }
        tx.addEventListener('complete', () => resolve(request?.result));
        tx.addEventListener('abort', () => reject(tx.error || new Error('File copy aborted')));
        tx.addEventListener('error', () => reject(tx.error));
      });
      return waitForClientOperation(complete, 12000, () => { try { tx.abort(); } catch {} });
    };
    try {
      // Commit first, then obtain an immutable storage-backed Blob. The final
      // File joins these Blob handles, never a whole album of ArrayBuffers.
      await transaction('readwrite', (store) => store.put({ key, createdAt: Date.now(), blob: new Blob([bytes]) }));
      const stored = await transaction('readonly', (store) => store.get(key));
      if (!(stored?.blob instanceof Blob) || stored.blob.size !== bytes.byteLength) throw new Error('InvalidBlob chunk mismatch');
      return stored.blob;
    } finally {
      // A retrieved Blob is an independent immutable snapshot. Deleting this
      // scratch record cannot invalidate it or the target draft/outbox copy.
      await transaction('readwrite', (store) => store.delete(key)).catch(() => {});
    }
  };
  const durableBlobCopy = async (value, fileName = '') => {
    if (typeof Blob === 'undefined' || !(value instanceof Blob)) return value;
    let copy = durableBlobCopies.get(value);
    if (!copy) {
      // This queue is shared by all chats and composer/outbox writes. Even
      // simultaneous snapshots allocate at most one 1 MiB input byte buffer.
      copy = durableBlobCopyChain.then(async () => {
        const parts = [];
        const read = async (blob) => {
          try {
            const bytes = await blob.arrayBuffer();
            if (bytes.byteLength !== blob.size) throw new Error('Source file size changed');
            return bytes;
          } catch (cause) {
            const error = new Error(composerStorageErrorCopy({ code: 'INVALID_LOCAL_FILE' }), { cause });
            error.code = 'INVALID_LOCAL_FILE';
            throw error;
          }
        };
        if (value.size <= durableBlobChunkSize) parts.push(await read(value));
        else {
          for (let offset = 0; offset < value.size; offset += durableBlobChunkSize) {
            const chunk = value.slice(offset, Math.min(value.size, offset + durableBlobChunkSize));
            const bytes = await read(chunk);
            try { parts.push(await durableBlobChunk(bytes)); }
            catch (cause) {
              const error = new Error('Local attachment staging failed', { cause });
              error.code = 'LOCAL_BLOB_STAGING_FAILED';
              throw error;
            }
          }
        }
        const options = { type: value.type || 'application/octet-stream' };
        const detached = typeof File === 'function' && (fileName || value instanceof File)
          ? new File(parts, fileName || value.name, { ...options, lastModified: Number(value.lastModified) || Date.now() })
          : new Blob(parts, options);
        durableBlobCopies.set(detached, Promise.resolve(detached));
        return detached;
      }).catch((error) => {
        durableBlobCopies.delete(value);
        throw error;
      });
      durableBlobCopyChain = copy.then(() => undefined, () => undefined);
      durableBlobCopies.set(value, copy);
    }
    return copy;
  };
  const durableAttachmentCopy = async (attachment, copyBlob = durableBlobCopy) => {
    if (!attachment) return attachment;
    return {
      ...attachment,
      file: await copyBlob(attachment.file, attachment.fileName || attachment.file?.name || ''),
      preview: await copyBlob(attachment.preview),
      thumbnail: await copyBlob(attachment.thumbnail),
    };
  };
  const durableOutboxCopy = async (item, copyBlob = durableBlobCopy) => item?.type === 'album'
    ? { ...item, attachments: await Promise.all((item.attachments || []).map((attachment) => durableAttachmentCopy(attachment, copyBlob))) }
    : durableAttachmentCopy(item, copyBlob);
  const durableComposerSnapshot = async (snapshot) => ({
    ...snapshot,
    attachments: await Promise.all((snapshot.attachments || []).map((attachment) => durableAttachmentCopy(attachment))),
    pendingItems: snapshot.pendingItems
      ? await Promise.all(snapshot.pendingItems.map((item) => durableOutboxCopy(item)))
      : snapshot.pendingItems,
  });
  const writeComposerJournal = (snapshot) => {
    try {
      const previous = JSON.parse(localStorage.getItem(composerJournalKey(snapshot.key)) || 'null');
      if (previous?.updatedAt > snapshot.updatedAt) return;
      const { attachments, pendingItems, ...text } = snapshot;
      localStorage.setItem(composerJournalKey(snapshot.key), JSON.stringify({ ...text, attachmentIds: (attachments || []).map((attachment) => attachment.id) }));
    } catch (error) { showComposerSaveError(error); }
  };
  const captureLocalComposer = (chatId = activeChatId) => {
    if (!cachedStartupLocalReady) return null;
    const userId = Number(serverState?.current_user?.id);
    chatId = Number(chatId);
    if (!userId || !chatId) return null;
    const chat = serverState?.chats?.find((item) => Number(item.id) === chatId);
    if (chat?.read_only || chat?.feed_key) return null;
    const key = composerKey(chatId, userId), previous = localComposerDrafts.get(key);
    if (chatId !== Number(activeChatId)) return previous || null;
    const attachments = composerDraftAttachments(chatId).map(({ id, file, kind, spoiler, compression }) => ({ id, file, kind, spoiler, compression }));
    const editing = previous?.editingDraft || previous;
    if (editing && editing.body === messageInput.value && JSON.stringify(editing.reply) === JSON.stringify(replyTarget)
        && editing.attachments.length === attachments.length && editing.attachments.every((attachment, index) => attachment.id === attachments[index].id && Boolean(attachment.spoiler) === Boolean(attachments[index].spoiler) && attachment.compression === attachments[index].compression)) return previous;
    const snapshot = {
      key, userId, chatId, body: messageInput.value, reply: replyTarget ? { ...replyTarget } : null,
      attachments,
      revision: crypto.randomUUID(), updatedAt: Math.max(Date.now(), (previous?.updatedAt || 0) + 1), dirty: true,
    };
    if (previous?.pendingItems) {
      const pending = { ...previous, editingDraft: composerEditingDraft(snapshot), recoveredDraft: composerFollowingDraft(snapshot, previous), updatedAt: snapshot.updatedAt };
      localComposerDrafts.set(key, pending); writeComposerJournal(pending.recoveredDraft);
      return pending;
    }
    localComposerDrafts.set(key, snapshot); writeComposerJournal(snapshot);
    return snapshot;
  };
  const openComposerDatabase = () => {
    if (!composerDatabasePromise) composerDatabasePromise = openClientDatabase('takt-composer', (database) => {
      database.createObjectStore('drafts', { keyPath: 'key' }).createIndex('userId', 'userId');
    }).catch((error) => { composerDatabasePromise = null; throw error; });
    return composerDatabasePromise;
  };
  const writeComposerRecord = (snapshot) => {
    const previous = composerWriteChains.get(snapshot.key) || Promise.resolve();
    const pending = previous.catch(() => {}).then(async () => {
      const database = await openComposerDatabase();
      if (!database) throw new Error('Local draft storage unavailable');
      const write = async (record) => {
        const transaction = database.transaction('drafts', 'readwrite');
        const complete = new Promise((resolve, reject) => {
          transaction.addEventListener('complete', resolve, { once: true });
          transaction.addEventListener('abort', () => reject(transaction.error || new Error('Draft write aborted')), { once: true });
          transaction.addEventListener('error', () => reject(transaction.error), { once: true });
          const store = transaction.objectStore('drafts');
          const read = store.get(record.key);
          read.addEventListener('success', () => {
            try { if (!read.result || record.updatedAt >= read.result.updatedAt) store.put(record); }
            catch (error) { transaction.abort(); reject(error); }
          });
        });
        await waitForClientOperation(complete, 12000, () => { try { transaction.abort(); } catch {} });
      };
      const record = androidBlobStorage ? await durableComposerSnapshot(snapshot) : snapshot;
      try { await write(record); }
      catch (error) {
        if (record !== snapshot || !invalidBlobStorageError(error)) throw error;
        await write(await durableComposerSnapshot(snapshot));
      }
    });
    composerWriteChains.set(snapshot.key, pending);
    void pending.finally(() => { if (composerWriteChains.get(snapshot.key) === pending) composerWriteChains.delete(snapshot.key); }).catch(() => {});
    return pending;
  };
  const restoreComposerDrafts = async () => {
    const userId = Number(serverState?.current_user?.id);
    if (!userId || composerHydratedUserId === userId) return;
    const token = ++composerRestoreToken;
    const database = await openComposerDatabase();
    if (!database) throw new Error('Local draft storage unavailable');
    const records = await waitForClientOperation(indexedRequest(database.transaction('drafts').objectStore('drafts').index('userId').getAll(userId)));
    if (Number(serverState?.current_user?.id) !== userId || token !== composerRestoreToken) return;
    const merged = new Map(records.map((record) => [record.key, record]));
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const journalKey = localStorage.key(index);
        if (!journalKey?.startsWith(`takt.composer.text.${userId}:`)) continue;
        let journal;
        try { journal = JSON.parse(localStorage.getItem(journalKey)); } catch { continue; }
        if (!journal || journal.userId !== userId || !Number.isSafeInteger(journal.chatId) || journal.key !== composerKey(journal.chatId, userId)) continue;
        const stored = merged.get(journal.key);
        const attachments = (stored?.attachments || []).filter((attachment) => !Array.isArray(journal.attachmentIds) || journal.attachmentIds.includes(attachment.id));
        if (stored?.pendingItems && journal.updatedAt > stored.updatedAt) merged.set(journal.key, { ...stored, recoveredDraft: { ...journal, attachments } });
        else if (!stored?.pendingItems && (!stored || journal.updatedAt >= stored.updatedAt)) merged.set(journal.key, { ...stored, ...journal, attachments });
      }
    } catch { /* IndexedDB remains authoritative for files and pending sends. */ }
    composerAttachmentDrafts.forEach((attachments) => attachments.forEach(releaseComposerAttachment));
    composerAttachmentDrafts.clear(); localComposerDrafts.clear();
    for (const record of merged.values()) {
      if (Number(serverState?.current_user?.id) !== userId || token !== composerRestoreToken) return;
      if (!serverState.chats.some((chat) => Number(chat.id) === record.chatId)) continue;
      localComposerDrafts.set(record.key, record);
      if (record.pendingItems) await finishComposerTransfer(record);
      const restored = localComposerDrafts.get(record.key);
      if (restored?.attachments?.length) composerAttachmentDrafts.set(record.chatId, restored.attachments.map((attachment) => ({
        ...attachment, previewUrl: ['image', 'video'].includes(attachment.kind) ? URL.createObjectURL(attachment.file) : '',
      })));
    }
    if (token === composerRestoreToken) composerHydratedUserId = userId;
  };
  const markComposerDraftSynced = (item, response = {}) => {
    if (item.operation !== 'draft' || !item.draftRevision) return;
    const cursorKey = composerKey(item.chatId, item.userId);
    composerDraftCursors.set(cursorKey, Math.max(composerDraftCursors.get(cursorKey) || 0, Number(response.event_cursor || 0)));
    const key = composerKey(item.chatId, item.userId), current = localComposerDrafts.get(key);
    if (!current || current.revision !== item.draftRevision || current.pendingItems) return;
    const synced = { ...current, dirty: false };
    if (Number(serverState?.current_user?.id) === item.userId) {
      const drafts = (serverState.drafts || []).filter((draft) => Number(draft.chat_id) !== item.chatId);
      if (item.method !== 'DELETE') drafts.push({ chat_id: item.chatId, body: current.body, reply: current.reply, updated_at: new Date(current.updatedAt).toISOString() });
      serverState.drafts = drafts;
    }
    localComposerDrafts.set(key, synced); writeComposerJournal(synced);
    void writeComposerRecord(synced).catch(showComposerSaveError);
  };
  const persistDraft = async (chatId = activeChatId) => {
    const snapshot = captureLocalComposer(chatId);
    if (!snapshot) return;
    try {
      await writeComposerRecord(snapshot);
      // Persist live edits during preparation/transfer locally. They must not
      // replace the already-sending remote draft until transfer completes.
      if (snapshot.pendingItems || composerSendLocks.has(snapshot.key)) return;
      // Keep an oversized draft durable on this device without letting a
      // server-side validation error replace or truncate the local text.
      if (messageTextLength(snapshot.body) > messageTextLimit) return;
      const previous = draftSyncChains.get(snapshot.key) || Promise.resolve();
      const sync = previous.catch(() => {}).then(async () => {
        if (Number(serverState?.current_user?.id) !== snapshot.userId || localComposerDrafts.get(snapshot.key)?.revision !== snapshot.revision
            || localComposerDrafts.get(snapshot.key)?.pendingItems || composerSendLocks.has(snapshot.key)) return;
        const empty = !snapshot.body.trim() && !snapshot.reply?.id;
        await enqueueOutboxOperation({ key: `draft-${snapshot.userId}-${snapshot.chatId}`, chatId: snapshot.chatId,
          method: empty ? 'DELETE' : 'PUT', url: `/api/chats/${snapshot.chatId}/draft`, operation: 'draft',
          payload: empty ? undefined : { body: snapshot.body, reply_to_id: snapshot.reply?.id || null, reply_quote: snapshot.reply?.quote || '' }, reply: snapshot.reply, draftRevision: snapshot.revision });
      });
      draftSyncChains.set(snapshot.key, sync);
      void sync.finally(() => { if (draftSyncChains.get(snapshot.key) === sync) draftSyncChains.delete(snapshot.key); }).catch(() => {});
      await sync;
      if (Number(serverState?.current_user?.id) === snapshot.userId && localComposerDrafts.get(snapshot.key)?.revision === snapshot.revision && Number(activeChatId) === snapshot.chatId) {
        app.querySelector('[data-composer-save-status]')?.setAttribute('hidden', ''); app.querySelector('[data-composer-retry]')?.setAttribute('hidden', '');
      }
    } catch (error) {
      if (snapshot.attachments?.length && attachmentStorageUnavailable(error)) {
        const current = localComposerDrafts.get(snapshot.key);
        if (current?.revision === snapshot.revision) localComposerDrafts.set(snapshot.key, { ...current, volatileAttachments: true });
        showVolatileAttachmentWarning(false);
        return;
      }
      showComposerSaveError(error);
      throw error;
    }
  };

  const scheduleDraftSave = () => {
    if (applyingComposerDraft) return;
    if (!captureLocalComposer()) return;
    window.clearTimeout(draftTimer);
    const chatId = activeChatId;
    draftTimer = window.setTimeout(() => void persistDraft(chatId).catch(() => {}), 500);
  };

  const applyDraft = (chatId) => {
    const local = localComposerDrafts.get(composerKey(chatId));
    const remote = (serverState?.drafts || []).find((item) => item.chat_id === chatId);
    const draft = local && (local.dirty || local.pendingItems || local.attachments?.length) ? local.editingDraft || local : remote;
    applyingComposerDraft = true;
    try {
      messageInput.richEditor?.setOwner(`${Number(serverState?.current_user?.id)}:${Number(chatId)}`);
      messageInput.value = draft?.body || '';
      if (draft?.reply) {
        const source = (conversationCache.get(Number(chatId))?.messages || []).find(message => Number(message.id) === Number(draft.reply.id));
        showReplyTarget({...draft.reply, ...source, quote: draft.reply.quote || ''}, false);
      } else clearReply();
      messageInput.dispatchEvent(new Event('input'));
      renderComposerAttachments(chatId);
    } finally { applyingComposerDraft = false; }
    if (local?.dirty && !local.pendingItems) scheduleDraftSave();
  };

  const discardConversationView = (chatId) => {
    const view = conversationViewCache.get(Number(chatId));
    if (!view) return;
    window.TaktRichEditor?.releaseTree(view.fragment);
    releaseObservedMedia(view.fragment);
    view.fragment.querySelectorAll('video, audio').forEach((media) => {
      media.pause(); media.removeAttribute('src'); media.load();
    });
    conversationViewCache.delete(Number(chatId));
  };

  const clearConversationViewCache = () => {
    [...conversationViewCache.keys()].forEach(discardConversationView);
  };

  const cacheConversationView = (chatId = renderedChatId) => {
    const normalizedChatId = Number(chatId);
    if (!normalizedChatId || Number(renderedChatId) !== normalizedChatId || !messageArea.querySelector('.message-row')) return;
    captureInlineMessageDraft(messageArea.querySelector('[data-inline-message-editor]'));
    captureConversationViewport();
    discardConversationView(normalizedChatId);
    releaseObservedMedia(messageArea);
    const scrollTop = messageArea.scrollTop;
    const fragment = document.createDocumentFragment();
    fragment.append(...messageArea.childNodes);
    conversationViewCache.set(normalizedChatId, { fragment, scrollTop, atEnd: conversationFollowsEnd });
    while (conversationViewCache.size > conversationViewCacheLimit) {
      discardConversationView(conversationViewCache.keys().next().value);
    }
  };

  const restoreConversationView = (chatId) => {
    const normalizedChatId = Number(chatId);
    const view = conversationViewCache.get(normalizedChatId);
    if (!view) return false;
    conversationViewCache.delete(normalizedChatId);
    messageArea.replaceChildren(view.fragment);
    messageArea.classList.toggle('has-message-content', Boolean(messageArea.querySelector('.message-row')));
    messageArea.querySelectorAll('[data-full-media-url]').forEach((image) => mediaFullObserver?.observe(image));
    messageArea.scrollTop = view.scrollTop;
    conversationFollowsEnd = view.atEnd;
    renderedChatId = normalizedChatId;
    scheduleConversationViewportCapture();
    syncConversationJumpBottom();
    return true;
  };

  const rememberConversation = (payload, { persist = true } = {}) => {
    const chatId = Number(payload?.chat?.id);
    if (!chatId) return;
    const cached = conversationCache.get(chatId);
    if (Number(cached?.peer_read_through || 0) > Number(payload.peer_read_through || 0)) {
      payload.peer_read_through = cached.peer_read_through;
      payload.peer_read_at = cached.peer_read_at;
    }
    const priorMessages = new Map((cached?.messages || [])
      .filter((message) => message.mine && (message.delivered_at || message.read_at))
      .map((message) => [Number(message.id), message]));
    // Normalize the caller's payload too: it is rendered immediately after this
    // call. Updating only the cache lets a late response close the envelope again.
    if (priorMessages.size || payload.peer_read_through) payload.messages = payload.messages.map((message) => {
      if (!message.mine) return message;
      const previous = priorMessages.get(Number(message.id));
      const readAt = Number(message.id) > 0 && Number(message.id) <= Number(payload.peer_read_through)
        ? payload.peer_read_at : null;
      if (!previous && !readAt) return message;
      return { ...message,
        delivered_at: message.delivered_at || previous?.delivered_at || previous?.read_at || readAt || null,
        read_at: message.read_at || previous?.read_at || readAt || null };
    });
    conversationCache.delete(chatId);
    conversationCache.set(chatId, payload);
    conversationDirty.delete(chatId);
    while (conversationCache.size > conversationCacheLimit) {
      const staleChatId = conversationCache.keys().next().value;
      conversationCache.delete(staleChatId);
      conversationWindows.delete(staleChatId);
      conversationRenderStart.delete(staleChatId);
      discardConversationView(staleChatId);
    }
    if (persist && !payload.focus_message_id) void persistConversationSnapshot(payload).catch(() => {});
  };

  const warmConversation = (chatId) => {
    const targetChatId = Number(chatId);
    if (!targetChatId) return Promise.resolve(null);
    if (conversationWarmRequests.has(targetChatId)) return conversationWarmRequests.get(targetChatId);
    const userId = Number(serverState?.current_user?.id);
    const controller = new AbortController();
    conversationWarmControllers.set(targetChatId, controller);
    const request = requestJson(`/api/chats/${targetChatId}/messages?peek=1&limit=80`, { signal: controller.signal })
      .then((payload) => {
        if (Number(serverState?.current_user?.id) !== userId) return null;
        if (conversationCache.get(targetChatId)?.focus_message_id) return conversationCache.get(targetChatId);
        const current = conversationCache.get(targetChatId);
        const stateChat = serverState?.chats.find((chat) => Number(chat.id) === targetChatId);
        const merged = mergePendingMessagePreviews(current, mergeHistoryPage(current, payload), stateChat?.last_message_id);
        rememberConversation(merged);
        return merged;
      })
      .catch(() => null)
      .finally(() => {
        if (conversationWarmRequests.get(targetChatId) === request) conversationWarmRequests.delete(targetChatId);
        if (conversationWarmControllers.get(targetChatId) === controller) conversationWarmControllers.delete(targetChatId);
      });
    conversationWarmRequests.set(targetChatId, request);
    return request;
  };

  const warmConversationCache = async (chats = serverState?.chats || []) => {
    if (foregroundHistoryRequests > 0 || navigator.connection?.saveData
        || /^(?:slow-2g|2g|3g)$/.test(navigator.connection?.effectiveType || '')) return;
    const candidates = chats
      .filter((chat) => Number(chat.id) !== Number(activeChatId))
      .filter((chat) => !conversationCache.has(Number(chat.id)) || conversationDirty.has(Number(chat.id)))
      .slice(0, conversationCacheLimit);
    let cursor = 0;
    const worker = async () => {
      while (cursor < candidates.length) {
        if (foregroundHistoryRequests > 0) return;
        const chat = candidates[cursor++];
        await warmConversation(chat.id);
      }
    };
    await Promise.all(Array.from({ length: Math.min(1, candidates.length) }, worker));
  };

  const scheduleConversationWarm = (chats = serverState?.chats || []) => {
    window.clearTimeout(conversationWarmTimer);
    conversationWarmTimer = window.setTimeout(() => {
      conversationWarmTimer = 0;
      if (!document.hidden && Number(renderedChatId) === Number(activeChatId)) {
        const bounds = messageArea.getBoundingClientRect();
        const pendingVisibleMedia = [...messageArea.querySelectorAll('.message-media img')].some((image) => {
          const frame = image.getBoundingClientRect();
          return frame.bottom > bounds.top && frame.top < bounds.bottom
            && (!image.complete || image.dataset.previewQuality === 'thumb');
        });
        if (pendingVisibleMedia) { scheduleConversationWarm(chats); return; }
      }
      void warmConversationCache(chats).catch(() => {});
    }, mobileLayoutPreference.matches ? 12000 : 4000);
  };

  const syncActiveConversationCard = (chatId, { markRead = conversationCanMarkRead(chatId) } = {}) => {
    if (currentView === 'inbox') {
      renderInbox();
      return;
    }
    list.querySelectorAll('[data-chat-id]').forEach((card) => {
      card.classList.toggle('is-active', Number(card.dataset.chatId) === Number(chatId));
      if (card.matches('.view-card, .inbox-card')) {
        if (Number(card.dataset.chatId) === Number(chatId)) card.setAttribute('aria-current', 'true');
        else card.removeAttribute('aria-current');
      }
    });
    if (markRead) {
      const active = list.querySelector(`[data-chat-id="${Number(chatId)}"]`);
      active?.classList.remove('has-unread');
      active?.querySelector('.view-card-count')?.remove();
    }
  };

  const renderConversationPlaceholder = (chatId, error = '') => {
    releaseObservedMedia(messageArea);
    messageArea.classList.remove('has-message-content');
    messagesById.clear();
    renderedChatId = Number(chatId);
    lastMessageId = 0;
    const placeholder = make('div', `conversation-placeholder${error ? ' has-error' : ''}`);
    if (error) {
      placeholder.append(make('strong', '', tr('История пока недоступна', 'Conversation is unavailable')), make('span', '', error));
      const retry = make('button', 'shared-more', tr('Повторить загрузку', 'Retry loading'));
      retry.type = 'button';
      retry.addEventListener('click', async () => {
        if (Number(activeChatId) !== Number(chatId)) return;
        retry.disabled = true;
        try { await openChat(chatId, false, false, true); }
        finally { retry.disabled = false; }
      });
      placeholder.append(retry);
    } else {
      placeholder.setAttribute('aria-label', tr('Обновляем сообщения', 'Refreshing messages'));
      placeholder.append(make('i'), make('i'), make('i'));
    }
    messageArea.replaceChildren(placeholder);
  };

  const syncOpenChatChrome = (chat, { markRead = conversationCanMarkRead(chat?.id), readThrough = Number(chat?.last_message_id || 0) } = {}) => {
    if (!chat) return;
    const stateChat = serverState?.chats.find((item) => Number(item.id) === Number(chat.id));
    if (stateChat) {
      Object.assign(stateChat, { ...stateChat, ...chat });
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
    profileTrigger.disabled = Boolean(chat.saved || chat.feed_key);
    profileTrigger.setAttribute('aria-label', chat.saved
      ? tr('Избранное', 'Saved Messages')
      : tr('Открыть профиль собеседника', 'Open contact profile'));
    app.querySelector('[data-action="call"]').hidden = Boolean(chat.saved || chat.feed_key);
    syncFeedNotificationControl(chat);
    headerMenu.querySelector('[data-action="video-call"]').hidden = Boolean(chat.saved || chat.feed_key);
    headerMenu.querySelector('[data-action="summary"]').hidden = Boolean(chat.saved);
    const presenceChat = { ...stateChat, ...chat };
    syncHeaderPresence(presenceChat);
    headerStatus.textContent = formatPresence(presenceChat);
    refreshHeaderStatus();
    app.querySelector('[data-group-action]').hidden = chat.kind !== 'group' || Boolean(chat.feed_key);
    chatPanel.setAttribute('aria-label', `${tr('Переписка', 'Conversation')}: ${chat.title}`);
  };

  const clearNativeReadNotifications = (chatId, readThrough) => {
    const bridge = nativeFcmBridge();
    if (bridge?.supportsReadSync?.() !== true) return;
    const userId = Number(serverState?.current_user?.id);
    if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(chatId) || !Number.isSafeInteger(readThrough)
      || userId <= 0 || chatId <= 0 || readThrough <= 0) return;
    // Keep the fourth argument for compatibility with 0.8.28, but never ask that
    // build to remove legacy untagged notifications.
    try { bridge.clearReadNotifications(String(userId), String(chatId), String(readThrough), -1); } catch {}
  };

  const renderNoActiveChat = ({ preserveViews = true } = {}) => {
    syncPinnedMessages([]);
    chatPanel.classList.remove('is-peer-composing');
    if (chatPanel.finishClose) return;
    ++chatRequestToken;
    if (activeChatId || renderedChatId) ++historyNavigationEpoch;
    if (!preserveViews) clearConversationViewCache();
    messageArea.removeAttribute('aria-busy');
    messageArea.classList.remove('has-message-content');
    activeChatId = null;
    typingIndicatorLabel.textContent = '';
    renderedChatId = null;
    lastMessageId = 0;
    messagesById.clear();
    syncPinnedMessages([]);
    clearReply();
    messageInput.value = '';
    app.querySelector('[data-hots-composer-preview]')?.remove?.();
    messageInput.style.height = 'auto';
    renderComposerAttachments(null);
    syncComposerState();
    chatPanel.classList.add('has-no-chat');
    chatPanel.classList.remove('is-loading');
    conversationJumpBottom?.setAttribute('hidden', '');
    chatPanel.setAttribute('aria-label', tr('Переписка', 'Conversation'));
    setChatPanelOpen(false);
    app.querySelector('[data-group-action]').hidden = true;
    messageArea.innerHTML = `<div class="empty-conversation"><span>${iconMarkup('chat')}</span><strong>${tr('Выберите чат', 'Select a chat')}</strong><p>${tr('Откройте переписку из списка или начните новую.', 'Open a conversation from the list or start a new one.')}</p></div>`;
  };

  const closeActiveConversation = (swipeOffset = 0) => {
    globalThis.TaktMessageSelection?.reset();
    if (!activeChatId) return;
    const closingChatId = activeChatId;
    swipeCloseInteractionDeadline = Number(swipeOffset) > 0 ? Date.now() + 1000 : 0;
    stopTyping(activeChatId);
    void persistDraft(activeChatId).catch(() => {});
    pendingConversationViewport = null;
    // Deactivate now so realtime cannot reopen or mark the hidden chat read.
    // Retain its exact geometry until the outgoing transition has finished.
    ++chatRequestToken;
    ++historyNavigationEpoch;
    activeChatId = null;
    try { sessionStorage.removeItem(conversationViewportStorageKey); } catch {}
    syncActiveConversationCard(null);
    setChatPanelOpen(false, { restoreFocus: false, userInitiated: true });
    // The outgoing surface is decoration only: the list is interactive immediately.
    const closingAnimation = animateConversationClose(closingChatId, swipeOffset);
    if (closingAnimation) chatPanel.classList.add('is-collapsing');
    let timer = 0;
    const finish = () => {
      if (chatPanel.finishClose !== finish) return;
      delete chatPanel.finishClose;
      window.clearTimeout(timer);
      closingAnimation?.cancel();
      chatPanel.classList.remove('is-collapsing');
      cacheConversationView(closingChatId);
      renderNoActiveChat({ preserveViews: true });
    };
    chatPanel.finishClose = finish;
    if (closingAnimation) {
      closingAnimation.addEventListener('finish', finish, { once: true });
      timer = window.setTimeout(finish, motionValue('--motion-surface', 300) + 60);
    } else if (mobileLayoutPreference.matches && !motionPreference.matches) timer = window.setTimeout(finish, motionValue('--motion-panel', 240) + 40);
    else finish();
  };

  const openChat = async (chatId, preserveScroll = false, reveal = true, userInitiated = false, focusMessageId = undefined) => {
    const openStarted = Date.now();
    if (!chatId) return;
    if (!userInitiated && chatNavigationToken) return;
    chatPanel.finishClose?.();
    chatId = Number(chatId);
    focusMessageId ??= userInitiated ? 0 : (conversationCache.get(chatId)?.focus_message_id || 0);
    const shouldMarkRead = () => !focusMessageId && conversationCanMarkRead(chatId)
      && (userInitiated || !manuallyUnreadChats.has(chatId));
    const previousChatId = activeChatId;
    const chatChanged = Number(renderedChatId) !== chatId;
    const requestToken = ++chatRequestToken;
    let openMeasured = false;
    const measureOpen = (kind) => {
      if (openMeasured || !userInitiated || !chatChanged) return;
      openMeasured = true;
      if (reveal) animateConversation();
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        if (requestToken === chatRequestToken) recordUiMetric('chat_open_ms', kind, Date.now() - openStarted);
      }));
    };
    if (userInitiated) chatNavigationToken = requestToken;
    if (userInitiated || chatChanged) ++historyNavigationEpoch;
    let displayedCachedConversation = false;
    let stateChat = null;
    let pinnedHistorySettled = false;
    if (chatChanged) {
      stateChat = serverState?.chats.find((chat) => Number(chat.id) === chatId);
      cancelInlineMessageEdit({ discard: false });
      cacheConversationView(renderedChatId);
      if (previousChatId) stopTyping(previousChatId);
      // A restored selection is not yet a rendered composer. Saving it here
      // would overwrite its recovered draft with the initially empty textarea.
      if (previousChatId && Number(renderedChatId) === Number(previousChatId)) void persistDraft(previousChatId).catch(() => {});
      activeChatId = chatId;
      if (pinnedListDialog.open) pinnedListDialog.close();
      const cachedPins = conversationCache.get(chatId)?.pinned_messages || [];
      syncPinnedMessages(cachedPins);
      void requestJson(`/api/chats/${chatId}/pinned`, { cache: 'no-store' }).then((result) => {
        if (requestToken !== chatRequestToken || pinnedHistorySettled || Number(activeChatId) !== chatId) return;
        const pins = Array.isArray(result.pinned_messages) ? result.pinned_messages : [];
        const cached = conversationCache.get(chatId);
        if (cached) cached.pinned_messages = pins;
        syncPinnedMessages(pins);
      }).catch(() => { /* The full history response remains the compatible fallback. */ });
      conversationFollowsEnd = true;
      if (!pendingConversationViewport || Number(pendingConversationViewport.chatId) !== chatId) {
        writeConversationViewport({ userId: Number(serverState?.current_user?.id), chatId, atEnd: true, messageId: '', offset: 0 });
      }
      messageArea.setAttribute('aria-busy', 'true');
      syncActiveConversationCard(chatId, { markRead: shouldMarkRead() });
      // Show the header/composer before measuring a cached conversation.
      chatPanel.classList.remove('has-no-chat');
      if (stateChat) syncOpenChatChrome(stateChat, { markRead: shouldMarkRead() });
      const cached = conversationCache.get(chatId);
      const summaryBase = cached || (stateChat?.last_message_id
        ? { chat: stateChat, messages: [], next_before: null, focus_message_id: 0 } : null);
      if (summaryBase) {
        const summary = stateChat ? mergeLatestChatSummary(summaryBase, stateChat) : { payload: summaryBase, added: false };
        const visiblePayload = summary.payload;
        if (summary.added) conversationCache.set(chatId, visiblePayload);
        const restoredView = restoreConversationView(chatId);
        if (!restoredView || conversationDirty.has(chatId) || summary.added) renderMessages(visiblePayload, restoredView, !restoredView);
        else {
          syncPinnedMessages(visiblePayload.pinned_messages || []);
          messagesById.clear();
          visiblePayload.messages.forEach((message) => messagesById.set(String(message.id), message));
          restoreInlineMessageDraft(chatId);
          observeConversationGeometry();
          messageArea.removeAttribute('aria-busy');
        }
        displayedCachedConversation = true;
      } else renderConversationPlaceholder(chatId);
      applyDraft(chatId);
      if (reveal) {
        setChatPanelOpen(true, { userInitiated });
        if (!mobileLayoutPreference.matches) focusComposer({ force: true });
        if (displayedCachedConversation) measureOpen('warm');
      }
    } else if (reveal) setChatPanelOpen(true, { userInitiated });
    window.clearTimeout(conversationWarmTimer);
    conversationWarmTimer = 0;
    conversationWarmControllers.forEach((controller) => controller.abort());
    foregroundHistoryRequests += 1;
    try {
      const markRead = shouldMarkRead();
      const readUserId = Number(serverState?.current_user?.id);
      const readStartedThrough = markRead ? Number(serverState?.chats.find((chat) => Number(chat.id) === chatId)?.last_message_id || 0) : 0;
      if (markRead) manuallyUnreadChats.delete(chatId);
      if (markRead && readStartedThrough) {
        const visibleChat = serverState?.chats.find((chat) => Number(chat.id) === chatId);
        if (visibleChat) visibleChat.unread_count = 0;
        closeReadInboxItems(chatId, readStartedThrough);
        syncActiveConversationCard(chatId, { markRead: true });
        void syncAppBadge();
        syncTabNotification();
      }
      const requestBase = `/api/chats/${chatId}/messages${markRead ? '?read=1' : '?peek=1'}`;
      const readQuery = markRead ? `&through=${readStartedThrough}` : '';
      const confirmHistoryRead = (result) => {
        // A committed read still applies if the user has already left this chat.
        if (markRead) acknowledgeConversationRead(chatId, readStartedThrough, readUserId);
        return result;
      };
      const cachedBeforeRequest = !focusMessageId ? conversationCache.get(chatId) : null;
      const confirmedCached = (cachedBeforeRequest?.messages || []).filter((message) => !message.provisional);
      const newestCachedId = latestConfirmedMessageId(confirmedCached);
      const deltaStartId = confirmedCached[Math.max(0, confirmedCached.length - 21)]?.id || 0;
      const expectedLatestId = Number(serverState?.chats.find((chat) => Number(chat.id) === chatId)?.last_message_id || 0);
      const canFetchDelta = newestCachedId > 0 && expectedLatestId > newestCachedId
        && !conversationDirty.has(chatId) && !cachedBeforeRequest?.focus_message_id;
      let payload = null;
      if (canFetchDelta) {
        const delta = await requestStartupJson(`${requestBase}&after=${deltaStartId}&limit=80&complete=1${readQuery}`).then(confirmHistoryRead);
        if (requestToken !== chatRequestToken) return;
        if (!delta.next_after && delta.messages.length
            && Number(delta.messages.at(-1)?.id || 0) >= expectedLatestId) {
          payload = mergeHistoryDelta(cachedBeforeRequest, delta, deltaStartId);
        }
      }
      if (!payload) payload = await requestStartupJson(`${requestBase}&limit=80${readQuery}${focusMessageId ? `&focus=${focusMessageId}` : ''}`).then(confirmHistoryRead);
      if (requestToken !== chatRequestToken) return;
      activeChatId = chatId;
      chatPanel.classList.remove('has-no-chat');
      if ((preserveScroll || displayedCachedConversation) && !focusMessageId) {
        stateChat ||= serverState?.chats.find((chat) => Number(chat.id) === chatId);
        const current = conversationCache.get(chatId);
        if (current?.messages?.length && Number(current.messages[0].id) < Number(payload.messages[0]?.id)) {
          payload = mergeHistoryPage(current, payload);
        }
        payload = mergePendingMessagePreviews(current, payload, stateChat?.last_message_id);
      }
      if (focusMessageId && preserveScroll) {
        payload = mergeFocusedHistoryPage(conversationCache.get(chatId), payload);
      }
      rememberConversation(payload);
      if (chatChanged) pinnedHistorySettled = true;
      syncOpenChatChrome(payload.chat, { markRead, readThrough: readStartedThrough });
      renderMessages(payload, focusMessageId ? preserveScroll : displayedCachedConversation || preserveScroll, chatChanged && !displayedCachedConversation);
      if (!focusMessageId && conversationCanMarkRead(chatId)) void confirmReadWhileComposing(chatId);
      measureOpen(displayedCachedConversation ? 'warm' : 'cold');
      if (chatChanged) void warmPeerProfilePreview(chatId);
      if (chatChanged && reveal) recordUiMetric('chat_open_ms', 'history', Date.now() - openStarted);
      if (pendingConversationViewport && Number(pendingConversationViewport.chatId) === chatId) {
        pendingConversationViewport = null;
        scrollConversationToEnd(false);
      }
      syncActiveConversationCard(chatId, { markRead: markRead && Number(payload.chat.last_message_id || 0) <= readStartedThrough });
      if (focusMessageId && !preserveScroll) {
        const row = messageArea.querySelector(`[data-message-id="${Number(focusMessageId)}"]`);
        focusConversationMessage(row, false);
        if (payload.next_after && messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight <= 180) {
          void loadLaterHistory(chatId);
        }
      }
      return payload;
    } catch (error) {
      if (requestToken !== chatRequestToken) return;
      if (error?.name === 'AbortError') return null;
      if (chatChanged && !displayedCachedConversation) renderConversationPlaceholder(chatId, error.message);
      // A background/realtime refresh may briefly fail while a desktop WebView
      // is waking. Keep the usable cached conversation visible and let the
      // connection surface recover automatically instead of asking to reload.
      if (chatChanged && !displayedCachedConversation) showToast(error.message);
      else void checkConnection();
      return null;
    } finally {
      foregroundHistoryRequests = Math.max(0, foregroundHistoryRequests - 1);
      if (!foregroundHistoryRequests && serverState?.chats?.length) scheduleConversationWarm(serverState.chats);
      if (chatNavigationToken === requestToken) {
        chatNavigationToken = 0;
        // A realtime change received during navigation may be newer than this
        // response. Keep its invalidation queued until navigation can finish.
        scheduleRealtimeRefresh(false, false);
      }
      if (requestToken === chatRequestToken) {
        messageArea.removeAttribute('aria-busy');
      }
    }
  };

  const replyFocusTimers = new WeakMap();
  const focusConversationMessage = (row, smooth = true) => {
    if (!row) return false;
    releaseConversationEnd();
    row.scrollIntoView({ block: 'center', behavior: smooth && !motionPreference.matches ? 'smooth' : 'auto' });
    row.classList.remove('is-reply-focus'); void row.offsetWidth; row.classList.add('is-reply-focus');
    window.clearTimeout(replyFocusTimers.get(row));
    replyFocusTimers.set(row, window.setTimeout(() => {
      row.classList.remove('is-reply-focus'); replyFocusTimers.delete(row);
    }, 1400));
    return true;
  };

  const jumpToReplySource = async (replyId, trigger = null) => {
    const targetId = Number(replyId);
    const chatId = Number(activeChatId);
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || !chatId) return;
    const existing = messageArea.querySelector(`[data-message-id="${targetId}"]`);
    if (focusConversationMessage(existing)) return;
    trigger?.classList.add('is-loading');
    trigger?.setAttribute('aria-busy', 'true');
    const payload = await openChat(chatId, false, true, true, targetId);
    trigger?.classList.remove('is-loading');
    trigger?.removeAttribute('aria-busy');
    if (!payload) return;
    const source = messageArea.querySelector(`[data-message-id="${targetId}"]`);
    if (!focusConversationMessage(source, false)) {
      showToast(tr('Не удалось показать исходное сообщение', 'Could not show the original message'));
    }
  };

  const navigateToChat = (chatId, preserveScroll = false) => {
    if (pinterestActive) closePinterestSpace();
    return openChat(chatId, preserveScroll, true, true);
  };

  const syncCurrentUserUI = (user) => {
    if (!user) return;
    profilePopover.querySelector('header strong').textContent = user.display_name;
    profilePopover.querySelector('header span').textContent = `@${user.username}`;
    app.querySelectorAll('.user-avatar').forEach((avatar) => setAvatar(avatar, user.avatar, user.display_name, user.id));
  };

  const peerProfilePanelGeometry = (chat, viewport) => {
    const x = Number(viewport.offsetLeft) || 0, y = Number(viewport.offsetTop) || 0;
    const width = Math.max(0, Number(viewport.width) || 0), height = Math.max(0, Number(viewport.height) || 0);
    const gap = width <= 820 ? 8 : 12;
    const visible = chat?.width > 0 && chat.right > x + gap && chat.left < x + width - gap
      && chat.bottom > y + gap && chat.top < y + height - gap;
    const right = Math.min(x + width - gap, visible ? chat.right - gap : Infinity);
    const left = Math.max(x + gap, visible ? chat.left + gap : -Infinity);
    const top = Math.max(y + gap, visible ? chat.top + gap : -Infinity);
    const bottom = Math.min(y + height - gap, visible ? chat.bottom - gap : Infinity);
    const panelWidth = Math.max(0, Math.min(360, right - left));
    return {left: right - panelWidth, top, width: panelWidth, height: Math.max(0, bottom - top)};
  };

  const positionPeerProfilePanel = () => {
    const viewport = window.visualViewport;
    const bounds = peerProfilePanelGeometry(chatPanel.getBoundingClientRect(), {
      width: viewport?.width || window.innerWidth, height: viewport?.height || window.innerHeight,
      offsetLeft: viewport?.offsetLeft, offsetTop: viewport?.offsetTop,
    });
    for (const [key, value] of Object.entries(bounds)) peerProfileDialog.style.setProperty(`--peer-profile-${key}`, `${value}px`);
  };

  const peerProfilePageKey = (chatId, kind) => `${Number(serverState?.current_user?.id)}:${Number(chatId)}:${kind}`;
  const cachedPeerProfilePage = (chatId, kind) => {
    const key = peerProfilePageKey(chatId, kind), cached = peerProfilePages.get(key);
    const latest = Number(serverState?.chats.find(chat => Number(chat.id) === Number(chatId))?.last_message_id || 0);
    if (!cached || cached.latest !== latest || Date.now() - cached.at > 60000) return null;
    peerProfilePages.delete(key); peerProfilePages.set(key, cached);
    return cached.payload;
  };
  const rememberPeerProfilePage = (chatId, kind, payload) => {
    const key = peerProfilePageKey(chatId, kind); peerProfilePages.delete(key);
    peerProfilePages.set(key, {payload, at: Date.now(),
      latest: Number(serverState?.chats.find(chat => Number(chat.id) === Number(chatId))?.last_message_id || 0)});
    while (peerProfilePages.size > 12) peerProfilePages.delete(peerProfilePages.keys().next().value);
  };
  const invalidatePeerProfilePages = (chatId = null) => {
    if (!chatId) ++peerProfileCacheEpoch;
    const prefix = `${Number(serverState?.current_user?.id)}:${Number(chatId)}:`;
    for (const key of peerProfilePages.keys()) if (!chatId || key.startsWith(prefix)) peerProfilePages.delete(key);
    if (!chatId || Number(peerProfileWarm?.chatId) === Number(chatId)) { peerProfileWarm?.controller.abort(); peerProfileWarm = null; }
    if (chatId && peerProfileDialog.open && Number(peerProfilePreview?.chatId) === Number(chatId)) void loadPeerProfilePreview();
  };
  const warmPeerProfilePreview = (chatId) => {
    if (cachedPeerProfilePage(chatId, 'media')) return Promise.resolve();
    const key = peerProfilePageKey(chatId, 'media');
    if (peerProfileWarm?.key === key) return peerProfileWarm.promise;
    peerProfileWarm?.controller.abort();
    const controller = new AbortController(), epoch = peerProfileCacheEpoch, userId = Number(serverState?.current_user?.id);
    const request = {key, chatId, controller, promise: null}; peerProfileWarm = request;
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    request.promise = requestJson(`/api/chats/${chatId}/shared?kind=media&limit=6`, {signal: controller.signal}).then(payload => {
      if (controller.signal.aborted || epoch !== peerProfileCacheEpoch || userId !== Number(serverState?.current_user?.id)) return null;
      rememberPeerProfilePage(chatId, 'media', payload);
      // Only six small authenticated thumbnails for the selected conversation;
      // never prefetch provider originals, videos or all chats in the account.
      let budget = 6;
      for (const message of payload.messages || []) for (const attachment of sharedAttachments(message, 'media')) {
        if (budget-- <= 0) break;
        const url = attachmentPreviewUrl(attachment, 'thumb');
        if (!/\/api\/attachments\/\d+/.test(url) || cachedMediaPreview(url)) continue;
        const image = new Image(), previewEpoch = readyMediaPreviewEpoch;
        image.decoding = 'async'; image.addEventListener('load', () => {
          if (!controller.signal.aborted && epoch === peerProfileCacheEpoch) rememberMediaPreview(url, image, previewEpoch);
        }, {once: true}); loadImageSource(image, url, {retries: 0});
      }
      return payload;
    }).catch(() => null).finally(() => { window.clearTimeout(timeout); if (peerProfileWarm === request) peerProfileWarm = null; });
    return request.promise;
  };

  const resetPeerProfilePreview = (clear = false) => {
    ++peerProfilePreviewRevision;
    peerProfilePreview?.controller?.abort(); peerProfilePreview = null;
    peerProfileResults.removeAttribute('aria-busy');
    if (clear) { peerProfileResults.replaceChildren(); peerProfileStatus.textContent = ''; peerProfileRetry.hidden = true; }
  };

  const loadPeerProfilePreview = async () => {
    const owner = peerProfilePreview;
    if (!owner || !peerProfileDialog.open || owner.userId !== Number(serverState?.current_user?.id)) return;
    const revision = ++peerProfilePreviewRevision;
    owner.controller?.abort(); const controller = new AbortController(); owner.controller = controller;
    const kind = owner.kind, limit = kind === 'media' ? 6 : 3;
    const current = () => peerProfilePreview === owner && revision === peerProfilePreviewRevision
      && peerProfileDialog.open && Number(serverState?.current_user?.id) === owner.userId;
    peerProfileDialog.querySelectorAll('[data-peer-profile-kind]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.peerProfileKind === kind));
    });
    peerProfileResults.setAttribute('aria-labelledby', `peer-profile-tab-${kind}`);
    peerProfileResults.classList.toggle('is-media', kind === 'media');
    const previousKind = peerProfileResults.dataset.kind;
    if (previousKind !== kind) peerProfileResults.replaceChildren();
    peerProfileResults.dataset.kind = kind; peerProfileResults.setAttribute('aria-busy', 'true');
    peerProfileRetry.hidden = true;
    const show = (payload) => {
      const retained = new Map([...peerProfileResults.children].map(card => [card.dataset.sharedPreviewKey, card]));
      const cards = [];
      for (const message of payload.messages || []) {
        if (cards.length >= limit) break;
        const attachments = sharedAttachments(message, kind).slice(0, limit - cards.length);
        const bounded = {...message, attachments, attachment: attachments[0] || null};
        const items = renderSharedItems(bounded, kind, owner.chatId, {compact: kind === 'media', eager: true}).slice(0, limit - cards.length);
        cards.push(...items.map(card => retained.get(card.dataset.sharedPreviewKey) || card));
      }
      peerProfileResults.replaceChildren(...cards);
      peerProfileStatus.textContent = cards.length ? '' : payload.next_before
        ? tr('Остальные материалы доступны в полном разделе.', 'More items are available in the full shared section.')
        : tr('Здесь пока ничего нет.', 'Nothing shared here yet.');
    };
    const cached = cachedPeerProfilePage(owner.chatId, kind);
    if (cached) { show(cached); peerProfileResults.removeAttribute('aria-busy'); owner.controller = null; return; }
    if (kind === 'media') {
      const recent = conversationCache.get(owner.chatId);
      const messages = (recent?.messages || []).filter(message => !message.deleted && (sharedAttachments(message, kind).length || message.media)).slice().reverse();
      if (messages.length) show({messages});
    }
    peerProfileStatus.textContent = peerProfileResults.childElementCount ? '' : tr('Загружаем материалы…', 'Loading shared items…');
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    const epoch = peerProfileCacheEpoch;
    try {
      const warming = kind === 'media' && peerProfileWarm?.key === peerProfilePageKey(owner.chatId, kind) ? peerProfileWarm : null;
      if (warming) controller.signal.addEventListener('abort', () => warming.controller.abort(), {once: true});
      const payload = warming ? await warming.promise : await requestJson(`/api/chats/${owner.chatId}/shared?kind=${kind}&limit=${limit}`, {signal: controller.signal});
      if (!current()) return;
      if (!payload || controller.signal.aborted) throw new Error('Preview request cancelled');
      if (epoch === peerProfileCacheEpoch) rememberPeerProfilePage(owner.chatId, kind, payload);
      show(payload);
    } catch {
      if (!current()) return;
      peerProfileStatus.textContent = tr('Не удалось загрузить материалы.', 'Could not load shared items.');
      peerProfileRetry.hidden = false;
    } finally {
      window.clearTimeout(timeout);
      if (current()) { peerProfileResults.removeAttribute('aria-busy'); owner.controller = null; }
    }
  };

  const startPeerProfilePreview = (chat, profile) => {
    resetPeerProfilePreview(true);
    const entry = peerProfileDialog.querySelector('[data-peer-shared-materials]');
    peerProfileMaterials.hidden = !entry || entry.hidden;
    const direct = serverState?.chats.find(item => item.kind === 'direct' && Number(item.peer_user_id) === Number(profile.id)
      && !item.trashed_at && !item.removed_at);
    peerProfileWrite.hidden = !direct || Number(profile.id) === Number(serverState?.current_user?.id);
    peerProfileWrite.dataset.peerChatId = peerProfileWrite.hidden ? '' : String(direct.id);
    peerProfileWrite.querySelector('span').textContent = tr('Написать', 'Message');
    peerProfileRetry.textContent = tr('Повторить', 'Retry');
    const labels = {media: tr('Медиа', 'Media'), files: tr('Файлы', 'Files'), links: tr('Ссылки', 'Links')};
    peerProfileDialog.querySelectorAll('[data-peer-profile-kind]').forEach(button => { button.textContent = labels[button.dataset.peerProfileKind]; });
    peerProfileDialog.querySelector('.peer-profile-shell').scrollTop = 0;
    if (peerProfileMaterials.hidden) return;
    peerProfilePreview = {userId: Number(serverState.current_user.id), peerId: Number(profile.id), chatId: Number(chat.id), kind: 'media', controller: null};
    void loadPeerProfilePreview();
  };

  peerProfileDialog.addEventListener('close', () => { if (!peerProfileDialog.open) resetPeerProfilePreview(); });
  peerProfileDialog.addEventListener('click', event => {
    if (!peerProfilePreview || peerProfilePreview.userId !== Number(serverState?.current_user?.id) || !peerProfileDialog.open) return;
    const tab = event.target.closest('[data-peer-profile-kind]');
    if (tab && peerProfilePreview && tab.dataset.peerProfileKind !== peerProfilePreview.kind) {
      peerProfilePreview.kind = tab.dataset.peerProfileKind; void loadPeerProfilePreview();
    }
    const source = event.target.closest('[data-shared-message-id]');
    if (source && peerProfilePreview) {
      sourceResultsContext = {kind: 'shared', chatId: Number(source.dataset.sharedChatId), messageId: Number(source.dataset.sharedMessageId)};
      peerProfileDialog.close();
      void openChat(Number(source.dataset.sharedChatId), false, true, true, Number(source.dataset.sharedMessageId));
    }
    const download = event.target.closest('[data-shared-download]');
    if (download && peerProfilePreview) void downloadViewerMedia({url: download.dataset.downloadUrl, download: download.dataset.downloadName,
      title: download.dataset.downloadName, mime: download.dataset.downloadMime, kind: 'file'}, download);
  });
  peerProfileDialog.addEventListener('keydown', event => {
    const tab = event.target.closest('[data-peer-profile-kind]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...peerProfileDialog.querySelectorAll('[data-peer-profile-kind]')];
    const index = tabs.indexOf(tab), next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault(); event.stopPropagation(); tabs[next]?.focus({preventScroll: true}); tabs[next]?.click();
  });
  const repositionPeerProfile = () => { if (peerProfileDialog.open) positionPeerProfilePanel(); };
  window.addEventListener('resize', repositionPeerProfile, {passive: true});
  window.visualViewport?.addEventListener('resize', repositionPeerProfile, {passive: true});
  window.visualViewport?.addEventListener('scroll', repositionPeerProfile, {passive: true});

  const openPeerProfile = (message = null, chatOverride = null) => {
    const chat = chatOverride || serverState?.chats.find((item) => Number(item.id) === Number(activeChatId));
    const profile = message && !message.mine
      ? {
          id: message.sender_id, display_name: message.sender, username: message.username,
          avatar: chat?.kind === 'direct' && Number(chat.peer_user_id) === Number(message.sender_id) ? chat.avatar : message.avatar,
          bio: message.bio, online: message.online, last_seen: message.last_seen,
          blocked_by_me: chat?.kind === 'direct' ? chat.blocked_by_me : false,
          blocked_me: chat?.kind === 'direct' ? chat.blocked_me : false,
        }
      : chat?.kind === 'direct'
        ? {
            id: chat.peer_user_id, display_name: chat.title, username: chat.peer_username,
            avatar: chat.avatar, bio: chat.peer_bio, online: chat.online, last_seen: chat.last_seen,
            blocked_by_me: chat.blocked_by_me, blocked_me: chat.blocked_me,
          }
        : null;
    if (!profile?.id) { showToast(tr('Откройте профиль участника по его имени в переписке', 'Open a member profile from their name in the conversation')); return; }
    setAvatar(peerProfileAvatar, profile.avatar, profile.display_name || '?', profile.id);
    peerProfileName.textContent = profile.display_name || tr('Собеседник', 'Contact');
    peerProfileDisplayName.textContent = profile.display_name || tr('Собеседник', 'Contact');
    peerProfileUsername.textContent = profile.username ? `@${profile.username}` : '';
    peerProfileUser = profile;
    peerProfilePresence.textContent = profile.blocked_me
      ? tr('Этот пользователь заблокировал вас', 'This user blocked you')
      : profile.blocked_by_me
        ? tr('Вы заблокировали этого пользователя', 'You blocked this user')
        : formatPresence({ kind: 'direct', online: profile.online, last_seen: profile.last_seen });
    peerProfileBio.textContent = profile.bio || tr('Пользователь пока ничего о себе не написал.', 'This user has not added a bio yet.');
    const sharedEntry = peerProfileDialog.querySelector('[data-peer-shared-materials]');
    if (sharedEntry) {
      sharedEntry.hidden = !chat?.id || Boolean(chat.trashed_at || chat.removed_at)
        || Number(profile.id) === Number(serverState?.current_user?.id)
        || (chat.kind === 'direct' && Number(chat.peer_user_id) !== Number(profile.id));
      sharedEntry.dataset.sharedChatId = sharedEntry.hidden ? '' : String(chat.id);
      const label = sharedEntry.querySelector('span');
      if (label) label.textContent = tr('Медиа, файлы и ссылки', 'Media, files and links');
    }
    peerBlockButton.textContent = profile.blocked_by_me ? tr('Разблокировать', 'Unblock') : tr('Заблокировать', 'Block');
    peerBlockButton.classList.toggle('is-unblock', Boolean(profile.blocked_by_me));
    peerProfileDialog.classList?.remove('is-immediate-close');
    positionPeerProfilePanel();
    openAppDialog(peerProfileDialog);
    startPeerProfilePreview(chat, profile);
  };

  const togglePeerBlock = async () => {
    if (!peerProfileUser?.id) return;
    const blocking = !peerProfileUser.blocked_by_me;
    if (blocking && !window.confirm(tr(
      `Заблокировать ${peerProfileUser.display_name}? Вы не сможете писать и звонить друг другу.`,
      `Block ${peerProfileUser.display_name}? You will not be able to message or call each other.`,
    ))) return;
    peerBlockButton.disabled = true;
    try {
      await requestJson(`/api/users/${peerProfileUser.id}/block`, { method: blocking ? 'PUT' : 'DELETE' });
      peerProfileDialog.close();
      await loadState(true);
      if (activeChatId) await openChat(activeChatId, true, false);
      showToast(blocking ? tr('Пользователь заблокирован', 'User blocked') : tr('Пользователь разблокирован', 'User unblocked'));
    } catch (error) {
      showToast(error.message);
    } finally {
      peerBlockButton.disabled = false;
    }
  };

  const pinterestRect = () => {
    const rect = pinterestSurface.getBoundingClientRect();
    return {x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight};
  };
  const syncPinterestSurface = () => {
    if (!packagedMac || !pinterestReady) return;
    if (pinterestActive && Number(serverState?.current_user?.id) !== pinterestUserId) { closePinterestSpace(); return; }
    const visible = pinterestActive && !document.querySelector('dialog[open]') && profilePopover.hidden;
    const rect = visible ? pinterestRect() : null;
    const action = visible ? 'show' : pinterestActive ? 'hide' : 'leave';
    // Temporary modal hiding and leaving the section have different native
    // lifecycles, even though both have no surface rectangle.
    const key = JSON.stringify({action, rect});
    if (key === pinterestSurfaceKey) return;
    pinterestSurfaceKey = key;
    pinterestSurfaceQueue = pinterestSurfaceQueue.catch(() => {}).then(async () => {
      // Discard stale resize/show requests after returning to chat or opening a modal.
      if (pinterestSurfaceKey !== key && action !== 'leave') return;
      await window.__TAURI__.core.invoke('pinterest_control', {action, rect});
    }).catch(error => { pinterestSurfaceKey = ''; pinterestStatus.textContent = String(error); });
  };
  const closePinterestSpace = () => {
    pinterestActive = false;
    pinterestSpace.hidden = true;
    app.querySelector('.app-shell').classList.remove('is-pinterest-open');
    pinterestEntry.classList.remove('is-active');
    app.querySelectorAll('.rail-button[data-view]').forEach(button => button.classList.toggle('is-active', button.dataset.view === currentView));
    syncNavigationSemantics();
    syncPinterestSurface();
  };
  const openPinterestSpace = async (target) => {
    if (!packagedMac || !serverState?.current_user) return;
    pinterestUserId = Number(serverState.current_user.id);
    pinterestActive = true;
    pinterestSpace.hidden = false;
    app.querySelector('.app-shell').classList.add('is-pinterest-open');
    app.querySelectorAll('.rail-button[data-view]').forEach(button => button.classList.remove('is-active'));
    pinterestEntry.classList.add('is-active');
    syncNavigationSemantics();
    pinterestError.textContent = '';
    pinterestStatus.textContent = pinterestReady ? 'pinterest.com' : tr('Загрузка…', 'Loading…');
    target.disabled = true;
    try {
      await window.__TAURI__.core.invoke('pinterest_open', {rect: pinterestRect()});
      pinterestReady = true;
      pinterestSurfaceKey = '';
      syncPinterestSurface();
    } catch (error) { pinterestError.textContent = String(error); pinterestStatus.textContent = tr('Не удалось открыть', 'Could not open'); }
    finally { target.disabled = false; }
  };
  const pinterestPinUrl = (value) => {
    try {
      const url = new URL(String(value));
      if (url.protocol !== 'https:' || url.hostname !== 'www.pinterest.com' || url.username || url.password || !/^\/pin\/\d{1,40}\/$/.test(url.pathname)) return '';
      return `https://www.pinterest.com${url.pathname}`;
    } catch { return ''; }
  };
  const pinterestDraftText = (body, url) => `${body}${body && !body.endsWith('\n') ? '\n' : ''}${url}`;
  const openPinterestShare = async (value) => {
    const url = pinterestPinUrl(value);
    if (!url || !packagedMac || !serverState?.current_user || Number(serverState.current_user.id) !== pinterestUserId) return;
    closePinterestSpace();
    await pinterestSurfaceQueue;
    if (Number(serverState?.current_user?.id) !== pinterestUserId) return;
    pinterestShareUrl = url;
    pinterestShareList.replaceChildren();
    for (const chat of serverState.chats || []) {
      if (chat.read_only || chat.feed_key) continue;
      const button = make('button', 'forward-chat');
      button.type = 'button'; button.dataset.pinterestChatId = chat.id;
      button.disabled = chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me);
      button.append(makeAvatar(`avatar avatar-${chat.accent || 'blue'}`, chat.avatar, chat.title), make('strong', '', chat.title));
      pinterestShareList.append(button);
    }
    if (!pinterestShareList.childElementCount) pinterestShareList.append(make('p', '', tr('Сначала создайте чат', 'Create a chat first')));
    openAppDialog(pinterestShareDialog);
  };
  const addPinterestToDraft = async (chatId) => {
    const url = pinterestPinUrl(pinterestShareUrl);
    if (!url || Number(serverState?.current_user?.id) !== pinterestUserId) return;
    const chat = serverState.chats?.find(item => Number(item.id) === chatId);
    if (!chat || chat.read_only || chat.feed_key || (chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me))) return;
    pinterestShareList.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      await navigateToChat(chatId);
      if (Number(activeChatId) !== chatId || Number(serverState?.current_user?.id) !== pinterestUserId) return;
      const body = pinterestDraftText(messageInput.value, url);
      if (messageTextLength(body) > messageTextLimit) throw new Error(tr('В черновике недостаточно места для ссылки', 'Not enough room for the link in this draft'));
      // Only change text: keep existing attachments, reply target and local draft.
      messageInput.value = body;
      messageInput.dispatchEvent(new Event('input'));
      scheduleDraftSave();
      pinterestShareDialog.close(); pinterestShareUrl = '';
      messageInput.focus();
      showToast(tr('Пин добавлен в черновик — отправьте, когда будете готовы', 'Pin added to draft — send when ready'));
    } catch (error) { showToast(error.message); }
    finally { pinterestShareList.querySelectorAll('button').forEach(button => { button.disabled = false; }); }
  };
  if (packagedMac && window.__TAURI__?.event?.listen) {
    void window.__TAURI__.event.listen('pinterest-share', event => { void openPinterestShare(event.payload).catch(error => showToast(String(error))); })
      .catch(error => { pinterestError.textContent = String(error); });
    void window.__TAURI__.event.listen('pinterest-load', event => { if (pinterestActive) pinterestStatus.textContent = event.payload ? 'pinterest.com' : tr('Загрузка…', 'Loading…'); }).catch(() => {});
    void window.__TAURI__.event.listen('pinterest-error', event => { pinterestStatus.textContent = String(event.payload); }).catch(() => {});
    new ResizeObserver(syncPinterestSurface).observe(pinterestSurface);
    for (const dialog of app.querySelectorAll('dialog')) {
      new MutationObserver(syncPinterestSurface).observe(dialog, {attributes: true, attributeFilter: ['open']});
    }
    new MutationObserver(syncPinterestSurface).observe(profilePopover, {attributes: true, attributeFilter: ['hidden']});
    window.addEventListener('resize', syncPinterestSurface);
  }

  const openForwardDialog = (message) => {
    if (!message?.id || message.deleted || message.pending || message.failed) return;
    forwardMessage = message;
    forwardPreview.textContent = message.media
      ? (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF')
      : message.attachment?.name || message.body || tr('Сообщение', 'Message');
    forwardList.replaceChildren();
    for (const chat of serverState?.chats || []) {
      if (chat.read_only || chat.feed_key) continue;
      const button = make('button', 'forward-chat');
      button.type = 'button'; button.dataset.forwardChatId = chat.id;
      if (chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me)) button.disabled = true;
      button.append(makeAvatar(`avatar avatar-${chat.accent || 'blue'} ${chat.kind === 'group' ? 'is-group' : 'is-person'}`, chat.avatar, chat.title));
      const copy = make('span'); copy.append(make('strong', '', chat.title), make('small', '', chat.kind === 'group' ? tr('Группа', 'Group') : formatPresence(chat)));
      button.append(copy); forwardList.append(button);
    }
    openAppDialog(forwardDialog);
  };

  const forwardToChat = async (chatId) => {
    if (!forwardMessage?.id || !chatId) return;
    const sourceId = forwardMessage.id;
    forwardList.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    try {
      await requestJson(`/api/messages/${sourceId}/forward`, {
        method: 'POST', body: JSON.stringify({ chat_id: Number(chatId), client_id: crypto.randomUUID() }),
      });
      forwardDialog.close(); forwardMessage = null;
      await loadState(true); await navigateToChat(Number(chatId)); playSound('sent');
      showToast(tr('Сообщение переслано', 'Message forwarded'));
    } catch (error) {
      forwardList.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      showToast(error.message);
    }
  };

  const clearProfilePreviewUrl = () => {
    if (profilePreviewUrl) URL.revokeObjectURL(profilePreviewUrl);
    profilePreviewUrl = '';
  };

  const clearAvatarCropSource = () => {
    if (avatarCropSourceUrl) URL.revokeObjectURL(avatarCropSourceUrl);
    avatarCropSourceUrl = '';
    avatarCropState = null;
    avatarCropDrag = null;
    avatarCropViewport.classList.remove('is-dragging');
    avatarCropImage.removeAttribute('src');
    profileAvatarInput.value = '';
  };

  const avatarCropGeometry = () => {
    if (!avatarCropState) return null;
    const size = avatarCropViewport.clientWidth;
    if (!size) return null;
    const baseScale = Math.max(size / avatarCropState.naturalWidth, size / avatarCropState.naturalHeight);
    const scale = baseScale * avatarCropState.zoom;
    const width = avatarCropState.naturalWidth * scale;
    const height = avatarCropState.naturalHeight * scale;
    const maxX = Math.max(0, (width - size) / 2);
    const maxY = Math.max(0, (height - size) / 2);
    avatarCropState.offsetX = Math.max(-maxX, Math.min(maxX, avatarCropState.offsetX));
    avatarCropState.offsetY = Math.max(-maxY, Math.min(maxY, avatarCropState.offsetY));
    return { size, scale, width, height };
  };

  const renderAvatarCrop = () => {
    const geometry = avatarCropGeometry();
    if (!geometry) return;
    avatarCropImage.style.width = `${geometry.width}px`;
    avatarCropImage.style.height = `${geometry.height}px`;
    avatarCropImage.style.transform = `translate(-50%, -50%) translate(${avatarCropState.offsetX}px, ${avatarCropState.offsetY}px)`;
  };

  const openAvatarCrop = (file) => {
    clearAvatarCropSource();
    avatarCropSourceUrl = URL.createObjectURL(file);
    avatarCropState = { file, naturalWidth: 0, naturalHeight: 0, zoom: 1, offsetX: 0, offsetY: 0 };
    avatarCropZoom.value = '1';
    avatarCropImage.onload = () => {
      if (!avatarCropState) return;
      avatarCropState.naturalWidth = avatarCropImage.naturalWidth;
      avatarCropState.naturalHeight = avatarCropImage.naturalHeight;
      openAppDialog(avatarCropDialog);
      window.requestAnimationFrame(() => {
        renderAvatarCrop();
        avatarCropViewport.focus();
      });
    };
    avatarCropImage.onerror = () => {
      clearAvatarCropSource();
      profileError.textContent = tr('Не удалось открыть изображение', 'Could not open the image');
      profileError.hidden = false;
    };
    avatarCropImage.src = avatarCropSourceUrl;
  };

  const closeAvatarCrop = () => {
    if (avatarCropDialog.open) avatarCropDialog.close();
    else clearAvatarCropSource();
  };

  const canvasBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  const applyAvatarCrop = async () => {
    const geometry = avatarCropGeometry();
    if (!geometry || !avatarCropState) return;
    const applyButton = app.querySelector('[data-action="apply-avatar-crop"]');
    applyButton.disabled = true;
    try {
      const sourceSize = geometry.size / geometry.scale;
      const sourceX = Math.max(0, Math.min(avatarCropState.naturalWidth - sourceSize,
        avatarCropState.naturalWidth / 2 - sourceSize / 2 - avatarCropState.offsetX / geometry.scale));
      const sourceY = Math.max(0, Math.min(avatarCropState.naturalHeight - sourceSize,
        avatarCropState.naturalHeight / 2 - sourceSize / 2 - avatarCropState.offsetY / geometry.scale));
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 720;
      const context = canvas.getContext('2d');
      if (!context) throw new Error(tr('Не удалось подготовить фотографию', 'Could not prepare the photo'));
      context.drawImage(avatarCropImage, sourceX, sourceY, sourceSize, sourceSize, 0, 0, canvas.width, canvas.height);
      let blob = await canvasBlob(canvas, 'image/webp', .9);
      if (!blob) blob = await canvasBlob(canvas, 'image/png');
      if (!blob) throw new Error(tr('Не удалось подготовить фотографию', 'Could not prepare the photo'));
      if (avatarCropState.file.type === 'image/gif') {
        // Upload the original animation together with its crop rectangle. Canvas is
        // used only for this immediate preview; encoding it would discard all but
        // the currently visible GIF frame.
        pendingProfileAvatarFile = avatarCropState.file;
        pendingProfileAvatarCrop = { x: sourceX, y: sourceY, size: sourceSize };
      } else {
        const extension = blob.type === 'image/png' ? 'png' : 'webp';
        pendingProfileAvatarFile = new File([blob], `avatar.${extension}`, { type: blob.type, lastModified: Date.now() });
        pendingProfileAvatarCrop = null;
      }
      clearProfilePreviewUrl();
      profilePreviewUrl = URL.createObjectURL(blob);
      setAvatar(profileAvatarPreview, profilePreviewUrl, profileForm.elements.display_name.value);
      closeAvatarCrop();
    } catch (error) {
      showToast(error.message);
    } finally {
      applyButton.disabled = false;
    }
  };

  const openProfileSettings = () => {
    const user = serverState?.current_user;
    if (!user) return;
    profilePopover.hidden = true;
    clearProfilePreviewUrl();
    pendingProfileAvatarFile = null;
    pendingProfileAvatarCrop = null;
    profileAvatarInput.value = '';
    profileForm.elements.display_name.value = user.display_name || '';
    profileForm.elements.username.value = `@${user.username || ''}`;
    profileForm.elements.bio.value = user.bio || '';
    profileError.hidden = true;
    setAvatar(profileAvatarPreview, user.avatar, user.display_name, user.id);
    app.querySelector('[data-remove-profile-avatar]').hidden = !isAvatarImage(user.avatar);
    openAppDialog(profileDialog);
    if (!mobileLayoutPreference.matches) window.setTimeout(() => {
      if (profileDialog.open) profileForm.elements.display_name.focus();
    }, 30);
  };

  const formatTrashDate = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(currentLocale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
  };

  const renderTrash = () => {
    trashList.replaceChildren();
    trashCount.textContent = String(trashedChatItems.length);
    trashCount.hidden = trashedChatItems.length === 0;
    if (!trashedChatItems.length) {
      const empty = make('div', 'empty-state');
      empty.innerHTML = `<span>${iconMarkup('trash')}</span><strong>${tr('Корзина пуста', 'Trash is empty')}</strong><p>${tr('Удалённые диалоги появятся здесь.', 'Removed chats will appear here.')}</p>`;
      trashList.append(empty);
      return;
    }
    trashedChatItems.forEach((chat) => {
      const item = make('article', 'trash-item'); item.dataset.trashChatId = chat.id;
      const avatar = makeAvatar(`avatar avatar-${chat.accent || 'blue'} ${chat.kind === 'group' ? 'is-group' : 'is-person'}`, chat.avatar, chat.title);
      const copy = make('div', 'trash-item-copy');
      copy.append(make('strong', '', chat.title), make('span', '', `${tr('В корзине с', 'In trash since')} ${formatTrashDate(chat.trashed_at)}`));
      const actions = make('div', 'trash-item-actions');
      const restore = make('button', '', tr('Восстановить', 'Restore'));
      restore.type = 'button'; restore.dataset.action = 'restore-chat';
      const remove = make('button', 'danger-action', tr('Удалить навсегда', 'Delete permanently'));
      remove.type = 'button'; remove.dataset.action = 'delete-chat-permanently';
      actions.append(restore, remove); item.append(avatar, copy, actions); trashList.append(item);
    });
  };

  const loadTrash = async () => {
    trashList.setAttribute('aria-busy', 'true');
    try {
      const payload = await requestJson('/api/chats/trash');
      trashedChatItems = payload.chats || [];
      renderTrash();
    } finally { trashList.removeAttribute('aria-busy'); }
  };

  const openTrash = () => {
    profilePopover.hidden = true;
    trashList.innerHTML = `<div class="empty-state"><span>${iconMarkup('trash')}</span><strong>${tr('Загружаем корзину…', 'Loading trash…')}</strong></div>`;
    openAppDialog(trashDialog);
    void loadTrash().catch((error) => { trashList.replaceChildren(make('p', 'form-error', error.message)); });
  };

  const refreshAfterChatRemoval = async (removedChatId) => {
    discardConversationView(removedChatId);
    conversationCache.delete(Number(removedChatId));
    conversationWindows.delete(Number(removedChatId));
    conversationRenderStart.delete(Number(removedChatId));
    if (Number(activeChatId) === Number(removedChatId)) activeChatId = null;
    await loadState(true);
    if (activeChatId) await openChat(activeChatId, false, !window.matchMedia('(max-width: 820px)').matches);
    else renderNoActiveChat();
  };

  const moveChatToTrash = async (chatId) => {
    const chat = serverState?.chats.find((item) => Number(item.id) === Number(chatId));
    if (!chat) return;
    closeChatCardMenu();
    if (!window.confirm(tr(`Переместить «${chat.title}» в корзину?`, `Move “${chat.title}” to trash?`))) return;
    try {
      await requestJson(`/api/chats/${chatId}/trash`, { method: 'POST' });
      manuallyUnreadChats.delete(Number(chatId));
      await refreshAfterChatRemoval(chatId);
      showToast(tr('Диалог перемещён в корзину', 'Chat moved to trash'));
    } catch (error) { showToast(error.message); }
  };

  const restoreTrashedChat = async (chatId) => {
    try {
      await requestJson(`/api/chats/${chatId}/restore`, { method: 'POST' });
      await Promise.all([loadTrash(), loadState(true)]);
      showToast(tr('Диалог восстановлен', 'Chat restored'));
    } catch (error) { showToast(error.message); }
  };

  const deleteTrashedChat = async (chatId) => {
    const chat = trashedChatItems.find((item) => Number(item.id) === Number(chatId));
    if (!chat || !window.confirm(tr(`Удалить «${chat.title}» навсегда только у вас? Это действие нельзя отменить.`, `Permanently delete “${chat.title}” only for you? This cannot be undone.`))) return;
    try {
      await requestJson(`/api/chats/${chatId}`, { method: 'DELETE' });
      await loadTrash();
      showToast(tr('Диалог удалён навсегда', 'Chat permanently deleted'));
    } catch (error) { showToast(error.message); }
  };

  const saveProfileSettings = async () => {
    const submit = app.querySelector('[data-profile-save]');
    submit.disabled = true;
    profileError.hidden = true;
    try {
      let payload = await requestJson('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          display_name: profileForm.elements.display_name.value,
          bio: profileForm.elements.bio.value,
        }),
      });
      const avatarFile = pendingProfileAvatarFile;
      if (avatarFile) {
        const form = new FormData(); form.append('file', avatarFile);
        if (avatarFile.type === 'image/gif' && pendingProfileAvatarCrop) {
          form.append('crop_x', pendingProfileAvatarCrop.x.toFixed(4));
          form.append('crop_y', pendingProfileAvatarCrop.y.toFixed(4));
          form.append('crop_size', pendingProfileAvatarCrop.size.toFixed(4));
        }
        payload = await requestJson('/api/profile/avatar', { method: 'PUT', body: form });
      }
      serverState.current_user = payload.user;
      syncCurrentUserUI(payload.user);
      pendingProfileAvatarFile = null;
      pendingProfileAvatarCrop = null;
      clearProfilePreviewUrl();
      profileDialog.close();
      showToast(tr('Настройки сохранены', 'Settings saved'));
    } catch (error) {
      profileError.textContent = error.message;
      profileError.hidden = false;
    } finally { submit.disabled = false; }
  };

  const removeProfileAvatar = async () => {
    const remove = app.querySelector('[data-remove-profile-avatar]');
    remove.disabled = true;
    profileError.hidden = true;
    try {
      const payload = await requestJson('/api/profile/avatar', { method: 'DELETE' });
      serverState.current_user = payload.user;
      syncCurrentUserUI(payload.user);
      pendingProfileAvatarFile = null;
      pendingProfileAvatarCrop = null;
      clearProfilePreviewUrl();
      profileAvatarInput.value = '';
      setAvatar(profileAvatarPreview, payload.user.avatar, payload.user.display_name, payload.user.id);
      remove.hidden = true;
      showToast(tr('Аватар удалён', 'Avatar removed'));
    } catch (error) {
      profileError.textContent = error.message;
      profileError.hidden = false;
    } finally { remove.disabled = false; }
  };

  let stateRequestSequence = 0;
  let stateCommittedSequence = 0;
  let stateCommittedEventCursor = 0;
  const beginStateRequest = () => ++stateRequestSequence;
  const resetStateSynchronization = () => {
    ++startupViewGeneration;
    recordingOwnerEpoch += 1;
    resetSharedContext();
    window.TaktFirebasePush?.clearRegistration?.();
    cancelVoiceRecording();
    stateCommittedSequence = ++stateRequestSequence;
    window.clearTimeout(catchupNotificationTimer);
    catchupNotificationTimer = 0;
    catchupNotification = null;
    realtimeCursor = 0;
    stateCommittedEventCursor = 0;
    remoteTypingByChat.clear();
    chatPanel.classList.remove('is-peer-composing');
    typingReadConfirmed.clear();
    typingReadPending.clear();
    typingIndicatorLabel.textContent = '';
  };
  const stateSnapshotCanCommit = (requestSequence, eventCursor) => {
    if (requestSequence < stateCommittedSequence) return false;
    if (serverState && Number(eventCursor || 0) < Math.max(realtimeCursor, stateCommittedEventCursor)) return false;
    stateCommittedSequence = requestSequence;
    stateCommittedEventCursor = Math.max(stateCommittedEventCursor, Number(eventCursor || 0));
    return true;
  };

  const preserveAcknowledgedReads = (nextState, requestSequence) => {
    const userId = Number(nextState.current_user?.id);
    for (const chat of nextState.chats || []) {
      const key = `${userId}:${Number(chat.id)}`;
      const confirmed = typingReadConfirmed.get(key);
      if (!confirmed || Number(chat.last_message_id || 0) > confirmed.through) continue;
      if (requestSequence <= confirmed.sequence) chat.unread_count = 0;
      else if (chat.unread_count) typingReadConfirmed.delete(key);
    }
    for (const item of nextState.inbox || []) {
      const confirmed = typingReadConfirmed.get(`${userId}:${Number(item.chat_id)}`);
      if (confirmed && requestSequence <= confirmed.sequence && item.status === 'active'
          && Number(item.message_id || 0) <= confirmed.through) item.status = 'done';
    }
  };

  const loadState = async (renderCurrent = true) => {
    const requestSequence = beginStateRequest();
    const nextState = await requestStartupJson('/api/state');
    const nextEventCursor = Number(nextState.event_cursor || 0);
    if (!stateSnapshotCanCommit(requestSequence, nextEventCursor)) return serverState;
    if (cachedStartupPending) {
      if (Number(serverState?.current_user?.id) !== Number(nextState.current_user?.id)) {
        ++chatRequestToken; activeChatId = null; renderedChatId = null; pendingConversationViewport = null;
        clearConversationViewCache(); conversationCache.clear(); conversationCacheUserId = null;
        optimisticMessagesByChat.clear(); outboxOperationsByChat.clear(); pendingSendsByChat.clear();
        renderNoActiveChat();
      }
      cachedStartupPending = false;
      ++startupViewGeneration;
    }
    const previousSignature = listStateSignature(serverState);
    // A snapshot can arrive ahead of the event stream. It must not acknowledge
    // unseen messages, receipts or calls while that stream is running/retrying.
    if (!realtimeRunning) realtimeCursor = Math.max(realtimeCursor, nextEventCursor);
    preserveAcknowledgedReads(nextState, requestSequence);
    const activeChatIsVisible = conversationCanMarkRead(activeChatId);
    let acknowledgeVisibleChat = 0;
    if (activeChatIsVisible && !manuallyUnreadChats.has(Number(activeChatId))) {
      const visibleChat = nextState.chats.find((chat) => chat.id === activeChatId);
      if (visibleChat && Number(visibleChat.unread_count || 0) > 0
          && Number(visibleChat.last_sender_id) !== Number(nextState.current_user?.id)
          && messageArea.querySelector(`[data-message-id="${Number(visibleChat.last_message_id)}"]`)) {
        visibleChat.unread_count = 0;
        acknowledgeVisibleChat = Number(activeChatId);
      }
    }
    preserveAcknowledgedDrafts(nextState);
    preserveAcknowledgedNotificationModes(nextState);
    const listChanged = previousSignature !== listStateSignature(nextState);
    serverState = nextState;
    void startupCache?.save(nextState).catch(() => {});
    void flushDeferredChatNotifications();
    if (acknowledgeVisibleChat) void confirmReadWhileComposing(acknowledgeVisibleChat);
    if (activeChatId && !composerSendLocks.has(composerKey(activeChatId))) {
      const localDraft = localComposerDrafts.get(composerKey(activeChatId));
      const remoteDraft = (nextState.drafts || []).find((draft) => Number(draft.chat_id) === Number(activeChatId));
      if (!localDraft?.dirty && !localDraft?.pendingItems && !localDraft?.attachments?.length
          && (remoteDraft?.body || '') !== messageInput.value) applyDraft(Number(activeChatId));
    }
    syncAppearanceFromState(nextState.appearance);
    syncAttentionIndicator();
    void syncAppBadge();
    syncTabNotification();
    const currentIds = new Set(serverState.inbox.filter((item) => item.status === 'active').map((item) => `${item.id}:${item.message_id || 0}`));
    if (lastKnownInboxIds.size && document.hidden && !backgroundPushEnabled && 'Notification' in window) {
      const incoming = serverState.inbox.find((item) => item.status === 'active' && !lastKnownInboxIds.has(`${item.id}:${item.message_id || 0}`)
        && chatMessageNotificationAllowed(serverState.chats.find((chat) => Number(chat.id) === Number(item.chat_id)), item));
      if (incoming && Notification.permission === 'granted') new Notification(`Takt · ${incoming.title}`, {
        body: incoming.body ? messageSummaryText(incoming) : tr('Новое сообщение', 'New message'),
        icon: incoming.notification_avatar || appIconUrl,
        badge: appIconUrl,
      });
    }
    lastKnownInboxIds = currentIds;
    if (renderCurrent && listChanged) switchView(currentView);
    syncCurrentUserUI(serverState.current_user);
    checkNativeAppUpdate();
    const sessionCount = settingsDialog.querySelector('[data-action="sessions"] b');
    if (sessionCount) sessionCount.textContent = String(serverState.session_count || 1);
    if (activeChatId && !serverState.chats.some((chat) => Number(chat.id) === Number(activeChatId))) activeChatId = null;
    if (!activeChatId && serverState.chats.length) {
      const savedViewport = readConversationViewport(serverState.current_user?.id);
      const savedChat = savedViewport && serverState.chats.some((chat) => Number(chat.id) === Number(savedViewport.chatId));
      if (savedChat) {
        activeChatId = savedViewport.chatId;
        pendingConversationViewport = savedViewport;
      }
    }
    if (!activeChatId) renderNoActiveChat();
    if (serverState.incoming_call && (!currentCall || currentCall.id !== serverState.incoming_call.id)) showIncomingCall(serverState.incoming_call);
    refreshHeaderStatus();
    if (conversationCacheUserId === Number(serverState.current_user?.id)) scheduleConversationWarm(serverState.chats);
    return serverState;
  };

  const bootAuthenticated = async () => {
    if (!serverState) beginInitialBoot();
    const state = await loadState(true);
    const generation = startupViewGeneration;
    const ownsBoot = () => generation === startupViewGeneration && !authDialog.open
      && Number(state?.current_user?.id) === Number(serverState?.current_user?.id);
    // Validate the network session independently of local storage. Before
    // enabling writes, let any in-flight restoration of local drafts settle.
    if (!cachedStartupLocalReady && cachedStartupRestoreTask) await waitForClientOperation(cachedStartupRestoreTask).catch(() => {});
    if (!ownsBoot()) return;
    if (favoritesUserId !== state.current_user.id) {
      ++favoritesAccountVersion; favoriteMutations.clear();
      ++favoriteRequestToken; favoriteLoadPromise = null;
      favoriteMedia.clear(); favoritesLoaded = false; favoritesUserId = state.current_user.id;
    }
    // Restore the selected snapshot first; the remaining optional cache must
    // not hold realtime or the UI behind a slow archive/media-metadata read.
    // Drafts and the durable outbox still finish before enabling the composer.
    const localRestore = Promise.all([restoreOutbox(), restoreComposerDrafts()])
      .then(() => null, (error) => error);
    await waitForClientOperation(hydrateConversationCache(state.current_user.id, state.chats, { priorityChatId: Number(activeChatId) || 0 }));
    if (!ownsBoot()) return;
    startRealtime();
    try {
      const restoreError = await waitForClientOperation(localRestore);
      if (restoreError) throw restoreError;
      if (!ownsBoot()) return;
    } catch (error) {
      realtimeRunning = false;
      realtimeAbort?.abort();
      throw error;
    }
    void loadFavoriteMedia().catch(() => {});
    if (activeChatId) {
      const revealChat = !window.matchMedia('(max-width: 820px)').matches;
      void openChat(activeChatId, false, revealChat).catch(() => {});
    }
    else { renderNoActiveChat(); scheduleConversationWarm(state.chats); }
    void heartbeatPresence();
    if (nativeNotificationsSupported() || ('Notification' in window && Notification.permission === 'granted')) {
      const promptForNativeNotifications = nativeFcmSupported() && nativeNotificationPromptNeeded();
      void runNotificationOperation(() => syncPushSubscription(promptForNativeNotifications))
        .catch((error) => { if (promptForNativeNotifications) showToast(error.message); });
    }
    completeInitialBoot();
    focusComposer({ force: true });
    cachedStartupLocalReady = true;
    syncComposerState();
    outboxSessionPaused = false;
    scheduleOutboxFlush();
  };

  const prepareComposerItems = async (snapshot, preparation = null) => {
    const prepared = [];
    for (const [index, attachment] of snapshot.attachments.entries()) {
      if (preparation?.cancelled) { const error = new Error(tr('Подготовка отменена', 'Preparation cancelled')); error.cancelled = true; throw error; }
      if (preparation) {
        preparation.index = index + 1; preparation.completed = index; preparation.phase = 'preparing';
        if (Number(activeChatId) === snapshot.chatId) renderComposerAttachments(snapshot.chatId);
      }
      const item = await waitForClientOperation((async () => {
        const detached = androidBlobStorage ? durableBlobCopies.get(attachment.file) : null;
        const file = detached ? await detached.catch(() => attachment.file) : attachment.file;
        return prepareAttachmentForUpload(file, attachment.kind, '', attachment.compression);
      })(), 30000);
      if (!item) throw new Error(tr('Вложение не подготовлено. Черновик сохранён.', 'Attachment could not be prepared. The draft is retained.'));
      item.spoiler = Boolean(attachment.spoiler);
      prepared.push(item);
      if (preparation) preparation.completed = index + 1;
    }
    const visual = prepared.filter((item) => ['image', 'video'].includes(item.kind));
    const groups = visual.length > 1 ? [{ clientId: crypto.randomUUID(), type: 'album', attachments: visual }]
      : [];
    prepared.filter((item) => visual.length < 2 || !visual.includes(item)).forEach((item) => groups.push({ ...item, type: 'attachment' }));
    if (!groups.length) groups.push({ clientId: crypto.randomUUID(), type: 'text' });
    return groups.map((item, index) => ({
      ...item, userId: snapshot.userId, chatId: snapshot.chatId,
      body: item.type === 'text' ? snapshot.body.trim() : index === 0 && snapshot.body.trim() ? snapshot.body.trim() : item.fileName || tr('Медиа', 'Media'),
      reply: index === 0 ? snapshot.reply : null, createdAt: new Date(Date.now() + index).toISOString(),
      status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
    }));
  };
  const prepareAndroidOutboxFiles = (items, transfer) => {
    if (!androidBlobStorage) return items;
    const copyBlob = async (blob, fileName) => {
      try { return await durableBlobCopy(blob, fileName); }
      catch (error) {
        if (!attachmentStorageUnavailable(error)) throw error;
        // The original can be streamed by the uploader if scratch storage fails.
        transfer.volatileTransfer = true;
        return blob;
      }
    };
    return Promise.all(items.map((item) => durableOutboxCopy(item, copyBlob)));
  };
  const finishComposerTransfer = async (snapshot, beforeRender = null) => {
    const items = snapshot.pendingItems;
    if (!items?.length) return;
    const existing = new Set((await listOutboxItems(snapshot.userId)).map((item) => item.clientId));
    const pendingAdditions = items.filter((item) => !existing.has(item.clientId));
    // The Android composer already detached picker-backed Files for its own
    // database. Reuse those verified copies in the outbox as well; otherwise
    // an InvalidBlob-prone original can survive into the native upload path.
    const additions = androidBlobStorage && !snapshot.volatileTransfer
      ? await prepareAndroidOutboxFiles(pendingAdditions, snapshot) : pendingAdditions;
    // A previous send may finish while this transfer is in progress. Its
    // flush must not discover a new photo before that photo can be painted.
    await Promise.all(additions.map(prepareOutboxPreviewFrames));
    let queuedAdditions = additions;
    if (!snapshot.volatileTransfer) {
      try {
        await outboxStoreOperation('readwrite', (store) => {
          if (!store) throw new Error('Persistent outbox unavailable');
          additions.forEach((item) => store.put(item));
        });
      } catch (error) {
        if (!volatileAttachmentTransfer(snapshot, error)) throw error;
        snapshot.volatileTransfer = true;
      }
    }
    if (snapshot.volatileTransfer) {
      queuedAdditions = additions.map((item) => ({ ...item, volatile: true }));
      showVolatileAttachmentWarning();
    }
    queuedAdditions.forEach((item) => outboxMemory.set(item.clientId, item));
    const current = localComposerDrafts.get(snapshot.key);
    const recovered = current?.pendingItems && current.clearRevision === snapshot.clearRevision
      ? current.recoveredDraft || snapshot.recoveredDraft : snapshot.recoveredDraft;
    const cleared = recovered ? { ...recovered, pendingItems: null }
      : { ...snapshot, body: '', reply: null, attachments: [], pendingItems: null,
          editingDraft: null, recoveredDraft: null, sentAttachmentIds: null,
          revision: snapshot.clearRevision, dirty: true, updatedAt: snapshot.updatedAt };
    cleared.updatedAt = Math.max(snapshot.updatedAt, recovered?.updatedAt || 0, current?.pendingItems && current.clearRevision === snapshot.clearRevision ? current.updatedAt : 0) + 1;
    if (!cleared.body && !cleared.reply && !cleared.attachments.length) cleared.revision = snapshot.clearRevision;
    if (Number(serverState?.current_user?.id) === snapshot.userId && current?.clearRevision === snapshot.clearRevision && current?.pendingItems) localComposerDrafts.set(snapshot.key, cleared);
    writeComposerJournal(cleared);
    // Once the durable outbox is visible, render without another async gap:
    // otherwise cleanup can replay a stale queued row over an active upload.
    beforeRender?.();
    if (Number(serverState?.current_user?.id) === snapshot.userId) {
      queuedAdditions.filter((item) => item.type !== 'operation').forEach((item) => renderOutboxItem(item, true));
      outboxChannel?.postMessage({ type: 'changed', userId: snapshot.userId, source: outboxTabId });
      scheduleOutboxFlush();
    }
    // The outbox and transfer journal already protect this send. Cleanup may
    // finish later; recovery reuses every client_id instead of sending twice.
    await writeComposerRecord(cleared).catch(showComposerSaveError);
  };
  const composerTextAfterSend = (current, sent) => {
    // The old body stays in the editable field while attachments are prepared.
    // Keystrokes during that wait append to it; only the suffix is a new draft.
    if (current === sent) return '';
    return sent && current.startsWith(sent) ? current.slice(sent.length) : current;
  };
  const composerEditingDraft = (editing) => ({ ...editing,
    attachments: editing.attachments.map(({id, kind, spoiler, compression}) => ({id, kind, spoiler, compression})),
  });
  const composerFollowingDraft = (editing, sent) => ({
    ...editing, body: composerTextAfterSend(editing.body, sent.body),
    reply: editing.reply?.id === sent.reply?.id ? null : editing.reply,
    attachments: (editing.attachments || []).filter(attachment => !(sent.sentAttachmentIds || (sent.attachments || []).map(item => item.id)).includes(attachment.id)),
    pendingItems: null, editingDraft: null, recoveredDraft: null, dirty: true,
  });
  const sendMessage = async () => {
    const chatId = Number(activeChatId), userId = Number(serverState?.current_user?.id);
    if (!chatId || !userId || composerSendLocks.has(composerKey(chatId))) return;
    const chat = serverState?.chats?.find((item) => Number(item.id) === chatId);
    if (chat?.read_only || chat?.feed_key) return;
    let snapshot = localComposerDrafts.get(composerKey(chatId));
    if (!snapshot?.pendingItems) snapshot = captureLocalComposer(chatId);
    if (!snapshot || (!snapshot.body.trim() && !snapshot.reply?.id && !snapshot.attachments.length)) return;
    const sendingBody = messageInput.value;
    if (messageTextLength(snapshot.body) > messageTextLimit) {
      syncComposerCharacterCount();
      showToast(tr('Сообщение длиннее 12000 символов', 'The message is longer than 12000 characters'));
      messageInput.focus({ preventScroll: true });
      return;
    }
    composerSendLocks.add(snapshot.key); syncComposerState(); closeFloatingMenus(); stopTyping(chatId);
    let transferred = false;
    const preparation = { key: snapshot.key, chatId, index: 0, completed: 0, total: snapshot.attachments.length, phase: 'preparing', cancelled: false };
    composerPreparationStates.set(snapshot.key, preparation);
    try {
      await waitForClientOperation((draftSyncChains.get(snapshot.key) || Promise.resolve()).catch(() => {}));
      if (!snapshot.pendingItems) {
        if (Number(activeChatId) === chatId) renderComposerAttachments(chatId);
        const items = await prepareAndroidOutboxFiles(await prepareComposerItems(snapshot, preparation), preparation);
        if (preparation.cancelled) { const error = new Error(tr('Подготовка отменена', 'Preparation cancelled')); error.cancelled = true; throw error; }
        const clearRevision = crypto.randomUUID();
        items.push({ clientId: crypto.randomUUID(), userId, chatId, type: 'operation', operation: 'draft',
          method: 'DELETE', url: `/api/chats/${chatId}/draft`, draftRevision: clearRevision,
          coalesceKey: `draft-${userId}-${chatId}`, createdAt: new Date(Date.now() + items.length).toISOString(),
          status: 'queued', attempts: 0, nextAttemptAt: 0 });
        // Keep only the prepared durable files in the transfer record. Retaining
        // the original attachments here duplicates every photo in IndexedDB.
        if (Number(serverState?.current_user?.id) === userId && Number(activeChatId) === chatId) captureLocalComposer(chatId);
        const editing = localComposerDrafts.get(snapshot.key) || snapshot;
        snapshot = { ...snapshot, sentAttachmentIds: snapshot.attachments.map(item => item.id), attachments: [],
          editingDraft: composerEditingDraft(editing), recoveredDraft: composerFollowingDraft(editing, snapshot), pendingItems: items, clearRevision,
          volatileTransfer: preparation.volatileTransfer,
          updatedAt: Math.max(Date.now(), snapshot.updatedAt + 1, editing.updatedAt + 1) };
        if (Number(serverState?.current_user?.id) === userId) localComposerDrafts.set(snapshot.key, snapshot);
        try { if (!snapshot.volatileTransfer) await writeComposerRecord(snapshot); }
        catch (error) {
          if (!volatileAttachmentTransfer(snapshot, error)) throw error;
          snapshot = { ...snapshot, volatileTransfer: true };
          showVolatileAttachmentWarning();
        }
      }
      await finishComposerTransfer(snapshot, () => {
        transferred = true;
        if (Number(serverState?.current_user?.id) === userId) clearComposerAttachments(chatId);
        if (Number(activeChatId) === chatId && Number(serverState?.current_user?.id) === userId) {
          const remaining = composerTextAfterSend(messageInput.value, sendingBody);
          messageInput.value = remaining;
          if (!remaining) { messageInput.style.height = 'auto'; clearReply(); }
          syncHotsComposerPreview();
          app.querySelector('[data-composer-save-status]')?.setAttribute('hidden', ''); app.querySelector('[data-composer-retry]')?.setAttribute('hidden', '');
          if (conversationCache.get(chatId)?.focus_message_id) void openChat(chatId, false, true, true, 0);
        }
      });
    } catch (error) {
      if (error.cancelled) showToast(tr('Отправка отменена. Черновик сохранён.', 'Sending cancelled. The draft is retained.'));
      else { showComposerSaveError(error); showToast(attachmentStorageUnavailable(error) ? composerStorageErrorCopy(error) : error.message); }
    }
    finally {
      if (composerPreparationStates.get(snapshot.key) === preparation) composerPreparationStates.delete(snapshot.key);
      composerSendLocks.delete(snapshot.key); syncComposerState();
      if (transferred && Number(serverState?.current_user?.id) === userId && Number(activeChatId) !== chatId) void persistDraft(chatId).catch(() => {});
      if (Number(activeChatId) === chatId && (transferred ? Boolean(messageInput.value) : messageInput.value !== sendingBody)) scheduleDraftSave();
      if (Number(activeChatId) === chatId) { renderComposerAttachments(chatId); focusComposer(); }
    }
  };

  const compressImageForUpload = async (file, enabled = compressUploads) => {
    const type = String(file?.type || '').toLowerCase();
    // Screenshots and already optimized/animated formats keep their exact bytes.
    // Drawing WebP/APNG/AVIF onto canvas could silently flatten their animation.
    if (!enabled || !['image/jpeg', 'image/jpg', 'image/heic', 'image/heif'].includes(type) || file.size < 1024 * 1024) return file;
    let bitmap;
    try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch {
      try { bitmap = await createImageBitmap(file); }
      catch { return file; }
    }
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = Math.min(1, 3072 / Math.max(1, longest));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d', { alpha: true });
      if (!context) return file;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', .9));
      if (!blob || blob.size >= file.size * .92) return file;
      const baseName = String(file.name || `image-${Date.now()}`).replace(/\.[^.]+$/, '').slice(0, 190) || `image-${Date.now()}`;
      return new File([blob], `${baseName}.webp`, { type: 'image/webp', lastModified: file.lastModified || Date.now() });
    } finally { bitmap.close?.(); }
  };

  const encodeUploadPreviews = async (source, width, height) => {
    const result = {};
    for (const [name, size, quality] of [['preview', 1280, .88], ['thumbnail', 160, .76]]) {
      const scale = Math.min(1, size / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) continue;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
      if (blob?.size <= 512 * 1024) result[name] = blob;
      canvas.width = canvas.height = 0;
    }
    return result;
  };
  const readUploadMediaDimensions = async (file) => {
    const type = String(file?.type || '').toLowerCase();
    if (type.startsWith('image/') && type !== 'image/svg+xml') {
      let bitmap;
      try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch {
        try { bitmap = await createImageBitmap(file); }
        catch { return null; }
      }
      const dimensions = { width: bitmap.width, height: bitmap.height };
      try { Object.assign(dimensions, await encodeUploadPreviews(bitmap, bitmap.width, bitmap.height)); }
      catch { /* A preview must never prevent sending the original. */ }
      finally { bitmap.close?.(); }
      return dimensions;
    }
    if (!type.startsWith('video/')) return null;
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve) => {
        const video = document.createElement('video');
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          video.pause(); video.removeAttribute('src'); video.load();
          resolve(value);
        };
        const dimensions = () => video.videoWidth ? { width: video.videoWidth, height: video.videoHeight } : null;
        const timer = window.setTimeout(() => finish(dimensions()), 4000);
        video.preload = 'auto'; video.muted = true; video.playsInline = true;
        const capture = async () => {
          if (settled) return;
          const size = dimensions();
          try { finish({ ...size, ...await encodeUploadPreviews(video, size.width, size.height) }); }
          catch { finish(size); }
        };
        video.addEventListener('loadeddata', () => {
          if (settled) return;
          // The very first frame is often a black fade-in. Seek within the clip
          // before making the bounded poster; the original upload is unchanged.
          const seek = Number.isFinite(video.duration) ? Math.min(.5, video.duration / 4) : 0;
          if (seek > 0) {
            video.addEventListener('seeked', () => { void capture(); }, { once: true });
            try { video.currentTime = seek; return; } catch { /* Capture the first available frame. */ }
          }
          void capture();
        }, { once: true });
        video.addEventListener('error', () => finish(null), { once: true });
        video.src = url;
      });
    } finally { URL.revokeObjectURL(url); }
  };

  const prepareAttachmentForUpload = async (file, kind = 'file', transcript = '', compression) => {
    if (!file) return null;
    file = normalizedImageFile(file);
    let uploadFile = file;
    if (kind === 'image') {
      try { uploadFile = await compressImageForUpload(file, compression); }
      catch { uploadFile = file; }
    }
    const uploadLimit = 100 * 1024 * 1024;
    if (uploadFile.size > uploadLimit) {
      showToast(tr('Файл больше 100 МБ', 'The file is larger than 100 MB'));
      return null;
    }
    if (uploadFile !== file) {
      showToast(`${tr('Изображение сжато', 'Image compressed')}: ${formatSize(file.size)} → ${formatSize(uploadFile.size)}`, { tone: 'success' });
    }
    const dimensions = kind === 'voice' ? null : await readUploadMediaDimensions(uploadFile);
    const fileName = uploadFile.name || `voice-${Date.now()}.webm`;
    return {
      clientId: crypto.randomUUID(), file: uploadFile, fileName,
      fileType: uploadFile.type || 'application/octet-stream', fileSize: uploadFile.size,
      width: dimensions?.width || null, height: dimensions?.height || null,
      preview: dimensions?.preview || null, thumbnail: dimensions?.thumbnail || null,
      kind, transcript,
    };
  };

  const uploadAttachment = async (file, kind = 'file', transcript = '', targetChatId = activeChatId, messageContext = {}) => {
    const chatId = Number(targetChatId);
    const userId = Number(messageContext.userId || serverState?.current_user?.id);
    if (!file || !chatId || !userId || Number(serverState?.current_user?.id) !== userId) return false;
    const prepared = await prepareAttachmentForUpload(file, kind, transcript, messageContext.compression);
    if (!prepared || Number(serverState?.current_user?.id) !== userId
      || messageContext.cancelled?.()
      || (messageContext.recordingEpoch != null && messageContext.recordingEpoch !== recordingOwnerEpoch)) return false;
    await enqueueOutboxItem({
      ...prepared, userId, chatId, type: 'attachment',
      body: messageContext.body || (kind === 'voice' ? tr('Голосовое сообщение', 'Voice message') : prepared.fileName),
      reply: messageContext.reply || null,
      createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
    });
    return true;
  };

  const uploadAttachmentAlbum = async (stagedAttachments, targetChatId = activeChatId, messageContext = {}) => {
    const chatId = Number(targetChatId);
    const userId = Number(serverState?.current_user?.id);
    if (!chatId || !userId || stagedAttachments.length < 2) return false;
    const attachments = [];
    for (const attachment of stagedAttachments) {
      const prepared = await prepareAttachmentForUpload(attachment.file, attachment.kind, '', attachment.compression);
      if (prepared) attachments.push({ ...prepared, spoiler: Boolean(attachment.spoiler) });
    }
    if (Number(serverState?.current_user?.id) !== userId) return false;
    if (attachments.length < 2) {
      if (attachments[0]) await enqueueOutboxItem({
        ...attachments[0], userId, chatId, type: 'attachment',
        body: messageContext.body || attachments[0].fileName, reply: messageContext.reply || null,
        createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
      });
      return Boolean(attachments[0]);
    }
    await enqueueOutboxItem({
      clientId: crypto.randomUUID(), userId, chatId, type: 'album',
      body: messageContext.body || (currentLocale === 'en' ? `Media · ${attachments.length}` : `Медиа · ${attachments.length}`),
      reply: messageContext.reply || null,
      attachments, createdAt: new Date().toISOString(), status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
    });
    return true;
  };

  const dragHasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
  const dropCompression = (event) => {
    const bounds = attachmentDropZone.getBoundingClientRect();
    const inside = event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    if (!inside) return null;
    return bounds.width <= 520 ? event.clientY < bounds.top + bounds.height / 2 : event.clientX < bounds.left + bounds.width / 2;
  };
  const showAttachmentDropZone = (event = null) => {
    if (!activeChatId || messageInput.disabled || !attachmentDropZone) return;
    attachmentDropZone.hidden = false;
    attachmentDropZone.setAttribute('aria-hidden', 'false');
    const area = messageArea.getBoundingClientRect(), panel = chatPanel.getBoundingClientRect();
    attachmentDropZone.style.top = `${Math.max(8, area.top - panel.top + 8)}px`;
    attachmentDropZone.style.bottom = `${Math.max(8, panel.bottom - area.bottom + 8)}px`;
    attachmentDropZone.classList.toggle('is-stacked', attachmentDropZone.getBoundingClientRect().width <= 520);
    const compression = event ? dropCompression(event) : null;
    attachmentDropZone.querySelectorAll('[data-drop-compress]').forEach(choice => choice.classList.toggle('is-active', compression !== null && String(compression) === choice.dataset.dropCompress));
    chatPanel.classList.add('is-dragging-files');
  };
  const hideAttachmentDropZone = () => {
    fileDragDepth = 0;
    if (!attachmentDropZone) return;
    attachmentDropZone.hidden = true;
    attachmentDropZone.setAttribute('aria-hidden', 'true');
    chatPanel.classList.remove('is-dragging-files');
  };
  const releaseComposerAttachment = (attachment) => {
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  };

  const renderComposerAttachments = (chatId = activeChatId) => {
    const attachments = chatId ? composerDraftAttachments(chatId) : [];
    composerAttachments.hidden = !attachments.length;
    const totalSize = attachments.reduce((sum, attachment) => sum + Number(attachment.file?.size || 0), 0);
    const preparation = composerPreparationStates.get(composerKey(chatId));
    const summary = make('div', 'composer-attachments-summary');
    summary.append(
      make('strong', '', currentLocale === 'en' ? `${attachments.length} file${attachments.length === 1 ? '' : 's'}` : `Файлов: ${attachments.length}`),
      make('small', '', preparation
        ? `${tr('Подготовка', 'Preparing')} ${Math.max(1, preparation.index)}/${preparation.total}`
        : formatSize(totalSize)),
    );
    if (preparation) {
      const cancel = make('button', '', tr('Отменить', 'Cancel'));
      cancel.type = 'button'; cancel.dataset.cancelComposerPreparation = '';
      cancel.disabled = preparation.cancelled;
      summary.append(cancel);
    }
    const previews = attachments.map((attachment, index) => {
      const preview = make('figure', `composer-attachment${attachment.previewUrl ? '' : ' composer-attachment-file'}`);
      preview.classList.toggle('is-preparing', Boolean(preparation && preparation.index === index + 1));
      preview.classList.toggle('is-prepared', Boolean(preparation && preparation.completed > index));
      if (attachment.previewUrl) {
        const visual = document.createElement(attachment.kind === 'video' ? 'video' : 'img');
        visual.src = attachment.previewUrl;
        if (visual instanceof HTMLVideoElement) { visual.muted = true; visual.playsInline = true; visual.preload = 'metadata'; }
        else visual.alt = attachment.file.name || tr('Вставленное изображение', 'Pasted image');
        if (attachment.kind === 'image') {
          const open = make('button', 'composer-attachment-preview');
          open.type = 'button'; open.dataset.previewComposerAttachment = attachment.id;
          open.setAttribute('aria-label', `${tr('Посмотреть изображение', 'Preview image')}: ${visual.alt}`);
          open.append(visual); preview.append(open);
        } else preview.append(visual);
        if (visual instanceof HTMLVideoElement) prepareVideoThumbnail(visual);
      } else {
        preview.innerHTML = `${iconMarkup('file')}<small></small>`;
        preview.querySelector('small').textContent = attachment.file.name || tr('Файл', 'File');
      }
      const remove = make('button', 'composer-attachment-remove');
      remove.innerHTML = iconMarkup('close');
      remove.type = 'button'; remove.dataset.removeComposerAttachment = attachment.id;
      remove.setAttribute('aria-label', tr('Убрать вложение', 'Remove attachment'));
      preview.title = attachment.file.name;
      if (attachment.kind === 'image') {
        const spoiler = make('button', 'composer-spoiler-toggle', tr('Спойлер', 'Spoiler'));
        spoiler.type = 'button'; spoiler.dataset.toggleSpoiler = attachment.id;
        spoiler.setAttribute('aria-pressed', String(Boolean(attachment.spoiler)));
        spoiler.disabled = Boolean(preparation);
        preview.classList.toggle('has-spoiler', Boolean(attachment.spoiler));
        preview.append(spoiler);
      }
      preview.append(remove);
      return preview;
    });
    composerAttachments.replaceChildren(...(preparation ? [summary] : []), ...previews);
    syncComposerState();
  };

  const clearComposerAttachments = (chatId = activeChatId) => {
    const key = Number(chatId);
    const attachments = composerAttachmentDrafts.get(key) || [];
    attachments.forEach(releaseComposerAttachment);
    composerAttachmentDrafts.delete(key);
    if (key === Number(activeChatId)) renderComposerAttachments(key);
  };

  const stageComposerFiles = (files, { asFile = false, compression } = {}) => {
    const chatId = Number(activeChatId);
    if (!chatId || messageInput.disabled) return false;
    const current = composerDraftAttachments(chatId);
    const available = Math.max(0, 8 - current.length);
    const candidates = [...files].filter((file) => file instanceof File && file.size > 0).map(normalizedImageFile);
    const oversized = candidates.filter((file) => {
      const type = String(file.type || '').toLowerCase();
      if (!asFile && type.startsWith('image/')) return false; // Images can fit after compression.
      return file.size > 100 * 1024 * 1024;
    });
    if (oversized.length) showToast(`${tr('Не добавлены слишком большие файлы', 'Files exceed the size limit')}: ${oversized.map((file) => file.name).join(', ')}. ${tr('До 100 МБ на файл.', 'Up to 100 MB per file.')}`);
    const eligible = candidates.filter((file) => !oversized.includes(file));
    const accepted = eligible.slice(0, available);
    if (!accepted.length) return false;
    const additions = accepted.map((file) => {
      const type = String(file.type || '').toLowerCase();
      const kind = asFile ? 'file' : type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'file';
      return {
        id: crypto.randomUUID(), file, kind, compression,
        previewUrl: kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : '',
      };
    });
    composerAttachmentDrafts.set(chatId, [...current, ...additions]);
    renderComposerAttachments(chatId);
    void persistDraft(chatId).catch(() => {});
    if (mobileLayoutPreference.matches) dismissMobileKeyboard();
    else focusComposer({ force: true, immediate: true });
    if (eligible.length > accepted.length) showToast(tr('К сообщению можно прикрепить до 8 файлов', 'You can attach up to 8 files to a message'));
    return true;
  };

  const pasteClipboardFiles = (event) => {
    const files = [...(event.clipboardData?.items || [])]
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile()).filter(Boolean);
    if (!files.length) return false;
    event.preventDefault();
    const normalized = [];
    for (const [index, source] of files.entries()) {
      const extension = source.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
      const file = source.name
        ? source
        : new File([source], `clipboard-${Date.now()}-${index + 1}.${extension}`, { type: source.type || 'application/octet-stream' });
      normalized.push(file);
    }
    stageComposerFiles(normalized);
    return true;
  };

  const copyMessageToClipboard = async (message) => {
    if (!message) return;
    const raw = String(message.body || '');
    const body = globalThis.TaktTextFormatting ? globalThis.TaktTextFormatting.plain(globalThis.TaktTextFormatting.parse(raw)) : raw;
    if (body) {
      try {
        await navigator.clipboard.writeText(body);
      } catch {
        const helper = document.createElement('textarea'); helper.value = body; helper.style.position = 'fixed'; helper.style.opacity = '0';
        document.body.append(helper); helper.select(); document.execCommand('copy'); helper.remove();
      }
      showToast(tr('Текст скопирован', 'Text copied'));
      return;
    }
    const mediaUrl = message.media?.url || (previewableAttachmentKind(message.attachment?.content_type) === 'image' ? attachmentViewUrl(message.attachment) : '');
    if (mediaUrl && navigator.clipboard?.write && window.ClipboardItem) {
      try {
        const response = await fetch(mediaUrl, { credentials: 'same-origin' });
        const blob = await response.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        showToast(tr('Изображение скопировано', 'Image copied'));
        return;
      } catch { /* fall through to a text copy */ }
    }
    const text = message.attachment?.name || mediaUrl;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const helper = document.createElement('textarea'); helper.value = text; helper.style.position = 'fixed'; helper.style.opacity = '0';
      document.body.append(helper); helper.select(); document.execCommand('copy'); helper.remove();
    }
    showToast(tr('Сообщение скопировано', 'Message copied'));
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast(tr('Запись голоса не поддерживается этим браузером', 'Voice recording is not supported by this browser')); return;
    }
    // Keep the existing second-tap fast-send, always to the original chat.
    if (recordingSession) { if (['recording', 'review'].includes(recordingSession.status)) void sendVoiceRecording(); return; }
    if (recordingPermissionPending) return;
    const chatId = Number(activeChatId), userId = Number(serverState?.current_user?.id), epoch = recordingOwnerEpoch;
    if (!chatId || !userId) return;
    const chat = serverState.chats?.find(item => Number(item.id) === chatId);
    const session = {chatId, userId, epoch, title: chat?.title || chat?.display_name || tr('Чат', 'Chat'),
      status: 'permission', parts: [], transcript: '', startedAt: 0, duration: 0, stream: null, recorder: null, recognition: null};
    recordingSession = session;
    recordingPermissionPending = true;
    renderVoiceRecording();
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!voiceRecordingIsCurrent(session)) {
        releaseVoiceMicrophone(session); return;
      }
      recordingStream = session.stream;
      const ownedRecorder = new MediaRecorder(session.stream);
      session.recorder = ownedRecorder; recorder = ownedRecorder;
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (Recognition) {
        const recognition = new Recognition(); session.recognition = recognition; speechRecognition = recognition;
        recognition.lang = currentLocale === 'en' ? 'en-US' : 'ru-RU';
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.addEventListener('result', (event) => {
          for (let index = event.resultIndex; index < event.results.length; index += 1) {
            if (event.results[index].isFinal) session.transcript += `${event.results[index][0].transcript.trim()} `;
          }
        });
        try { recognition.start(); } catch { session.recognition = null; speechRecognition = null; }
      }
      ownedRecorder.addEventListener('dataavailable', (event) => { if (!session.cancelled && event.data.size) session.parts.push(event.data); });
      ownedRecorder.addEventListener('stop', () => {
        releaseVoiceMicrophone(session);
        if (!voiceRecordingIsCurrent(session)) { session.parts.length = 0; return; }
        const blob = new Blob(session.parts, {type: ownedRecorder.mimeType || 'audio/webm'});
        session.parts.length = 0;
        if (!blob.size) {
          cancelVoiceRecording(); showToast(tr('Запись пустая. Попробуйте ещё раз.', 'The recording is empty. Please try again.')); return;
        }
        const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
        session.file = new File([blob], `voice-${Date.now()}.${extension}`, {type: blob.type});
        session.previewUrl = URL.createObjectURL(blob);
        session.status = 'review';
        renderVoiceRecording();
        if (session.focusReview) app.querySelector('[data-voice-preview]')?.focus();
        if (session.intent === 'send') void sendVoiceRecording();
      });
      ownedRecorder.addEventListener('error', () => {
        if (!voiceRecordingIsCurrent(session)) return;
        cancelVoiceRecording(); showToast(tr('Не удалось записать голос. Попробуйте ещё раз.', 'Could not record your voice. Please try again.'));
      });
      ownedRecorder.start();
      session.startedAt = Date.now(); session.status = 'recording';
      session.timer = window.setTimeout(() => {
        if (recordingSession === session) stopVoiceRecording('review');
      }, 120000);
      recordingTimer = session.timer;
      session.clock = window.setInterval(() => {
        if (!voiceRecordingIsCurrent(session)) { if (recordingSession === session) cancelVoiceRecording(); return; }
        renderVoiceRecording();
      }, 1000);
      renderVoiceRecording();
    } catch {
      releaseVoiceMicrophone(session);
      if (recordingSession === session) {
        cancelVoiceRecording(); showToast(tr('Не удалось начать запись. Проверьте доступ к микрофону.', 'Could not start recording. Check microphone access.'));
      }
    }
    finally { if (!recordingSession || recordingSession === session) recordingPermissionPending = false; }
  };

  const voiceRecordingIsCurrent = (session) => Boolean(session && recordingSession === session && !session.cancelled
    && session.epoch === recordingOwnerEpoch && session.userId === Number(serverState?.current_user?.id));

  const releaseVoiceMicrophone = (session) => {
    window.clearTimeout(session.timer);
    window.clearInterval(session.clock);
    if (session.startedAt && !session.duration) session.duration = Math.min(120, Math.max(0, (Date.now() - session.startedAt) / 1000));
    try { session.recognition?.stop(); } catch {}
    session.recognition = null;
    if (session.stream && !session.tracksStopped) {
      session.tracksStopped = true;
      session.stream.getTracks().forEach(track => track.stop());
    }
    if (recorder === session.recorder) { recorder = null; recordingStream = null; speechRecognition = null; recordingTimer = 0; }
  };

  const renderVoiceRecording = () => {
    const panel = app.querySelector('[data-voice-recording]');
    if (!panel) return;
    const session = recordingSession;
    panel.hidden = !session;
    if (!session) return;
    panel.dataset.state = session.status;
    panel.querySelector('[data-voice-destination]').textContent = session.title;
    const elapsed = Math.min(120, Math.floor(session.duration || (session.startedAt ? (Date.now() - session.startedAt) / 1000 : 0)));
    panel.querySelector('[data-voice-time]').textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
    const status = session.status === 'permission' ? tr('Доступ к микрофону…', 'Microphone access…')
      : session.status === 'recording' ? tr('Идёт запись', 'Recording') : session.status === 'stopping' ? tr('Завершаем запись…', 'Finishing recording…')
      : session.status === 'sending' ? tr('Сохраняем для отправки…', 'Saving to send…') : tr('Можно прослушать', 'Ready to listen');
    const statusLabel = panel.querySelector('[data-voice-status]');
    if (statusLabel.textContent !== status) statusLabel.textContent = status;
    const stop = panel.querySelector('[data-voice-stop]'), send = panel.querySelector('[data-voice-send]');
    stop.hidden = session.status !== 'recording';
    stop.textContent = tr('Прослушать', 'Review');
    stop.setAttribute('aria-label', tr('Остановить запись и прослушать', 'Stop recording and review'));
    send.disabled = !['recording', 'review'].includes(session.status);
    send.textContent = tr('Отправить', 'Send');
    const cancel = panel.querySelector('[data-voice-cancel]');
    cancel.disabled = session.status === 'sending';
    cancel.textContent = tr('Отмена', 'Cancel');
    const preview = panel.querySelector('[data-voice-preview]');
    preview.hidden = !session.previewUrl;
    if (session.previewUrl && preview.src !== session.previewUrl) preview.src = session.previewUrl;
  };

  const cancelVoiceRecording = () => {
    const session = recordingSession;
    if (!session) return;
    session.cancelled = true; recordingSession = null; recordingPermissionPending = false;
    if (session.recorder?.state === 'recording') { try { session.recorder.stop(); } catch {} }
    releaseVoiceMicrophone(session);
    session.parts.length = 0;
    const preview = app.querySelector('[data-voice-preview]');
    if (preview) { preview.pause(); preview.removeAttribute('src'); preview.load(); }
    if (session.previewUrl) URL.revokeObjectURL(session.previewUrl);
    renderVoiceRecording();
  };

  const stopVoiceRecording = (intent = 'review') => {
    const session = recordingSession;
    if (!voiceRecordingIsCurrent(session)) { cancelVoiceRecording(); return; }
    if (session.status !== 'recording') return;
    session.focusReview = intent === 'review' && document.activeElement === app.querySelector('[data-voice-stop]');
    session.intent = intent; session.status = 'stopping';
    renderVoiceRecording();
    try { session.recorder.stop(); }
    catch { cancelVoiceRecording(); return; }
    // Stop tracks immediately; the final dataavailable/stop events may arrive later.
    releaseVoiceMicrophone(session);
  };

  const sendVoiceRecording = async () => {
    const session = recordingSession;
    if (!voiceRecordingIsCurrent(session)) { cancelVoiceRecording(); return; }
    if (session.status === 'recording') { stopVoiceRecording('send'); return; }
    if (session.status !== 'review' || !session.file) return;
    session.status = 'sending'; renderVoiceRecording();
    app.querySelector('[data-voice-preview]')?.pause();
    try {
      const queued = await uploadAttachment(session.file, 'voice', session.transcript.trim(), session.chatId,
        {userId: session.userId, recordingEpoch: session.epoch, cancelled: () => !voiceRecordingIsCurrent(session)});
      if (recordingSession !== session) return;
      if (queued) cancelVoiceRecording();
      else { session.status = 'review'; renderVoiceRecording(); }
    } catch (error) {
      if (recordingSession === session) { session.status = 'review'; renderVoiceRecording(); showToast(error.message); }
    }
  };

  app.querySelector('[data-voice-recording]')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-voice-cancel]')) cancelVoiceRecording();
    if (event.target.closest('[data-voice-stop]')) stopVoiceRecording('review');
    if (event.target.closest('[data-voice-send]')) void sendVoiceRecording();
  });
  app.querySelector('[data-voice-recording]')?.addEventListener('keydown', (event) => {
    // Let the audio element handle Space/seek keys without the global type-to-compose shortcut.
    if (event.target.closest('audio')) event.stopPropagation();
  });
  window.addEventListener('pagehide', () => cancelVoiceRecording());
  if (window.ResizeObserver) {
    const voicePanel = app.querySelector('[data-voice-recording]');
    const voiceComposer = app.querySelector('.composer');
    if (voicePanel && voiceComposer) new ResizeObserver(([entry]) => {
      voicePanel.style.setProperty('--voice-composer-height', `${Math.ceil(entry.target.getBoundingClientRect().height)}px`);
    }).observe(voiceComposer);
  }

  const updateInbox = (itemId, status, note = '', remindAt = '') => requestJson(`/api/inbox/${itemId}`, {
    method: 'PATCH', body: JSON.stringify({ status, note, remind_at: remindAt })
  });

  const openLater = (target) => {
    const card = target.closest('.inbox-card');
    pendingLaterMessageId = Number(target.closest('.message-row')?.dataset.messageId || menuMessage?.id || 0) || null;
    const matchingInbox = pendingLaterMessageId ? serverState?.inbox.find((item) => Number(item.message_id) === pendingLaterMessageId) : null;
    pendingInboxId = Number(card?.dataset.inboxId || matchingInbox?.id || (!pendingLaterMessageId && serverState?.inbox.find((item) => item.chat_id === activeChatId)?.id));
    if (!pendingInboxId && !pendingLaterMessageId) { showToast(tr('Для этого сообщения напоминание уже не нужно', 'This message no longer needs a reminder')); return; }
    const item = serverState?.inbox.find((candidate) => candidate.id === pendingInboxId);
    app.querySelector('[data-later-note]').value = item?.note || '';
    openAppDialog(laterDialog);
  };

  const markDone = async (target) => {
    const card = target.closest('.inbox-card');
    const id = Number(card?.dataset.inboxId || serverState?.inbox.find((item) => item.chat_id === activeChatId)?.id);
    if (!id) { showToast(tr('Всё уже разобрано', 'Everything is already handled')); return; }
    card?.classList.add('is-resolving');
    try { await updateInbox(id, 'done'); await loadState(true); showToast(tr('Отмечено как готовое', 'Marked as done')); }
    catch (error) { card?.classList.remove('is-resolving'); showToast(error.message); }
  };

  let retainedSearch = null;
  let searchScrollTop = 0;
  searchDialog.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed') searchScrollTop = searchDialog.querySelector('.dialog-shell').scrollTop;
  });
  searchDialog.querySelector('.dialog-shell').addEventListener('scroll', (event) => {
    if (searchDialog.open) searchScrollTop = event.target.scrollTop;
  }, { passive: true });
  const searchContextKey = () => JSON.stringify([Number(serverState?.current_user?.id), globalSearch.value, ...searchFilters.map(field => field.value)]);
  const isMessageSearchShortcut = (event) => !event.altKey && !event.shiftKey
    && !event.isComposing && (event.ctrlKey || event.metaKey)
    && (event.code === 'KeyF' || ['f', 'а'].includes(event.key.toLowerCase()));
  const messageSearchChatScope = (chatId) => Number(chatId) || null;
  const syncSearchControls = () => {
    const chat = searchFilters.find(field => field.dataset.searchFilter === 'chat_id');
    const kind = searchFilters.find(field => field.dataset.searchFilter === 'kind').value;
    searchDialog.querySelectorAll('[data-search-scope]').forEach(button => {
      button.disabled = button.dataset.searchScope === 'current' && !activeChatId;
      button.setAttribute('aria-pressed', String(button.dataset.searchScope === 'all' ? !chat.value : Boolean(chat.value) && Number(chat.value) === Number(activeChatId)));
    });
    searchDialog.querySelector('[data-search-scope-label]').textContent = chat.value
      ? chat.selectedOptions[0]?.textContent || '' : tr('По всей истории ваших чатов', 'Across your chat history');
    searchDialog.querySelectorAll('[data-search-kind]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.searchKind === kind)));
  };
  const openSearch = (chatId = undefined) => {
    closeFloatingMenus();
    const chatFilter = searchFilters.find((field) => field.dataset.searchFilter === 'chat_id');
    const selected = chatId === undefined ? chatFilter.value : chatId === null ? '' : String(chatId);
    chatFilter.replaceChildren(new Option(tr('Все чаты', 'All chats'), ''));
    (serverState?.chats || []).forEach((chat) => chatFilter.append(new Option(chat.title, String(chat.id))));
    chatFilter.value = [...chatFilter.options].some((option) => option.value === selected) ? selected : '';
    syncSearchControls();
    openAppDialog(searchDialog);
    if (retainedSearch?.key === searchContextKey()) {
      searchDialog.querySelector('.dialog-shell').scrollTop = retainedSearch.scroll; searchMore.disabled = false;
    } else void renderSearch(globalSearch.value);
    window.setTimeout(() => { if (searchDialog.open) globalSearch.focus({ preventScroll: true }); }, 30);
  };

  const sharedAttachments = (message, kind) => (message.attachments || (message.attachment ? [message.attachment] : []))
    .filter((attachment) => {
      const mime = String(attachment.content_type || '').toLowerCase();
      if (kind === 'photos') return mime.startsWith('image/') && mime !== 'image/gif';
      if (kind === 'videos') return mime.startsWith('video/');
      if (kind === 'gifs') return mime === 'image/gif';
      if (kind === 'stickers' || kind === 'links') return false;
      return /^(image|video)\//.test(mime) === (kind === 'media');
    });

  const renderSharedMessage = (message, kind, chatId, {compact = false, eager = false, sourceAction = false} = {}) => {
    const card = make('article', 'shared-card');
    const attachments = sharedAttachments(message, kind);
    card.dataset.sharedPreviewKey = JSON.stringify([chatId, message.id, kind, attachments, message.media, message.body]);
    if (!['files', 'links'].includes(kind)) {
      const mediaItems = attachments.length ? attachments.map((attachment) => ({
        attachment, url: attachment.url, previewUrl: attachmentPreviewUrl(attachment),
        kind: String(attachment.content_type || '').toLowerCase() === 'image/gif' ? 'gif' : previewableAttachmentKind(attachment.content_type) || 'image',
        title: attachment.name || attachmentPreviewLabel(attachment), download: attachment.name || '', mime: imageAttachmentType(attachment),
      })) : message.media ? [{
        url: message.media.url, previewUrl: message.media.preview_url || message.media.url,
        kind: message.media.kind === 'sticker' ? 'sticker' : 'gif', title: message.media.title || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF'),
        providerId: mediaFavoriteKey(message.media), width: message.media.width, height: message.media.height,
      }] : [];
      const gallery = make('div', `shared-preview-grid count-${Math.min(mediaItems.length, 4)}`);
      mediaItems.slice(0, 4).forEach((item, index) => {
        const preview = make('button', 'shared-preview'); preview.type = 'button';
        preview.dataset.openMedia = ''; preview.dataset.mediaUrl = item.attachment ? (item.kind === 'video' ? attachmentPlaybackUrl(item.attachment) : attachmentViewUrl(item.attachment)) : item.url;
        if (item.attachment) preview.dataset.mediaOriginalUrl = item.url;
        preview.dataset.mediaPreviewUrl = item.previewUrl || item.url; preview.dataset.mediaKind = item.kind;
        preview.dataset.mediaTitle = item.title || ''; preview.dataset.mediaDownload = item.download || '';
        preview.dataset.mediaMime = item.mime || ''; preview.dataset.providerId = item.providerId || '';
        if (item.width) preview.dataset.mediaWidth = item.width; if (item.height) preview.dataset.mediaHeight = item.height;
        preview.setAttribute('aria-label', tr(`Открыть ${item.title || 'медиа'}`, `Open ${item.title || 'media'}`));
        if (item.attachment) {
          const image = attachmentPreviewImage(item.attachment, 'thumb');
          if (eager) image.loading = 'eager';
          preview.append(image);
          if (item.kind === 'video') preview.append(make('span', 'video-play-indicator'));
        } else if (item.kind === 'video') {
          const image = make('img', 'video-thumbnail'); image.alt = ''; image.loading = eager ? 'eager' : 'lazy'; image.decoding = 'async';
          loadImageSource(image, item.previewUrl || item.url); preview.append(image, make('span', 'video-play-indicator'));
        } else if (item.previewUrl || item.url) {
          const image = make('img'); image.alt = ''; image.loading = eager ? 'eager' : 'lazy'; image.decoding = 'async';
          loadImageSource(image, item.previewUrl || item.url); preview.append(image);
        } else preview.innerHTML = iconMarkup('file');
        const typeLabel = item.kind === 'video' ? tr('Видео', 'Video') : item.kind === 'gif' ? 'GIF' : item.kind === 'sticker' ? tr('Стикер', 'Sticker') : tr('Фото', 'Photo');
        const badge = make('span', compact ? 'shared-media-kind' : 'shared-media-type', compact ? '' : typeLabel);
        if (compact) { if (item.kind === 'gif') badge.textContent = 'GIF'; else badge.innerHTML = iconMarkup(item.kind === 'video' ? 'play' : 'image'); badge.title = typeLabel; }
        preview.append(badge);
        if (index === 3 && mediaItems.length > 4) preview.append(make('span', 'shared-preview-more', `+${mediaItems.length - 3}`));
        if (item.attachment?.spoiler) {
          const frame = make('div', 'shared-spoiler-frame'); frame.append(preview);
          gallery.append(applyMediaSpoiler(frame, item.attachment));
        } else gallery.append(preview);
      });
      card.append(gallery);
    }
    const label = kind === 'links' ? message.body : (attachments.map((item) => item.name).join(', ') || message.media?.title || (message.media ? (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF') : message.body) || '');
    card.append(make('strong', '', label.length > 180 ? `${label.slice(0, 180)}…` : label));
    const date = new Date(message.created_at).toLocaleString(currentLocale === 'en' ? 'en-GB' : 'ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
    card.append(make('small', '', `${message.sender} · ${date}${attachments.length > 1 ? ` · ${attachments.length} ${tr('вложения', 'attachments')}` : ''}`));
    if (kind === 'files') {
      const links = make('div', 'shared-links');
      attachments.forEach((attachment) => {
        const button = make('button', 'shared-download'); button.type = 'button'; button.dataset.sharedDownload = '';
        button.dataset.downloadUrl = attachment.url; button.dataset.downloadName = attachment.name || '';
        button.dataset.downloadMime = attachment.content_type || '';
        const icon = make('span', 'shared-download-icon'); icon.innerHTML = iconMarkup(String(attachment.content_type || '').startsWith('audio/') ? 'mic' : 'file');
        const copy = make('span'); copy.append(make('strong', '', attachment.name || tr('Файл', 'File')), make('small', '', formatSize(Number(attachment.size))));
        const action = make('span', 'shared-download-action'); action.innerHTML = iconMarkup('download');
        button.append(icon, copy, action); links.append(button);
      });
      card.append(links);
    }
    if (kind === 'links') {
      const links = make('div', 'shared-links');
      const seen = new Set();
      for (const match of extractMessageLinks(message.body)) {
        if (seen.has(match.href)) continue;
        seen.add(match.href);
        const link = make('a', '', match.text); link.href = match.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; links.append(link);
      }
      card.append(links);
    }
    if (!compact || sourceAction) {
      const source = make('button', `shared-source${compact ? ' is-overlay' : ''}`, compact ? '' : tr('К сообщению', 'Go to message'));
      if (compact) { source.innerHTML = iconMarkup('reply'); source.title = tr('К сообщению', 'Go to message'); source.setAttribute('aria-label', source.title); }
      source.type = 'button'; source.dataset.sharedMessageId = message.id; source.dataset.sharedChatId = chatId;
      card.append(source);
    }
    return card;
  };

  const renderSharedItems = (message, kind, chatId, options = {}) => {
    if (['files', 'links'].includes(kind)) return [renderSharedMessage(message, kind, chatId, options)];
    const attachments = sharedAttachments(message, kind);
    if (!attachments.length && !message.media) return [];
    const items = attachments.length
      ? attachments.map((attachment) => ({ ...message, attachments: [attachment], attachment, media: null }))
      : [message];
    return items.map((item) => {
      const card = renderSharedMessage(item, kind, chatId, options);
      card.classList.add('shared-media-card');
      return card;
    });
  };

  const loadShared = async (append = false) => {
    // Scroll and the accessible manual control can both request the same page.
    // A tab switch still cancels the old category; an append never cancels itself.
    if (append && (sharedController || !sharedBefore)) return;
    const userId = Number(serverState?.current_user?.id);
    if (append && sharedOwnerUserId !== userId) return;
    const requestToken = ++sharedRequestToken;
    sharedController?.abort();
    const controller = new AbortController(); sharedController = controller;
    const chatId = sharedChatId;
    const kind = sharedKind;
    const before = append ? sharedBefore : null;
    sharedOwnerUserId = userId;
    sharedLoadFailed = false; sharedAutoPaused = false;
    if (!append) {
      sharedResults.replaceChildren(); sharedBefore = null; sharedSeenMessages.clear(); sharedScrollTop = 0;
      sharedDialog.querySelector('.dialog-shell').scrollTop = 0;
    }
    sharedResults.classList.toggle('is-media', !['files', 'links'].includes(kind));
    sharedResults.setAttribute('aria-busy', 'true');
    sharedMore.hidden = true; sharedMore.disabled = true;
    sharedStatus.textContent = append ? '' : tr('Загружаем материалы…', 'Loading shared items…');
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      let cursor = before, payload;
      for (let page = 0; page < 3; page += 1) {
        payload = await requestJson(`/api/chats/${chatId}/shared?kind=${kind}${cursor ? `&before=${cursor}` : ''}`, { signal: controller.signal });
        if (requestToken !== sharedRequestToken || !sharedDialog.open || Number(serverState?.current_user?.id) !== userId) return;
        if (payload.messages.length || !payload.next_before || payload.next_before === cursor) break;
        cursor = payload.next_before;
      }
      let appendedItems = 0;
      payload.messages.forEach((message) => {
        if (sharedSeenMessages.has(Number(message.id))) return;
        sharedSeenMessages.add(Number(message.id));
        const items = renderSharedItems(message, kind, chatId, {compact: !['files', 'links'].includes(kind), sourceAction: true});
        appendedItems += items.length;
        sharedResults.append(...items);
      });
      // Sparse links and malformed historical provider entries can yield an
      // empty batch. Keep its cursor for the manual control, without an idle crawl.
      sharedAutoPaused = !appendedItems;
      sharedBefore = payload.next_before === before ? null : payload.next_before;
      sharedMore.dataset.append = 'true';
      sharedMore.hidden = !sharedBefore;
      sharedMore.textContent = tr('Показать ещё', 'Show more');
      sharedStatus.textContent = sharedResults.childElementCount ? '' : sharedBefore
        ? tr('В этой части истории ничего не найдено. Можно продолжить поиск.', 'Nothing found in this part of the history. You can keep looking.')
        : tr('Здесь пока ничего нет.', 'Nothing shared here yet.');
    } catch (error) {
      if (requestToken !== sharedRequestToken || !sharedDialog.open || Number(serverState?.current_user?.id) !== userId) return;
      sharedLoadFailed = true;
      sharedStatus.textContent = tr('Не удалось загрузить материалы. Попробуйте ещё раз.', 'Could not load shared items. Please try again.');
      sharedMore.dataset.append = String(append);
      sharedMore.hidden = false; sharedMore.textContent = tr('Повторить', 'Retry');
    } finally {
      window.clearTimeout(timeout);
      if (requestToken === sharedRequestToken) {
        sharedMore.disabled = false; sharedResults.removeAttribute('aria-busy'); sharedController = null;
        if (!sharedLoadFailed && !sharedAutoPaused) scheduleSharedMore();
      }
    }
  };

  let sharedLoadFailed = false;
  let sharedAutoPaused = false;
  let sharedOwnerUserId = null;
  let sharedPrefetchFrame = 0;
  const sharedSeenMessages = new Set();
  const maybeLoadSharedMore = () => {
    if (!sharedDialog.open || sharedController || sharedLoadFailed || sharedAutoPaused || !sharedBefore) return;
    const shell = sharedDialog.querySelector('.dialog-shell');
    if (!shell.clientHeight) return;
    if (shell.scrollHeight - shell.scrollTop - shell.clientHeight <= Math.max(480, shell.clientHeight * 1.5)) {
      void loadShared(true);
    }
  };
  const scheduleSharedMore = () => {
    if (sharedPrefetchFrame || !sharedDialog.open || !window.requestAnimationFrame) return;
    sharedPrefetchFrame = window.requestAnimationFrame(() => {
      sharedPrefetchFrame = 0;
      maybeLoadSharedMore();
    });
  };

  let retainedShared = null;
  let sharedScrollTop = 0;
  sharedDialog.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed') sharedScrollTop = sharedDialog.querySelector('.dialog-shell').scrollTop;
  });
  sharedDialog.querySelector('.dialog-shell').addEventListener('scroll', (event) => {
    if (sharedDialog.open) { sharedScrollTop = event.target.scrollTop; scheduleSharedMore(); }
  }, { passive: true });
  const resetSharedContext = () => {
    globalThis.TaktTextFormatting?.reset();
    globalThis.TaktMessageSelection?.reset();
    invalidatePeerProfilePages();
    // Auth success/renewal has its own epoch, including a login to the same user.
    // Do not let a delayed close relabel the previous user's cache as the new user.
    ++sharedRequestToken; sharedController?.abort(); sharedController = null;
    window.cancelAnimationFrame?.(sharedPrefetchFrame); sharedPrefetchFrame = 0;
    sharedChatId = null; sharedBefore = null; sharedKind = 'media'; sharedOwnerUserId = null;
    sharedLoadFailed = false; sharedAutoPaused = false; sharedSeenMessages.clear(); sharedScrollTop = 0;
    retainedShared = null; sharedResults.replaceChildren(); sharedResults.removeAttribute('aria-busy');
    sharedStatus.textContent = ''; sharedMore.hidden = true; sharedMore.disabled = false;
    sharedMore.dataset.append = 'false';
    if (mediaViewer.open && viewerSource?.closest('[data-shared-dialog], [data-peer-profile-dialog]')) closeMediaViewer();
    if (sharedDialog.open) sharedDialog.close();
    resetPeerProfilePreview(true);
    peerProfileDialog.classList?.add('is-immediate-close');
    if (peerProfileDialog.open) peerProfileDialog.close();
    peerProfileUser = null;
    const entry = peerProfileDialog.querySelector('[data-peer-shared-materials]');
    if (entry) { entry.hidden = true; entry.dataset.sharedChatId = ''; }
  };
  const openShared = (chatId = activeChatId) => {
    const chat = serverState?.chats.find((item) => Number(item.id) === Number(chatId));
    if (!chat || chat.trashed_at || chat.removed_at) return;
    closeFloatingMenus();
    const reuse = retainedShared?.chatId === Number(chat.id) && retainedShared?.userId === Number(serverState?.current_user?.id);
    sharedChatId = Number(chat.id); if (!reuse) sharedKind = 'media';
    app.querySelector('[data-shared-chat-name]').textContent = chat.title || '';
    sharedDialog.querySelectorAll('[data-shared-kind]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.sharedKind === sharedKind)));
    openAppDialog(sharedDialog);
    if (reuse) {
      sharedDialog.querySelector('.dialog-shell').scrollTop = retainedShared.scroll; sharedMore.disabled = false;
      sharedMore.hidden = !sharedBefore && !sharedLoadFailed;
      if (!sharedLoadFailed) sharedStatus.textContent = sharedResults.childElementCount ? '' : tr('Здесь пока ничего нет.', 'Nothing shared here yet.');
      scheduleSharedMore();
    }
    else void loadShared();
  };

  sharedDialog.addEventListener('close', () => {
    if (sharedDialog.open) return;
    // Closing while the next page prefetches must retain the already visible list.
    retainedShared = sharedChatId && sharedOwnerUserId === Number(serverState?.current_user?.id)
      && (sharedResults.childElementCount || !sharedController)
      ? { chatId: sharedChatId, userId: sharedOwnerUserId, scroll: sharedScrollTop } : null;
    ++sharedRequestToken; sharedController?.abort(); sharedController = null;
    window.cancelAnimationFrame?.(sharedPrefetchFrame); sharedPrefetchFrame = 0;
    sharedResults.removeAttribute('aria-busy'); sharedMore.disabled = false;
  });
  sharedMore.addEventListener('click', () => { void loadShared(sharedMore.dataset.append === 'true'); });
  sharedDialog.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-shared-kind]');
    if (tab && tab.dataset.sharedKind !== sharedKind) {
      sharedKind = tab.dataset.sharedKind;
      sharedDialog.querySelectorAll('[data-shared-kind]').forEach((button) => button.setAttribute('aria-pressed', String(button === tab)));
      void loadShared();
    }
    const source = event.target.closest('[data-shared-message-id]');
    if (source) {
      sourceResultsContext = { kind: 'shared', chatId: Number(source.dataset.sharedChatId), messageId: Number(source.dataset.sharedMessageId) };
      sharedDialog.close();
      void openChat(Number(source.dataset.sharedChatId), false, true, true, Number(source.dataset.sharedMessageId));
    }
    const download = event.target.closest('[data-shared-download]');
    if (download) void downloadViewerMedia({
      url: download.dataset.downloadUrl, download: download.dataset.downloadName,
      title: download.dataset.downloadName, mime: download.dataset.downloadMime, kind: 'file',
    }, download);
  });

  const searchParameters = (query) => {
    const values = Object.fromEntries(searchFilters.map((field) => [field.dataset.searchFilter, field.value.trim()]));
    if (values.from && values.to && values.from > values.to) throw new Error(tr('Начальная дата должна быть раньше конечной.', 'The start date must not be after the end date.'));
    const params = new URLSearchParams();
    for (const key of ['chat_id', 'sender', 'kind']) {
      if (values[key] && values[key] !== 'all') params.set(key, values[key]);
    }
    for (const key of ['from', 'to']) {
      if (!values[key]) continue;
      const date = new Date(`${values[key]}T00:00:00`);
      if (!Number.isFinite(date.getTime())) throw new Error(tr('Проверьте даты поиска.', 'Check the search dates.'));
      if (key === 'to') date.setDate(date.getDate() + 1);
      params.set(key === 'to' ? 'until' : 'from', date.toISOString());
    }
    if (query.trim()) params.set('q', query.trim().slice(0, 200));
    return params;
  };

  const searchExcerptParts = (result, query) => {
    const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replaceAll('ё', 'е');
    const normalizedQuery = normalize(query).trim();
    const tokens = [...new Set(normalizedQuery.match(/[\p{L}\p{N}_]+/gu) || (normalizedQuery ? [normalizedQuery] : []))];
    const attachments = result.attachments || (result.attachment ? [result.attachment] : []);
    const candidates = [
      { text: result.body || '', label: '' },
      { text: result.transcript || '', label: tr('Расшифровка', 'Transcript') },
      ...attachments.map(item => ({ text: item.name || '', label: tr('Имя файла', 'File name') })),
    ].filter(item => item.text);
    const score = item => tokens.filter(token => normalize(item.text).includes(token)).length;
    candidates.sort((a, b) => score(b) - score(a));
    const selected = candidates[0] || { text: attachmentPreviewLabel(attachments[0], attachments.length), label: '' };
    const text = selected.text;
    let fallbackIndex = 0;
    const segments = typeof Intl.Segmenter === 'function'
      ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
      : [...text].map(segment => { const item = { segment, index: fallbackIndex }; fallbackIndex += segment.length; return item; });
    let folded = '';
    const offsets = [];
    for (const { segment, index } of segments) {
      const normalized = normalize(segment);
      for (let i = 0; i < normalized.length; i += 1) offsets.push({ start: index, end: index + segment.length });
      folded += normalized;
    }
    const ranges = [];
    for (const token of tokens) {
      let index = folded.indexOf(token);
      while (index >= 0) {
        ranges.push([offsets[index].start, offsets[index + token.length - 1].end]);
        index = folded.indexOf(token, index + token.length);
      }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const first = ranges[0]?.[0] || 0;
    const desiredStart = Math.max(0, first - 55);
    const start = segments.find(item => item.index >= desiredStart)?.index || 0;
    const desiredEnd = Math.max(start + 220, ranges[0]?.[1] || 0);
    const end = segments.find(item => item.index >= desiredEnd)?.index ?? text.length;
    const parts = [];
    if (start) parts.push({ text: '…', match: false });
    let cursor = start;
    for (const [from, until] of ranges) {
      if (until <= cursor || from >= end) continue;
      const left = Math.max(cursor, from), right = Math.min(end, until);
      if (left > cursor) parts.push({ text: text.slice(cursor, left), match: false });
      parts.push({ text: text.slice(left, right), match: true }); cursor = right;
    }
    if (cursor < end) parts.push({ text: text.slice(cursor, end), match: false });
    if (end < text.length) parts.push({ text: '…', match: false });
    return { label: selected.label, parts };
  };

  const renderSearch = async (query, append = false) => {
    const requestToken = ++searchRequestToken;
    searchController?.abort();
    const controller = new AbortController(); searchController = controller;
    searchMore.hidden = true; searchMore.disabled = true;
    if (!append) { searchResults.replaceChildren(); searchCursor = null; }
    try {
      const params = searchParameters(query);
      if (params.toString() !== searchSpecKey) append = false;
      searchSpecKey = params.toString();
      if (!append) { searchResults.replaceChildren(); searchCursor = null; }
      if (!params.size) {
        searchStatus.textContent = tr('Введите текст или выберите тип сообщения.', 'Enter text or choose a message type.'); return;
      }
      searchResults.classList.add('is-loading');
      searchStatus.textContent = tr('Ищем в истории…', 'Searching history…');
      // Older servers and non-text filters can return empty scan windows.
      // Continue until a match or the actual end; abort on close/filter change.
      while (true) {
        if (searchCursor) params.set('before', searchCursor); else params.delete('before');
        const data = await waitForClientOperation(requestJson(`/api/search?${params}`, { signal: controller.signal }), 12000, () => controller.abort());
        if (requestToken !== searchRequestToken || !searchDialog.open) return;
        data.results.forEach((result) => {
          const card = make('button', 'search-source');
          card.type = 'button'; card.dataset.searchMessageId = result.id; card.dataset.searchChatId = result.chat_id;
          const avatar = makeAvatar('avatar avatar-blue', result.avatar, result.sender);
          const copy = make('div', 'search-source-copy');
          const attachments = result.attachments || (result.attachment ? [result.attachment] : []);
          const preview = compactMediaPreview(result, 'search-media-preview');
          const excerpt = searchExcerptParts(result, query);
          const excerptNode = make('span', 'search-source-excerpt');
          if (excerpt.label) excerptNode.append(make('small', 'search-excerpt-label', `${excerpt.label}: `));
          excerpt.parts.forEach(part => excerptNode.append(make(part.match ? 'mark' : 'span', '', part.text)));
          const heading = make('span', 'search-source-heading');
          heading.append(make('strong', '', result.sender), make('span', 'search-source-chat', result.chat_title));
          copy.append(heading, excerptNode);
          card.append(avatar); if (preview) { card.classList.add('has-preview'); card.append(preview); }
          card.append(copy, make('time', '', new Date(result.created_at).toLocaleDateString(currentLocale === 'en' ? 'en-GB' : 'ru-RU')));
          searchResults.append(card);
        });
        const nextCursor = data.next_before == null ? null : Number(data.next_before);
        if (nextCursor !== null && (!Number.isSafeInteger(nextCursor) || nextCursor <= 0 || (searchCursor && nextCursor >= Number(searchCursor)))) {
          throw new Error(tr('Поиск не продвинулся. Попробуйте ещё раз.', 'Search made no progress. Please retry.'));
        }
        searchCursor = nextCursor;
        if (data.results.length || !searchCursor) break;
      }
      searchMore.dataset.append = 'true'; searchMore.hidden = !searchCursor;
      searchMore.textContent = searchResults.childElementCount ? tr('Показать ещё', 'Show more') : tr('Продолжить поиск', 'Keep searching');
      searchStatus.textContent = searchResults.childElementCount ? tr('Сначала новые сообщения.', 'Newest messages first.')
        : searchCursor ? tr('В этой части истории совпадений нет. Можно продолжить поиск.', 'No matches in this part of history. You can keep searching.')
          : tr('По заданным условиям ничего не найдено.', 'No messages match these filters.');
    } catch (error) {
      if (requestToken !== searchRequestToken || !searchDialog.open) return;
      searchStatus.textContent = error.message || tr('Поиск недоступен. Попробуйте ещё раз.', 'Search is unavailable. Please retry.');
      searchMore.hidden = false; searchMore.textContent = tr('Повторить', 'Retry');
      searchMore.dataset.append = String(append || Boolean(searchCursor));
    } finally {
      if (requestToken === searchRequestToken) {
        searchResults.classList.remove('is-loading'); searchMore.disabled = false; searchController = null;
      }
    }
  };

  const scheduleSearch = () => {
    ++searchRequestToken; searchController?.abort();
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { searchTimer = 0; void renderSearch(globalSearch.value); }, 220);
  };
  searchFilters.forEach((field) => field.addEventListener(field.tagName === 'SELECT' ? 'change' : 'input', () => { syncSearchControls(); scheduleSearch(); }));
  searchDialog.querySelectorAll('[data-search-scope]').forEach(button => button.addEventListener('click', () => {
    const chat = searchFilters.find(field => field.dataset.searchFilter === 'chat_id');
    chat.value = button.dataset.searchScope === 'current' && activeChatId ? String(activeChatId) : '';
    syncSearchControls(); void renderSearch(globalSearch.value);
  }));
  searchMore.addEventListener('click', () => void renderSearch(globalSearch.value, searchMore.dataset.append === 'true'));
  searchDialog.addEventListener('close', () => {
    if (searchDialog.open) return;
    retainedSearch = !searchController && !searchTimer ? { key: searchContextKey(), scroll: searchScrollTop } : null;
    ++searchRequestToken; searchController?.abort(); window.clearTimeout(searchTimer); searchTimer = 0;
  });
  searchDialog.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches('input')) { event.preventDefault(); window.clearTimeout(searchTimer); searchTimer = 0; void renderSearch(globalSearch.value); }
  });
  app.querySelector('[data-search-reset]').addEventListener('click', () => {
    searchFilters.forEach((field) => { field.value = field.dataset.searchFilter === 'kind' ? 'all' : ''; });
    syncSearchControls();
    void renderSearch(globalSearch.value);
  });
  searchResults.addEventListener('click', (event) => {
    const source = event.target.closest('[data-search-message-id]');
    if (!source) return;
    sourceResultsContext = { kind: 'search', chatId: Number(source.dataset.searchChatId), messageId: Number(source.dataset.searchMessageId) };
    searchDialog.close();
    void openChat(Number(source.dataset.searchChatId), false, true, true, Number(source.dataset.searchMessageId));
  });

  const renderPeople = async () => {
    const requestToken = ++peopleRequestToken;
    const query = peopleInput.value.split(',').at(-1).trim().replace(/^@/, '');
    if (!query) {
      peopleResults.classList.remove('is-loading');
      peopleResults.innerHTML = `<p>${tr('Введите имя — Такт покажет зарегистрированных пользователей.', 'Enter a name to find registered Takt users.')}</p>`; return;
    }
    peopleResults.classList.add('is-loading');
    try {
      const data = await requestJson(`/api/users?q=${encodeURIComponent(query)}`);
      if (requestToken !== peopleRequestToken) return;
      peopleResults.replaceChildren();
      if (!data.users.length) { peopleResults.append(make('p', '', tr('Никого не нашли. Проверьте логин.', 'No one was found. Check the username.'))); return; }
      data.users.forEach((user) => {
        const button = make('button', 'person-result');
        button.type = 'button'; button.dataset.personUsername = user.username;
        button.append(makeAvatar('avatar avatar-blue', user.avatar, user.display_name));
        const copy = make('span'); copy.append(make('strong', '', user.display_name), make('small', '', `@${user.username}`));
        button.append(copy); peopleResults.append(button);
      });
      animateCollection(peopleResults);
    } catch (error) {
      if (requestToken === peopleRequestToken) showToast(error.message);
    } finally {
      if (requestToken === peopleRequestToken) peopleResults.classList.remove('is-loading');
    }
  };

  const addPerson = (username) => {
    const current = peopleInput.value.split(',').slice(0, -1).map((value) => value.trim()).filter(Boolean);
    const kind = newChatForm.elements.kind.value;
    const values = kind === 'direct' ? [`@${username}`] : [...new Set([...current, `@${username}`])];
    peopleInput.value = `${values.join(', ')}${kind === 'group' ? ', ' : ''}`;
    peopleResults.innerHTML = `<p>${tr('Участник добавлен. Можно создать чат.', 'Member added. You can create the chat.')}</p>`;
    peopleInput.focus();
  };

  const positionPopover = (popover, anchor) => {
    const rect = anchor.getBoundingClientRect();
    showPopover(popover);
    const menuRect = popover.getBoundingClientRect();
    const width = menuRect.width || 210;
    const height = Math.min(menuRect.height || 280, window.innerHeight - 16);
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const below = rect.bottom + 6;
    const above = rect.top - height - 6;
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, above);
    popover.style.left = `${left}px`; popover.style.top = `${top}px`;
  };

  const positionChatCardMenu = (x, y, alignRight = false) => {
    showPopover(chatCardMenu);
    const { width, height } = chatCardMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, alignRight ? x - width : x));
    const top = Math.max(8, Math.min(window.innerHeight - height - 8, y));
    chatCardMenu.style.left = `${left}px`; chatCardMenu.style.top = `${top}px`;
    chatCardMenu.querySelector('button')?.focus({ preventScroll: true });
  };

  const openChatCardMenu = (target, coordinates = null) => {
    const chatId = Number(target?.dataset.chatId || target?.closest?.('[data-chat-id]')?.dataset.chatId);
    if (!chatId) return;
    app.querySelectorAll('.view-card-menu-button[aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    menuChatId = chatId;
    const chat = serverState?.chats.find((item) => Number(item.id) === chatId);
    if (chat?.saved) return;
    const profileAction = chatCardMenu.querySelector('[data-card-profile-action]');
    if (profileAction) profileAction.hidden = chat?.kind !== 'direct' || !chat.peer_user_id;
    const trigger = target?.matches?.('.view-card-menu-button') ? target : null;
    trigger?.setAttribute('aria-expanded', 'true');
    if (coordinates) positionChatCardMenu(coordinates.x, coordinates.y);
    else {
      const rect = target.getBoundingClientRect();
      positionChatCardMenu(rect.right, rect.bottom + 5, true);
    }
  };

  const closeChatCardMenu = () => {
    hidePopover(chatCardMenu);
    app.querySelectorAll('.view-card-menu-button[aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  };

  const selectedReplyFragment = (message) => {
    if (!message?.id || message.deleted || message.pending || message.failed) return null;
    const selection = window.getSelection?.();
    const body = messageArea.querySelector(`.message-row[data-message-id="${message?.id}"] .message-body`);
    if (!body || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null;
    if ([...body.querySelectorAll('.text-format-spoiler[aria-expanded="false"]')].some(node => range.intersectsNode(node))) return null;
    const fragment = range.cloneContents();
    fragment.querySelectorAll('img.hots-emoji').forEach(image => image.replaceWith(document.createTextNode(image.alt || '')));
    const text = fragment.textContent || '';
    const formatting = globalThis.TaktTextFormatting;
    const source = formatting ? formatting.plain(formatting.parse(message.body || '')) : String(message.body || '');
    if (!text.trim() || !source.includes(text)) return null;
    const quote = text.replace(/(?:https?:\/\/|mailto:)[^\s<>]+|:hots_[a-z]+_[a-z]+:|[\\[\]*_~|`>]/g, value => value.length === 1 ? '\\' + value : value);
    return {quote, body: message.body, messageId: String(message.id), chatId: Number(activeChatId), userId: Number(serverState?.current_user?.id)};
  };
  let menuReplySelection = null;
  let nativeReplySelection = null;
  window.TaktMessageSelection = {
    nativeSelectionAvailable() {
      const range = window.getSelection?.();
      const element = range?.anchorNode?.nodeType === 1 ? range.anchorNode : range?.anchorNode?.parentElement;
      const message = messagesById.get(String(element?.closest('.message-row')?.dataset.messageId));
      const chat = serverState?.chats?.find(item => Number(item.id) === Number(activeChatId));
      nativeReplySelection = !messageInput.disabled && !chat?.read_only && !chat?.feed_key && !message?.pending && !message?.deleted
        ? selectedReplyFragment(message) : null;
      return Boolean(nativeReplySelection);
    },
    applyNativeReply() {
      const previous = nativeReplySelection; nativeReplySelection = null;
      const message = messagesById.get(previous?.messageId);
      if (!previous || previous.body !== message?.body || previous.userId !== Number(serverState?.current_user?.id)
        || previous.chatId !== Number(activeChatId) || messageInput.disabled) return false;
      const selected = selectedReplyFragment(message);
      if (!selected || selected.messageId !== previous.messageId) return false;
      showReplyTarget({...message, quote: selected.quote}); scheduleDraftSave(); return true;
    },
    reset() { nativeReplySelection = null; },
  };
  document.addEventListener('selectionchange', () => {
    const range = window.getSelection?.();
    const element = range?.anchorNode?.nodeType === 1 ? range.anchorNode : range?.anchorNode?.parentElement;
    const row = range && !range.isCollapsed ? element?.closest('.message-body')?.closest('.message-row') : null;
    messageArea.querySelectorAll('.is-text-selected').forEach(item => {if (item !== row) item.classList.remove('is-text-selected');});
    row?.classList.add('is-text-selected');
  });
  app.addEventListener('pointerdown', event => {
    const trigger = event.target.closest?.('[data-action="message-menu"]');
    const row = trigger?.closest('.message-row');
    if (row && hasSelectedTextWithin(row)) event.preventDefault();
  }, true);

  const openMessageMenu = (target, coordinates = null) => {
    const row = target.closest('.message-row');
    const message = messagesById.get(String(row?.dataset.messageId));
    if (!message || message.deleted) return;
    messageArea.querySelectorAll('.message-row.has-open-menu').forEach((item) => item.classList.remove('has-open-menu'));
    row.classList.add('has-open-menu');
    menuMessage = message;
    menuReplySelection = selectedReplyFragment(message);
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    const readOnly = Boolean(chat?.read_only || chat?.feed_key);
    const replyAction = messageMenu.querySelector('[data-action="menu-reply"]');
    if (replyAction) replyAction.hidden = readOnly;
    messageMenu.querySelector('[data-edit-own-message]').hidden = !isEditableOwnMessage(message);
    messageMenu.querySelector('[data-delete-own-message]').hidden = !message.mine;
    messageMenu.querySelector('[data-report-message]').hidden = message.mine || message.kind === 'system' || Boolean(message.reported);
    const pinAction = messageMenu.querySelector('[data-menu-pin-label]');
    if (pinAction) pinAction.hidden = readOnly;
    const isPinned = pinnedMessageIds.has(String(message.id));
    pinAction.textContent = isPinned ? tr('Открепить', 'Unpin') : tr('Закрепить', 'Pin');
    pinAction.setAttribute('aria-label', pinAction.textContent);
    const mediaAction = messageMenu.querySelector('[data-media-message]');
    mediaAction.hidden = !message.media?.provider_id;
    if (message.media?.provider_id) {
      const active = favoriteMedia.has(mediaFavoriteKey(message.media));
      mediaAction.querySelector('[data-menu-favorite-label]').textContent = active ? tr('Убрать из избранного', 'Remove from favorites') : tr('В избранное', 'Add to favorites');
    }
    if (mobileLayoutPreference.matches) {
      clearMobileMessageSelection();
      dismissMobileKeyboard();
      messageMenu.style.removeProperty('left');
      messageMenu.style.removeProperty('top');
      showPopover(messageMenu);
    } else if (coordinates) {
      showPopover(messageMenu);
      const menuRect = messageMenu.getBoundingClientRect();
      const width = menuRect.width || 210;
      const height = Math.min(menuRect.height || 280, window.innerHeight - 16);
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, coordinates.x));
      const top = coordinates.y + height <= window.innerHeight - 8
        ? coordinates.y
        : Math.max(8, coordinates.y - height);
      messageMenu.style.left = `${left}px`; messageMenu.style.top = `${top}px`;
    } else positionPopover(messageMenu, target);
  };

  const closeMessageMenu = () => {
    hidePopover(messageMenu);
    messageArea.querySelectorAll('.message-row.has-open-menu').forEach((item) => item.classList.remove('has-open-menu'));
  };

  const closeFloatingMenus = () => {
    closeMessageMenu(); hidePopover(headerMenu); closeChatCardMenu();
  };

  const toggleReaction = async (messageId, emoji) => {
    const current = messagesById.get(String(messageId));
    if (!current) return;
    const active = !current.reactions?.some(reaction => reaction.emoji === emoji && reaction.mine);
    const optimistic = withReactionState(current, emoji, active, serverState?.current_user);
    messagesById.set(String(messageId), optimistic);
    const chatKind = serverState?.chats.find((chat) => chat.id === activeChatId)?.kind || 'direct';
    const row = messageArea.querySelector(`[data-message-id="${messageId}"]`);
    syncMessageRowState(row, optimistic, chatKind);
    playMotion(row?.querySelector('.message-reactions') || row?.querySelector('.message-bubble'), [
      { transform: 'scale(.985)' }, { transform: 'scale(1.012)' }, { transform: 'scale(1)' },
    ], { duration: 170 });
    await enqueueOutboxOperation({
      key: `reaction-${messageId}-${emoji}`, chatId: activeChatId, method: 'PUT',
      url: `/api/messages/${messageId}/reactions`, payload: { emoji, active }, operation: 'reaction',
    }).catch(error => {
      // A failed local write must not leave an unsendable optimistic reaction.
      // A newer tap owns its own state and must never be reverted by this one.
      if (messagesById.get(String(messageId)) === optimistic) {
        const restored = applyOutboxOperations(current, Number(current.chat_id || activeChatId));
        messagesById.set(String(messageId), restored);
        syncMessageRowState(row, restored, chatKind);
      }
      showToast(error.message);
    });
  };

  let pendingMobileMessageTap = null;
  let pressedMobileMessage = null;
  const clearMobileMessagePress = () => {
    pressedMobileMessage?.classList.remove('is-tap-pressed');
    pressedMobileMessage = null;
  };
  const pressMobileMessage = (row) => {
    clearMobileMessagePress();
    pressedMobileMessage = row;
    row?.classList.add('is-tap-pressed');
  };
  const cancelPendingMobileMessageTap = () => {
    if (pendingMobileMessageTap) window.clearTimeout(pendingMobileMessageTap.timer);
    pendingMobileMessageTap = null;
    clearMobileMessagePress();
  };
  messageArea.addEventListener('scroll', cancelPendingMobileMessageTap, { passive: true });
  document.addEventListener('pointerup', clearMobileMessagePress, { passive: true });
  window.addEventListener('blur', cancelPendingMobileMessageTap);
  window.addEventListener('pagehide', cancelPendingMobileMessageTap);
  app.addEventListener('change', (event) => {
    const choice = event.target.closest('[data-feed-show-in-chats]');
    if (!choice) return;
    if (!setFeedShownInChats(choice.dataset.feedShowInChats, choice.checked)) {
      showToast(tr('Выбор сохранится только до закрытия приложения.', 'This choice will last until the app closes.'));
    }
  });

  app.addEventListener('click', (event) => {
    if (!pendingMobileMessageTap) return;
    const sameRow = event.target.closest?.('.message-bubble-stack')?.closest('.message-row[data-message-id]') === pendingMobileMessageTap.row;
    const control = event.target.closest?.('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]');
    if (!sameRow || control) cancelPendingMobileMessageTap();
  }, true);

  messageArea.addEventListener('dblclick', (event) => {
    if (mobileLayoutPreference.matches || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    const row = target.closest?.('.message-row[data-message-id]');
    if (!row || !messageArea.contains(row) || row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing')) return;
    if (!target.closest('.message-bubble') || target.closest('a, button, input, textarea, select, video, audio, img, figure, [contenteditable="true"], [role="button"], [data-open-media], [data-inline-message-editor]')) return;
    // Do not prevent the browser's word selection; links and media retain
    // their own click and double-click behavior.
    const messageId = Number(row.dataset.messageId);
    const message = messagesById.get(String(messageId));
    if (!messageId || !message || message.deleted || message.pending || message.failed || message.kind === 'system') return;
    if (message.reactions?.some((reaction) => reaction.emoji === '❤️' && reaction.mine)) return;
    void toggleReaction(messageId, '❤️');
  });

  const resizeInlineMessageEditor = (input) => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(220, Math.max(54, input.scrollHeight))}px`;
    input.style.overflowY = input.scrollHeight > 220 ? 'auto' : 'hidden';
  };

  // Small text-only journals are separate from the evictable conversation DOM
  // and ordinary composer drafts. Save synchronously before a mobile process
  // can be suspended; never copy another account's record into the editor.
  const inlineMessageDrafts = new Map();
  const inlineMessageDraftUsers = new Set();
  const inlineMessageDraftKey = (userId, chatId, messageId) => `takt.message-edit.${userId}:${chatId}:${messageId}`;
  const readInlineMessageDraft = (chatId, messageId = null) => {
    const userId = Number(serverState?.current_user?.id);
    if (!userId || !Number(chatId)) return null;
    if (!inlineMessageDraftUsers.has(userId)) {
      inlineMessageDraftUsers.add(userId);
      try {
        const prefix = `takt.message-edit.${userId}:`;
        for (let index = 0; index < localStorage.length; index++) {
          const key = localStorage.key(index);
          if (!key?.startsWith(prefix)) continue;
          try {
            const draft = JSON.parse(localStorage.getItem(key));
            if (draft?.userId !== userId || !Number.isSafeInteger(draft.chatId) || draft.chatId <= 0
              || !Number.isSafeInteger(draft.messageId) || draft.messageId <= 0 || typeof draft.body !== 'string'
              || typeof draft.originalBody !== 'string' || draft.body.length > 100000
              || key !== inlineMessageDraftKey(userId, draft.chatId, draft.messageId)) continue;
            inlineMessageDrafts.set(key, draft);
          } catch { /* A malformed record must not prevent opening other chats. */ }
        }
      } catch { /* The in-memory copy still survives conversation eviction. */ }
    }
    return [...inlineMessageDrafts.values()].filter(draft => draft.userId === userId && draft.chatId === Number(chatId)
      && (!messageId || draft.messageId === Number(messageId))).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
  };
  const writeInlineMessageDraft = (draft) => {
    if (!draft || draft.userId !== Number(serverState?.current_user?.id)) return;
    const key = inlineMessageDraftKey(draft.userId, draft.chatId, draft.messageId);
    inlineMessageDrafts.set(key, draft);
    try { localStorage.setItem(key, JSON.stringify(draft)); }
    catch {
      if (!writeInlineMessageDraft.warned) showToast(tr('Правка сохранена до закрытия приложения: хранилище недоступно.', 'This edit is saved until the app closes: storage is unavailable.'));
      writeInlineMessageDraft.warned = true;
    }
  };
  const captureInlineMessageDraft = (form) => {
    if (!form?.isConnected || form.dataset.editClosed === 'true' || form.dataset.saving === 'true'
      || Number(form.dataset.editOwner) !== Number(serverState?.current_user?.id)) return null;
    const input = form.querySelector('.inline-message-edit-input');
    if (!input) return null;
    const previous = readInlineMessageDraft(Number(form.dataset.chatId), Number(form.dataset.messageId));
    const draft = { ...previous, userId: Number(form.dataset.editOwner), chatId: Number(form.dataset.chatId),
      messageId: Number(form.dataset.messageId), originalBody: form.dataset.originalBody || '', body: input.value,
      selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, selectionDirection: input.selectionDirection,
      updatedAt: Date.now() };
    if (previous && ['originalBody', 'body', 'selectionStart', 'selectionEnd', 'selectionDirection'].every(key => previous[key] === draft[key])) return previous;
    writeInlineMessageDraft(draft);
    return draft;
  };
  const removeInlineMessageDraft = (draft) => {
    if (!draft || draft.userId !== Number(serverState?.current_user?.id)) return;
    const key = inlineMessageDraftKey(draft.userId, draft.chatId, draft.messageId);
    inlineMessageDrafts.delete(key);
    try { localStorage.removeItem(key); } catch {}
  };
  const markInlineMessageDraftDeleted = (chatId, messageId) => {
    const draft = readInlineMessageDraft(chatId, messageId);
    if (draft) writeInlineMessageDraft({ ...draft, deleted: true });
  };
  const restoreInlineMessageDraft = (chatId, { focus = false } = {}) => {
    if (Number(activeChatId) !== Number(chatId)) return;
    const draft = readInlineMessageDraft(chatId);
    if (!draft) { messageArea.querySelector('.inline-edit-recovery')?.remove(); return; }
    const form = messageArea.querySelector('[data-inline-message-editor]');
    if (form?.dataset.messageId === String(draft.messageId)) {
      syncInlineMessageEditConflict(form);
      return;
    }
    messageArea.querySelector('.inline-edit-recovery')?.remove();
    const message = messagesById.get(String(draft.messageId));
    if (message && isEditableOwnMessage(message) && !draft.deleted) startInlineMessageEdit(message, { draft, focus });
    else {
      cancelInlineMessageEdit({ discard: false });
      const recovery = make('div', 'inline-edit-recovery');
      recovery.setAttribute('role', 'region');
      recovery.setAttribute('aria-label', tr('Сохранённая правка', 'Saved edit'));
      recovery.append(make('strong', '', tr('Сохранённая правка', 'Saved edit')), make('div', 'message-body'));
      messageArea.append(recovery);
      startInlineMessageEdit({ id: draft.messageId, chat_id: draft.chatId, body: draft.originalBody }, { draft, focus: false, recovery });
    }
  };
  const syncInlineMessageEditConflict = (form) => {
    const current = messagesById.get(form.dataset.messageId);
    const draft = readInlineMessageDraft(Number(form.dataset.chatId), Number(form.dataset.messageId));
    const unavailable = draft?.deleted || !isEditableOwnMessage(current);
    const conflict = unavailable || current.body !== form.dataset.originalBody;
    form.dataset.conflict = conflict ? 'true' : 'false';
    const notice = form.querySelector('[data-inline-message-conflict]');
    notice.hidden = !conflict;
    notice.querySelector('span').textContent = unavailable
      ? tr('Исходное сообщение недоступно. Ваша правка сохранена — её можно скопировать.', 'The original message is unavailable. Your edit is saved and can be copied.')
      : tr('Сообщение изменено на другом устройстве. Ваша правка сохранена.', 'This message changed on another device. Your edit is saved.');
    notice.querySelector('[data-inline-accept-latest]').hidden = unavailable;
    const latest = notice.querySelector('[data-inline-latest-text]');
    latest.hidden = unavailable;
    latest.textContent = unavailable ? '' : current.body;
    form.querySelector('button[type="submit"]').disabled = Boolean(conflict);
  };

  const cancelInlineMessageEdit = ({ restoreFocus = false, discard = true } = {}) => {
    const editor = messageArea.querySelector('[data-inline-message-editor]');
    if (!editor) { editingMessageId = null; return; }
    const draft = captureInlineMessageDraft(editor);
    // Removing a focused textarea can synchronously blur it while still connected.
    // Retire the form before deletion so that blur/select cannot recreate the draft.
    editor.dataset.editClosed = 'true';
    if (discard) removeInlineMessageDraft(draft);
    const row = editor.closest('.message-row');
    const message = messagesById.get(String(editor.dataset.messageId));
    editor.replaceWith(messageBodyElement(message?.body ?? editor.dataset.originalBody ?? ''));
    row?.classList.remove('is-editing');
    messageArea.querySelector('.inline-edit-recovery')?.remove();
    editingMessageId = null;
    if (restoreFocus && !mobileLayoutPreference.matches) {
      row?.querySelector('[data-action="message-menu"]')?.focus({ preventScroll: true });
    }
  };

  const saveInlineMessageEdit = (form) => {
    if (!form || form.dataset.saving === 'true') return;
    if (Number(form.dataset.editOwner) !== Number(serverState?.current_user?.id)) return;
    syncInlineMessageEditConflict(form);
    if (form.dataset.conflict === 'true') return;
    const input = form.querySelector('.inline-message-edit-input');
    const errorBox = form.querySelector('[data-inline-message-error]');
    const body = input.value.trim();
    if (!body || messageTextLength(body) > messageTextLimit) {
      errorBox.textContent = tr('Текст должен содержать от 1 до 12000 символов', 'Text must contain 1 to 12000 characters');
      errorBox.hidden = false;
      input.focus();
      return;
    }
    const messageId = Number(form.dataset.messageId);
    const current = messagesById.get(String(messageId));
    if (!current) { cancelInlineMessageEdit(); return; }
    if (body === current.body) { cancelInlineMessageEdit({ restoreFocus: true }); return; }
    const draft = captureInlineMessageDraft(form);
    removeInlineMessageDraft(draft);
    form.dataset.saving = 'true';
    form.setAttribute('aria-busy', 'true');
    form.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    const chatId = Number(current.chat_id || activeChatId);
    const row = form.closest('.message-row');
    const showIdentity = row?.dataset.messageGroupStart !== 'false';
    const optimistic = { ...current, body, edited_at: new Date().toISOString() };
    messagesById.set(String(messageId), optimistic);
    editingMessageId = null;
    if (row) row.replaceWith(messageRow(optimistic, serverState?.chats.find((chat) => chat.id === chatId)?.kind || 'direct', showIdentity));
    void enqueueOutboxOperation({
      key: `edit-${messageId}`, chatId, method: 'PATCH', url: `/api/messages/${messageId}`,
      payload: { body }, operation: 'edit',
    }).catch((error) => {
      writeInlineMessageDraft(draft);
      restoreInlineMessageDraft(chatId);
      showToast(error.message);
    });
  };

  const isEditableOwnMessage = (message) => Boolean(
    message?.mine && !message.pending && !message.failed && !message.deleted
      && message.kind !== 'system' && message.kind !== 'voice' && !Boolean(message.media)
      && String(message.body || '').trim(),
  );

  const startInlineMessageEdit = (message, { draft = null, focus = true, recovery = null } = {}) => {
    if (!isEditableOwnMessage(message) && !recovery) return false;
    const messageId = Number(message.id);
    const row = recovery || messageArea.querySelector(`[data-message-id="${messageId}"]`);
    const bodyElement = row?.querySelector('.message-body');
    if (!row || !bodyElement) return false;
    if (focus) closeFloatingMenus();
    if (!recovery) cancelInlineMessageEdit({ discard: false });
    draft ||= readInlineMessageDraft(Number(message.chat_id || activeChatId), messageId);
    const form = make('form', 'inline-message-editor');
    form.dataset.inlineMessageEditor = '';
    form.dataset.messageId = String(messageId);
    form.dataset.originalBody = draft?.originalBody ?? message.body ?? '';
    form.dataset.chatId = String(message.chat_id || activeChatId);
    form.dataset.editOwner = String(serverState?.current_user?.id || '');
    form.setAttribute('aria-label', tr('Изменить текст', 'Edit text'));
    let input = make('textarea', 'inline-message-edit-input');
    input.value = draft?.body ?? message.body ?? '';
    input.rows = 2;
    input.setAttribute('aria-label', tr('Текст', 'Text'));
    const error = make('small', 'inline-message-edit-error');
    error.dataset.inlineMessageError = '';
    error.hidden = true;
    const conflict = make('div', 'inline-message-edit-conflict');
    conflict.dataset.inlineMessageConflict = ''; conflict.hidden = true; conflict.setAttribute('role', 'status');
    const latest = make('blockquote', ''); latest.dataset.inlineLatestText = '';
    const accept = make('button', '', tr('Заменить моей правкой', 'Replace with my edit'));
    accept.type = 'button'; accept.dataset.inlineAcceptLatest = '';
    accept.addEventListener('click', () => {
      const current = messagesById.get(String(messageId));
      if (!isEditableOwnMessage(current) || Number(form.dataset.editOwner) !== Number(serverState?.current_user?.id)) return;
      form.dataset.originalBody = current.body;
      captureInlineMessageDraft(form); syncInlineMessageEditConflict(form);
    });
    const copy = make('button', '', tr('Скопировать правку', 'Copy my edit')); copy.type = 'button';
    copy.addEventListener('click', () => void Promise.resolve().then(() => navigator.clipboard.writeText(input.isRich ? input.plainValue : input.value))
      .then(() => showToast(tr('Правка скопирована', 'Edit copied'))).catch(() => { input.focus(); input.select(); }));
    conflict.append(make('span'), latest, accept, copy);
    const footer = make('div', 'inline-message-edit-footer');
    footer.append(make('span', 'inline-message-edit-hint', mobileLayoutPreference.matches
      ? tr('Сохраните кнопкой справа', 'Use the button on the right to save')
      : tr('Enter — сохранить · Shift+Enter — новая строка', 'Enter to save · Shift+Enter for a new line')));
    const actions = make('span', 'inline-message-edit-actions');
    const cancel = make('button', 'inline-message-edit-cancel');
    cancel.type = 'button'; cancel.dataset.action = 'inline-edit-cancel'; cancel.innerHTML = iconMarkup('close');
    cancel.setAttribute('aria-label', tr('Отменить редактирование', 'Cancel editing'));
    cancel.title = tr('Отмена', 'Cancel');
    const save = make('button', 'inline-message-edit-save');
    save.type = 'submit'; save.innerHTML = iconMarkup('check');
    save.setAttribute('aria-label', tr('Сохранить изменения', 'Save changes'));
    save.title = tr('Сохранить', 'Save');
    actions.append(cancel, save); footer.append(actions);
    form.append(input, error, conflict, footer);
    input = window.TaktRichEditor?.upgrade(input) || input;
    globalThis.TaktTextFormatting?.bind(input, {notify: showToast, owner: () => `${Number(serverState?.current_user?.id)}:${Number(activeChatId)}:edit:${messageId}`});
    form.addEventListener('submit', (event) => { event.preventDefault(); saveInlineMessageEdit(form); });
    let inlineIsComposing = false;
    let inlineCompositionEndedAt = 0;
    input.addEventListener('compositionstart', () => { inlineIsComposing = true; });
    input.addEventListener('compositionend', () => { inlineIsComposing = false; inlineCompositionEndedAt = Date.now(); });
    input.addEventListener('input', () => {
      captureInlineMessageDraft(form);
      const count = messageTextLength(input.value);
      error.textContent = count > messageTextLimit ? tr('Сообщение длиннее 12000 символов', 'The message is longer than 12000 characters') : '';
      error.hidden = count <= messageTextLimit;
      resizeInlineMessageEditor(input);
    });
    input.addEventListener('select', () => captureInlineMessageDraft(form));
    input.addEventListener('blur', () => captureInlineMessageDraft(form));
    input.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      const compositionJustEnded = Date.now() - inlineCompositionEndedAt < 80;
      if (inlineIsComposing || event.isComposing || event.keyCode === 229 || compositionJustEnded) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); cancelInlineMessageEdit({ restoreFocus: true }); return; }
      if (event.key === 'Enter' && !event.shiftKey && !mobileLayoutPreference.matches) {
        event.preventDefault(); event.stopImmediatePropagation(); form.requestSubmit();
      }
    }, true);
    bodyElement.replaceWith(form);
    row.classList.add('is-editing');
    editingMessageId = messageId;
    if (draft) input.setSelectionRange(draft.selectionStart ?? input.value.length, draft.selectionEnd ?? input.value.length, draft.selectionDirection || 'none');
    captureInlineMessageDraft(form);
    syncInlineMessageEditConflict(form);
    window.requestAnimationFrame(() => {
      if (!input.isConnected || editingMessageId !== messageId) return;
      resizeInlineMessageEditor(input);
      if (!focus) return;
      releaseConversationEnd();
      // Do not move the caret after a fast tap, paste or accessibility action
      // has already focused and changed the editor in this same frame.
      if (document.activeElement !== input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(draft?.selectionStart ?? input.value.length, draft?.selectionEnd ?? input.value.length, draft?.selectionDirection || 'none');
      }
      row.scrollIntoView({ block: 'nearest' });
    });
    return true;
  };

  const latestEditableOwnMessage = () => [...messageArea.querySelectorAll('.message-row[data-message-id]')].reverse()
    .map((row) => messagesById.get(String(row.dataset.messageId)))
    .find(isEditableOwnMessage) || null;

  const openEditMessage = () => startInlineMessageEdit(menuMessage);

  const updatePinnedMessage = async (message, pinned) => {
    const messageId = Number(message?.id);
    const chatId = Number(message?.chat_id || activeChatId);
    if (!messageId || !chatId || message?.deleted) return;
    const mutation = { url: `/api/messages/${messageId}/pin`, method: pinned ? 'PUT' : 'DELETE' };
    closeFloatingMenus();
    try {
      const payload = await requestJson(mutation.url, { method: mutation.method });
      const cached = conversationCache.get(chatId);
      if (cached) rememberConversation({ ...cached, pinned_messages: payload.pinned_messages || [] }, { persist: false });
      if (Number(activeChatId) === chatId) syncPinnedMessages(payload.pinned_messages || []);
      showToast(pinned ? tr('Сообщение закреплено', 'Message pinned') : tr('Сообщение откреплено', 'Message unpinned'));
    } catch (error) { showToast(error.message); }
  };

  const deleteSelectedMessage = async () => {
    const selectedMessage = menuMessage;
    if (!selectedMessage?.mine) return;
    const id = Number(selectedMessage.id); const chatId = Number(activeChatId);
    closeFloatingMenus();
    const confirmed = await requestAppConfirmation({
      title: tr('Удалить сообщение?', 'Delete message?'),
      message: tr('Сообщение исчезнет у всех участников. Это действие нельзя отменить.', 'The message will disappear for everyone. This action cannot be undone.'),
      acceptLabel: tr('Удалить', 'Delete'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger',
    });
    if (!confirmed || Number(activeChatId) !== chatId) return;
    const currentMessage = messagesById.get(String(id));
    if (!currentMessage?.mine || currentMessage.deleted) return;
    removeConversationMessage(chatId, id);
    await enqueueOutboxOperation({ key: `delete-${id}`, chatId, method: 'DELETE', url: `/api/messages/${id}`, operation: 'delete' });
  };

  const openReportMessage = () => {
    if (!menuMessage || menuMessage.mine || menuMessage.kind === 'system') return;
    reportingMessage = menuMessage;
    reportForm.reset();
    reportError.hidden = true;
    closeFloatingMenus();
    openAppDialog(reportDialog);
  };

  const reportReasonLabel = (reason) => ({
    spam: tr('Спам', 'Spam'),
    scam: tr('Мошенничество', 'Scam'),
    harassment: tr('Оскорбления или травля', 'Harassment or bullying'),
    other: tr('Другое', 'Other'),
  }[reason] || reason);

  const renderGroupModeration = (payload) => {
    const reports = payload.reports || [];
    const invites = payload.invites || [];
    moderationCount.hidden = !reports.length;
    moderationCount.textContent = String(reports.length);
    moderationList.replaceChildren();
    if (!reports.length) moderationList.append(make('p', 'moderation-empty', tr('Новых жалоб нет', 'No new reports')));
    reports.forEach((report) => {
      const row = make('article', 'moderation-item');
      const heading = make('div', 'moderation-item-heading');
      heading.append(
        make('strong', '', report.subject_name || tr('Удалённый пользователь', 'Deleted user')),
        make('small', '', `${reportReasonLabel(report.reason)} · ${formatTime(report.created_at)}`),
      );
      const excerpt = make('p', 'moderation-excerpt', report.message_excerpt || tr('Вложение или сообщение без текста', 'Attachment or message without text'));
      row.append(heading, excerpt);
      if (report.details) row.append(make('p', 'moderation-details', report.details));
      row.append(make('small', 'moderation-reporter', `${tr('Сообщил', 'Reported by')}: ${report.reporter_name} (@${report.reporter_username})`));
      const actions = make('div', 'moderation-actions');
      const dismiss = make('button', '', tr('Нарушения нет', 'No violation'));
      dismiss.type = 'button'; dismiss.dataset.reportAction = 'dismiss'; dismiss.dataset.reportId = report.id;
      const remove = make('button', 'danger-action', tr('Скрыть сообщение', 'Hide message'));
      remove.type = 'button'; remove.dataset.reportAction = 'remove_message'; remove.dataset.reportId = report.id;
      actions.append(dismiss, remove); row.append(actions); moderationList.append(row);
    });

    inviteList.replaceChildren();
    if (!invites.length) inviteList.append(make('p', 'moderation-empty', tr('Приглашений пока нет', 'No invites yet')));
    invites.forEach((invite) => {
      const expired = new Date(invite.expires_at).getTime() <= Date.now();
      const active = !invite.revoked_at && !expired;
      const row = make('article', `invite-item${active ? '' : ' is-inactive'}`);
      const copy = make('div');
      copy.append(
        make('strong', '', active ? tr('Активная ссылка', 'Active link') : invite.revoked_at ? tr('Ссылка отозвана', 'Link revoked') : tr('Срок ссылки истёк', 'Link expired')),
        make('small', '', `${tr('Использований', 'Uses')}: ${Number(invite.use_count || 0)} · ${tr('до', 'until')} ${new Date(invite.expires_at).toLocaleDateString(currentLocale === 'en' ? 'en' : 'ru')}`),
      );
      row.append(copy);
      const actions = make('div', 'invite-actions');
      if (active) {
        const copyButton = make('button', '', tr('Копировать', 'Copy'));
        copyButton.type = 'button'; copyButton.dataset.inviteAction = 'copy'; copyButton.dataset.inviteUrl = `${location.origin}${invite.url}`;
        const revokeButton = make('button', 'danger-action', tr('Отозвать', 'Revoke'));
        revokeButton.type = 'button'; revokeButton.dataset.inviteAction = 'revoke'; revokeButton.dataset.inviteToken = invite.token;
        actions.append(copyButton, revokeButton);
      }
      row.append(actions); inviteList.append(row);
    });
  };

  const loadGroupModeration = async () => {
    if (!activeChatId || groupModeration.hidden) return;
    moderationList.replaceChildren(make('p', 'moderation-empty', tr('Загружаем жалобы…', 'Loading reports…')));
    inviteList.replaceChildren();
    try { renderGroupModeration(await requestJson(`/api/chats/${activeChatId}/moderation`)); }
    catch (error) { moderationList.replaceChildren(make('p', 'form-error', error.message)); }
  };

  let summaryRequestToken = 0;
  const openSummary = async () => {
    if (!activeChatId) return;
    const chatId = Number(activeChatId), userId = Number(serverState?.current_user?.id), token = ++summaryRequestToken;
    const isCurrent = () => token === summaryRequestToken && summaryDialog.open && Number(activeChatId) === chatId && Number(serverState?.current_user?.id) === userId;
    summaryResults.replaceChildren(make('p', 'summary-muted', tr('Собираем выдержки из сообщений…', 'Collecting message excerpts…')));
    openAppDialog(summaryDialog); closeFloatingMenus();
    try {
      const data = await requestJson(`/api/chats/${chatId}/summary`);
      if (!isCurrent()) return;
      summaryResults.replaceChildren();
      summaryResults.append(make('p', 'summary-muted', tr('Выдержки из последних сообщений по ключевым словам. Это не список непрочитанных и не автоматический пересказ.',
        'Keyword-based excerpts from recent messages. Not an unread list or an automatic recap.')));
      const groups = [[tr('Возможные решения', 'Possible decisions'), data.decisions], [tr('Вопросы и просьбы', 'Questions and requests'), data.actions], [tr('Файлы', 'Files'), data.files]];
      groups.forEach(([label, items]) => {
        if (!items.length) return;
        const group = make('section', 'summary-group'); group.append(make('strong', '', label));
        items.forEach((item) => {
          const source = make('button', 'summary-source'); source.type = 'button';
          source.dataset.summaryMessageId = item.message_id; source.dataset.chatId = chatId;
          source.append(make('span', '', item.text), make('small', '', `${item.sender} · ${formatTime(item.created_at)}`)); group.append(source);
        });
        summaryResults.append(group);
      });
      if (data.other_count) summaryResults.append(make('p', 'summary-muted', currentLocale === 'en' ? `${data.other_count} more messages without explicit decisions or requests.` : `Ещё ${data.other_count} сообщений без явных решений или просьб.`));
      if (!groups.some(([, items]) => items.length) && !data.other_count) summaryResults.append(make('p', 'summary-muted', tr('В этом разговоре пока недостаточно сообщений для краткой сводки.', 'There are not enough messages for a short summary yet.')));
    } catch (error) { if (isCurrent()) summaryResults.replaceChildren(make('p', 'summary-muted', error.message)); }
  };

  const renderMembers = (payload) => {
    groupPayload = payload; memberList.replaceChildren();
    app.querySelector('#group-title').textContent = payload.chat.title;
    const canManage = payload.current_role === 'admin';
    memberAddForm.hidden = !canManage;
    app.querySelector('[data-action="create-invite"]').hidden = !canManage;
    groupModeration.hidden = !canManage;
    payload.members.forEach((member) => {
      const row = make('div', 'member-row');
      row.append(makeAvatar('avatar avatar-blue', member.avatar, member.display_name));
      const copy = make('div'); copy.append(make('strong', '', member.display_name), make('small', '', `@${member.username} · ${member.role === 'admin' ? tr('администратор', 'admin') : tr('участник', 'member')}`)); row.append(copy);
      if (canManage && member.id !== serverState.current_user.id) {
        const roleButton = make('button', '', member.role === 'admin' ? tr('Сделать участником', 'Make member') : tr('Сделать администратором', 'Make admin'));
        roleButton.type = 'button'; roleButton.dataset.memberAction = 'role'; roleButton.dataset.memberId = member.id; roleButton.dataset.memberRole = member.role === 'admin' ? 'member' : 'admin';
        const remove = make('button', 'danger-action', tr('Убрать', 'Remove')); remove.type = 'button'; remove.dataset.memberAction = 'remove'; remove.dataset.memberId = member.id;
        row.append(roleButton, remove);
      }
      memberList.append(row);
    });
  };

  const openGroup = async () => {
    closeFloatingMenus();
    const error = app.querySelector('[data-group-error]'); error.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${activeChatId}/members`);
      renderMembers(payload); openAppDialog(groupDialog);
      if (payload.current_role === 'admin') void loadGroupModeration();
    }
    catch (requestError) { showToast(requestError.message); }
  };

  const eraseDeletedAccountRecords = async (userId) => {
    // Only this account's indexed records are removed; other accounts and device
    // keys keep their databases. All normal writers are stopped before this runs.
    await Promise.allSettled([...composerWriteChains.values()]);
    await startupCache?.settled();
    const startupDatabase = await openStartupDatabase();
    const startupDeletion = startupDatabase.transaction('accounts', 'readwrite');
    startupDeletion.objectStore('accounts').delete(Number(userId));
    await waitForClientOperation(new Promise((resolve, reject) => {
      startupDeletion.oncomplete = resolve;
      startupDeletion.onerror = startupDeletion.onabort = () => reject(startupDeletion.error);
    }), 12000, () => startupDeletion.abort());
    const sources = [
      [openConversationDatabase, ['snapshots', 'mediaDimensions']],
      [openOutboxDatabase, ['items']], [openComposerDatabase, ['drafts']],
    ];
    await Promise.all(sources.map(async ([open, stores]) => {
      const database = await open();
      if (!database) return;
      const transaction = database.transaction(stores, 'readwrite');
      const complete = new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('Account cache cleanup failed'));
      });
      for (const name of stores) {
        const cursor = transaction.objectStore(name).index('userId').openCursor(IDBKeyRange.only(userId));
        cursor.onsuccess = () => { if (cursor.result) { cursor.result.delete(); cursor.result.continue(); } };
      }
      await waitForClientOperation(complete, 12000, () => transaction.abort());
    }));
    for (const key of Object.keys(localStorage)) if (key.startsWith(`takt.composer.text.${userId}:`) || key.startsWith(`takt.message-edit.${userId}:`)) localStorage.removeItem(key);
    for (const [key, draft] of inlineMessageDrafts) if (draft.userId === userId) inlineMessageDrafts.delete(key);
    inlineMessageDraftUsers.delete(userId);
    sessionStorage.removeItem(conversationViewportStorageKey);
  };

  accountSecurityUI = window.TaktAccountUI?.({
    root: app, request: requestJson, user: () => serverState?.current_user, tr,
    setCsrf: (token) => { csrfToken = token; window.TaktNativeAppState?.persistSession?.(); },
    openDialog: openAppDialog, confirm: requestAppConfirmation,
    beforeDelete: async () => {
      outboxSessionPaused = true;
      activeUploadRequests.forEach(request => request.abort());
      realtimeRunning = false; realtimeAbort?.abort(); cancelStartupJson();
      if (currentCall) await endCurrentCall();
      cancelVoiceRecording();
    },
    deleteFailed: () => { outboxSessionPaused = false; restartRealtime(); scheduleOutboxFlush(); },
    afterDelete: async (userId) => {
      ++startupViewGeneration; startupCache?.clear(userId); cachedStartupPending = false;
      serverState = null; csrfToken = ''; conversationCacheUserId = null; ++composerRestoreToken;
      localComposerDrafts.clear(); messageInput.value = ''; clearConversationViewCache(); conversationCache.clear();
      if (nativeFcmSupported()) { nativeFcmBridge()?.clearRegistration?.(); setStoredNativeFcmToken(''); }
      window.TaktNativeAppState?.persistSession?.();
      try { await eraseDeletedAccountRecords(userId); }
      finally { window.location.reload(); }
    },
  });

  const openSessions = async () => {
    profilePopover.hidden = true; sessionList.innerHTML = `<p class="summary-muted">${tr('Загружаем…', 'Loading…')}</p>`; openAppDialog(sessionsDialog);
    try {
      const data = await requestJson('/api/sessions'); sessionList.replaceChildren();
      data.sessions.forEach((item) => {
        const row = make('div', 'session-row');
        const copy = make('div'); copy.append(make('strong', '', `${item.label}${item.current ? ` · ${tr('это устройство', 'this device')}` : ''}`), make('small', '', `${item.revoked_at ? tr('Завершён', 'Ended') : tr('Активен', 'Active')} · ${formatTime(item.last_seen)}`)); row.append(copy);
        if (!item.current && !item.revoked_at) { const end = make('button', 'danger-action', tr('Завершить', 'End')); end.type = 'button'; end.dataset.sessionId = item.id; row.append(end); }
        sessionList.append(row);
      });
      const count = settingsDialog.querySelector('[data-action="sessions"] b'); if (count) count.textContent = String(data.sessions.filter((item) => !item.revoked_at).length);
    } catch (error) { sessionList.replaceChildren(make('p', 'summary-muted', error.message)); }
  };

  const exportData = async () => {
    profilePopover.hidden = true;
    try {
      const data = await requestJson('/api/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `takt-export-${new Date().toISOString().slice(0, 10)}.json`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000); showToast(tr('Экспорт подготовлен', 'Export is ready'));
    } catch (error) { showToast(error.message); }
  };

  const callIsCurrent = (call) => Boolean(call && currentCall === call);
  const requireCurrentCall = (call) => { if (!callIsCurrent(call)) throw new DOMException('Call cancelled', 'AbortError'); };
  const stopCallStream = (stream) => stream?.getTracks().forEach((track) => track.stop());
  const showCallDeviceError = (message = '') => {
    const status = app.querySelector('[data-call-device-status]');
    status.hidden = !message; status.textContent = message;
  };
  const syncCallControls = () => {
    const ready = Boolean(currentCall?.mediaReady && callStream);
    app.querySelector('[data-call-controls]').hidden = !ready;
    for (const kind of ['audio', 'video']) {
      const track = callStream?.getTracks().find((item) => item.kind === kind);
      const button = app.querySelector(`[data-action="toggle-call-${kind}"]`);
      button.hidden = !ready || !track;
      button.disabled = Boolean(currentCall?.deviceBusy?.has(kind)) || track?.readyState === 'ended';
      button.setAttribute('aria-pressed', String(Boolean(track && !track.enabled)));
      button.textContent = kind === 'audio'
        ? (track?.enabled ? tr('Выключить микрофон', 'Mute microphone') : tr('Включить микрофон', 'Unmute microphone'))
        : (track?.enabled ? tr('Выключить камеру', 'Turn camera off') : tr('Включить камеру', 'Turn camera on'));
      const select = app.querySelector(`[data-call-device="${kind}"]`);
      select.disabled = !ready || !track || Boolean(currentCall?.deviceBusy?.has(kind)) || !select.options.length;
    }
    app.querySelector('[data-call-camera-control]').hidden = !callStream?.getVideoTracks().length;
    localVideo.hidden = !callStream?.getVideoTracks().some((track) => track.enabled && track.readyState !== 'ended');
  };
  const refreshCallDevices = async (call = currentCall) => {
    if (!callIsCurrent(call) || !callStream || !navigator.mediaDevices?.enumerateDevices) return;
    const revision = call.deviceListRevision = (call.deviceListRevision || 0) + 1;
    try {
      const devices = await waitForClientOperation(navigator.mediaDevices.enumerateDevices(), 8000);
      if (!callIsCurrent(call) || revision !== call.deviceListRevision) return;
      for (const kind of ['audio', 'video']) {
        const select = app.querySelector(`[data-call-device="${kind}"]`);
        const label = kind === 'audio' ? tr('Микрофон', 'Microphone') : tr('Камера', 'Camera');
        app.querySelector(kind === 'audio' ? '[data-call-microphone-label]' : '[data-call-camera-label]').textContent = label;
        select.setAttribute('aria-label', label);
        const track = callStream.getTracks().find((item) => item.kind === kind);
        const selected = track?.getSettings().deviceId;
        select.replaceChildren();
        devices.filter((device) => device.kind === `${kind}input` && device.deviceId).forEach((device, index) => {
          const option = make('option', '', device.label || `${label} ${index + 1}`);
          option.value = device.deviceId; select.append(option);
        });
        if (selected && [...select.options].some((option) => option.value === selected)) select.value = selected;
        else select.selectedIndex = -1;
      }
      syncCallControls();
    } catch { if (callIsCurrent(call)) showCallDeviceError(tr('Не удалось получить список устройств. Подключите устройство заново или повторите звонок.', 'Could not list devices. Reconnect the device or retry the call.')); }
  };
  const acquireCallMedia = async (call, constraints) => {
    let expired = false;
    const pending = navigator.mediaDevices.getUserMedia(constraints).then((stream) => {
      if (expired || !callIsCurrent(call)) { stopCallStream(stream); throw new DOMException('Call cancelled', 'AbortError'); }
      return stream;
    });
    try { return await waitForClientOperation(pending, 20000); }
    catch (error) {
      const message = {
        NotAllowedError: tr('Разрешите доступ к микрофону и камере в настройках приложения или браузера и повторите звонок.', 'Allow microphone and camera access in app or browser settings, then retry the call.'),
        NotFoundError: tr('Микрофон или камера не найдены. Подключите устройство и повторите.', 'Microphone or camera not found. Connect a device and retry.'),
        NotReadableError: tr('Не удалось открыть микрофон или камеру. Проверьте, не заняты ли они другим приложением.', 'Could not open the microphone or camera. Check whether another app is using them.'),
        OverconstrainedError: tr('Выбранное устройство недоступно. Выберите другое.', 'The selected device is unavailable. Select another device.'),
      }[error.name];
      if (message) throw Object.assign(new Error(message), { name: error.name });
      throw error;
    }
    finally { expired = true; }
  };
  const watchCallTrack = (call, track) => track.addEventListener('ended', () => {
    if (!callIsCurrent(call) || !callStream?.getTracks().includes(track)) return;
    syncCallControls();
    showCallDeviceError(track.kind === 'audio'
      ? tr('Микрофон отключён. Выберите доступный микрофон.', 'Microphone disconnected. Select an available microphone.')
      : tr('Камера отключена. Выберите доступную камеру.', 'Camera disconnected. Select an available camera.'));
    void refreshCallDevices(call);
  });
  const switchCallDevice = async (kind, selectedId) => {
    const call = currentCall, peer = rtcPeer, stream = callStream;
    const oldTrack = stream?.getTracks().find((track) => track.kind === kind);
    if (!call?.mediaReady || !peer || !oldTrack || !selectedId || call.deviceBusy?.has(kind)) return;
    call.deviceBusy ||= new Set(); call.deviceBusy.add(kind); syncCallControls(); showCallDeviceError();
    let replacement;
    try {
      replacement = await acquireCallMedia(call, { audio: kind === 'audio' ? { deviceId: { exact: selectedId } } : false,
        video: kind === 'video' ? { deviceId: { exact: selectedId } } : false });
      requireCurrentCall(call);
      const track = replacement.getTracks().find((item) => item.kind === kind);
      const sender = peer.getSenders().find((item) => item.track === oldTrack);
      if (!track || !sender) throw new Error(tr('Устройство недоступно', 'Device unavailable'));
      track.enabled = oldTrack.enabled;
      let replacementFinished = false;
      try {
        await waitForClientOperation(sender.replaceTrack(track).finally(() => { replacementFinished = true; }), 8000);
      } catch (error) {
        if (!replacementFinished && callIsCurrent(call)) void endCurrentCall();
        throw error;
      }
      requireCurrentCall(call);
      stream.removeTrack(oldTrack); stream.addTrack(track); oldTrack.stop();
      replacement.getTracks().filter((item) => item !== track).forEach((item) => item.stop());
      replacement = null; watchCallTrack(call, track);
    } catch (error) {
      stopCallStream(replacement);
      // A failed replacement retains the original source. A hung replacement is closed
      // with the call so that a late browser result cannot silently switch its source.
      if (callIsCurrent(call)) {
        showCallDeviceError(tr('Не удалось переключить устройство. Прежнее остаётся выбранным; можно повторить.', 'Could not switch devices. The previous device is retained; you can retry.'));
      }
    } finally {
      call.deviceBusy.delete(kind);
      if (callIsCurrent(call)) { syncCallControls(); void refreshCallDevices(call); }
    }
  };
  const toggleCallTrack = (kind) => {
    if (currentCall?.deviceBusy?.has(kind)) return;
    const track = callStream?.getTracks().find((item) => item.kind === kind && item.readyState !== 'ended');
    if (track) { track.enabled = !track.enabled; syncCallControls(); }
  };
  const configureCallDialog = (call, incoming = false, chooser = false) => {
    callTitle.textContent = chooser ? tr('Начать звонок', 'Start a call') : call?.title || headerName.textContent || tr('Звонок', 'Call');
    callStatus.textContent = chooser ? tr('Выберите формат', 'Choose a format') : incoming ? `${call.initiator_name || call.title} ${tr('звонит', 'is calling')}` : tr('Подключение…', 'Connecting…');
    setAvatar(callAvatar, call?.avatar || headerAvatar.querySelector('img')?.src || headerAvatar.textContent.trim() || 'Т', call?.title || headerName.textContent || 'Т');
    app.querySelector('[data-action="accept-call"]').hidden = !incoming;
    app.querySelector('[data-action="start-audio-call"]').hidden = !chooser;
    app.querySelector('[data-action="start-video-call"]').hidden = !chooser;
    const end = app.querySelector('[data-action="end-call"]'); end.hidden = false;
    end.textContent = chooser ? tr('Отмена', 'Cancel') : incoming ? tr('Отклонить', 'Decline') : tr('Завершить', 'End');
    syncCallControls();
    if (!callDialog.open) openAppDialog(callDialog);
  };
  const sendCallSignal = (payload, call = currentCall) => {
    requireCurrentCall(call);
    if (!call.id) throw new Error('Call not created');
    return requestJson(`/api/calls/${call.id}/signals`, { method: 'POST', body: JSON.stringify(payload) });
  };
  const createRtcPeer = async (mode, call = currentCall) => {
    const stream = await acquireCallMedia(call, { audio: true, video: mode === 'video' });
    if (!callIsCurrent(call)) { stopCallStream(stream); requireCurrentCall(call); }
    callStream = stream; localVideo.srcObject = stream;
    const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    rtcPeer = peer;
    stream.getTracks().forEach((track) => { peer.addTrack(track, stream); watchCallTrack(call, track); });
    peer.addEventListener('track', (event) => {
      if (!callIsCurrent(call)) return;
      remoteVideo.srcObject = event.streams[0] || remoteVideo.srcObject || new MediaStream();
      if (!remoteVideo.srcObject.getTracks().includes(event.track)) remoteVideo.srcObject.addTrack(event.track);
      if (event.track.kind === 'video') app.querySelector('.call-stage').classList.add('has-video');
    });
    peer.addEventListener('icecandidate', (event) => {
      if (event.candidate && callIsCurrent(call)) void sendCallSignal({ type: 'candidate', candidate: event.candidate }, call).catch(() => {});
    });
    peer.addEventListener('connectionstatechange', () => {
      if (!callIsCurrent(call)) return;
      if (peer.connectionState === 'connected') callStatus.textContent = tr('Соединение установлено', 'Connected');
      if (['failed', 'disconnected'].includes(peer.connectionState)) callStatus.textContent = tr('Соединение прервано. Если связь не вернётся, повторите звонок.', 'Connection lost. If it does not return, retry the call.');
    });
    call.mediaReady = true; syncCallControls(); void refreshCallDevices(call);
    return peer;
  };
  const flushIceCandidates = async (call, peer) => {
    if (!peer.remoteDescription) return;
    while (pendingIceCandidates.length && callIsCurrent(call)) {
      const candidate = pendingIceCandidates.shift();
      try { await peer.addIceCandidate(candidate); } catch { /* Invalid candidates do not block later signals. */ }
    }
  };
  const processSignal = async (signal, call = currentCall) => {
    requireCurrentCall(call);
    const payload = signal.payload || {}, peer = rtcPeer;
    if (!peer) return;
    if (payload.type === 'offer') {
      if (!peer.remoteDescription) await peer.setRemoteDescription(payload.description);
      requireCurrentCall(call);
      if (!peer.localDescription) { const answer = await peer.createAnswer(); requireCurrentCall(call); await peer.setLocalDescription(answer); }
      requireCurrentCall(call);
      await sendCallSignal({ type: 'answer', description: peer.localDescription }, call);
      requireCurrentCall(call);
      await requestJson(`/api/calls/${call.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'active' }) });
      requireCurrentCall(call); await flushIceCandidates(call, peer);
    } else if (payload.type === 'answer') {
      if (!peer.remoteDescription) await peer.setRemoteDescription(payload.description);
      requireCurrentCall(call); await flushIceCandidates(call, peer);
    } else if (payload.type === 'candidate' && payload.candidate) {
      if (peer.remoteDescription) { try { await peer.addIceCandidate(payload.candidate); } catch {} }
      else pendingIceCandidates.push(payload.candidate);
    }
  };
  const pollCallSignals = async (call = currentCall) => {
    if (!callIsCurrent(call) || !call.id || call.polling) return;
    window.clearTimeout(signalTimer); call.polling = true;
    try {
      const state = await requestJson(`/api/calls/${call.id}`);
      if (!callIsCurrent(call)) return;
      if (['ended', 'declined'].includes(state.call.status)) { cleanupCall(state.call.status === 'declined' ? tr('Звонок отклонён', 'Call declined') : tr('Звонок завершён', 'Call ended')); return; }
      if (call.mediaReady && !call.preparing) {
        const signals = await requestJson(`/api/calls/${call.id}/signals?after=${lastSignalId}`);
        requireCurrentCall(call);
        for (const signal of signals.signals) {
          await processSignal(signal, call); requireCurrentCall(call);
          lastSignalId = Math.max(lastSignalId, Number(signal.id));
        }
      }
    } catch { /* Retry from the last successfully applied signal. */ }
    finally {
      call.polling = false;
      if (callIsCurrent(call)) signalTimer = window.setTimeout(() => void pollCallSignals(call), 800);
    }
  };
  const startOutgoingCall = async (mode) => {
    if (currentCall) return;
    if (!activeChatId || !navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) { showToast(tr('Звонки не поддерживаются этим браузером', 'Calls are not supported by this browser')); return; }
    const chatId = activeChatId, chat = serverState.chats.find((item) => item.id === chatId);
    const call = currentCall = { chat_id: chatId, mode, title: chat?.title, avatar: chat?.avatar, initiator_id: serverState.current_user.id, preparing: true };
    configureCallDialog(call); showCallDeviceError();
    try {
      const peer = await createRtcPeer(mode, call); requireCurrentCall(call);
      const data = await requestJson(`/api/chats/${chatId}/calls`, { method: 'POST', body: JSON.stringify({ mode }) });
      call.id = data.call.id;
      if (!callIsCurrent(call)) {
        if (serverState?.current_user?.id === call.initiator_id) void requestJson(`/api/calls/${call.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'ended' }) }).catch(() => {});
        return;
      }
      const offer = await peer.createOffer(); requireCurrentCall(call); await peer.setLocalDescription(offer);
      requireCurrentCall(call); await sendCallSignal({ type: 'offer', description: peer.localDescription }, call);
      requireCurrentCall(call); call.preparing = false;
      callStatus.textContent = tr('Ждём ответа…', 'Waiting for an answer…'); void pollCallSignals(call);
    } catch (error) { if (callIsCurrent(call)) { await endCurrentCall(); showToast(error.message); } }
  };
  const showIncomingCall = (incoming) => {
    if (currentCall || dismissedCallIds.has(incoming.id)) return;
    const call = currentCall = { ...incoming };
    lastSignalId = 0; pendingIceCandidates = [];
    configureCallDialog(call, true); showCallDeviceError(); void pollCallSignals(call);
  };
  const acceptIncomingCall = async () => {
    const call = currentCall;
    if (!call || call.preparing || call.mediaReady) return;
    call.preparing = true; configureCallDialog(call);
    try {
      await createRtcPeer(call.mode, call); requireCurrentCall(call);
      call.preparing = false; callStatus.textContent = tr('Подключение…', 'Connecting…'); void pollCallSignals(call);
    } catch (error) { if (callIsCurrent(call)) { await endCurrentCall('declined'); showToast(error.message); } }
  };
  const cleanupCall = (notice = '', refresh = true) => {
    if (currentCall?.id) {
      dismissedCallIds.add(currentCall.id);
      if (dismissedCallIds.size > 100) dismissedCallIds.delete(dismissedCallIds.values().next().value);
    }
    currentCall = null;
    window.clearTimeout(signalTimer); signalTimer = 0;
    rtcPeer?.close(); rtcPeer = null;
    stopCallStream(callStream); callStream = null;
    remoteVideo.srcObject = null; localVideo.srcObject = null;
    app.querySelector('.call-stage').classList.remove('has-video');
    lastSignalId = 0; pendingIceCandidates = [];
    syncCallControls(); showCallDeviceError();
    if (callDialog.open) callDialog.close();
    if (notice) showToast(notice);
    if (refresh) void loadState(currentView === 'calls').catch(() => {});
  };
  const endCurrentCall = async (forcedStatus = '') => {
    const call = currentCall;
    if (!call) { if (callDialog.open) callDialog.close(); return; }
    const incoming = call.initiator_id !== serverState?.current_user?.id && !call.mediaReady;
    const status = forcedStatus || (incoming ? 'declined' : 'ended');
    cleanupCall(status === 'declined' ? tr('Звонок отклонён', 'Call declined') : tr('Звонок завершён', 'Call ended'));
    if (call.id) { try { await requestJson(`/api/calls/${call.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); } catch { /* Local media is already stopped. */ } }
  };
  const poll = async () => {
    if (pollBusy || !serverState) return;
    if (cachedStartupPending) { void resumeStartupSession(); return; }
    pollBusy = true;
    try {
      const state = await loadState(true);
      const activeChat = state.chats.find((chat) => chat.id === activeChatId);
      const sentReceipt = activeChat?.last_sent_message_id
        ? messageArea.querySelector(`[data-message-id="${activeChat.last_sent_message_id}"] .message-receipt`)
        : null;
      const receiptNeedsRefresh = Boolean(activeChat?.last_sent_read_at && sentReceipt?.getAttribute('aria-label') !== tr('Прочитано', 'Read'));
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
    }, realtimeConnected ? (document.hidden ? 60000 : 15000) : (document.hidden ? 10000 : 2500));
  };

  const currentTheme = () => currentTheme.requested || (['cosmos', 'graphite', 'kda-firestar'].includes(document.documentElement.dataset.themeVariant)
    ? document.documentElement.dataset.themeVariant
    : normalizeTheme(document.documentElement.dataset.theme));

  const themeLabel = (theme) => ({
    dark: tr('Тёмная', 'Dark'),
    graphite: tr('Графит', 'Graphite'),
    cosmos: tr('Космос', 'Cosmos'),
    'kda-firestar': 'KDA FIRESTAR',
    light: tr('Светлая', 'Light'),
  })[normalizeTheme(theme)];

  const setThemePickerOpen = (open, { restoreFocus = false } = {}) => {
    if (!themeControl || !themePicker) return;
    if (!open && restoreFocus) themeToggle?.focus({ preventScroll: true });
    else if (!open && themeControl.contains(document.activeElement)) document.activeElement.blur();
    themeControl.classList.toggle('is-open', open);
    themeToggle?.setAttribute('aria-expanded', String(open));
  };

  const syncThemeControls = () => {
    const theme = currentTheme();
    const label = globalThis.TaktCustomAppearance?.name?.() || themeLabel(theme);
    const description = tr(
      `Тема: ${label}. Нажмите, чтобы выбрать оформление`,
      `Theme: ${label}. Click to choose an appearance`,
    );
    if (themeToggle) {
      themeToggle.dataset.currentTheme = theme;
      themeToggle.setAttribute('aria-label', description);
      themeToggle.title = description;
    }
    if (themeToggleIcon) themeToggleIcon.setAttribute('href', `#icon-${themeIcons[theme]}`);
    for (const node of themeLabels) node.textContent = label;
    for (const choice of [...themeChoices, ...mobileThemeChoices]) {
      const active = (choice.dataset.themeChoice || choice.dataset.mobileThemeChoice) === theme;
      choice.classList.toggle('is-active', active);
      choice.setAttribute('aria-checked', String(active));
    }
  };

  const setTheme = (requestedTheme, { animate = true, persist = true, sync = true } = {}) => {
    const root = document.documentElement;
    const nextTheme = normalizeTheme(requestedTheme);
    const previousTheme = currentTheme();
    // The visual transition applies on the next frame. A color chosen before
    // that callback must still save the newly requested theme.
    currentTheme.requested = nextTheme;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    const transitionToken = ++themeTransitionToken;
    const applyTheme = () => {
      if (transitionToken !== themeTransitionToken) return;
      applyThemeAttributes(nextTheme);
      if (nextTheme === 'cosmos') {
        if (!mobileLayoutPreference.matches) void loadCosmosPanorama();
        void loadCosmosCatalog(); syncCosmosAnimation();
      } else resetCosmosParallax();
      if (themeMeta) themeMeta.content = root.style.getPropertyValue('--native-chrome-bg') || themeMetaColors[nextTheme];
      syncThemeControls();
    };
    const finishThemeTransition = () => {
      if (transitionToken !== themeTransitionToken) return;
      root.classList.remove('theme-transitioning', 'theme-gradient-transition');
      window.clearTimeout(themeTimer);
    };

    window.clearTimeout(themeTimer);
    try { activeThemeTransition?.skipTransition?.(); } catch {}
    activeThemeTransition = null;
    root.classList.remove('theme-gradient-transition');
    if (!animate || previousTheme === nextTheme) {
      applyTheme();
      root.classList.remove('theme-transitioning');
    } else {
      root.classList.add('theme-transitioning');
      if (typeof document.startViewTransition === 'function' && !motionPreference.matches) {
        root.classList.add('theme-gradient-transition');
        const transition = document.startViewTransition(applyTheme);
        activeThemeTransition = transition;
        // Superseding an animation rejects ready even when finished resolves.
        // Observe that expected cancellation without removing the reveal.
        transition.ready.catch(() => {});
        transition.finished.catch(() => {}).finally(() => {
          if (activeThemeTransition === transition) activeThemeTransition = null;
          finishThemeTransition();
        });
        themeTimer = window.setTimeout(finishThemeTransition, 620);
      } else {
        applyTheme();
        themeTimer = window.setTimeout(finishThemeTransition, motionPreference.matches ? 20 : 300);
      }
    }
    if (persist) {
      try { localStorage.setItem('takt.theme', nextTheme); } catch {}
    }
    if (sync && previousTheme !== nextTheme) scheduleAppearanceSave({ desired: { ...currentAppearance(), theme: nextTheme }, fields: ['theme'] });
  };

  const syncMessageColorControls = () => {
    const color = normalizeMessageColor(document.documentElement.dataset.messageColor || 'auto');
    for (const choice of messageColorChoices) {
      const active = choice.dataset.messageColorChoice === color;
      choice.classList.toggle('is-active', active);
      choice.setAttribute('aria-checked', String(active));
    }
  };

  const setMessageColor = (requestedColor, { persist = true, sync = true } = {}) => {
    const previousColor = normalizeMessageColor(document.documentElement.dataset.messageColor || 'auto');
    const color = applyMessageColorAttribute(requestedColor);
    syncMessageColorControls();
    if (persist) {
      try { localStorage.setItem('takt.message-color', color); } catch {}
    }
    if (sync && previousColor !== color) scheduleAppearanceSave({ fields: ['message_color'] });
  };

  const currentAppearance = () => ({
    theme: currentTheme(),
    message_color: normalizeMessageColor(document.documentElement.dataset.messageColor || 'auto'),
  });
  let appearanceIntentSequence = 0;
  let appearanceLiveIntent = '';
  const appearanceWindowId = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);

  const pendingAppearanceKey = (userId) => `takt.appearance-pending.v1:${userId}`;
  const deviceAppearanceKey = (userId) => `takt.appearance-device.v1:${userId}`;
  const readDeviceAppearance = (userId) => {
    try {
      const value = JSON.parse(localStorage.getItem(deviceAppearanceKey(userId)) || 'null');
      return themeSequence.includes(value?.theme) && messageColorSequence.includes(value?.message_color)
        ? { theme: value.theme, message_color: value.message_color } : null;
    } catch { return null; }
  };
  const syncAppearanceScopeControl = (userId) => {
    const control = document.querySelector?.('[data-appearance-scope]');
    if (control) control.value = readDeviceAppearance(userId) ? 'device' : 'account';
  };
  const setAppearanceScope = (scope) => {
    const userId = Number(serverState?.current_user?.id || 0);
    if (!userId || !['device', 'account'].includes(scope)) return false;
    try {
      if (scope === 'device') {
        localStorage.setItem(deviceAppearanceKey(userId), JSON.stringify(currentAppearance()));
        localStorage.removeItem(pendingAppearanceKey(userId));
        appearanceDirty = false;
        window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
      } else {
        localStorage.removeItem(deviceAppearanceKey(userId));
        scheduleAppearanceSave();
      }
    } catch { syncAppearanceScopeControl(userId); return false; }
    syncAppearanceScopeControl(userId);
    return true;
  };
  // A state request started before PATCH can finish after it. Keep the last
  // acknowledged revision per account, including across a process restart.
  const appearanceRevisionKey = (userId) => `takt.appearance-revision.v1:${userId}`;
  const appearanceRevisionValue = (appearance) => {
    const text = String(appearance?.updated_at || '');
    const milliseconds = Date.parse(text) || 0;
    if (milliseconds <= 0) return 0;
    // Flask timestamps have microseconds; Date.parse discards the last three
    // digits. Preserve them so delayed state cannot look as new as our choice.
    const fraction = text.match(/\.(\d+)(?:Z|[+-]\d{2}:?\d{2})$/i)?.[1] || '';
    return milliseconds * 1000 + Number((fraction + '000000').slice(3, 6));
  };
  const readAcknowledgedAppearance = (userId) => {
    try {
      const value = JSON.parse(localStorage.getItem(appearanceRevisionKey(userId)) || 'null');
      return themeSequence.includes(value?.theme) && messageColorSequence.includes(value?.message_color)
        && Date.parse(value?.updated_at) > 0 ? value : null;
    } catch { return null; }
  };
  const appearanceRevision = (userId) => {
    return appearanceRevisionValue(readAcknowledgedAppearance(userId));
  };
  const rememberAppearanceRevision = (userId, appearance) => {
    const revision = appearanceRevisionValue(appearance);
    if (revision > appearanceRevision(userId)) {
      try { localStorage.setItem(appearanceRevisionKey(userId), JSON.stringify({
        theme: appearance.theme, message_color: appearance.message_color, updated_at: appearance.updated_at,
      })); } catch {}
    }
  };
  const readPendingAppearance = (userId) => {
    try {
      const value = JSON.parse(localStorage.getItem(pendingAppearanceKey(userId)) || 'null');
      if (!themeSequence.includes(value?.theme) || !messageColorSequence.includes(value?.message_color)) return null;
      return {
        theme: value.theme, message_color: value.message_color,
        fields: Array.isArray(value.fields) && value.fields.length && value.fields.every(field => ['theme', 'message_color'].includes(field))
          ? value.fields : ['theme', 'message_color'],
        rebase_fields: Array.isArray(value.rebase_fields) && value.rebase_fields.length
          && value.rebase_fields.every(field => ['theme', 'message_color'].includes(field)) ? value.rebase_fields : [],
        base_appearance: themeSequence.includes(value.base_appearance?.theme)
          && messageColorSequence.includes(value.base_appearance?.message_color)
          ? {theme: value.base_appearance.theme, message_color: value.base_appearance.message_color} : null,
        expected_updated_at: Object.hasOwn(value, 'expected_updated_at') ? value.expected_updated_at
          : readAcknowledgedAppearance(userId)?.updated_at || serverState?.appearance?.updated_at || null,
        intent_id: String(value.intent_id || ''),
      };
    } catch { return null; }
  };
  const persistPendingAppearance = (userId, desired = currentAppearance()) => {
    if (!userId) return;
    try { localStorage.setItem(pendingAppearanceKey(userId), JSON.stringify(desired)); } catch {}
  };
  const acknowledgePendingAppearance = (userId, desired) => {
    const pending = readPendingAppearance(userId);
    // An older request must not erase a newer choice made while it was saving.
    if (pending?.theme !== desired.theme || pending?.message_color !== desired.message_color
        || (pending.intent_id && pending.intent_id !== desired.intent_id)) return false;
    try { localStorage.removeItem(pendingAppearanceKey(userId)); } catch {}
    return true;
  };

  const flushAppearanceSave = async () => {
    appearanceSaveTimer = 0;
    const userId = Number(serverState?.current_user?.id || 0);
    if (readDeviceAppearance(userId)) { appearanceDirty = false; return; }
    if (!userId || !appearanceDirty || appearanceSaveRunning) return;
    const queued = readPendingAppearance(userId);
    let desired = queued || { ...currentAppearance(), fields: ['theme', 'message_color'],
      expected_updated_at: readAcknowledgedAppearance(userId)?.updated_at || serverState?.appearance?.updated_at || null, intent_id: '' };
    const canRebase = appearanceLiveIntent === `${userId}:${desired.intent_id}`;
    if (canRebase) appearanceLiveIntent = '';
    appearanceDirty = false;
    appearanceSaveRunning = true;
    let failed = false;
    let settledElsewhere = false;
    try {
      let result;
      try {
        result = await requestJson('/api/preferences/appearance', { method: 'PATCH', body: JSON.stringify(desired) });
      } catch (conflict) {
        const latest = conflict.appearance;
        if (conflict.status !== 409 || conflict.code !== 'APPEARANCE_CONFLICT'
            || !themeSequence.includes(latest?.theme) || !messageColorSequence.includes(latest?.message_color)) throw conflict;
        if (Number(serverState?.current_user?.id || 0) !== userId) return;
        rememberAppearanceRevision(userId, latest);
        const pending = readPendingAppearance(userId);
        const sameIntent = pending?.intent_id === desired.intent_id;
        // A new revision is not necessarily a conflicting choice: another
        // device may have changed only color, or saved the same values again.
        // Compare against the persisted base so offline/restarted edits retain
        // unchanged fields without overwriting genuinely newer remote choices.
        const unchangedFields = desired.base_appearance
          ? desired.fields.filter(field => latest[field] === desired.base_appearance[field]) : [];
        const freshFields = canRebase ? (desired.rebase_fields.length ? desired.rebase_fields : desired.fields) : [];
        const fields = [...new Set([...freshFields, ...unchangedFields])];
        if (fields.length && sameIntent && !readDeviceAppearance(userId)) {
          desired = { ...desired, fields, theme: fields.includes('theme') ? desired.theme : latest.theme,
            message_color: fields.includes('message_color') ? desired.message_color : latest.message_color,
            expected_updated_at: latest.updated_at, base_appearance: {theme: latest.theme, message_color: latest.message_color} };
          persistPendingAppearance(userId, desired);
          result = await requestJson('/api/preferences/appearance', { method: 'PATCH', body: JSON.stringify(desired) });
        } else {
          if (sameIntent) { acknowledgePendingAppearance(userId, desired); appearanceDirty = false; }
          result = { appearance: latest };
        }
      }
      if (Number(serverState?.current_user?.id || 0) !== userId) return;
      rememberAppearanceRevision(userId, result.appearance);
      const acknowledged = readAcknowledgedAppearance(userId);
      const effective = acknowledged && appearanceRevisionValue(acknowledged) >= appearanceRevisionValue(result.appearance)
        ? acknowledged : result.appearance;
      serverState.appearance = effective;
      acknowledgePendingAppearance(userId, desired);
      if (!readPendingAppearance(userId) && !appearanceDirty && !readDeviceAppearance(userId)) {
        // A matching acknowledgement must not skip the user's active reveal.
        if (currentTheme() !== effective.theme) setTheme(effective.theme, { animate: false, persist: true, sync: false });
        setMessageColor(effective.message_color, { persist: true, sync: false });
      }
      appearanceRetryMs = 1000;
    } catch {
      if (Number(serverState?.current_user?.id || 0) === userId && !readDeviceAppearance(userId)) {
        // A newer save in another window may have already consumed this queue.
        // Its success survives our older request failing: retrying a fallback
        // whole pair here would publish this window's stale untouched fields.
        settledElsewhere = Boolean(queued && !readPendingAppearance(userId));
        appearanceDirty = !settledElsewhere;
        failed = !settledElsewhere;
      }
    } finally {
      appearanceSaveRunning = false;
      if (settledElsewhere && Number(serverState?.current_user?.id || 0) === userId) syncAppearanceFromState(serverState.appearance);
      if (appearanceDirty && !appearanceSaveTimer && Number(serverState?.current_user?.id || 0) === userId) {
        const delay = failed ? appearanceRetryMs : 0;
        appearanceRetryMs = failed ? Math.min(15000, appearanceRetryMs * 2) : 1000;
        appearanceSaveTimer = window.setTimeout(() => { void flushAppearanceSave(); }, delay);
      }
    }
  };

  const scheduleAppearanceSave = ({ markDirty = true, delay = 180, desired = currentAppearance(), fields = ['theme', 'message_color'], userInitiated = true } = {}) => {
    const userId = Number(serverState?.current_user?.id || 0);
    const local = readDeviceAppearance(userId);
    if (local) {
      // Local mode neither queues account PATCHes nor lets a remote snapshot
      // replace this device's selection. Persist before animated DOM changes.
      // Another live window can still display the previous pair. Only the
      // field explicitly changed here may replace that window's saved choice.
      const next = { ...local };
      for (const field of fields) next[field] = desired[field];
      try { localStorage.setItem(deviceAppearanceKey(userId), JSON.stringify(next)); } catch {}
      appearanceDirty = false;
      window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
      return;
    }
    if (markDirty) {
      appearanceDirty = true;
      // The signed Windows updater replaces the process. Keep an unsent theme
      // per account until PATCH succeeds, so its old server snapshot cannot
      // replace the saved background on the first launch of the new version.
      const previous = readPendingAppearance(userId);
      const merged = { ...desired };
      for (const field of previous?.fields || []) {
        if (!fields.includes(field)) merged[field] = previous[field];
      }
      const intentId = `${Date.now()}:${appearanceWindowId}:${++appearanceIntentSequence}`;
      const freshFields = previous && appearanceLiveIntent === `${userId}:${previous.intent_id}` ? previous.rebase_fields : [];
      persistPendingAppearance(userId, { ...merged, fields: [...new Set([...(previous?.fields || []), ...fields])],
        rebase_fields: [...new Set([...freshFields, ...fields])],
        base_appearance: previous?.base_appearance || (previous ? null : readAcknowledgedAppearance(userId) || serverState?.appearance || null),
        expected_updated_at: previous ? previous.expected_updated_at
          : readAcknowledgedAppearance(userId)?.updated_at || serverState?.appearance?.updated_at || null,
        intent_id: intentId });
      appearanceLiveIntent = userInitiated ? `${userId}:${intentId}` : '';
    }
    window.clearTimeout(appearanceSaveTimer);
    appearanceSaveTimer = 0;
    if (!serverState?.current_user?.id || appearanceSaveRunning) return;
    appearanceSaveTimer = window.setTimeout(() => { void flushAppearanceSave(); }, delay);
  };

  const syncAppearanceFromState = (appearance) => {
    const userId = Number(serverState?.current_user?.id || 0);
    if (!userId) return;
    const firstSync = appearanceSyncUserId !== userId;
    if (firstSync) {
      appearanceSyncUserId = userId;
      appearanceDirty = false;
      appearanceRetryMs = 1000;
      window.clearTimeout(appearanceSaveTimer);
      appearanceSaveTimer = 0;
    }
    syncAppearanceScopeControl(userId);
    const validRemote = themeSequence.includes(appearance?.theme) && messageColorSequence.includes(appearance?.message_color);
    if (validRemote) rememberAppearanceRevision(userId, appearance);
    const acknowledged = readAcknowledgedAppearance(userId);
    // Equal revisions are immutable, including native cache snapshots and an
    // acknowledgement already received by another window of this account.
    const effective = acknowledged && (!validRemote || appearanceRevisionValue(appearance) <= appearanceRevisionValue(acknowledged))
      ? acknowledged : validRemote ? appearance : null;
    const local = readDeviceAppearance(userId);
    if (local) {
      // Read the shared device choice on every refresh, not only at startup.
      // Account revisions still advance above for a later return to sync mode.
      if (currentTheme() !== local.theme) setTheme(local.theme, { animate: false, persist: true, sync: false });
      setMessageColor(local.message_color, { persist: true, sync: false });
      appearanceDirty = false;
      window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
      return;
    }
    const pending = readPendingAppearance(userId);
    if (pending) {
      // A different live window can own an unsent edit. Overlay only its changed
      // fields; untouched fields must follow the latest acknowledged revision.
      const visible = { ...(effective || pending) };
      for (const field of pending.fields) visible[field] = pending[field];
      if (currentTheme() !== visible.theme) setTheme(visible.theme, { animate: false, persist: true, sync: false });
      setMessageColor(visible.message_color, { persist: true, sync: false });
      // Recover pending delivery after restart, but observing another live
      // window's edit must not create a fresh intent or take over its writer.
      if (firstSync) appearanceDirty = true;
      if (appearanceDirty && !appearanceSaveRunning) scheduleAppearanceSave({ markDirty: false });
      return;
    }
    if (appearanceDirty || appearanceSaveRunning) {
      if (appearanceDirty && !appearanceSaveRunning) scheduleAppearanceSave({ markDirty: false });
      return;
    }
    if (!effective) {
      scheduleAppearanceSave({ userInitiated: false });
      return;
    }
    const remoteTheme = effective.theme, remoteColor = effective.message_color;
    if (currentTheme() !== remoteTheme) setTheme(remoteTheme, { animate: false, persist: true, sync: false });
    setMessageColor(remoteColor, { persist: true, sync: false });
  };

  document.querySelector?.('[data-appearance-scope]')?.addEventListener('change', (event) => {
    if (!setAppearanceScope(event.target.value)) {
      showToast(tr('Не удалось сохранить настройку оформления.', 'Could not save the appearance setting.'));
    }
  });

  globalThis.window?.addEventListener?.('storage', (event) => {
    const userId = Number(serverState?.current_user?.id || 0);
    if (!userId || (event.storageArea && event.storageArea !== localStorage)
      || ![deviceAppearanceKey(userId), pendingAppearanceKey(userId), appearanceRevisionKey(userId)].includes(event.key)) return;
    if (event.key === pendingAppearanceKey(userId) && !readPendingAppearance(userId)) {
      // Another window acknowledged this exact queued choice. Do not let an
      // old timer fall back to publishing this window's previous whole pair.
      appearanceDirty = false;
      window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
    }
    syncAppearanceFromState(serverState.appearance);
  });

  const toggleLocale = () => {
    currentLocale = currentLocale === 'ru' ? 'en' : 'ru';
    try { localStorage.setItem('takt.locale', currentLocale); } catch {}
    applyStaticLocale();
    syncThemeControls();
    syncNativeUpdateUI();
    renderConnectionState(connectionState, { refresh: true });
    syncSoundControl();
    syncTabNotification();
    setAuthMode(authMode);
    profilePopover.hidden = true;
    if (serverState) {
      switchView(currentView);
      clearConversationViewCache();
      renderedChatId = null;
      if (activeChatId) void openChat(activeChatId, true, app.classList.contains('chat-open'));
    }
    if (!mediaPicker.hidden) renderMediaPicker();
    showToast(currentLocale === 'en' ? 'English interface enabled' : 'Русский интерфейс включён');
  };

  const measureStaticCacheBytes = async () => {
    if (!window.caches) return null;
    try {
      const names = (await window.caches.keys()).filter((name) => name.startsWith('takt-static-'));
      let total = 0;
      for (const name of names) {
        const cache = await window.caches.open(name);
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          if (!response) continue;
          const recorded = Number(response.headers.get('x-takt-cache-bytes'));
          total += Number.isFinite(recorded) && recorded >= 0 ? recorded : (await response.blob()).size;
        }
      }
      return total;
    } catch { return null; }
  };

  const refreshCacheSettingsHint = async () => {
    const hint = app.querySelector('[data-cache-settings-hint]');
    const cacheCurrent = app.querySelector('[data-cache-current]');
    if (!hint || !cacheCurrent) return;
    cacheCurrent.textContent = tr('Считаем…', 'Calculating…');
    const native = app.dataset.appShell === 'native';
    const base = native
      ? tr('Лимит медиакэша: 128 МБ на диске и 32 МБ в памяти; быстрые превью — ещё до 16 МБ в памяти. Просроченные файлы удаляются при запуске.', 'Media-cache limit: 128 MB on disk and 32 MB in memory; ready previews use up to another 16 MB in memory. Expired files are removed at startup.')
      : tr('Служебный кэш ограничен 32 МБ; быстрые превью — до 16 МБ в памяти. Дисковым HTTP-кэшем управляет браузер.', 'The static cache is limited to 32 MB; ready previews use up to 16 MB in memory. The browser manages its HTTP disk cache.');
    hint.textContent = base;
    const [estimate, staticCacheBytes, nativeStats] = await Promise.all([
      navigator.storage?.estimate?.().catch(() => null) || null,
      measureStaticCacheBytes(),
      native && typeof window.__TAURI__?.core?.invoke === 'function'
        ? window.__TAURI__.core.invoke('native_cache_stats').catch(() => null)
        : null,
    ]);
    const details = [];
    if (Number.isFinite(Number(estimate?.usage))) details.push(`${tr('Данные сайта сейчас', 'Site data now')}: ${formatSize(Number(estimate.usage))}`);
    if (Number.isFinite(Number(staticCacheBytes))) details.push(`${tr('Служебный кэш', 'Static cache')}: ${formatSize(Number(staticCacheBytes))}`);
    if (Number.isFinite(Number(nativeStats?.diskBytes))) details.push(`${tr('Нативный медиакэш сейчас', 'Native media cache now')}: ${formatSize(Number(nativeStats.diskBytes))}`);
    if (Number.isFinite(Number(nativeStats?.memoryBytes))) details.push(`${tr('В памяти приложения', 'In app memory')}: ${formatSize(Number(nativeStats.memoryBytes))}`);
    if (readyMediaPreviewBytes) details.push(`${tr('Быстрые превью', 'Ready previews')}: ${formatSize(readyMediaPreviewBytes)}`);
    const cacheParts = [staticCacheBytes, nativeStats?.diskBytes, nativeStats?.memoryBytes, readyMediaPreviewBytes]
      .map(Number).filter((value) => Number.isFinite(value) && value >= 0);
    if (cacheParts.length) {
      const totalBytes = cacheParts.reduce((sum, value) => sum + value, 0);
      cacheCurrent.textContent = formatSize(totalBytes);
    } else cacheCurrent.textContent = tr('Недоступно', 'Unavailable');
    hint.textContent = `${details.length ? `${details.join(' · ')}. ` : ''}${base} ${tr('Очистка сохраняет сообщения и черновики.', 'Clearing keeps messages and drafts.')}`;
  };

  const handleAction = (action, target) => {
    if (action === 'pinterest-open' && packagedMac) {
      void openPinterestSpace(target);
      return;
    }
    if (packagedMac && ['pinterest-back', 'pinterest-forward', 'pinterest-reload', 'pinterest-external', 'pinterest-share'].includes(action)) {
      target.disabled = true;
      void window.__TAURI__.core.invoke('pinterest_control', {action: action.slice('pinterest-'.length), rect: null})
        .catch(error => { pinterestStatus.textContent = String(error); }).finally(() => { target.disabled = false; });
      return;
    }
    if (action === 'close-pinterest-share') { pinterestShareDialog.close(); pinterestShareUrl = ''; }
    if (!action) return;
    if (action === 'subscribe-feed') { void subscribeFeed(target.dataset.feedKey); return; }
    if (action === 'open-feed') { void navigateToChat(Number(target.dataset.chatId)); return; }
    if (['reply', 'reply-message', 'menu-reply', 'cancel-reply'].includes(action) && messageInput.disabled) return;
    if (action === 'retry-composer-save') {
      if (localComposerDrafts.get(composerKey(activeChatId))?.pendingItems) void sendMessage();
      else void persistDraft().catch(() => {});
      return;
    }
    if (action === 'load-earlier-messages') { revealEarlierMessages(); return; }
    if (action === 'load-later-messages') { void loadLaterHistory(Number(activeChatId)); return; }
    if (action === 'jump-to-bottom') {
      if (conversationCache.get(Number(activeChatId))?.focus_message_id) {
        sourceResultsContext = null;
        void openChat(activeChatId, false, true, true, 0);
      } else scrollConversationToEnd(true);
      return;
    }
    if (action === 'mobile-back') closeActiveConversation();
    if (action === 'search') openSearch();
    if (action === 'search-chat') openSearch(activeChatId);
    if (action === 'shared-materials') openShared();
    if (action === 'peer-shared-materials') { peerProfileDialog.close(); openShared(Number(target.dataset.sharedChatId)); }
    if (action === 'latest-messages') { sourceResultsContext = null; void openChat(activeChatId, false, true, true, 0); }
    if (action === 'return-to-results' && sourceResultsContext?.kind === 'shared') openShared();
    if (action === 'return-to-results' && sourceResultsContext?.kind === 'search') openSearch();
    if (action === 'new-chat') { newChatForm.reset(); app.querySelector('[data-group-title]').hidden = true; openAppDialog(newChatDialog); window.setTimeout(() => peopleInput.focus(), 30); }
    if (action === 'close-new-chat') newChatDialog.close();
    if (action === 'set-theme') {
      globalThis.TaktCustomAppearance?.clearTheme?.();
      setTheme(target.dataset.themeChoice || target.dataset.mobileThemeChoice);
    }
    if (action === 'set-message-color') setMessageColor(target.dataset.messageColorChoice);
    if (action === 'set-launcher-icon') setLauncherIcon(target.dataset.launcherIconChoice);
    if (action === 'theme') {
      profilePopover.hidden = true;
      setThemePickerOpen(true);
      themeChoices.find((choice) => choice.classList.contains('is-active'))?.focus({ preventScroll: true });
    }
    if (action === 'profile') {
      closeFloatingMenus(); togglePopover(profilePopover);
      if (!profilePopover.hidden && event.detail === 0) profilePopover.querySelector('button')?.focus({ preventScroll: true });
    }
    if (action === 'close-profile-popover') profilePopover.hidden = true;
    if (action === 'clear-cache') {
      target.disabled = true;
      void (async () => {
        clearReadyMediaPreviews(); videoThumbnailCache.clear();
        if (window.caches) {
          const names = await caches.keys();
          await Promise.all(names.filter(name => name.startsWith('takt-static-')).map(name => caches.delete(name)));
        }
        await requestOutboxJson('/api/cache/clear', { method: 'POST' });
        await refreshCacheSettingsHint();
        showToast(tr('Кэш очищен. Сообщения и черновики сохранены.', 'Cache cleared. Messages and drafts are kept.'));
      })().catch(error => showToast(error.message)).finally(() => { target.disabled = false; });
    }
    if (action === 'settings') {
      void refreshCacheSettingsHint();
      closeFloatingMenus(); openAppDialog(settingsDialog);
    }
    if (action === 'close-settings') settingsDialog.close();
    if (action === 'install-app') void installApp();
    if (action === 'profile-settings') openProfileSettings();
    if (action === 'open-own-profile') openProfileSettings();
    if (action === 'trash') openTrash();
    if (action === 'close-trash') trashDialog.close();
    if (action === 'close-profile-settings') { clearProfilePreviewUrl(); profileDialog.close(); }
    if (action === 'choose-profile-avatar') profileAvatarInput.click();
    if (action === 'view-profile-avatar') openStandaloneMedia({
      trigger: profileAvatarPreview,
      url: profilePreviewUrl || serverState?.current_user?.avatar,
      title: tr('Фотография профиля', 'Profile photo'),
      download: `${serverState?.current_user?.username || 'profile'}-avatar`,
    });
    if (action === 'close-avatar-crop') closeAvatarCrop();
    if (action === 'apply-avatar-crop') void applyAvatarCrop();
    if (action === 'remove-profile-avatar') void removeProfileAvatar();
    if (action === 'language') toggleLocale();
    if (action === 'sessions') void openSessions();
    if (action === 'account-security') { settingsDialog.close(); void accountSecurityUI?.open(); }
    if (action === 'privacy') { openAppDialog(privacyDialog); }
    if (action === 'close-privacy') privacyDialog.close();
    if (action === 'privacy-sessions') { privacyDialog.close(); void openSessions(); }
    if (action === 'export') void exportData();
    if (action === 'notifications') { closeFloatingMenus(); void openNotificationSettings(); }
    if (action === 'retry-notification-device') void refreshOpenNotificationStatus();
    if (action === 'retry-notification-settings') void loadNotificationPreferences();
    if (action === 'notification-sounds') globalThis.TaktNotificationSounds?.open({app, openDialog: openAppDialog, tr, icon: iconMarkup, notify: showToast});
    if (action === 'sounds') {
      soundsEnabled = !soundsEnabled;
      try { localStorage.setItem('takt.sounds', soundsEnabled ? 'on' : 'off'); } catch {}
      syncSoundControl(); unlockSounds();
      if (soundsEnabled) playSound('incoming');
    }
    if (action === 'retry-connection') void checkConnection({interactive: true});
    if (action === 'copy-diagnostics') {
      const info = JSON.stringify({ web: app.dataset.release, shell: nativeUpdateState()?.installed_version || (document.documentElement.dataset.appShell === 'native' ? 'unknown' : 'browser'), platform: navigator.userAgentData?.platform || navigator.platform, connection: connectionState, nativeConnection: window.taktNativeConnectionInfo || null, viewport: `${window.innerWidth}×${window.innerHeight}` }, null, 2);
      void Promise.resolve().then(() => navigator.clipboard.writeText(info)).then(() => showToast(tr('Техническая информация скопирована', 'Technical information copied'))).catch(() => showToast(tr('Не удалось скопировать информацию', 'Could not copy information')));
    }
    if (action === 'retry-startup') {
      clientDatabases.forEach((database) => database.close());
      window.location.reload();
    }
    if (action === 'reload-app') {
      if (app.classList.contains('is-updating')) return;
      app.classList.add('is-updating');
      const updateButtons = [...app.querySelectorAll('[data-action="reload-app"]')];
      updateButtons.forEach(button => { button.disabled = true; button.setAttribute('aria-label', tr('Сохраняем и обновляем…', 'Saving and updating…')); });
      showToast(tr('Сохраняем черновик и обновляем приложение…', 'Saving your draft and updating…'));
      void new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))).then(() => waitForClientOperation(persistDraft())).then(() => {
        realtimeRunning = false;
        realtimeAbort?.abort();
        window.location.reload();
      }).catch((error) => { app.classList.remove('is-updating'); updateButtons.forEach(button => { button.disabled = false; }); syncNativeUpdateUI(); showComposerSaveError(error); showToast(tr('Перед обновлением нужно сохранить черновик. Нажмите «Повторить».', 'Save the draft before updating. Press Retry.')); });
    }
    if (action === 'native-update') openNativeUpdate();
    if (action === 'close-native-update') nativeUpdateDialog.close();
    if (action === 'apply-native-update') {
      const state = nativeUpdateState();
      if (state) {
        const view = nativeUpdatePresentation(state);
        if (!view.busy) {
          if (view.action === 'download') nativeUpdateBridge().downloadUpdate();
          else if (view.action === 'install') nativeUpdateBridge().installUpdate();
          else checkNativeAppUpdate(true);
        }
      } else if (packagedDesktop && ['downloads', 'desktop-check'].includes(target.dataset.updateAction) && desktopUpdateState.status === 'manual') {
        target.disabled = true;
        void openDesktopDownload().catch(() => showToast(tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.'))).finally(() => { target.disabled = false; });
      } else if (packagedDesktop && target.dataset.updateAction === 'downloads') {
        target.disabled = true;
        void openDesktopDownload().catch(() => showToast(tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.'))).finally(() => { target.disabled = false; });
      } else if (packagedDesktop) void checkDesktopAppUpdate();
    }
    if (action === 'open-peer-profile') {
      const messageId = target.dataset.profileMessageId;
      openPeerProfile(messageId ? messagesById.get(String(messageId)) : null);
    }
    if (action === 'view-peer-avatar') openStandaloneMedia({
      trigger: peerProfileAvatar,
      url: peerProfileUser?.avatar,
      title: peerProfileUser?.display_name || tr('Фотография профиля', 'Profile photo'),
      download: `${peerProfileUser?.username || 'profile'}-avatar`,
    });
    if (action === 'close-peer-profile') peerProfileDialog.close();
    if (action === 'peer-profile-retry') void loadPeerProfilePreview();
    if (action === 'peer-profile-write') {
      const chatId = Number(peerProfileWrite.dataset.peerChatId);
      if (chatId && serverState?.chats.some(chat => Number(chat.id) === chatId && !chat.trashed_at && !chat.removed_at)) {
        peerProfileDialog.close();
        if (chatId === Number(activeChatId)) messageInput.focus({preventScroll: true});
        else void navigateToChat(chatId);
      }
    }
    if (action === 'toggle-block') void togglePeerBlock();
    if (action === 'close-forward') { forwardDialog.close(); forwardMessage = null; }
    if (action === 'close-notifications') notificationsDialog.close();
    if (action === 'notification-toggle') {
      void toggleDeviceNotifications();
    }
    if (action === 'notification-test') {
      notificationTest.disabled = true;
      const operation = nativeFcmSupported()
        ? requestNotificationJson('/api/push/native/test', { method: 'POST', body: JSON.stringify({}) })
        : nativeNotificationsSupported()
          ? showNativeNotification(tr('Такт', 'Takt'), tr('Тестовое уведомление работает', 'Test notification works'))
        : currentPushSubscription().then((subscription) => requestNotificationJson('/api/push/test', {
          method: 'POST', body: JSON.stringify({ endpoint: subscription?.endpoint || '' }),
        }));
      void requireNotificationTestDelivery(operation).then(() => showToast(tr('Тестовое уведомление и звук проверены', 'Test notification and sound checked'), { tone: 'success' }))
        .catch((error) => showToast(error.message)).finally(() => { notificationTest.disabled = notificationDeviceState !== 'enabled'; });
    }
    if (action === 'switch-account') {
      if (accountSwitchPending || outboxSessionPaused) return;
      cancelVoiceRecording();
      void waitForClientOperation(persistDraft()).then(() => {
        accountSwitchPending = true;
        profilePopover.hidden = true;
        if (settingsDialog.open) settingsDialog.close();
        setAuthMode('login'); authForm.reset();
        app.querySelector('[data-renew-session]').hidden = true;
        app.querySelector('[data-auth-submit]').hidden = false;
        app.querySelector('[data-cancel-account-switch]').hidden = false;
        showAuth();
        window.setTimeout(() => authForm.elements.username.focus(), 30);
      }).catch((error) => showToast(error.message));
    }
    if (action === 'cancel-account-switch' && accountSwitchPending) {
      accountSwitchPending = false;
      app.querySelector('[data-cancel-account-switch]').hidden = true;
      authForm.reset(); hideAuth();
      if (serverState) void startupCache?.save(serverState).catch(() => {});
      outboxSessionPaused = false; scheduleOutboxFlush();
    }
    if (action === 'logout') {
      if (outboxSessionPaused && !cachedStartupPending) return;
      cancelVoiceRecording();
      clearReadyMediaPreviews(); revealedSpoilers.clear();
      outboxSessionPaused = true;
      activeUploadRequests.forEach(request => request.abort());
      if (currentCall) void endCurrentCall();
      void waitForClientOperation(persistDraft()).then(async () => {
        if (hostedAuth) { window.location.href = '/signout-with-chatgpt?return_to=/'; return; }
        await requestOutboxJson('/api/auth/logout', { method: 'POST' });
        if (nativeFcmSupported()) {
          nativeFcmBridge()?.clearRegistration?.();
          setStoredNativeFcmToken('');
        }
        ++searchRequestToken; searchController?.abort(); searchController = null; window.clearTimeout(searchTimer); searchTimer = 0;
        ++sharedRequestToken; sharedController?.abort(); sharedController = null;
        for (const dialog of app.querySelectorAll('dialog[open]')) {
          if (dialog !== authDialog) dialog.close();
        }
        suspendYoutubePlayback();
        retainedSearch = retainedShared = null; searchResults.replaceChildren(); sharedResults.replaceChildren();
        realtimeRunning = false; realtimeAbort?.abort(); resetStateSynchronization();
        serverState = null; csrfToken = ''; void syncAppBadge(0); ++favoriteRequestToken; favoriteLoadPromise = null;
        appearanceSyncUserId = null; appearanceDirty = false; appearanceSaveRunning = false;
        window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
        clearConversationViewCache(); conversationCache.clear(); conversationRenderStart.clear(); conversationWindows.clear(); conversationDirty.clear(); mediaDimensionCache.clear(); conversationCacheUserId = null;
        ++favoritesAccountVersion; favoriteMutations.clear();
        favoriteMedia.clear(); favoritesLoaded = false; favoritesUserId = null;
        optimisticMessagesByChat.clear(); outboxOperationsByChat.clear(); pendingSendsByChat.clear(); renderedChatId = null;
        composerAttachmentDrafts.forEach((attachments) => attachments.forEach(releaseComposerAttachment)); composerAttachmentDrafts.clear();
        localComposerDrafts.clear(); composerHydratedUserId = null; ++composerRestoreToken;
        profilePopover.hidden = true;
        setAuthMode('login'); authForm.reset();
        accountSwitchPending = false;
        app.querySelector('[data-cancel-account-switch]').hidden = true;
        app.querySelector('[data-renew-session]').hidden = true;
        app.querySelector('[data-auth-submit]').hidden = false;
        showAuth();
      }).catch((error) => { outboxSessionPaused = cachedStartupPending; scheduleOutboxFlush(); showToast(error.message); });
    }
    if (action === 'renew-session') void requestJson('/api/sessions/renew', { method: 'POST' }).then(async () => { resetStateSynchronization(); app.querySelector('[data-renew-session]').hidden = true; app.querySelector('[data-auth-submit]').hidden = false; hideAuth(); await bootAuthenticated(); }).catch((error) => { authError.textContent = error.message; authError.hidden = false; });
    if (action === 'demo-login') void requestJson('/api/auth/demo', { method: 'POST' }).then(async (data) => { resetStateSynchronization(); csrfToken = data.csrf_token || ''; hideAuth(); await bootAuthenticated(); }).catch((error) => { authError.textContent = error.message; authError.hidden = false; });
    if (action === 'reply') {
      const card = target.closest('.inbox-card');
      const item = serverState?.inbox.find((candidate) => candidate.id === Number(card?.dataset.inboxId));
      if (card?.dataset.chatId) {
        void navigateToChat(Number(card.dataset.chatId)).then(() => showReplyTarget({
          id: item?.message_id, body: item?.body, sender: item?.title,
        }));
      }
    }
    if (action === 'reply-message') {
      const row = target.closest('.message-row');
      const message = messagesById.get(String(row?.dataset.messageId || ''));
      showReplyTarget(message || { id: row?.dataset.messageId, body: row?.dataset.messageBody, sender: row?.dataset.messageSender });
    }
    if (action === 'jump-reply') {
      const replyId = String(target.closest('[data-reply-id]')?.dataset.replyId || '');
      if (replyId) void jumpToReplySource(replyId, target.closest('[data-reply-id]'));
    }
    if (action === 'toggle-reply-preview') {
      const expanded = replying.classList.toggle('is-expanded');
      target.setAttribute('aria-expanded', String(expanded));
      target.textContent = expanded ? tr('Свернуть', 'Collapse') : tr('Развернуть', 'Expand');
    }
    if (action === 'cancel-reply') { clearReply(); syncComposerState(); scheduleDraftSave(); }
    if (action === 'later') openLater(target);
    if (action === 'restore') {
      const id = Number(target.closest('.inbox-card')?.dataset.inboxId);
      if (id) void updateInbox(id, 'active').then(() => loadState(true)).then(() => showToast(tr('Сообщение возвращено во входящие', 'Message returned to Inbox'))).catch((error) => showToast(error.message));
    }
    if (action === 'done') void markDone(target);
    if (action === 'clear-all') {
      const activeIds = (serverState?.inbox || []).filter((item) => item.status === 'active').map((item) => item.id);
      list.querySelectorAll('.inbox-card').forEach((card) => card.classList.add('is-resolving'));
      void Promise.all(activeIds.map((id) => updateInbox(id, 'done')))
        .then(() => loadState(true)).then(() => showToast(tr('Все входящие разобраны', 'All inbox messages are handled'))).catch((error) => {
          list.querySelectorAll('.inbox-card').forEach((card) => card.classList.remove('is-resolving'));
          showToast(error.message);
        });
    }
    if (action === 'attach') { dismissMobileKeyboard(); hidePopover(mediaPicker); togglePopover(attachmentPopover); }
    if (action === 'emoji') mediaPicker.hidden || mediaPicker.dataset.closing === 'true' ? openMediaPicker('emoji') : hidePopover(mediaPicker);
    if (action === 'media-picker') openMediaPicker('gif');
    if (action === 'send') void sendMessage();
    if (action === 'retry-message') {
      const row = target.closest('.message-row');
      if (row?.dataset.outboxClientId) { void retryOutboxItem(row.dataset.outboxClientId); return; }
      const chatId = Number(row?.dataset.chatId);
      const body = row?.dataset.retryBody || '';
      if (chatId && body) {
        failedSendsByChat.set(chatId, (failedSendsByChat.get(chatId) || []).filter((message) => String(message.id) !== row.dataset.messageId));
        row.remove();
        const replyId = Number(row.dataset.retryReplyId) || null;
        const reply = replyId ? { id: replyId, sender: row.dataset.retryReplySender || '', body: row.dataset.retryReplyBody || '' } : null;
        messageInput.value = body; replyTarget = reply; activeChatId = chatId; void sendMessage();
      }
    }
    if (action === 'cancel-outbox') {
      const clientId = target.closest('.message-row')?.dataset.outboxClientId;
      if (clientId) void cancelOutboxItem(clientId);
    }
    if (action === 'message-menu') openMessageMenu(target);
    if (action === 'chat-card-menu') {
      if (!chatCardMenu.hidden && Number(menuChatId) === Number(target.dataset.chatId)) closeChatCardMenu();
      else openChatCardMenu(target);
    }
    if (action === 'discard-failed-message') {
      const row = target.closest('.message-row');
      if (row?.dataset.outboxClientId) { void discardOutboxItem(row.dataset.outboxClientId); return; }
      const chatId = Number(row?.dataset.chatId || activeChatId);
      failedSendsByChat.set(chatId, (failedSendsByChat.get(chatId) || []).filter((message) => String(message.id) !== row?.dataset.messageId));
      row?.remove();
      if (chatId) void openChat(chatId, true, false);
    }
    if (action === 'open-card-chat') { const chatId = Number(menuChatId); closeChatCardMenu(); if (chatId) void navigateToChat(chatId); }
    if (action === 'open-card-profile') {
      const chat = serverState?.chats.find((item) => Number(item.id) === Number(menuChatId));
      closeChatCardMenu();
      if (chat?.kind === 'direct') openPeerProfile(null, chat);
    }
    if (action === 'mark-chat-unread') {
      const chatId = Number(menuChatId); closeChatCardMenu();
      if (chatId) void requestJson(`/api/chats/${chatId}/unread`, { method: 'POST' }).then(() => {
        manuallyUnreadChats.add(chatId);
        typingReadConfirmed.delete(`${Number(serverState?.current_user?.id)}:${chatId}`);
        const chat = serverState?.chats.find((item) => Number(item.id) === chatId);
        if (chat) chat.unread_count = Math.max(1, Number(chat.unread_count || 0));
        void syncAppBadge();
        syncTabNotification();
        if (currentView === 'chats') renderChats();
        showToast(tr('Диалог отмечен непрочитанным', 'Chat marked as unread'));
      }).catch((error) => showToast(error.message));
    }
    if (action === 'trash-chat') { const chatId = Number(menuChatId); if (chatId) void moveChatToTrash(chatId); }
    if (action === 'restore-chat') { const chatId = Number(target.closest('[data-trash-chat-id]')?.dataset.trashChatId); if (chatId) void restoreTrashedChat(chatId); }
    if (action === 'delete-chat-permanently') { const chatId = Number(target.closest('[data-trash-chat-id]')?.dataset.trashChatId); if (chatId) void deleteTrashedChat(chatId); }
    if (action === 'menu-reply') {
      const message = messagesById.get(String(menuMessage?.id));
      const selected = menuReplySelection;
      closeFloatingMenus(); menuReplySelection = null;
      if (selected && (selected.body !== message?.body || selected.chatId !== Number(activeChatId) || selected.userId !== Number(serverState?.current_user?.id))) {
        showToast(tr('Сообщение изменилось. Выделите нужный текст ещё раз.', 'The message changed. Select the text again.')); return;
      }
      if (message) { showReplyTarget({...message, quote: selected?.quote || ''}); scheduleDraftSave(); }
    }
    if (action === 'menu-forward') { if (menuMessage) openForwardDialog(menuMessage); closeFloatingMenus(); }
    if (action === 'menu-later') { openLater(target); closeFloatingMenus(); }
    if (action === 'menu-copy') { if (menuMessage) void copyMessageToClipboard(menuMessage); closeFloatingMenus(); }
    if (action === 'menu-pin' && menuMessage) {
      void updatePinnedMessage(menuMessage, !pinnedMessageIds.has(String(menuMessage.id)));
    }
    if (action === 'open-pinned-list') {
      if (activePinnedMessages.length && activeChatId) {
        pinnedListDialog.dataset.chatId = String(activeChatId);
        renderPinnedList();
        openAppDialog(pinnedListDialog);
      }
    }
    if (action === 'jump-pinned-message') {
      const messageId = Number(target.dataset.messageId);
      if (Number(pinnedListDialog.dataset.chatId) === Number(activeChatId)
          && activePinnedMessages.some((item) => Number(item.id) === messageId)) {
        pinnedListDialog.close();
        void jumpToReplySource(messageId, target);
      }
    }
    if (action === 'unpin-current-message') {
      const messageId = Number(pinnedMessageBar.dataset.messageId);
      const message = activePinnedMessages.find((item) => Number(item.id) === messageId);
      if (message) void updatePinnedMessage(message, false);
    }
    if (action === 'menu-report') openReportMessage();
    if (action === 'menu-favorite' && menuMessage?.media?.provider_id) {
      const stored = favoriteMedia.get(mediaFavoriteKey(menuMessage.media));
      const item = stored || favoriteItem(menuMessage.media);
      closeFloatingMenus(); void toggleMediaFavorite(item);
    }
    if (action === 'menu-edit') openEditMessage();
    if (action === 'inline-edit-cancel') cancelInlineMessageEdit({ restoreFocus: true });
    if (action === 'menu-delete') void deleteSelectedMessage();
    if (action === 'transcript') { const transcript = target.parentElement.querySelector('[data-transcript]'); transcript.hidden = !transcript.hidden; target.setAttribute('aria-expanded', String(!transcript.hidden)); target.textContent = transcript.hidden ? tr('Показать расшифровку', 'Show transcript') : tr('Скрыть расшифровку', 'Hide transcript'); }
    if (action === 'chat-menu') { headerMenu.hidden ? positionPopover(headerMenu, target) : hidePopover(headerMenu); }
    if (action === 'summary' || action === 'refresh-summary') void openSummary();
    if (action === 'group-info') void openGroup();
    if (action === 'call') { if (currentCall) openAppDialog(callDialog); else configureCallDialog(null, false, true); }
    if (action === 'toggle-call-audio') toggleCallTrack('audio');
    if (action === 'toggle-call-video') toggleCallTrack('video');
    if (action === 'video-call') { closeFloatingMenus(); if (currentCall) openAppDialog(callDialog); else configureCallDialog(null, false, true); }
    if (action === 'start-audio-call') void startOutgoingCall('audio');
    if (action === 'start-video-call') void startOutgoingCall('video');
    if (action === 'accept-call') void acceptIncomingCall();
    if (action === 'end-call') void endCurrentCall();
    if (action === 'close-summary') summaryDialog.close();
    if (action === 'close-group') groupDialog.close();
    if (action === 'close-report') { reportingMessage = null; reportDialog.close(); }
    if (action === 'youtube-settings') {
      closeFloatingMenus();
      youtubeSetting.value = readYoutubeChoice();
      youtubeSettingsStatus.textContent = '';
      openAppDialog(youtubeSettings);
    }
    if (action === 'close-sessions') sessionsDialog.close();
    if (action === 'close-media-viewer') closeMediaViewer();
    if (action === 'viewer-previous') navigateMediaViewer(-1);
    if (action === 'viewer-next') navigateMediaViewer(1);
    if (action === 'viewer-favorite') { const item = viewerFavoriteItem(); if (item) void toggleMediaFavorite(item); }
    if (action === 'viewer-download') void downloadViewerMedia();
    if (action === 'viewer-toggle-play') toggleViewerVideoPlayback();
    if (action === 'viewer-toggle-mute') { mediaViewerVideo.muted = !mediaViewerVideo.muted; syncViewerVideoControls(); }
    if (action === 'viewer-video-retry') void viewerVideoPlayback?.retry();
    if (action === 'viewer-video-fullscreen') openViewerVideoFullscreen();
    if (action === 'create-invite') void requestJson(`/api/chats/${activeChatId}/invites`, { method: 'POST' }).then((data) => navigator.clipboard.writeText(`${location.origin}${data.url}`).then(() => {
      showToast(tr('Приглашение скопировано', 'Invite link copied'));
      if (groupDialog.open) void loadGroupModeration();
    })).catch((error) => showToast(error.message));
    if (action === 'leave-group') {
      if (window.confirm(tr('Выйти из этой группы?', 'Leave this group?'))) void requestJson(`/api/chats/${activeChatId}/members/${serverState.current_user.id}`, { method: 'DELETE' }).then(async () => { groupDialog.close(); activeChatId = null; await bootAuthenticated(); showToast(tr('Вы вышли из группы', 'You left the group')); }).catch((error) => showToast(error.message));
    }
  };

  const isSwipeGeneratedPreviewClick = (event, row) => Boolean(mobileLayoutPreference.matches
    && event.detail !== 0 && row && messagePointerGesture?.row === row && messagePointerGesture.moved);

  app.addEventListener('click', (event) => {
    const cancelPreparation = event.target.closest('[data-cancel-composer-preparation]');
    if (cancelPreparation) {
      const preparation = composerPreparationStates.get(composerKey(activeChatId));
      if (preparation) {
        preparation.cancelled = true;
        cancelPreparation.disabled = true;
        cancelPreparation.textContent = tr('Отменяем…', 'Cancelling…');
      }
      return;
    }
    const moveAttachment = event.target.closest('[data-move-composer-attachment]');
    if (moveAttachment) {
      if (messageInput.disabled) return;
      const attachments = [...composerDraftAttachments()];
      const from = attachments.findIndex(item => item.id === moveAttachment.dataset.moveComposerAttachment);
      const to = from + Number(moveAttachment.dataset.direction);
      if (from >= 0 && to >= 0 && to < attachments.length) {
        [attachments[from], attachments[to]] = [attachments[to], attachments[from]];
        composerAttachmentDrafts.set(Number(activeChatId), attachments);
        renderComposerAttachments(); void persistDraft().catch(() => {});
        const moved = [...app.querySelectorAll('[data-move-composer-attachment]')].find(button => button.dataset.moveComposerAttachment === moveAttachment.dataset.moveComposerAttachment && !button.disabled);
        moved?.focus({ preventScroll: true });
      }
      return;
    }
    const composerPreview = event.target.closest('[data-preview-composer-attachment]');
    if (composerPreview) {
      const attachment = composerDraftAttachments().find(item => item.id === composerPreview.dataset.previewComposerAttachment);
      if (attachment?.kind === 'image') {
        const url = URL.createObjectURL(attachment.file);
        openStandaloneMedia({ trigger: composerPreview, url, title: attachment.file.name || tr('Изображение', 'Image'), download: attachment.file.name });
        viewerItems[0].ownedPreviewUrl = url;
      }
      return;
    }
    const spoilerToggle = event.target.closest('[data-toggle-spoiler]');
    if (spoilerToggle) {
      if (messageInput.disabled || composerPreparationStates.has(composerKey(activeChatId))) return;
      const attachment = composerDraftAttachments().find(item => item.id === spoilerToggle.dataset.toggleSpoiler);
      if (attachment) { attachment.spoiler = !attachment.spoiler; renderComposerAttachments(); void persistDraft().catch(() => {}); }
      return;
    }
    const removeComposerAttachment = event.target.closest('[data-remove-composer-attachment]');
    if (removeComposerAttachment) {
      if (messageInput.disabled) return;
      const chatId = Number(activeChatId);
      const attachments = composerDraftAttachments(chatId);
      const removed = attachments.find((attachment) => attachment.id === removeComposerAttachment.dataset.removeComposerAttachment);
      if (removed) releaseComposerAttachment(removed);
      const remaining = attachments.filter((attachment) => attachment !== removed);
      if (remaining.length) composerAttachmentDrafts.set(chatId, remaining); else composerAttachmentDrafts.delete(chatId);
      renderComposerAttachments(chatId);
      void persistDraft(chatId).catch(() => {});
      return;
    }
    const forwardTarget = event.target.closest('[data-forward-chat-id]');
    if (forwardTarget) { void forwardToChat(Number(forwardTarget.dataset.forwardChatId)); return; }
    const favoriteButton = event.target.closest('.giphy-favorite[data-favorite-id]');
    if (favoriteButton) {
      const item = favoriteItemFromControl(favoriteButton);
      if (item) void toggleMediaFavorite(item);
      return;
    }
    const swipedPreview = event.target.closest('[data-open-media], a.message-link-preview');
    const swipedPreviewRow = swipedPreview?.closest('.message-row[data-message-id]');
    if (isSwipeGeneratedPreviewClick(event, swipedPreviewRow)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const mediaTrigger = event.target.closest('[data-open-media]');
    if (mediaTrigger) {
      const mediaRow = mediaTrigger.closest('.message-row[data-message-id]');
      // A horizontal reply gesture can start on the media preview itself. Do
      // not let the compatibility click emitted after that drag open it.
      if (isSwipeGeneratedPreviewClick(event, mediaRow)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (mediaTrigger.dataset.mediaKind === 'video' && mediaTrigger.closest('.message-row') && !mobileLayoutPreference.matches) {
        const url = safeInlineVideoUrl(new URL(mediaTrigger.dataset.mediaUrl, window.location.href).href);
        if (url) { clearYoutubePlayer(); playYoutubeCard(mediaTrigger.closest('figure') || mediaTrigger, url, true); }
      } else openMediaViewer(mediaTrigger);
      return;
    }
    const summarySource = event.target.closest('[data-summary-message-id]');
    if (summarySource) {
      const chatId = Number(summarySource.dataset.chatId); const messageId = Number(summarySource.dataset.summaryMessageId);
      if (!Number.isSafeInteger(chatId) || chatId <= 0 || !Number.isSafeInteger(messageId) || messageId <= 0) return;
      summaryDialog.close();
      void openChat(chatId, false, true, true, messageId).then((payload) => {
        if (!payload || Number(activeChatId) !== chatId) return;
        const row = messageArea.querySelector(`[data-message-id="${messageId}"]`);
        focusConversationMessage(row);
      });
      return;
    }
    const reaction = event.target.closest('[data-message-reaction]');
    if (reaction) {
      const messageId = Number(reaction.dataset.messageId || menuMessage?.id);
      if (messageId) void toggleReaction(messageId, reaction.dataset.messageReaction);
      closeFloatingMenus(); return;
    }
    const tappedMessage = event.target.closest('.message-bubble-stack')?.closest('.message-row[data-message-id]');
    const messageControl = event.target.closest('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]');
    const continuingMobileTap = Boolean(pendingMobileMessageTap && tappedMessage && pendingMobileMessageTap.row === tappedMessage
      && Date.now() - pendingMobileMessageTap.at < 350
      && Math.hypot(event.clientX - pendingMobileMessageTap.x, event.clientY - pendingMobileMessageTap.y) < 24);
    if (mobileLayoutPreference.matches && tappedMessage
      && !tappedMessage.matches('.is-system, .is-deleted, .is-pending, .is-failed')
      && !messageControl && (!hasSelectedTextWithin(tappedMessage) || continuingMobileTap)
      && (!messagePointerGesture || (messagePointerGesture.row === tappedMessage && !messagePointerGesture.moved
        && Date.now() - messagePointerGesture.startedAt < 500))) {
      event.preventDefault();
      event.stopPropagation();
      if (continuingMobileTap) {
        cancelPendingMobileMessageTap();
        clearMobileMessageSelection();
        const messageId = Number(tappedMessage.dataset.messageId);
        const message = messagesById.get(String(messageId));
        if (message && !message.reactions?.some((reaction) => reaction.emoji === '❤️' && reaction.mine)) {
          void toggleReaction(messageId, '❤️');
        }
        return;
      }
      cancelPendingMobileMessageTap();
      pressMobileMessage(tappedMessage);
      const tap = { row: tappedMessage, x: event.clientX, y: event.clientY, at: Date.now(), chatId: activeChatId, timer: 0 };
      tap.timer = window.setTimeout(() => {
        if (pendingMobileMessageTap !== tap) return;
        pendingMobileMessageTap = null;
        clearMobileMessagePress();
        if (activeChatId === tap.chatId && messageArea.contains(tap.row)) openMessageMenu(tap.row, { x: tap.x, y: tap.y });
      }, 350);
      pendingMobileMessageTap = tap;
      return;
    }
    const reportAction = event.target.closest('[data-report-action]');
    if (reportAction) {
      const reportId = Number(reportAction.dataset.reportId);
      const action = reportAction.dataset.reportAction;
      if (action === 'remove_message' && !window.confirm(tr('Скрыть сообщение для всех участников группы?', 'Hide the message for everyone in the group?'))) return;
      reportAction.disabled = true;
      void requestJson(`/api/reports/${reportId}`, { method: 'PATCH', body: JSON.stringify({ action }) }).then(async () => {
        await loadGroupModeration();
        if (action === 'remove_message' && activeChatId) await openChat(activeChatId, true, false);
        showToast(action === 'remove_message' ? tr('Сообщение скрыто', 'Message hidden') : tr('Жалоба закрыта', 'Report closed'));
      }).catch((error) => { reportAction.disabled = false; showToast(error.message); });
      return;
    }
    const inviteAction = event.target.closest('[data-invite-action]');
    if (inviteAction) {
      if (inviteAction.dataset.inviteAction === 'copy') {
        void navigator.clipboard.writeText(inviteAction.dataset.inviteUrl).then(() => showToast(tr('Приглашение скопировано', 'Invite link copied'))).catch(() => showToast(tr('Не удалось скопировать ссылку', 'Could not copy the link')));
      } else if (window.confirm(tr('Отозвать эту ссылку-приглашение?', 'Revoke this invite link?'))) {
        inviteAction.disabled = true;
        void requestJson(`/api/chats/${activeChatId}/invites/${inviteAction.dataset.inviteToken}`, { method: 'DELETE' })
          .then(loadGroupModeration).then(() => showToast(tr('Приглашение отозвано', 'Invite revoked')))
          .catch((error) => { inviteAction.disabled = false; showToast(error.message); });
      }
      return;
    }
    const memberAction = event.target.closest('[data-member-action]');
    if (memberAction) {
      const memberId = Number(memberAction.dataset.memberId);
      const method = memberAction.dataset.memberAction === 'role' ? 'PATCH' : 'DELETE';
      const body = method === 'PATCH' ? JSON.stringify({ role: memberAction.dataset.memberRole }) : undefined;
      void requestJson(`/api/chats/${activeChatId}/members/${memberId}`, { method, body }).then((payload) => {
        if (method === 'PATCH') renderMembers(payload); else return requestJson(`/api/chats/${activeChatId}/members`).then(renderMembers);
        return null;
      }).catch((error) => showToast(error.message));
      return;
    }
    const sessionButton = event.target.closest('[data-session-id]');
    if (sessionButton) { void requestJson(`/api/sessions/${sessionButton.dataset.sessionId}`, { method: 'DELETE' }).then(openSessions).catch((error) => showToast(error.message)); return; }
    const viewButton = event.target.closest('[data-view]');
    const pinterestChat = event.target.closest('[data-pinterest-chat-id]');
    if (pinterestChat) { void addPinterestToDraft(Number(pinterestChat.dataset.pinterestChatId)); return; }
    if (viewButton) { if (pinterestActive) closePinterestSpace(); switchView(viewButton.dataset.view); }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      currentInboxFilter = filter.dataset.filter;
      renderInbox();
      animateCollection(list);
    }
    const chatCard = event.target.closest('.inbox-card[data-chat-id], .view-card[data-chat-id], button[data-chat-id]');
    if (chatCard && !event.target.closest('[data-action]')) {
      if (searchDialog.open) searchDialog.close();
      void navigateToChat(Number(chatCard.dataset.chatId));
    }
    const actionTarget = event.target.closest('[data-action]');
    handleAction(actionTarget?.dataset.action, actionTarget);
    const authTab = event.target.closest('[data-auth-mode]');
    if (authTab) setAuthMode(authTab.dataset.authMode);
    const hint = event.target.closest('[data-search-kind]');
    if (hint) {
      const filter = searchFilters.find(field => field.dataset.searchFilter === 'kind');
      filter.value = filter.value === hint.dataset.searchKind ? 'all' : hint.dataset.searchKind;
      syncSearchControls(); void renderSearch(globalSearch.value);
    }
    const laterOption = event.target.closest('[data-later-option]');
    if (laterOption) {
      const note = app.querySelector('[data-later-note]').value.trim();
      const reminder = reminderFromOption(laterOption);
      if (!reminder) { showToast(tr('Не удалось определить время напоминания', 'Could not determine the reminder time')); return; }
      laterDialog.close();
      const operation = pendingInboxId
        ? updateInbox(pendingInboxId, 'later', note, reminder.remindAt)
        : requestJson(`/api/messages/${pendingLaterMessageId}/later`, { method: 'POST', body: JSON.stringify({ note, remind_at: reminder.remindAt }) });
      void operation
        .then(() => loadState(true)).then(() => showToast(`${tr('Вернём во входящие', 'Back to Inbox')}: ${reminder.label}`)).catch((error) => showToast(error.message));
      pendingInboxId = null; pendingLaterMessageId = null;
    }
    const attachment = event.target.closest('[data-attachment]');
    if (attachment) {
      attachmentPopover.hidden = true;
      if (attachment.dataset.attachment === 'voice') void startRecording();
      else {
        dismissMobileKeyboard();
        fileInput.dataset.asFile = String(attachment.dataset.attachment === 'file');
        fileInput.accept = attachment.dataset.attachment === 'photo' ? 'image/*,video/*' : '';
        fileInput.click();
      }
    }
    const mediaTabButton = event.target.closest('[data-media-tab]');
    if (mediaTabButton) {
      mediaTab = mediaTabButton.dataset.mediaTab;
      mediaSearch.value = '';
      renderMediaPicker();
    }
    const stickerSourceButton = event.target.closest('[data-sticker-source]');
    if (stickerSourceButton) {
      stickerSource = stickerSourceButton.dataset.stickerSource === 'giphy' ? 'giphy' : 'heroes';
      mediaSearch.value = ''; renderMediaPicker();
    }
    const heroStickerButton = event.target.closest('[data-hero-sticker]');
    if (heroStickerButton) void sendHeroSticker(heroStickerButton.dataset.heroSticker);
    const emojiCategory = event.target.closest('[data-emoji-group]');
    if (emojiCategory) {
      emojiGroup = emojiCategory.dataset.emojiGroup;
      mediaSearch.value = '';
      renderEmojiCategories();
      renderEmojiResults();
      const section = [...mediaResults.querySelectorAll('[data-emoji-section]')]
        .find((item) => item.dataset.emojiSection === emojiGroup);
      if (section) mediaResults.scrollTop = section.getBoundingClientRect().top
        - mediaResults.getBoundingClientRect().top + mediaResults.scrollTop;
    }
    const emojiOption = event.target.closest('[data-emoji-value]');
    if (emojiOption) insertEmoji(emojiOption.dataset.emojiValue);
    const giphyOption = event.target.closest('[data-giphy-id]');
    if (giphyOption) void sendCatalogMedia(giphyResults.get(giphyOption.dataset.giphyId));
    const person = event.target.closest('[data-person-username]');
    if (person) addPerson(person.dataset.personUsername);
  });

  let pressedChatCard = null;
  let fastActivatedChatCard = null;
  const clearPressedChatCard = () => {
    pressedChatCard?.card.classList.remove('is-pressed');
    pressedChatCard = null;
  };
  list.addEventListener('pointerdown', (event) => {
    clearPressedChatCard();
    if (!mobileLayoutPreference.matches || !event.isPrimary || event.button !== 0) return;
    const card = event.target.closest('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    if (!card || event.target.closest('[data-action], button, a, input')) return;
    pressedChatCard = { card, x: event.clientX, y: event.clientY };
    card.classList.add('is-pressed');
  }, { passive: true });
  list.addEventListener('pointermove', (event) => {
    if (pressedChatCard && Math.hypot(event.clientX - pressedChatCard.x, event.clientY - pressedChatCard.y) > 10) clearPressedChatCard();
  }, { passive: true });
  list.addEventListener('pointerup', (event) => {
    const pressed = pressedChatCard;
    if (!pressed || event.pointerType !== 'touch' || Date.now() > swipeCloseInteractionDeadline) return;
    const card = event.target.closest?.('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    if (card !== pressed.card || event.target.closest?.('[data-action], button, a, input')
      || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 10) return;
    const chatId = Number(card.dataset.chatId);
    if (!chatId) return;
    // Android WebView may defer the compatibility click immediately after a
    // horizontal gesture. Complete this distinct tap at pointerup and consume
    // only the compatibility click that follows it.
    fastActivatedChatCard = { chatId, x: event.clientX, y: event.clientY, until: Date.now() + 500 };
    swipeCloseInteractionDeadline = 0;
    clearPressedChatCard();
    void navigateToChat(chatId);
  });
  app.addEventListener('click', (event) => {
    if (!fastActivatedChatCard) return;
    const activation = fastActivatedChatCard;
    fastActivatedChatCard = null;
    if (Date.now() > activation.until || Math.hypot(event.clientX - activation.x, event.clientY - activation.y) > 12) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener('pointerup', clearPressedChatCard, { passive: true });
  document.addEventListener('pointercancel', clearPressedChatCard, { passive: true });

  const placeUpdateIndicator = () => {
    const indicator = app.querySelector('[data-update-banner]');
    const destination = app.querySelector(mobileLayoutPreference.matches ? '[data-mobile-update-slot]' : '.rail-bottom');
    if (indicator && destination && indicator.parentElement !== destination) destination.prepend(indicator);
  };
  placeUpdateIndicator();
  mobileLayoutPreference.addEventListener('change', placeUpdateIndicator);

  app.addEventListener('click', handleYoutubeMessageLink);
  app.addEventListener('click', handleExternalMessageLink);
  app.addEventListener('auxclick', handleExternalMessageLink);
  app.addEventListener('contextmenu', (event) => {
    const message = event.target.closest('.message-row[data-message-id]');
    if (message && !event.target.closest('[data-inline-message-editor], input, textarea, select, video, audio, [contenteditable="true"]')) {
      // A right click may extend an existing text selection before the
      // contextmenu event fires. It must still open Takt's message actions;
      // selected text remains available to copy with the keyboard.
      if (mobileLayoutPreference.matches && selectedReplyFragment(messagesById.get(String(message.dataset.messageId)))) return;
      event.preventDefault();
      openMessageMenu(message, { x: event.clientX, y: event.clientY });
      return;
    }
    const card = event.target.closest('.view-card[data-chat-id]');
    if (!card) return;
    event.preventDefault();
    openChatCardMenu(card, { x: event.clientX, y: event.clientY });
  });

  app.addEventListener('keydown', (event) => {
    const themeChoice = event.target.closest?.('[data-theme-choice], [data-mobile-theme-choice]');
    if (themeChoice && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const choices = themeChoice.matches('[data-mobile-theme-choice]') ? mobileThemeChoices : themeChoices;
      const currentIndex = choices.indexOf(themeChoice);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
        : (currentIndex + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + choices.length) % choices.length;
      choices[nextIndex].focus();
      return;
    }
    const messageColorChoice = event.target.closest?.('[data-message-color-choice]');
    if (messageColorChoice && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const currentIndex = messageColorChoices.indexOf(messageColorChoice);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? messageColorChoices.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + messageColorChoices.length) % messageColorChoices.length;
      messageColorChoices[nextIndex].focus();
      return;
    }
    const launcherIconChoice = event.target.closest?.('[data-launcher-icon-choice]');
    if (launcherIconChoice && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const currentIndex = launcherIconChoices.indexOf(launcherIconChoice);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? launcherIconChoices.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + launcherIconChoices.length) % launcherIconChoices.length;
      launcherIconChoices[nextIndex].focus();
      return;
    }
    const mediaTabButton = event.target.closest?.('[data-media-tab]');
    if (mediaTabButton && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const currentIndex = mediaTabs.indexOf(mediaTabButton);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? mediaTabs.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + mediaTabs.length) % mediaTabs.length;
      const nextTab = mediaTabs[nextIndex];
      mediaTab = nextTab.dataset.mediaTab; mediaSearch.value = ''; renderMediaPicker(); nextTab.focus();
      return;
    }
    const card = event.target.closest?.('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    // Structural chat ids on message rows/editors are not navigation controls.
    // Native buttons retain their own keyboard activation and click handling.
    if (event.defaultPrevented || event.isComposing || !card || event.target !== card
      || event.target.closest('[data-action]') || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    void navigateToChat(Number(card.dataset.chatId));
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = app.querySelector('[data-auth-submit]');
    submit.disabled = true; authError.hidden = true;
    const payload = { username: authForm.elements.username.value, password: authForm.elements.password.value };
    if (authMode === 'register') payload.display_name = authForm.elements.display_name.value;
    if (authMode === 'recover') {
      payload.new_password = payload.password; delete payload.password;
      payload.recovery_code = authForm.elements.recovery_code.value;
    }
    try {
      const data = await requestJson(`/api/auth/${authMode}`, { method: 'POST', body: JSON.stringify(payload) });
      accountSwitchPending = false; app.querySelector('[data-cancel-account-switch]').hidden = true;
      resetStateSynchronization(); csrfToken = data.csrf_token || ''; authForm.reset(); hideAuth(); await bootAuthenticated();
    } catch (error) { authError.textContent = error.message; authError.hidden = false; }
    finally { submit.disabled = false; }
  });

  profileAvatarInput.addEventListener('change', () => {
    const file = profileAvatarInput.files?.[0];
    if (!file) return;
    profileError.hidden = true;
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      profileAvatarInput.value = '';
      profileError.textContent = tr('Подойдут JPG, PNG, WebP или GIF', 'Use JPG, PNG, WebP, or GIF');
      profileError.hidden = false;
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      profileAvatarInput.value = '';
      profileError.textContent = tr('Изображение больше 4 МБ', 'The image is larger than 4 MB');
      profileError.hidden = false;
      return;
    }
    openAvatarCrop(file);
  });

  avatarCropZoom.addEventListener('input', () => {
    if (!avatarCropState) return;
    avatarCropState.zoom = Number(avatarCropZoom.value);
    renderAvatarCrop();
  });

  avatarCropViewport.addEventListener('pointerdown', (event) => {
    if (!avatarCropState) return;
    event.preventDefault();
    avatarCropDrag = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      offsetX: avatarCropState.offsetX,
      offsetY: avatarCropState.offsetY,
    };
    avatarCropViewport.classList.add('is-dragging');
    avatarCropViewport.setPointerCapture(event.pointerId);
  });

  avatarCropViewport.addEventListener('pointermove', (event) => {
    if (!avatarCropState || !avatarCropDrag || avatarCropDrag.pointerId !== event.pointerId) return;
    avatarCropState.offsetX = avatarCropDrag.offsetX + event.clientX - avatarCropDrag.clientX;
    avatarCropState.offsetY = avatarCropDrag.offsetY + event.clientY - avatarCropDrag.clientY;
    renderAvatarCrop();
  });

  const finishAvatarCropDrag = (event) => {
    if (!avatarCropDrag || avatarCropDrag.pointerId !== event.pointerId) return;
    if (avatarCropViewport.hasPointerCapture(event.pointerId)) avatarCropViewport.releasePointerCapture(event.pointerId);
    avatarCropDrag = null;
    avatarCropViewport.classList.remove('is-dragging');
  };

  avatarCropViewport.addEventListener('pointerup', finishAvatarCropDrag);
  avatarCropViewport.addEventListener('pointercancel', finishAvatarCropDrag);
  avatarCropViewport.addEventListener('keydown', (event) => {
    if (!avatarCropState || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const distance = event.shiftKey ? 12 : 4;
    if (event.key === 'ArrowLeft') avatarCropState.offsetX -= distance;
    if (event.key === 'ArrowRight') avatarCropState.offsetX += distance;
    if (event.key === 'ArrowUp') avatarCropState.offsetY -= distance;
    if (event.key === 'ArrowDown') avatarCropState.offsetY += distance;
    renderAvatarCrop();
  });

  window.addEventListener('resize', () => {
    if (avatarCropDialog.open) renderAvatarCrop();
  });

  profileForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveProfileSettings();
  });

  avatarCropDialog.addEventListener('close', clearAvatarCropSource);
  profileDialog.addEventListener('close', () => {
    if (avatarCropDialog.open) avatarCropDialog.close();
    pendingProfileAvatarFile = null;
    pendingProfileAvatarCrop = null;
    clearProfilePreviewUrl();
  });

  reportForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!reportingMessage) return;
    const submit = reportForm.querySelector('[type="submit"]');
    submit.disabled = true; reportError.hidden = true;
    try {
      await requestJson(`/api/messages/${reportingMessage.id}/reports`, {
        method: 'POST',
        body: JSON.stringify({
          reason: reportForm.elements.reason.value,
          details: reportForm.elements.details.value.trim(),
        }),
      });
      reportingMessage.reported = true;
      messagesById.set(String(reportingMessage.id), reportingMessage);
      reportDialog.close(); reportingMessage = null;
      showToast(tr('Жалоба отправлена', 'Report sent'));
    } catch (error) { reportError.textContent = error.message; reportError.hidden = false; }
    finally { submit.disabled = false; }
  });

  reportDialog.addEventListener('close', () => { reportingMessage = null; reportError.hidden = true; });

  memberAddForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = app.querySelector('[data-group-error]'); errorBox.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${activeChatId}/members`, { method: 'POST', body: JSON.stringify({ username: memberAddForm.elements.username.value }) });
      memberAddForm.reset(); renderMembers(payload); await loadState(false); showToast(tr('Участник добавлен', 'Member added'));
    } catch (error) { errorBox.textContent = error.message; errorBox.hidden = false; }
  });

  quietEnabled.addEventListener('change', () => {
    quietHours.classList.toggle('is-disabled', !quietEnabled.checked);
    quietStart.disabled = quietEnd.disabled = !quietEnabled.checked;
  });

  notificationSettingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!notificationPreferencesReady) return;
    const submit = notificationSettingsForm.querySelector('[data-save-notification-settings]');
    if (submit.disabled) return;
    const generation = notificationSettingsRequest;
    const settingsChatId = notificationPreferences?.chat?.id || notificationSettingsChatId || null;
    const settingsChatMode = chatNotificationMode.value;
    submit.disabled = true;
    try {
      const saved = await requestNotificationJson('/api/notifications/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          quiet_enabled: quietEnabled.checked,
          quiet_start: quietStart.value,
          quiet_end: quietEnd.value,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          chat_id: settingsChatId,
          chat_mode: settingsChatMode,
        }),
      });
      if (generation !== notificationSettingsRequest) return;
      applyChatNotificationMode(settingsChatId, settingsChatMode, saved.event_cursor);
      notificationsDialog.close();
      showToast(tr('Настройки уведомлений сохранены', 'Notification settings saved'));
    } catch (error) {
      if (generation !== notificationSettingsRequest) return;
      notificationSettingsForm.querySelector('[data-notification-settings-status]').textContent = error.message;
    }
    finally { if (generation === notificationSettingsRequest) submit.disabled = !notificationPreferencesReady; }
  });

  newChatForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = app.querySelector('[data-new-chat-error]');
    const button = newChatForm.querySelector('[type="submit"]');
    const usernames = newChatForm.elements.usernames.value.split(',').map((value) => value.trim().replace(/^@/, '')).filter(Boolean);
    button.disabled = true; errorBox.hidden = true;
    try {
      const data = await requestJson('/api/chats', { method: 'POST', body: JSON.stringify({ kind: newChatForm.elements.kind.value, title: newChatForm.elements.title.value, usernames }) });
      newChatDialog.close(); await loadState(false); switchView('chats'); await navigateToChat(data.chat.id); showToast(data.existing ? tr('Этот чат уже существует', 'This chat already exists') : tr('Чат создан', 'Chat created'));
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
  globalSearch.addEventListener('input', scheduleSearch);
  mediaSearch.addEventListener('input', () => {
    window.clearTimeout(mediaSearchTimer);
    mediaSearchTimer = window.setTimeout(() => {
      if (mediaTab === 'hots') renderHotsResults();
      else if (mediaTab === 'sticker' && stickerSource === 'heroes') renderHeroStickers();
      else if (mediaTab === 'emoji') renderEmojiResults();
      else if (mediaTab === 'favorite') renderFavoriteResults();
      else void loadGiphyResults();
    }, ['emoji', 'hots', 'favorite'].includes(mediaTab) || (mediaTab === 'sticker' && stickerSource === 'heroes') ? 80 : 360);
  });
  bindMediaFavoriteGestures();
  mediaResults.addEventListener('scroll', () => {
    if (mediaTab !== 'emoji' || mediaSearch.value.trim()) return;
    const sections = [...mediaResults.querySelectorAll('[data-emoji-section]')];
    const top = mediaResults.getBoundingClientRect().top + 12;
    const visible = sections.filter((section) => section.getBoundingClientRect().top <= top).at(-1) || sections[0];
    if (!visible || emojiGroup === visible.dataset.emojiSection) return;
    emojiGroup = visible.dataset.emojiSection;
    emojiCategories.querySelectorAll('[data-emoji-group]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.emojiGroup === emojiGroup);
    });
  }, { passive: true });
  messageInput.addEventListener('input', () => {
    syncHotsComposerPreview();
    window.cancelAnimationFrame(textareaFrame);
    textareaFrame = window.requestAnimationFrame(() => {
      const probe = messageInput.cloneNode(Boolean(messageInput.isRich));
      probe.removeAttribute('data-message-input'); probe.removeAttribute('id');
      probe.setAttribute('aria-hidden', 'true'); probe.tabIndex = -1;
      if (messageInput.isRich) probe.setAttribute('contenteditable', 'false');
      else probe.value = messageInput.value;
      Object.assign(probe.style, { position: 'fixed', visibility: 'hidden', pointerEvents: 'none', height: '0', minHeight: '0', maxHeight: 'none', width: `${messageInput.getBoundingClientRect().width}px` });
      messageInput.parentElement.append(probe);
      const height = probe.scrollHeight;
      probe.remove();
      const nextHeight = `${Math.min(120, height)}px`;
      if (messageInput.style.height !== nextHeight) messageInput.style.height = nextHeight;
      messageInput.style.overflowY = height > 120 ? 'auto' : 'hidden';
    });
    syncComposerState();
    if (applyingComposerDraft) return;
    scheduleDraftSave();
    scheduleTyping();
  });
  messageInput.addEventListener('blur', () => stopTyping());
  messageInput.addEventListener('paste', (event) => { pasteClipboardFiles(event); });
  messageInput.addEventListener('compositionstart', () => { composerIsComposing = true; });
  messageInput.addEventListener('compositionend', () => { composerIsComposing = false; composerCompositionEndedAt = Date.now(); });
  messageInput.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    const compositionJustEnded = typeof composerCompositionEndedAt !== 'undefined' && Date.now() - composerCompositionEndedAt < 80;
    if ((typeof composerIsComposing !== 'undefined' && composerIsComposing) || event.isComposing || event.keyCode === 229 || compositionJustEnded) return;
    if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
      // ProseMirror consumes Escape at the target. Apply the app's existing
      // back stack first, while selection menus still own document capture.
      if (handleNativeBack()) { event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    if (event.key === 'ArrowUp' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
      && !messageInput.value && !replyTarget && !composerDraftAttachments().length
      && window.matchMedia('(pointer: fine)').matches) {
      const latest = latestEditableOwnMessage();
      if (latest) { event.preventDefault(); event.stopImmediatePropagation(); startInlineMessageEdit(latest); }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey
      && !(typeof mobileLayoutPreference !== 'undefined' && mobileLayoutPreference.matches)) { event.preventDefault(); event.stopImmediatePropagation(); void sendMessage(); }
  }, true);
  fileInput.addEventListener('change', () => {
    const files = [...(fileInput.files || [])];
    if (files.length) stageComposerFiles(files, { asFile: fileInput.dataset.asFile === 'true' });
    fileInput.value = '';
  });
  const syncCompressionUI = () => {
    const state = app.querySelector('[data-compression-state]'), description = app.querySelector('[data-compression-description]');
    if (state) state.textContent = compressUploads ? tr('включено', 'on') : tr('выключено', 'off');
    if (description) description.textContent = compressUploads
      ? tr('Вправо — сжатие включено. Большие JPEG/HEIC оптимизируются; PNG, GIF и видео не изменяются.', 'Right — compression is on. Large JPEG/HEIC photos are optimized; PNG, GIF and videos stay unchanged.')
      : tr('Влево — сжатие выключено. Фото отправляются без изменений, в исходном качестве.', 'Left — compression is off. Photos are sent unchanged, in their original quality.');
  };
  syncCompressionUI();
  globalThis.TaktTextFormatting?.bind(messageInput, {notify: showToast, owner: () => `${Number(serverState?.current_user?.id)}:${Number(activeChatId)}`});
  compressUploadsInput?.addEventListener('change', () => {
    compressUploads = compressUploadsInput.checked;
    syncCompressionUI();
    try { localStorage.setItem('takt.compressUploads', compressUploads ? 'on' : 'off'); } catch {}
  });
  const fileDropSurface = document;
  fileDropSurface.addEventListener('dragenter', (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    fileDragDepth += 1;
    showAttachmentDropZone(event);
  });
  fileDropSurface.addEventListener('dragover', (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    showAttachmentDropZone(event);
  });
  fileDropSurface.addEventListener('dragleave', (event) => {
    if (!fileDragDepth) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (!fileDragDepth) hideAttachmentDropZone();
  });
  fileDropSurface.addEventListener('drop', (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    const files = [...(event.dataTransfer?.files || [])];
    const compression = attachmentDropZone.hidden ? undefined : dropCompression(event);
    hideAttachmentDropZone();
    if (files.length) stageComposerFiles(files, {compression: compression ?? undefined});
  });
  document.addEventListener('dragstart', event => {
    if (event.target.closest?.('.provider-media.is-sticker, [data-media-kind="sticker"], .hero-sticker-option, .hots-emoji')) event.preventDefault();
  });
  document.addEventListener('dragend', hideAttachmentDropZone);
  window.addEventListener('blur', hideAttachmentDropZone);
  messageArea.addEventListener('wheel', (event) => {
    if (event.deltaY < 0) releaseConversationEnd();
  }, { passive: true });
  messageArea.addEventListener('touchstart', (event) => {
    conversationTouchY = event.touches[0]?.clientY ?? null;
    conversationTouchX = event.touches[0]?.clientX ?? null;
  }, { passive: true });
  messageArea.addEventListener('touchmove', (event) => {
    const touch = event.touches[0];
    if (!touch || conversationTouchY === null) return;
    const dy = touch.clientY - conversationTouchY;
    const dx = conversationTouchX === null ? 0 : touch.clientX - conversationTouchX;
    // Match the swipe direction lock: finger jitter during reply/back must
    // not detach a conversation that is still at the bottom. Keep the start
    // coordinates so a real upward-history gesture survives queued scrolls.
    if (dy >= 9 && Math.abs(dx) <= dy * 1.25) releaseConversationEnd();
  }, { passive: true });
  const blockingConversationSwipeControl = (target) => {
    const control = target.closest?.('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]');
    const formatted = target.closest?.('.text-format-spoiler, a.text-format-link');
    if (formatted?.closest('.message-body') && formatted.closest('.message-row[data-message-id]')) return null;
    const quote = target.closest?.('.message-quote[data-reply-id]');
    // A quote is a tap target inside the containing message, and its text,
    // icon and passive thumbnail also belong to that message's swipe surface.
    if (quote?.closest('.message-row[data-message-id]')
      && (control === quote || (control?.matches?.('video') && !control.controls
        && control.closest?.('.message-quote-preview')?.closest('.message-quote[data-reply-id]') === quote))) return null;
    const preview = target.closest?.('[data-open-media], a.message-link-preview');
    // Image/video buttons and YouTube link cards are swipe surfaces. A video
    // thumbnail nested inside its opener is not an interactive player; actual
    // playback, retry and download controls remain protected.
    if (preview?.closest('.message-row[data-message-id]')
      && (control === preview || (control?.matches?.('video') && preview.matches?.('[data-open-media]')))) return null;
    return control;
  };
  const classifyConversationSwipe = ({ mode, dx, dy }) => {
    const horizontal = Math.abs(Number(dx) || 0);
    const vertical = Math.abs(Number(dy) || 0);
    if (horizontal <= vertical * 1.25) return null;
    if (dx >= 72) return 'back';
    if (mode === 'message' && dx <= -54) return 'reply';
    return null;
  };
  const resetConversationSwipe = () => {
    const gesture = conversationSwipeGesture;
    if (!gesture) return;
    try { messageArea.releasePointerCapture?.(gesture.pointerId); } catch {}
    gesture.row?.classList.remove('is-reply-swiping');
    gesture.row?.classList.remove('is-reply-ready');
    gesture.row?.style.removeProperty('--message-reply-progress');
    gesture.row?.style.removeProperty('--message-reply-swipe-x');
    app.classList.remove('is-chat-back-swiping');
    app.style.removeProperty('--chat-back-progress');
    chatPanel.style.removeProperty('--chat-back-swipe-x');
    conversationSwipeGesture = null;
  };
  messageArea.addEventListener('click', (event) => {
    const quoteRow = event.target.closest?.('.message-quote[data-reply-id]')?.closest('.message-row[data-message-id]');
    const formattedRow = event.target.closest?.('.text-format-spoiler, a.text-format-link')?.closest('.message-row[data-message-id]');
    if (messagePointerGesture?.pointerType !== 'touch' || !isSwipeGeneratedPreviewClick(event, quoteRow || formattedRow)) return;
    // The touch compatibility click must not jump to the quoted source after
    // replying to the containing message. Taps, mouse and Enter keep the jump.
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  messageArea.addEventListener('pointerdown', (event) => {
    // Native scrollbar gestures target the scrollport, not its message rows.
    if (event.target === messageArea) releaseConversationEnd();
    const row = event.target.closest?.('.message-row[data-message-id]');
    if (typeof mobileLayoutPreference !== 'undefined' && mobileLayoutPreference.matches && row && event.isPrimary && event.button === 0) {
      messagePointerGesture = { row, x: event.clientX, y: event.clientY, pointerType: event.pointerType, startedAt: Date.now(), moved: false };
      if (!row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing')
        && event.target.closest?.('.message-bubble-stack')
        && !event.target.closest?.('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]')) pressMobileMessage(row);
    }
    if (event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0
      || !mobileLayoutPreference.matches || !activeChatId || !app.classList.contains('chat-open')) return;
    const fromEdge = event.clientX <= 32;
    const messageControl = blockingConversationSwipeControl(event.target);
    const replyRow = row && !row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing') ? row : null;
    if (!fromEdge && (messageControl || (row && !replyRow))) return;
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    const canReply = !chat?.read_only && !chat?.feed_key;
    conversationSwipeGesture = {
      pointerId: event.pointerId, mode: replyRow && !fromEdge && canReply ? 'message' : 'back', row: replyRow || null,
      x: event.clientX, y: event.clientY, dx: 0, dy: 0, active: false, rejected: false,
    };
    try { messageArea.setPointerCapture?.(event.pointerId); } catch {}
  });
  messageArea.addEventListener('pointermove', (event) => {
    if (messagePointerGesture && Math.hypot(event.clientX - messagePointerGesture.x, event.clientY - messagePointerGesture.y) > 8) {
      messagePointerGesture.moved = true;
      cancelPendingMobileMessageTap();
    }
    const gesture = conversationSwipeGesture;
    if (!gesture || gesture.pointerId !== event.pointerId || gesture.rejected) return;
    gesture.dx = event.clientX - gesture.x;
    gesture.dy = event.clientY - gesture.y;
    const horizontal = Math.abs(gesture.dx);
    const vertical = Math.abs(gesture.dy);
    if (!gesture.active) {
      if (Math.max(horizontal, vertical) < 9) return;
      const allowedDirection = gesture.dx > 0 || (gesture.dx < 0 && gesture.mode === 'message');
      if (horizontal <= vertical * 1.25 || !allowedDirection) {
        gesture.rejected = true;
        resetConversationSwipe();
        return;
      }
      gesture.active = true;
      gesture.direction = gesture.dx > 0 ? 'back' : 'reply';
    }
    event.preventDefault();
    if (messagePointerGesture?.row === gesture.row) messagePointerGesture.moved = true;
    if (gesture.direction === 'reply') {
      app.classList.remove('is-chat-back-swiping');
      chatPanel.style.removeProperty('--chat-back-swipe-x');
      const replyDistance = Math.max(0, -gesture.dx);
      const offset = -Math.min(72, replyDistance * .72);
      if (!gesture.row.querySelector('.message-reply-indicator')) {
        const indicator = make('span', 'message-reply-indicator');
        indicator.setAttribute('aria-hidden', 'true');
        indicator.innerHTML = iconMarkup('reply');
        gesture.row.querySelector('.message-bubble-stack')?.append(indicator);
      }
      gesture.row.classList.add('is-reply-swiping');
      gesture.row.classList.toggle('is-reply-ready', replyDistance >= 54);
      gesture.row.style.setProperty('--message-reply-progress', String(Math.min(1, replyDistance / 54)));
      gesture.row.style.setProperty('--message-reply-swipe-x', `${offset}px`);
    } else {
      gesture.row?.classList.remove('is-reply-swiping');
      gesture.row?.classList.remove('is-reply-ready');
      gesture.row?.style.removeProperty('--message-reply-progress');
      gesture.row?.style.removeProperty('--message-reply-swipe-x');
      const offset = Math.min(Math.max(0, gesture.dx), window.innerWidth * .72);
      app.classList.add('is-chat-back-swiping');
      app.style.setProperty('--chat-back-progress', String(offset / window.innerWidth));
      chatPanel.style.setProperty('--chat-back-swipe-x', `${offset}px`);
    }
  }, { passive: false });
  messageArea.addEventListener('pointerup', (event) => {
    const gesture = conversationSwipeGesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const candidate = gesture.active ? classifyConversationSwipe(gesture) : null;
    const action = candidate === gesture.direction ? candidate : null;
    const row = gesture.row;
    resetConversationSwipe();
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'back') {
      closeActiveConversation(Math.min(gesture.dx, window.innerWidth * .72));
      return;
    }
    const message = messagesById.get(String(row?.dataset.messageId || ''));
    if (message) showReplyTarget(message);
  });
  messageArea.addEventListener('pointercancel', () => {
    cancelPendingMobileMessageTap();
    messagePointerGesture = null;
    resetConversationSwipe();
  }, { passive: true });
  messageArea.addEventListener('keydown', (event) => {
    if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) releaseConversationEnd();
  });
  window.addEventListener('resize', stabilizeConversationEnd, { passive: true });
  window.addEventListener('pageshow', stabilizeConversationEnd);
  let conversationDateHideTimer = 0;
  messageArea.addEventListener('scroll', () => {
    scheduleConversationWindow();
    syncConversationDateIndicator();
    window.clearTimeout(conversationDateHideTimer);
    conversationDateHideTimer = window.setTimeout(() => {
      dateScrollIndicator.hidden = true;
    }, 650);
    const remaining = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight;
    const focusedCursor = conversationCache.get(Number(activeChatId))?.next_after;
    if (!conversationFollowsEnd && remaining > 2) conversationHasLeftEnd = true;
    if (!conversationFollowsEnd && conversationHasLeftEnd && !focusedCursor && remaining <= 2) conversationFollowsEnd = true;
    syncConversationJumpBottom();
    scheduleConversationViewportCapture();
    if (focusedCursor && remaining <= 180) void loadLaterHistory(Number(activeChatId));
    const earlierControl = messageArea.querySelector('.earlier-messages');
    if (conversationFollowsEnd || messageArea.scrollTop > 140 || !earlierControl || earlierControl.disabled || earlierControl.dataset?.loadFailed === 'true') return;
    window.cancelAnimationFrame(earlierMessagesFrame);
    earlierMessagesFrame = window.requestAnimationFrame(revealEarlierMessages);
  }, { passive: true });
  document.addEventListener('paste', (event) => {
    if (messageInput.disabled) return;
    if (topAppDialog()) return;
    if (event.target === messageInput || event.target.closest?.('input, textarea, [contenteditable="true"]') || !activeChatId) return;
    if (pasteClipboardFiles(event)) return;
    const text = event.clipboardData?.getData('text/plain') || '';
    if (!text) return;
    event.preventDefault(); messageInput.focus({ preventScroll: true });
    messageInput.setRangeText(text, messageInput.selectionStart, messageInput.selectionEnd, 'end');
    if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  document.addEventListener('pointerdown', unlockSounds, { once: true, capture: true });
  document.addEventListener('keydown', unlockSounds, { once: true, capture: true });
  authDialog.addEventListener('cancel', (event) => event.preventDefault());
  callDialog.addEventListener('cancel', (event) => { event.preventDefault(); void endCurrentCall(); });
  callDialog.addEventListener('change', (event) => {
    const select = event.target.closest('[data-call-device]');
    if (select) void switchCallDevice(select.dataset.callDevice, select.value);
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { void refreshCallDevices(); });
  mediaViewer.addEventListener('cancel', (event) => { event.preventDefault(); closeMediaViewer(); });
  backdropDismissibleDialogs.forEach((dialog) => {
    let pressedBackdrop = false;
    dialog.addEventListener('pointerdown', (event) => {
      pressedBackdrop = event.target === dialog;
    });
    dialog.addEventListener('pointerup', (event) => {
      if (event.target !== dialog) pressedBackdrop = false;
    });
    dialog.addEventListener('pointercancel', () => { pressedBackdrop = false; });
    dialog.addEventListener('click', (event) => {
      const shouldClose = pressedBackdrop && event.target === dialog && dialog.open;
      pressedBackdrop = false;
      if (shouldClose) dialog.close();
    });
  });
  const handleNativeBack = () => {
    const choice = globalThis.document?.querySelector('.app-choice-dialog[open]');
    if (choice) { choice.close(); return true; }
    if (globalThis.TaktTextFormatting?.closeMenu?.()) return true;
    if (exitInlineVideoFullscreen) { exitInlineVideoFullscreen(); return true; }
    const openDialog = topAppDialog();
    if (openDialog === mediaViewer) { closeMediaViewer(); return true; }
    if (openDialog) {
      if (openDialog === authDialog) return false;
      const cancelEvent = new Event('cancel', { cancelable: true });
      if (openDialog.dispatchEvent(cancelEvent)) openDialog.close();
      return true;
    }
    const floatingSurfaces = [attachmentPopover, mediaPicker, profilePopover, messageMenu, headerMenu, chatCardMenu];
    const hasFloatingSurface = floatingSurfaces.some((surface) => surface && !surface.hidden)
      || Boolean(themeControl?.classList.contains('is-open'));
    if (hasFloatingSurface) {
      hidePopover(attachmentPopover); hidePopover(mediaPicker); hidePopover(profilePopover);
      closeFloatingMenus(); setThemePickerOpen(false, { restoreFocus: true });
      return true;
    }
    if (activeChatId) {
      closeActiveConversation();
      return true;
    }
    return false;
  };
  window.addEventListener('takt-native-back', (event) => {
    if (handleNativeBack()) event.preventDefault();
  });
  const viewerMediaElement = () => mediaViewerVideo.hidden ? mediaViewerImage : mediaViewerVideo;
  const clampViewerScale = (value) => Math.max(1, Math.min(4, Number(value) || 1));
  const clampViewerTranslation = (scale, x, y) => {
    const rect = mediaViewerStage.getBoundingClientRect?.() || { width: 0, height: 0 };
    const maxX = Math.max(0, Number(rect.width || 0) * (scale - 1) / 2);
    const maxY = Math.max(0, Number(rect.height || 0) * (scale - 1) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, Number(x) || 0)),
      y: Math.max(-maxY, Math.min(maxY, Number(y) || 0)),
    };
  };
  const applyViewerTransform = (scale, x = viewerTranslateX, y = viewerTranslateY) => {
    viewerScale = clampViewerScale(scale);
    const translation = clampViewerTranslation(viewerScale, x, y);
    viewerTranslateX = viewerScale === 1 ? 0 : translation.x;
    viewerTranslateY = viewerScale === 1 ? 0 : translation.y;
    [mediaViewerImage, mediaViewerVideo].forEach((media) => {
      media.style?.setProperty('--viewer-scale', String(viewerScale));
      media.style?.setProperty('--viewer-x', `${viewerTranslateX}px`);
      media.style?.setProperty('--viewer-y', `${viewerTranslateY}px`);
    });
    const zoomed = viewerScale > 1.001;
    mediaViewerStage.classList.toggle('is-zoomed', zoomed);
    mediaViewerImage.setAttribute('aria-pressed', String(zoomed));
    mediaViewerImage.setAttribute('aria-label', zoomed ? tr('Уменьшить медиа', 'Zoom out') : tr('Увеличить медиа', 'Zoom in'));
  };
  const resetViewerTransform = () => {
    mediaViewerImage.getAnimations().forEach((animation) => animation.cancel());
    mediaViewerVideo.getAnimations?.().forEach((animation) => animation.cancel());
    viewerPointers.clear();
    viewerGesture = null;
    viewerLastTap = null;
    viewerPointerStart = null;
    viewerSuppressClick = false;
    viewerClickMedia = null;
    mediaViewerStage.classList.remove('is-interacting');
    applyViewerTransform(1, 0, 0);
  };
  const toggleViewerZoom = (event = null) => {
    if (viewerScale > 1.001) {
      applyViewerTransform(1, 0, 0);
      return;
    }
    const rect = mediaViewerStage.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
    const pointX = Number.isFinite(event?.clientX) ? event.clientX : rect.left + rect.width / 2;
    const pointY = Number.isFinite(event?.clientY) ? event.clientY : rect.top + rect.height / 2;
    applyViewerTransform(2, (rect.left + rect.width / 2 - pointX), (rect.top + rect.height / 2 - pointY));
  };
  // object-fit: contain leaves clickable letterboxing INSIDE the media element.
  // Hit-test the painted pixels, not just event.target or the element's box.
  const viewerPointHitsMedia = (event, media) => {
    if (event.detail === 0) return true; // Keyboard activation has no pointer position.
    const width = media.naturalWidth || media.videoWidth;
    const height = media.naturalHeight || media.videoHeight;
    const rect = media.getBoundingClientRect();
    if (!width || !height || !rect.width || !rect.height) return false;
    const scale = Math.min(rect.width / width, rect.height / height);
    const left = rect.left + (rect.width - width * scale) / 2;
    const top = rect.top + (rect.height - height * scale) / 2;
    return event.clientX >= left && event.clientX <= left + width * scale
      && event.clientY >= top && event.clientY <= top + height * scale;
  };
  const viewerControlTarget = (target) => target.closest?.('.media-viewer-actions, .media-viewer-nav, .media-viewer-video-controls, .media-viewer-video-play, .media-viewer-video-retry, .media-viewer-video-notice, [data-toast]');
  mediaViewer.addEventListener('click', (event) => {
    const pressedMedia = viewerClickMedia;
    viewerClickMedia = null;
    if (viewerSuppressClick) { viewerSuppressClick = false; return; }
    if (viewerControlTarget(event.target)) return;
    if ((event.target === mediaViewerImage || pressedMedia === mediaViewerImage) && viewerPointHitsMedia(event, mediaViewerImage)) {
      if (mediaViewer.classList.contains('is-video-viewer')) { toggleViewerVideoPlayback(); return; }
      if (viewerPointerType !== 'touch') toggleViewerZoom(event);
      return;
    }
    if ((event.target === mediaViewerVideo || pressedMedia === mediaViewerVideo) && viewerPointHitsMedia(event, mediaViewerVideo)) {
      if (mobileLayoutPreference.matches) {
        if (mediaViewerVideo.paused || mediaViewer.classList.contains('video-controls-hidden')) showViewerVideoControls();
        else mediaViewer.classList.add('video-controls-hidden');
      }
      else toggleViewerVideoPlayback();
      return;
    }
    closeMediaViewer();
  });
  mediaViewerVideo.addEventListener('dblclick', (event) => {
    if (viewerPointerType === 'touch') { event.preventDefault(); return; }
    if (mediaViewer.open && viewerPointHitsMedia(event, mediaViewerVideo)) openViewerVideoFullscreen();
  });
  ['loadedmetadata', 'timeupdate', 'progress', 'ratechange', 'play', 'pause', 'ended', 'volumechange'].forEach((eventName) => {
    mediaViewerVideo.addEventListener(eventName, syncViewerVideoControls);
  });
  mediaViewerVideo.addEventListener('play', () => showViewerVideoControls());
  mediaViewerVideo.addEventListener('pause', () => showViewerVideoControls(true));
  mediaViewerVideo.addEventListener('playing', () => {
    if (mediaViewerVideoNotice.dataset.autoplayBlocked) {
      mediaViewerVideoNotice.hidden = true; delete mediaViewerVideoNotice.dataset.autoplayBlocked;
    }
    showViewerVideoControls();
  });
  mediaViewerVideoControls.addEventListener('focusin', () => showViewerVideoControls(true));
  mediaViewerVideoControls.addEventListener('focusout', () => window.setTimeout(() => showViewerVideoControls(), 0));
  mediaViewerVideoControls.addEventListener('pointerdown', (event) => {
    if (event.target.closest('select')) mediaViewerVideoControls.dataset.selecting = 'true';
    showViewerVideoControls(true);
  });
  mediaViewerVideoControls.addEventListener('pointerup', () => showViewerVideoControls());
  mediaViewerVideoControls.addEventListener('change', () => { delete mediaViewerVideoControls.dataset.selecting; showViewerVideoControls(); });
  mediaViewerVideoControls.addEventListener('focusout', () => { delete mediaViewerVideoControls.dataset.selecting; });
  const syncViewerFullscreen = () => {
    const expanded = (document.fullscreenElement || document.webkitFullscreenElement) === mediaViewer.querySelector('.media-viewer-shell');
    const hadDomFullscreen = mediaViewer.dataset.domVideoFullscreen === 'true';
    if (expanded) {
      mediaViewer.dataset.domVideoFullscreen = 'true';
      mediaViewer.dataset.videoFullscreen = 'true';
    }
    else delete mediaViewer.dataset.domVideoFullscreen;
    if (!expanded && (!packagedAndroid || hadDomFullscreen)) {
      delete mediaViewer.dataset.videoFullscreen;
      void setVideoFullscreenOrientation(mediaViewerVideo, false);
    }
    // Escape can be consumed by the browser before the dialog sees a key.
    // An inline expansion is one viewing surface, so leave both layers together.
    if (!expanded && hadDomFullscreen && !packagedAndroid && mediaViewer.open
      && mediaViewer.dataset.inlineVideoExpanded === 'true' && mediaViewer.dataset.closing !== 'true') closeMediaViewer();
    const button = mediaViewer.querySelector('[data-action="viewer-video-fullscreen"]');
    const label = expanded || mediaViewer.dataset.videoFullscreen === 'true' ? tr('Выйти из полного экрана', 'Exit fullscreen') : tr('Полный экран', 'Fullscreen');
    button.setAttribute('aria-label', label); button.title = label;
    button.querySelector('use').setAttribute('href', expanded || mediaViewer.dataset.videoFullscreen === 'true' ? '#icon-close' : '#icon-expand');
    if (mediaViewer.open) showViewerVideoControls();
  };
  document.addEventListener('fullscreenchange', syncViewerFullscreen);
  document.addEventListener('webkitfullscreenchange', syncViewerFullscreen);
  mediaViewerVideo.addEventListener('loadedmetadata', () => {
    if (mediaViewer.open && mediaViewer.dataset.videoFullscreen === 'true') void setVideoFullscreenOrientation(mediaViewerVideo, true);
  });
  mediaViewer.addEventListener('pointermove', (event) => {
    // A touch tap can emit a tiny pointermove before click. Treating that as
    // mouse activity reveals the controls first, so the following click hides
    // them immediately. Touch visibility is controlled by the click itself.
    if (event.pointerType === 'touch') return;
    if (mediaViewer.classList.contains('is-video-viewer')) showViewerVideoControls();
  }, { passive: true });
  mediaViewerVideoQuality.addEventListener('change', () => {
    void viewerVideoPlayback?.select(mediaViewerVideoQuality.value);
  });
  mediaViewerVideoSpeed.addEventListener('change', () => {
    const rate = Number(mediaViewerVideoSpeed.value) || 1;
    if (viewerVideoPlayback) viewerVideoPlayback.setRate(rate);
    else mediaViewerVideo.playbackRate = rate;
    showViewerVideoControls();
  });
  mediaViewerVideoProgress.addEventListener('input', () => {
    if (!Number.isFinite(mediaViewerVideo.duration) || mediaViewerVideo.duration <= 0) return;
    mediaViewerVideo.currentTime = (Number(mediaViewerVideoProgress.value) / 1000) * mediaViewerVideo.duration;
    syncViewerVideoControls();
  });
  mediaViewerImage.addEventListener('keydown', (event) => {
    if (!['Enter', ' '].includes(event.key)) return;
    event.preventDefault(); toggleViewerZoom();
  });
  mediaViewer.addEventListener('pointerdown', (event) => {
    viewerSuppressClick = false;
    viewerClickMedia = null;
    viewerPointerType = event.pointerType || 'mouse';
    if (event.button !== 0 || viewerControlTarget(event.target)) {
      viewerSuppressClick = true;
      return;
    }
    const inStage = mediaViewerStage.contains(event.target);
    const activeViewerMedia = viewerMediaElement();
    const pointer = {
      x: event.clientX, y: event.clientY, id: event.pointerId, moved: false,
      startX: event.clientX, startY: event.clientY, inStage,
      mediaHit: event.target === activeViewerMedia && viewerPointHitsMedia(event, activeViewerMedia),
      media: activeViewerMedia,
      startScale: viewerScale, startTranslateX: viewerTranslateX, startTranslateY: viewerTranslateY,
    };
    viewerPointers.set(event.pointerId, pointer);
    if (event.isPrimary !== false) viewerPointerStart = pointer;
    mediaViewer.setPointerCapture?.(event.pointerId);
    if (viewerPointers.size >= 2) {
      const [first, second] = [...viewerPointers.values()].slice(0, 2);
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const rect = mediaViewerStage.getBoundingClientRect?.() || { left: 0, top: 0, width: 0, height: 0 };
      viewerGesture = {
        pinching: true,
        distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        scale: viewerScale, x: viewerTranslateX, y: viewerTranslateY, middle,
        center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
      };
      viewerSuppressClick = true;
      mediaViewerStage.classList.add('is-interacting');
    }
  });
  mediaViewer.addEventListener('pointermove', (event) => {
    const pointer = viewerPointers.get(event.pointerId);
    if (!pointer) return;
    pointer.x = event.clientX; pointer.y = event.clientY;
    if (Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) > 8) pointer.moved = true;
    if (viewerGesture?.pinching && viewerPointers.size >= 2) {
      const [first, second] = [...viewerPointers.values()].slice(0, 2);
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const scale = clampViewerScale(viewerGesture.scale * distance / viewerGesture.distance);
      const contentX = (viewerGesture.middle.x - viewerGesture.center.x - viewerGesture.x) / viewerGesture.scale;
      const contentY = (viewerGesture.middle.y - viewerGesture.center.y - viewerGesture.y) / viewerGesture.scale;
      applyViewerTransform(
        scale,
        middle.x - viewerGesture.center.x - contentX * scale,
        middle.y - viewerGesture.center.y - contentY * scale,
      );
      viewerSuppressClick = true;
      event.preventDefault();
      return;
    }
    if (viewerScale > 1.001 && viewerPointers.size === 1 && pointer.inStage) {
      applyViewerTransform(
        pointer.startScale,
        pointer.startTranslateX + pointer.x - pointer.startX,
        pointer.startTranslateY + pointer.y - pointer.startY,
      );
      if (pointer.moved) {
        viewerSuppressClick = true;
        mediaViewerStage.classList.add('is-interacting');
        event.preventDefault();
      }
    }
  }, { passive: false });
  mediaViewer.addEventListener('pointerup', (event) => {
    const pointer = viewerPointers.get(event.pointerId);
    if (!pointer) return;
    const dx = event.clientX - pointer.startX; const dy = event.clientY - pointer.startY;
    const moved = pointer.moved || Math.hypot(dx, dy) > 8;
    const inStage = pointer.inStage;
    const wasPinching = Boolean(viewerGesture?.pinching);
    viewerClickMedia = !moved && inStage && pointer.mediaHit ? pointer.media : null;
    viewerPointers.delete(event.pointerId);
    mediaViewer.releasePointerCapture?.(event.pointerId);
    if (viewerPointerStart?.id === event.pointerId) viewerPointerStart = null;
    if (!viewerPointers.size) mediaViewerStage.classList.remove('is-interacting');
    if (wasPinching) {
      viewerClickMedia = null;
      viewerSuppressClick = true;
      if (viewerPointers.size === 1) {
        const remaining = [...viewerPointers.values()][0];
        remaining.startX = remaining.x; remaining.startY = remaining.y;
        remaining.startScale = viewerScale;
        remaining.startTranslateX = viewerTranslateX; remaining.startTranslateY = viewerTranslateY;
      } else viewerGesture = null;
      return;
    }
    const touchTap = viewerPointerType === 'touch' && !moved && inStage && pointer.mediaHit;
    if (touchTap) {
      const now = performance.now();
      if (viewerLastTap && now - viewerLastTap.time < 320
        && Math.hypot(event.clientX - viewerLastTap.x, event.clientY - viewerLastTap.y) < 28) {
        toggleViewerZoom(event);
        viewerLastTap = null;
        viewerSuppressClick = true;
        return;
      }
      viewerLastTap = { time: now, x: event.clientX, y: event.clientY };
    }
    if (moved) viewerSuppressClick = true;
    if (!inStage || viewerScale > 1.001 || viewerControlTarget(event.target)) return;
    if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      navigateMediaViewer(dx < 0 ? 1 : -1);
    } else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      closeMediaViewer();
    }
  });
  mediaViewer.addEventListener('pointercancel', (event) => {
    viewerPointers.delete(event.pointerId);
    viewerPointerStart = null;
    viewerGesture = null;
    viewerSuppressClick = true;
    viewerClickMedia = null;
    mediaViewerStage.classList.remove('is-interacting');
  });
  window.addEventListener('pointermove', updateCosmosParallax, { passive: true });
  window.addEventListener('resize', scheduleCosmosResize, { passive: true });
  window.addEventListener('resize', syncNativeSafeArea, { passive: true });
  window.addEventListener('takt-native-insets', syncNativeSafeArea);
  window.addEventListener('takt-native-update', syncNativeUpdateUI);
  window.addEventListener('focus', () => checkNativeAppUpdate());
  window.addEventListener('online', () => checkNativeAppUpdate());
  document.addEventListener('visibilitychange', () => checkNativeAppUpdate());
  window.addEventListener('takt-native-insets', scheduleMobileViewport);
  window.addEventListener('resize', scheduleMobileViewport, { passive: true });
  window.addEventListener('orientationchange', scheduleMobileViewport, { passive: true });
  window.visualViewport?.addEventListener('resize', scheduleMobileViewport, { passive: true });
  window.visualViewport?.addEventListener('scroll', scheduleMobileViewport, { passive: true });
  document.addEventListener('focusin', scheduleMobileViewport);
  document.addEventListener('focusout', scheduleMobileViewport);
  mobileLayoutPreference.addEventListener?.('change', scheduleMobileViewport);
  syncMobileViewport();
  window.addEventListener('resize', syncMobileNavigationHeight, { passive: true });
  mobileLayoutPreference.addEventListener?.('change', syncMobileNavigationHeight);
  if (typeof ResizeObserver === 'function') new ResizeObserver(syncMobileNavigationHeight).observe(navRail);
  syncMobileNavigationHeight();
  document.documentElement.addEventListener('pointerleave', resetCosmosParallax);
  window.addEventListener('blur', () => { cosmosWindowFocused = false; resetCosmosParallax(); });
  window.addEventListener('focus', () => { cosmosWindowFocused = true; syncCosmosAnimation(); });
  app.addEventListener('scroll', pauseCosmosForInteraction, { capture: true, passive: true });
  app.addEventListener('input', pauseCosmosForInteraction, { passive: true });
  document.addEventListener('visibilitychange', syncCosmosAnimation);
  motionPreference.addEventListener?.('change', () => { resetCosmosParallax(); syncCosmosAnimation(); syncConnectionBrandAnimation(); });
  mobileLayoutPreference.addEventListener?.('change', syncMobilePanelAccessibility);
  syncMobilePanelAccessibility();
  themeControl?.addEventListener('mouseenter', () => setThemePickerOpen(true));
  themeControl?.addEventListener('mouseleave', () => {
    if (!themeControl.contains(document.activeElement)) setThemePickerOpen(false);
  });
  themeControl?.addEventListener('focusin', () => setThemePickerOpen(true));
  themeControl?.addEventListener('focusout', (event) => {
    if (!themeControl.contains(event.relatedTarget)) setThemePickerOpen(false);
  });
  const cosmosThemeChoice = app.querySelector('[data-theme-choice="cosmos"]');
  cosmosThemeChoice?.addEventListener('pointerenter', () => { void loadCosmosPanorama(); }, { once: true });
  cosmosThemeChoice?.addEventListener('focus', () => { void loadCosmosPanorama(); }, { once: true });
  document.addEventListener('click', (event) => {
    // A click keeps its original composed path even when an optimistic update
    // replaces the pressed tile before this document-level handler runs.
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const clickedWithin = (selector) => path.some((node) => node?.matches?.(selector))
      || Boolean(event.target.closest?.(selector));
    if (!clickedWithin('[data-attachment-popover], [data-action="attach"]')) hidePopover(attachmentPopover);
    if (!clickedWithin('[data-media-picker], [data-action="emoji"], [data-action="media-picker"]')) hidePopover(mediaPicker);
    if (!clickedWithin('[data-profile-popover], [data-action="profile"]')) hidePopover(profilePopover);
    if (!clickedWithin('[data-message-menu], [data-action="message-menu"]')) closeMessageMenu();
    if (!clickedWithin('[data-header-menu], [data-action="chat-menu"]')) hidePopover(headerMenu);
    if (!clickedWithin('[data-chat-card-menu], [data-action="chat-card-menu"]')) closeChatCardMenu();
    if (!clickedWithin('[data-theme-control], [data-action="theme"]')) setThemePickerOpen(false);
  });
  window.addEventListener('takt:search-current-chat', () => {
    if (serverState) openSearch(messageSearchChatScope(activeChatId));
  });
  document.addEventListener('keydown', (event) => {
    if (isMessageSearchShortcut(event) && serverState) {
      event.preventDefault();
      event.stopPropagation();
      openSearch(messageSearchChatScope(activeChatId));
      return;
    }
  }, { capture: true });
  document.addEventListener('keydown', (event) => {
    if (topAppDialog() === mediaViewer) {
      if (event.target.closest?.('input, select, button, a')) return;
      if (mediaViewer.classList.contains('is-video-viewer') && event.key === ' ') {
        event.preventDefault(); toggleViewerVideoPlayback(); return;
      }
      if (event.key === 'ArrowLeft') { event.preventDefault(); navigateMediaViewer(-1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); navigateMediaViewer(1); }
      if (event.key === 'Escape') { event.preventDefault(); closeMediaViewer(); }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && serverState) { event.preventDefault(); openSearch(); }
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      if (handleNativeBack()) event.preventDefault();
    }
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    if (!activeChatId || messageInput.disabled || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target === messageInput || target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === ' ' && target.closest?.('button, [role="button"]')) return;
    event.preventDefault();
    focusComposer({ force: true, immediate: true });
    const start = messageInput.selectionStart ?? messageInput.value.length;
    const end = messageInput.selectionEnd ?? start;
    messageInput.setRangeText(event.key, start, end, 'end');
    if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let foregroundSyncTask = null;
  const suspendForegroundSync = () => {
    foregroundSyncTask = null;
    if (serverState?.current_user) cancelStartupJson();
  };
  const resumeForegroundSync = () => {
    if (!serverState?.current_user || !presenceSurfaceActive()) return foregroundSyncTask;
    if (cachedStartupPending) return resumeStartupSession();
    retryVisibleImages();
    // macOS can deliver visibility, focus and online together. One authoritative
    // refresh is enough; do not abort the replacement realtime request again.
    if (foregroundSyncTask) return foregroundSyncTask;
    restartRealtime();
    schedulePoll();
    scheduleOutboxFlush();
    const task = (async () => {
      const chatId = Number(activeChatId);
      // The selected conversation is known locally. Fetch it immediately;
      // a large chat list or a slow state response must not hold it hostage.
      // A just-cancelled navigation may still be unwinding its microtasks.
      // Retain this refresh until its finally block releases the navigation.
      if (chatId && chatNavigationToken) scheduleRealtimeRefresh(true, false);
      const conversation = chatId ? openChat(chatId, true, app.classList.contains('chat-open')) : Promise.resolve();
      const results = await Promise.allSettled([loadState(true), conversation]);
      if (presenceSurfaceActive() && results.some((result) => result.status === 'rejected' && result.reason?.name !== 'AbortError')) void checkConnection();
    })().catch(() => { void checkConnection(); }).finally(() => {
      if (foregroundSyncTask === task) foregroundSyncTask = null;
    });
    foregroundSyncTask = task;
    return foregroundSyncTask;
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { suspendForegroundSync(); suspendYoutubePlayback(); void persistDraft().catch(() => {}); }
    if (presenceSurfaceActive()) {
      notePresenceActivity();
      void heartbeatPresence();
      void resumeForegroundSync();
      focusComposer();
    } else suspendPresence();
    schedulePoll();
  });
  window.addEventListener('focus', () => {
    void refreshOpenNotificationStatus();
    if (!serverState) return;
    notePresenceActivity();
    void heartbeatPresence();
    void resumeForegroundSync();
  });
  window.addEventListener('blur', () => suspendPresence());
  for (const eventName of ['pointerdown', 'keydown', 'wheel']) {
    document.addEventListener(eventName, notePresenceActivity, { capture: true, passive: true });
  }
  window.addEventListener('takt-native-app-state', (event) => {
    nativeAppForeground = event.detail?.active !== false;
    syncNativeVisibleConversation();
    if (nativeAppForeground) void refreshOpenNotificationStatus();
    if (!nativeAppForeground) {
      suspendForegroundSync();
      suspendYoutubePlayback();
      void persistDraft().catch(() => {});
      stopTyping();
      suspendPresence(true);
      return;
    }
    notePresenceActivity();
    void heartbeatPresence();
    void resumeForegroundSync();
  });
  window.addEventListener('takt-open-chat', (event) => {
    if (!serverState) return;
    if (event.detail?.userId && Number(event.detail.userId) !== Number(serverState.current_user?.id)) return;
    const pendingChatId = Number(nativeFcmBridge()?.consumePendingChatId?.() || 0);
    const chatId = Number(event.detail?.chatId || pendingChatId);
    if (chatId && serverState?.chats.some((chat) => Number(chat.id) === chatId)) void navigateToChat(chatId);
  });
  window.addEventListener('online', () => { ++connectionGeneration; connectionProbe?.abort(); connectionProbe = null; void resumeForegroundSync(); void checkConnection({interactive: true}); void flushOperationalMetrics(); });
  window.addEventListener('offline', () => { suspendForegroundSync(); void checkConnection(); });
  window.setInterval(() => { if (!document.hidden) void checkConnection(); }, 5000);
  let brandMessageTimer = 0;
  const animateBrandMessage = () => {
    if (document.hidden || motionPreference.matches || brandMessageTimer) return;
    const mark = app.querySelector('.brand-mark .takt-brand');
    if (!mark) return;
    mark.classList.add('is-message');
    brandMessageTimer = window.setTimeout(() => {
      mark.classList.remove('is-message'); brandMessageTimer = 0;
    }, 1100);
  };
  const syncBrandVisibility = () => {
    app.classList.toggle('brand-motion-paused', document.hidden);
    syncConnectionBrandAnimation();
    if (document.hidden) {
      window.clearTimeout(brandMessageTimer); brandMessageTimer = 0;
      app.querySelector('.takt-brand.is-message')?.classList.remove('is-message');
    }
  };
  document.addEventListener('visibilitychange', syncBrandVisibility);
  syncBrandVisibility();

  const refreshVisiblePresence = () => {
    if (document.hidden) return;
    serverState?.chats.forEach((chat) => syncChatCardStatus(chat.id));
    refreshHeaderStatus();
  };
  window.setInterval(refreshVisiblePresence, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { void checkConnection(); void refreshOpenNotificationStatus(); refreshVisiblePresence(); }
  });
  void checkConnection();
  outboxChannel?.addEventListener('message', (event) => {
    if (event.data?.source === outboxTabId || Number(event.data?.userId) !== Number(serverState?.current_user?.id || 0)) return;
    void restoreOutbox().then(() => activeChatId
      ? openChat(activeChatId, true, app.classList.contains('chat-open')).catch(() => {}) : null).then(() => scheduleOutboxFlush());
  });
  window.addEventListener('pagehide', (event) => {
    suspendForegroundSync();
    suspendYoutubePlayback();
    if (currentCall) cleanupCall('', false);
    captureLocalComposer();
    // A normal navigation closes connections after pending transactions settle.
    // Closing here races with the outbox/draft writes started before navigation.
    if (event.persisted) clientDatabases.forEach((database) => database.close());
    clientDatabases.clear();
    conversationDatabasePromise = null;
    outboxDatabasePromise = null;
    composerDatabasePromise = null;
    durableBlobDatabasePromise = null;
    startupDatabasePromise = null;
    captureConversationViewport();
    void flushOperationalMetrics(true);
    stopTyping();
    suspendPresence(true);
    realtimeRunning = false;
    realtimeAbort?.abort();
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !serverState?.current_user) return;
    if (cachedStartupPending) { void resumeStartupSession(); return; }
    // pagehide closes local databases and stops realtime even for the back/forward cache.
    restartRealtime();
    schedulePoll();
    scheduleOutboxFlush();
    void loadState(true).catch(() => {});
  });

  const syncSettingsNavigation = () => {
    const open = !profilePopover.hidden || settingsDialog.open;
    const settings = app.querySelector('.mobile-settings-button');
    settings?.classList.toggle('is-active', open);
    settings?.setAttribute('aria-expanded', String(open));
    app.querySelectorAll('.rail-button[data-view]').forEach((button) => {
      button.classList.toggle('is-active', (!mobileLayoutPreference.matches || !open) && !pinterestActive && button.dataset.view === currentView);
    });
    syncNavigationSemantics();
  };
  new MutationObserver(syncSettingsNavigation).observe(profilePopover, { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(syncSettingsNavigation).observe(settingsDialog, { attributes: true, attributeFilter: ['open'] });
  document.addEventListener('takt:custom-appearance', () => setTheme(currentTheme(), {animate: false, persist: false, sync: false}));
  setTheme(initialTheme, { animate: false, persist: false, sync: false });
  setMessageColor(initialMessageColor, { persist: false, sync: false });
  syncNativeSafeArea();
  syncLauncherIconSettings();
  syncNativeUpdateUI();
  syncInstallAppButton();
  void ensureServiceWorker().catch(() => {});
  syncSoundControl();
  syncComposerState();
  setAuthMode('login');
  const resumeStartupSession = () => {
    if (startupSessionTask) return startupSessionTask;
    const task = waitForClientOperation(prepareDeviceKey()).then(establishFrontendSession)
      .then((authenticated) => authenticated ? bootAuthenticated() : null)
      .catch(handleStartupFailure).finally(() => { if (startupSessionTask === task) startupSessionTask = null; });
    startupSessionTask = task;
    return task;
  };
  window.addEventListener('storage', (event) => {
    if (event.key !== startupCache?.key) return;
    startupCache.invalidate();
    if (serverState?.current_user && Number(event.newValue) !== Number(serverState.current_user.id)) showAuth();
  });
  cachedStartupRestoreTask = restoreCachedStartup().catch((error) => {
    if (cachedStartupPending) { syncStartupConnection(); showComposerSaveError(error); }
  });
  void resumeStartupSession().then(async () => {
    const invite = location.hash.match(/^#invite=([a-zA-Z0-9]+)$/)?.[1];
    if (invite && serverState) {
      try { const data = await requestJson(`/api/invites/${invite}/join`, { method: 'POST' }); history.replaceState(null, '', '/'); await loadState(false); switchView('spaces'); await navigateToChat(data.chat.id); showToast(tr('Вы присоединились к группе', 'You joined the group')); }
      catch (error) { showToast(error.message); }
    }
    const linkedChat = Number(location.hash.match(/^#chat=(\d+)$/)?.[1] || 0);
    if (linkedChat && serverState?.chats.some((chat) => Number(chat.id) === linkedChat)) {
      history.replaceState(null, '', '/');
      await navigateToChat(linkedChat);
    }
    const nativeLinkedChat = Number(nativeFcmBridge()?.consumePendingChatId?.() || 0);
    if (nativeLinkedChat && serverState?.chats.some((chat) => Number(chat.id) === nativeLinkedChat)) {
      await navigateToChat(nativeLinkedChat);
    }
  }).catch(handleStartupFailure);
  void checkForUpdate();
  schedulePoll();
// Keep form controls as the source of truth, but present their choices in the
// app's top layer instead of Android's unthemed native select window.
(() => {
  let picker = null;
  let observer = null;
  const close = () => { if (picker?.open) picker.close(); };
  const open = (select) => {
    if (picker || select.disabled || select.multiple || select.size > 1) return;
    const dialog = document.createElement('dialog');
    picker = dialog; dialog.className = 'app-choice-dialog';
    dialog.setAttribute('aria-labelledby', 'app-choice-title');
    const header = document.createElement('header');
    const title = document.createElement('h2'); title.id = 'app-choice-title';
    const label = select.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll('select').forEach(node => node.remove());
    title.textContent = select.getAttribute('aria-label') || label?.textContent?.trim() || 'Выберите вариант';
    const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = '×';
    dismiss.setAttribute('aria-label', 'Закрыть'); dismiss.addEventListener('click', close);
    header.append(title, dismiss);
    const list = document.createElement('div'); list.className = 'app-choice-list';
    list.setAttribute('role', 'listbox'); list.setAttribute('aria-labelledby', title.id);
    dialog.append(header, list);
    const render = () => {
      const focused = document.activeElement?.dataset.choiceIndex;
      list.replaceChildren();
      [...select.options].forEach((option, index) => {
        if (option.hidden || option.parentElement?.hidden) return;
        const button = document.createElement('button'); button.type = 'button';
        button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(option.selected));
        button.dataset.choiceIndex = String(index); button.textContent = option.textContent;
        button.disabled = option.disabled || (option.parentElement?.tagName === 'OPTGROUP' && option.parentElement.disabled);
        button.tabIndex = option.selected ? 0 : -1;
        button.addEventListener('click', () => {
          if (select.disabled || !select.isConnected || select.options[index] !== option || button.disabled) return;
          const changed = select.selectedIndex !== index;
          select.selectedIndex = index;
          if (changed) {
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
          close();
        });
        list.append(button);
      });
      if (focused !== undefined) list.querySelector(`[data-choice-index="${focused}"]`)?.focus();
    };
    render();
    observer = new MutationObserver(render);
    observer.observe(select, { childList: true, subtree: true, attributes: true });
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }
    });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();event.stopPropagation();
      const items = [...list.querySelectorAll('button:not(:disabled)')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    });
    dialog.addEventListener('close', () => {
      observer?.disconnect(); observer = null; picker = null; dialog.remove();
      if (select.isConnected && !select.disabled) select.focus({ preventScroll: true });
    }, { once: true });
    (document.fullscreenElement || document.body).append(dialog);
    dialog.showModal();
    (list.querySelector('[aria-selected="true"]:not(:disabled)') || list.querySelector('button:not(:disabled)') || dismiss).focus();
  };
  const intercept = event => {
    const select = event.target.closest?.('select');
    if (!select || select.disabled || select.multiple || select.size > 1) return;
    event.preventDefault(); event.stopImmediatePropagation(); open(select);
  };
  document.addEventListener('pointerdown', event => {
    const select = event.target.closest?.('select');
    if (event.button !== 0 || !select || select.disabled || select.multiple || select.size > 1) return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, true);
  document.addEventListener('click', intercept, true);
  document.addEventListener('keydown', event => {
    if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key) && event.target.tagName === 'SELECT') intercept(event);
  }, true);
})();
// End themed choices
})();
