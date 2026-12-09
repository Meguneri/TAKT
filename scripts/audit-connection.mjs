// Local visual regression for the real Takt mark and the in-flow connection line.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser, resolveAuditPython } from './audit-python.mjs';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', `connection-${Date.now()}`);
mkdirSync(output, { recursive: true });
const socket = createServer();
await new Promise((done) => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise((done) => socket.close(done));
const base = `http://127.0.0.1:${port}/`;
const python = resolveAuditPython(root);
const executablePath = resolveAuditBrowser();
assert.ok(executablePath, 'Set TAKT_BROWSER to an available Chromium browser.');
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0' };
const seed = spawnSync(python, ['scripts/seed-performance.py'], { cwd: root, env, encoding: 'utf8', windowsHide: true });
assert.equal(seed.status, 0, seed.stderr);
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, ['scripts/run-audit-server.py'], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const source = readFileSync(resolve(root, 'static/js/messenger-shell.js'), 'utf8');
const injected = source.replace('  const { requestJson, requestPasswordChange,',
  '  window.__connectionAudit = (state) => renderConnectionState(state);\n  const { requestJson, requestPasswordChange,');
assert.notEqual(source, injected);
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}api/version`)).ok) { ready = true; break; } } catch {}
    assert.equal(server.exitCode, null, 'Audit server exited during startup.');
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(ready, 'Audit server did not become ready.');
  browser = await chromium.launch({ executablePath, headless: true });
  for (const [platform, width, height] of [['windows', 1280, 800], ['android', 390, 844]]) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 821,
      hasTouch: width < 821, serviceWorkers: 'block' });
    await context.request.post(`${base}api/auth/demo`);
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(`${platform}: ${error.stack || error.message}`));
    await page.route('**/static/js/messenger-shell.js?*', (route) => route.fulfill({
      contentType: 'application/javascript', body: injected,
    }));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.waitForTimeout(450);
    await context.setOffline(true);
    const state = await page.evaluate((target) => {
      document.documentElement.dataset.appShell = 'native';
      document.documentElement.dataset.nativePlatform = target;
      window.__connectionAudit('offline');
      // Measure the forced offline state in the same task. A successful
      // response already in flight before setOffline can finish afterward.
      const notice = document.querySelector('.chat-panel > [data-connection-notice]');
      const header = document.querySelector('.chat-header');
      const line = notice.getBoundingClientRect(), top = header.getBoundingClientRect();
      const mark = document.querySelector(document.documentElement.dataset.nativePlatform === 'android' ? '.mobile-list-brand .takt-brand' : '.brand-icon');
      return { visible: !notice.hidden && getComputedStyle(notice).display !== 'none',
        width: line.width, headerWidth: top.width, top: line.top, headerBottom: top.bottom,
        position: getComputedStyle(notice).position, radius: getComputedStyle(notice).borderRadius,
        animation: mark.getAnimations().some(animation => animation.effect.getKeyframes().some(frame => frame.rotate)),
        duplicateMark: Boolean(notice.querySelector('.takt-brand')),
        status: notice.querySelector('[data-connection-copy]')?.textContent,
      };
    }, platform);
    assert.ok(state.visible, `${platform}: connection line hidden`);
    assert.ok(Math.abs(state.width - state.headerWidth) <= 2, `${platform}: line does not span its panel`);
    assert.ok(Math.abs(state.top - state.headerBottom) <= 2, `${platform}: line is not below the header`);
    assert.equal(state.position, 'relative');
    assert.equal(state.radius, '0px');
    assert.equal(state.animation, true, `${platform}: the primary mark rotates`);
    assert.equal(state.duplicateMark, false, `${platform}: the status line has no duplicate logo`);
    assert.equal(state.status, 'Нет интернета');
    await page.screenshot({ path: resolve(output, `${platform}.png`) });
    await context.setOffline(false);
    await page.waitForFunction(() => !document.querySelector('#messenger-app').classList.contains('is-connection-lost'), null, {timeout: 5000});
    await page.waitForFunction(() => [...document.querySelectorAll('[data-connection-notice]')].every(notice => notice.hidden), null, {timeout: 3000});
    await context.close();
  }
  process.stdout.write(`${output}\n`);
} finally {
  await browser?.close();
  server.stdin.end();
  await new Promise((done) => server.exitCode !== null ? done() : server.once('exit', done));
}
