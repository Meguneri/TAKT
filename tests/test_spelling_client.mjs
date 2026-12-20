import { messengerAssemblyFiles } from './helpers/messenger-assembly.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
import {spellingWords, spellingRanges, punctuationRanges, readSpellingDictionary, spellingDictionaryUrl} from '../static/js/spelling-core.mjs';

const dictionary = language => {
  const bytes = readFileSync(new URL(`../static/data/spelling/${language}.bin`, import.meta.url));
  return readSpellingDictionary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};
const dictionaries = {ru: dictionary('ru'), en: dictionary('en')};

test('complete client entry points parse and attach spelling exactly once', () => {
  for (const file of [...messengerAssemblyFiles.map(name => name + '.js'), 'message-delivery.js', 'conversation-timeline.js', 'spelling.js', 'spelling-worker.js']) assert.doesNotThrow(() => new vm.Script(readFileSync(new URL(`../static/js/${file}`, import.meta.url), 'utf8'), {filename: file}));
  const source = readFileSync(new URL('../static/js/message-delivery.js', import.meta.url), 'utf8');
  const data = readFileSync(new URL('../static/js/messenger-data.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
  assert.equal(source.match(/TaktSpelling\?\.attach\(messageInput\)/g)?.length, 1);
  assert.equal(data.match(/window\.TaktMessageDelivery\(/g)?.length, 1);
  assert.doesNotMatch(data, /TaktSpelling\?\.attach\(messageInput\)/);
  assert.equal(html.match(/filename='js\/spelling.js'/g)?.length, 1);
  assert.ok(html.indexOf("filename='js/spelling.js'") < html.indexOf("filename='js/messenger.js'"));
});

test('local Russian/English spelling marks typos, preserves offsets and inflected words', () => {
  const text = '🙂 Привет, превет! сообщения сообщениями фотографиями hello helo';
  assert.deepEqual(spellingRanges(text, dictionaries).map(r => text.slice(r.start, r.end)), ['превет', 'helo']);
  for (const word of ['ошибка', 'ошибками', 'сообщение', 'сообщений', 'фотографии', 'прочитал', 'приложение', 'пишешь', 'работает', 'ёжик']) assert.equal(dictionaries.ru(word), true, word);
  for (const word of ['hello', 'message', 'messages', "don't", 'received', 'typing']) assert.equal(dictionaries.en(word), true, word);
  assert.deepEqual(spellingRanges('Такт Aestryon GIF Discord Android Windows', dictionaries), []);
});

test('URLs, emails, handles, code, mixed scripts, numbered identifiers and unsupported languages are not prose', () => {
  const text = 'https://example.com/превет example.org/test userrr@example.ru @превет #ошипка `превет` ```helo\nпревет``` abc123 abc_id привet café 日本語';
  assert.deepEqual(spellingWords(text), []);
  assert.deepEqual(spellingRanges('превет', {}), []);
  assert.throws(() => readSpellingDictionary(new ArrayBuffer(20)));
  assert.ok(spellingWords('превет '.repeat(3000)).every(r => r.end <= 12000));
});

test('Russian hyphenated words and declined indefinite pronouns remain valid without hiding typos', () => {
  const correct = 'что-то где-то кто-нибудь когда-либо почему-то кого-то кому-нибудь чем-либо какой-то какую-нибудь чьими-либо кое-кто кое-кого кое-где из-за из-под по-русски во-первых всё-таки кто‑то где‐то';
  assert.deepEqual(spellingRanges(correct, dictionaries), []);
  const wrong = 'што-то што‑то гдето где-нибуть кое-котро из-зза по-руски';
  assert.deepEqual(spellingRanges(wrong, dictionaries).map(r => wrong.slice(r.start, r.end)), wrong.split(' '));
});

test('dictionary routes retain the release version in native, Flask and hosted layouts', () => {
  for (const path of ['static/js/', 'assets/']) assert.equal(spellingDictionaryUrl(`https://takt.test/${path}spelling-worker.js?v=0.8.116`, 'ru').href, `https://takt.test/${path === 'assets/' ? 'assets/' : 'static/'}data/spelling/ru.bin?v=0.8.116`);
  assert.equal(spellingDictionaryUrl('tauri://localhost/static/js/spelling-worker.js?v=test', 'en').href, 'tauri://localhost/static/data/spelling/en.bin?v=test');
});

test('punctuation hints mark only conservative comma positions and exclude code, URLs and ambiguous phrases', () => {
  for (const [text, preceding] of [
    ['🙂 Я думаю что это работает', 'Я думаю'],
    ['На мой взгляд это правильно', 'На мой взгляд'],
    ['Во-первых   нужно проверить', 'Во-первых'],
    ['Она сказала чтобы мы пришли', 'Она сказала'],
  ]) {
    const hints = punctuationRanges(text);
    assert.equal(hints.length, 1, text);
    assert.equal(hints[0].kind, 'punctuation');
    assert.equal(hints[0].start, text.indexOf(preceding) + preceding.length);
    assert.equal(text.slice(hints[0].start,hints[0].end), ' ');
  }
  for (const text of ['Я думаю, что это работает', 'Во-первых, проверим', 'Я знаю что угодно',
    'Я думаю что-то другое', 'Я думаю что', 'На мой взгляд', 'Привет всем', 'Смотри что происходит',
    '`Я думаю что это работает`', '```\nВо-первых нужно проверить\n```', 'https://example.test/Я думаю что это',
    '@я думаю что это', 'abc_я думаю что это']) assert.deepEqual(punctuationRanges(text), [], text);
});

test('compiled dictionaries keep mobile memory bounded and match a sample of Hunspell forms', async () => {
  const {default: nspell} = await import('nspell');
  for (const language of ['ru', 'en']) {
    const {default: source} = await import(`dictionary-${language}`);
    const spell = nspell(source), words = Object.keys(spell.data);
    let tested = 0;
    for (let i = 0; i < words.length; i += Math.max(1, Math.floor(words.length / 4000))) {
      const word = words[i];
      if (!spell.correct(word)) continue;
      assert.equal(dictionaries[language](word.normalize('NFC').toLowerCase()), true, word); tested++;
    }
    assert.ok(tested > 3000);
    assert.ok(readFileSync(new URL(`../static/data/spelling/${language}.bin`, import.meta.url)).length < 2 * 1024 * 1024);
  }
});

test('real worker underlines without changing input, selection, layout or sending drafts over the network', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({viewport: {width, height: 844}});
      const requests = [], faults = [];
      page.on('request', request => requests.push([request.method(), new URL(request.url()).pathname, request.postData()]));
      page.on('pageerror', error => faults.push(String(error)));
      await page.route('http://spelling.test/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') {
          const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8').replaceAll('../fonts/', '/static/fonts/').replaceAll('../images/', '/static/images/');
          return route.fulfill({contentType: 'text/html; charset=utf-8', body: `<html data-theme="${theme}"><meta charset="utf-8"><style>${css}</style><div class="composer"><div class="composer-row"><button class="attach-button">+</button><textarea rows="1" spellcheck="true" aria-label="Сообщение"></textarea><button class="send-button">→</button></div></div><script src="/static/js/spelling.js" data-spelling-worker="/static/js/spelling-worker.js?v=test"></script><script>window.checker=TaktSpelling.attach(document.querySelector('textarea'))</script></html>`});
        }
        return route.fulfill({contentType: path.endsWith('.js') ? 'application/javascript' : 'application/octet-stream', body: readFileSync(new URL(`..${path}`, import.meta.url))});
      });
      await page.goto('http://spelling.test/');
      const input = page.locator('textarea');
      const geometry = () => input.evaluate(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
      const before = await geometry();
      assert.equal(requests.some(r => r[1].includes('worker') || r[1].endsWith('.bin')), false, 'no startup dictionary load');
      const hyphenated = 'что-то где-то кому-нибудь кое-кого по-русски всё-таки што‑то ';
      await input.fill(hyphenated);
      await input.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
      await page.waitForFunction(() => [...document.querySelectorAll('.spelling-mistake')].map(el => el.textContent).join('|') === 'што‑то');
      assert.equal(await input.inputValue(), hyphenated);
      assert.deepEqual(await geometry(), before);
      await input.fill('Привет превет hello helo ');
      await input.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
      await page.waitForFunction(() => document.querySelectorAll('.spelling-mistake').length === 2);
      assert.deepEqual(await page.locator('.spelling-mistake').allTextContents(), ['превет', 'helo']);
      assert.deepEqual(await geometry(), before);
      assert.equal(await input.inputValue(), 'Привет превет hello helo ');
      assert.equal(await input.evaluate(el => el.selectionStart), 25);
      assert.equal(await page.locator('.composer-spelling-overlay').getAttribute('aria-hidden'), 'true');
      assert.equal(await page.locator('.composer-spelling-overlay').evaluate(el => getComputedStyle(el).pointerEvents), 'none');
      assert.equal(await input.evaluate(el => el.spellcheck), true, 'native spelling/suggestions remain enabled');
      await page.screenshot({path: `.build-temp/spelling-${width}-${theme}.png`});
      // Existing completed errors must survive every keystroke, even before
      // the asynchronous worker answers and while a mobile IME is composing.
      const retained = await input.evaluate(el => {
        const marks = () => [...document.querySelectorAll('.spelling-mistake')].map(n => n.textContent);
        const states = [];
        for (const suffix of [' ', 'д', 'а', ' ']) {
          el.value += suffix; el.setSelectionRange(el.value.length, el.value.length);
          el.dispatchEvent(new InputEvent('input', {bubbles:true,inputType:'insertText',data:suffix}));
          states.push(marks());
        }
        el.dispatchEvent(new CompositionEvent('compositionstart'));
        el.value += 'т'; el.setSelectionRange(el.value.length,el.value.length);
        el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:'т'}));
        states.push(marks());
        el.dispatchEvent(new CompositionEvent('compositionend'));
        return states;
      });
      assert.ok(retained.every(marks => marks.join('|') === 'превет|helo'), JSON.stringify(retained));
      await input.fill('Я думаю что превет — ошибка ');
      await page.waitForFunction(() => document.querySelectorAll('.spelling-punctuation').length === 1 && document.querySelectorAll('.spelling-mistake').length === 1);
      assert.equal(await page.locator('.spelling-punctuation').textContent(), ' ');
      assert.equal(await page.locator('.spelling-mistake').evaluate(node=>getComputedStyle(node).textDecorationStyle), 'solid');
      assert.equal(await page.locator('.spelling-punctuation').evaluate(node=>getComputedStyle(node).textDecorationColor), 'rgb(74, 145, 232)');
      assert.deepEqual(await geometry(), before, 'punctuation hint must not move the composer');
      await page.screenshot({path: `.build-temp/spelling-${width}-${theme}.png`});
      const corrected = await input.evaluate(el => {
        el.value = el.value.replace('думаю ', 'думаю, ');
        el.setSelectionRange(el.value.length,el.value.length);
        el.dispatchEvent(new InputEvent('input',{bubbles:true,data:','}));
        return {blue:document.querySelectorAll('.spelling-punctuation').length,
          words:[...document.querySelectorAll('.spelling-mistake')].map(n=>n.textContent)};
      });
      assert.deepEqual(corrected,{blue:0,words:['превет']},'inserting the comma removes only its hint');
      // Programmatic clear after send or chat/account switch removes marks synchronously.
      await input.evaluate(el => { el.value = ''; window.checker.sync(); });
      assert.equal(await page.locator('.spelling-mistake').count(), 0);
      // IME is never checked or edited mid-composition; a new chat cannot receive old results.
      await input.evaluate(el => { el.dispatchEvent(new CompositionEvent('compositionstart')); el.value = 'превет '; el.dispatchEvent(new Event('input')); });
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.spelling-mistake').count(), 0);
      await input.evaluate(el => { el.dispatchEvent(new CompositionEvent('compositionend')); });
      await page.waitForFunction(() => document.querySelectorAll('.spelling-mistake').length === 1);
      await input.fill('hello ');
      assert.equal(await page.locator('.spelling-mistake').count(), 0);
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.spelling-mistake').count(), 0);
      // Wrapping, scrolling, 200% text, counter padding and malicious HTML stay inert.
      await input.evaluate(el => { el.style.fontSize = '32px'; el.style.height = '100px'; el.style.overflowY = 'auto'; el.parentElement.classList.add('has-character-count'); });
      await input.fill('превет '.repeat(30) + '<img src=x onerror=alert(1)> ');
      await page.waitForFunction(() => document.querySelectorAll('.spelling-mistake').length >= 30);
      await input.evaluate(el => { el.scrollTop = 80; el.dispatchEvent(new Event('scroll')); });
      // The overlay follows scroll on the next animation frame. A loaded CI
      // browser need not render that frame within a fixed 60 ms wall delay.
      await page.waitForFunction(() => {
        const el = document.querySelector('textarea');
        const mirror = el.parentElement.querySelector('.composer-spelling-overlay').firstElementChild;
        return el.scrollTop > 0 && mirror.style.transform === `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
      }, null, {timeout: 3000});
      const mirror = await input.evaluate(el => {
        const overlay = el.parentElement.querySelector('.composer-spelling-overlay'), child = overlay.firstElementChild;
        const inputStyle = getComputedStyle(el), mirrorStyle = getComputedStyle(child);
        return {font: mirrorStyle.fontSize, inputFont: inputStyle.fontSize, padding: mirrorStyle.paddingRight, inputPadding: inputStyle.paddingRight, width: overlay.clientWidth, inputWidth: el.clientWidth, transform: child.style.transform, scroll: el.scrollTop};
      });
      assert.equal(mirror.font, mirror.inputFont); assert.equal(mirror.padding, mirror.inputPadding); assert.equal(mirror.width, mirror.inputWidth);
      assert.equal(mirror.transform, `translate(0px, -${mirror.scroll}px)`);
      assert.equal(await page.locator('.composer-spelling-overlay img').count(), 0);
      assert.ok(requests.every(([method, path, body]) => method === 'GET' && !body && (path === '/' || path.startsWith('/static/'))));
      assert.deepEqual(faults, []);
      await page.close();
    }
  } finally {await browser.close();}
});

test('late worker results and dictionary failures cannot modify or annotate a replacement draft', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage();
    await page.setContent('<div style="position:relative"><textarea spellcheck="true"></textarea></div>');
    await page.evaluate(() => {
      window.workers = [];
      window.Worker = class {
        constructor() {this.requests = []; window.workers.push(this);}
        postMessage(request) {this.requests.push(request);}
        terminate() {this.terminated = true;}
      };
    });
    await page.addScriptTag({content: readFileSync(new URL('../static/js/spelling.js', import.meta.url), 'utf8')});
    await page.evaluate(() => {window.checker = TaktSpelling.attach(document.querySelector('textarea'), {workerUrl: '/local-worker.js'});});
    await page.locator('textarea').fill('превет ');
    await page.waitForFunction(() => window.workers[0]?.requests.length === 1);
    await page.evaluate(() => {
      const input=document.querySelector('textarea');
      input.value += 'ещё '; input.setSelectionRange(input.value.length,input.value.length);
      input.dispatchEvent(new InputEvent('input',{bubbles:true,data:'ещё '}));
      workers[0].onmessage({data:{id:workers[0].requests[0].id,ranges:[{start:0,end:6}]}});
    });
    assert.deepEqual(await page.locator('.spelling-mistake').allTextContents(),['превет'],'an in-flight result still marks unchanged completed words');
    await page.evaluate(() => {
      const input = document.querySelector('textarea');
      input.value = 'hello '; window.checker.sync();
      const old = workers[0].requests[0];
      workers[0].onmessage({data: {id: old.id, ranges: [{start: 0, end: 6}]}});
    });
    assert.equal(await page.locator('.spelling-mistake').count(), 0);
    assert.equal(await page.locator('textarea').inputValue(), 'hello ');
    // A slow browser may also have submitted the intermediate draft before
    // the replacement. Wait specifically for the new text and reject duplicates.
    await page.waitForFunction(() => window.workers[0].requests.at(-1)?.text === 'hello ');
    assert.deepEqual(await page.evaluate(() => workers[0].requests.map(r => r.text).filter(text => text !== 'превет ещё ')),
      ['превет ', 'hello ']);
    await page.evaluate(() => workers[0].onerror({preventDefault() {}}));
    assert.equal(await page.evaluate(() => workers[0].terminated), true);
    assert.equal(await page.locator('textarea').evaluate(el => el.spellcheck), true);
    assert.equal(await page.locator('textarea').inputValue(), 'hello ');
    assert.equal(await page.locator('.spelling-mistake').count(), 0);
    await page.close();
  } finally {await browser.close();}
});
