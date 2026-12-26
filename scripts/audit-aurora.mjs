// Exercise the actual wallpaper picker and chat on a new, loopback-only demo server.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser, resolveAuditPython} from './audit-python.mjs';
import {settleAuditLayout} from './audit-layout-settled.mjs';
import {setAuditAppearance} from './audit-appearance.mjs';

const root = process.cwd();
const audits = resolve(root, 'output/ui-audit');
mkdirSync(audits, {recursive:true});
const output = mkdtempSync(resolve(audits, `aurora-${Date.now()}-`));
const port = await new Promise((done, reject) => {
  const socket = createServer().once('error', reject);
  socket.listen(0, '127.0.0.1', () => {
    const {port} = socket.address();
    socket.close(() => done(port));
  });
});
const base = `http://127.0.0.1:${port}`;
const env = {
  ...process.env, PYTHONIOENCODING:'utf-8', TAKT_AUDIT_FIXTURE:output,
  TAKT_DATABASE:resolve(output, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),
  TAKT_BACKUP_FOLDER:resolve(output,'backups'), TAKT_PRIVATE_DOWNLOAD_FOLDER:resolve(output,'downloads'),
  TAKT_HOST:'127.0.0.1', PORT:String(port), TAKT_DEMO_MODE:'1', TAKT_PRODUCTION:'0',
  TAKT_COOKIE_SECURE:'0', TAKT_SECRET_KEY:'isolated-aurora-audit', TAKT_FEEDS_ENABLED:'0',
  TAKT_FEEDS_POLLING_ENABLED:'0', TAKT_FCM_SERVICE_ACCOUNT_B64:'', TAKT_FCM_SERVICE_ACCOUNT_JSON:'',
  TAKT_FCM_SERVICE_ACCOUNT_FILE:'', TAKT_VAPID_PUBLIC_KEY:'', TAKT_VAPID_PRIVATE_KEY:'',
  TAKT_ALERT_WEBHOOK_URL:'', TAKT_AI_SERVICE_URL:'', GIPHY_API_KEY:''
};
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['-B', 'scripts/run-audit-server.py'],
  {cwd:root, env, stdio:['pipe',log,log], windowsHide:true});
closeSync(log);
const report = {scenarios:[], errors:[]};
let browser, page;

// Downsample a real frame to check that the scene rendered and changes over time.
function sampleFrame(selector = 'canvas.aurora-wallpaper') {
  const scene = document.querySelector(selector);
  if (!scene?.width || !scene.height) return '';
  const sample = document.createElement('canvas');
  sample.width = 96;
  sample.height = 54;
  const ctx = sample.getContext('2d');
  ctx.drawImage(scene, 0, 0, 96, 54);
  const pixels = ctx.getImageData(0,0,96,54).data;
  return new Set(new Uint32Array(pixels.buffer)).size > 40 ? String.fromCharCode(...pixels) : '';
}

