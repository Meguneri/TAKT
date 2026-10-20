import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
function presentation() {
  const start = source.indexOf('  const trimMessageUrl =');
  const end = source.indexOf('  const safeInlineVideoUrl =', start);
  const context = {URL, tr: ru => ru};
  vm.runInNewContext(source.slice(start, end) + '\nglobalThis.present = replyLinkPresentation;', context);
  return context.present;
}

test('standalone reply link has a readable local label without changing its full address', () => {
  const present = presentation();
  const url = 'https://soundmag.ua/ru/cap-i-usilitel-moondrop-dawn-pro-2.html?srsltid=longTrackingValue#details';
  const result = present({body: url});
  assert.equal(result.host, 'soundmag.ua');
  assert.equal(result.label, 'cap i usilitel moondrop dawn pro 2');
  assert.equal(result.original, url);
  assert.equal(present({body: 'https://example.com/'}).label, 'Ссылка');
  assert.equal(present({body: 'https://example.com:8443/catalog/%D0%9D%D0%B0%D1%83%D1%88%D0%BD%D0%B8%D0%BA%D0%B8'}).host, 'example.com:8443');
  assert.equal(present({body: 'https://example.com/catalog/%D0%9D%D0%B0%D1%83%D1%88%D0%BD%D0%B8%D0%BA%D0%B8'}).label, 'Наушники');
});

test('mixed text, multiline quotes, captions and unsafe links retain their original presentation', () => {
  const present = presentation();
  for (const body of ['Обычная длинная цитата. '.repeat(30), 'Посмотри https://example.com/a',
    'https://example.com/a\nhttps://example.com/b', 'https://example.com/a.',
    'https://user:password@example.com/a', 'javascript:alert(1)', 'https://example.com/\u202Efoo']) {
    assert.equal(present({body}), null, body);
  }
  assert.equal(present({body: 'https://example.com/a', attachment: {name: 'photo.png'}}), null);
  assert.equal(present({body: 'https://example.com/a', attachments: [{name: 'photo.png'}]}), null);
  assert.equal(present({body: 'https://example.com/a', media: {kind: 'sticker'}}), null);
  assert.equal(present({body: 'Точка.Ком'}), null, 'Ordinary dotted wording is not a link card');
});

test('malformed percent encoding and encoded direction controls do not crash or spoof the label', () => {
  const present = presentation();
  assert.equal(present({body: 'https://example.com/%E0%A4%A'}).label, '%E0%A4%A');
  assert.doesNotMatch(present({body: 'https://example.com/%E2%80%AEevil'}).label, /\p{Cf}/u);
  assert.equal(present({body: 'https://example.com/files/report.pdf'}).label, 'report.pdf');
});
