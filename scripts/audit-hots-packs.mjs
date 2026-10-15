// All sends in this audit go to an isolated local fixture, never a user's chat.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync, readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser, resolveAuditPython} from './audit-python.mjs';

const root = process.cwd(), output = resolve(root, 'output/ui-audit', `hots-packs-${Date.now()}`);
mkdirSync(output, {recursive: true});
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd: root, windowsHide: true, stdio: ['pipe', log, log], env: {
  ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0',
  TAKT_FCM_SERVICE_ACCOUNT_JSON: '', TAKT_FCM_SERVICE_ACCOUNT_FILE: '', TAKT_HOST: '127.0.0.1', PORT: String(port),
}});
closeSync(log);
let browser, page;
const report = {scenarios: [], errors: []};
try {
  let ready = false;
  for (let index = 0; index < 100; index++) {
    assert.equal(server.exitCode, null, 'Fixture server exited');
    try {if ((await fetch(`${base}/api/version`)).ok) {ready = true; break;}} catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  assert.equal(ready, true);
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844], ['mobile-small', 320, 740]]) {
    const context = await browser.newContext({viewport: {width, height}, isMobile: name !== 'desktop', hasTouch: name !== 'desktop', serviceWorkers: 'block'});
    // Exercise file download, independently of the OS share sheet.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'share', {value: undefined});
      Object.defineProperty(navigator, 'canShare', {value: undefined});
    });
    const auth = await (await context.request.post(`${base}/api/auth/demo`)).json();
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('[data-action="emoji"]').click();
    await page.locator('[data-media-tab="hots"]').click();
    assert.equal(await page.locator('[data-media-results] [data-emoji-value]').count(), 60);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-media-results] img')].every(image => image.complete && image.naturalWidth));
    await page.screenshot({path: resolve(output, `${name}-emoji.png`)});
    await page.locator('[data-emoji-value=":hots_murky_happy:"]').click();
    assert.equal(await page.locator('[data-message-input]').inputValue(), ':hots_murky_happy:');
    assert.equal(await page.locator('[data-hots-composer-preview] img').count(), 1);
    await page.locator('[data-media-tab="sticker"]').click();
    assert.equal(await page.locator('[data-hero-sticker]').count(), 6);
    assert.equal(await page.locator('[data-giphy-attribution]').isVisible(), false);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-hero-sticker] img')].every(image => image.complete && image.naturalWidth));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    assert.equal(overflow, false, name);
    assert.equal(await page.locator('[data-media-tab]').evaluateAll(tabs => tabs.some(tab => tab.scrollWidth > tab.clientWidth + 1)), false, 'Tab labels must fit');
    await page.screenshot({path: resolve(output, `${name}-stickers.png`)});
    await page.locator('[data-hero-sticker="arthas"]').click();
    const sticker = page.locator('.message-row [data-media-url$="#arthas"]').last();
    await sticker.waitFor();
    await page.waitForFunction(() => !document.querySelector('.message-row.is-pending'));
    assert.equal(await page.locator('[data-message-input]').inputValue(), ':hots_murky_happy:', 'Sending a sticker preserves the text draft');
    await sticker.click();
    await page.waitForFunction(() => document.querySelector('[data-media-viewer-image]')?.naturalWidth > 0);
    assert.equal(await page.locator('[data-viewer-favorite]').isVisible(), false, 'Bundled stickers must not be sent to GIPHY favorites');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-viewer-download]').click()]);
    assert.match(download.suggestedFilename(), /\.png$/);
    const png = readFileSync(await download.path());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 512); assert.equal(png.readUInt32BE(20), 512);
    assert.ok(png.length <= 2 * 1024 * 1024);
    assert.equal(png.subarray(-8).toString('hex'), '49454e44ae426082');
    await page.keyboard.press('Escape');
    await page.locator('[data-media-viewer]').waitFor({state: 'hidden'});
    await page.locator('[data-action="send"]').click();
    await page.waitForFunction(() => document.querySelector('.message-row.is-single-emoji .hots-emoji'));
    await page.waitForFunction(() => !document.querySelector('[data-hots-composer-preview]'));
    await page.screenshot({path: resolve(output, `${name}-messages.png`)});
    await page.reload();
    if (name !== 'desktop') await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row .hots-emoji').last().waitFor();
    assert.ok(await page.locator('.message-row [data-media-url$="#arthas"]').count());
    await page.locator('[data-action="emoji"]').click();
    await page.locator('[data-media-tab="emoji"]').click();
    assert.ok(await page.locator('[data-emoji-section="faces"] .emoji-option').count() > 20);
    await page.locator('[data-media-tab="hots"]').click();
    await page.locator('[data-media-search]').fill('Абатур');
    await page.waitForFunction(() => document.querySelectorAll('[data-media-results] [data-emoji-value]').length === 10);
    await page.locator('[data-media-tab="sticker"]').click();
    await page.locator('[data-sticker-source="giphy"]').click();
    assert.equal(await page.locator('[data-giphy-attribution]').isVisible(), true);
    await page.locator('[data-sticker-source="heroes"]').click();
    assert.equal(await page.locator('[data-hero-sticker]').count(), 6);
    const shared = await (await context.request.get(`${base}/api/chats/1/shared?kind=stickers`)).json();
    assert.ok(shared.messages.some(message => message.media?.provider_id === 'hots-arthas'));
    report.scenarios.push({name, emoji: 60, stickers: 6, sendsPersisted: true, draftPreserved: true, viewerEscape: true, overflow});
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify({passed: true, output, scenarios: report.scenarios.length}));
} catch (error) {
  report.failure = error.stack; process.exitCode = 1; console.error(error);
  if (page) await page.screenshot({path: resolve(output, 'failure.png')}).catch(() => {});
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); server.kill();
}
