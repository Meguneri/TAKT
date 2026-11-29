// Cross-device delivery and long overnight catch-up against isolated localhost data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAuditPython } from './audit-python.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root, 'output/ui-audit', `sync-${new Date().toISOString().replaceAll(':', '-')}`));
mkdirSync(output, { recursive: true });
const python = resolveAuditPython(root);
const playwright = process.env.TAKT_PLAYWRIGHT_PATH
  ? createRequire(resolve(process.env.TAKT_PLAYWRIGHT_PATH))('playwright')
  : await import('playwright').catch(() => import('playwright-core'));
const executablePath = process.env.TAKT_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set TAKT_BROWSER to an available Chromium browser.');
const port = await new Promise(done => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => { const chosen = socket.address().port; socket.close(() => done(chosen)); });
});
const base = `http://127.0.0.1:${port}/`;
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_HOST: '127.0.0.1', PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0' };
assert.equal(existsSync(env.TAKT_DATABASE), false, 'Use a fresh fixture directory.');
const seed = (count, prefix) => {
  const result = spawnSync(python, [resolve(root, 'scripts/seed-sync-backlog.py'), '--count', String(count), '--prefix', prefix],
    { cwd: root, env, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
};
seed(100, 'Before sleeping');
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, [resolve(root, 'scripts/run-audit-server.py')], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const report = { at: new Date().toISOString(), scenarios: [], errors: [] };
const delay = ms => new Promise(done => setTimeout(done, ms));
let browser;
let lastPage;

async function waitForObservedEvent(events, predicate, started, label) {
  // DOM updates and the asynchronous response.json() observer finish independently.
  // Both must complete within the original delivery budget, regardless of ordering.
  while (!events.some(predicate) && Date.now() - started < 1500) await delay(10);
  assert.ok(events.some(predicate), label);
  assert.ok(Date.now() - started < 1500, `${label}: realtime observation exceeded 1500 ms`);
}

async function holdRequests(page, pattern) {
  let release;
  const held = new Promise(done => { release = done; });
  const handler = async route => { await held; await route.continue().catch(() => {}); };
  await page.route(pattern, handler);
  return async () => { release(); await page.unroute(pattern, handler).catch(() => {}); };
}

async function receiver(layout, holdEvents = false) {
  const { name, width, height, cpu } = layout;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: name === 'mobile',
    hasTouch: name === 'mobile', serviceWorkers: 'block' });
  assert.equal((await context.request.post(base + 'api/auth/demo')).status(), 200);
  await context.addInitScript(() => {
    localStorage.setItem('takt.theme', 'dark');
    window.auditHidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.auditHidden });
  });
  const page = await context.newPage(); lastPage = page;
  page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const releaseEvents = holdEvents ? await holdRequests(page, '**/api/events?*') : async () => {};
  const pages = [], events = [];
  page.on('response', async response => {
    const url = new URL(response.url());
    if (response.status() !== 200) return;
    try {
      // A read confirmation also uses this endpoint but is not a history page.
      if (url.pathname === '/api/chats/1/messages' && url.searchParams.get('limit') !== '1') {
        pages.push({ url: url.pathname + url.search, payload: await response.json() });
      }
      if (url.pathname === '/api/events') events.push(...(await response.json()).events);
    } catch { /* Aborted requests are expected at lifecycle boundaries. */ }
  });
  await page.goto(base, { waitUntil: 'load' });
  const history = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chats/1/messages'
    && new URL(response.url()).searchParams.has('read'));
  await page.locator('.view-card[data-chat-id="1"]').click();
  assert.equal((await history).status(), 200);
  await page.waitForFunction(() => document.querySelector('.message-area')?.getAttribute('aria-busy') !== 'true');
  await page.locator('.message-row').first().waitFor();
  await delay(150);
  return { context, page, pages, events, releaseEvents };
}

