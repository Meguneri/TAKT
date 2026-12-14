// Real-browser checks for quiet motion and connection recovery, on isolated data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAuditPython } from './audit-python.mjs';
import { settleAuditLayout } from './audit-layout-settled.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root, 'output/ui-audit', `motion-${new Date().toISOString().replaceAll(':', '-')}`));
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
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, [resolve(root, 'scripts/run-audit-server.py')], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const report = { scenarios: [], errors: [] };
let browser;
let page;
const delay = ms => new Promise(done => setTimeout(done, ms));
const geometry = () => page.evaluate(() => Object.fromEntries(['.chat-header', '.message-area', '.composer'].map(selector => {
  const rect = document.querySelector(selector).getBoundingClientRect();
  return [selector, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }];
})));
const geometryDelta = (before, after) => Math.max(...Object.keys(before).flatMap(selector =>
  ['x', 'y', 'width', 'height'].map(key => Math.abs(before[selector][key] - after[selector][key]))));
const checkNotice = () => page.locator('[data-connection-notice]:visible').evaluate(notice => {
  const rect = notice.getBoundingClientRect();
  const copy = notice.querySelector('[data-connection-copy]');
  const retry = notice.querySelector('button');
  const button = retry.getBoundingClientRect();
  const composer = document.querySelector('.composer').getBoundingClientRect();
  const panel = notice.parentElement.getBoundingClientRect();
  return { text: copy.textContent, compact: notice.classList.contains('is-compact'),
    inFlow: getComputedStyle(notice).position === 'relative' && Math.abs(rect.width - panel.width) <= 1,
    top: rect.top, bottom: rect.bottom,
    fits: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
    readable: copy.clientWidth >= copy.scrollWidth - 1 && copy.getBoundingClientRect().height > 0,
    retry: { width: button.width, height: button.height },
    overlapsComposer: rect.left < composer.right && rect.right > composer.left && rect.top < composer.bottom && rect.bottom > composer.top };
});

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
    await settleAuditLayout(code => page.evaluate(code));
    const baseline = await geometry();
    await context.setOffline(true);
    await page.locator('[data-connection-notice][data-state="offline"]:visible').waitFor();
    await settleAuditLayout(code => page.evaluate(code));
    const expanded = await checkNotice();
    assert.equal(expanded.fits && expanded.readable, true, JSON.stringify(expanded));
    assert.equal(expanded.inFlow, true, 'The connection status must stay a full-width line.');
    assert.equal(expanded.overlapsComposer, false);
    assert.ok(expanded.retry.width >= 44 && expanded.retry.height >= 44);
    const offlineGeometry = await geometry();
    assert.ok(Math.abs(baseline['.chat-header'].y - offlineGeometry['.chat-header'].y) <= 0.5, JSON.stringify({baseline, offlineGeometry}));
    assert.ok(Math.abs(baseline['.composer'].y - offlineGeometry['.composer'].y) <= 0.5);
    assert.ok(Math.abs(offlineGeometry['.message-area'].y - expanded.bottom) <= 1,
      'Messages must begin below the connection line.');
    await page.screenshot({ path: resolve(output, `${name}-offline.png`) });
    await page.waitForTimeout(5400);
    const compact = await checkNotice();
    assert.equal(!compact.compact && compact.readable && compact.fits && compact.inFlow, true, JSON.stringify(compact));
    assert.ok(geometryDelta(offlineGeometry, await geometry()) <= 0.5,
      'The connection line must not shrink or move messages during a long outage.');
    await page.screenshot({ path: resolve(output, `${name}-compact.png`) });
    await page.locator('[data-connection-notice]:visible [data-connection-copy]').evaluate(copy => { copy.style.fontSize = '24px'; });
    const largeText = await checkNotice();
    assert.equal(largeText.fits && largeText.readable, true, 'Large connection status text is clipped.');
    await page.locator('[data-connection-notice]:visible [data-connection-copy]').evaluate(copy => copy.style.removeProperty('font-size'));
    for (const [theme, variant] of [['light', ''], ['dark', ''], ['dark', 'graphite'], ['dark', 'cosmos']]) {
      await page.evaluate(({ theme, variant }) => { document.documentElement.dataset.theme = theme; document.documentElement.dataset.themeVariant = variant; }, { theme, variant });
      await page.waitForTimeout(350);
      assert.equal((await checkNotice()).fits, true);
      await page.screenshot({ path: resolve(output, `${name}-${variant || theme}.png`) });
    }
    const body = `Плавность: очередь ${name} ${Date.now()}`;
    // Inspect the actual start, even on a fast machine where the animation
    // might finish before Playwright gets the next turn.
    await page.evaluate(body => {
      const animate = Element.prototype.animate;
      window.sendMotions = [];
      Element.prototype.animate = function (frames, options) {
        if (this.matches('.message-row.outgoing') && this.dataset.messageBody === body) {
          window.sendMotions.push({ pending: this.classList.contains('is-pending'), duration: options.duration });
        }
        return animate.call(this, frames, options);
      };
    }, body);
    await page.locator('[data-message-input]').fill(body);
    await page.locator('[data-action="send"]').click();
    await page.waitForFunction(body => [...document.querySelectorAll('.message-row')].some(row => row.textContent.includes(body)), body);
    await context.setOffline(false);
    await page.waitForFunction(() => !document.querySelector('#messenger-app').classList.contains('is-connection-lost'), null, {timeout: 6000});
    await page.screenshot({ path: resolve(output, `${name}-recovered.png`) });
    await page.waitForFunction(body => [...document.querySelectorAll('.message-row')].some(row => row.textContent.includes(body) && /^\d+$/.test(row.dataset.messageId)), body, { timeout: 20000 });
    await page.locator('[data-connection-notice]:visible').waitFor({ state: 'hidden' });
    const delivered = await page.evaluate(async body => {
      const payload = await (await fetch('/api/chats/1/messages?peek=1')).json();
      return payload.messages.filter(message => message.body === body).length;
    }, body);
    assert.equal(delivered, 1, 'Queued message must arrive exactly once.');
    const sendMotions = await page.evaluate(() => window.sendMotions);
    assert.deepEqual(sendMotions, [{pending:true, duration:210}], 'Confirmation must not replay the send animation.');
    // Server failure while the device remains online gets a distinct status.
    // Block the API as well as its health check: a healthy history/event
    // response must correctly clear an obsolete failed health probe.
    await context.setOffline(true);
    await context.route('**/api/**', route => route.abort());
    await context.setOffline(false);
    await page.locator('[data-connection-notice][data-state="unavailable"]:visible').waitFor();
    assert.match((await checkNotice()).text, /Связь прервалась/);
    await page.waitForTimeout(350);
    await page.screenshot({ path: resolve(output, `${name}-server-unavailable.png`) });
    await context.unroute('**/api/**');
    await page.waitForFunction(() => !document.querySelector('#messenger-app').classList.contains('is-connection-lost'), null, {timeout: 6000});
    await page.locator('[data-connection-notice]:visible').waitFor({ state: 'hidden' });
    // Opening and closing a floating menu leaves the composer draft intact.
    await page.locator('[data-message-input]').fill('Черновик\nЕщё строка\nИ ещё строка');
    await page.locator('[data-action="attach"]').click();
    await page.locator('[data-attachment-popover]').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('[data-attachment-popover]').waitFor({ state: 'hidden' });
    assert.match(await page.locator('[data-message-input]').evaluate(node=>node.value), /Черновик/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await context.setOffline(true);
    await page.locator('[data-connection-notice][data-state="offline"]:visible').waitFor();
    const moving = await page.locator('[data-connection-notice]:visible').evaluate(notice => notice.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length);
    assert.equal(moving, 0, 'Reduced motion still animates the notice.');
    assert.equal((await checkNotice()).overlapsComposer, false, 'Notice overlaps the expanded composer.');
    if (mobile) {
      await page.locator('[data-action="mobile-back"]').click();
      await page.locator('.list-panel [data-connection-notice]:visible').waitFor();
      assert.equal(await page.locator('[data-connection-notice]:visible').count(), 1);
      await page.locator('.view-card[data-chat-id="1"]').click();
      assert.match(await page.locator('[data-message-input]').evaluate(node=>node.value), /Черновик/);
    }
    await page.locator('.mobile-settings-button[data-action="settings"]').evaluate(button => button.click());
    await page.locator('[data-settings-dialog] [data-action="language"]').click();
    await page.keyboard.press('Escape');
    assert.equal((await checkNotice()).text, 'You’re offline');
    report.scenarios.push({ name, viewport: [width, height], expanded, compact, queuedDelivered: delivered, sendMotions, reducedMotion: true, errors: 0 });
    await context.close();
  }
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
