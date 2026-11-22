(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.defineProperty(root, 'TaktDisputePrivacy', { value: api, configurable: false, writable: false });
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';

  // Pure, local preparation only. It never fetches history, reads storage, or sends data.
  // These masks are a convenience, not proof that every identifying detail was found.
  const limits = Object.freeze({ question: 1500, quote: 3000, quotes: 40, total: 24000, participants: 8 });
  const placeholderSource = '\\[(?:имя|контакт|почта|ссылка|телефон|идентификатор|Участник [A-H])\\]';
  const maskedPieces = (text, transform) => text.split(new RegExp(`(${placeholderSource})`, 'g'))
    .map((piece) => new RegExp(`^${placeholderSource}$`).test(piece) ? piece : transform(piece)).join('');
  const count = (value) => Array.from(value).length;
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const fail = (code, message) => { const error = new Error(message); error.code = code; throw error; };
  const string = (value) => typeof value === 'string' ? value.normalize('NFC').trim() : '';
  const identityValue = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? String(value) : typeof value === 'string' && value.trim() && value.length <= 128 ? value.trim() : '';
  const username = (value) => string(value).replace(/^@/, '');
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactKeys = (value, keys) => record(value) && Reflect.ownKeys(value).length === keys.length
    && keys.every((key) => own(value, key));

  function validatePacket(packet) {
    if (!exactKeys(packet, ['version', 'confirmed', 'question', 'quotes']) || packet.version !== 1
      || packet.confirmed !== true || typeof packet.question !== 'string' || count(packet.question) > limits.question
      || !Array.isArray(packet.quotes) || packet.quotes.length < 1 || packet.quotes.length > limits.quotes) {
      fail('INVALID_PACKET', 'Некорректный пакет выбранного фрагмента.');
    }
    let total = 0;
    const participants = new Set();
    for (let index = 0; index < packet.quotes.length; index++) {
      const quote = packet.quotes[index];
      if (!exactKeys(quote, ['number', 'participant', 'text']) || quote.number !== index + 1
        || typeof quote.participant !== 'string' || !/^[A-H]$/.test(quote.participant)
        || typeof quote.text !== 'string' || !quote.text.trim() || count(quote.text) > limits.quote) {
        fail('INVALID_QUOTE', 'Проверьте нумерацию, участников и размер выбранных цитат.');
      }
      total += count(quote.text); participants.add(quote.participant);
    }
    if (total > limits.total || participants.size > limits.participants) {
      fail('EPISODE_TOO_LARGE', 'Выбранный фрагмент слишком большой. Уменьшите выборку, она не будет обрезана автоматически.');
    }
    return true;
  }

  function aliasEntries(aliases) {
    if (aliases === undefined || aliases === null) return [];
    const entries = [];
    const add = (value, participant, kind = 'person') => {
      const alias = string(value);
      if (!alias) return;
      if (count(alias) > 320) fail('INVALID_ALIAS', 'Локальная подпись участника слишком длинная.');
      entries.push({ alias, replacement: /^[A-H]$/.test(participant || '') ? `[Участник ${participant}]`
        : kind === 'handle' ? '[контакт]' : '[имя]', kind });
    };
    if (Array.isArray(aliases)) {
      if (aliases.length > 1040) fail('INVALID_ALIASES', 'Слишком большая локальная карта имён.');
      for (const person of aliases) {
        if (typeof person === 'string') { add(person); continue; }
        if (!record(person)) continue;
        if (typeof person.alias === 'string') add(person.alias, person.participant, person.kind);
        for (const key of ['name', 'display_name', 'sender']) add(person[key], person.participant);
        for (const key of ['username', 'sender_username']) {
          const handle = username(person[key]);
          if (handle) { add(handle, person.participant, 'handle'); add(`@${handle}`, person.participant, 'handle'); }
        }
      }
    } else if (record(aliases)) {
      for (const [alias, participant] of Object.entries(aliases)) add(alias, typeof participant === 'string' ? participant : undefined);
    } else fail('INVALID_ALIASES', 'Некорректная локальная карта имён.');
    const unique = new Map();
    for (const entry of entries) {
      const key = entry.alias.toLocaleLowerCase('ru');
      const prior = unique.get(key);
      if (!prior) unique.set(key, entry);
      else if (prior.replacement !== entry.replacement) unique.set(key, { ...entry, replacement: entry.kind === 'handle' ? '[контакт]' : '[имя]' });
    }
    return [...unique.values()].sort((a, b) => b.alias.length - a.alias.length);
  }

  function redact(text, entries, statistics) {
    if (typeof text !== 'string') fail('INVALID_TEXT', 'Фрагмент должен содержать текст.');
    const hit = (kind, replacement) => { statistics[kind] = (statistics[kind] || 0) + 1; return replacement; };
    const aliases = new Map(entries.map((entry) => [entry.alias.toLocaleLowerCase('ru'), entry]));
    const aliasPattern = entries.length ? new RegExp(`(^|[^\\p{L}\\p{N}_])(${entries.map((entry) => escape(entry.alias)).join('|')})(?=$|[^\\p{L}\\p{N}_])`, 'giu') : null;
    // Mask complete identifiers before names: an alias inside an email or URL must
    // never split that identifier and leave a private local part or path behind.
    // Both existing and newly produced masks are opaque on subsequent passes.
    return maskedPieces(text.normalize('NFC'), (piece) => {
      let value = piece;
      value = value.replace(/[\p{L}\p{N}.!#$%&'*+\/=?^_`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu,
        () => hit('email', '[почта]'));
      value = value.replace(/(?:https?|ftp|file|takt-api):\/\/[^\s<>"'`]+|data:[^\s<>"']+|www\.[^\s<>"'`]+|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(?:[\p{L}]{2,24}|xn--[a-z0-9-]{2,59})(?::\d{1,5})?(?:[/?#][^\s<>"'`]*)?/giu,
        () => hit('url', '[ссылка]'));
      value = value.replace(/(^|[^\p{L}\p{N}_])((?:пароль|password|token|токен|api[_ -]?key|ключ[ ]api)[ \t]*[:=#][ \t]*)[^\s,;]{3,}/giu,
        (match, prefix, label) => prefix + label + hit('identifier', '[идентификатор]'));
      value = value.replace(/(^|[^\p{L}\p{N}_])((?:паспорт|passport|инн|снилс|iban|номер[ ](?:сч[её]та|карты|договора))[ \t]*[:№#=-]?[ \t]*)(?:\d[\d \t-]{5,26}\d|[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30})(?=$|[^\p{L}\p{N}_])/giu,
        (match, prefix, label) => prefix + label + hit('identifier', '[идентификатор]'));
      value = value.replace(/\b\d{3}-\d{3}-\d{3}[ -]?\d{2}\b/g, () => hit('identifier', '[идентификатор]'));
      value = value.replace(/[\p{Nd}]{20,}/gu, () => hit('identifier', '[идентификатор]'));
      value = value.replace(/(^|[^\p{L}\p{N}_])(?:\+?[\p{Nd}][\p{Nd} \t().-]{4,80}[\p{Nd}])(?=$|[^\p{L}\p{N}_])/gu,
        (match, prefix) => {
          const candidate = match.slice(prefix.length), digits = candidate.match(/\p{Nd}/gu)?.length || 0;
          // Ordinary ISO and local dates are not phone numbers.
          if (digits < 7 || /^\d{4}-\d{2}-\d{2}$|^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/.test(candidate)) return match;
          return prefix + hit(digits > 15 ? 'identifier' : 'phone', digits > 15 ? '[идентификатор]' : '[телефон]');
        });
      return maskedPieces(value, (unmasked) => {
        if (aliasPattern) unmasked = unmasked.replace(aliasPattern, (match, prefix, alias) => {
          const entry = aliases.get(alias.toLocaleLowerCase('ru'));
          return prefix + hit(entry.kind, entry.replacement);
        });
        return unmasked.replace(/(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,63}/gu,
          (match, prefix) => prefix + hit('handle', '[контакт]'));
      });
    });
  }

  function redactText(text, aliases) { return redact(text, aliasEntries(aliases), Object.create(null)); }

  function speaker(message) {
    const id = identityValue(message.sender_id), handle = username(message.sender_username || message.username), name = string(message.sender);
    const key = id ? `id:${id}` : handle ? `username:${handle.toLocaleLowerCase('ru')}` : name ? `name:${name.toLocaleLowerCase('ru')}` : '';
    if (!key) fail('MISSING_PARTICIPANT', 'У выбранного сообщения не определён автор.');
    return { key, id, handle, name };
  }

  function personFor(author, people) {
    // A display-name match must never override a different account ID. Names are
    // not unique; use a weaker key only when a stronger key is absent.
    const field = author.id ? 'id' : author.handle ? 'handle' : 'name';
    const expected = field === 'id' ? author.id : (author[field] || '').toLocaleLowerCase('ru');
    const matches = people.filter((person) => record(person) && (field === 'id'
      ? identityValue(person.id || person.user_id || person.sender_id)
      : field === 'handle' ? username(person.username || person.sender_username).toLocaleLowerCase('ru')
        : string(person.name || person.display_name).toLocaleLowerCase('ru')) === expected);
    return matches.length === 1 ? matches[0] : null;
  }

  function authorFor(person, authors) {
    const id = identityValue(person.id || person.user_id || person.sender_id);
    const handle = username(person.username || person.sender_username), name = string(person.name || person.display_name);
    const matches = authors.filter((author) => id ? author.id === id
      : handle ? author.handle.toLocaleLowerCase('ru') === handle.toLocaleLowerCase('ru')
        : name && author.name.toLocaleLowerCase('ru') === name.toLocaleLowerCase('ru'));
    return matches.length === 1 ? matches[0] : null;
  }

  function createEpisode(messages, options = {}) {
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > limits.quotes) {
      fail('INVALID_SELECTION', 'Выберите от 1 до 40 конкретных сообщений. Выборка не обрезается автоматически.');
    }
    if (!record(options) || (options.people !== undefined && !Array.isArray(options.people))) fail('INVALID_OPTIONS', 'Некорректные параметры фрагмента.');
    const people = options.people || [];
    if (people.length > 1000) fail('INVALID_ALIASES', 'Слишком большая локальная карта имён.');
    const question = options.question === undefined ? 'Помоги спокойно разобрать этот спор и понять позиции участников.' : options.question;
    if (typeof question !== 'string' || count(question) > limits.question) fail('QUESTION_TOO_LARGE', 'Вопрос должен быть не длиннее 1500 символов; он не будет обрезан.');
    const sourceByNumber = {}, sources = [], identities = new Map(), ids = new Set();
    let total = 0;
    for (const message of messages) {
      if (!record(message) || message.deleted || message.deleted_at || message.kind === 'system') fail('UNAVAILABLE_MESSAGE', 'Удалённые и служебные сообщения нельзя включить в разбор.');
      if (typeof message.body !== 'string' || !message.body.trim()) fail('MEDIA_ONLY', 'Нужен текст сообщения. Фото, видео, аудио и их расшифровки не отправляются автоматически.');
      if (/^(?:gif|sticker|image|photo|video|voice|audio|file|media)$/.test(message.kind || '')
        && /^(?:GIF|Стикер|Sticker|Фото|Фотография|Photo|Изображение|Image|Видео|Video|Аудио|Audio|Голосовое сообщение|Voice message|Файл|File)$/i.test(message.body.trim())) {
        fail('MEDIA_ONLY', 'У выбранного медиа нет текстовой подписи. Его содержимое не отправляется автоматически.');
      }
      if (count(message.body) > limits.quote) fail('QUOTE_TOO_LARGE', 'Одна цитата длиннее 3000 символов. Выборка сохранена; уменьшите её явно.');
      const id = identityValue(message.id);
      if (!id || ids.has(id)) fail('INVALID_SOURCE', 'Сообщение должно иметь уникальный локальный идентификатор.');
      ids.add(id); total += count(message.body);
      const author = speaker(message);
      if (!identities.has(author.key)) identities.set(author.key, author);
      sources.push({ message, author });
    }
    if (total > limits.total) fail('EPISODE_TOO_LARGE', 'Цитаты превышают 24000 символов. Уменьшите выборку явно, она не будет обрезана.');
    if (identities.size > limits.participants) fail('TOO_MANY_PARTICIPANTS', 'Для одного разбора выберите не больше восьми участников.');
    // Deterministic identities survive reordering; quote order still follows the explicit selection.
    const ordered = [...identities.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    const participantByKey = new Map(ordered.map((author, index) => [author.key, String.fromCharCode(65 + index)]));
    const participants = ordered.map((author) => {
      const person = personFor(author, people), participant = participantByKey.get(author.key);
      return Object.freeze({ participant, label: `Participant ${participant}`,
        name: string(person?.name || person?.display_name) || author.name || `Participant ${participant}`,
        username: username(person?.username || person?.sender_username) || author.handle });
    });
    const localAliases = people.map((person) => {
      if (!record(person)) return person;
      const handle = username(person.username || person.sender_username), name = string(person.name || person.display_name);
      const author = authorFor(person, ordered);
      return { name, username: handle, participant: author ? participantByKey.get(author.key) : undefined };
    });
    for (const { author } of sources) localAliases.push({ name: author.name, username: author.handle, participant: participantByKey.get(author.key) });
    const aliases = aliasEntries(localAliases), statistics = Object.create(null);
    const quotes = sources.map(({ message, author }, index) => {
      sourceByNumber[index + 1] = message.id;
      return Object.freeze({ number: index + 1, participant: participantByKey.get(author.key), text: redact(message.body, aliases, statistics) });
    });
    const packet = Object.freeze({ version: 1, confirmed: true, question: redact(question, aliases, statistics), quotes: Object.freeze(quotes) });
    validatePacket(packet);
    return Object.freeze({ packet, participants: Object.freeze(participants), sourceByNumber: Object.freeze(sourceByNumber),
      redactions: Object.freeze(Object.entries(statistics).map(([kind, hits]) => Object.freeze({ kind, count: hits }))) });
  }

  return Object.freeze({ limits, createEpisode, validatePacket, redactText });
});
