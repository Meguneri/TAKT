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
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.waitForTimeout(450);
    await page.locator('[data-message-input]').fill('Черновик под уведомлением');
    await page.locator('[data-file-input]').setInputFiles(resolve(output,'uploads/audit-image-0.png'));
    const thumbnail = page.locator('[data-preview-composer-attachment]');
    const spoiler = page.locator('[data-toggle-spoiler]');
    await spoiler.click();
    assert.equal(await spoiler.getAttribute('aria-pressed'), 'true');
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
    assert.equal(await page.locator('[data-message-input]').inputValue(), 'Черновик под уведомлением');
    assert.equal(await spoiler.getAttribute('aria-pressed'), 'true');
    await thumbnail.click();
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
    await page.locator('[data-remove-composer-attachment]').click();
    assert.equal(await thumbnail.count(), 0);
    assert.equal(await page.locator('[data-media-viewer]').evaluate(el => el.open), false);
    await page.locator('[data-file-input]').setInputFiles(compressionFixture);
    await page.locator('[data-action="send"]').click();
    const toast=page.locator('[data-toast].is-visible');
    await toast.waitFor();
    assert.match(await toast.innerText(),/Изображение сжато/);
    await toast.hover();
    await page.waitForFunction(()=>document.querySelector('[data-action="send"]').getAttribute('aria-busy')==='false');
    await page.locator('[data-message-input]').fill('Черновик под уведомлением');
    await page.waitForTimeout(400);
    const shape=await toast.evaluate(el=>{const r=el.getBoundingClientRect(),composer=document.querySelector('.composer').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,readable:el.scrollWidth<=el.clientWidth+1,overlap:r.bottom>composer.top,topLayer:el.matches(':popover-open')};});
    assert.ok(shape.x>=0 && shape.x+shape.width<=width && shape.readable && !shape.overlap && shape.topLayer,JSON.stringify(shape));
    await page.screenshot({path:resolve(output,`${name}-toast.png`)});
    await page.waitForTimeout(3400);
    assert.equal(await toast.count(),1,'Hover did not pause dismissal');
    await toast.locator('[data-toast-dismiss]').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-toast]:popover-open').count(),0);
    assert.equal(await page.locator('[data-message-input]').inputValue(),'Черновик под уведомлением');
    await page.locator('.mobile-settings-button[data-action="settings"]').evaluate(el=>el.click());
    await page.locator('[data-action="clear-cache"]').click();
    await toast.waitFor();
    assert.equal(await toast.evaluate(el=>el.closest('dialog')?.open),true,'Modal status must remain inside the active dialog');
    const modalShape=await toast.evaluate(el=>{const r=el.getBoundingClientRect();return {width:r.width,height:r.height,popover:el.hasAttribute('popover'),dialogToast:el.classList.contains('is-dialog-toast')};});
    assert.ok(modalShape.width<=320 && modalShape.height<=72 && !modalShape.popover && modalShape.dialogToast,JSON.stringify(modalShape));
    await page.waitForTimeout(350);
    await page.screenshot({path:resolve(output,`${name}-modal.png`)});
    await toast.locator('[data-toast-dismiss]').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-toast]:popover-open').count(),0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('[data-action="clear-cache"]').click();await toast.waitFor();
    assert.equal(await toast.evaluate(el=>el.getAnimations().filter(a=>a.playState==='running').length),0);
    report.scenarios.push({name,shape,modalShape,draftPreserved:true,attachmentPreview:true,spoilerPreserved:true,independentRemove:true,modalDismiss:true,reducedMotion:true});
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
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'native_notification_permission') return 'granted';
      if (command === 'show_native_notification') { window.auditNativeNotifications.push(args); return false; }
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
  for (const [label, chat] of [['open-chat', '1'], ['other-chat', '3']]) {
    await page.locator(`.view-card[data-chat-id="${chat}"]`).click();
    await page.locator('[data-message-input]').fill('Сохранённый черновик');
    const body = `Windows foreground ${label} ${Date.now()}`;
    const response = await sender.request.post(base + 'api/chats/1/messages', {
      headers: { 'X-CSRF-Token': session.csrf_token }, data: { body, client_id: body },
    });
    assert.equal(response.status(), 201);
    await page.waitForFunction(text => document.querySelector('[data-toast].is-visible [data-toast-copy]')?.textContent.includes(text), body);
    assert.equal(await page.evaluate(text => window.auditNativeNotifications.filter(n => n.body === text).length, body), 1);
    assert.equal(await page.locator('[data-message-input]').inputValue(), 'Сохранённый черновик');
    await page.waitForTimeout(350);
    await page.screenshot({ path: resolve(output, `windows-${label}-notification.png`) });
    await page.locator('[data-toast-dismiss]').click();
  }
  report.scenarios.push({ name: 'windows-foreground', openChatBanner: true, otherChatBanner: true, systemNotificationPreserved: true, draftPreserved: true });
  await sender.close();
  await nativeContext.close();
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