async function liveOwnSession(layout) {
  const h = await receiver(layout), sender = await browser.newContext({ serviceWorkers: 'block' });
  const login = await sender.request.post(base + 'api/auth/demo');
  assert.equal(login.status(), 200);
  const session = await login.json();
  const ownUser = await sender.request.get(base + 'api/state');
  assert.equal((await ownUser.json()).current_user.id, 1);
  const releaseState = await holdRequests(h.page, '**/api/state');
  const result = { name: `${layout.name}-same-account`, viewport: [layout.width, layout.height], cpu: layout.cpu };
  report.scenarios.push(result);
  try {
    const body = `Same account on another device ${layout.name} ${Date.now()}`;
    const started = Date.now();
    const sent = await sender.request.post(base + 'api/chats/1/messages', {
      headers: { 'X-CSRF-Token': session.csrf_token }, data: { body, client_id: `sync-live-${layout.name}-${Date.now()}` },
    });
    assert.equal(sent.status(), 201);
    const message = (await sent.json()).message;
    await h.page.waitForFunction(({ id, body }) => document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent === body,
      { id: message.id, body }, { timeout: 1500 });
    result.messageMs = Date.now() - started;
    assert.ok(result.messageMs < 1500, `${result.name}: own-message delivery took ${result.messageMs} ms`);
    await waitForObservedEvent(h.events, event => event.kind === 'message' && event.payload.message_id === message.id && event.payload.sender_id === 1, started,
      'Own-message delivery must have a real realtime event while state/poll is held');
    const editedBody = body + ' — edited from the other device';
    const editedAt = Date.now();
    const edited = await sender.request.patch(base + `api/messages/${message.id}`, {
      headers: { 'X-CSRF-Token': session.csrf_token }, data: { body: editedBody },
    });
    assert.equal(edited.status(), 200);
    await h.page.waitForFunction(({ id, body }) => document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent === body,
      { id: message.id, body: editedBody }, { timeout: 1500 });
    result.editMs = Date.now() - editedAt;
    assert.ok(result.editMs < 1500, `${result.name}: same-ID edit synchronization took ${result.editMs} ms`);
    await waitForObservedEvent(h.events, event => event.kind === 'chat' && event.payload.action === 'message-edited' && event.payload.message_id === message.id, editedAt,
      'Same-ID edit must have a real realtime event while state/poll is held');
    result.messageId = message.id;
    result.stateHeld = true;
    await h.page.screenshot({ path: resolve(output, `${result.name}.png`) });
  } finally {
    await releaseState(); await sender.close(); await h.context.close();
  }
}

