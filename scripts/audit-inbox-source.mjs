// Run from the repository root: node scripts/audit-inbox-source.mjs
// Two reminders in the same chat must still open their own source after a cold start.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser, resolveAuditPython } from './audit-python.mjs';

const python = resolveAuditPython(process.cwd());
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const base = `http://127.0.0.1:${port}`;
const fixture = mkdtempSync(join(tmpdir(), 'takt-inbox-source-'));
const env = {
  ...process.env, PYTHONIOENCODING: 'utf-8', TAKT_AUDIT_FIXTURE: fixture,
  TAKT_DATABASE: join(fixture, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER: join(fixture, 'uploads'),
  TAKT_BACKUP_FOLDER: join(fixture, 'backups'), TAKT_PRIVATE_DOWNLOAD_FOLDER: join(fixture, 'downloads'),
  TAKT_HOST: '127.0.0.1', PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0',
  TAKT_COOKIE_SECURE: '0', TAKT_SECRET_KEY: 'isolated-inbox-source-audit',
  TAKT_FEEDS_ENABLED: '0', TAKT_FEEDS_POLLING_ENABLED: '0', TAKT_ALERT_WEBHOOK_URL: '',
  TAKT_FCM_SERVICE_ACCOUNT_B64: '', TAKT_VAPID_PUBLIC_KEY: '', TAKT_VAPID_PRIVATE_KEY: '',
  TAKT_AI_SERVICE_URL: '', GIPHY_API_KEY: '',
};
const layouts = [{ width: 1280, height: 850 }, { width: 390, height: 844 }];
const errors = [];
let browser;

async function openSession(viewport) {
  const mobile = viewport.width < 821;
  const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, serviceWorkers: 'block' });
  context.setDefaultTimeout(12000);
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await context.routeWebSocket(url => url.host !== new URL(base).host, ws => ws.close());
  const auth = await context.request.post(base + '/api/auth/demo', { maxRedirects: 0 });
  assert.equal(auth.status(), 200);
  const headers = { 'X-CSRF-Token': (await auth.json()).csrf_token };
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const activate = locator => mobile ? locator.tap() : locator.click();
  return { context, headers, page, activate, mobile };
}

async function postpone(viewport) {
  const { context, headers, page, activate, mobile } = await openSession(viewport);
  const body = `Проверить макет ${viewport.width}`;
  const sent = await context.request.post(base + '/api/chats/1/messages', { headers, data: { body }, maxRedirects: 0 });
  assert.equal(sent.status(), 201);
  const { id } = (await sent.json()).message;
  await page.goto(base);
  await activate(page.locator('.view-card[data-chat-id="1"]'));
  const message = page.locator(`.message-row[data-message-id="${id}"] .message-body`);
  if (mobile) await message.tap();
  else await message.click({ button: 'right' });
  if (mobile) await activate(page.locator('[data-message-menu] [data-menu-more]'));
  await activate(page.locator('[data-message-menu] [data-action="menu-later"]'));
  const note = 'Проверить <бюджет> ' + viewport.width;
  await page.locator('[data-later-note]').fill(note);
  const time = page.locator('[data-later-minutes="30"] small');
  assert.match(await time.textContent(), /\d{1,2}:\d{2}/);
  const saved = page.waitForResponse(r => r.url() === `${base}/api/messages/${id}/later` && r.request().method() === 'POST');
  await activate(page.locator('[data-later-minutes="30"]'));
  const response = await saved;
  assert.ok(response.ok(), await response.text());
  const reminder = await response.json();
  assert.equal(reminder.status, 'later');
  await context.close();
  return { id, body, note, inboxId: reminder.id };
}