// Use the actual menu, transport and outbox. Do not seed a saved flag in the
// DOM. A second device has to see the same private copy after a fresh read.
async function exerciseShortcuts(context, mobile, message, editor) {
  const id = await message.evaluate(node => Number(node.closest('.message-row').dataset.messageId));
  const menu = page.locator('[data-message-menu]');
  const save = menu.locator('[data-action="menu-save"]:enabled');
  const activate = button => mobile ? button.tap() : button.click();
  const openMenu = async () => {
    if (mobile) await message.tap(); else await message.click({button:'right'});
    await menu.waitFor();
    await save.waitFor();
  };
  const status = async () => {
    const response = await context.request.get(base + '/api/messages/' + id + '/saved');
    assert.equal(response.status(), 200);
    assert.match(response.headers()['cache-control'], /no-store/);
    return (await response.json()).copy_id;
  };
  const write = async (control, suffix, method) => {
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/messages/' + id + '/' + suffix
      && response.request().method() === method);
    await activate(control);
    const response = await saved;
    assert.ok(response.ok(), suffix + ' returned ' + response.status());
    await menu.waitFor({state:'hidden'});
  };
  const draft = 'Вернуться к черновику';
  await activate(editor);
  await page.keyboard.insertText(draft);
  await editor.blur();
  await openMenu();
  assert.equal(await save.textContent(), 'Добавить в избранное');
  await write(save, 'forward', 'POST');
  const first = await status();
  assert.ok(first > 0 && id !== first);
  await openMenu();
  assert.equal(await save.textContent(), 'Удалить из избранного');
  await write(save, 'saved', 'DELETE');
  assert.equal(await status(), null);
  assert.equal(await editor.evaluate(node => node.value), draft);
  await openMenu();
  assert.equal(await save.textContent(), 'Добавить в избранное');
  const options = menu.locator('[data-message-reaction]');
  const choices = await options.evaluateAll(nodes => nodes.map(node=>node.dataset.messageReaction));
  assert.deepEqual(choices,['❤️','👎','👍','🌚','🔥','🥰','👏','😂','😮','😢','🙏','🎯','🙌','🤝','🗑️']);
  const original = await message.innerText();
  const badge = page.locator('.message-row[data-message-id="' + id + '"] .message-reaction.is-single.is-mine');
  for (const [index,emoji] of choices.entries()) {
    if (index) await openMenu();
    const option = options.nth(index);
    if (!await option.isVisible()) await activate(menu.locator(mobile ? '[data-menu-reactions]' : '[data-message-action="more-reactions"]'));
    assert.equal(await option.getAttribute('aria-pressed'), 'false');
    await write(option, 'reactions', 'PUT');
    await badge.waitFor();
    assert.equal(await badge.getAttribute('data-message-reaction'), emoji);
    const box = await badge.boundingBox();
    // A fractionally scrolled message can have subpixel bounding-box rounding.
    const diameter = mobile ? 44 : 28;
    assert.ok(Math.abs(box.width - diameter) < .01 && Math.abs(box.height - diameter) < .01, JSON.stringify(box));
    if (index%2) {
      await openMenu();
      if (!await option.isVisible()) await activate(menu.locator(mobile ? '[data-menu-reactions]' : '[data-message-action="more-reactions"]'));
      assert.equal(await option.getAttribute('aria-pressed'), 'true');
      await write(option, 'reactions', 'PUT');
    } else await write(badge, 'reactions', 'PUT');
    await badge.waitFor({state:'detached'});
    assert.equal(await message.innerText(), original);
  }
  assert.equal(await editor.evaluate(node => node.value), draft);
  await activate(editor);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await editor.blur();
}