async function overnight(layout, count) {
  const h = await receiver(layout, true);
  const result = { name: `${layout.name}-overnight-${count}`, backlog: count, viewport: [layout.width, layout.height], cpu: layout.cpu };
  report.scenarios.push(result);
  const draft = `Keep this local draft ${result.name}`;
  await h.page.locator('[data-message-input]').fill(draft);
  await h.page.evaluate(() => { window.auditHidden = true; document.dispatchEvent(new Event('visibilitychange')); });
  const releaseState = await holdRequests(h.page, '**/api/state');
  const fixture = seed(count, result.name);
  const priorPageCount = h.pages.length;
  try {
    const started = Date.now();
    await h.page.evaluate(() => {
      window.auditHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await h.page.waitForFunction(({ id, body }) => document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent === body,
      { id: fixture.lastMessageId, body: fixture.latestBody }, { timeout: 3000 });
    result.latestVisibleMs = Date.now() - started;
    assert.ok(result.latestVisibleMs < 3000, `${result.name}: latest message took ${result.latestVisibleMs} ms`);
    assert.equal(await h.page.locator('[data-message-input]').evaluate(node=>node.value), draft);
    const resumedPages = h.pages.slice(priorPageCount);
    assert.ok(resumedPages.length > 0 && resumedPages.length <= 2, `${result.name}: unbounded catch-up ${resumedPages.length} history requests`);
    const latest = resumedPages.at(-1).payload;
    assert.equal(latest.messages.at(-1).id, fixture.lastMessageId);
    assert.ok(latest.messages.length <= 80, 'The first paint must use a bounded latest page');
    assert.equal(h.events.length, 0, 'The resume path must work independently of withheld event replay');
    result.historyRequests = resumedPages.map(item => item.url);
    result.stateHeld = true;
    result.eventsHeld = true;
    result.draftPreserved = true;
    await h.page.screenshot({ path: resolve(output, `${result.name}-latest.png`) });

    const cursor = latest.next_before;
    assert.equal(cursor, latest.messages[0].id);
    let olderRequested = false;
    h.page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/chats/1/messages' && url.searchParams.get('before') === String(cursor)) olderRequested = true;
    });
    const olderResponse = h.page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/chats/1/messages' && url.searchParams.get('before') === String(cursor);
    }, { timeout: 5000 });
    await h.page.locator('.message-area').hover();
    for (let attempt = 0; attempt < 12; attempt++) {
      await h.page.mouse.wheel(0, -10000);
      await delay(150);
      if (olderRequested) break;
      const atCursor = await h.page.evaluate(cursor => {
        const area = document.querySelector('.message-area');
        return area.scrollTop < 2 && Number(area.querySelector('.message-row')?.dataset.messageId) === cursor;
      }, cursor);
      if (atCursor) { await h.page.locator('[data-action="load-earlier-messages"]').click(); break; }
    }
    const older = await olderResponse;
    assert.equal(older.status(), 200);
    const olderPage = await older.json();
    assert.equal(olderPage.messages.at(-1).id, cursor - 1, 'Older history must join the latest page without skipping overnight messages');
    const previous = olderPage.messages.at(-1);
    await h.page.waitForFunction(({ id, body }) => document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent === body,
      { id: previous.id, body: previous.body }, { timeout: 3000 });
    result.previousPageCursor = cursor;
    result.previousMessageVisible = previous.id;
    assert.equal(await h.page.locator('[data-message-input]').evaluate(node=>node.value), draft);
    await h.page.screenshot({ path: resolve(output, `${result.name}-older.png`) });
  } catch (error) {
    result.failureUi = await h.page.evaluate(() => ({
      earlier: [...document.querySelectorAll('.earlier-messages')].map(node => ({ disabled: node.disabled, text: node.textContent, hidden: node.hidden })),
      rows: [...document.querySelectorAll('.message-row')].map(node => Number(node.dataset.messageId)),
      scroll: document.querySelector('.message-area')?.scrollTop,
    }));
    await h.page.screenshot({ path: resolve(output, `${result.name}-failure.png`) });
    throw error;
  } finally {
    await releaseState(); await h.releaseEvents(); await h.context.close();
  }
}

async function interruptedNetwork(layout) {
  const h = await receiver(layout, true);
  const releaseState = await holdRequests(h.page, '**/api/state');
  let releaseHistory, firstRequested, requests = 0;
  const first = new Promise(done => { firstRequested = done; });
  const held = new Promise(done => { releaseHistory = done; });
  await h.page.route('**/api/chats/1/messages?*', async route => {
    if (++requests === 1) { firstRequested(); await held; }
    await route.continue().catch(() => {});
  });
  const fixture = seed(10, `${layout.name}-network`);
  const draft = `Network interruption draft ${layout.name}`;
  await h.page.locator('[data-message-input]').fill(draft);
  const result = { name: `${layout.name}-interrupted-network` };
  report.scenarios.push(result);
  try {
    await h.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await Promise.race([first, delay(3000).then(() => { throw new Error('Foreground history did not start'); })]);
    const started = Date.now();
    await h.page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
    });
    await h.page.waitForFunction(({ id, body }) => document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent === body,
      { id: fixture.lastMessageId, body: fixture.latestBody }, { timeout: 3000 });
    result.latestVisibleMs = Date.now() - started;
    assert.equal(await h.page.locator('[data-message-input]').evaluate(node=>node.value), draft);
    assert.ok(requests >= 2 && requests <= 3, `Network recovery must replace the stalled request without a request storm: ${requests}`);
    result.historyRequests = requests;
    result.oldRequestHeld = true;
    result.draftPreserved = true;
  } finally {
    releaseHistory(); await releaseState(); await h.releaseEvents(); await h.context.close();
  }
}

