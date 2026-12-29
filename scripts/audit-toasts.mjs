import {auditClientScript} from './audit-client-script.mjs';
// Real-browser checks for quiet motion and connection recovery, on isolated data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, writeFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAuditPython } from './audit-python.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root, 'output/ui-audit', `toasts-${new Date().toISOString().replaceAll(':', '-')}`));
mkdirSync(output, { recursive: true });
const python = resolveAuditPython(root);
const playwright = process.env.TAKT_PLAYWRIGHT_PATH
  ? createRequire(resolve(process.env.TAKT_PLAYWRIGHT_PATH))('playwright')
  : await import('playwright-core');
const executablePath = process.env.TAKT_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set TAKT_BROWSER to an available Chromium browser.');
const port = await new Promise(done => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => { const port = socket.address().port; socket.close(() => done(port)); });
});
const base = `http://127.0.0.1:${port}/`;
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0' };
assert.equal(existsSync(env.TAKT_DATABASE), false, 'Use a fresh fixture directory.');
const seed = spawnSync(python, [resolve(root, 'scripts/seed-performance.py')], { cwd: root, env, encoding: 'utf8', windowsHide: true });
assert.equal(seed.status, 0, seed.stderr || seed.stdout);
// PNG previews remain lossless; exercise the compression notice with a large
// JPEG, which is eligible for the current quality-preserving optimization.
const compressionFixture = resolve(output, 'uploads/audit-compression.jpg');
const jpeg = spawnSync(python, ['-c', 'from PIL import Image; import sys; Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2], "JPEG", quality=100, subsampling=0)',
  resolve(output, 'uploads/audit-image-0.png'), compressionFixture], { cwd: root, encoding: 'utf8', windowsHide: true });
