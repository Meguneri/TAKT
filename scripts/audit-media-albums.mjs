import {auditClientScript} from './audit-client-script.mjs';
// Complete album rows on narrow/wide screens; isolated messages only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', `media-albums-${Date.now()}`);
mkdirSync(output, { recursive: true });
const python = resolveAuditPython(root);
const generated = spawnSync(python, ['-c', 'from PIL import Image; import sys; Image.new("RGB", (360, 540), "#697da0").save(sys.argv[1], "PNG")', resolve(output, 'photo.png')], { encoding: 'utf8', windowsHide: true });
assert.equal(generated.status, 0, generated.stderr);
const photo = readFileSync(resolve(output, 'photo.png'));
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, ['scripts/run-audit-server.py'], { cwd: root, windowsHide: true, stdio: ['pipe', log, log], env: {
  ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'),
  TAKT_BACKUP_FOLDER: resolve(output, 'backups'), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_HOST: '127.0.0.1', PORT: String(port),
} });
closeSync(log);
const report = { scenarios: [], errors: [] };
let browser;
let currentPage;
try {
  let ready = false;
  for (let attempt = 0; attempt < 300; attempt++) {
    assert.equal(server.exitCode, null, 'Fixture exited');
    try { if ((await fetch(`${base}/api/version`)).ok) { ready = true; break; } } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(ready, 'Isolated album server must be ready before testing media');
  browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
  const setup = await browser.newContext();
  const auth = await (await setup.request.post(`${base}/api/auth/demo`)).json();
  const albums = [];
  const reactionPhotos = [];
  const textResponse = await setup.request.post(`${base}/api/chats/1/messages`, { headers: { 'X-CSRF-Token': auth.csrf_token }, data: { body: 'Текст с реакцией', client_id: 'reaction-text-spacing' } });
  assert.equal(textResponse.status(), 201);
  const textMessage = (await textResponse.json()).message;
  assert.equal((await setup.request.put(`${base}/api/messages/${textMessage.id}/reactions`, { headers: { 'X-CSRF-Token': auth.csrf_token }, data: { emoji: '❤️', active: true } })).status(), 200);
  reactionPhotos.push({ id: textMessage.id, label: 'text', emojis: ['❤️'] });
  for (const [label, photoWidth, emojis] of [['narrow-single', 90, ['❤️']], ['narrow-many', 90, ['❤️', '👍', '😂']], ['wide', 360, ['❤️']]]) {
    const file = resolve(output, `${label}.png`);
    const generatedPhoto = spawnSync(python, ['-c', 'from PIL import Image; import sys; Image.new("RGB", (int(sys.argv[2]), 360), "#697da0").save(sys.argv[1], "PNG")', file, String(photoWidth)], { encoding: 'utf8', windowsHide: true });
    assert.equal(generatedPhoto.status, 0, generatedPhoto.stderr);
    const response = await setup.request.post(`${base}/api/chats/1/attachments`, { headers: { 'X-CSRF-Token': auth.csrf_token }, multipart: {
      client_id: label, width: String(photoWidth), height: '360', file: { name: `${label}.png`, mimeType: 'image/png', buffer: readFileSync(file) },
    } });
    assert.equal(response.status(), 201, await response.text());
    const { message } = await response.json();
    for (const emoji of emojis) {
      const reaction = await setup.request.put(`${base}/api/messages/${message.id}/reactions`, { headers: { 'X-CSRF-Token': auth.csrf_token }, data: { emoji, active: true } });
      assert.equal(reaction.status(), 200);
    }
    reactionPhotos.push({ id: message.id, label, emojis });
  }
  for (const count of [2, 5, 7, 9, 10, 20]) {
    let message;
    for (let index = 0; index < count; index++) {
      const response = await setup.request.post(`${base}/api/chats/1/attachments`, { headers: { 'X-CSRF-Token': auth.csrf_token }, multipart: {
        client_id: `album-${count}-${index}`, message_client_id: `album-${count}`, position: String(index), total: String(count),
        width: '360', height: '540', file: { name: `photo-${count}-${index}.png`, mimeType: 'image/png', buffer: photo },
      } });
      assert.equal(response.status(), 201, await response.text());
      message = (await response.json()).message;
      if (index < count - 1) assert.equal(message, null, 'An unfinished album is invisible');
    }
    assert.deepEqual(message.attachments.map(item => item.name),
      Array.from({ length: count }, (_, index) => `photo-${count}-${index}.png`));
    albums.push({ id: message.id, count });
  }
  await setup.close();
  for (const [name, width, height] of [['mobile-small', 320, 740], ['mobile', 390, 844], ['desktop', 1280, 800]]) {
    const mobile = name !== 'desktop';
    const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await context.request.post(`${base}/api/auth/demo`);
    const page = await context.newPage();
    currentPage = page;
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    page.on('console', message => {
      if (message.type() === 'error' && message.text().startsWith('Takt startup failed')) {
        report.errors.push(`${name}: ${message.text()}`);
      }
    });
    await auditClientScript(page, 'composer-drafts', original => {
      const source = original.replace('      await writeComposerRecord(snapshot);', '      if (window.__holdDraft) await window.__holdDraft; await writeComposerRecord(snapshot);');
      assert.notEqual(source, original, 'The audit must intercept the draft write.');
      return source;
    });
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    // The opening panel transforms its descendants too. Measure draft saving
    // only once that unrelated navigation transition and fonts have settled.
    await page.evaluate(async()=>{
      await document.fonts.ready;
      await Promise.all(document.querySelector('.chat-panel').getAnimations().map(animation=>animation.finished.catch(()=>{})));
    });
    await page.evaluate(() => { window.__holdDraft = new Promise(done => { window.__releaseDraft = done; }); });
    await page.locator('[data-file-input]').setInputFiles([
      { name: 'draft-one.png', mimeType: 'image/png', buffer: photo },
      { name: 'draft-two.png', mimeType: 'image/png', buffer: photo },
    ]);
    await page.waitForFunction(mobile => document.querySelectorAll(mobile ? '.photo-tile' : '.composer-attachment').length === 2, mobile);
    const attachmentCount = page.locator('[data-composer-attachment-count]');
    await page.waitForFunction(() => document.querySelector('[data-composer-attachment-count]')?.textContent === 'Фото: 2 / 20');
    assert.equal(await attachmentCount.isVisible(), true);
    await page.locator('[data-composer-attachments]').evaluate(async node => {
      await Promise.all([...node.querySelectorAll('img')].map(image => image.decode().catch(() => {})));
      await Promise.all(node.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
    });
    const beforeSave = await page.locator('[data-composer-attachments]').boundingBox();
    await page.waitForTimeout(600);
    assert.equal(await page.locator('[data-composer-save-status]').isVisible(), false);
    await page.evaluate(() => { window.__releaseDraft(); window.__holdDraft = null; });
    await page.waitForTimeout(700);
    const afterSave = await page.locator('[data-composer-attachments]').boundingBox();
    assert.ok(Math.abs(beforeSave.y - afterSave.y) < 1 && Math.abs(beforeSave.height - afterSave.height) < 1, 'Saving attachments must not move preview');
    await page.locator(mobile ? '.photo-thumb img' : '.composer-attachment img').last().evaluate(image => { window.auditRemainingDraftImage = image; });
    await page.locator(mobile ? '.photo-mark' : '[data-remove-composer-attachment]').first().click();
    assert.equal(await attachmentCount.textContent(), 'Фото: 1 / 20');
    if (mobile) await page.locator('.photo-thumb:visible').first().press('Shift+F10');
    const spoiler = page.locator(mobile ? '[data-photo-action="spoiler"]' : '[data-toggle-spoiler]').first();
    await spoiler.click();
    if (mobile) assert.equal(await page.locator('.photo-thumb .photo-veil:visible').count(),1);
    else assert.equal(await spoiler.getAttribute('aria-pressed'), 'true');
    await page.locator('[data-file-input]').setInputFiles({
      name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes'),
    });
    assert.equal(await attachmentCount.textContent(), 'Фото: 1 · Вложения: 2 / 20');
    assert.ok(await page.locator('.composer-attachment img').first().evaluate(image => image === window.auditRemainingDraftImage && image.complete),
      'Other attachment edits must retain the decoded preview node');
    await page.evaluate(() => { delete window.auditRemainingDraftImage; });
    const input = page.locator('[data-message-input]');
    const text = Array.from({ length: 24 }, (_, line) => `Строка ${line + 1}. Проверяем вставку длинного текста.`).join('\n');
    await input.evaluate((editor, body) => {
      editor.focus();
      const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', body);
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, text);
    await page.waitForFunction(() => document.querySelector('[data-message-input]').getBoundingClientRect().height > 120);
    const grown = await input.evaluate(editor => ({ height: editor.getBoundingClientRect().height,
      area: document.querySelector('.message-area').clientHeight, scrolls: editor.scrollHeight > editor.clientHeight }));
    assert.ok(grown.height <= (mobile ? 176 : 224) && grown.area > 160 && grown.scrolls, JSON.stringify(grown));
    let keyboard = null;
    if (mobile) {
      keyboard = await input.evaluate(editor => {
        const root = document.documentElement;
        const previousKeyboard = root.getAttribute('data-composer-keyboard');
        const previousHeight = root.style.getPropertyValue('--takt-viewport-height');
        root.dataset.composerKeyboard = '';
        root.style.setProperty('--takt-viewport-height', '420px');
        const height = editor.getBoundingClientRect().height;
        if (previousKeyboard === null) delete root.dataset.composerKeyboard;
        else root.dataset.composerKeyboard = previousKeyboard;
        if (previousHeight) root.style.setProperty('--takt-viewport-height', previousHeight);
        else root.style.removeProperty('--takt-viewport-height');
        return height;
      });
      assert.ok(keyboard >= 90 && keyboard <= 100, `Keyboard composer height: ${keyboard}`);
    }
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    await page.waitForFunction(() => document.querySelector('[data-message-input]').getBoundingClientRect().height < 60);
    await page.locator('[data-remove-composer-attachment]').first().click();
    assert.equal(await attachmentCount.textContent(), 'Вложения: 1 / 20');
    await page.locator('[data-remove-composer-attachment]').first().click();
    assert.equal(await attachmentCount.isVisible(), false);
    if (!mobile) {
      await page.locator('[data-file-input]').setInputFiles(Array.from({ length: 21 }, (_, index) => ({
        name: `limit-${index + 1}.png`, mimeType: 'image/png', buffer: photo,
      })));
      assert.equal(await page.locator('.composer-attachment').count(), 20);
      assert.match(await attachmentCount.textContent(), /Фото: 20 \/ 20 · Лишние файлы не добавлены/);
      await page.locator('[data-remove-composer-attachment]').first().click();
      assert.match(await attachmentCount.textContent(), /^Фото: 19 \/ 20/);
      assert.equal(await attachmentCount.evaluate(element => element.classList.contains('is-error')), false);
      await page.evaluate(() => {
        for (let i = 0; i < 19; i++) document.querySelector('[data-remove-composer-attachment]')?.click();
      });
    }
    report.scenarios.push({ name, delayedDraftGeometryStable: true, attachmentCounter: true, pastedTextHeight: grown.height, keyboardHeight: keyboard });
    for (const { id, label, emojis } of reactionPhotos) {
      report.current = { name, id, label };
      const row = page.locator(`.message-row[data-message-id="${id}"]`);
      await page.locator('.message-area').hover({ position: { x: 8, y: 8 } });
      await page.mouse.wheel(0, -50);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await row.scrollIntoViewIfNeeded();
      await row.locator('.message-reaction').first().waitFor();
      if (label !== 'text') await page.waitForFunction(id => {
        const image = document.querySelector(`.message-row[data-message-id="${id}"] .message-media-open img`);
        return image?.complete && image.naturalWidth > 0 && getComputedStyle(image).opacity === '1';
      }, id);
      await row.evaluate(async row => { await Promise.all(row.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))); });
      const geometry = await row.evaluate(row => {
        const box = node => node.getBoundingClientRect().toJSON();
        const bubble = box(row.querySelector('.message-bubble'));
        const reactions = [...row.querySelectorAll('.message-reaction')].map(node => {
          const target = box(node), style = getComputedStyle(node), pseudo = getComputedStyle(node, '::before');
          const inset = side => pseudo.content !== 'none' ? parseFloat(pseudo[side]) || 0 : 0;
          return { ...target, badge: {
            top: target.top + inset('top'), bottom: target.bottom - inset('bottom'),
            left: target.left + inset('left'), right: target.right - inset('right'),
          }, background: style.backgroundColor, shadow: style.boxShadow, overflow: node.scrollWidth > node.clientWidth + 1 };
        });
        return { bubble, outgoing: row.classList.contains('outgoing'),
          overlap: bubble.bottom - Math.min(...reactions.map(r=>r.badge.top)),
          stack: box(row.querySelector('.message-bubble-stack')), meta: box(row.querySelector('.message-meta')),
          reactions,
          image: row.querySelector('.message-media-open') ? box(row.querySelector('.message-media-open')) : null, pageOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
      });
      assert.equal(geometry.reactions.length, emojis.length);
      // Regular messages place reactions below the bubble since 0.8.207. The
      // transparent 44px hit target extends beyond the painted badge on touch.
      assert.ok(geometry.overlap >= 5 && geometry.overlap <= 9, JSON.stringify(geometry));
      assert.equal(geometry.pageOverflow, false);
      for (const reaction of geometry.reactions) {
        assert.equal(reaction.overflow, false, `${name}/${label}: clipped reaction ${JSON.stringify(geometry)}`);
        assert.ok(reaction.left >= geometry.stack.left - 12 && reaction.right <= geometry.stack.right + 12, `${name}/${label}: reaction outside bubble`);
        const {badge} = reaction;
        const overlap = Math.min(badge.right, geometry.meta.right) - Math.max(badge.left, geometry.meta.left) > 1
          && Math.min(badge.bottom, geometry.meta.bottom) - Math.max(badge.top, geometry.meta.top) > 1;
        assert.equal(overlap, false, `${name}/${label}: reaction overlaps time/status`);
        if (mobile) {
          assert.ok(reaction.width >= 44 && reaction.height >= 44, 'Preserve reaction touch targets');
          assert.equal(reaction.background, 'rgba(0, 0, 0, 0)', 'Touch target must not paint a second background');
          assert.equal(reaction.shadow, 'none', 'Touch target must not paint an outer shadow');
        }
      }
      const edge = 'right';
      assert.ok(geometry.reactions.some(r=>Math.abs(r.badge[edge]-geometry.bubble[edge])<=12), 'Reaction hugs the bottom corner');
      assert.ok(geometry.reactions.every(r=>r.badge.bottom > geometry.bubble.bottom && r.badge.top >= geometry.meta.bottom),
        'Reactions sit below the time/status');
      if (label.startsWith('narrow')) assert.ok(geometry.image.width <= 92, 'Do not enlarge the narrow photo to fit reactions');
      await row.screenshot({ path: resolve(output, `${name}-${label}.png`) });
      if (label === 'text') {
        const originalTheme = await page.evaluate(() => ({ ...document.documentElement.dataset }));
        for (const theme of ['light', 'dark', 'cosmos', 'graphite']) {
          await page.evaluate(theme => {
            document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
            document.documentElement.dataset.themeVariant = ['cosmos', 'graphite'].includes(theme) ? theme : '';
          }, theme);
          for (const selected of [false, true]) {
            const colors = await row.locator('.message-reaction').first().evaluate(async (button, selected) => {
              button.classList.toggle('is-mine', selected);
              await Promise.all(button.getAnimations().map(animation => animation.finished.catch(() => {})));
              const style = getComputedStyle(button);
              const pseudo = getComputedStyle(button, '::before');
              const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
              const rgba = color => { ctx.clearRect(0,0,1,1); ctx.fillStyle=color; ctx.fillRect(0,0,1,1); return [...ctx.getImageData(0,0,1,1).data]; };
              const fill = rgba(pseudo.content !== 'none' ? pseudo.backgroundColor : style.backgroundColor);
              const text = rgba(style.color);
              const luminance = rgb => rgb.slice(0,3).map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
              const a=luminance(fill),b=luminance(text);
              return { alpha: fill[3]/255, contrast: (Math.max(a,b)+.05)/(Math.min(a,b)+.05) };
            }, selected);
            assert.ok(colors.alpha >= .94, `${name}/${theme}: reaction fill is too transparent ${JSON.stringify(colors)}`);
            assert.ok(colors.contrast >= 4.5, `${name}/${theme}: reaction text contrast ${JSON.stringify(colors)}`);
          }
          await row.screenshot({ path: resolve(output, `${name}-text-${theme}.png`) });
        }
        await page.evaluate(original => {
          document.documentElement.dataset.theme = original.theme;
          document.documentElement.dataset.themeVariant = original.themeVariant || '';
        }, originalTheme);
      }
      const reaction = row.locator('.message-reaction').first();
      assert.ok(await reaction.locator('.reaction-face').count() > 0, 'Real participant avatar');
      if (mobile) {
        await reaction.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 });
        await page.waitForTimeout(550);
        await reaction.dispatchEvent('pointerup', { pointerType: 'touch' });
      } else await reaction.click({ button: 'right' });
      await page.locator('.reaction-people-dialog[open] .reaction-person').first().waitFor();
      await page.locator('.reaction-people-header button').click();
      await page.waitForTimeout(950);
      const changed = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith(`/api/messages/${id}/reactions`));
      await reaction.click();
      assert.equal((await changed).status(), 200, 'Reaction remains clickable');
      await page.waitForFunction(({ id, count }) => document.querySelectorAll(`.message-row[data-message-id="${id}"] .message-reaction`).length === count, { id, count: emojis.length - 1 });
      const session = await (await context.request.get(`${base}/api/session`)).json();
      const restored = await context.request.put(`${base}/api/messages/${id}/reactions`, { headers: { 'X-CSRF-Token': session.csrf_token }, data: { emoji: emojis[0], active: true } });
      assert.equal(restored.status(), 200);
      await page.waitForFunction(({ id, count }) => document.querySelectorAll(`.message-row[data-message-id="${id}"] .message-reaction`).length === count, { id, count: emojis.length });
      if (label !== 'text') {
        await row.locator('[data-open-media]').first().click();
        await page.waitForFunction(() => document.querySelector('[data-media-viewer-image]')?.naturalWidth > 0);
        await page.keyboard.press('Escape');
        await page.locator('[data-media-viewer]').waitFor({ state: 'hidden' });
      }
      report.scenarios.push({ name, label, geometry, reactionToggle: true });
    }
    for (const { id, count } of albums) {
      report.current = { name, id, count };
      const album = page.locator(`.message-row[data-message-id="${id}"] .message-media-album`);
      // Enter history through the real upward-scroll path. A programmatic
      // scroll alone intentionally leaves newest-message following enabled.
      await page.locator('.message-area').hover({ position: { x: 8, y: 8 } });
      await page.mouse.wheel(0, -50);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await album.scrollIntoViewIfNeeded();
      const geometry = await album.evaluate(album => {
        const bounds = album.getBoundingClientRect();
        const rows = [];
        for (const item of album.children) {
          const box = item.getBoundingClientRect();
          let row = rows.find(row => Math.abs(row.top - box.top) < 1);
          if (!row) { row = { top: box.top, left: box.left, right: box.right, count: 0 }; rows.push(row); }
          row.left = Math.min(row.left, box.left); row.right = Math.max(row.right, box.right); row.count++;
        }
        return { width: bounds.width, left: bounds.left, right: bounds.right, count: album.children.length, rows,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        };
      });
      assert.equal(geometry.count, count);
      assert.equal(geometry.overflow, false);
      assert.ok(geometry.rows.every(row => Math.abs(row.left - geometry.left) < 1 && Math.abs(row.right - geometry.right) < 1), `${name}/${count}: empty album cells ${JSON.stringify(geometry)}`);
      assert.ok(geometry.width >= (mobile ? width - 120 : 350), `${name}: album does not use the available width`);
      await page.waitForFunction(id => [...document.querySelectorAll(`.message-row[data-message-id="${id}"] .message-media-album img`)].every(image => image.complete && image.naturalWidth > 0), id, { timeout: 30000 });
      const trigger = album.locator('[data-open-media]').first();
      await trigger.click();
      await page.waitForFunction(() => document.querySelector('[data-media-viewer-image]')?.naturalWidth > 0);
      if (!mobile && count === 20) {
        const counter = page.locator('[data-media-viewer-counter]');
        const position = Number((await counter.textContent()).split('/')[0]);
        // Opening a modal can focus a toolbar control. Navigation must still work.
        await page.locator('[data-viewer-download]').focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(Number((await counter.textContent()).split('/')[0]), position + 1);
        await page.keyboard.press('ArrowLeft');
        assert.equal(Number((await counter.textContent()).split('/')[0]), position);
      }
      await page.keyboard.press('Escape');
      await page.locator('[data-media-viewer]').waitFor({ state: 'hidden' });
      report.scenarios.push({ name, count, geometry, allLoaded: true, viewerReturn: true });
      if (count === 9) await page.screenshot({ path: resolve(output, `${name}-nine-photos.png`) });
    }
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify({ passed: true, output, scenarios: report.scenarios.length }));
} catch (error) {
  if (currentPage) {
    report.diagnostics = await currentPage.evaluate(({id}) => {
      const area = document.querySelector('.message-area');
      const album = document.querySelector(`.message-row[data-message-id="${id}"] .message-media-album`);
      return {scrollTop:area?.scrollTop, scrollHeight:area?.scrollHeight, area:area?.getBoundingClientRect().toJSON(), album:album?.getBoundingClientRect().toJSON(),
        images:[...album?.querySelectorAll('img') || []].map(image=>({src:image.getAttribute('src'), complete:image.complete, width:image.naturalWidth, quality:image.dataset.previewQuality, box:image.getBoundingClientRect().toJSON(), classes:image.closest('figure').className}))};
    }, report.current).catch(()=>null);
    await currentPage.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});
  }
  report.failure = error.stack; process.exitCode = 1; console.error(error);
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); server.kill();
}
