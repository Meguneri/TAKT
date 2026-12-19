// Complete messenger UI and real registration API with an Android bridge stub.
// No production account, database, Firebase credentials or phone is involved.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync, readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'output/ui-audit', `native-notifications-${Date.now()}`);
mkdirSync(output, {recursive: true});
const port = await new Promise(done => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => {const port = socket.address().port; socket.close(() => done(port));});
});
const base = `http://127.0.0.1:${port}/`;
const env = {...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PYTHONIOENCODING: 'utf-8', PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0',
  TAKT_COOKIE_SECURE: '0', TAKT_HOST: '127.0.0.1', TAKT_SECRET_KEY: 'isolated-notification-audit-secret',
  TAKT_FEEDS_ENABLED: '1', TAKT_FEEDS_POLLING_ENABLED: '0', TAKT_VAPID_PUBLIC_KEY: '',
  TAKT_VAPID_PRIVATE_KEY: '', TAKT_FCM_SERVICE_ACCOUNT_B64: '',
  TAKT_ALERT_WEBHOOK_URL: '', TAKT_ALERT_WEBHOOK_TOKEN: ''};
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), [resolve(root, 'scripts/run-native-notifications-audit-server.py')],
  {cwd: root, env, stdio: ['pipe', log, log], windowsHide: true});
