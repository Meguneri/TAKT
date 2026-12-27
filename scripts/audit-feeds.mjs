import {auditClientScript} from './audit-client-script.mjs';
// Opt-in feeds must stay read-only without changing ordinary chat mechanics.
// Every run keeps its own database, uploads, logs and screenshots under output.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';
import { settleAuditLayout } from './audit-layout-settled.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'output/ui-audit', `feeds-${Date.now()}`);
mkdirSync(output, { recursive: true });
const python = resolveAuditPython(root);
const playwright = process.env.TAKT_PLAYWRIGHT_PATH
  ? createRequire(resolve(process.env.TAKT_PLAYWRIGHT_PATH))('playwright')
  : await import('playwright-core');
const executablePath = resolveAuditBrowser();
assert.ok(executablePath, 'Set TAKT_BROWSER to an available Chromium browser.');
const port = await new Promise(done => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => {
    const selected = socket.address().port;
    socket.close(() => done(selected));
  });
});
const base = `http://127.0.0.1:${port}/`;
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  PYTHONIOENCODING: 'utf-8',
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0',
  TAKT_HOST: '127.0.0.1', TAKT_SECRET_KEY: 'isolated-feed-audit-secret',
  TAKT_FEEDS_ENABLED: '1', TAKT_FEEDS_POLLING_ENABLED: '0',
  TAKT_VAPID_PUBLIC_KEY: '', TAKT_VAPID_PRIVATE_KEY: '', TAKT_FCM_SERVICE_ACCOUNT_B64: '',
  TAKT_ALERT_WEBHOOK_URL: '', TAKT_ALERT_WEBHOOK_TOKEN: '' };