async function checkReturn(viewport, sources) {
  const { context, page, activate, mobile, headers } = await openSession(viewport);
  await page.goto(base);
  await page.locator('.view-card[data-chat-id="1"]').waitFor();
  await activate(page.locator('[data-view="inbox"]'));
  await activate(page.locator('[data-filter="later"]'));
  const cardFor = source => page.locator(`.inbox-card[data-inbox-id="${source.inboxId}"][data-status="later"]`);
  const focusResponses = [];
  const isFocus = response => {
    const url = new URL(response.url());
    return url.pathname === '/api/chats/1/messages' && url.searchParams.has('focus');
  };
  page.on('response', response => { if (isFocus(response)) focusResponses.push(response); });
  // The first source needs a remote history window. The second is in the same chat.
  for (const [index, source] of sources.entries()) {
    const card = cardFor(source);
    await card.waitFor();
    assert.equal(await card.getAttribute('data-inbox-message-id'), String(source.id));
    const row = page.locator(`.message-area .message-row[data-message-id="${source.id}"]`);
    if (!index) assert.equal(await row.count(), 0, 'Source must be outside the initial history window');
    const count = focusResponses.length;
    const details = card.locator('details.inbox-note');
    await details.waitFor();
    assert.equal(await details.locator('p').isVisible(), false);
    if (mobile) await activate(details.locator('summary'));
    else await details.locator('summary').press('Enter');
    await details.locator('p').waitFor();
    assert.equal(await details.locator('p').textContent(),source.note);
    await activate(details.locator('summary'));
    assert.equal(focusResponses.length,count,'Reading a private note must not navigate');
    if (!mobile && index) await card.press('Enter');
    else await activate(card.locator('.card-heading'));
    await row.and(page.locator('.is-reply-focus')).waitFor();
    assert.equal(await row.locator('.message-body').innerText(), source.body);
    const response = focusResponses[count];
    assert.ok(response?.ok(), 'Selecting a reminder must load the requested history window');
    assert.equal(new URL(response.url()).searchParams.get('focus'), String(source.id));
    const history = await response.json();
    assert.equal(history.focus_message_id, source.id);
    assert.ok(history.messages.some(message => message.id === source.id && message.body === source.body));
    const selected = await page.locator('.inbox-card[aria-current="true"], .inbox-card.is-active').evaluateAll(
      cards => cards.map(card => Number(card.dataset.inboxMessageId)));
    assert.deepEqual(selected, [source.id], 'Only the selected reminder in this chat should be active');
    assert.equal(await card.getAttribute('aria-current'), 'true');
    assert.ok(await card.evaluate(el => el.classList.contains('is-active')));
    console.log(JSON.stringify({ viewport, focus: history.focus_message_id, selected }));
    await row.and(page.locator('.is-reply-focus')).waitFor({ state: 'hidden' });
    // Recheck after the highlight expires to catch a delayed jump to the latest message.
    assert.ok(await row.evaluate(element => {
      const box = element.getBoundingClientRect();
      const area = element.closest('.message-area').getBoundingClientRect();
      return box.height > 0 && box.top >= Math.max(0, area.top) - 1
        && box.bottom <= Math.min(innerHeight, area.bottom) + 1
        && box.left >= 0 && box.right <= innerWidth + 1;
    }), `Source ${source.id} scrolled out of view at ${viewport.width}px`);
    if (mobile) await activate(page.locator('[data-action="mobile-back"]'));
  }
  const state = await (await context.request.get(base + '/api/state', { maxRedirects: 0 })).json();
  for (const { id, inboxId } of sources) {
    assert.ok(state.inbox.some(i => i.id === inboxId && i.message_id === id && i.status === 'later'));
  }
  // When a card action runs, it must update that reminder and never open the source.
  for (const [source, action, status] of [[sources[0], 'restore', 'active'], [sources[1], 'done', 'done']]) {
    const card = cardFor(source);
    const count = focusResponses.length;
    const patched = page.waitForResponse(r => r.url() === `${base}/api/inbox/${source.inboxId}` && r.request().method() === 'PATCH');
    await activate(card.locator(`[data-action="${action}"]`));
    const result = await (await patched).json();
    assert.equal(result.id, source.inboxId);
    assert.equal(result.status, status);
    await card.waitFor({ state: 'hidden' });
    assert.equal(focusResponses.length, count, action + ' triggered navigation');
    if (mobile) {
      assert.equal(await page.locator('.messenger-app.chat-open').count(), 0);
      // A reminder can empty the Later tab. The confirmation must still
      // leave the title, both tabs and the next card accessible immediately.
      const toast = page.locator('.toast.is-visible');
      await toast.waitFor();
      const positions = await toast.evaluate(async node => {
        await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})));
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const message = node.getBoundingClientRect();
        const tabs = [...document.querySelectorAll('[data-filter]:not([hidden])')];
        return { title:rect('[data-view-title]').bottom, tabs:rect('[data-filter-row]').bottom,
          top:message.top, bottom:message.bottom, list:rect('[data-inbox-list]').top,
          usable:tabs.every(button => {
            const box = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
          }) };
      });
      assert.ok(positions.usable && positions.title <= positions.top && positions.tabs <= positions.top
        && positions.bottom <= positions.list + 1, JSON.stringify(positions));
    }
  }
  await activate(page.locator('[data-filter="all"]'));
  const restored = page.locator(`.inbox-card[data-inbox-id="${sources[0].inboxId}"][data-status="active"]`);
  await restored.waitFor();
  assert.equal(await restored.getAttribute('data-inbox-message-id'),String(sources[0].id));
  await activate(restored.locator('summary'));
  await restored.locator('details p').waitFor();
  assert.equal(await restored.locator('details p').textContent(),sources[0].note);
  // Reuse both original reminders in the other layout, with a fresh browser cache.
  if (!mobile) {
    for (const { inboxId } of sources) {
      const original = state.inbox.find(item => item.id === inboxId);
      const data = { status: 'later', remind_at: original.remind_at, note: original.note };
      const reset = await context.request.patch(`${base}/api/inbox/${inboxId}`, { headers, data, maxRedirects: 0 });
      assert.equal(reset.status(), 200);
    }
  }
  await context.close();
  console.log(JSON.stringify({ viewport, restore: sources[0].inboxId, done: sources[1].inboxId }));
}

