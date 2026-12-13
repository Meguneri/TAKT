import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/message-previews.js', import.meta.url), 'utf8');
const make = (tag, className, textContent = '') => ({tag, className, textContent, children: [], append(...items) {this.children.push(...items);}});
const context = vm.createContext({window: {}, tr: ru => ru, make, compactMediaPreview: () => null,
  getUserId: () => 1, previewableAttachmentKind: type => type?.startsWith('image/') ? 'image' : type?.startsWith('video/') ? 'video' : ''});
vm.runInContext(source + '\nconst previews = window.TaktMessagePreviews(globalThis); globalThis.card = previews.chatCardMediaPreview; globalThis.quote = previews.compactMessagePreviewText;', context);
const label = chat => context.card({kind:'direct', ...chat}, 'Нет сообщений').children.at(-1).textContent;

test('chat summaries identify custom emoji without exposing transport codes, including before the pack loads', () => {
  assert.equal(label({last_message: ':hots_brightwing_happy:'}), 'Эмодзи');
  assert.equal(label({last_message: ':hots_brightwing_happy: :hots_fenix_happy:'}), 'Эмодзи');
  assert.equal(label({last_message: 'Привет :hots_brightwing_happy:!', last_sender_id:1}), 'Вы: Привет Эмодзи!');
  assert.equal(label({last_message: '❤️'}), '❤️');
  assert.equal(label({last_message: 'http://host:8080/test :unknown:'}), 'http://host:8080/test :unknown:');
});
test('new emoji have compact equivalents without changing links, quotes or unrecognized codes', () => {
  const token = ':takt_panda_wave:';
  context.TaktEmojiPacks = {byToken: new Map([[token,{fallback:'👋'}]])};
  assert.equal(label({last_message: `Привет ${token} :takt_fake_wave:`}), 'Привет 👋 :takt_fake_wave:');
  assert.equal(label({last_message: `https://example.test/${token}`}), `https://example.test/${token}`);
  assert.equal(context.quote({body:token}),token);
});
test('media previews preserve captions and identify generated filenames even when a stored caption was truncated', () => {
  const longName = 'x'.repeat(245)+'.jpg';
  for (const [type, text] of [['image/jpeg','Фото'], ['video/mp4','Видео']]) {
    assert.equal(label({last_message:'upload.bin',last_attachment:{name:'upload.bin',content_type:type}}), text);
    assert.equal(label({last_message:'Наш отпуск',last_attachment:{name:'upload.bin',content_type:type}}), 'Наш отпуск');
  }
  assert.equal(label({last_message:longName.slice(0,240),last_attachment:{name:longName,content_type:'image/jpeg'}}), 'Фото');
  assert.equal(label({last_message:'Стикер',last_media:{kind:'sticker'}}), 'Стикер');
  const full = 'Текст с пояснением '.repeat(150);
  assert.equal(context.quote({body:full}),full,'Full quoted text is not reduced to a summary');
});


test('the chat card parses formatting once and preserves formatted text and private spoilers', () => {
  const formattingSource = readFileSync(new URL('../static/js/text-formatting.js', import.meta.url), 'utf8');
  const document = { createElement: tag => make(tag, ''), createTextNode: text => make('#text', '', text) };
  const ctx = vm.createContext({ window: {}, document, tr: ru => ru, make, compactMediaPreview: () => null, getUserId: () => 1 });
  vm.runInContext(formattingSource + source + String.raw`
    const engine = window.TaktTextFormatting;
    globalThis.calls = 0;
    globalThis.TaktTextFormatting = { ...engine, parse: (body) => { calls++; return engine.parse(body); } };
    globalThis.renderCard = window.TaktMessagePreviews(globalThis).chatCardMediaPreview;
  `, ctx);
  const preview = ctx.renderCard({ kind: 'direct', last_message: '**Текст** ||личное||' }, 'Нет сообщений');
  const contents = preview.children.at(-1).children;
  assert.equal(ctx.calls, 1);
  assert.ok(contents.some(node => node.tag === 'strong'));
  assert.ok(contents.some(node => node.textContent === 'Скрытый текст'));
  assert.ok(!JSON.stringify(preview).includes('личное'));
});
