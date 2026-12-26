// Cold-start regression against generated localhost accounts only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';
const root = process.cwd(), output = resolve(root, 'output/ui-audit', `cached-startup-${Date.now()}`);
mkdirSync(output, { recursive: true });
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output,'uploads'), TAKT_BACKUP_FOLDER: resolve(output,'backups'),
  TAKT_DEMO_MODE:'1', TAKT_PRODUCTION:'0', TAKT_COOKIE_SECURE:'0', TAKT_FEEDS_ENABLED:'0',
  TAKT_HOST:'127.0.0.1', PORT:String(port), TAKT_SECRET_KEY:'isolated-cached-startup-audit',
  TAKT_FCM_SERVICE_ACCOUNT_B64:'', TAKT_VAPID_PRIVATE_KEY:'', TAKT_ALERT_WEBHOOK_URL:'' };
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], { cwd: root, env, stdio:['pipe',log,log], windowsHide:true });
closeSync(log);
const report = { scenarios: [], errors: [] };
let browser, page;
try {
  for (let i=0;i<100;i++) {
    assert.equal(server.exitCode, null);
    try { if ((await fetch(base+'/api/version')).ok) break; } catch {}
    await new Promise(done => setTimeout(done,100));
  }
  browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
  const peer = await browser.newContext();
  const login = await peer.request.post(base+'/api/auth/login', { data: { username: 'anton', password: 'demo12345' } });
  assert.equal(login.status(), 200);
  const { csrf_token } = await login.json();
  const avatar = await peer.request.put(base+'/api/profile/avatar', {
    headers: { 'X-CSRF-Token': csrf_token },
    multipart: { file: { name: 'avatar.gif', mimeType: 'image/gif', buffer: readFileSync(resolve(root, 'tests/fixtures/avatar-animated.gif')) } },
  });
  assert.equal(avatar.status(), 200, await avatar.text());
  await peer.close();
  for (const [name,width,height] of [['mobile',390,844],['compact',320,740],['desktop',1280,900]]) {
    const context = await browser.newContext({ viewport:{width,height}, isMobile:width<821, hasTouch:width<821, serviceWorkers:'block' });
    assert.equal((await context.request.post(base+'/api/auth/demo')).status(), 200);
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    // Let the first shared load and both fast retries fail. Neither page
    // focus nor an online event will change when the portrait returns.
    let unavailable = true, attempts = 0;
    const portrait = /\/api\/users\/2\/avatar(?:\?|$)/;
    await page.route(portrait, route => {
      attempts++;
      return unavailable ? route.fulfill({ status:503, body:'Temporary error' }) : route.continue();
    });
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row[data-message-id]').first().waitFor();
    const authorSelector = '.message-area .is-direct .message-author-avatar[data-avatar-expected-user-id="2"]';
    const checkMessagePortrait = async () => {
      await page.locator('.is-direct.incoming .message-bubble').first().waitFor({timeout:3000});
      assert.equal(await page.locator('.is-direct .message-author').count(),0);
      if (name==='desktop') await page.locator(authorSelector).last().waitFor({state:'visible',timeout:3000});
      else {
        await page.locator('.chat-header .chat-profile-trigger[data-action="open-peer-profile"]').waitFor({timeout:3000});
        assert.equal(await page.locator('.message-area .message-author-avatar:visible').count(),0);
      }
    };
    await checkMessagePortrait();
    const portraits = page.locator('.chat-header [data-avatar-expected-user-id="2"]');
    const author = portraits.last();
    await author.scrollIntoViewIfNeeded();
    const original = await author.elementHandle();
    await page.waitForFunction(node => node.dataset.avatarState === 'error', original, {timeout:8000});
    unavailable = false;
    await author.locator('img').waitFor({state:'attached',timeout:6500});
    assert.ok(await original.evaluate(node => node.isConnected && node.querySelector('img')?.naturalWidth > 0),
      'Avatar must recover in the original chat header');
    await page.locator('.chat-header [data-avatar-state="visible"] img').waitFor({timeout:5000});
    await portraits.first().scrollIntoViewIfNeeded();
    await portraits.first().locator('img').waitFor({state:'visible', timeout:5000});
    await page.unroute(portrait);
    await page.screenshot({path:resolve(output,name+'-recovered.png')});
    const composer = page.locator('[data-message-input]');
    const input = await composer.count() ? composer : page.locator('.composer [data-message-input]');
    const draft = `Saved local draft ${name}`;
    // The debounce only starts persistence. Wait for this authenticated
    // write to finish before measuring requests made during the reload.
    const [saved] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/chats/1/draft'
        && response.request().method() === 'PUT' && response.request().postDataJSON()?.body === draft,
        {timeout:8000}),
      input.fill(draft),
    ]);
    assert.ok(saved.ok(), 'Initial draft must be acknowledged before reload');
    await page.waitForFunction(() => localStorage.getItem('takt.startup.account.v1') !== null);
    let releaseSession;
    const sessionGate = new Promise(done => { releaseSession = done; });
    let waiting = true;
    let avatarRequests = 0;
    const premature = [];
    // A reload can deliver the outgoing authenticated document's final requests
    // after interception starts. Tag them only in that document. The next
    // document gets a fresh window and must still issue zero private requests.
    const outgoingPresenceId = await page.evaluate(() => {
      const send = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (typeof input !== 'string' || !input.startsWith('/api/')) return send(input, init);
        const headers = new Headers(init?.headers);
        headers.set('X-Audit-Outgoing', init?.keepalive ? 'keepalive' : 'fetch');
        return send(input, {...init, headers});
      };
      return sessionStorage.getItem('takt.presence.id');
    });
    const outgoing = [];
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      const request = route.request();
      const origin = request.headers()['x-audit-outgoing'];
      if (waiting && origin) {
        outgoing.push({path:url.pathname, method:request.method(), body:request.postData(), origin});
      } else if (waiting && url.pathname === '/api/session') { await sessionGate; }
      else if (waiting && url.pathname === '/api/users/2/avatar' && ++avatarRequests > 1) { await sessionGate; }
      else if (waiting && (url.pathname.includes('/messages') || route.request().method() !== 'GET')) premature.push(url.pathname);
      await route.continue().catch(() => {});
    });
    const started = Date.now();
    await page.reload({ waitUntil:'domcontentloaded' });
    await page.locator('.view-card[data-chat-id="1"]').waitFor({ timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#messenger-app')?.classList.contains('is-booting') === false);
    await page.locator('.view-card[data-chat-id="1"] > [data-avatar-state="visible"] img').waitFor({ timeout: 5000 });
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row[data-message-id]').first().waitFor({ timeout:5000 });
    await page.locator('.chat-header [data-avatar-state="visible"] img').waitFor({ timeout: 3000 });
    await checkMessagePortrait();
    if (name==='desktop') await page.locator(authorSelector+' img').last().waitFor({state:'visible',timeout:3000});
    assert.equal(avatarRequests, 1, 'The ready contact avatar should be shared with the header without a download per message');
    await page.waitForFunction(value => document.querySelector('.composer [data-message-input]')?.value === value, draft);
    const cachedMs = Date.now()-started;
    assert.equal(waiting, true);
    assert.deepEqual(premature, [], 'Cached identity must not issue private requests before session verification');
    await page.waitForTimeout(450); // finish the existing panel entrance transition
    await page.screenshot({ path:resolve(output,name+'-cached.png') });
    // An offline send is durable, and may only leave after account validation.
    const queued = `Queued offline ${name} ${Date.now()}`;
    await page.locator('.composer [data-message-input]').fill(queued);
    await page.locator('.composer [data-action="send"]').click();
    await page.locator('.message-row:visible').getByText(queued, { exact: true }).waitFor();
    assert.deepEqual(premature, []);
    for (const {path, method, body, origin} of outgoing) {
      if (method === 'GET') continue;
      assert.equal(origin, 'keepalive');
      assert.equal(method, 'POST');
      if (path === '/api/chats/1/typing') assert.deepEqual(JSON.parse(body), {typing:false});
      else {
        assert.equal(path, '/api/presence');
        assert.deepEqual(JSON.parse(body), {active:false, presence_id:outgoingPresenceId});
      }
    }
    waiting = false; releaseSession();
    await page.waitForFunction(text => [...document.querySelectorAll('.message-row[data-message-id]')].some(row => Number(row.dataset.messageId)>0 && row.textContent.includes(text)), queued, { timeout:15000 });
    // A rejected session must clear the activation marker and hide cached chats.
    await page.unroute('**/api/**');
    await page.route('**/api/session', route => route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({ authenticated:false, session_revoked:true, hosted_auth:false }) }));
    await page.reload({ waitUntil:'domcontentloaded' });
    await page.locator('[data-auth-dialog][open]').waitFor({ timeout:5000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('takt.startup.account.v1')), null);
    report.scenarios.push({ name, cachedMs, outgoingRequests:outgoing.map(item => item.path), cachedHistory:true, sharedContactAvatar:true, portraitRecoveryRequests:attempts, localDraft:true, queuedBeforeVerification:true, deliveredAfterVerification:true, revokedSessionLocksCache:true });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = String(error.stack || error);
  await page?.screenshot({ path:resolve(output,'failure.png') }).catch(() => {});
  throw error;
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close(); server.stdin.end();
  await new Promise(done => server.exitCode !== null ? done() : server.once('exit',done));
  console.log(resolve(output,'report.json'));
}