async function checkBulk(viewport, sources) {
  const { context, headers, page, activate } = await openSession(viewport);
  const update = async (source, data) => {
    const reply = await context.request.patch(base + '/api/inbox/' + source.inboxId, {headers, data, maxRedirects:0});
    assert.equal(reply.status(),200,await reply.text());
  };
  for (const source of sources) await update(source, {status:'active'});
  await page.goto(base);
  await page.locator('.view-card[data-chat-id="1"]').waitFor();
  await activate(page.locator('[data-view="inbox"]'));
  const button = page.locator('[data-action="clear-all"]');
  const accept = page.locator('[data-confirm-accept]');
  const writes = [];
  page.on('response', response => {
    const request = response.request();
    if (request.method() === 'PATCH' && new URL(request.url()).pathname.startsWith('/api/inbox/')) {
      writes.push({path:new URL(request.url()).pathname,status:response.status(),data:request.postDataJSON()});
    }
  });
  await button.waitFor();
  const replies = page.locator('[data-filter="reply"]');
  const replyCount = await page.locator('.inbox-card[data-kind="reply"][data-status="active"]').count();
  const total = await page.locator('.inbox-card[data-status="active"]').count();
  assert.ok(total >= 2);
  assert.equal(await replies.isVisible(), replyCount > 0 && replyCount < total);
  if (replyCount && replyCount < total) {
    await activate(replies);
    assert.equal(await button.isVisible(), false);
  }
  await activate(page.locator('[data-filter="later"]'));
  assert.equal(await button.isVisible(), false);
  await activate(page.locator('[data-filter="all"]'));
  const shape = await button.evaluate(button => {
    const r = button.getBoundingClientRect(), guide = button.closest('[data-inbox-guide]');
    return {width: r.width,height:r.height, fits:guide.scrollWidth <= guide.clientWidth + 1 && r.left >= 0 && r.right <= innerWidth};
  });
  assert.ok(shape.fits && shape.height >= (viewport.width < 821 ? 44 : 36), JSON.stringify(shape));
  await activate(button);
  await activate(page.locator('[data-confirm-cancel]'));
  assert.equal(writes.length,0);
  await activate(button);
  await accept.waitFor();
  // A second session postpones the first reminder while confirmation is open.
  const other = await openSession(viewport);
  try {
    const data = {status:'later',note:'С другого устройства',remind_at:new Date(Date.now()+86400000).toISOString()};
    const response = await other.context.request.patch(base + '/api/inbox/' + sources[0].inboxId, { headers:other.headers, data });
    assert.equal(response.status(),200,await response.text());
  } finally { await other.context.close(); }
  const conflict = page.waitForResponse(response =>
    response.status() === 409 && new URL(response.url()).pathname === '/api/inbox/' + sources[0].inboxId);
  await activate(accept);
  assert.equal((await (await conflict).json()).code, 'INBOX_STATUS_CHANGED');
  await page.locator('.inbox-card[data-status="active"]').first().waitFor({state:'hidden'});
  assert.equal(await button.isVisible(),false);
  for (const [i,source] of sources.entries()) {
    const updates = writes.filter(write => write.path === '/api/inbox/' + source.inboxId);
    assert.equal(updates.length,1);
    assert.equal(updates[0].status,i === 0 ? 409 : 200);
    assert.deepEqual(updates[0].data, {status:'done', expected_status:'active',expected_message_id:source.id});
  }
  await activate(page.locator('[data-filter="later"]'));
  const saved = page.locator('.inbox-card[data-inbox-id="' + sources[0].inboxId + '"]');
  await activate(saved.locator('summary'));
  assert.equal(await saved.locator('details p').textContent(), 'С другого устройства');
  await context.close();
  console.log(JSON.stringify({viewport, bulk:shape, concurrentSnooze:true}));
}


