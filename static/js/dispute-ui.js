/* The analysis flow is deliberately separate from sending, drafts and history.
 * Only an explicitly reviewed minimal packet may cross the request boundary. */
((root) => {
  'use strict';
  const createController = ({ dialog, privacy, candidates, people, context, request, openDialog, tr = (ru) => ru }) => {
    if (!dialog || !privacy) return null;
    const document = dialog.ownerDocument;
    const find = (key) => dialog.querySelector(`[data-dispute-${key}]`);
    const chooser = find('chooser'), preview = find('preview'), result = find('result');
    const quoteList = find('quotes'), selectionList = find('selection'), question = find('question');
    const consent = find('consent'), send = find('send'), status = find('status');
    let generation = 0, session = null, entries = [], selected = new Set(), episode = null;
    let draft = null, aliases = [], available = false, busy = false, controller = null, configController = null;
    const element = (tag, className, copy) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (copy !== undefined) node.textContent = copy;
      return node;
    };
    const current = () => dialog.open && session !== null && context() === session;
    const showStatus = (copy, error = false) => {
      status.textContent = copy;
      status.classList.toggle('is-error', error);
      status.hidden = !copy;
    };
    const updateSend = () => {
      const oversized = Boolean(draft) && new TextEncoder().encode(JSON.stringify(packetFromDraft())).byteLength > 65536;
      const sizeNotice = find('size');
      sizeNotice.hidden = !oversized;
      sizeNotice.textContent = oversized
        ? tr('Фрагмент больше 64 КиБ в UTF-8. Сократите текст перед отправкой; ничего не отправлено.', 'The UTF-8 excerpt exceeds 64 KiB. Shorten the text before sending; nothing was sent.') : '';
      send.disabled = !available || !consent.checked || busy || !draft?.quotes.length || oversized;
      send.textContent = busy ? tr('Разбираем…', 'Analyzing…') : tr('Отправить фрагмент в облако', 'Send excerpt to the cloud');
    };
    const setStage = (stage) => {
      chooser.hidden = stage !== 'select'; preview.hidden = stage !== 'preview'; result.hidden = stage !== 'result';
      find('step').textContent = stage === 'select' ? tr('1 · Выбор реплик', '1 · Select messages')
        : stage === 'preview' ? tr('2 · Проверка перед отправкой', '2 · Review before sending')
          : tr('3 · Разбор выбранного эпизода', '3 · Analysis of the selected episode');
    };
    const invalidateConsent = () => { consent.checked = false; updateSend(); };
    const setBusy = (value) => {
      busy = value;
      preview.setAttribute('aria-busy', String(value));
      for (const node of preview.querySelectorAll('textarea, input, button')) node.disabled = value;
      updateSend();
    };
    const packetFromDraft = () => ({
      version: 1, confirmed: true, question: draft.question,
      quotes: draft.quotes.map(({ participant, text }, index) => ({ number: index + 1, participant, text })),
    });
    const renderQuotes = () => {
      quoteList.replaceChildren();
      for (const [index, quote] of draft.quotes.entries()) {
        const card = element('section', 'dispute-quote');
        const header = element('div', 'dispute-quote-heading');
        header.append(element('strong', '', `${tr('Цитата', 'Quote')} ${index + 1} · ${tr('Участник', 'Participant')} ${quote.participant}`));
        const remove = element('button', 'dispute-text-button', tr('Убрать', 'Remove'));
        remove.type = 'button';
        remove.setAttribute('aria-label', `${tr('Убрать цитату', 'Remove quote')} ${index + 1}`);
        remove.addEventListener('click', () => {
          draft.quotes.splice(index, 1); invalidateConsent(); renderQuotes();
          showStatus(draft.quotes.length ? '' : tr('Добавьте хотя бы одну реплику, вернувшись к выбору.', 'Return to selection and add at least one message.'), true);
        });
        header.append(remove);
        const editor = element('textarea'); editor.rows = Math.min(8, Math.max(3, quote.text.split('\n').length + 1));
        editor.value = quote.text; editor.setAttribute('aria-label', `${tr('Текст цитаты', 'Quote text')} ${index + 1}`);
        editor.autocomplete = 'off'; editor.spellcheck = false;
        editor.addEventListener('input', () => { quote.text = editor.value; invalidateConsent(); });
        card.append(header, editor); quoteList.append(card);
      }
      find('count').textContent = `${draft.quotes.length} / 40 ${tr('реплик', 'messages')}`;
      updateSend();
    };
    const readConfig = async () => {
      const revision = generation;
      configController?.abort(); configController = new AbortController();
      const active = configController;
      const timer = setTimeout(() => active.abort(), 8000);
      available = false; updateSend();
      find('availability').textContent = tr('Проверяем доступность облачного разбора…', 'Checking cloud analysis availability…');
      try {
        const config = await request('/api/dispute-analysis/config', { signal: active.signal, cache: 'no-store' });
        if (!current() || revision !== generation) return;
        available = config.available === true;
        find('availability').textContent = available
          ? tr('Облачный разбор доступен · OpenAI', 'Cloud analysis available · OpenAI')
          : tr('Облачный разбор ещё не подключён на сервере. Фрагмент можно подготовить, но отправка недоступна.', 'Cloud analysis is not configured on the server. You can prepare an excerpt, but sending is unavailable.');
        find('policy').textContent = String(config.privacy_notice || tr('Выбранный текст получает внешний провайдер. У него могут действовать сроки хранения запросов.', 'The selected text is sent to an external provider whose retention policies apply.'));
      } catch {
        if (!current() || revision !== generation) return;
        find('availability').textContent = tr('Не удалось проверить сервер. Ничего из переписки не отправлено. Можно повторить проверку.', 'Could not check the server. No conversation content was sent. You can check again.');
      } finally {
        clearTimeout(timer);
        if (revision === generation) updateSend();
        if (configController === active) configController = null;
      }
    };
    const updateSelection = () => {
      find('selected-count').textContent = `${selected.size} / 40 ${tr('выбрано', 'selected')}`;
      find('prepare').disabled = !selected.size || selected.size > 40;
    };
    const renderSelection = () => {
      selectionList.replaceChildren();
      for (const entry of entries) {
        const label = element('label', 'dispute-select-row');
        const checkbox = element('input'); checkbox.type = 'checkbox'; checkbox.checked = selected.has(entry.id);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked && selected.size >= 40) {
            checkbox.checked = false; showStatus(tr('Можно выбрать не более 40 реплик.', 'Select at most 40 messages.'), true); return;
          }
          if (checkbox.checked) selected.add(entry.id); else selected.delete(entry.id);
          updateSelection();
        });
        const copy = element('span', 'dispute-select-copy');
        copy.append(element('strong', '', entry.sender || tr('Участник', 'Participant')),
          element('span', '', Array.from(entry.body).slice(0, 200).join('') + (Array.from(entry.body).length > 200 ? '…' : '')));
        label.append(checkbox, copy); selectionList.append(label);
      }
      if (!entries.length) selectionList.append(element('p', 'dispute-note', tr('В открытом фрагменте нет текстовых реплик. Загрузите нужный участок переписки и откройте разбор снова.', 'No text messages in the visible excerpt. Load the desired conversation section and open analysis again.')));
      updateSelection();
    };
    const prepare = () => {
      if (!current()) { close(); return; }
      try {
        const chosen = entries.filter((entry) => selected.has(entry.id));
        episode = privacy.createEpisode(chosen, { people: aliases, question: tr('Помоги спокойно разобрать спор: сравни аргументы и укажи, каких данных не хватает.', 'Help calmly analyze this dispute: compare arguments and identify missing information.') });
        draft = { question: episode.packet.question, quotes: episode.packet.quotes.map((quote) => ({ ...quote })) };
        question.value = draft.question; invalidateConsent(); renderQuotes();
        const redactionLabels = { person: tr('имена', 'names'), handle: tr('логины', 'usernames'),
          email: tr('почта', 'emails'), url: tr('ссылки', 'links'), phone: tr('телефоны', 'phones'),
          identifier: tr('идентификаторы', 'identifiers') };
        const counts = episode.redactions.map(({ kind, count }) => `${redactionLabels[kind] || tr('другие данные', 'other data')}: ${count}`).join(' · ');
        find('redactions').textContent = counts ? `${tr('Обнаруженные замены', 'Detected replacements')}: ${counts}`
          : tr('Автоматических замен не найдено. Всё равно проверьте текст.', 'No automatic replacements found. Please still review the text.');
        showStatus(''); setStage('preview'); question.focus({ preventScroll: true });
      } catch {
        showStatus(tr('Не удалось подготовить выборку. Допустимо 1–40 текстовых реплик, до 3000 символов каждая, всего до 24000, и до 8 участников. Сократите выборку; ничего не отправлено.', 'Could not prepare selection. Choose 1–40 text messages, up to 3000 characters each, 24000 total, from at most 8 participants. Reduce the selection; nothing was sent.'), true);
      }
    };
    const cleanDraft = () => {
      if (!draft || busy) return false;
      // This is intentionally before confirmation, never an invisible server-side
      // rewrite. If edits expose more data, show the changed preview again.
      let changed = false;
      const clean = (value) => {
        const output = privacy.redactText(value, aliases);
        const text = typeof output === 'string' ? output : output.text;
        changed = changed || text !== value; return text;
      };
      draft.question = clean(draft.question);
      draft.quotes.forEach((quote) => { quote.text = clean(quote.text); });
      if (changed) {
        question.value = draft.question; invalidateConsent(); renderQuotes();
        showStatus(tr('Обнаружены дополнительные личные данные. Проверьте обновлённый фрагмент и подтвердите его заново. Ничего не отправлено.', 'Additional personal data was detected. Review the updated excerpt and confirm again. Nothing was sent.'));
      }
      return changed;
    };
    const renderResult = (analysis, sentPacket) => {
      result.replaceChildren();
      const section = (title, copy) => {
        const node = element('section', 'dispute-result-section');
        node.append(element('h3', '', title), element('p', '', copy)); return node;
      };
      const evidence = (numbers) => {
        const line = element('div', 'dispute-evidence');
        for (const number of numbers || []) {
          if (!sentPacket.quotes.some((quote) => quote.number === number)) continue;
          line.append(element('span', '', `${tr('Цитата', 'Quote')} ${number}`));
        }
        return line;
      };
      result.append(section(tr('Суть ситуации', 'Situation'), analysis.summary));
      for (const position of analysis.positions || []) {
        if (!sentPacket.quotes.some((quote) => quote.participant === position.participant)) continue;
        const node = section(`${tr('Участник', 'Participant')} ${position.participant}`, position.position);
        node.append(evidence(position.evidence)); result.append(node);
      }
      const assessment = section(tr('Оценка аргументов', 'Assessment of arguments'), analysis.assessment.conclusion);
      const supported = analysis.assessment.better_supported;
      if (sentPacket.quotes.some((quote) => quote.participant === supported)) {
        assessment.append(element('p', 'dispute-note', `${tr('В этом фрагменте лучше подкреплены аргументы участника', 'This excerpt better supports the arguments of participant')} ${supported}.`));
      } else if (supported === 'unclear' || supported === 'neither') {
        assessment.append(element('p', 'dispute-note', supported === 'unclear'
          ? tr('Для уверенного вывода недостаточно данных.', 'There is not enough evidence for a confident conclusion.')
          : tr('В выбранном фрагменте ни одна позиция не подкреплена достаточно.', 'Neither position is sufficiently supported in this excerpt.')));
      }
      assessment.append(evidence(analysis.assessment.evidence)); result.append(assessment);
      if (analysis.uncertainties.length) {
        const node = element('section', 'dispute-result-section'); node.append(element('h3', '', tr('Чего не хватает для вывода', 'Missing context')));
        const list = element('ul'); for (const value of analysis.uncertainties) list.append(element('li', '', value)); node.append(list); result.append(node);
      }
      result.append(section(tr('Как продолжить разговор', 'Next step'), analysis.next_step));
      result.append(element('p', 'dispute-note', tr('Это оценка ИИ по выбранному фрагменту, а не установление истины. Результат не отправлен в чат.', 'This is an AI assessment of a selected excerpt, not a determination of truth. The result has not been posted to the chat.')));
      const sources = element('details', 'dispute-sources'); sources.append(element('summary', '', tr('Какие цитаты получил ИИ', 'Quotes sent to the AI')));
      for (const quote of sentPacket.quotes) sources.append(section(`${tr('Цитата', 'Quote')} ${quote.number} · ${tr('Участник', 'Participant')} ${quote.participant}`, quote.text));
      result.append(sources);
      const again = element('button', 'dispute-secondary', tr('Вернуться к фрагменту', 'Return to excerpt')); again.type = 'button';
      again.addEventListener('click', () => { invalidateConsent(); showStatus(''); setStage('preview'); }); result.append(again);
      setStage('result'); result.querySelector('h3')?.setAttribute('tabindex', '-1'); result.querySelector('h3')?.focus({ preventScroll: true });
    };
    const submit = async () => {
      if (!current()) { close(); return; }
      if (busy || !available || !consent.checked || !draft?.quotes.length) return;
      try {
        if (cleanDraft()) return;
        const packet = packetFromDraft(); privacy.validatePacket(packet);
        if (new TextEncoder().encode(JSON.stringify(packet)).byteLength > 65536) {
          invalidateConsent(); updateSend(); return;
        }
        const revision = generation;
        controller = new AbortController(); const active = controller;
        const timer = setTimeout(() => active.abort(), 70000);
        setBusy(true); showStatus(tr('Отправлен только подтверждённый фрагмент. Закрытие окна остановит ожидание, но уже отправленный запрос может быть обработан.', 'Only the confirmed excerpt was sent. Closing stops waiting, but a submitted request may still be processed.'));
        try {
          const response = await request('/api/dispute-analysis', { method: 'POST', body: JSON.stringify(packet), signal: active.signal, cache: 'no-store' });
          if (!current() || generation !== revision) return;
          const analysis = response.analysis;
          if (!analysis || typeof analysis.summary !== 'string' || !Array.isArray(analysis.positions)
              || typeof analysis.assessment?.conclusion !== 'string' || !Array.isArray(analysis.uncertainties)
              || typeof analysis.next_step !== 'string') throw new Error('INVALID_ANALYSIS');
          showStatus(''); renderResult(analysis, packet);
        } catch (error) {
          if (!current() || generation !== revision) return;
          showStatus(error.code === 'AI_RATE_LIMITED' || error.status === 429
            ? tr('Лимит разборов временно исчерпан. Попробуйте позже; автоматического повтора не будет.', 'Analysis limit reached. Try later; there will be no automatic retry.')
            : tr('Разбор не завершён. Причиной может быть соединение, настройка API или отказ модели. Фрагмент сохранён в этом окне; автоматического повтора не будет.', 'Analysis did not complete. Check connectivity or API setup; the model may have declined. The excerpt remains in this window; no automatic retry will occur.'), true);
        } finally {
          clearTimeout(timer);
          if (revision === generation) { setBusy(false); invalidateConsent(); }
          if (controller === active) controller = null;
        }
      } catch {
        invalidateConsent(); showStatus(tr('Проверьте размер и содержимое фрагмента: до 40 непустых реплик по 3000 символов, всего 24000; вопрос до 1500 символов. Ничего не отправлено.', 'Check excerpt limits: up to 40 nonempty quotes of 3000 characters each, 24000 total, question up to 1500. Nothing was sent.'), true);
      }
    };
    const clear = () => {
      ++generation; controller?.abort(); configController?.abort(); controller = configController = null;
      session = null; entries = []; selected.clear(); episode = draft = null; aliases = [];
      available = false; busy = false; consent.checked = false; question.value = '';
      selectionList.replaceChildren(); quoteList.replaceChildren(); result.replaceChildren();
      preview.removeAttribute('aria-busy'); showStatus(''); updateSend();
    };
    const close = () => { clear(); if (dialog.open) dialog.close(); };
    const open = (messageId = null) => {
      if (dialog.open) close(); clear();
      session = context(); if (session === null) return;
      // All candidates come from the already rendered section of this chat.
      // Opening the chooser never downloads extra history or any attachment.
      entries = candidates().map(({ id, kind, body, sender, sender_id, sender_username }) => ({ id: String(id), kind, body, sender, sender_id, sender_username }));
      aliases = people(); selected = new Set(messageId && entries.some((entry) => entry.id === String(messageId)) ? [String(messageId)] : []);
      find('title').textContent = tr('Разобрать ситуацию', 'Analyze a situation');
      renderSelection(); setStage('select'); setBusy(false); openDialog(dialog); void readConfig();
    };
    question.addEventListener('input', () => { if (draft) draft.question = question.value; invalidateConsent(); });
    consent.addEventListener('change', updateSend);
    find('prepare').addEventListener('click', prepare);
    find('back').addEventListener('click', () => { if (!busy) { invalidateConsent(); showStatus(''); setStage('select'); } });
    find('clean').addEventListener('click', () => { if (!cleanDraft()) showStatus(tr('Дополнительных замен не найдено. Проверьте личные обстоятельства вручную.', 'No additional replacements found. Review personal circumstances manually.')); });
    find('refresh').addEventListener('click', () => { if (!busy) void readConfig(); });
    send.addEventListener('click', () => { void submit(); });
    find('close').addEventListener('click', close);
    dialog.addEventListener('close', () => { if (!dialog.open) clear(); });
    root.addEventListener?.('pagehide', close);
    return Object.freeze({ open, close });
  };
  const createChatController = ({ app, messageArea, messagesById, getState, getActiveChatId, request, openDialog, tr }) => {
    const candidates = () => {
      const entries = [];
      for (const row of messageArea.querySelectorAll('.message-row[data-message-id]')) {
        const message = messagesById.get(String(row.dataset.messageId));
        if (!message || message.deleted || message.pending || message.failed || message.kind === 'system'
          || typeof message.body !== 'string') continue;
        const body = message.body.trim();
        if (!body || (message.media && /^(?:GIF|Стикер|Sticker)$/i.test(body))
          || (message.voice && /^(?:Голосовое сообщение|Voice message|Аудио|Audio)$/i.test(body))) continue;
        entries.push({
          id: message.id, kind: message.kind, body: message.body, sender: message.sender,
          sender_id: message.sender_id, sender_username: message.sender_username || message.username,
        });
      }
      return entries;
    };

    const people = () => {
      const state = getState();
      const chatId = Number(getActiveChatId());
      const chat = state?.chats.find((item) => Number(item.id) === chatId);
      const identities = new Map();
      const add = ({ id, name, username }) => identities.set(JSON.stringify([id, name, username]), { id, name, username });
      for (const person of [state?.current_user, ...(chat?.members || [])]) {
        if (person) add({ id: person.id, name: person.display_name || person.name, username: person.username });
      }
      for (const message of messagesById.values()) {
        add({ id: message.sender_id, name: message.sender, username: message.sender_username || message.username });
      }
      return [...identities.values()];
    };

    const context = () => {
      const userId = getState()?.current_user?.id;
      const chatId = getActiveChatId();
      return userId && chatId ? `${userId}/${chatId}` : null;
    };
    return createController({
      dialog: app.querySelector('[data-dispute-dialog]'), privacy: root.TaktDisputePrivacy,
      candidates, people, context, request, openDialog, tr,
    });
  };
  root.TaktDisputeUI = Object.freeze({ createController, createChatController });
})(globalThis);
