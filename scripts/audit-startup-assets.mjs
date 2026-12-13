// Isolated first loads over HTTP/1.1. Timings are local comparisons, not device benchmarks.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';
import {auditLegacyLayout} from './audit-legacy-layout.mjs';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', 'startup-assets-' + Date.now());
mkdirSync(output, {recursive: true});
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = 'http://127.0.0.1:' + port;
const env = {...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output,'uploads'), TAKT_BACKUP_FOLDER: resolve(output,'backups'),
  TAKT_DEMO_MODE:'1', TAKT_PRODUCTION:'0', TAKT_COOKIE_SECURE:'0', TAKT_FEEDS_ENABLED:'0',
  TAKT_HOST:'127.0.0.1', PORT:String(port), TAKT_SECRET_KEY:'isolated-startup-audit',
  TAKT_FCM_SERVICE_ACCOUNT_B64:'', TAKT_FCM_SERVICE_ACCOUNT_JSON:'', TAKT_FCM_SERVICE_ACCOUNT_FILE:'',
  TAKT_VAPID_PRIVATE_KEY:'', TAKT_ALERT_WEBHOOK_URL:''};
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd:root, env, stdio:['pipe',log,log], windowsHide:true});
closeSync(log);
let browser;
const report = {samples:[], errors:[]};
try {
  for (let i=0; i<100; i++) {
    assert.equal(server.exitCode, null);
    try { if ((await fetch(base + '/api/version')).ok) break; } catch {}
    await new Promise(done => setTimeout(done,100));
  }
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless:true});
  report.browser = browser.version();
  for (const width of process.argv.includes('--legacy-only') ? [] : [360,1280]) {
    const phone = width === 360;
    for (let trial = 0; trial < 3; trial++) {
      const context = await browser.newContext({viewport:{width,height:phone ? 640 : 900}, hasTouch:phone, isMobile:phone});
      assert.equal((await context.request.post(base+'/api/auth/demo')).status(), 200);
      const page = await context.newPage();
      page.on('pageerror', e => report.errors.push(String(e)));
      const session = await context.newCDPSession(page);
      if (phone) {
        await session.send('Emulation.setCPUThrottlingRate',{rate:4});
        await session.send('Network.enable');
        await session.send('Network.emulateNetworkConditions',{offline:false,latency:70,downloadThroughput:1000000,uploadThroughput:500000});
      }
      await page.goto(base, {waitUntil:'domcontentloaded'});
      const card = page.locator('.view-card[data-chat-id="1"]');
      await card.waitFor();
      const sample = await page.evaluate(() => {
        const scripts = performance.getEntriesByType('resource').filter(entry => entry.initiatorType === 'script');
        return {ready: Math.round(performance.now()), dom: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd),
          scripts:scripts.length, bytes:scripts.reduce((sum,entry) => sum + entry.encodedBodySize, 0)};
      });
      const measurement = {width, ...sample};
      report.samples.push(measurement);
      assert.ok(sample.scripts <= 20, 'Too many initial script requests');
      await card.click();
      await page.locator('.message-row[data-message-id]').first().waitFor();
      assert.ok(await page.locator('[data-message-input]').isVisible());
      if (trial === 2) {
        await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
        await page.reload({waitUntil:'domcontentloaded'});
        await card.waitFor();
        const assets = await page.evaluate(() => [...document.querySelectorAll('script[src],link[rel="stylesheet"]')]
          .map(node => node.src || node.href).filter(url => url.includes('?v=')));
        await page.waitForFunction(async urls => {
          const cache = await caches.open('takt-static-v1');
          const present = new Set((await cache.keys()).map(item => item.url));
          return urls.every(url => present.has(url));
        }, assets, {timeout:10000});
        await context.setOffline(true);
        const hits = await page.evaluate(async urls => {
          const results = await Promise.all(urls.map(async url => {
            const response = await fetch(url, {cache:'no-store'});
            const size = (await response.arrayBuffer()).byteLength;
            return response.ok && size > 0 && size === Number(response.headers.get('x-takt-cache-bytes'));
          }));
          return results.filter(Boolean).length;
        }, assets);
        assert.equal(hits, assets.length);
        measurement.offlineScriptsAndStyles = hits;
      }
      await context.close();
    }
  }
  report.compatibility = [];
  for (const width of [320,390,1280]) {
    await auditLegacyLayout({browser, base, output, report, width});
  }
  assert.deepEqual(report.errors, []);
} finally {
  writeFileSync(resolve(output,'report.json'), JSON.stringify(report,null,2));
  console.log(output, report);
  await browser?.close();
  server.stdin.end();
}