let passed = false;
const server = spawn(python, ['-B', 'scripts/run-audit-server.py'], { env, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
let log = '';
server.stderr.on('data', chunk => { log = (log + chunk).slice(-4000); });
try {
  await once(server, 'spawn');
  for (let i = 0; ; i++) {
    assert.ok(server.exitCode === null && i < 150, 'Fixture failed to start');
    if (await fetch(base + '/api/version', { redirect: 'error' }).then(r => r.ok, () => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  const sources = [];
  for (const viewport of layouts) sources.push(await postpone(viewport));
  const seed = spawnSync(python, ['-B', 'scripts/seed-sync-backlog.py', '--count', '1200'],
    { env, encoding: 'utf8', windowsHide: true });
  assert.equal(seed.status, 0, seed.stderr);
  assert.ok(JSON.parse(seed.stdout).firstMessageId > sources[1].id);
  for (const viewport of layouts) await checkReturn(viewport, sources);
  for (const viewport of layouts) await checkBulk(viewport, sources);
  assert.deepEqual(errors, []);
  passed = true;
} catch (error) {
  console.error('Inbox source fixture:', fixture, errors, log);
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null && server.pid) {
    const exit = once(server, 'exit');
    server.stdin.end();
    const timer = setTimeout(() => server.kill(), 5000);
    await exit;
    clearTimeout(timer);
  }
  if (passed) {
    // Remove only our known ephemeral files and empty directories on success.
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const file = env.TAKT_DATABASE + suffix;
      if (existsSync(file)) unlinkSync(file);
    }
    for (const dir of [env.TAKT_UPLOAD_FOLDER, env.TAKT_BACKUP_FOLDER, env.TAKT_PRIVATE_DOWNLOAD_FOLDER, fixture]) {
      if (existsSync(dir)) rmdirSync(dir);
    }
  }
}