async function auditDevice(name, width, height) {
  const mobile = width < 821;
  const context = await browser.newContext({
    viewport:{width,height}, isMobile:mobile, hasTouch:mobile, deviceScaleFactor:mobile ? 2 : 1,
    serviceWorkers:'block', reducedMotion:'no-preference'
  });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await context.routeWebSocket(url => url.host !== new URL(base).host, ws => ws.close());
  const login = await context.request.post(base + '/api/auth/demo', {maxRedirects:0});
  assert.equal(login.status(), 200);
  // Seed the account so the first-run preference migration is not a device write.
  const seed = await setAuditAppearance(context, base, (await login.json()).csrf_token, {theme:'dark', message_color:'auto'});
  assert.equal(seed.status(), 200);
  await context.addInitScript(() => {
    if (localStorage.getItem('takt.wallpaper.selected') === null) {
      localStorage.setItem('takt.wallpaper.rotate', 'false');
      localStorage.setItem('takt.wallpaper.selected', 'akali');
    }
  });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
  let accountWrites = 0;
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname === '/api/preferences/appearance') accountWrites++;
  });
  const dialog = page.locator('[data-settings-dialog]');
  const open = () => dialog.evaluate(node => { if (!node.open) node.showModal(); });
  const close = () => dialog.evaluate(node => node.close());
  const theme = async variant => {
    await page.locator(`[data-mobile-theme-choice="${variant}"]`).click();
    await page.waitForFunction(value => document.documentElement.dataset.themeVariant === value, variant);
  };
  const select = page.locator('[data-wallpaper-settings] select');
  const canvas = page.locator('canvas.aurora-wallpaper');
  const card = page.locator('.view-card[data-chat-id="1"]');
  const settle = () => settleAuditLayout(code => page.evaluate(code));
  const screenshot = file => page.screenshot({path:resolve(output, file + '.png')});
  const profile = page.locator('[data-peer-profile-dialog]');
  const openProfile = async () => {
    await page.locator('.chat-profile-trigger').click();
    await profile.waitFor();
    assert.ok(await profile.locator('[data-peer-profile-avatar]').isVisible());
  };
  const closeProfile = async () => {
    await profile.locator('[data-action="close-peer-profile"]').click();
    await profile.waitFor({state:'hidden'});
  };
  const cosmos = profile.locator('.peer-profile-cover > img');
  const coverSelect = dialog.locator('[data-profile-cover-choice]');
  const waves = dialog.locator('[data-call-waves]');
  const coverCanvas = '.peer-profile-cover > canvas';
  // Use only the call chooser. Never acquire media or place a real call.
  const call = page.locator('[data-call-dialog]');
  const avatar = call.locator('[data-call-avatar]');
  const openChooser = async () => {
    await page.locator('[data-action="call"]').click();
    await call.waitFor();
    assert.ok(await call.locator('[data-action="start-audio-call"]').isVisible());
    assert.ok(await call.locator('[data-action="start-video-call"]').isVisible());
    assert.ok(await avatar.isVisible());
  };
  const closeChooser = async () => {
    const stage = call.locator('.call-stage');
    await stage.evaluate(node => node.classList.add('has-video'));
    assert.equal(await avatar.isVisible(),false);
    assert.equal(await waveName(), 'none');
    await stage.evaluate(node => node.classList.remove('has-video'));
    await call.locator('[data-action="end-call"]').click();
    await call.waitFor({state:'hidden'});
  };
  const waveName = () => avatar.evaluate(node => getComputedStyle(node, '::before').animationName);
  const checkAkali = async () => {
    await canvas.waitFor({state:'detached'});
    const image = mobile
      ? await page.locator('.messenger-app').evaluate(node => getComputedStyle(node, '::before').backgroundImage)
      : await page.locator('body').evaluate(node => getComputedStyle(node).backgroundImage);
    assert.match(image, mobile ? /wallpaper-akali\.png/ : /kda-desktop-akali\.jpg/);
  };
  const sceneRequests = [];
  page.on('request', req => { if (new URL(req.url()).pathname.endsWith('/aurora-scene.js')) sceneRequests.push(req.url()); });
  await page.goto(base);
  await card.waitFor();
  assert.equal(sceneRequests.length, 0, 'Other themes must not load the renderer');
  await open();
  await page.locator('[data-appearance-scope]').selectOption('device');
  await theme('kda-firestar');
  assert.equal(await select.inputValue(), 'akali');
  await checkAkali();
  assert.equal(await select.locator('option[value="aurora"]').count(), 0);
  assert.equal(await page.locator('[data-wallpaper-settings] input').isChecked(), false);
  await theme('aurora');
  await close();
  await canvas.waitFor();
  await page.locator('canvas.aurora-wallpaper[data-painted]').waitFor();
  const priorCanvas = await canvas.elementHandle();
  await priorCanvas.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  const priorOpacity = await canvas.evaluate(el=>getComputedStyle(el).opacity);
  assert.ok(sceneRequests.length, 'Load the scene only on demand');
  await card.click();
  const message = page.locator('.message-row .message-body').last();
  await message.waitFor();
  await settle();
  assert.equal(await canvas.count(), 1);
  assert.ok(await priorCanvas.evaluate(el => el.matches('.messenger-app > canvas.aurora-wallpaper') && el.isConnected));
  assert.equal(await canvas.evaluate(el=>getComputedStyle(el).opacity), priorOpacity);
  assert.equal(await canvas.evaluate(node => getComputedStyle(node).pointerEvents), 'none');
  assert.equal(await canvas.getAttribute('aria-hidden'), 'true');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  const frame = await page.evaluate(sampleFrame);
  assert.ok(frame, 'Scene must contain a painted landscape');
  if (!mobile) await page.mouse.move(width * .9, height * .15, {steps:5});
  await delay(300);
  const next = await page.evaluate(sampleFrame);
  assert.ok(next && next !== frame, 'Expected a live scene after opening the chat');
  const editor = page.locator('[data-message-input]');
  if (mobile) await editor.tap(); else await editor.click();
  // The two contexts share a demo account and can receive one another's drafts.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('Проверка ввода');
  assert.equal(await editor.evaluate(node => node.value), 'Проверка ввода');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  assert.equal(await editor.evaluate(node => node.value), '');
  await editor.blur();
  await screenshot(name + '-chat');
  if (mobile) await message.tap(); else await message.click({button:'right'});
  await page.locator('[data-message-menu]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-message-menu]').waitFor({state:'hidden'});
  await exerciseShortcuts(context, mobile, message, editor);
  await openProfile();
  assert.ok(await cosmos.isVisible(), 'The current profile cover must remain the default');
  assert.match(await cosmos.getAttribute('src'), /cosmos-real-sky-fast\.jpg/);
  await closeProfile();
  await openChooser();
  assert.equal(await waveName(), 'none');
  await closeChooser();
  await open();
  assert.equal(await coverSelect.inputValue(), 'cosmos');
  assert.equal(await waves.isChecked(), false);
  await coverSelect.selectOption('aurora');
  assert.equal(await waves.isChecked(), false);
  await close();
  assert.equal(await page.locator(coverCanvas).count(), 0, 'No offscreen cover at startup');
  await openProfile();
  await page.locator(coverCanvas).waitFor();
  assert.equal(await cosmos.isVisible(), false);
  const portrait = await page.evaluate(sampleFrame, coverCanvas);
  assert.ok(portrait);
  await settle();
  await screenshot(name + '-profile');
  assert.equal(await page.evaluate(sampleFrame, coverCanvas), portrait, 'The cover must stay still');
  await closeProfile();
  await open();
  await waves.check();
  assert.equal(await coverSelect.inputValue(), 'aurora');
  await settle();
  await screenshot(name + '-appearance');
  await close();
  await openChooser();
  assert.equal(await waveName(), 'call-light-wave');
  await settle();
  await screenshot(name + '-waves');
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await waveName(), 'none', 'Respect reduced motion during a call');
  await closeChooser();
  await settle();
  const still = await page.evaluate(sampleFrame);
  await delay(250);
  assert.ok(still && still === await page.evaluate(sampleFrame), 'Reduced motion should stop the scene while retaining the landscape');
  await page.emulateMedia({reducedMotion:'no-preference'});
  if (!mobile) {
    await page.setViewportSize({width:3840, height:2160});
    await page.waitForFunction(() => {
      const scene = document.querySelector('canvas.aurora-wallpaper');
      return scene?.width === 3840 && scene.height === 2160;
    });
    await settle();
    await screenshot('desktop-4k-chat');
    await page.setViewportSize({width, height});
  }
  await open();
  await theme('graphite');
  await canvas.waitFor({state:'detached'});
  assert.equal(await coverSelect.inputValue(), 'aurora');
  assert.ok(await waves.isChecked());
  await coverSelect.selectOption('theme');
  await close();
  await openProfile();
  assert.equal(await cosmos.isVisible(), false);
  assert.equal(await page.locator(coverCanvas).isVisible(), false);
  await closeProfile();
  await open();
  await theme('kda-firestar');
  await close();
  await checkAkali();
  await page.reload();
  await card.waitFor();
  await checkAkali();
  const profiles = await page.evaluate(() => ['mobileWallpaper', 'desktopWallpaper'].map(key => document.documentElement.dataset[key]));
  assert.deepEqual(profiles, ['akali','akali']);
  await open();
  assert.equal(await select.inputValue(), 'akali');
  assert.equal(await coverSelect.inputValue(), 'theme');
  assert.ok(await waves.isChecked());
  await waves.uncheck();
  await coverSelect.selectOption('cosmos');
  await theme('aurora');
  await close();
  await canvas.waitFor();
  assert.equal(await canvas.count(), 1);
  await open();
  assert.equal(await page.locator('[data-wallpaper-settings]').isVisible(), false, 'KDA controls belong with KDA');
  assert.equal(await page.locator('[data-profile-call-appearance]').isVisible(), true);
  assert.equal(await select.inputValue(), 'akali', 'the theme must not change the KDA wallpaper');
  await close();
  await page.reload();
  await canvas.waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme-variant'), 'aurora');
  await open();
  await theme('kda-firestar');
  await close();
  await canvas.waitFor({state:'detached'});
  await checkAkali();
  assert.equal(accountWrites, 0);
  report.scenarios.push({name, profiles, liveFrame:true, reducedMotion:true, chatInput:true, messageMenu:true, savedToggle:true, reactionToggle:true, themeRestored:true, akaliRestored:true, profileCovers:true, callWaves:true, accountWrites});
  await context.close();
}

try {
  for (let i = 0; i < 150; i++) {
    assert.equal(server.exitCode, null, 'Fixture stopped. See server.log');
    if (await fetch(base + '/api/version', {redirect:'error'}).then(response => response.ok, () => false)) break;
    if (i === 149) assert.fail('Demo fixture never became ready');
    await delay(100);
  }
  browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  await auditDevice('desktop', 1440, 900);
  await auditDevice('mobile', 390, 844);
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({path:resolve(output, 'failure.png')}).catch(() => {});
  console.error(error.stack);
} finally {
  writeFileSync(resolve(output,'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  server.stdin.end();
  await new Promise(done => {
    if (server.exitCode !== null) return done();
    const timer = setTimeout(() => {server.kill(); done();}, 5000);
    server.once('exit', () => {clearTimeout(timer); done();});
  });
  console.log(resolve(output, 'report.json'));
}
