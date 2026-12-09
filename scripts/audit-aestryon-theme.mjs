import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, openSync, closeSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {setAuditAppearance} from './audit-appearance.mjs';
import {resolveAuditBrowser, resolveAuditPython} from './audit-python.mjs';

const root = process.cwd();
const audits = resolve(root, 'output/ui-audit');
mkdirSync(audits, {recursive: true});
const fixture = mkdtempSync(resolve(audits, 'aestryon-'));
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const log = openSync(resolve(fixture, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {
  stdio: ['pipe', log, log],
  env: {...process.env, PORT: String(port), TAKT_AUDIT_FIXTURE: fixture,
    TAKT_DATABASE: resolve(fixture, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER: resolve(fixture, 'uploads'),
    TAKT_BACKUP_FOLDER: resolve(fixture, 'backups'), TAKT_PRODUCTION: '0', TAKT_DEMO_MODE: '1',
    TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0', TAKT_FCM_SERVICE_ACCOUNT_B64: '',
    TAKT_FCM_SERVICE_ACCOUNT_JSON: '', TAKT_FCM_SERVICE_ACCOUNT_FILE: '', TAKT_VAPID_PRIVATE_KEY: '', TAKT_ALERT_WEBHOOK_URL: ''},
});
closeSync(log);
const serverClosed = once(server, 'close');
const sourcePage = 'https://konachan.net/post/show/12345';
const original = 'https://konachan.net/image/original.png';
const control = '[data-action="open-aestryon-original"]';
let browser;

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    assert.equal(server.exitCode, null, `Fixture failed, see ${fixture}/server.log`);
    ready = await fetch(`${base}/api/version`).then(response => response.ok, () => false);
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready);
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for (const mode of ['desktop', 'mobile']) {
    const mobile = mode === 'mobile';
    const context = await browser.newContext({serviceWorkers: 'block', reducedMotion: 'reduce',
      viewport: mobile ? {width: 390, height: 844} : {width: 1470, height: 859},
      deviceScaleFactor: mobile ? 3 : 2, isMobile: mobile, hasTouch: mobile});
    const auth = await (await context.request.post(`${base}/api/auth/demo`)).json();
    assert.ok((await setAuditAppearance(context, base, auth.csrf_token, {theme: 'aestryon', message_color: 'auto'})).ok());
    await context.addInitScript(() => {
      localStorage.setItem('takt.theme', 'aestryon');
      window.open = url => { window.auditOpenedSource = url; };
    });
    const page = await context.newPage();
    if (!mobile) await page.route(`${base}/`, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('<html ', '<html data-app-shell="native" data-native-platform="macos" ');
      await route.fulfill({response, body});
    });
    const size = mobile ? [1440, 1920] : [3840, 2160];
    const image = await page.evaluate(([width, height]) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      context.fillStyle = '#4978a0';
      context.fillRect(0, 0, width, height);
      return canvas.toDataURL('image/webp').split(',')[1];
    }, size);
    let offline = false;
    await page.route('**/api/appearance/aestryon?*', route => {
      assert.equal(new URL(route.request().url()).searchParams.get('layout'), mode);
      return offline ? route.fulfill({status: 503}) : route.fulfill({
        json: {image, type: 'image/webp', original, source_page: mobile ? 'https://unapproved.test/post' : sourcePage},
      });
    });
    await page.goto(base);
    const chat = page.locator('.view-card[data-chat-id="1"]');
    await chat.waitFor();
    const wallpaper = page.locator('[data-aestryon-wallpaper] img');
    await wallpaper.waitFor();
    assert.deepEqual(await wallpaper.evaluate(img => [img.naturalWidth, img.naturalHeight]), size);
    const checkSource = async (target, url) => {
      await page.evaluate(() => { window.auditOpenedSource = ''; });
      await target.click();
      assert.equal(await page.evaluate(() => window.auditOpenedSource), url);
    };
    const emptySource = page.locator('.aestryon-source-empty');
    if (!mobile) {
      await checkSource(emptySource, sourcePage);
      await page.screenshot({path: resolve(fixture, 'macos-empty.png'), scale: 'css'});
      offline = true;
      await page.reload();
      await chat.waitFor();
      await checkSource(emptySource, sourcePage);
    } else assert.equal(await emptySource.isVisible(), false);
    await chat.click();
    assert.equal(await emptySource.isVisible(), false);
    if (mobile) {
      assert.equal(await page.locator('.aestryon-original-desktop').isVisible(), false);
      await page.locator('[data-action="chat-menu"]').click();
      await checkSource(page.locator(`[data-header-menu] ${control}`), original);
      assert.equal(await page.locator('[data-header-menu]').isVisible(), false);
    } else await checkSource(page.locator('.chat-actions ' + control), sourcePage);
    await context.close();
    console.log(`Aestryon ${mode}: ${size.join('×')}, source opens correctly${mobile ? ' from the chat menu' : ' with and without a chat, including offline'}.`);
  }
} finally {
  await browser?.close();
  server.stdin.end();
  await serverClosed;
}