async function coldSlowCache(layout) {
  const h = await receiver(layout, true);
  const draft = `Draft before cold reload ${layout.name}`;
  await h.page.locator('[data-message-input]').fill(draft);
  await h.page.addInitScript(() => {
    const getAll = IDBIndex.prototype.getAll;
    window.auditHeldCache = [];
    window.auditReleaseCache = () => window.auditHeldCache.splice(0).forEach(callback => callback());
    IDBIndex.prototype.getAll = function (...args) {
      const request = getAll.apply(this, args);
      if (this.objectStore.transaction.db.name !== 'takt-conversations') return request;
      const addListener = request.addEventListener.bind(request);
      request.addEventListener = (type, callback, options) => addListener(type, type === 'success'
        ? event => window.auditHeldCache.push(() => callback.call(request, event)) : callback, options);
      return request;
    };
  });
  const fixture = seed(1000, `${layout.name}-cold-cache`);
  const result = { name: `${layout.name}-cold-slow-cache`, backlog: 1000 };
  report.scenarios.push(result);
  try {
    const started = Date.now();
    await h.page.reload({ waitUntil: 'load' });
    await h.page.waitForFunction(() => !document.querySelector('.messenger-app')?.classList.contains('is-booting'), null, { timeout: 3000 });
    await h.page.locator('.view-card[data-chat-id="1"]').click({ timeout: 3000 });
    await h.page.waitForFunction(({ id, body }) => document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent === body,
      { id: fixture.lastMessageId, body: fixture.latestBody }, { timeout: 3000 });
    result.latestVisibleMs = Date.now() - started;
    assert.equal(await h.page.locator('[data-message-input]').evaluate(node=>node.value), draft);
    const held = await h.page.evaluate(() => window.auditHeldCache.length);
    assert.ok(held >= 2, `Archive and media reads must both still be withheld: ${held}`);
    result.archiveAndMediaReadsHeld = held;
    result.draftPreserved = true;
    await h.page.evaluate(() => window.auditReleaseCache());
    await delay(150);
    assert.equal(await h.page.locator(`.message-row[data-message-id="${fixture.lastMessageId}"] .message-body`).textContent(), fixture.latestBody);
    await h.page.screenshot({ path: resolve(output, `${result.name}.png`) });
  } finally {
    await h.releaseEvents(); await h.context.close();
  }
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(base + 'api/version')).ok) { ready = true; break; } } catch {}
    assert.equal(server.exitCode, null, 'Fixture server exited.');
    await delay(100);
  }
  assert.equal(ready, true, 'Fixture server did not start.');
  browser = await playwright.chromium.launch({ executablePath, headless: true });
  report.browser = browser.version();
  for (const layout of [{ name: 'mobile', width: 390, height: 844, cpu: 4 }, { name: 'desktop', width: 1440, height: 900, cpu: 1 }]) {
    await liveOwnSession(layout);
    for (const count of [1000, 2500]) await overnight(layout, count);
    await interruptedNetwork(layout);
    await coldSlowCache(layout);
  }
  assert.deepEqual(report.errors, []);
  assert.doesNotMatch(readFileSync(resolve(output, 'server.log'), 'utf8'), /"event":"server_error"|Traceback/);
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
  await lastPage?.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
} finally {
  await browser?.close();
  server.stdin.end();
  await new Promise(done => server.exitCode !== null ? done() : server.once('exit', done));
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(resolve(output, 'report.json'));
  if (report.error) console.error(report.error);
}
