import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const make = (tag, className, textContent = '') => ({tag, className, textContent, children: [], append(...items) {this.children.push(...items);}});
const context = vm.createContext({tr: ru => ru, make, compactMediaPreview: () => null,
  serverState: {current_user: {id: 1}}, previewableAttachmentKind: type => type?.startsWith('image/') ? 'image' : type?.startsWith('video/') ? 'video' : ''});
const start = source.indexOf('  const attachmentPreviewLabel =');
const end = source.indexOf('  const { setAvatar, makeAvatar', start);
vm.runInContext(source.slice(start, end) + '\nglobalThis.card = chatCardMediaPreview; globalThis.quote = compactMessagePreviewText;', context);
const label = chat => context.card({kind:'direct', ...chat}, 'Нет сообщений').children.at(-1).textContent;

test('chat summaries identify custom emoji without exposing transport codes, including before the pack loads', () => {
  assert.equal(label({last_message: ':hots_brightwing_happy:'}), 'Эмодзи');
  assert.equal(label({last_message: ':hots_brightwing_happy: :hots_fenix_happy:'}), 'Эмодзи');
  assert.equal(label({last_message: 'Привет :hots_brightwing_happy:!', last_sender_id:1}), 'Вы: Привет Эмодзи!');
  assert.equal(label({last_message: '❤️'}), '❤️');
  assert.equal(label({last_message: 'http://host:8080/test :unknown:'}), 'http://host:8080/test :unknown:');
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