assert.equal(jpeg.status, 0, jpeg.stderr || jpeg.stdout);
assert.ok(statSync(compressionFixture).size >= 1024 * 1024, 'Compression fixture must exceed the optimization threshold.');
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, [resolve(root, 'scripts/run-audit-server.py')], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const report = { scenarios: [], errors: [] };
let browser;
let page;
const delay = ms => new Promise(done => setTimeout(done, ms));
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(base + 'api/version')).ok) break; } catch {}
    assert.equal(server.exitCode, null, 'Fixture server exited.');
    await delay(100);
  }
  browser = await playwright.chromium.launch({ executablePath, headless: true });
  for (const [name, width, height] of [['small-mobile', 320, 720], ['mobile', 390, 844], ['landscape', 667, 360], ['desktop', 1280, 800]]) {
    const mobile = width <= 820;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await context.request.post(base + 'api/auth/demo');
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    await auditClientScript(page, 'messenger-shell', source => {
      const end = source.lastIndexOf('  return {');
      assert.ok(end > 0);
      return source.slice(0, end) + `
        window.auditShowToast = showToast;
        let auditSource;
        window.auditToggleSaved = () => {
          const {canSaveMessage, saveMessage} = runtime.dialogs;
          auditSource ??= conversationCache.get(Number(getActiveChatId())).messages.find(
            m => m.body && !m.attachment && canSaveMessage(m));
          return saveMessage(auditSource);
        };
      ` + source.slice(end);
    });
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.waitForTimeout(450);
    await page.locator('[data-message-input]').fill('Черновик под уведомлением');
    await page.locator('[data-file-input]').setInputFiles(resolve(output,'uploads/audit-image-0.png'));
    const thumbnail = page.locator(mobile ? '.photo-shot' : '[data-preview-composer-attachment]');
    if (mobile) await thumbnail.press('Shift+F10');
    const spoiler = page.locator(mobile ? '[data-photo-action="spoiler"]' : '[data-toggle-spoiler]');
    const hiddenPhoto = async () => mobile ? thumbnail.locator('.photo-veil').isVisible()
      : await spoiler.getAttribute('aria-pressed') === 'true';
    await spoiler.click();
    assert.ok(await hiddenPhoto());
    assert.equal(await page.locator('[data-media-viewer]').evaluate(el => el.open), false);
    await thumbnail.focus();
    await thumbnail.press('Enter');
    await page.waitForFunction(() => {
      const image = document.querySelector('[data-media-viewer-image]');
      return document.querySelector('[data-media-viewer]').open && image.complete && image.naturalWidth > 0;
    });
    assert.match(await page.locator('[data-media-viewer-image]').getAttribute('src'), /^blob:/);
    await page.screenshot({path:resolve(output,`${name}-attachment-preview.png`)});
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value), 'Черновик под уведомлением');
    assert.ok(await hiddenPhoto());
    await thumbnail.click();
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
    await page.locator(mobile ? '[data-photo-action="discard"]' : '[data-remove-composer-attachment]').click();
    assert.equal(await thumbnail.count(), 0);
    assert.equal(await page.locator('[data-media-viewer]').evaluate(el => el.open), false);
    await page.locator('[data-file-input]').setInputFiles(compressionFixture);
    const upload = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/chats/1/attachments' && response.status() === 201);
    await page.locator('[data-action="send"]').click();
    const { message } = await (await upload).json();
    assert.ok(message.attachment.size < statSync(compressionFixture).size, 'The staged JPEG is sent compressed.');
    // Staged compression is intentionally quiet. Exercise the real status card
    // independently, so its placement is still measured over an active draft.
    await page.evaluate(() => window.auditShowToast('Изображение сжато', { tone: 'success' }));
    const toast=page.locator('[data-toast].is-visible');
    await toast.waitFor();
    assert.match(await toast.innerText(),/Изображение сжато/);
    await toast.hover();
    await page.waitForFunction(()=>document.querySelector('[data-action="send"]').getAttribute('aria-busy')==='false');
    await page.locator('[data-message-input]').fill('Черновик под уведомлением');
    await page.waitForTimeout(400);
    const shape = await toast.evaluate(el => {
      const r = el.getBoundingClientRect(), composer = document.querySelector('.composer').getBoundingClientRect();
      return { x:r.x, y:r.y, width:r.width, height:r.height, readable:el.scrollWidth <= el.clientWidth + 1,
        overlap:r.bottom > composer.top && r.right > composer.left && r.left < composer.right,
        topLayer:el.matches(':popover-open') };
    });
    assert.ok(shape.x>=0 && shape.x+shape.width<=width && shape.readable && !shape.overlap && shape.topLayer,JSON.stringify(shape));
    await page.screenshot({path:resolve(output,`${name}-toast.png`)});
    await page.waitForTimeout(3400);
    assert.equal(await toast.count(),1,'Hover did not pause dismissal');
    await toast.locator('[data-toast-dismiss]').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-toast]:popover-open').count(),0);
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Черновик под уведомлением');
    // Adding a copy has a star effect. Removing it is the real contextual
    // confirmation. Use an earlier text row clear of the bottom toast slot.
    assert.equal(await page.evaluate(() => window.auditToggleSaved()),true);
    assert.equal(await toast.count(),0,'Saving must not duplicate the star with a toast');
    assert.equal(await page.evaluate(() => window.auditToggleSaved()),false);
    await toast.waitFor();
    assert.match(await toast.innerText(),/Удалено из «Избранного»/);
    await page.waitForTimeout(300);
    const position = await toast.evaluate(el => {
      const r = el.getBoundingClientRect();
      const sidebar = document.querySelector('.list-panel').getBoundingClientRect();
      const composer = document.querySelector('.composer').getBoundingClientRect();
      const chats = document.querySelector('.inbox-list').getBoundingClientRect();
      return { inList: r.left >= sidebar.left && r.right <= sidebar.right && r.bottom <= sidebar.bottom && r.top >= chats.bottom,
        aboveInput: r.bottom <= composer.top && r.bottom >= composer.top - 64, belowPins: r.top > innerHeight / 3 };
    });
    assert.ok(position.belowPins && (mobile ? position.aboveInput : position.inList), JSON.stringify(position));
    await page.screenshot({path:resolve(output, name + '-saved.png')});
    await toast.locator('[data-toast-dismiss]').click();
    await page.evaluate(() => window.auditShowToast('Файл сохранён', { placement: 'bottom', tone: 'success' }));
    await toast.waitFor();
    const savedShape = await toast.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const composer = document.querySelector('.composer').getBoundingClientRect();
      return { bottomHalf: bounds.top > innerHeight / 2, aboveComposer: bounds.bottom <= composer.top };
    });
    assert.deepEqual(savedShape, { bottomHalf: true, aboveComposer: true });

    const composer = page.locator('.composer');
    const editor = page.locator('[data-message-input]');
    const initialHeight = await composer.evaluate(el => el.getBoundingClientRect().height);
    await editor.fill(Array.from({ length: 10 }, (_, index) => `Строка вставленного черновика ${index}`).join('\n'));
    await page.waitForFunction(height => {
      const bounds = document.querySelector('.composer').getBoundingClientRect();
      const toast = document.querySelector('[data-toast].is-visible');
      return bounds.height > height + 24 && toast && toast.getBoundingClientRect().bottom + 7 <= bounds.top;
    }, initialHeight, { timeout: 2500 });
    await page.screenshot({path:resolve(output, `${name}-toast-after-paste.png`)});
    await editor.fill('Черновик под уведомлением');
    await page.waitForFunction(height => {
      const bounds = document.querySelector('.composer').getBoundingClientRect();
      const toast = document.querySelector('[data-toast].is-visible');
      return Math.abs(bounds.height - height) < 2 && toast
        && toast.getBoundingClientRect().top > innerHeight / 2 && toast.getBoundingClientRect().bottom <= bounds.top;
    }, initialHeight, { timeout: 2500 });
    await toast.locator('[data-toast-dismiss]').click();
    await page.locator('.mobile-settings-button[data-action="settings"]').evaluate(el=>el.click());
    await page.locator('[data-settings-dialog][open] [data-settings-page="data"]:visible').click();
    await page.locator('[data-action="clear-cache"]').click();
    // The storage page reports cache clearing inline. Exercise a genuine
    // modal toast through Copy diagnostics without writing the real clipboard.
    await page.locator('[data-cache-result]').filter({hasText:'Кэш очищен'}).waitFor();
    assert.equal(await toast.count(),0,'The visible cache result must not create a duplicate notice');
    await page.evaluate(() => {
      Object.defineProperty(navigator,'clipboard',{value:{async writeText(text) {
        window.auditCopied = Boolean(JSON.parse(text).web);
      }}});
    });
    const copyDiagnostics = async () => {
      await page.evaluate(() => {window.auditCopied=false;});
      await page.locator('[data-settings-dialog][open] [data-action="copy-diagnostics"]').click();
      await toast.waitFor();
      assert.equal(await page.evaluate(() => window.auditCopied),true);
      assert.match(await toast.innerText(),/Техническая информация скопирована/);
    };
    await copyDiagnostics();
    assert.equal(await toast.evaluate(el=>el.closest('dialog')?.open),true,'Modal status must remain inside the active dialog');
    const modalShape=await toast.evaluate(el=>{const r=el.getBoundingClientRect();return {width:r.width,height:r.height,popover:el.hasAttribute('popover'),dialogToast:el.classList.contains('is-dialog-toast')};});
    assert.ok(modalShape.width<=320 && modalShape.height<=72 && !modalShape.popover && modalShape.dialogToast,JSON.stringify(modalShape));
    await page.waitForTimeout(350);
    await page.screenshot({path:resolve(output,`${name}-modal.png`)});
    await toast.locator('[data-toast-dismiss]').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-toast]:popover-open').count(),0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await copyDiagnostics();
    assert.equal(await toast.evaluate(el=>el.getAnimations().filter(a=>a.playState==='running').length),0);
    report.scenarios.push({name,shape,modalShape,downloadFollowsComposer:true,draftPreserved:true,attachmentPreview:true,spoilerPreserved:true,independentRemove:true,modalDismiss:true,reducedMotion:true});
    await context.close();
  }
  // Exercise actual realtime delivery on isolated demo accounts with the
  // Windows bridge reporting a suppressed popup. No production messages.
  const nativeContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block',
    // The mocked bridge below is Windows-only even when this audit runs on a Mac.
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' });
  await nativeContext.request.post(base + 'api/auth/demo');
  await nativeContext.addInitScript(() => {
    localStorage.setItem('takt.native-notifications', 'on');
    localStorage.setItem('takt.native-notification-prompted-v2', 'yes');
    window.auditNativeNotifications = [];
    window.auditNativeSounds = [];
    window.auditNativeFailure = false;
    window.auditNativeRetries = 0;
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'native_notification_permission') return 'granted';
      if (command === 'play_native_notification_sound') { window.auditNativeSounds.push(args); return true; }
      if (command === 'show_native_notification') {
        window.auditNativeNotifications.push(args);
        if (window.auditNativeRetries > 0) {
          window.auditNativeRetries -= 1;
          throw new Error('notification-show-failed: simulated temporary OS failure');
        }
        if (window.auditNativeFailure) throw new Error('Simulated OS notification failure');
        return { systemPopup: document.hidden, soundFailed: false };
      }
      return null;
    } } };
  });
  page = await nativeContext.newPage();
  page.on('pageerror', error => report.errors.push(`windows-foreground: ${error.message}`));
  await page.goto(base);
  assert.equal(await page.evaluate(() => /Macintosh|Mac OS X/i.test(navigator.userAgent)), false);
  await page.locator('.view-card[data-chat-id="1"]').click();
  await page.locator('.message-row').first().waitFor();
  const sender = await browser.newContext({ serviceWorkers: 'block' });
  const login = await sender.request.post(base + 'api/auth/login', { data: { username: 'anton', password: 'demo12345' } });
  assert.equal(login.status(), 200);
  const session = await login.json();
  for (const [label, chat] of [['open-chat', '1'], ['other-chat', '3'], ['stale-webview-focus', '1'], ['native-error', '3'], ['native-retry', '3'], ['quiet-other-chat', '3'], ['background-retry', '3']]) {
    await page.evaluate(label => {
      window.auditNativeFailure = label === 'native-error';
      window.auditNativeRetries = label.endsWith('retry') ? 1 : 0;
      Object.defineProperty(document, 'hidden', { value: label === 'background-retry', configurable: true });
      Object.defineProperty(document, 'hasFocus', { value: () => label !== 'stale-webview-focus', configurable: true });
    }, label);
    await page.locator(`.view-card[data-chat-id="${chat}"]`).click();
    await page.locator('[data-message-input]').fill('Сохранённый черновик');
    if (label === 'quiet-other-chat') {
      await page.locator('[data-chat-notifications]').click();
      const quiet = page.locator('[data-quiet-foreground]');
      assert.equal(await quiet.isChecked(), false);
      await quiet.check();
      await page.locator('[data-action="close-notifications"]').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('takt.notifications.quietForeground')), 'true');
    }
    const soundCount = await page.evaluate(() => window.auditNativeSounds.length);
    const body = `Windows foreground ${label} ${Date.now()}`;
    const response = await sender.request.post(base + 'api/chats/1/messages', {
      headers: { 'X-CSRF-Token': session.csrf_token }, data: { body, client_id: body },
    });
    assert.equal(response.status(), 201);
    if (label === 'open-chat') {
      // Wait for the real incoming row, so silence cannot pass merely because
      // the realtime event has not arrived yet. Keep native sound checks too.
      await page.locator('.message-row').filter({hasText:body}).waitFor();
      assert.equal(await page.evaluate(()=>window.auditNativeNotifications.length),0);
      assert.equal(await page.evaluate(()=>window.auditNativeSounds.length),0);
      assert.equal(await page.locator('[data-toast].is-visible').count(),0);
      assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Сохранённый черновик');
      await page.screenshot({path:resolve(output,'windows-open-chat-quiet.png')});
      continue;
    }
    if (label === 'quiet-other-chat') {
      const card = page.locator('.view-card[data-chat-id="1"]').filter({hasText:body});
      await card.locator('.view-card-count').waitFor();
      assert.equal(await page.evaluate(body => window.auditNativeNotifications.some(n=>n.body===body),body), false);
      assert.equal(await page.evaluate(()=>window.auditNativeSounds.length), soundCount);
      assert.equal(await page.locator('[data-toast].is-visible').count(), 0);
      assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Сохранённый черновик');
      await page.screenshot({path:resolve(output,'windows-quiet-other-chat.png')});
      // Keep the option on to prove the following background case still alerts.
      continue;
    }
    const attempts = label.endsWith('retry') ? 2 : 1;
    await page.waitForFunction(({ text, attempts }) => window.auditNativeNotifications.filter(n => n.body === text).length === attempts, { text: body, attempts });
    if (label !== 'background-retry') {
      await page.waitForFunction(text => document.querySelector('[data-toast].is-visible [data-toast-copy]')?.textContent.includes(text), body);
    } else {
      assert.equal(await page.locator('[data-toast].is-visible').count(), 0, 'Background acceptance must not also create a visible fallback');
    }
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value), 'Сохранённый черновик');
    await page.waitForTimeout(350);
    await page.screenshot({ path: resolve(output, `windows-${label}-notification.png`) });
    if (label !== 'background-retry') await page.locator('[data-toast-dismiss]').click();
  }
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); });
  const webp = await page.evaluate(() => {
    const input = document.createElement('canvas'); input.width = 64; input.height = 32;
    const ctx = input.getContext('2d'); ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 64, 32);
    return input.toDataURL('image/webp');
  });
  assert.ok(webp.startsWith('data:image/webp;base64,'));
  await page.route('**/audit-notification-avatar.webp', route => route.fulfill({
    status: 200, contentType: 'image/webp', body: Buffer.from(webp.split(',')[1], 'base64'),
  }));
  const avatarResult = await page.evaluate(async () => {
    let result;
    const { showNativeNotification } = window.TaktNativeNotifications({
      packagedDesktop: true, packagedMac: false, getSoundsEnabled: () => false,
      nativeNotificationInvoke: () => async (command, payload) => {
        if (command === 'show_native_notification') result = payload.avatar;
        return true;
      },
      nativeFcmSupported: () => false, nativeUpdateState: () => null,
      nativeNotificationsOptedOut: () => false, nativeNotificationPermission: async () => 'granted',
      waitForNotification: result => result, showToast: () => {}, tr: text => text,
    });
    await showNativeNotification('Такт', 'Проверка аватара', '/audit-notification-avatar.webp');
    const portrait = new Image(); portrait.src = result; await portrait.decode();
    return { output: result.split(';')[0], width: portrait.naturalWidth, height: portrait.naturalHeight };
  });
  assert.deepEqual(avatarResult, { output: 'data:image/png', width: 192, height: 192 });
  report.scenarios.push({ name: 'windows-foreground', openChatQuiet: true, otherChatBanner: true, otherChatQuietOptIn: true, staleWebViewFocus: true,
    nativeErrorFallback: true, foregroundRetry: true, backgroundRetry: true, systemNotificationPreserved: true, draftPreserved: true, avatarResult });
  await nativeContext.close();
  // Real messages via the isolated demo server. Only the macOS bridge and
  // foreground state are simulated, so we never change system preferences.
  const mac = await browser.newContext({ viewport: {width: 1280, height: 800}, serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15' });
  await mac.request.post(base + 'api/auth/demo');
  await mac.addInitScript(() => {
    localStorage.setItem('takt.native-notifications', 'on');
    window.macCalls = [];
    window.macActive = true;
    Object.defineProperty(document, 'hidden', {get: () => !window.macActive});
    Object.defineProperty(document, 'hasFocus', {value: () => window.macActive});
    window.__TAURI__ = {core:{invoke: async (command, args) => {
      if (command === 'native_notification_permission') return 'granted';
      if (['play_native_notification_sound', 'show_native_notification'].includes(command)) {
        window.macCalls.push({command, args});
        return true;
      }
      return null;
    }}};
  });
  page = await mac.newPage();
  page.on('pageerror', error => report.errors.push(`mac: ${error.message}`));
  await page.goto(base);
  for (const [mode,chat] of [['visible',1], ['other',3], ['minimized',3]]) {
    await page.locator(`.view-card[data-chat-id="${chat}"]`).click();
    await page.locator('[data-message-input]').fill('Черновик');
    await page.evaluate(active => { window.macCalls = []; window.macActive = active; }, mode !== 'minimized');
    const body = `Проверка уведомлений · ${mode} ${Date.now()}`;
    const response = await sender.request.post(base + 'api/chats/1/messages', {
      headers: { 'X-CSRF-Token': session.csrf_token }, data: { body, client_id: 'mac-' + mode + '-' + Date.now() },
    });
    assert.equal(response.status(), 201);
    if (mode === 'visible') await page.locator('.message-row').filter({hasText:body}).waitFor();
    else if (mode === 'other') {
      // Since 0.8.195 the foreground macOS app only increments unread badges.
      // Wait for the actual new message before checking the absence of alerts.
      await page.locator('.view-card[data-chat-id="1"]').filter({hasText:body}).locator('.view-card-count').waitFor();
      await page.screenshot({path:resolve(output, 'mac-other-chat.png')});
    } else await page.waitForFunction(() => window.macCalls.length > 0);
    assert.equal(await page.locator('[data-toast].is-visible').count(), 0);
    const calls = await page.evaluate(() => window.macCalls);
    assert.deepEqual(calls.map(c => c.command), mode === 'minimized' ? ['show_native_notification'] : []);
    if (mode === 'minimized') assert.equal(calls[0].args.body, body);
    assert.equal(await page.locator('[data-message-input]').evaluate(node => node.value), 'Черновик');
  }
  report.scenarios.push({name:'macos', openChatQuiet:true, otherChatBadgeOnly:true, minimizedNative:true});
  await mac.close();
  await sender.close();
  assert.deepEqual(report.errors, []);
} catch (error) {
  await page?.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  report.failure = String(error.stack || error);
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  server.stdin.end();
  await new Promise(done => server.exitCode !== null ? done() : server.once('exit', done));
  console.log(resolve(output, 'report.json'));
}
