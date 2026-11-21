import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../static/js/dispute-privacy.js', import.meta.url), 'utf8');
const load = () => {
  const blocked = () => { throw new Error('Unexpected network or storage access'); };
  const window = {};
  for (const key of ['fetch', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage', 'indexedDB', 'document']) {
    Object.defineProperty(window, key, { get: blocked });
  }
  const context = vm.createContext({ window });
  vm.runInContext(script, context);
  return window.TaktDisputePrivacy;
};
const privacy = load();
const plain = (value) => JSON.parse(JSON.stringify(value));
const message = (id, sender_id, body, extra = {}) => ({ id, sender_id, sender: sender_id === 10 ? 'Мира' : 'Оля', body, ...extra });
const people = [{ id: 10, name: 'Мира', username: 'mira_private' }, { id: 20, display_name: 'Оля', username: 'olya_private' }];
const errorCode = (expected) => (error) => error.code === expected;

test('production chooser excludes automatic media labels but preserves typed text and meaningful captions', () => {
  const messenger = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
  const start = messenger.indexOf('    candidates: () => [...messageArea.querySelectorAll');
  assert.ok(start > 0);
  const expression = messenger.slice(start, messenger.indexOf('\n    people: () =>', start))
    .replace(/^\s*candidates:\s*/, '').replace(/,\s*$/, '');
  const records = [
    message(1, 10, 'GIF', { kind: 'text' }),
    message(2, 10, 'GIF', { kind: 'text', media: { provider: 'giphy' } }),
    message(3, 10, 'Стикер', { kind: 'text', media: { provider: 'giphy' } }),
    message(4, 10, 'Голосовое сообщение', { kind: 'text', voice: { storage_key: 'not-read' } }),
    message(5, 20, 'Вот моя текстовая подпись к фото.', { kind: 'image' }),
    message(6, 10, 'Служебное событие', { kind: 'system' }),
    message(7, 10, 'Черновик', { pending: true }),
    message(8, 10, 'Ошибка отправки', { failed: true }),
    message(9, 10, 'Удалённое', { deleted: true }),
    message(10, 20, 'Мира, эта GIF поясняет мою мысль.', { kind: 'text', media: { provider: 'giphy' } }),
  ];
  for (const record of records) for (const key of ['avatar', 'attachment', 'attachments', 'reply', 'transcript']) {
    Object.defineProperty(record, key, { get() { throw new Error(`Must not inspect ${key}`); } });
  }
  const candidates = vm.runInNewContext(`(${expression})()`, {
    messageArea: { querySelectorAll: () => records.map(record => ({ dataset: { messageId: String(record.id) } })) },
    messagesById: new Map(records.map(record => [String(record.id), record])),
  });
  assert.deepEqual(plain(candidates.map(record => record.id)), [1, 5, 10]);
  const packet = privacy.createEpisode(candidates, { people }).packet;
  assert.equal(packet.quotes.length, 3);
  assert.equal(JSON.stringify(packet).includes('storage_key'), false);
  assert.equal(JSON.stringify(packet).includes('kind'), false);
});

test('selected text produces only the exact minimal packet and keeps mappings local', () => {
  const input = [message(5, 10, 'Мира, я не согласна с Олей.', { sender_username: 'mira_private' }), message(8, 20, 'Обсудим спокойно.')];
  const before = structuredClone(input);
  const episode = privacy.createEpisode(input, { question: 'Что имела в виду Мира?', people });
  assert.deepEqual(Object.keys(episode.packet).sort(), ['confirmed', 'question', 'quotes', 'version']);
  assert.deepEqual(Object.keys(episode.packet.quotes[0]).sort(), ['number', 'participant', 'text']);
  assert.deepEqual(plain(episode.sourceByNumber), { 1: 5, 2: 8 });
  assert.equal(episode.participants[0].name, 'Мира');
  assert.equal(episode.participants[0].label, 'Participant A');
  assert.equal(privacy.validatePacket(episode.packet), true);
  assert.equal(episode.packet.question.includes('Мира'), false);
  assert.equal(episode.packet.quotes[0].text.includes('Мира'), false);
  assert.deepEqual(input, before);
  assert.ok(Object.isFrozen(episode) && Object.isFrozen(episode.packet) && Object.isFrozen(episode.packet.quotes)
    && Object.isFrozen(episode.packet.quotes[0]) && Object.isFrozen(episode.sourceByNumber));
});

test('never reads replies, attachments, avatar, profile, transcript or export metadata', () => {
  const source = message(1, 10, 'Выбранная цитата');
  for (const key of ['reply', 'attachment', 'attachments', 'avatar', 'bio', 'transcript', 'forward', 'chat_id', 'last_seen']) {
    Object.defineProperty(source, key, { enumerable: true, get() { throw new Error(`Do not read ${key}`); } });
  }
  const result = privacy.createEpisode([source], { question: 'Разбери выбранный фрагмент', people });
  assert.equal(result.packet.quotes[0].text, 'Выбранная цитата');
  assert.equal(JSON.stringify(result.packet).includes('Выбранная цитата'), true);
  assert.equal(JSON.stringify(result.packet).includes('sender'), false);
});

test('pseudonyms remain consistent when selected messages are reordered', () => {
  const first = message(1, 10, 'Первое'), second = message(2, 20, 'Второе'), third = message(3, 10, 'Третье');
  const a = privacy.createEpisode([first, second, third], { people });
  const b = privacy.createEpisode([third, second, first], { people });
  assert.deepEqual(a.packet.quotes.map((quote) => quote.participant), b.packet.quotes.map((quote) => quote.participant));
  assert.deepEqual(plain(b.sourceByNumber), { 1: 3, 2: 2, 3: 1 });
  assert.equal(b.packet.quotes[0].text, 'Третье');
});

test('Unicode names and usernames mask whole identifiers without corrupting neighbouring words', () => {
  const aliases = [{ name: 'Жан-Люк', username: 'жан_люк' }, { display_name: 'José' }, { name: 'Мира' }];
  const value = privacy.redactText('ЖАН-ЛЮК сказал @жан_люк и Jose\u0301: Мира, но не Мираж.', aliases);
  assert.equal(value.includes('ЖАН-ЛЮК'), false);
  assert.equal(value.includes('жан_люк'), false);
  assert.equal(value.includes('José'), false);
  assert.equal(value.includes('Мира,'), false);
  assert.equal(value.includes('Мираж'), true);
});

test('masks emails, unknown handles, web/native URLs, phones and explicit identifiers', () => {
  const value = privacy.redactText('Пиши private.person@example.test или @unknown_user. '
    + 'https://example.test/private?token=secret, takt-api://localhost/api/attachments/7?__takt_native_token=secret '
    + '+7 (999) 123-45-67; паспорт 4509 123456; ИНН: 123456789012; пароль: private-secret. Дата 2026-10-06.', []);
  for (const secret of ['private.person', 'example.test', '@unknown_user', 'localhost', 'secret', '999', '4509', '123456', 'private-secret']) {
    assert.equal(value.includes(secret), false, secret);
  }
  assert.ok(value.includes('[почта]') && value.includes('[ссылка]') && value.includes('[телефон]') && value.includes('[идентификатор]'));
  assert.ok(value.includes('2026-10-06'));
});

test('already masked text is idempotent even when aliases resemble placeholder words', () => {
  const aliases = [{ name: 'Мира', username: 'mira' }, { name: 'Участник' }, { name: 'имя' }];
  const once = privacy.redactText('Мира написала mira@example.test, @outside и [Участник A].', aliases);
  assert.equal(privacy.redactText(once, aliases), once);
});

test('aliases inside an email or URL never leave parts of those identifiers behind', () => {
  const aliases = [{ name: 'person' }, { username: 'private' }, { name: 'почта' }, { name: 'ссылка' }];
  const masked = privacy.redactText('before private.person@example.test after https://private.example.test/person/private-proof', aliases);
  assert.equal(masked, 'before [почта] after [ссылка]');
  assert.equal(privacy.redactText(masked, aliases), masked);
});

test('a shared display name cannot select the wrong account or force wrong references', () => {
  const contacts = [{ id: 20, name: 'Саша', username: 'sasha_twenty' }, { id: 10, name: 'Саша', username: 'sasha_ten' }];
  const episode = privacy.createEpisode([
    message(1, 10, 'Саша, напиши @sasha_twenty.', { sender: 'Саша', sender_username: 'sasha_ten' }),
    message(2, 20, 'Подтверждаю @sasha_ten.', { sender: 'Саша', sender_username: 'sasha_twenty' }),
  ], { people: contacts });
  assert.equal(episode.participants[0].username, 'sasha_ten');
  assert.equal(episode.participants[1].username, 'sasha_twenty');
  assert.equal(episode.packet.quotes[0].text, '[имя], напиши [Участник B].');
  assert.equal(episode.packet.quotes[1].text, 'Подтверждаю [Участник A].');
});

test('uses selected body only for a media caption and refuses media-only/transcript-only input', () => {
  const caption = message(1, 10, 'Это моя выбранная подпись', { kind: 'image', attachment: { url: 'secret' }, transcript: 'Do not send' });
  assert.equal(privacy.createEpisode([caption]).packet.quotes[0].text, caption.body);
  assert.throws(() => privacy.createEpisode([message(2, 10, '', { kind: 'voice', transcript: 'Private recording' })]), errorCode('MEDIA_ONLY'));
  assert.throws(() => privacy.createEpisode([message(2, 10, 'GIF', { kind: 'gif' })]), errorCode('MEDIA_ONLY'));
  assert.throws(() => privacy.createEpisode([message(3, 10, 'Удалено', { deleted: true })]), errorCode('UNAVAILABLE_MESSAGE'));
  assert.throws(() => privacy.createEpisode([message(4, 10, 'Вошёл в чат', { kind: 'system' })]), errorCode('UNAVAILABLE_MESSAGE'));
});

test('rejects oversized inputs without truncating or mutating the selected source', () => {
  const source = message(1, 10, 'я'.repeat(3001));
  assert.throws(() => privacy.createEpisode([source]), errorCode('QUOTE_TOO_LARGE'));
  assert.equal(source.body.length, 3001);
  assert.throws(() => privacy.createEpisode([message(1, 10, 'Цитата')], { question: 'я'.repeat(1501) }), errorCode('QUESTION_TOO_LARGE'));
  const many = Array.from({ length: 41 }, (_, index) => message(index + 1, 10, 'Цитата'));
  assert.throws(() => privacy.createEpisode(many), errorCode('INVALID_SELECTION'));
  const large = Array.from({ length: 9 }, (_, index) => message(index + 1, 10, 'я'.repeat(3000)));
  assert.throws(() => privacy.createEpisode(large), errorCode('EPISODE_TOO_LARGE'));
});

test('limits count Unicode code points rather than UTF-16 surrogate pairs', () => {
  const episode = privacy.createEpisode([message(1, 10, '😊'.repeat(3000))], { question: '😊'.repeat(1500) });
  assert.equal(Array.from(episode.packet.quotes[0].text).length, 3000);
  assert.equal(Array.from(episode.packet.question).length, 1500);
  assert.equal(privacy.validatePacket(episode.packet), true);
});

test('supports eight stable speakers, refuses missing identity and duplicate selected sources', () => {
  const sources = Array.from({ length: 8 }, (_, index) => message(index + 1, index + 1, 'Сообщение', { sender: `Человек ${index + 1}` }));
  const episode = privacy.createEpisode(sources);
  assert.deepEqual(plain(episode.packet.quotes.map((quote) => quote.participant)), ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  assert.throws(() => privacy.createEpisode([...sources, message(9, 9, 'Девятое')]), errorCode('TOO_MANY_PARTICIPANTS'));
  assert.throws(() => privacy.createEpisode([{ id: 1, body: 'Без автора' }]), errorCode('MISSING_PARTICIPANT'));
  assert.throws(() => privacy.createEpisode([sources[0], sources[0]]), errorCode('INVALID_SOURCE'));
});

test('strict packet validation rejects extra fields and invalid numbering without mutations', () => {
  const packet = plain(privacy.createEpisode([message(1, 10, 'Цитата')]).packet);
  assert.throws(() => privacy.validatePacket({ ...packet, chat_id: 10 }), errorCode('INVALID_PACKET'));
  assert.throws(() => privacy.validatePacket({ ...packet, confirmed: false }), errorCode('INVALID_PACKET'));
  assert.throws(() => privacy.validatePacket({ ...packet, quotes: [{ ...packet.quotes[0], number: 2 }] }), errorCode('INVALID_QUOTE'));
  assert.throws(() => privacy.validatePacket({ ...packet, quotes: [{ ...packet.quotes[0], attachment: 'secret' }] }), errorCode('INVALID_QUOTE'));
  assert.throws(() => privacy.validatePacket({ ...packet, quotes: [{ ...packet.quotes[0], participant: 'User Name' }] }), errorCode('INVALID_QUOTE'));
  assert.throws(() => privacy.validatePacket({ ...packet, quotes: new Array(1) }), errorCode('INVALID_QUOTE'));
  const before = structuredClone(packet);
  assert.equal(privacy.validatePacket(packet), true);
  assert.deepEqual(packet, before);
});

test('long or adjoining numeric identifiers cannot bypass the phone mask', () => {
  const masked = privacy.redactText('79991234567 79991234568; ' + '1'.repeat(150), []);
  assert.equal(masked, '[идентификатор]; [идентификатор]');
});

test('redaction summaries contain counts only and script has no network/storage side effects', () => {
  const api = load();
  const episode = api.createEpisode([message(1, 10, 'Мира, +7 (999) 123-45-67')], { people });
  assert.ok(episode.redactions.length >= 2);
  for (const entry of episode.redactions) {
    assert.deepEqual(Object.keys(entry).sort(), ['count', 'kind']);
    assert.ok(entry.count > 0);
  }
  assert.doesNotMatch(script, /\b(?:fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB)\s*[.(]/);
  assert.ok(Object.isFrozen(api));
});

test('CommonJS UMD export works without a browser window', () => {
  const context = vm.createContext({ module: { exports: {} } });
  vm.runInContext(script, context);
  assert.equal(typeof context.module.exports.createEpisode, 'function');
  assert.equal(context.TaktDisputePrivacy, undefined);
});