closeSync(log);
const report = {output, physicalDevice: false, provider: 'isolated sink', scenarios: [], errors: []};
let browser, page;
const pause = ms => new Promise(done => setTimeout(done, ms));
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {ready = (await fetch(base + 'api/version')).ok;} catch {}
    if (ready) break;
    assert.equal(server.exitCode, null, 'The isolated audit server exited');
    await pause(100);
  }
  assert.equal(ready, true);
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for (const [name, width, height] of [['android-mobile', 390, 844], ['android-wide', 900, 700]]) {
    const context = await browser.newContext({viewport: {width, height}, isMobile: true, hasTouch: true,
      serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'});
    context.setDefaultTimeout(10000);
    const device = `android-audit-${name}-0123456789`;
    const login = await context.request.post(base + 'api/auth/demo', {headers: {'X-Takt-Device-Id': device}});
    assert.equal(login.status(), 200);
    const session = await login.json();
    const csrf = {'X-CSRF-Token': session.csrf_token, 'X-Takt-Device-Id': device, 'X-Takt-Features': 'feeds-v1'};
    const state = await (await context.request.get(base + 'api/state', {headers: csrf})).json();
    const userId = state.current_user.id;
    await context.addInitScript(({device}) => {
      localStorage.setItem('takt.device.id', device);
      if (!localStorage.getItem('takt.native-notifications')) localStorage.setItem('takt.native-notifications', 'off');
      localStorage.setItem('takt.native-notification-prompted-v2', 'yes');
      window.__nativeNotificationAudit = {permission: localStorage.getItem('fixture.native-permission') || 'prompt', permissionRequests: 0, tokens: 0,
        remembered: [], cleared: 0, registeredUser: '', token: 'fcm:isolated-browser-audit-' + device + 'A'.repeat(64)};
      window.TaktAppUpdates = {getState: () => JSON.stringify({installed_version: '0.8.131', status: 'current'})};
      window.TaktFirebasePush = {
        isConfigured: () => true, canPostNotifications: () => window.__nativeNotificationAudit.permission === 'granted',
        supportsReadSync: () => true, setVisibleConversation: () => true,
        getQuietForeground: () => localStorage.getItem('fixture.quiet') === 'yes',
        setQuietForeground: on => { localStorage.setItem('fixture.quiet', on ? 'yes' : 'no'); return true; },
        requestToken: () => {
          const audit = window.__nativeNotificationAudit; audit.tokens++;
          setTimeout(() => window.dispatchEvent(new CustomEvent('takt-fcm-token', {detail: {token: audit.token}})), 20);
          return true;
        },
        rememberRegistration: (deviceId, token, key, recipient) => {
          const audit = window.__nativeNotificationAudit;
          if (deviceId !== device || token !== audit.token || key.length < 32 || !/^\d+$/.test(recipient)) return false;
          audit.registeredUser = recipient; audit.remembered.push({deviceId, recipient}); return true;
        },
        clearRegistration: () => {const audit = window.__nativeNotificationAudit; audit.cleared++; audit.registeredUser = ''; return true;},
        consumePendingChatId: () => '',
      };
      window.__TAURI__ = {core: {invoke: async command => {
        const audit = window.__nativeNotificationAudit;
        if (command === 'native_notification_permission') return audit.permission;
        if (command === 'request_native_notification_permission') {audit.permissionRequests++; audit.permission = 'granted'; localStorage.setItem('fixture.native-permission', 'granted'); return 'granted';}
        return null;
      }}};
    }, {device});
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    // Optional historical bundle is used only to prove a regression before a
    // fix; it never changes the fixture server or checked-out production code.
    if (process.env.TAKT_NOTIFICATION_AUDIT_SOURCE) {
      const historical = readFileSync(resolve(process.env.TAKT_NOTIFICATION_AUDIT_SOURCE), 'utf8');
      await page.route('**/static/js/messenger.js?*', route => route.fulfill({contentType: 'application/javascript', body: historical}));
    }
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('is-initializing'));
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.locator('[data-chat-notifications]').click();
    const quiet = page.locator('[data-quiet-foreground]');
    await quiet.waitFor();
    assert.equal(await quiet.isChecked(), false, 'the desktop behaviour stays opt-in on Android');
    await quiet.check();
    assert.equal(await page.evaluate(() => window.TaktFirebasePush.getQuietForeground()), true);
    assert.equal(await page.evaluate(() => window.__nativeNotificationAudit.permissionRequests), 0);
    const status = page.locator('[data-notification-status]');
    const toggle = page.locator('[data-notification-toggle]');
    // Permission is already available to enable: an OS-blocked channel uses
    // the separate denied state, which existing permission unit tests cover.
    await page.evaluate(() => {window.__nativeNotificationAudit.permission = 'granted'; localStorage.setItem('fixture.native-permission', 'granted');});
    await page.locator('[data-action="close-notifications"]').click();
    await page.locator('[data-chat-notifications]').click();
    await page.waitForFunction(() => document.querySelector('[data-notification-status]').dataset.state === 'disabled');
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('[data-notification-status]').dataset.state === 'enabled');
    assert.equal(await page.locator('[data-notification-test]').isEnabled(), true);
    const snapshot = async () => (await context.request.get(base + '__audit/native-notifications')).json();
    assert.ok((await snapshot()).registrations.some(item => item.user_id === userId && item.device_id === device && item.read_sync === 1));
    assert.equal(await page.evaluate(() => window.__nativeNotificationAudit.registeredUser), String(userId));
    assert.equal(await page.evaluate(() => localStorage.getItem('takt.native-notifications')), 'on');
    const [testResponse] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/push/native/test'),
      page.locator('[data-notification-test]').click(),
    ]);
    assert.equal(testResponse.status(), 200);
    let captured = await snapshot();
    assert.equal(captured.sent.at(-1).force_show, 'true');
    assert.equal(captured.sent.at(-1).user_id, userId, 'The test push must pass the real Android account policy');
    await page.waitForFunction(() => !document.querySelector('[data-toast].is-visible'));
    assert.equal(await quiet.isChecked(), true, 'an explicit test must not change foreground preferences');
    await page.screenshot({path: resolve(output, `${name}-enabled.png`)});
    await quiet.uncheck();
    assert.equal(await page.evaluate(() => window.TaktFirebasePush.getQuietForeground()), false);
    const sender = await browser.newContext({serviceWorkers: 'block'});
    const senderLogin = await sender.request.post(base + 'api/auth/login', {data: {username: 'anton', password: 'demo12345'}});
    assert.equal(senderLogin.status(), 200);
    const senderHeaders = {'X-CSRF-Token': (await senderLogin.json()).csrf_token};
    const send = async body => {
      const result = await sender.request.post(base + 'api/chats/1/messages', {headers: senderHeaders, data: {body, client_id: `${name}-${body}`}});
      assert.equal(result.status(), 201);
      return (await result.json()).message;
    };
    const waitForPush = async body => {
      for (let attempt = 0; attempt < 50; attempt++) {
        const found = (await snapshot()).sent.filter(item => item.user_id === userId && item.body === body);
        if (found.length) return found;
        await pause(50);
      }
      assert.fail(`No isolated provider delivery for ${body}`);
    };
    const directBody = `${name} ordinary direct after enable`;
    await send(directBody); assert.ok((await waitForPush(directBody)).every(item => item.chat_id === 1));
    const openNotifications = async () => {
      if (!await page.locator('[data-notifications-dialog]').evaluate(dialog => dialog.open)) {
        await page.locator('[data-chat-notifications]').click();
      }
      await page.waitForFunction(() => ['enabled', 'disabled'].includes(document.querySelector('[data-notification-status]').dataset.state));
    };
    const savePreferences = async mode => {
      await openNotifications();
      await page.locator('[data-chat-notification-mode]').selectOption(mode);
      const [response] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'PATCH'
          && new URL(response.url()).pathname === '/api/notifications/settings'),
        page.locator('[data-save-notification-settings]').click(),
      ]);
      assert.equal(response.status(), 200);
      const preferences = await (await context.request.get(base + 'api/notifications/settings?chat_id=1')).json();
      assert.equal(preferences.chat.mode, mode);
      await page.waitForFunction(() => !document.querySelector('[data-notifications-dialog]').open);
    };
    await savePreferences('muted');
    const mutedBody = `${name} muted personal`;
    await send(mutedBody); await pause(400);
    assert.equal((await snapshot()).sent.some(item => item.user_id === userId && item.body === mutedBody), false);
    assert.ok((await snapshot()).registrations.some(item => item.device_id === device));
    const feed = await context.request.post(base + 'api/feeds/news/subscribe', {headers: csrf, data: {}});
    assert.equal(feed.status(), 200); assert.equal((await feed.json()).chat.notification_mode, 'muted');
    const feedBody = `${name} muted feed`;
    assert.equal((await context.request.post(base + '__audit/feed-publication', {data: {key: 'news', body: feedBody}})).status(), 200);
    assert.equal((await snapshot()).sent.some(item => item.user_id === userId && item.body === feedBody), false);
    await savePreferences('all');
    // Keep the same unread condition as the initial delivery check. Saving
    // preferences closes the dialog; an exposed chat can mark the message
    // read before the durable push worker runs, correctly cancelling its push.
    await openNotifications();
    const restoredBody = `${name} ordinary direct after unmute`;
    await send(restoredBody); await waitForPush(restoredBody);
    await openNotifications();
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('[data-notification-status]').dataset.state === 'disabled');
    assert.equal((await snapshot()).registrations.some(item => item.device_id === device), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('takt.native-fcm-token')), null);
    assert.equal(await page.evaluate(() => window.__nativeNotificationAudit.registeredUser), '');
    await toggle.click();
    await page.waitForFunction(() => document.querySelector('[data-notification-status]').dataset.state === 'enabled');
    assert.ok((await snapshot()).registrations.some(item => item.device_id === device && item.user_id === userId));
    await page.locator('[data-action="close-notifications"]').click();
    // Recreate the WebView and bridge while preserving its existing preference.
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('.messenger-app').classList.contains('is-initializing')
      && window.__nativeNotificationAudit.remembered.length === 1);
    assert.ok((await snapshot()).registrations.some(item => item.device_id === device && item.user_id === userId));
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.locator('[data-chat-notifications]').click();
    await page.waitForFunction(() => document.querySelector('[data-notification-status]').dataset.state === 'enabled');
    await sender.close();
    report.scenarios.push({name, enabledFromRealClick: true, authenticatedRegistration: true,
      nativeRecipientRemembered: true, testPushRecipient: true, ordinaryDirect: true,
      personalMutePreservesRegistration: true, feedSilent: true, unmuteDelivery: true,
      enableDisableEnable: true, startupRegistration: true, status: await status.getAttribute('data-state')});
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = String(error.stack || error);
  if (page) {report.status = await page.locator('[data-notification-status]').innerText().catch(() => ''); await page.screenshot({path: resolve(output, 'failure.png')}).catch(() => {});}
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  server.stdin.end();
  await new Promise(done => server.exitCode !== null ? done() : server.once('exit', done));
  console.log(resolve(output, 'report.json'));
}
