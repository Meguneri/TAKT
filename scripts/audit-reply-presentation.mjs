import {setAuditAppearance} from './audit-appearance.mjs';
// Local-only reply layout, source navigation and preserved full-text regressions.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const baseline = process.argv.includes('--baseline');
const root = process.cwd(), output = resolve(root, 'output/ui-audit', `reply-${baseline ? 'before' : 'after'}-${Date.now()}`);
mkdirSync(output, {recursive: true});
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const env = {...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0',
  TAKT_HOST: '127.0.0.1', PORT: String(port), TAKT_SECRET_KEY: 'isolated-reply-audit',
  TAKT_FCM_SERVICE_ACCOUNT_B64: '', TAKT_VAPID_PRIVATE_KEY: '', TAKT_ALERT_WEBHOOK_URL: ''};
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd: root, env, stdio: ['pipe', log, log], windowsHide: true});
closeSync(log);
let browser, page;
const report = {baseline, scenarios: [], errors: []};
try {
  for (let i = 0; i < 100; i++) {
    assert.equal(server.exitCode, null, 'Fixture exited');
    try { if ((await fetch(base + '/api/version')).ok) break; } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  const setup = await browser.newContext();
  const auth = await (await setup.request.post(base + '/api/auth/demo')).json();
  const headers = {'X-CSRF-Token': auth.csrf_token};
  async function send(body, reply_to_id, reply_quote) {
    const response = await setup.request.post(base + '/api/chats/1/messages', {headers, data: {body, reply_to_id, reply_quote}});
    assert.equal(response.status(), 201, await response.text());
    return (await response.json()).message;
  }
  const url = 'https://soundmag.ua/ru/cap-i-usilitel-moondrop-dawn-pro-2.html?srsltid=' + 'AU7gw4U5XmMS3mPE-3OCeIlq9GE_'.repeat(3);
  const fullText = 'Все условия остаются видимыми. '.repeat(16) + '\nПоследняя строка цитаты.';
  const full = await send(fullText);
  const fullReply = await send('Договорились, спасибо!', full.id);
  const dotted = await send('Название Точка.Ком остаётся обычным текстом');
  const dottedReply = await send('Это название, а не сайт', dotted.id);
  const explicit = await send('https://Точка.Ком');
  const mixedText = 'Посмотри эту модель: ' + url;
  const mixed = await send(mixedText);
  const mixedReply = await send('Сравним с другой', mixed.id);
  const link = await send(url);
  const linkReply = await send('тут тоже аниме-девочка будет', link.id);
  const photoUpload = await setup.request.post(base + '/api/chats/1/attachments', {headers, multipart: {
    file: {name: 'quote.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64')},
  }});
  assert.equal(photoUpload.status(), 201, await photoUpload.text());
  const photo = (await photoUpload.json()).message;
  const photoReply = await send('Фото тоже сохраняет миниатюру', photo.id);
  const fragment = 'Последняя строка цитаты';
  const part = !baseline && await send('Речь о последней строке', full.id, fragment);
  if (!baseline) {
    const shared = await (await setup.request.get(base + '/api/chats/1/shared?kind=links')).json();
    assert.ok(!shared.messages.some(message => message.id === dotted.id), 'Plain dotted text must not enter shared links');
    assert.ok(shared.messages.some(message => message.id === explicit.id), 'Explicit URL remains in shared links');
  }
  await setup.close();
  for (const [name, width, height, theme] of [
    ['desktop-aurora', 1120, 820, 'aurora'], ['desktop-cosmos', 1280, 900, 'cosmos'], ['mobile-cosmos', 390, 844, 'cosmos'],
    ['mobile-light', 320, 740, 'light'], ['desktop-graphite', 1280, 900, 'graphite'],
  ]) {
    const context = await browser.newContext({viewport: {width, height}, isMobile: width < 821, hasTouch: width < 821, serviceWorkers: 'block'});
    // A quoted link is a local representation; it must never fetch its destination.
    await context.route('**/soundmag.ua/**', () => { throw new Error('Unexpected external quote fetch'); });
    const session = await (await context.request.post(base + '/api/auth/demo')).json();
    const preference = await setAuditAppearance(context,base,session.csrf_token,{theme,message_color:'auto'});
    assert.equal(preference.status(), 200);
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    const row = id => page.locator(`.message-row[data-message-id="${id}"]`);
    await row(linkReply.id).waitFor();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === (theme === 'light' ? 'light' : 'dark')
      && (theme === 'light' || document.documentElement.dataset.themeVariant === theme), theme);
    const simple = row(dottedReply.id).locator('.message-quote');
    if (!baseline) {
      const photoQuote = row(photoReply.id).locator('.message-quote');
      for (const button of [simple, photoQuote]) {
        if (width > 820) await button.hover();
        const layout = await button.evaluate(el => {
          const box = getComputedStyle(el);
          const author = el.querySelector('.message-quote-author').getBoundingClientRect();
          const portrait = el.querySelector('.message-quote-avatar').getBoundingClientRect();
          const bounds = el.getBoundingClientRect();
          const text = el.querySelector('.message-quote-text').getBoundingClientRect();
          const preview = el.querySelector('.message-quote-preview')?.getBoundingClientRect();
          return {
            // The mobile entrance animation briefly scales the whole conversation.
            height: el.offsetHeight, name: author.width, portrait: portrait.width,
            topGap: text.top - author.bottom, avatarGap: author.left - portrait.right,
            title: el.title, shadow: box.boxShadow, textInset: text.left - bounds.left,
            preview: preview && {size: preview.width, gap: preview.left - text.right, right: bounds.right - preview.right},
            width: el.offsetWidth, bubbleWidth: el.closest('.message-bubble').clientWidth,
          };
        });
        const details = JSON.stringify({name, layout});
        assert.equal(layout.title, '', details);
        assert.equal(layout.shadow, 'none', details);
        assert.ok(layout.name >= 12 && layout.portrait >= 16 && layout.avatarGap >= 3, details);
        assert.ok(layout.textInset >= 9 && layout.topGap >= 0 && layout.height >= 44, details);
        assert.ok(Math.abs(layout.bubbleWidth - layout.width) <= 2, details);
        if (button === photoQuote) {
          assert.ok(layout.preview.size >= 45 && layout.preview.size <= 150, details);
          // Adjacent edges transformed by the entrance animation can differ
          // by floating-point noise. Even 1/64 CSS px of overlap still fails.
          assert.ok(layout.preview.gap >= -0.01 && Math.abs(layout.preview.right) <= 2, details);
          assert.ok(layout.height <= 78, details);
        }
      }
    }
    const fullQuote = row(fullReply.id).locator('.message-quote-copy > span');
    assert.equal(await fullQuote.textContent(), fullText);
    assert.ok(await fullQuote.evaluate(el => el.clientHeight >= el.scrollHeight - 1), 'Full quote must remain visible');
    assert.equal(await row(mixedReply.id).locator('.message-quote-copy > span').textContent(), mixedText);
    if (!baseline) {
      assert.equal(await row(dotted.id).locator('.message-body a, .message-link-preview').count(), 0);
      assert.equal(await row(dottedReply.id).locator('.message-quote-copy > span').textContent(), dotted.body);
      assert.equal(await row(explicit.id).locator('.message-body a').count(), 1);
      assert.equal(await row(explicit.id).locator('.message-link-preview').count(), 1);
    }
    assert.equal(await row(photoReply.id).locator('.message-quote-preview img').count(), 1);
    assert.equal(await row(photoReply.id).locator('.message-quote-copy > span').textContent(), baseline ? 'Фотография' : 'Фото');
    const quote = row(linkReply.id).locator('.message-quote');
    await quote.scrollIntoViewIfNeeded();
    if (!baseline) {
      assert.equal(await quote.locator('.message-quote-link-host').textContent(), 'soundmag.ua');
      assert.equal(await quote.getAttribute('title'), url);
      assert.ok(!(await quote.innerText()).includes('srsltid='), 'Tracking query must not dominate the quote');
      assert.ok((await quote.boundingBox()).height < 105, 'Link quote should be compact');
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({path: resolve(output, `${name}.png`)});
    if (!baseline) await row(linkReply.id).screenshot({path: resolve(output, `${name}-reply.png`)});
    await quote.click();
    await row(link.id).waitFor({state: 'visible'});
    await page.waitForTimeout(450);
    const visible = await row(link.id).evaluate(el => {
      const r = el.getBoundingClientRect(), parent = el.closest('.message-area').getBoundingClientRect();
      return r.bottom > parent.top && r.top < parent.bottom;
    });
    assert.ok(visible, 'Quote tap must navigate to the original');
    assert.equal(await row(link.id).locator('.message-body').textContent(), url, 'Original URL must remain untouched');
    const backToReply = page.locator('[data-history-return-reply]');
    if (!baseline) {
      await backToReply.click({timeout: 3000});
      assert.ok(await row(linkReply.id).evaluate(el => el.classList.contains('is-reply-focus')), 'Return must reach the exact reply');
      assert.equal(await backToReply.count(), 0);
    }
    await quote.scrollIntoViewIfNeeded();
    await quote.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(450);
    assert.ok(await row(link.id).evaluate(el => {
      const r = el.getBoundingClientRect(), parent = el.closest('.message-area').getBoundingClientRect();
      return r.bottom > parent.top && r.top < parent.bottom;
    }), 'Keyboard navigation must reach the original');
    if (!baseline) {
      assert.ok(await backToReply.evaluate(el => document.activeElement === el));
      await page.keyboard.press('Enter');
      assert.ok(await quote.evaluate(el => document.activeElement === el));
      assert.equal(await backToReply.count(), 0);
      const excerpt = row(part.id).locator('.message-quote.is-fragment');
      assert.equal(await excerpt.locator('.message-quote-text').textContent(), fragment);
      assert.equal(await row(part.id).locator('.message-quote-wrap button').count(), 1);
      await excerpt.click();
      assert.equal(await page.evaluate(() => CSS.highlights.get('takt-reply')?.values().next().value?.toString()), fragment);
      assert.equal(await row(full.id).locator('.message-body').textContent(), fullText);
      await backToReply.click({timeout: 3000});
      assert.ok(await row(part.id).evaluate(el => el.classList.contains('is-reply-focus')));
      assert.ok(await page.evaluate(() => !CSS.highlights.has('takt-reply')));
      await page.evaluate(() => {
        const targets = [...document.querySelectorAll('body *')].filter(el =>
          [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()));
        const sizes = targets.map(el => parseFloat(getComputedStyle(el).fontSize));
        targets.forEach((el, i) => el.style.setProperty('font-size', `${sizes[i] * 2}px`, 'important'));
      });
      await quote.scrollIntoViewIfNeeded();
      assert.ok(await quote.evaluate(el => el.scrollWidth <= el.clientWidth + 2), '200% text must fit');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const bounds = await quote.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, 'Quote must stay inside the viewport');
      await page.screenshot({path: resolve(output, `${name}-zoom.png`)});
    }
    report.scenarios.push({name, theme, fullTextPreserved: true, mixedTextPreserved: true, originalUrlPreserved: true,
      sourceNavigation: true, keyboardNavigation: true, mediaThumbnail: true, zoom200: !baseline});
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = String(error.stack || error);
  await page?.screenshot({path: resolve(output, 'failure.png')}).catch(() => {});
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  server.stdin.end();
  await new Promise(done => server.exitCode !== null ? done() : server.once('exit', done));
  console.log(resolve(output, 'report.json'));
}
