(() => {
'use strict';

window.TaktMediaPicker = ({
  app, mediaPicker, mediaSearch, mediaResults, mediaTabs, emojiCategories, stickerSources, giphyAttribution,
  messageInput, messageMenu, attachmentPopover, mediaViewer, mediaViewerFavorite, mobileLayoutPreference, motionPreference,
  getLocale, getState, getChatId, getMenuMessage, getViewerItem,
  make, tr, iconMarkup, showToast, requestJson: sendRequestJson, waitForClientOperation,
  enqueueOutboxItem, dismissMobileKeyboard, showPopover, hidePopover,
}) => {
  // A stalled lookup must not leave a cached promise blocking every future search.
  const pickerRequest = async (run, signal) => {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    try { return await waitForClientOperation(run(controller.signal), 12000, cancel); }
    finally { signal?.removeEventListener('abort', cancel); }
  };
  const requestJson = (url, options = {}) => pickerRequest(
    signal => sendRequestJson(url, { ...options, signal }), options.signal);
  const mediaCatalog = window.TaktMediaCatalog({ requestJson, motionPreference, tr });
  let mediaSearchTimer = 0;
  let mediaTab = 'emoji';
  let stickerSource = 'heroes';
  let emojiGroup = 'recent';
  let giphyResults = new Map();
  let favoriteMedia = new Map();
  let favoritesLoaded = false;
  let favoritesUserId = null;
  let favoriteLoadPromise = null;
  let favoriteRequestToken = 0;
  let favoritesAccountVersion = 0;
  const favoriteMutations = new Set();

  // Stable shortcodes are ordinary message text, so drafts, editing, search,
  // forwarding and the existing outbox keep their original behavior.
  const hotsCatalog = window.TaktHotsCatalog;
  const customEmojis = new Map((hotsCatalog?.heroes || []).flatMap((hero) => hotsCatalog.emotions.map(([emotion, ru, en], index) => {
    const token = `:hots_${hero.id}_${emotion}:`;
    return [token, {token, ru: `${hero.ru} · ${ru}`, en: `${hero.en} · ${en}`,
      url: `/static/packs/hots/${hero.emojiPack || 'emojis-v1.svg'}#${hero.id}-${index}`}];
  })));
  const nativeHotsFrames = new Map();
  const loadNativeHotsFrames = (atlas) => {
    if (!nativeHotsFrames.has(atlas)) {
      // WebKit can repeatedly parse the entire SVG atlas for each fragment.
      // Read it once and use the original PNG frames for the picker tiles.
      const request = pickerRequest(async signal => {
        const response = await fetch(atlas, { signal });
        if (!response.ok) throw new Error(`Could not load HoTS atlas (${response.status})`);
        const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
        const images = [...svg.querySelectorAll('svg > image')];
        const frames = new Map();
        for (const [index, view] of [...svg.querySelectorAll('svg > view')].entries()) {
          const source = images[index]?.getAttribute('href');
          if (source?.startsWith('data:image/png;base64,')) frames.set(view.id, source);
        }
        if (!frames.size) throw new Error('Empty HoTS atlas');
        return frames;
      }).catch(() => {
        nativeHotsFrames.delete(atlas);
        return new Map();
      });
      nativeHotsFrames.set(atlas, request);
    }
    return nativeHotsFrames.get(atlas);
  };
  for (const [token, item] of window.TaktEmojiPacks?.byToken || []) customEmojis.set(token, item);
  const customEmojiImage = (emoji, lazy = false) => {
    const square = emoji.token.startsWith(':takt_');
    const image = make('img', square ? 'hots-emoji takt-emoji' : 'hots-emoji');
    image.alt = emoji.token; image.title = getLocale() === 'en' ? emoji.en : emoji.ru;
    image.setAttribute('aria-label', image.title);
    image.width = square ? 32 : 48; image.height = 32; image.decoding = 'async'; image.draggable = false;
    if (lazy) image.loading = 'lazy';
    if (lazy && !square && document.documentElement.dataset.nativePlatform === 'macos') {
      const [atlas, frame] = emoji.url.split('#');
      void loadNativeHotsFrames(atlas).then((frames) => { image.src = frames.get(frame) || emoji.url; });
    } else {
      image.src = emoji.url;
    }
    return image;
  };
  const appendHotsText = (node, text) => {
    let cursor = 0;
    for (const match of text.matchAll(/:(?:hots|takt)_[a-z]+_[a-z]+:/g)) {
      const emoji = customEmojis.get(match[0]);
      if (!emoji) continue;
      if (match.index > cursor) node.append(document.createTextNode(text.slice(cursor, match.index)));
      node.append(customEmojiImage(emoji)); cursor = match.index + match[0].length;
    }
    if (cursor < text.length) node.append(document.createTextNode(text.slice(cursor)));
  };
  const hotsSticker = (hero) => ({
    provider: 'takt', provider_id: `hots-${hero.id}`, kind: 'sticker',
    url: window.taktNativeApiResourceUrl?.(`/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`) || `/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`,
    preview_url: window.taktNativeApiResourceUrl?.(`/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`) || `/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`,
    title: `${getLocale() === 'en' ? hero.en : hero.ru} · ${hero.emotion}`, width: 512, height: 512,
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
    const query = mediaSearch.value.trim().toLocaleLowerCase(getLocale());
    const sections = document.createDocumentFragment();
    sections.append(make('p', 'hots-pack-note', tr('Оригинальные эмодзи из Heroes of the Storm', 'Original Heroes of the Storm emoji')));
    for (const hero of hotsCatalog?.heroes || []) {
      const items = hotsCatalog.emotions.map(([emotion]) => customEmojis.get(`:hots_${hero.id}_${emotion}:`))
        .filter((emoji) => !query || `${emoji.ru} ${emoji.en} ${emoji.token}`.toLocaleLowerCase(getLocale()).includes(query));
      if (!items.length) continue;
      const section = make('section', 'emoji-section');
      section.append(make('h3', 'emoji-section-title', getLocale() === 'en' ? hero.en : hero.ru));
      const grid = make('div', 'emoji-grid');
      for (const emoji of items) grid.append(emojiFavoriteTile(emoji.token));
      section.append(grid);
      sections.append(section);
    }
    if (sections.childElementCount === 1) sections.append(make('p', 'media-empty', tr('Ничего не нашлось', 'Nothing found')));
    mediaResults.className = 'media-results emoji-sections';
    mediaResults.replaceChildren(sections);
    mediaResults.scrollTop = 0;
  };
  const renderHeroStickers = () => {
    const query = mediaSearch.value.trim().toLocaleLowerCase(getLocale());
    mediaResults.replaceChildren(); mediaResults.className = 'media-results';
    mediaResults.append(make('p', 'hots-pack-note', tr('Герои HoTS · авторские стикеры Такта', 'HoTS heroes · Takt fan-art stickers')));
    const grid = make('div', 'hero-sticker-grid');
    giphyResults = new Map();
    (hotsCatalog?.heroes || []).filter((hero) => !query || `${hero.ru} ${hero.en} ${hero.emotion}`.toLocaleLowerCase(getLocale()).includes(query)).forEach((hero) => {
      const button = make('button', 'hero-sticker-option'); button.type = 'button'; button.dataset.heroSticker = hero.id;
      const label = getLocale() === 'en' ? hero.en : hero.ru;
      button.setAttribute('aria-label', `${tr('Отправить стикер', 'Send sticker')}: ${label}`);
      const sticker = hotsSticker(hero);
      const image = make('img'); image.src = sticker.url; image.alt = ''; image.loading = 'lazy'; image.decoding = 'async'; image.width = 128; image.height = 128;
      const item = favoriteItem(sticker);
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
    ...(globalThis.TaktEmojiPacks?.groups || []),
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
  const knownEmoji = new Set(emojiGroups.flatMap((group) => group.items));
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
    const hasRecent = recentEmoji().length > 0;
    if (emojiGroup === 'recent' && !hasRecent) emojiGroup = emojiGroups[1].id;
    emojiCategories.replaceChildren();
    emojiGroups.forEach((group) => {
      if (group.id === 'recent' && !hasRecent) return;
      const button = make('button', group.id === emojiGroup ? 'is-active' : '', group.icon || '');
      button.type = 'button'; button.dataset.emojiGroup = group.id;
      button.title = getLocale() === 'en' ? group.en : group.ru;
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', String(group.id === emojiGroup));
      if (group.cover) {
        const cover = customEmojiImage(group.cover);
        cover.alt = ''; cover.title = button.title; cover.setAttribute('aria-hidden', 'true');
        button.append(cover);
      }
      emojiCategories.append(button);
    });
  };

  const renderEmojiResults = () => {
    const query = mediaSearch.value.trim().toLocaleLowerCase(getLocale());
    const groups = emojiGroups.map((group) => {
      const items = group.id === 'recent' ? (query ? [] : recentEmoji()) : group.items;
      return { group, items: !query ? items : items.filter((emoji) => {
        const item = customEmojis.get(emoji);
        const terms = item ? `${item.ru} ${item.en} ${item.keywords} ${item.fallback}` : emojiKeywords.get(emoji) || '';
        return `${emoji} ${group.ru} ${group.en} ${terms}`.toLocaleLowerCase(getLocale()).includes(query);
      }) };
    }).filter(({ items }) => items.length);
    mediaResults.replaceChildren();
    mediaResults.className = 'media-results emoji-sections';
    if (!groups.length) {
      mediaResults.append(make('p', 'media-empty', tr('Ничего не нашлось', 'Nothing found')));
      return;
    }
    const sections = document.createDocumentFragment();
    groups.forEach(({ group, items }) => {
      const section = make('section', 'emoji-section');
      section.dataset.emojiSection = group.id;
      section.append(make('h3', 'emoji-section-title', getLocale() === 'en' ? group.en : group.ru));
      const grid = make('div', 'emoji-grid');
      items.forEach((emoji) => {
        grid.append(emojiFavoriteTile(emoji));
      });
      section.append(grid);
      sections.append(section);
    });
    mediaResults.append(sections);
    mediaResults.scrollTop = 0;
  };

  const insertEmoji = (emoji) => {
    const start = messageInput.selectionStart ?? messageInput.value.length;
    const end = messageInput.selectionEnd ?? start;
    messageInput.setRangeText(emoji, start, end, 'end');
    rememberEmoji(emoji);
    if (mediaTab === 'emoji' && !emojiCategories.querySelector('[data-emoji-group="recent"]')) renderEmojiCategories();
    if (!mobileLayoutPreference.matches) messageInput.focus();
    if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input'));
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
  const viewerFavoriteItem = () => {
    const item = getViewerItem();
    if (!item?.providerId) return null;
    if (item.providerId.startsWith('takt:')) return heroFavoriteItem(item.providerId);
    return {
      id: item.providerId, title: item.title, url: item.url, previewUrl: item.previewUrl,
      kind: item.kind === 'sticker' ? 'sticker' : 'gif', width: item.width, height: item.height,
    };
  };

  const emojiFavoriteItem = (value) => {
    const emoji = customEmojis.get(value);
    if (!emoji && !knownEmoji.has(value)) return null;
    return {provider: 'emoji', id: value, kind: 'emoji', title: emoji ? (getLocale() === 'en' ? emoji.en : emoji.ru) : value};
  };
  const emojiFavoriteTile = (value) => {
    const item = emojiFavoriteItem(value);
    const tile = make('div', 'emoji-tile');
    const button = make('button', 'emoji-option', value);
    button.type = 'button'; button.dataset.emojiValue = value;
    button.setAttribute('aria-label', item?.title || value);
    const emoji = customEmojis.get(value);
    if (emoji) {
      const image = customEmojiImage(emoji, true);
      image.setAttribute('aria-hidden', 'true');
      button.replaceChildren(image);
    }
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
    const menuMessage = getMenuMessage();
    if (!menuMessage?.media?.provider_id) return;
    const label = messageMenu.querySelector('[data-menu-favorite-label]');
    if (!label) return;
    if (favoriteMedia.has(mediaFavoriteKey(menuMessage.media))) {
      label.textContent = tr('Убрать из коллекции', 'Remove from collection');
    } else {
      label.textContent = menuMessage.media.kind === 'sticker'
        ? tr('В коллекцию стикеров', 'Add to sticker collection') : tr('В коллекцию GIF', 'Add to GIF collection');
    }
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
    if (mediaViewer.open && getViewerItem()?.providerId === String(providerId)) {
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
    const query = mediaSearch.value.trim().toLocaleLowerCase(getLocale());
    const items = [...favoriteMedia.values()].filter((item) => !query || `${item.title} ${item.kind} ${item.id}`.toLocaleLowerCase(getLocale()).includes(query));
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

  const loadGiphyResults = async () => {
    const requestedTab = mediaTab;
    mediaResults.className = 'media-results is-loading';
    mediaResults.replaceChildren(make('p', 'media-empty', tr('Загружаем каталог…', 'Loading catalog…')));
    try {
      const items = await mediaCatalog.search({
        kind: requestedTab === 'sticker' ? 'sticker' : 'gif',
        lang: getLocale(),
        query: mediaSearch.value.trim().slice(0, 50),
      });
      if (items && mediaTab === requestedTab) renderGiphyTiles(items);
    } catch (error) {
      if (mediaTab !== requestedTab) return;
      mediaResults.className = 'media-results';
      mediaResults.replaceChildren(make('p', 'media-empty', error.message));
    }
  };

  const renderMediaPicker = () => {
    window.clearTimeout(mediaSearchTimer);
    mediaSearchTimer = 0;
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
      mediaCatalog.cancelSearch();
      if (localStickers) renderHeroStickers(); else renderHotsResults();
    } else if (mediaTab === 'favorite') {
      mediaCatalog.cancelSearch();
      const requestedTab = mediaTab;
      mediaResults.className = 'media-results is-loading';
      mediaResults.replaceChildren(make('p', 'media-empty', tr('Загружаем избранное…', 'Loading favorites…')));
      void loadFavoriteMedia().then(() => {
        if (mediaTab === requestedTab && mediaPicker && !mediaPicker.hidden) renderFavoriteResults();
      }).catch((error) => {
        if (mediaTab === requestedTab && mediaPicker && !mediaPicker.hidden) mediaResults.replaceChildren(make('p', 'media-empty', error.message));
      });
    } else if (providerTab) void loadGiphyResults();
    else { mediaCatalog.cancelSearch(); renderEmojiCategories(); renderEmojiResults(); }
  };

  const openMediaPicker = (tab = 'emoji') => {
    const chat = getState()?.chats?.find((item) => Number(item.id) === Number(getChatId()));
    if (chat?.read_only || chat?.feed_key) return;
    mediaTab = ['emoji', 'hots', 'gif', 'sticker', 'favorite'].includes(tab) ? tab : 'emoji';
    dismissMobileKeyboard();
    hidePopover(attachmentPopover);
    showPopover(mediaPicker);
    renderMediaPicker();
    if (!mobileLayoutPreference.matches) window.setTimeout(() => mediaSearch.focus(), 40);
  };

  const sendGiphyMedia = async (item) => {
    if (!item || !getChatId()) return;
    const chatId = Number(getChatId());
    const chat = getState()?.chats?.find((entry) => Number(entry.id) === chatId);
    if (chat?.read_only || chat?.feed_key) return;
    hidePopover(mediaPicker);
    const clientId = crypto.randomUUID();
    const media = {
      provider: 'giphy', provider_id: item.id, kind: item.kind, url: item.url,
      preview_url: item.previewUrl || item.url, title: item.title || '', width: item.width, height: item.height,
    };
    await enqueueOutboxItem({
      clientId, userId: Number(getState().current_user.id), chatId, type: 'media',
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
    const chat = getState()?.chats?.find((item) => Number(item.id) === Number(getChatId()));
    if (!hero || !chat || chat.read_only || chat.feed_key) return;
    const media = hotsSticker(hero);
    hidePopover(mediaPicker);
    await enqueueOutboxItem({
      clientId: crypto.randomUUID(), userId: Number(getState().current_user.id), chatId: Number(getChatId()), type: 'media',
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

  const hasHotsEmoji = (value) => customEmojis.has(value);
  const getFavoriteMedia = (key) => favoriteMedia.get(key);
  const setMediaFavoritesAccount = (userId) => {
    if (favoritesUserId === userId && userId !== null) return;
    ++favoritesAccountVersion; favoriteMutations.clear();
    ++favoriteRequestToken; favoriteLoadPromise = null;
    favoriteMedia.clear(); favoritesLoaded = false; favoritesUserId = userId;
  };

  const handleMediaPickerClick = (event) => {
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
      // Jump within the current list without rebuilding hundreds of tiles.
      if (mediaSearch.value || mediaSearchTimer || emojiGroup === 'recent') {
        window.clearTimeout(mediaSearchTimer);
        mediaSearchTimer = 0;
        mediaSearch.value = '';
        renderEmojiResults();
      }
      syncCategorySelection();
      const section = [...mediaResults.querySelectorAll('[data-emoji-section]')]
        .find((item) => item.dataset.emojiSection === emojiGroup);
      if (section) {
        // A category jump can precede the browser's lazy-load visibility pass.
        // Start just this pack, including tiles below the fold on small screens.
        for (const image of section.querySelectorAll('img.takt-emoji')) image.loading = 'eager';
        mediaResults.scrollTop = section.getBoundingClientRect().top
          - mediaResults.getBoundingClientRect().top + mediaResults.scrollTop;
      }
    }
    const emojiOption = event.target.closest('[data-emoji-value]');
    if (emojiOption) insertEmoji(emojiOption.dataset.emojiValue);
    const giphyOption = event.target.closest('[data-giphy-id]');
    if (giphyOption) void sendCatalogMedia(giphyResults.get(giphyOption.dataset.giphyId));
  };

  const handleMediaPickerKey = (event) => {
    const mediaTabButton = event.target.closest?.('[data-media-tab]');
    if (mediaTabButton && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const currentIndex = mediaTabs.indexOf(mediaTabButton);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? mediaTabs.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + mediaTabs.length) % mediaTabs.length;
      const nextTab = mediaTabs[nextIndex];
      mediaTab = nextTab.dataset.mediaTab; mediaSearch.value = ''; renderMediaPicker(); nextTab.focus();
      return true;
    }
    return false;
  };

  const syncCategorySelection = () => {
    emojiCategories.querySelectorAll('[data-emoji-group]').forEach((button) => {
      const active = button.dataset.emojiGroup === emojiGroup;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };
  const bindMediaPicker = () => {
    mediaSearch.addEventListener('input', () => {
      mediaCatalog.cancelSearch();
      window.clearTimeout(mediaSearchTimer);
      mediaSearchTimer = window.setTimeout(() => {
        mediaSearchTimer = 0;
        if (mediaTab === 'hots') renderHotsResults();
        else if (mediaTab === 'sticker' && stickerSource === 'heroes') renderHeroStickers();
        else if (mediaTab === 'emoji') renderEmojiResults();
        else if (mediaTab === 'favorite') renderFavoriteResults();
        else void loadGiphyResults();
      }, ['emoji', 'hots', 'favorite'].includes(mediaTab) || (mediaTab === 'sticker' && stickerSource === 'heroes') ? 80 : 360);
    });
    window.TaktBindMediaFavoriteGestures({
      app, mediaPicker, mediaResults, make, tr, favoriteItemFromControl, toggleMediaFavorite,
      getAccountVersion: () => favoritesAccountVersion, isFavorite: key => favoriteMedia.has(key),
    });
    mediaResults.addEventListener('scroll', () => {
      if (mediaTab !== 'emoji' || mediaSearch.value.trim()) return;
      const sections = [...mediaResults.querySelectorAll('[data-emoji-section]')];
      const top = mediaResults.getBoundingClientRect().top + 12;
      const visible = sections.filter((section) => section.getBoundingClientRect().top <= top).at(-1) || sections[0];
      if (!visible || emojiGroup === visible.dataset.emojiSection) return;
      emojiGroup = visible.dataset.emojiSection;
      syncCategorySelection();
    }, { passive: true });
  };

  return {
    appendHotsText, hasHotsEmoji, heroStickerBlob, mediaFavoriteKey, favoriteItem, favoriteItemFromControl,
    syncFavoriteButtons, syncFavoriteMessageMenu, getFavoriteMedia, viewerFavoriteItem, loadFavoriteMedia, toggleMediaFavorite, setMediaFavoritesAccount,
    renderMediaPicker, openMediaPicker, handleMediaPickerClick, handleMediaPickerKey, bindMediaPicker
  };
};
})();
