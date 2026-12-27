// Two synthetic browser sessions, a real loopback server and a deliberately
// expired event cursor. Keep all fixture files outside the installation.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser, resolveAuditPython } from './audit-python.mjs';
import { generateAuditPhoto } from './audit-photo-fixture.mjs';

const root = process.cwd();
const python = resolveAuditPython(root);
const fixture = mkdtempSync(resolve(tmpdir(), 'takt-reconnect-'));
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = 'http://127.0.0.1:' + port;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TAKT_')));
Object.assign(env, {
  TAKT_AUDIT_FIXTURE: fixture, TAKT_DATABASE: resolve(fixture, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER: resolve(fixture, 'uploads'),
  TAKT_BACKUP_FOLDER: resolve(fixture, 'backups'), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0',
  TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0', TAKT_FEEDS_POLLING_ENABLED: '0',
  TAKT_BREACH_CHECK: '0', TAKT_HOST: '127.0.0.1', PORT: String(port), PYTHONDONTWRITEBYTECODE: '1',
});
const photo = generateAuditPhoto(root, resolve(fixture, 'sample.png'), 128, 96);
const server = spawn(python, ['scripts/run-audit-server.py'], { env, cwd: root, stdio: ['pipe', 'ignore', 'pipe'] });
let serverErrors = '';
server.stderr.on('data', chunk => { serverErrors = (serverErrors + chunk).slice(-1300); });
const database = (program, ...args) => {
  const result = spawnSync(python, ['-c', `
import json, os, sqlite3, sys
from datetime import UTC, datetime
db = sqlite3.connect(os.environ["TAKT_DATABASE"])
with db:
${program}
db.close()
`, ...args.map(String)], { env, cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const errors = [], scenarios = [];
const until = async (condition, label) => {
  const start = Date.now();
  while (!await condition()) {
    if (Date.now() - start > 18000) throw new Error('Timeout waiting for ' + label);
    await delay(75);
  }
};
let browser;

async function scenario(width) {
  const desktop = width > 820;
  const signIn = async (mobile, owner) => {
    const context = await browser.newContext({
      viewport: { width: mobile ? 390 : 1280, height: 844 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    });
    await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const api = context.request;
    const login = owner ? await api.post(base + '/api/auth/demo') : await api.post(base + '/api/auth/login', {
      data: { username: 'anton', password: 'demo12345' },
    });
    assert.equal(login.status(), 200);
    const headers = { 'X-CSRF-Token': (await login.json()).csrf_token };
    const state = await (await api.get(base + '/api/state')).json();
    const page = await context.newPage();
    page.setDefaultTimeout(18000);
    page.on('pageerror', error => errors.push(error.message));
    return { context, page, headers, id: state.current_user.id, api };
  };
  const reader = await signIn(!desktop, false);
  const partner = await signIn(desktop, true);
  const page = reader.page;
  const chat = base + '/api/chats/1';
  const label = 'reconnect-' + width;
  const add = async body => {
    const response = await partner.api.post(chat + '/messages', { headers: partner.headers, data: { body } });
    assert.equal(response.status(), 201);
    return (await response.json()).message.id;
  };
  const anchor = await add(label + '-anchor');
  const deleted = await add(label + '-deleted');
  let resume, held = false, stale = false, replayed = false;
  const gate = new Promise(resolve => { resume = resolve; });
  const pages = new Set(), receipts = new Set();
  let first = Infinity, last = Infinity, interrupted = 0, repeated = 0;
  const trace = (...args) => { if (process.env.TAKT_AUDIT_TRACE) console.log(width, ...args); };
  await page.route('**/api/events?*', async route => {
    if (!held) { held = true; await gate; }
    await route.continue();
  });
  page.on('response', async response => {
    const url = new URL(response.url());
    if (url.pathname === '/api/events' && response.ok()) {
      const data = await response.json().catch(() => null);
      trace('events', url.searchParams.get('after'), data?.cursor, data?.resync_required);
      if (data?.resync_required) {
        assert.equal(url.searchParams.get('receipt'), 'client-v1');
        stale = true;
      } else if (stale && data) replayed = true;
    }
    if (process.env.TAKT_AUDIT_TRACE && url.pathname === '/api/chats/1/messages' && response.request().method() === 'GET') {
      const data = await response.json().catch(() => null);
      trace('history', url.search, data?.messages?.length, data?.messages?.filter(m => !m.mine && !m.delivered_at).length);
    }
    if (url.pathname === '/api/chats/1/messages' && url.searchParams.has('before')) pages.add(url.searchParams.get('before'));
  });
  await page.route('**/api/delivery', async route => {
    const ids = route.request().postDataJSON().message_ids.filter(id => first <= id && id <= last);
    trace('delivery', ids.length, ids[0], ids.at(-1));
    if (!ids.length) return route.continue();
    ids.forEach(id => receipts.add(id));
    if (interrupted && ids.includes(interrupted)) repeated++;
    if (!interrupted) {
      interrupted = ids[0];
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      return route.abort('failed');
    }
    return route.continue();
  });
  const open = async target => {
    await target.goto(base);
    await target.locator('.messenger-app:not(.is-booting)').waitFor();
    await target.locator('.view-card[data-chat-id="1"]').first().evaluate(el => el.click());
    await target.locator('.message-area .message-row[data-message-id="' + anchor + '"]').waitFor();
  };
  await Promise.all([open(page), open(partner.page)]);
  await until(() => held, 'long poll');
  const row = (target, id) => target.locator('.message-area .message-row[data-message-id="' + id + '"]');
  const press = locator => desktop ? locator.click() : locator.tap();
  await press(row(page, anchor).locator('.message-body'));
  await press(page.locator('[data-action="menu-reply"]'));
  const input = page.locator('[data-message-input]');
  const draft = label + '-quoted-photo';
  await input.fill(draft);
  await page.locator('[data-file-input]').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: photo });
  await page.locator('[data-composer-attachments]:not([hidden])').waitFor();
  assert.equal((await partner.api.delete(base + '/api/messages/' + deleted, { headers: partner.headers })).status(), 200);
  [first, last] = database(`
    user, sender = map(int, sys.argv[1:])
    timestamp = datetime.now(UTC).isoformat(timespec="milliseconds")
    ids = []
    for n in range(173):
        mid = db.execute("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,?,?,?)",
                         (sender, f'Backlog {n}', timestamp)).lastrowid
        ids.append(mid)
        db.execute("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,1,'message',?,?)",
                   (user, json.dumps({"message_id":mid,"sender_id":sender,"body":f'Backlog {n}'}), timestamp))
    db.executemany("INSERT INTO realtime_events(user_id,kind,created_at) VALUES(?,'presence',?)", [(user,timestamp)]*2300)
    print(json.dumps([ids[0],ids[-1]]))
  `, reader.id, partner.id);
  resume();
  await until(() => stale && pages.size >= 2, 'stale cursor and older history pages');
  await until(() => repeated && receipts.size === 173, 'all 173 deliveries and a retried confirmation');
  await row(page, last).waitFor();
  assert.equal(await row(page, deleted).count(), 0);
  assert.equal(await input.evaluate(element => element.value ?? element.innerText), draft);
  assert.ok(await page.locator('[data-replying]').isVisible());
  assert.ok(await page.locator('[data-composer-attachments]').isVisible());
  const accepted = [];
  await page.route('**/api/chats/1/attachments', async route => {
    const response = await route.fetch();
    assert.ok(response.ok(), 'upload failed with ' + response.status());
    accepted.push((await response.json()).message.id);
    return accepted.length === 1 ? route.abort('failed') : route.fulfill({ response });
  });
  await press(page.locator('[data-action="send"]'));
  await until(() => accepted.length, 'server acceptance before lost upload response');
  await page.reload();
  await page.locator('.messenger-app:not(.is-booting)').waitFor();
  await page.locator('.view-card[data-chat-id="1"]').first().evaluate(el => el.click());
  await until(() => accepted.length >= 2, 'durable outbox replay after restart');
  assert.equal(new Set(accepted).size, 1);
  const sent = accepted[0];
  for (const client of [page, partner.page]) {
    await row(client, sent).waitFor();
    assert.equal(await row(client, sent).count(), 1);
    assert.equal(await row(client, sent).locator('[data-reply-id]').getAttribute('data-reply-id'), String(anchor));
    await row(client, sent).locator('.message-media-open img').first().waitFor();
  }
  await until(() => database(`
    print(json.dumps(db.execute("SELECT read_at IS NOT NULL FROM messages WHERE id=?", (int(sys.argv[1]),)).fetchone()[0]))
  `, sent), 'partner read marker');
  const plain = label + '-plain', attempts = [], keys = new Set();
  await partner.page.route('**/api/chats/1/messages', async route => {
    const request = route.request();
    if (request.method() !== 'POST' || request.postDataJSON().body !== plain) return route.continue();
    keys.add(request.postDataJSON().client_id);
    const response = await route.fetch();
    assert.ok(response.ok(), 'text failed with ' + response.status());
    attempts.push((await response.json()).message.id);
    return attempts.length === 1 ? route.abort('failed') : route.fulfill({ response });
  });
  await partner.page.locator('[data-message-input]').fill(plain);
  const sendText = partner.page.locator('[data-action="send"]');
  if (desktop) await sendText.tap(); else await sendText.click();
  await until(() => attempts.length >= 2 && replayed, 'same text retried and replay caught up');
  assert.equal(keys.size, 1);
  assert.ok([...keys][0]);
  assert.equal(new Set(attempts).size, 1);
  const text = attempts[0];
  assert.ok(text > sent);
  for (const client of [page, partner.page]) {
    await row(client, text).waitFor();
    await until(async () => (await client.locator('.message-row[data-message-body="' + plain + '"]').count()) === 1,
      'a single copy including any optimistic row');
  }
  await until(() => database(`
    print(json.dumps(db.execute("SELECT read_at IS NOT NULL FROM messages WHERE id=?", (int(sys.argv[1]),)).fetchone()[0]))
  `, text), 'reader read marker');
  const verification = database(`
    first,last,mid,sender,anchor=map(int,sys.argv[1:6])
    assert db.execute("SELECT COUNT(*) FROM messages WHERE id BETWEEN ? AND ? AND delivered_at IS NOT NULL", (first,last)).fetchone()[0]==173
    assert db.execute("SELECT COUNT(*) FROM messages WHERE chat_id=1 AND body=?", (sys.argv[6],)).fetchone()[0]==1
    assert db.execute("SELECT sender_id,reply_to_id,delivered_at IS NOT NULL,read_at IS NOT NULL FROM messages WHERE id=?",(mid,)).fetchone()==(sender,anchor,1,1)
    assert db.execute("SELECT COUNT(*) FROM message_attachments WHERE message_id=?", (mid,)).fetchone()[0]==1
    assert db.execute("SELECT id,sender_id,delivered_at IS NOT NULL,read_at IS NOT NULL FROM messages WHERE chat_id=1 AND body=?",
                      (sys.argv[7],)).fetchall()==[(int(sys.argv[8]),int(sys.argv[9]),1,1)]
    assert db.execute("PRAGMA quick_check").fetchone()==("ok",)
    print(json.dumps(True))
  `, first, last, sent, reader.id, anchor, draft, plain, text, partner.id);
  assert.ok(verification);
  scenarios.push({ width, delivered: receipts.size, olderPages: pages.size, receiptRetries: repeated,
    uploadAttempts: accepted.length, textAttempts: attempts.length, copiesPerMessage: 1, read: true, replayed });
  await Promise.all([reader.context.close(), partner.context.close()]);
}

try {
  await until(async () => {
    assert.equal(server.exitCode, null);
    return fetch(base + '/api/version').then(response => response.ok).catch(() => false);
  }, 'local server');
  browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
  for (const width of [1280, 390]) await scenario(width);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ scenarios, fixture }, null, 2));
} catch (error) {
  console.error(serverErrors);
  throw error;
} finally {
  await browser?.close();
  server.stdin.end();
}
