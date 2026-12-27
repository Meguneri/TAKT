/* Message search filters, excerpts, pagination and source navigation. */
(() => {
'use strict';

// Native buttons keep Tab, Enter and Space behavior. Arrow keys are a shortcut
// between the input and results, never a replacement for text-field editing.
window.TaktSearchKeys = (event, input, results, more) => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const fromInput = event.target === input;
  if (fromInput ? !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)
    : !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return false;
  const buttons = [...results.querySelectorAll('button:not(:disabled)')];
  if (more && !more.hidden && !more.disabled && buttons.length) buttons.push(more);
  const index = buttons.indexOf(event.target);
  if (!buttons.length || (!fromInput && index < 0)) return false;
  event.preventDefault();
  let target;
  if (event.key === 'End' || (fromInput && event.key === 'ArrowUp')) target = buttons.at(-1);
  else if (event.key === 'Home' || fromInput) target = buttons[0];
  else if (event.key === 'ArrowUp') target = buttons[index - 1] || input;
  else target = buttons[index + 1] || event.target;
  target.focus();
  target.scrollIntoView?.({ block: 'nearest' });
  return true;
};

window.TaktMessageSearch = ({
  app, getState, getLocale, getActiveChatId, make, makeAvatar, tr, requestJson, waitForClientOperation,
  compactMediaPreview, attachmentPreviewLabel, openAppDialog, closeFloatingMenus, navigateToSource, openSearchChat, openPeopleSearch,
}) => {
  const searchDialog = app.querySelector('[data-search-dialog]');
  const globalSearch = app.querySelector('[data-global-search]');
  const searchResults = app.querySelector('[data-search-results]');
  const searchFilters = [...app.querySelectorAll('[data-search-filter]')];
  const searchStatus = app.querySelector('[data-search-status]');
  const searchMore = app.querySelector('[data-search-more]');
  const searchChats = searchDialog.querySelector('[data-search-chats]');
  let searchingChats = false;
  let searchController = null;
  let searchCursor = null;
  let searchSpecKey = '';
  let searchTimer = 0;
  let searchRequestToken = 0;

  let retainedSearch = null;
  let searchScrollTop = 0;
  searchDialog.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed') searchScrollTop = searchDialog.querySelector('.dialog-shell').scrollTop;
  });
  searchDialog.querySelector('.dialog-shell').addEventListener('scroll', (event) => {
    if (searchDialog.open) searchScrollTop = event.target.scrollTop;
  }, { passive: true });
  const searchContextKey = () => JSON.stringify([Number(getState()?.current_user?.id), getState()?.event_cursor, globalSearch.value, ...searchFilters.map(field => field.value)]);
  const syncSearchControls = () => {
    const chat = searchFilters.find(field => field.dataset.searchFilter === 'chat_id');
    const kind = searchFilters.find(field => field.dataset.searchFilter === 'kind').value;
    searchChats.setAttribute('aria-pressed', String(searchingChats));
    searchDialog.querySelector('.search-scope').hidden = searchingChats;
    searchDialog.querySelector('.search-filters').hidden = searchingChats;
    searchDialog.querySelectorAll('[data-search-scope]').forEach(button => {
      button.disabled = button.dataset.searchScope === 'current' && !getActiveChatId();
      button.setAttribute('aria-pressed', String(button.dataset.searchScope === 'all' ? !chat.value : Boolean(chat.value) && Number(chat.value) === Number(getActiveChatId())));
    });
    searchDialog.querySelector('[data-search-scope-label]').textContent = chat.value
      ? chat.selectedOptions[0]?.textContent || '' : tr('По всей истории ваших чатов', 'Across your chat history');
    searchDialog.querySelectorAll('[data-search-kind]').forEach(button => button.setAttribute('aria-pressed', String(!searchingChats && button.dataset.searchKind === kind)));
  };
  const clearFilters = () => {
    searchFilters.forEach(field => { field.value = field.dataset.searchFilter === 'kind' ? 'all' : ''; });
  };
  const openSearch = (chatId = undefined) => {
    closeFloatingMenus();
    if (chatId !== undefined) searchingChats = false;
    if (chatId === null) clearFilters();
    const chatFilter = searchFilters.find((field) => field.dataset.searchFilter === 'chat_id');
    const selected = chatId === undefined ? chatFilter.value : chatId === null ? '' : String(chatId);
    chatFilter.replaceChildren(new Option(tr('Все чаты', 'All chats'), ''));
    (getState()?.chats || []).forEach((chat) => chatFilter.append(new Option(chat.title, String(chat.id))));
    chatFilter.value = [...chatFilter.options].some((option) => option.value === selected) ? selected : '';
    syncSearchControls();
    openAppDialog(searchDialog);
    if (!searchingChats && retainedSearch?.key === searchContextKey()) {
      searchDialog.querySelector('.dialog-shell').scrollTop = retainedSearch.scroll; searchMore.disabled = false;
    } else void renderSearch(globalSearch.value);
    globalSearch.focus({ preventScroll: true });
    globalSearch.select();
  };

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

  let excerptSegmenter;
  const searchExcerptParts = (result, query) => {
    const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е');
    const normalizedQuery = normalize(query).trim();
    const tokens = [...new Set(normalizedQuery.match(/[\p{L}\p{N}_]+/gu) || (normalizedQuery ? [normalizedQuery] : []))];
    const attachments = result.attachments || (result.attachment ? [result.attachment] : []);
    const candidates = [
      { text: result.body || '', label: '' },
      { text: result.transcript || '', label: tr('Расшифровка', 'Transcript') },
      ...attachments.map(item => ({ text: item.name || '', label: tr('Имя файла', 'File name') })),
    ].filter(item => item.text);
    let selected = candidates[0] || { text: attachmentPreviewLabel(attachments[0], attachments.length), label: '' };
    if (candidates.length > 1 && tokens.length) {
      let best = 0;
      for (const candidate of candidates) {
        const content = normalize(candidate.text);
        const score = tokens.filter(token => content.includes(token)).length;
        if (score > best) { selected = candidate; best = score; }
        if (best === tokens.length) break;
      }
    }
    const text = selected.text;
    // Plain Russian and ASCII keep one UTF-16 unit per grapheme after folding.
    // Only complex text needs a mapping back to the original grapheme boundaries.
    let segments, offsets, folded;
    if (/^[\t\n -~А-Яа-яЁё]*$/.test(text)) {
      folded = normalize(text);
    } else {
      if (!excerptSegmenter && typeof Intl.Segmenter === 'function') {
        excerptSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      }
      let fallbackIndex = 0;
      segments = excerptSegmenter ? [...excerptSegmenter.segment(text)]
        : [...text].map(segment => { const item = { segment, index: fallbackIndex }; fallbackIndex += segment.length; return item; });
      folded = '';
      offsets = [];
      for (const { segment, index } of segments) {
        const normalized = normalize(segment);
        for (let i = 0; i < normalized.length; i += 1) offsets.push({ start: index, end: index + segment.length });
        folded += normalized;
      }
    }
    const ranges = [];
    for (const token of tokens) {
      let index = folded.indexOf(token);
      while (index >= 0) {
        ranges.push(offsets ? [offsets[index].start, offsets[index + token.length - 1].end] : [index, index + token.length]);
        index = folded.indexOf(token, index + token.length);
      }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const first = ranges[0]?.[0] || 0;
    const desiredStart = Math.max(0, first - 55);
    const start = segments ? segments.find(item => item.index >= desiredStart)?.index || 0 : desiredStart;
    const desiredEnd = Math.max(start + 220, ranges[0]?.[1] || 0);
    const end = segments ? segments.find(item => item.index >= desiredEnd)?.index ?? text.length : Math.min(desiredEnd, text.length);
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

  const renderChatMatches = (query) => {
    const fold = value => String(value || '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е');
    const words = fold(query).trim().split(/\s+/).filter(Boolean);
    for (const chat of getState()?.chats || []) {
      if (chat.removed_at || chat.trashed_at) continue;
      const name = fold(chat.title + (chat.peer_username ? ' @' + chat.peer_username : ''));
      if (!words.every(word => name.includes(word))) continue;
      const button = make('button', 'search-source');
      button.type = 'button';
      button.dataset.searchConversation = chat.id;
      const copy = make('div', 'search-source-copy');
      const heading = make('span', 'search-source-heading');
      heading.append(make('strong', '', chat.title));
      const label = chat.peer_username ? '@' + chat.peer_username : chat.kind === 'group'
        ? tr('Группа', 'Group') : tr('Чат', 'Chat');
      copy.append(heading, make('span', '', label));
      const avatar = makeAvatar('avatar avatar-blue', chat.avatar, chat.title);
      avatar.setAttribute('aria-hidden', 'true');
      button.append(avatar, copy);
      searchResults.append(button);
    }
    const count = searchResults.childElementCount;
    searchStatus.textContent = count ? tr(`Найдено чатов — ${count}`, `Chats found — ${count}`)
      : tr('Чатов с таким названием нет.', 'No chats match this name.');
  };

  const renderSearch = async (query, append = false) => {
    if (searchTimer) { window.clearTimeout(searchTimer); searchTimer = 0; }
    const focusAppended = append && globalThis.document?.activeElement === searchMore;
    let firstAppended;
    const requestToken = ++searchRequestToken;
    searchController?.abort();
    const controller = new AbortController(); searchController = controller;
    searchMore.hidden = true; searchMore.disabled = true;
    if (!append) { searchResults.replaceChildren(); searchCursor = null; }
    try {
      if (searchingChats) {
        searchSpecKey = '';
        renderChatMatches(query);
        return;
      }
      const params = searchParameters(query);
      const spec = params.toString();
      if (append && spec !== searchSpecKey) {
        append = false;
        searchResults.replaceChildren(); searchCursor = null;
      }
      searchSpecKey = spec;
      if (!spec) {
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
          avatar.setAttribute('aria-hidden', 'true');
          const copy = make('div', 'search-source-copy');
          const preview = compactMediaPreview(result, 'search-media-preview');
          const excerpt = searchExcerptParts(result, query);
          const excerptNode = make('span', 'search-source-excerpt');
          if (excerpt.label) excerptNode.append(make('small', 'search-excerpt-label', `${excerpt.label}: `));
          excerpt.parts.forEach(part => excerptNode.append(make(part.match ? 'mark' : 'span', '', part.text)));
          const heading = make('span', 'search-source-heading');
          heading.append(make('strong', '', result.sender), make('span', 'search-source-chat', result.chat_title));
          copy.append(heading, excerptNode);
          card.append(avatar); if (preview) { card.classList.add('has-preview'); card.append(preview); }
          card.append(copy, make('time', '', new Date(result.created_at).toLocaleDateString(getLocale() === 'en' ? 'en-GB' : 'ru-RU')));
          if (!firstAppended) firstAppended = card;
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
      const count = searchResults.childElementCount;
      searchStatus.textContent = count ? tr(`Показано сообщений — ${count}. Сначала новые.`, `Messages shown — ${count}. Newest first.`)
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
        if (focusAppended && searchDialog.open && [document.body, searchMore].includes(document.activeElement)) {
          (firstAppended || (!searchMore.hidden && searchMore) || globalSearch).focus();
        }
      }
    }
  };

  const scheduleSearch = () => {
    ++searchRequestToken; searchController?.abort();
    searchResults.replaceChildren();
    searchMore.hidden = true;
    searchStatus.textContent = '';
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { searchTimer = 0; void renderSearch(globalSearch.value); }, 220);
  };
  searchChats.addEventListener('click', () => {
    searchingChats = !searchingChats;
    syncSearchControls();
    void renderSearch(globalSearch.value);
    globalSearch.focus();
    globalSearch.select();
  });
  searchDialog.querySelector('[data-search-people]').addEventListener('click', () => {
    const query = globalSearch.value;
    closeSearch();
    openPeopleSearch(query);
  });
  searchFilters.forEach((field) => field.addEventListener(field.tagName === 'SELECT' ? 'change' : 'input', () => { syncSearchControls(); scheduleSearch(); }));
  searchDialog.querySelectorAll('[data-search-scope]').forEach(button => button.addEventListener('click', () => {
    const chat = searchFilters.find(field => field.dataset.searchFilter === 'chat_id');
    chat.value = button.dataset.searchScope === 'current' && getActiveChatId() ? String(getActiveChatId()) : '';
    syncSearchControls(); void renderSearch(globalSearch.value);
  }));
  searchMore.addEventListener('click', () => void renderSearch(globalSearch.value, searchMore.dataset.append === 'true'));
  searchDialog.addEventListener('close', () => {
    if (searchDialog.open) return;
    retainedSearch = !searchController && !searchTimer && !searchingChats && searchSpecKey ? { key: searchContextKey(), scroll: searchScrollTop } : null;
    ++searchRequestToken; searchController?.abort(); window.clearTimeout(searchTimer); searchTimer = 0;
  });
  searchDialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (window.TaktSearchKeys(event, globalSearch, searchResults, searchMore)) return;
    if (event.key === 'Enter' && event.target.matches('input') && !event.isComposing && !event.defaultPrevented) {
      event.preventDefault();
      const pending = renderSearch(globalSearch.value);
      const token = searchRequestToken;
      pending.then(() => {
        if (searchDialog.open && token === searchRequestToken && document.activeElement === globalSearch) {
          searchResults.querySelector('button')?.focus();
        }
      });
    }
  });
  app.querySelector('[data-search-reset]').addEventListener('click', () => {
    clearFilters();
    syncSearchControls();
    void renderSearch(globalSearch.value);
  });
  searchResults.addEventListener('click', (event) => {
    const chat = event.target.closest('[data-search-conversation]');
    if (chat) {
      const id = Number(chat.dataset.searchConversation);
      if (getState()?.chats?.some(item => Number(item.id) === id && !item.trashed_at && !item.removed_at)) {
        closeSearch();
        void openSearchChat(id);
      }
      return;
    }
    const source = event.target.closest('[data-search-message-id]');
    if (!source) return;
    const chatId = Number(source.dataset.searchChatId);
    const messageId = Number(source.dataset.searchMessageId);
    navigateToSource(chatId, messageId, () => searchDialog.close());
  });


  globalSearch.addEventListener('input', scheduleSearch);
  app.addEventListener('click', (event) => {
    const hint = event.target.closest('[data-search-kind]');
    if (hint) {
      const filter = searchFilters.find(field => field.dataset.searchFilter === 'kind');
      filter.value = !searchingChats && filter.value === hint.dataset.searchKind ? 'all' : hint.dataset.searchKind;
      searchingChats = false;
      syncSearchControls(); void renderSearch(globalSearch.value);
    }
  });

  const closeSearch = () => {
    if (searchDialog.open) searchDialog.close();
  };
  const resetSearch = () => {
    ++searchRequestToken;
    searchController?.abort();
    searchController = null;
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    retainedSearch = null;
    searchSpecKey = '';
    searchCursor = null;
    searchScrollTop = 0;
    searchStatus.textContent = '';
    searchResults.classList.remove('is-loading');
    searchResults.replaceChildren();
    searchMore.hidden = true;
    searchingChats = false;
    globalSearch.value = '';
    clearFilters();
    searchFilters.find(field => field.dataset.searchFilter === 'chat_id').replaceChildren();
    searchDialog.querySelector('[data-search-scope-label]').textContent = '';
    closeSearch();
  };

  const revokeSearchAccess = (id) => {
    const filter = searchFilters.find(field => field.dataset.searchFilter === 'chat_id');
    const affected = searchingChats || !filter.value || Number(filter.value) === Number(id);
    if (affected) resetSearch();
    else [...filter.options].find(option => Number(option.value) === Number(id))?.remove();
  };

  const isMessageSearchShortcut = (event) => !event.altKey && !event.shiftKey
    && !event.isComposing && (event.ctrlKey || event.metaKey)
    && (event.code === 'KeyF' || ['f', 'а'].includes(event.key.toLowerCase()));
  const messageSearchChatScope = (chatId) => Number(chatId) || null;

  return { openSearch, closeSearch, resetSearch, revokeSearchAccess, isMessageSearchShortcut, messageSearchChatScope };
};
})();
