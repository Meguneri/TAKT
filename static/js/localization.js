(() => {
'use strict';

window.TaktLocalization = ({ app, onLocaleChange, showToast }) => {
  const storageKey = 'takt.locale';
  let currentLocale = 'ru';
  try { if (localStorage.getItem(storageKey) === 'en') currentLocale = 'en'; } catch {}
  const getLocale = () => currentLocale;
  const tr = (ru, en) => getLocale() === 'en' ? en : ru;
  const uiTranslations = new Map([
    ['Качество фотографий','Photo quality'],
    ['Больше деталей · до 4096 px','More detail · up to 4096 px'],
    ['Баланс · до 3072 px','Balanced · up to 3072 px'],
    ['Меньше размер · до 1920 px','Smaller file · up to 1920 px'],
    ['Сжатие фотографий:', 'Photo compression:'],
    ['Качество по умолчанию', 'Default quality'],
    ['включено','on'], ['выключено','off'],
    ['Вправо — сжимать JPEG, HEIC и HEIF от 1 МБ. Остальные файлы не изменятся.', 'Right — compress JPEG, HEIC and HEIF from 1 MB. Other files stay unchanged.'],
    ['Влево — сжатие выключено. Фото отправляются без изменений, в исходном качестве.', 'Left — compression is off. Photos are sent unchanged, in their original quality.'],
    ['Сообщить об ошибке','Report a bug'],
    ['Мои обращения','My requests'], ['Ответ поддержки','Support reply'], ['Есть ответ','Answered'],
    ['или', 'or'], ['Завершить все другие сеансы', 'End all other sessions'],
    ['Поделиться пином', 'Share a pin'], ['Открыть Pinterest ↗', 'Open Pinterest ↗'],
    ['Откройте Pinterest в браузере, где вы уже вошли в аккаунт. Скопируйте адрес пина и вставьте его сюда.', 'Open Pinterest in the browser where you are signed in. Copy the pin address and paste it here.'],
    ['В браузере ↗', 'In browser ↗'], ['Пин в чат', 'Share pin'], ['Выбрать чат', 'Choose a chat'],
    ['Ссылка на пин', 'Pin URL'], ['Открыть внутри Такта', 'Open in Takt'],
    ['Вернуться в Такт', 'Return to Takt'], ['Закрыть Pinterest', 'Close Pinterest'],
    ['Назад в Pinterest', 'Back in Pinterest'], ['Вперёд в Pinterest', 'Forward in Pinterest'],
    ['Обновить Pinterest', 'Reload Pinterest'], ['Pinterest — изолированный раздел', 'Pinterest — isolated space'],
    ['Запись голосового сообщения', 'Voice recording'], ['Длительность записи', 'Recording duration'],
    ['Прослушать запись перед отправкой', 'Listen before sending'],
    ['Разобрать ситуацию', 'Analyze a situation'], ['Разобрать ситуацию с ИИ', 'Analyze a situation with AI'],
    ['ИИ получает только выбранный и проверенный фрагмент. Вложения, аватарки и скрытый текст ответов не передаются.', 'The AI receives only the selected and reviewed excerpt. Attachments, avatars and hidden reply text are not sent.'],
    ['Проверить снова', 'Check again'], ['Подготовить фрагмент', 'Prepare excerpt'],
    ['Выберите нужные реплики из уже открытого участка переписки. Остальная история автоматически не загружается.', 'Select messages from the already loaded conversation section. No other history is downloaded automatically.'],
    ['Текст будет передан OpenAI. Замена имён не гарантирует анонимности: удалите узнаваемые личные обстоятельства. Это весь фрагмент для отправки — его можно редактировать.', 'The text will be sent to OpenAI. Replacing names does not guarantee anonymity: remove identifying personal circumstances. This is the entire excerpt to be sent; you can edit it.'],
    ['Что нужно разобрать?', 'What would you like to analyze?'], ['Скрыть данные ещё раз', 'Redact data again'],
    ['Условия обработки данных', 'Data processing terms'],
    ['Я проверил весь фрагмент и согласен передать его в облако. ИИ может ошибаться; ответ будет виден только мне.', 'I have reviewed the entire excerpt and agree to send it to the cloud. AI can make mistakes; the answer will be shown only to me.'],
    ['Назад к выбору', 'Back to selection'], ['Отправить фрагмент в облако', 'Send excerpt to the cloud'],
    ['Качество', 'Quality'], ['Скорость', 'Speed'], ['Качество видео', 'Video quality'],
    ['Скорость воспроизведения', 'Playback speed'], ['Позиция видео', 'Video position'],
    ['Повторить загрузку', 'Retry loading'], ['Полный экран', 'Fullscreen'],
    ['Заполнить экран', 'Fill screen'], ['Громкость', 'Volume'],
    ['Назад на 5 секунд', 'Back 5 seconds'], ['Вперёд на 5 секунд', 'Forward 5 seconds'],
    ['Такт — анонимный мессенджер без лишнего.', 'Takt is an anonymous messenger without the clutter.'],
    ['Анонимный мессенджер без лишнего.', 'An anonymous messenger without the clutter.'],
    ['Основная навигация', 'Main navigation'], ['Чаты', 'Chats'], ['Группы', 'Groups'], ['Ленты', 'Feeds'], ['Звонки', 'Calls'],
    ['Только счётчики в открытом Такте', 'Only show badges while Takt is active'],
    ['Без звука и всплывающих сообщений на этом устройстве. В фоне уведомления работают как обычно.', 'No sounds or message pop-ups on this device. Background notifications work as usual.'],
    ['Режим тишины', 'Quiet mode'], ['Сменить тему', 'Change theme'], ['Профиль', 'Profile'], ['Все разговоры', 'All conversations'], ['Входящие', 'Inbox'],
    ['Загрузка переписок', 'Loading conversations'], ['Загружаем ваши чаты…', 'Loading your chats…'],
    ['Новый чат', 'New chat'], ['Поиск', 'Search'], ['Требуют внимания', 'Need attention'], ['Остальное может подождать', 'Everything else can wait'],
    ['Разобрать', 'Review'], ['Фильтр входящих сообщений', 'Inbox filters'], ['Новые', 'New'], ['К ответу', 'To reply'], ['Отложено', 'Snoozed'], ['Все', 'All'], ['Ответить', 'Reply'], ['Позже', 'Later'],
    ['Непрочитано одно сообщение', 'One unread message'], ['Новых входящих нет', 'No new messages'],
    ['Настройки', 'Settings'], ['Закрыть настройки', 'Close settings'], ['Мой профиль', 'My profile'], ['Все настройки', 'All settings'], ['Аккаунт', 'Account'], ['Настройки устройства', 'Device settings'], ['Данные и поддержка', 'Data and support'], ['Корзина диалогов', 'Chat trash'], ['Корзина', 'Trash'],
    ['Диалоги скрыты только у вас. Их можно восстановить или удалить окончательно.', 'Chats are hidden only for you. You can restore or permanently delete them.'],
    ['Действия с диалогом', 'Chat actions'], ['Открыть чат', 'Open chat'], ['Открыть профиль', 'Open profile'], ['Пометить непрочитанным', 'Mark as unread'], ['Отметить прочитанным', 'Mark as read'],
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
    ['Поиск чатов и сообщений', 'Search chats and messages'], ['Люди', 'People'], ['Результаты поиска', 'Search results'],
    ['Стрелки вверх и вниз выбирают результат. Enter открывает его. Esc закрывает поиск.', 'Use Up and Down to select a result. Enter opens it. Escape closes search.'],
    ['Стрелки вверх и вниз выбирают человека. Enter добавляет его в поле участников.', 'Use Up and Down to choose a person. Enter adds them to the participants field.'],
    ['Область поиска', 'Search scope'], ['Этот чат', 'This chat'],
    ['Что вы хотите найти?', 'What do you want to find?'], ['Закрыть', 'Close'], ['Например: отчёт сентябрь', 'For example: September report'],
    ['Файлы', 'Files'], ['Ссылки', 'Links'], ['Все чаты', 'All chats'], ['Все чаты (Ctrl/⌘+Shift+F)', 'All chats (Ctrl/⌘+Shift+F)'],
    ['Поиск всегда показывает исходные сообщения.', 'Search always links to the original messages.'], ['Поиск доступен только внутри ваших чатов', 'Search is limited to your chats'],
    ['Когда напомнить?', 'When should we remind you?'], ['Через 30 минут', 'In 30 minutes'],
    ['Вечером', 'Evening'], ['Завтра утром', 'Tomorrow morning'],
    ['Когда снова открою Такт', 'When I open Takt again'], ['Личная заметка', 'Private note'],
    ['видна только вам', 'only you can see it'], ['Например, сверить расходы', 'For example, check the expenses'],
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
    ['Вход и защита', 'Sign-in and security'], ['Продолжить с Google','Continue with Google'], ['Войти с ключом доступа','Sign in with a passkey'], ['Код из вкладки Google','Code from the Google tab'], ['Код из приложения','Authenticator code'], ['Понимаю риск и хочу использовать этот пароль','I understand the risk and want to use this password'], ['Забыли пароль?', 'Forgot password?'], ['Код восстановления', 'Recovery code'],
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
    ['Если выбрать все устройства, эта тема и цвет появятся и на них.', 'Choosing all devices applies this theme and color to them too.'],
    ['Тема', 'Theme'], ['Фон KDA FIRESTAR', 'KDA FIRESTAR wallpaper'],
    ['Выбор изображения отключает чередование на этом устройстве.', 'Selecting an image stops rotation on this device.'],
    ['Пример переписки','Conversation preview'], ['Мира','Mira'], ['Встретимся у маяка?','Meet by the lighthouse?'], ['Буду к семи','I’ll be there by seven'],
    ['Что занимает место','Storage details'], ['Переписка и черновики останутся на месте.','Your messages and drafts will stay here.'],
    ['Оформление', 'Appearance'], ['Тёмная', 'Dark'], ['Графит', 'Graphite'], ['Космос', 'Cosmos'], ['Светлая', 'Light'],
    ['Профили и звонки', 'Profiles and calls'], ['Обложка профиля собеседника', 'Contact profile cover'],
    ['Северное сияние', 'Northern Lights'], ['Цвет темы', 'Theme color'],
    ['Волны вокруг аватара в звонках', 'Waves around the avatar during calls'],
    ['Изменения видны только вам на этом устройстве.', 'Changes are visible only to you on this device.'],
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
    ['Добавить в избранное', 'Add to Saved Messages'],
    ['Удалить из избранного', 'Remove from Saved Messages'],
    ['Копировать', 'Copy'], ['Переслать', 'Forward'], ['Пожаловаться', 'Report'], ['Изменить', 'Edit'], ['Удалить', 'Delete'], ['Создать аккаунт', 'Create account'],
    ['Закрепить', 'Pin'], ['Открепить', 'Unpin'], ['Закреплённое сообщение', 'Pinned message'], ['Открепить сообщение', 'Unpin message'],
    ['Кэш сейчас', 'Cache now'], ['Считаем…', 'Calculating…'], ['Недоступно', 'Unavailable'],
    ['Профиль', 'Profile'], ['Переслать сообщение', 'Forward message'], ['Выберите чат', 'Choose a chat'],
    ['Доступно обновление — обновить страницу', 'Update available — refresh page'],
    ['Обновить', 'Refresh'], ['Повторить подключение', 'Retry connection'], ['Поиск (Ctrl/⌘+F)', 'Search (Ctrl/⌘+F)'],
    ['Обновление приложения', 'App updates'], ['Проверить обновления', 'Check for updates'], ['Загрузка обновления', 'Downloading update'],
    ['Приложение', 'App'], ['Выход из аккаунта', 'Sign out'],
    ['Скачать новую версию', 'Download latest version'], ['Медиа', 'Media'], ['В избранное', 'Add to favorites'], ['Открыть оригинал', 'Open original'], ['Скачать', 'Download'],
    ['Предыдущее медиа', 'Previous media'], ['Следующее медиа', 'Next media'], ['Двойное нажатие — увеличить', 'Double click to zoom'],
    ['Переписка с Антоном', 'Conversation with Anton'], ['в сети · уведомления спокойные', 'online · calm notifications'],
    ['Ответ Антону', 'Reply to Anton'], ['Демо:', 'Demo:'], ['· пароль', '· password'],
  ]);
  const staticTextNodes = [];
  const staticAttributes = [];
  const translatedAttributes = ['placeholder', 'aria-label', 'title', 'content', 'data-search-query'];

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
    for (const element of document.querySelectorAll(translatedAttributes.map(name => `[${name}]`).join(', '))) {
      for (const name of translatedAttributes) {
        const value = element.getAttribute(name);
        if (value && uiTranslations.has(value)) staticAttributes.push({ element, name, ru: value, en: uiTranslations.get(value) });
      }
    }
  };

  const applyStaticLocale = () => {
    const locale = getLocale();
    if (document.documentElement.lang !== locale) document.documentElement.lang = locale;
    for (const item of staticTextNodes) if (item.node.nodeValue !== item[locale]) item.node.nodeValue = item[locale];
    for (const item of staticAttributes) if (item.element.getAttribute(item.name) !== item[locale]) item.element.setAttribute(item.name, item[locale]);
    const label = locale === 'en' ? 'Русский' : 'English';
    for (const node of app.querySelectorAll('[data-language-toggle], [data-language-label]')) if (node.textContent !== label) node.textContent = label;
    const code = locale === 'en' ? 'RU' : 'EN';
    for (const node of app.querySelectorAll('[data-language-code]')) if (node.textContent !== code) node.textContent = code;
  };

  captureStaticTranslations();
  applyStaticLocale();

  const toggleLocale = () => {
    currentLocale = currentLocale === 'ru' ? 'en' : 'ru';
    try { localStorage.setItem(storageKey, currentLocale); } catch {}
    applyStaticLocale();
    onLocaleChange();
    showToast(tr('Русский интерфейс включён', 'English interface enabled'));
  };

  const formatSize = (bytes) => {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} ${tr('Б', 'B')}`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${tr('КБ', 'KB')}`;
    return `${(bytes / 1024 / 1024).toFixed(1)} ${tr('МБ', 'MB')}`;
  };

  return { tr, getLocale, toggleLocale, formatSize };
};
})();