const seed = spawnSync(python, ['-c', `
from pathlib import Path
from datetime import datetime, UTC
import json, os, sqlite3
from PIL import Image, ImageDraw
fixture = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
database = Path(os.environ['TAKT_DATABASE']).resolve()
assert database == fixture / 'audit.sqlite3'
assert not database.exists(), 'The fixture must be a new isolated database'
from app import app
with app.test_client() as client:
    assert client.post('/api/auth/demo').status_code == 200
    assert client.get('/api/state', headers={'X-Takt-Features': 'feeds-v1'}).status_code == 200
uploads = fixture / 'uploads'
uploads.mkdir(parents=True, exist_ok=True)
image = Image.new('RGB', (480, 320), '#e2d5fa')
draw = ImageDraw.Draw(image)
draw.rectangle((24, 24, 456, 296), outline='#5c398e', width=8)
draw.text((180, 146), 'AUDIT MEME', fill='#382056')
image_name = 'feed-audit-meme.png'
image.save(uploads / image_name)
now = datetime.now(UTC).isoformat(timespec='seconds')
results = {}
with sqlite3.connect(database) as db:
    db.row_factory = sqlite3.Row
    for key in ('news', 'memes'):
        chat = db.execute('SELECT id FROM chats WHERE feed_key=?', (key,)).fetchone()
        bot = db.execute('SELECT id FROM users WHERE platform_user_id=?', ('takt:feed:' + key,)).fetchone()
        attachment = None
        if key == 'memes':
            attachment = db.execute('INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,width,height,kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
                (chat['id'], bot['id'], image_name, image_name, 'image/png', (uploads / image_name).stat().st_size, 480, 320, 'file', now)).lastrowid
        body = 'Проверка новостной ленты: свежая публикация из Коммерсанта.' if key == 'news' else 'Проверка мемной ленты: смешная картинка из Пикабу.'
        article = 'https://www.kommersant.ru/doc/12345' if key == 'news' else 'https://pikabu.ru/story/proverka_12345'
        body += '\\n\\nКоротко о событии.\\n\\nИсточник: Коммерсантъ' if key == 'news' else '\\n\\nИсточник: Пикабу'
        body += '\\n' + article
        message = db.execute('INSERT INTO messages(chat_id,sender_id,body,kind,attachment_id,client_id,created_at) VALUES(?,?,?,?,?,?,?)',
            (chat['id'], bot['id'], body, 'text', attachment, 'feed-audit-' + key, now)).lastrowid
        if attachment:
            db.execute('INSERT INTO message_attachments(message_id,attachment_id,position) VALUES(?,?,0)', (message, attachment))
        results[key] = {'chatId': chat['id'], 'messageId': message, 'body': body, 'article': article}
    db.commit()
print(json.dumps(results, ensure_ascii=False))
`], { cwd: root, env, encoding: 'utf8', windowsHide: true });
assert.equal(seed.status, 0, seed.stderr || seed.stdout);
const fixtures = JSON.parse(seed.stdout.trim());
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, [resolve(root, 'scripts/run-audit-server.py')], {
  cwd: root, env, stdio: ['pipe', log, log], windowsHide: true,
});
closeSync(log);
const report = { output, fixtures, scenarios: [], errors: [] };
let browser;
let currentPage;
const delay = ms => new Promise(done => setTimeout(done, ms));

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { ready = (await fetch(base + 'api/version')).ok; } catch {}
    if (ready) break;
    assert.equal(server.exitCode, null, 'The isolated fixture server exited.');
    await delay(100);
  }
  assert.equal(ready, true, 'The isolated fixture server did not start.');
  browser = await playwright.chromium.launch({ executablePath, headless: true });
  // Different existing demo users keep each layout's first visit unsubscribed.
  for (const [name, width, height, username] of [
    ['desktop', 1280, 800, 'alexey'], ['mobile', 390, 844, 'anton'],
  ]) {
    const mobile = name === 'mobile';
    const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile,
      hasTouch: mobile, serviceWorkers: 'block' });
    context.setDefaultTimeout(12000);
    const login = await context.request.post(base + 'api/auth/login', {
      data: { username, password: 'demo12345' },
    });
    assert.equal(login.status(), 200);
    const headers = { 'X-CSRF-Token': (await login.json()).csrf_token };
    const getState = async () => (await context.request.get(base + 'api/state', {
      headers: { 'X-Takt-Features': 'feeds-v1' },
    })).json();
    const getHistory = async chatId => (await context.request.get(base + `api/chats/${chatId}/messages?peek=1`)).json();
    const initial = await getState();
    assert.deepEqual(initial.feeds.map(feed => feed.key), ['news', 'memes']);
    assert.ok(initial.feeds.every(feed => !feed.subscribed), 'Opening the app must not auto-subscribe.');
    assert.ok(initial.chats.every(chat => !chat.feed_key));
    assert.ok(initial.chats.some(chat => chat.id === 1), 'The ordinary conversation fixture is available.');
    const page = await context.newPage();
    // Expose only the isolated page's real event handler and count alert entry
    // points; this hook never appears in the production bundle.
    await page.addInitScript(() => { window.__feedNotificationAudit = { sound: 0, native: 0 }; });
    for (const [file, signature, counter] of [
      ['realtime-message-effects', '  return () => {\n    if (!desktopNativeSoundSupported())', 'sound'],
      ['realtime-sync', null, null],
      ['native-notifications', /const showNativeNotification = async \([^{}]*?\) => \{/, 'native'],
    ]) {
      await auditClientScript(page, file, script => {
        if (signature) {
          script = script.replaceAll('\r\n', '\n');
          const entry = typeof signature === 'string' ? signature : script.match(signature)?.[0];
          assert.ok(entry && script.includes(entry), 'Missing notification entry point in '+file);
          const brace = entry.indexOf('{');
          script = script.replace(entry,
            entry.slice(0, brace + 1) + ' window.__feedNotificationAudit.' + counter + '++;' + entry.slice(brace + 1));
        }
        if (file === 'realtime-sync') {
          const marker = '  return {';
          const output = script.lastIndexOf(marker);
          assert.ok(output > 0);
          script = script.slice(0, output) + '  window.__feedNotificationAudit.incoming = handleRealtimeEvents;\n' + script.slice(output);
        }
        return script;
      });
    }
    currentPage = page;
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    const mutations = [];
    page.on('request', request => {
      if (!['GET', 'HEAD'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/')) {
        mutations.push({ method: request.method(), path: new URL(request.url()).pathname });
      }
    });
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('is-booting'));
    const input = page.locator('[data-message-input]');
    const openCatalog = async () => {
      if (mobile && await page.locator('.messenger-app').evaluate(app => app.classList.contains('chat-open'))) {
        await page.locator('[data-action="mobile-back"]').click();
        await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('chat-open'));
      }
      await page.locator('.rail-button[data-view="feeds"]').click();
      await page.locator('.feed-card[data-feed-key="news"]').waitFor();
      assert.equal(await page.locator('.feed-card').count(), 2);
      await settleAuditLayout(source => page.evaluate(source));
    };
    const checkReadOnly = async key => {
      const fixture = fixtures[key];
      await page.locator(`.message-row[data-message-id="${fixture.messageId}"]`).waitFor();
      await page.waitForFunction(() => document.querySelector('[data-message-input]').disabled);
      assert.equal(await page.locator('[data-feed-notice]').isVisible(), true);
      assert.equal(await page.locator('.composer-row').isVisible(), false);
      assert.equal(await page.locator('.attach-button').isVisible(), false);
      assert.equal(await page.locator('.emoji-button').isVisible(), false);
      assert.equal(await page.locator('[data-action="call"]').isVisible(), false);
      assert.equal(await page.locator('[data-replying]').evaluate(element => element.hidden), true);
      const row = page.locator(`.message-row[data-message-id="${fixture.messageId}"]`);
      assert.equal(await row.locator('.feed-publication-title').count(), 1);
      const source = row.locator('a.feed-publication-source');
      assert.equal(await source.getAttribute('href'), fixture.article);
      assert.equal(await row.locator('a[href="'+fixture.article+'"]').count(), 1);
      assert.equal(await source.getAttribute('rel'), 'noopener noreferrer');
      assert.equal(await row.getAttribute('data-message-body'), fixture.body);
      assert.ok(await source.evaluate(a => a.getBoundingClientRect().right <= innerWidth));
      await row.click({ button: 'right' });
      await page.locator('[data-message-menu]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('[data-action="menu-reply"]').isVisible(), false);
      assert.equal(await page.locator('[data-action="menu-pin"]').isVisible(), false);
      assert.equal(await page.locator('[data-action="menu-forward"]').isVisible(), true);
      // The normal outside-click path dismisses the menu before gesture checks.
      await page.locator('.message-area').click({ position: { x: 8, y: 8 } });
      await page.locator('[data-message-menu]').waitFor({ state: 'hidden' });
      return row;
    };
    const capture = async suffix => {
      await settleAuditLayout(source => page.evaluate(source));
      await page.screenshot({ path: resolve(output, `${name}-${suffix}.png`) });
    };
    await openCatalog();
    assert.ok((await getState()).feeds.every(feed => !feed.subscribed), 'Viewing the catalog is opt-in.');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator('.feed-card-summary').count(), 2);
    await capture('catalog');
    const subscribe = async key => {
      const response = page.waitForResponse(result => result.request().method() === 'POST'
        && result.url().endsWith(`/api/feeds/${key}/subscribe`));
      await page.locator(`.feed-card[data-feed-key="${key}"] [data-action="subscribe-feed"]`).click();
      assert.equal((await response).status(), 200);
      await page.locator(`.message-row[data-message-id="${fixtures[key].messageId}"]`).waitFor();
      const legacy = await (await context.request.get(base + 'api/state')).json();
      assert.deepEqual(legacy.feeds, [], 'Old clients keep the previous interface.');
      assert.ok(legacy.chats.every(chat => !chat.feed_key), 'A PC subscription stays hidden from old clients.');
    };
    await subscribe('news');
    const newsRow = await checkReadOnly('news');
    await capture('article');
    const bell = page.locator('[data-feed-notifications]');
    assert.equal(await bell.isVisible(), true);
    assert.equal(await bell.locator('use').getAttribute('href'), '#icon-bell-off');
    const saveNotificationMode = async (mode, chatId = fixtures.news.chatId) => {
      await bell.click();
      await page.locator('[data-notifications-dialog]').waitFor({ state: 'visible' });
      const select = page.locator('[data-chat-notification-mode]');
      await page.locator('[data-save-notification-settings]:enabled').waitFor();
      await select.selectOption(mode);
      const saved = page.waitForResponse(response => response.request().method() === 'PATCH'
        && new URL(response.url()).pathname === '/api/notifications/settings');
      await page.locator('[data-save-notification-settings]').click();
      assert.equal((await saved).status(), 200);
      await page.locator('[data-notifications-dialog]').waitFor({ state: 'hidden' });
      assert.equal((await getState()).chats.find(chat => chat.id === chatId).notification_mode, mode);
    };
    const markUnread = async chatId => {
      const card = page.locator(`.view-card[data-chat-id="${chatId}"]`);
      await card.click({ button: 'right' });
      const changed = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === `/api/chats/${chatId}/unread`);
      await page.locator('[data-chat-card-menu] [data-action="mark-chat-unread"]').click();
      assert.equal((await changed).status(), 200);
      await card.locator('.view-card-count').waitFor();
      return card;
    };
    const checkQuietCount = async card => {
      const originalTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      const results = [];
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        const style = await card.locator('.view-card-count').evaluate(count => {
          const computed = getComputedStyle(count), box = count.getBoundingClientRect();
          return { text: count.textContent, marks: count.childElementCount, label: count.getAttribute('aria-label'),
            shadow: computed.boxShadow, textShadow: computed.textShadow,
            backgroundImage: computed.backgroundImage, color: computed.color, visible: box.width > 0 && box.height > 0 };
        });
        assert.equal(style.shadow, 'none'); assert.equal(style.textShadow, 'none');
        assert.equal(style.backgroundImage, 'none'); assert.ok(style.visible && style.marks === 0);
        const total=Number(style.label?.split(': ').pop());
        assert.ok(total>0);
        assert.equal(style.text,total>99?'99+':String(total));
        results.push({ theme, ...style });
      }
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, originalTheme);
      return results;
    };
    await saveNotificationMode('all');
    assert.equal(await bell.locator('use').getAttribute('href'), '#icon-bell');
    await saveNotificationMode('muted');
    assert.equal(await bell.locator('use').getAttribute('href'), '#icon-bell-off');
    const silent = await page.evaluate(async chatId => {
      const audit = window.__feedNotificationAudit;
      audit.sound = audit.native = 0;
      const notification = await audit.incoming([{ kind: 'message', chat_id: chatId,
        payload: { sender_id: 99999, sender: 'Audit feed', body: 'Muted incoming audit event' } }]);
      return { notification, sound: audit.sound, native: audit.native };
    }, fixtures.news.chatId);
    assert.deepEqual(silent, { notification: null, sound: 0, native: 0 });
    await openCatalog();
    const newsChoice = page.locator('[data-feed-show-in-chats="news"]');
    assert.equal(await newsChoice.isChecked(), false, 'A subscription does not add the feed to All Chats.');
    await page.locator('.rail-button[data-view="chats"]').click();
    assert.equal(await page.locator(`.view-card[data-chat-id="${fixtures.news.chatId}"]`).count(), 0);
    assert.ok(await page.locator('.view-card[data-chat-id="1"]').count(), 'Ordinary chats remain in All Chats.');
    await openCatalog();
    await newsChoice.check();
    if (mobile) assert.equal(await page.locator('.messenger-app').evaluate(app => app.classList.contains('chat-open')), false,
      'The visibility checkbox must not open a conversation.');
    await page.locator('.rail-button[data-view="chats"]').click();
    const newsCard = await markUnread(fixtures.news.chatId);
    assert.equal(await newsCard.evaluate(card => card.classList.contains('has-quiet-unread')), true);
    report.quietFeedCounts = await checkQuietCount(newsCard);
    await capture('quiet-feed-in-chats');
    await openCatalog();
    await page.locator(`.feed-card[data-feed-key="news"] .view-card-count`).waitFor();
    assert.equal(await page.locator('.feed-card[data-feed-key="news"] .view-card-count').evaluate(count => getComputedStyle(count).boxShadow), 'none');
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('is-booting'));
    await openCatalog();
    assert.equal(await newsChoice.isChecked(), true, 'The optional chat-list choice survives restart.');
    await newsChoice.uncheck();
    await page.locator('.rail-button[data-view="chats"]').click();
    assert.equal(await page.locator(`.view-card[data-chat-id="${fixtures.news.chatId}"]`).count(), 0);
    await openCatalog();
    await page.locator('.feed-card[data-feed-key="news"] .feed-subscribe-button').click();
    await checkReadOnly('news');
    assert.equal(await bell.locator('use').getAttribute('href'), '#icon-bell-off');
    await bell.click();
    await page.locator('[data-save-notification-settings]:enabled').waitFor();
    assert.equal(await page.locator('[data-chat-notification-mode]').inputValue(), 'muted');
    await page.locator('[data-notifications-dialog] [data-action="close-notifications"]').click();
    await page.locator('[data-notifications-dialog]').waitFor({ state: 'hidden' });
    await capture('news');
    const feedState = (await getState()).chats.find(chat => chat.id === fixtures.news.chatId);
    assert.equal(feedState?.feed_key, 'news');
    await newsRow.click({ button: 'right' });
    const reacted = page.waitForResponse(result => result.request().method() === 'PUT'
      && new URL(result.url()).pathname === `/api/messages/${fixtures.news.messageId}/reactions`);
    await page.locator(mobile ? '[data-message-menu] [data-message-reaction="👍"]' : '[data-quick-reaction="👍"]').click();
    const reactionResponse = await reacted;
    assert.equal(reactionResponse.status(), 200, 'Read-only feeds retain reactions.');
    assert.deepEqual([...new URL(reactionResponse.url()).searchParams],
      [['events_after', String(feedState.events_after ?? 0)]], 'The reaction uses the current feed membership.');
    assert.ok((await getHistory(fixtures.news.chatId)).messages
      .find(message => message.id === fixtures.news.messageId).reactions.some(reaction => reaction.emoji === '👍'));
    await newsRow.click({ button: 'right' });
    await page.locator('[data-action="menu-forward"]').click();
    await page.locator('[data-forward-dialog]').waitFor({ state: 'visible' });
    assert.equal(await page.locator(`[data-forward-chat-id="${fixtures.news.chatId}"]`).count(), 0);
    assert.equal(await page.locator(`[data-forward-chat-id="${fixtures.memes.chatId}"]`).count(), 0);
    const forwarded = page.waitForResponse(result => result.request().method() === 'POST'
      && result.url().endsWith(`/api/messages/${fixtures.news.messageId}/forward`));
    await page.locator('[data-forward-chat-id="1"]').click();
    assert.equal((await forwarded).status(), 201, 'Posts can still be forwarded out of a feed.');
    await page.waitForFunction(() => !document.querySelector('[data-message-input]').disabled);
    await page.locator('.message-row').filter({ hasText: fixtures.news.body }).last().waitFor();
    const draft = `Обычный черновик после ленты ${name}`;
    const saved = page.waitForResponse(result => result.request().method() === 'PUT'
      && result.url().endsWith('/api/chats/1/draft'));
    await input.fill(draft);
    assert.equal((await saved).status(), 200);
    assert.equal((await getState()).drafts.find(item => item.chat_id === 1)?.body, draft);
    await openCatalog();
    await subscribe('memes');
    const memeRow = await checkReadOnly('memes');
    await page.waitForFunction(id => {
      const image = document.querySelector(`.message-row[data-message-id="${id}"] .message-media img`);
      return image?.complete && image.naturalWidth > 0;
    }, fixtures.memes.messageId);
    await capture('memes');
    // Crossfade may temporarily retain a second image inside the same button.
    await memeRow.locator('.message-media-open').click();
    await page.locator('[data-media-viewer]').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const image = document.querySelector('[data-media-viewer-image]');
      return image?.complete && image.naturalWidth > 0;
    });
    const original = new URL(await page.locator('[data-viewer-open]').getAttribute('href'), base);
    assert.equal(original.origin, new URL(base).origin, 'The feed media viewer keeps authenticated local media.');
    assert.ok(original.pathname.startsWith('/api/attachments/'));
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.locator('[data-media-viewer]').waitFor({ state: 'hidden' });
    assert.equal(await input.isDisabled(), true, 'Closing a feed image keeps the read-only composer.');
    assert.equal(await page.locator('[data-feed-notice]').isVisible(), true);
    const cdp = mobile ? await context.newCDPSession(page) : null;
    const touchSwipe = async (point, dx) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 71 }] });
      for (const fraction of [.25, .6, 1]) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
          touchPoints: [{ x: point.x + dx * fraction, y: point.y + 2 * fraction, id: 71 }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    if (mobile) {
      const point = await memeRow.locator('.message-body').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await touchSwipe(point, -80);
      await delay(150);
      assert.equal(await page.locator('[data-replying]').evaluate(element => element.hidden), true,
        'A feed swipe must not create a reply.');
      assert.equal(await page.locator('.is-reply-ready, .is-reply-swiping').count(), 0);
      await touchSwipe({ x: 16, y: point.y }, 160);
      await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('chat-open'));
      await page.locator('.feed-card[data-feed-key="news"]').waitFor({ state: 'visible' });
      await capture('swipe-back');
    }
    const feedMutation = mutations.filter(request => Object.values(fixtures).some(fixture =>
      request.path === `/api/chats/${fixture.chatId}/messages`
      || request.path === `/api/chats/${fixture.chatId}/media`
      || request.path === `/api/chats/${fixture.chatId}/typing`
      || (request.path === `/api/chats/${fixture.chatId}/draft` && request.method === 'PUT')));
    assert.deepEqual(feedMutation, [], 'Reading/swiping feeds must not enqueue composer operations.');
    const subscribed = await getState();
    assert.ok(subscribed.feeds.every(feed => feed.subscribed));
    assert.equal(subscribed.chats.filter(chat => chat.feed_key && chat.read_only).length, 2);
    await openCatalog();
    const originalAppearance = await page.evaluate(() => ({theme:document.documentElement.dataset.theme, variant:document.documentElement.dataset.themeVariant}));
    const catalogViewport = mobile ? {width:320,height:720} : {width:1073,height:936};
    await page.setViewportSize(catalogViewport);
    for (const [themeName, theme, variant] of [['light','light',''], ['dark','dark',''], ['graphite','dark','graphite'], ['cosmos','dark','cosmos']]) {
      await page.evaluate(({theme,variant}) => {
        document.documentElement.dataset.theme=theme;
        document.documentElement.dataset.themeVariant=variant;
      }, {theme,variant});
      await settleAuditLayout(source => page.evaluate(source));
      const cards = await page.locator('.feed-card').evaluateAll(elements => elements.map(card => {
        const rect = element => {const box=element.getBoundingClientRect();return {width:box.width,height:box.height,left:box.left,right:box.right};};
        const icon=card.querySelector('.feed-card-icon'), action=card.querySelector('.feed-subscribe-button'), choice=card.querySelector('.feed-chat-visibility');
        const style=getComputedStyle(card);
        return {key:card.dataset.feedKey, card:rect(card), icon:icon&&rect(icon), action:rect(action), choice:choice&&rect(choice),
          iconVisible:Boolean(icon?.querySelector('svg use')), border:style.borderTopStyle, radius:parseFloat(style.borderRadius),
          switchRole:choice?.querySelector('input')?.getAttribute('role')};
      }));
      assert.ok(cards.every(card=>card.iconVisible&&card.icon.width===44&&card.icon.height===44), 'Feed icons share a visible frame instead of different emoji sizing.');
      assert.ok(cards.every(card=>card.border==='solid'&&card.radius>=12&&card.action.height>=44&&card.choice.height>=44&&card.switchRole==='switch'));
      assert.ok(cards.every(card=>card.card.left>=-1&&card.card.right<=catalogViewport.width+1));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      report.catalogStyles ||= [];
      report.catalogStyles.push({layout:name,theme:themeName,viewport:catalogViewport,cards});
      await capture(`catalog-${themeName}`);
    }
    await page.evaluate(({theme,variant})=>{
      document.documentElement.dataset.theme=theme;
      if(variant===undefined)delete document.documentElement.dataset.themeVariant;
      else document.documentElement.dataset.themeVariant=variant;
    },originalAppearance);
    await page.setViewportSize({width,height});
    const visibilityChoice=page.locator('[data-feed-show-in-chats="news"]');
    const originalChoice=await visibilityChoice.isChecked();
    const originalOpen=await page.locator('.messenger-app').evaluate(app=>app.classList.contains('chat-open'));
    await visibilityChoice.focus();
    await page.keyboard.press('Space');
    assert.equal(await visibilityChoice.isChecked(),!originalChoice,'The styled switch remains operable with the keyboard.');
    await page.keyboard.press('Space');
    assert.equal(await visibilityChoice.isChecked(),originalChoice);
    assert.equal(await page.locator('.messenger-app').evaluate(app=>app.classList.contains('chat-open')),originalOpen,'Switching visibility never opens the feed.');
    if (mobile) {
      // Match the existing responsive audit's text-only 200% scaling approach.
      await page.evaluate(() => {
        const targets = [...document.querySelectorAll('body, body *')];
        const sizes = targets.map(element => Number.parseFloat(getComputedStyle(element).fontSize));
        targets.forEach((element, index) => {
          if (!Number.isFinite(sizes[index]) || sizes[index] <= 0) return;
          element.dataset.feedAuditFontSize = element.style.fontSize || '';
          element.style.setProperty('font-size', `${sizes[index] * 2}px`, 'important');
        });
      });
      await settleAuditLayout(source => page.evaluate(source));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const targets = await page.locator('.rail-button, .feed-subscribe-button, .feed-chat-visibility').evaluateAll(elements =>
        elements.filter(element => element.checkVisibility()).map(element => ({
          label: element.getAttribute('aria-label') || element.textContent.trim(),
          height: element.getBoundingClientRect().height,
        })));
      assert.ok(targets.every(target => target.height >= 44), '200% text keeps feed and bottom navigation touch targets.');
      const geometry = await page.evaluate(() => {
        const rect = element => {
          const box = element.getBoundingClientRect(), style = getComputedStyle(element);
          return { left: box.left, top: box.top, right: box.right, bottom: box.bottom,
            width: box.width, height: box.height, transform: style.transform,
            overflow: style.overflow, fontSize: style.fontSize };
        };
        const panel = document.querySelector('.list-panel'), nav = document.querySelector('.nav-rail');
        const navBox = nav.getBoundingClientRect();
        const labels = [...document.querySelectorAll('.rail-button small')]
          .filter(element => element.checkVisibility()).map(element => {
            const box = element.getBoundingClientRect(), button = element.closest('.rail-button').getBoundingClientRect();
            return { text: element.textContent.trim(), ...rect(element), button: rect(element.closest('.rail-button')),
              clipped: box.left < Math.max(0, button.left, navBox.left) - 1
                || box.right > Math.min(innerWidth, button.right, navBox.right) + 1
                || box.top < Math.max(0, button.top, navBox.top) - 1
                || box.bottom > Math.min(innerHeight, button.bottom, navBox.bottom) + 1
                || element.scrollWidth > element.clientWidth + 1
                || element.scrollHeight > element.clientHeight + 1 };
          });
        return { viewport: { width: innerWidth, height: innerHeight }, panel: rect(panel), nav: rect(nav),
          heading: rect(document.querySelector('[data-view-title]')), labels,
          animations: document.getAnimations().filter(animation => animation.playState === 'running')
            .map(animation => String(animation.effect?.target?.className)) };
      });
      report.textScale200 = { targets, geometry };
      await capture('catalog-text-200');
      assert.ok(geometry.panel.left >= -1 && geometry.heading.left >= -1,
        'Settled feed catalog content must stay inside the left viewport edge.');
      assert.deepEqual(geometry.labels.filter(label => label.clipped), [], '200% text keeps complete bottom navigation labels.');
      const lastFeed = page.locator('.feed-card[data-feed-key="memes"] .feed-subscribe-button');
      await lastFeed.scrollIntoViewIfNeeded();
      assert.equal(await lastFeed.evaluate(element => {
        const box = element.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('button') === element;
      }), true, 'The final catalog action remains reachable above the larger bottom navigation.');
      await capture('catalog-text-200-last-feed');
      const lastChoice = page.locator('.feed-card[data-feed-key="memes"] .feed-chat-visibility');
      await lastChoice.scrollIntoViewIfNeeded();
      assert.equal(await lastChoice.evaluate(element => {
        const box = element.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('label') === element;
      }), true, 'The final visibility choice remains reachable above the larger bottom navigation.');
      await page.locator('[data-feed-show-in-chats="memes"]').check();
      assert.equal(await page.locator('.messenger-app').evaluate(app => app.classList.contains('chat-open')), false);
      await page.locator('[data-feed-show-in-chats="memes"]').uncheck();
      await lastFeed.click();
      await page.locator(`.message-row[data-message-id="${fixtures.memes.messageId}"]`).waitFor();
      assert.equal(await input.isDisabled(), true);
      await openCatalog();
      await page.evaluate(() => {
        for (const element of document.querySelectorAll('[data-feed-audit-font-size]')) {
          const previous = element.dataset.feedAuditFontSize;
          if (previous) element.style.fontSize = previous;
          else element.style.removeProperty('font-size');
          delete element.dataset.feedAuditFontSize;
        }
      });
    }
    await page.locator('.rail-button[data-view="spaces"]').click();
    assert.equal(await page.locator(`.view-card[data-chat-id="${fixtures.news.chatId}"]`).count(), 0);
    assert.equal(await page.locator(`.view-card[data-chat-id="${fixtures.memes.chatId}"]`).count(), 0);
    assert.ok(await page.locator('.view-card').count() > 0, 'Ordinary groups remain accessible.');
    await page.locator('.rail-button[data-view="chats"]').click();
    await page.locator('.view-card[data-chat-id="1"]').click();
    assert.equal(await bell.isVisible(), true);
    assert.equal(await page.locator('[data-action="call"]').isVisible(), true);
    await page.waitForFunction(body => document.querySelector('[data-message-input]').value === body, draft);
    assert.equal(await input.isDisabled(), false, 'Returning from a feed preserves the ordinary composer.');
    await saveNotificationMode('muted', 1);
    assert.equal(await bell.locator('use').getAttribute('href'), '#icon-bell-off');
    const mutedPerson = await page.evaluate(async () => {
      const audit = window.__feedNotificationAudit; audit.sound = audit.native = 0;
      const notification = await audit.incoming([{ kind: 'message', chat_id: 1,
        payload: { sender_id: 99999, sender: 'Audit person', body: 'Muted personal incoming audit event' } }]);
      return { notification, sound: audit.sound, native: audit.native };
    });
    assert.deepEqual(mutedPerson, { notification: null, sound: 0, native: 0 });
    if (mobile) {
      await page.locator('[data-action="mobile-back"]').click();
      await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('chat-open'));
    }
    const personCard = await markUnread(1);
    report.quietPersonalCounts = await checkQuietCount(personCard);
    await capture('quiet-person');
    if (mobile) await personCard.click();
    await saveNotificationMode('all', 1);
    assert.equal(await bell.locator('use').getAttribute('href'), '#icon-bell');
    assert.equal(await personCard.evaluate(card => card.classList.contains('has-quiet-unread')), false);
    assert.equal(await page.locator('[data-action="call"]').isVisible(), true);
    if (mobile) {
      const normalRow = page.locator('.message-row').filter({ hasText: fixtures.news.body }).last();
      assert.equal(await normalRow.locator('.feed-publication').count(), 0);
      await normalRow.scrollIntoViewIfNeeded();
      const point = await normalRow.locator('.message-body').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      assert.ok(await normalRow.evaluate((row, {x,y}) => row.contains(document.elementFromPoint(x,y)), point),
        'The notification settings confirmation must leave the last message available for swipe reply');
      await touchSwipe(point, -80);
      await page.waitForFunction(() => !document.querySelector('[data-replying]').hidden);
      assert.equal(await input.evaluate(node=>node.value), draft, 'Ordinary swipe reply retains its existing draft.');
      await page.locator('[data-action="cancel-reply"]').click();
    }
    const sent = page.waitForResponse(result => result.request().method() === 'POST'
      && result.url().endsWith('/api/chats/1/messages'));
    await page.locator('[data-action="send"]').click();
    assert.equal((await sent).status(), 201);
    await page.waitForFunction(() => document.querySelector('[data-message-input]').value === '');
    assert.equal((await getHistory(1)).messages.filter(message => message.body === draft).length, 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await capture('ordinary-chat');
    assert.deepEqual(report.errors, []);
    report.scenarios.push({ name, width, height, optIn: true, readOnly: true,
      reactions: true, forwardOut: true, ordinaryDraftAndSend: true,
      feedNotificationControls: true, personalNotificationControls: true, mutedPreferencePersists: true, mutedIncomingSilent: true,
      feedsOnlyByDefault: true, chatListChoicePersists: true, quietUnreadInBothThemes: true, mutedPersonSilent: true,
      localMediaViewer: true, textScale200: mobile ? true : null,
      feedSwipeBlocked: mobile ? true : null, normalSwipePreserved: mobile ? true : null,
      mobileBackPreserved: mobile ? true : null, composerMutationsIntoFeeds: feedMutation });
    console.log(`${name}: feed catalog, subscriptions, read-only, reaction, forward-out and ordinary draft/send passed`);
    await context.close();
    currentPage = null;
  }
} catch (error) {
  report.failure = error.stack || String(error);
  if (currentPage && !currentPage.isClosed()) {
    await currentPage.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  const stopped = new Promise(done => server.once('exit', done));
  server.stdin.end();
  await Promise.race([stopped, delay(5000)]);
  if (server.exitCode === null) server.kill();
  console.log(output);
}
