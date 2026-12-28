// Isolated account UI acceptance: never runs against a user's database or VPS.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const root = process.cwd(), output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root, 'output/ui-audit'), `account-security-${Date.now()}`);
mkdirSync(output, {recursive: true});
const socket = createServer(); await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port; await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const env = {...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_DEMO_MODE: '0', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0', TAKT_FEEDS_POLLING_ENABLED: '0',
  TAKT_HOST: '127.0.0.1', PORT: String(port), TAKT_SECRET_KEY: 'isolated-account-audit',
  TAKT_ADMIN_IDS:'2', TAKT_SERVICE_MODERATOR_IDS: '1', TAKT_FCM_SERVICE_ACCOUNT_B64: '', TAKT_VAPID_PRIVATE_KEY: '', TAKT_ALERT_WEBHOOK_URL: ''};
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd: root, env, stdio: ['pipe', log, log], windowsHide: true});
closeSync(log);
const report = {scenarios: [], errors: []}; let browser;
try {
  for (let index = 0; index < 100; index++) {
    assert.equal(server.exitCode, null);
    try { if ((await fetch(base + '/api/version')).ok) break; } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844]]) {
    const context = await browser.newContext({viewport: {width, height}, isMobile: width < 821, hasTouch: width < 821, serviceWorkers: 'block'});
    const username = `account_${name}`, password = 'initial-password';
    let auth = await (await context.request.post(base + '/api/auth/register', {data: {username, display_name: `Account ${name}`, password}})).json();
    assert.ok(auth.csrf_token);
    const page = await context.newPage(); page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(base); await page.waitForSelector('.takt-app:not(.is-locked):not(.is-booting)', {timeout: 15000}).catch(async () => {
      await page.waitForFunction(() => !document.querySelector('[data-auth-dialog]').open);
    });
    assert.equal(await page.evaluate(()=>Boolean(window.TaktAccountUI)),false,'Optional account code must not block startup');
    // The settings menu may prefetch the optional module. Hold the fault
    // through the first explicit attempt, then allow a real user retry.
    let failAccountLoad = true;
    await page.route('**/js/account-security.js*', async route => {
      if (failAccountLoad) await route.abort();
      else await route.continue();
    });
    const open = async () => {
      if (width > 820) await page.locator('[data-action="profile"]').click();
      await page.locator('[data-action="settings"]:visible').first().click();
      await page.locator('[data-action="account-security"]').click();
      await page.getByText('Не удалось загрузить настройки. Повторите попытку.',{exact:true}).waitFor();
      assert.equal(await page.locator('[data-settings-dialog]').isVisible(), true);
      failAccountLoad = false;
      await page.locator('[data-action="account-security"]').click();
      await page.getByRole('button', {name: 'Код восстановления', exact: false}).waitFor();
      await page.waitForTimeout(350);
    };
    await open();
    assert.equal(await page.locator('[data-account-security-dialog]').evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
    assert.equal(await page.locator('.account-security-row.danger-action').evaluate(node => getComputedStyle(node).color), 'rgb(255, 154, 170)', 'Dark theme must keep the account removal action legible');
    await page.screenshot({path: resolve(output, `${name}-security.png`)});
    if (name === 'desktop') {
      const peer = await browser.newContext();
      const peerAuth = await (await peer.request.post(base + '/api/auth/register', {data: {username:'report_sender',display_name:'Report sender',password:'peer-password'}})).json();
      const chat = await (await context.request.post(base + '/api/chats', {headers:{'X-CSRF-Token':auth.csrf_token},data:{kind:'direct',usernames:['report_sender']}})).json();
      const message = await (await peer.request.post(`${base}/api/chats/${chat.chat.id}/messages`, {headers:{'X-CSRF-Token':peerAuth.csrf_token},data:{body:'Suspicious message <script>not executable</script>'}})).json();
      const submitted = await context.request.post(`${base}/api/messages/${message.message.id}/reports`, {headers:{'X-CSRF-Token':auth.csrf_token},data:{reason:'spam',details:'Review test'}});
      assert.equal(submitted.status(),201);
      await page.getByRole('button',{name:'Мои жалобы',exact:false}).click();
      await page.getByText('Ожидает рассмотрения',{exact:true}).waitFor();
      await page.getByRole('button',{name:'← Безопасность',exact:true}).click();
      await page.getByRole('button',{name:'Модерация сервиса',exact:false}).click();
      await page.getByLabel('Модерация сервиса',{exact:true}).getByText('Suspicious message <script>not executable</script>',{exact:true}).waitFor();
      await page.screenshot({path:resolve(output,'desktop-moderation.png')});
      await page.getByRole('button',{name:'Удалить сообщение',exact:true}).click();
      await page.locator('[data-confirm-accept]').click();
      await page.getByText('Сообщение удалено',{exact:true}).waitFor();
      await page.getByRole('button',{name:'← Безопасность',exact:true}).click();
      // The reporter and the administrator have separate cookies, CSRF tokens and roles.
      const account = page.locator('[data-account-security-dialog]');
      await account.getByRole('button',{name:/Мои обращения/}).click();
      await account.getByRole('button',{name:'Написать',exact:true}).click();
      const issue = 'Support audit fixture', response = 'Проверили обращение.\nПопробуйте ещё раз.', internal = 'Admin note only';
      await account.locator('.support-form textarea').fill(issue);
      await account.locator('.support-form [type=submit]').click();
      await account.getByText(/Обращение принято/).waitFor();
      const consolePage = await peer.newPage();
      consolePage.on('pageerror',error=>report.errors.push(error.message));
      await consolePage.goto(base+'/admin');
      const card = consolePage.locator('article').filter({hasText:issue});
      await card.locator('summary').click();
      await card.locator('.support-private textarea').fill(internal);
      await card.locator('select').selectOption('in_progress');
      await card.getByRole('button',{name:'Сохранить',exact:true}).click();
      await consolePage.getByText('Изменения сохранены',{exact:true}).waitFor();
      await card.locator('summary').click();
      await card.getByRole('button',{name:'Ответить автору',exact:true}).click();
      await card.locator('[name=reply]').fill(response);
      consolePage.once('dialog',d=>d.accept());
      await card.getByRole('button',{name:'Отправить ответ и закрыть',exact:true}).click();
      await card.locator('.support-published').waitFor();
      await card.locator('summary').click();
      await card.getByText(internal,{exact:true}).waitFor();
      assert.equal(await card.locator('[name=reply]').count(),0);
      await page.bringToFront();
      await account.getByRole('button',{name:'Мои обращения',exact:true}).click();
      const reply = account.locator('.support-ticket-reply p');
      await reply.waitFor();
      assert.equal(await reply.textContent(),response);
      assert.ok(!(await account.textContent()).includes(internal));
      await account.locator('[data-security-tab="security"]').click();
      report.supportReplies = {submitted:true, answered:true, notePrivate:true};
      await peer.close();
    }
    await page.getByRole('button', {name: 'Код восстановления', exact: false}).click();
    await page.locator('[data-account-recovery-form] [name="current_password"]').fill(password);
    await page.getByRole('button', {name: 'Создать код', exact: true}).click();
    const code = await page.locator('.account-recovery-code').inputValue();
    assert.match(code, /^[A-F0-9]{8}(?:-[A-F0-9]{8}){7}$/);
    const stored = await page.evaluate(() => JSON.stringify({...localStorage}));
    assert.ok(!stored.includes(code), 'Recovery code must never be persisted');
    await page.getByRole('button', {name: 'Я сохранил код', exact: true}).click();
    assert.equal(await page.locator('.account-recovery-code').count(), 0);
    await page.getByRole('button', {name: 'Пароль Такта. Сменить пароль', exact: false}).click();
    const form = page.locator('[data-account-password-form]');
    await form.locator('[name="current_password"]').fill('wrong-password');
    await form.locator('[name="new_password"]').fill('changed-password');
    await form.locator('[name="repeat_password"]').fill('changed-password');
    await page.getByRole('button', {name: 'Сохранить пароль', exact: true}).click();
    await page.getByText('Подтвердите текущий пароль', {exact: true}).waitFor();
    await form.locator('[name="current_password"]').fill(password);
    await page.getByRole('button', {name: 'Сохранить пароль', exact: true}).click();
    await page.getByText('Пароль изменён. Другие сеансы завершены. Создайте новый код восстановления.', {exact: true}).waitFor();
    // A second mutation proves the new CSRF token reached the common request layer.
    await page.getByRole('button', {name: 'Код восстановления', exact: false}).click();
    await page.locator('[data-account-recovery-form] [name="current_password"]').fill('changed-password');
    await page.getByRole('button', {name: 'Создать код', exact: true}).click();
    const recovery = await page.locator('.account-recovery-code').inputValue();
    await page.getByRole('button', {name: 'Я сохранил код', exact: true}).click();
    await page.getByRole('button', {name: 'Мои жалобы', exact: false}).click();
    await page.getByText(name === 'desktop' ? 'Сообщение удалено' : 'Жалоб пока нет', {exact: true}).waitFor();
    await page.locator('[data-account-security-dialog] .security-close').click();
    // A clean browser must recover via the visible login form, not an API shortcut.
    const recovered = await browser.newContext({viewport: {width, height}, isMobile: width < 821, hasTouch: width < 821, serviceWorkers: 'block'});
    const login = await recovered.newPage(); login.on('pageerror', error => report.errors.push(error.message));
    await login.goto(base); await login.locator('[data-auth-recover-link]').click();
    await login.locator('[data-auth-form] [name="username"]').fill(username);
    await login.locator('[data-auth-form] [name="password"]').fill('recovered-password');
    await login.locator('[name="recovery_code"]').fill(recovery);
    await login.screenshot({path: resolve(output, `${name}-recover.png`)});
    await login.locator('[data-auth-submit]').click();
    await login.waitForFunction(() => !document.querySelector('[data-auth-dialog]').open);
    if (width > 820) await login.locator('[data-action="profile"]').click();
    await login.locator('[data-action="settings"]:visible').first().click(); await login.locator('[data-action="account-security"]').click();
    await login.getByRole('button', {name: 'Удалить аккаунт Действие нельзя отменить', exact: false}).click();
    await login.locator('[data-account-delete-form] [name="confirmation"]').fill(username);
    await login.locator('[data-account-delete-form] [name="current_password"]').fill('recovered-password');
    await login.waitForFunction(() => Number(localStorage.getItem('takt.startup.account.v1')) > 0);
    const deletedUserId = await login.evaluate(() => Number(localStorage.getItem('takt.startup.account.v1')));
    assert.equal(await login.locator('[data-account-security-dialog]').evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
    await login.evaluate(async (id) => {
      const ownKey = id + ':998';
      localStorage.setItem('takt.composer.text.' + ownKey, JSON.stringify({ userId: id, body: 'Deleted account draft' }));
      localStorage.setItem('takt.composer.text.999:999', JSON.stringify({userId:999,body:'Other account draft'}));
      const db = await new Promise((resolve, reject) => { const request = indexedDB.open('takt-composer'); request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error); });
      const transaction = db.transaction('drafts','readwrite');
      transaction.objectStore('drafts').put({key:'999:999',userId:999,chatId:999,body:'Other account draft'});
      transaction.objectStore('drafts').put({ key: ownKey, userId: id, chatId: 998, body: 'Deleted account draft' });
      await new Promise((resolve,reject)=>{transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error);}); db.close();
      const startup = await new Promise(resolve => { const request=indexedDB.open('takt-startup');request.onsuccess=()=>resolve(request.result); });
      const saved = startup.transaction('accounts','readwrite');
      saved.objectStore('accounts').put({current_user:{id:999},chats:[]},999);
      await new Promise((resolve,reject)=>{saved.oncomplete=resolve;saved.onerror=()=>reject(saved.error);}); startup.close();
    }, deletedUserId);
    await login.screenshot({path: resolve(output, `${name}-delete.png`)});
    await login.getByRole('button', {name: 'Удалить мой аккаунт', exact: true}).click();
    await login.locator('[data-confirm-cancel]').click();
    assert.equal((await recovered.request.get(base + '/api/account/security')).status(), 200, 'Cancel must preserve the account');
    await login.getByRole('button', {name: 'Удалить мой аккаунт', exact: true}).click();
    await login.locator('[data-confirm-accept]').click();
    await login.locator('[data-auth-dialog][open]').waitFor({state:'visible'});
    assert.equal((await recovered.request.get(base + '/api/account/security')).status(), 401);
    const retained = await login.evaluate(async (id) => {
      const db = await new Promise(resolve => { const request=indexedDB.open('takt-composer');request.onsuccess=()=>resolve(request.result); });
      const record = await new Promise(resolve => { const request=db.transaction('drafts').objectStore('drafts').get('999:999');request.onsuccess=()=>resolve(request.result); });
      const ownKey = id + ':998';
      const deleted = await new Promise(resolve => {
        const request = db.transaction('drafts').objectStore('drafts').get(ownKey);
        request.onsuccess = () => resolve(request.result);
      });
      db.close();
      return { body: record?.body, journal: localStorage.getItem('takt.composer.text.999:999'),
        deleted: Boolean(deleted), deletedJournal: localStorage.getItem('takt.composer.text.' + ownKey) };
    }, deletedUserId);
    assert.equal(retained.body,'Other account draft'); assert.ok(retained.journal);
    assert.equal(retained.deleted, false);
    assert.equal(retained.deletedJournal, null);
    const startupRetained = await login.evaluate(async () => {
      const db = await new Promise(resolve => { const request=indexedDB.open('takt-startup');request.onsuccess=()=>resolve(request.result); });
      const keys = await new Promise(resolve => { const request=db.transaction('accounts').objectStore('accounts').getAllKeys();request.onsuccess=()=>resolve(request.result); });
      db.close(); return {keys, marker:localStorage.getItem('takt.startup.account.v1')};
    });
    assert.equal(startupRetained.keys.includes(deletedUserId),false);
    assert.ok(startupRetained.keys.includes(999));
    assert.equal(startupRetained.marker,null);
    report.scenarios.push({name, passwordChange: true, freshCsrf: true, recovery: true, deletionCancel: true, deletion: true, startupSnapshotErased:true, otherAccountCacheRetained:true});
    await recovered.close(); await context.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) { report.errors.push(error.stack || String(error)); process.exitCode = 1; }
finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close(); server.kill(); console.log(JSON.stringify({output, ...report}, null, 2));
}
