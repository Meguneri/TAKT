// Exercise outgoing, reply and Saved Messages feedback on a new, loopback-only demo server.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser, resolveAuditPython} from './audit-python.mjs';
import {settleAuditLayout} from './audit-layout-settled.mjs';

const root = process.cwd();
const audits = resolve(root, 'output/ui-audit');
mkdirSync(audits, {recursive:true});
const output = mkdtempSync(resolve(audits, `message-feedback-${Date.now()}-`));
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
  TAKT_COOKIE_SECURE:'0', TAKT_SECRET_KEY:'isolated-message-feedback-audit', TAKT_FEEDS_ENABLED:'0',
  TAKT_FEEDS_POLLING_ENABLED:'0', TAKT_FCM_SERVICE_ACCOUNT_B64:'', TAKT_FCM_SERVICE_ACCOUNT_JSON:'',
  TAKT_FCM_SERVICE_ACCOUNT_FILE:'', TAKT_VAPID_PUBLIC_KEY:'', TAKT_VAPID_PRIVATE_KEY:'',
  TAKT_ALERT_WEBHOOK_URL:'', TAKT_AI_SERVICE_URL:'', GIPHY_API_KEY:''
};
const python = resolveAuditPython(root);
const seeded = spawnSync(python, ['-B', 'scripts/seed-performance.py'], {cwd:root, env, encoding:'utf8'});
assert.equal(seeded.status, 0, seeded.stderr);
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, ['-B', 'scripts/run-audit-server.py'],
  {cwd:root, env, stdio:['pipe',log,log], windowsHide:true});
closeSync(log);
const report = {scenarios:[], errors:[]};
let browser, page;

// Capture short effects in the browser even if Playwright is busy receiving a response.
function observeFeedback() {
  window.feedback = {sends:[], flights:[], waves:[]};
  const sentRows = new WeakSet();
  window.feedback.detached = [];
  new MutationObserver(records => {
    for (const {removedNodes} of records) for (const row of removedNodes) {
      if (sentRows.has(row)) window.feedback.detached.push(row.dataset.messageBody);
    }
  }).observe(document.querySelector('.message-area'), {childList:true});
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    if (this.matches('.saved-card-wave')) {
      const card = this.closest('.view-card.is-saved');
      const avatar = card.querySelector('.avatar').getBoundingClientRect();
      const circle = this.getBoundingClientRect();
      window.feedback.waves.push({
        landed: !document.querySelector('.saved-message-flight'),
        centered: Math.abs(circle.left+circle.width/2-avatar.left-avatar.width/2)<2
          && Math.abs(circle.top+circle.height/2-avatar.top-avatar.height/2)<2,
        covers:circle.width/2 >= card.clientWidth - (avatar.left-card.getBoundingClientRect().left),
        clipped:getComputedStyle(this.parentElement).overflow === 'hidden',
      });
    }
    if (this.matches('.message-row.outgoing')) {
      sentRows.add(this);
      window.feedback.sends.push({body:this.dataset.messageBody, pending:this.classList.contains('is-pending'), duration:options.duration});
    }
    return animate.call(this, frames, options);
  };
  new MutationObserver(records => {
    for (const {addedNodes} of records) for (const node of addedNodes) {
      if (!node.matches?.('.saved-message-flight')) continue;
      const [flight] = node.getAnimations();
      const delta = new DOMMatrix(flight?.effect.getKeyframes().at(-1).transform);
      window.feedback.flights.push({
        hidden:node.getAttribute('aria-hidden'), icon:Boolean(node.querySelector('svg')),
        duration:flight?.effect.getTiming().duration,
        x:parseFloat(node.style.left) + node.offsetWidth / 2 + delta.m41,
        y:parseFloat(node.style.top) + node.offsetHeight / 2 + delta.m42
      });
    }
  }).observe(document.body, {childList:true});
}

async function auditDevice(name, width, height) {
  const mobile = width < 821;
  // Give each viewport a first send after a gap, including a date change.
  const aged = spawnSync(python, ['-B', '-c', `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("UPDATE messages SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-2 days') WHERE chat_id = 1")
`, env.TAKT_DATABASE], {encoding:'utf8'});
  assert.equal(aged.status, 0, aged.stderr);
  const context = await browser.newContext({
    viewport:{width,height}, isMobile:mobile, hasTouch:mobile, deviceScaleFactor:mobile ? 2 : 1,
    serviceWorkers:'block', reducedMotion:'no-preference'
  });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await context.routeWebSocket(url => url.host !== new URL(base).host, ws => ws.close());
  const login = await context.request.post(base + '/api/auth/demo', {maxRedirects:0});
  assert.equal(login.status(), 200);
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
  await page.goto(base);
  if (name === 'macos') await page.evaluate(() => {
    document.documentElement.dataset.appShell = 'native';
    document.documentElement.dataset.nativePlatform = 'macos';
  });
  const press = locator => mobile ? locator.tap() : locator.click();
  await press(page.locator('.view-card[data-chat-id="1"]'));
  await page.locator('.message-row').first().waitFor();
  await settleAuditLayout(code => page.evaluate(code));
  await page.evaluate(observeFeedback);
  const send = async body => {
    await page.locator('[data-message-input]').fill(body);
    await press(page.locator('[data-action="send"]'));
    return page.locator(`.message-row.outgoing[data-message-body="${body}"]`);
  };
  const menu = async (row, command) => {
    await press(row.locator('.message-body'));
    await press(page.locator(`[data-action="menu-${command}"]`));
  };
  const expectedMotion = [];
  for (const [theme,variant] of [['light',''],['dark',''],['dark','graphite'],['dark','cosmos']]) {
    await page.evaluate(({theme,variant}) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.themeVariant = variant;
    }, {theme, variant});
    const body = `Быстрая отправка ${name} ${variant || theme}`;
    expectedMotion.push(body);
    if (expectedMotion.length === 1) {
      const url = base + '/api/chats/1/messages';
      let releaseSend;
      const holdSend = new Promise(resolve => { releaseSend = resolve; });
      await page.route(url, async route => { await holdSend; await route.continue(); }, {times:1});
      const previous = await page.locator('.message-row:not(.is-window-retained)').last().getAttribute('data-message-id');
      const snapshot = row => row.evaluate((element, previousId) => {
        const area = element.closest('.message-area');
        const oldRow = area.querySelector(`.message-row[data-message-id="${previousId}"]`);
        return { divider: element.previousElementSibling?.matches('.date-divider') || false,
          previousY: oldRow.getBoundingClientRect().top - area.getBoundingClientRect().top,
          bottomGap: area.scrollHeight - area.scrollTop - area.clientHeight };
      }, previous);
      const row = await send(body);
      let pending;
      try {
        await row.filter({visible:true}).waitFor();
        await settleAuditLayout(code => page.evaluate(code));
        pending = await snapshot(row);
      } finally { releaseSend(); }
      await page.waitForFunction(sent => Array.from(document.querySelectorAll('.message-row.outgoing'))
        .some(row => row.dataset.messageBody === sent && Number(row.dataset.messageId) > 0), body);
      await settleAuditLayout(code => page.evaluate(code));
      const confirmed = await snapshot(row);
      report.scenarios.push({name, kind:'first-send-after-date-change', pending, confirmed});
      assert.ok(pending.divider && confirmed.divider, 'Draw the new date with the pending row, before the server reply');
      assert.ok(Math.abs(confirmed.previousY - pending.previousY) < 2, 'Confirmation moved the preceding message');
      assert.ok(pending.bottomGap < 2 && confirmed.bottomGap < 2, 'Keep the newest outgoing message at the bottom');
      continue;
    }
    await send(body);
  }
  await page.waitForFunction(sent => sent.every(body => [...document.querySelectorAll('.message-row.outgoing')]
    .some(row => row.dataset.messageBody === body && Number(row.dataset.messageId) > 0)), expectedMotion);
  await settleAuditLayout(code => page.evaluate(code));
  const source = page.locator(`.message-row.outgoing[data-message-body="${expectedMotion.at(-1)}"]`);
  const id = await source.getAttribute('data-message-id');
  for (const reduced of [false, true]) {
    if (reduced) await page.emulateMedia({reducedMotion:'reduce'});
    await menu(source, 'reply');
    const body = `Ответ ${name} ${reduced ? 'без движения' : 'с анимацией'}`;
    if (!reduced) expectedMotion.push(body);
    const reply = await send(body);
    const quote = reply.locator('[data-reply-id]');
    await quote.waitFor();
    await settleAuditLayout(code => page.evaluate(code));
    await press(quote);
    await page.locator(`.message-row.is-reply-focus[data-message-id="${id}"]`).waitFor();
    const glow = await source.locator('.message-bubble').evaluate(node => {
      const style = getComputedStyle(node, '::after');
      return {animation:style.animationName, mask:style.maskComposite, gradient:style.backgroundImage.includes('linear-gradient'),
        outline:style.outlineStyle, pointerEvents:style.pointerEvents};
    });
    const result = {name, reduced, glow};
    report.scenarios.push(result);
    assert.equal(glow.pointerEvents, 'none');
    assert.equal(glow.animation, reduced ? 'none' : 'reply-focus');
    assert.equal(glow.gradient, !reduced);
    if (reduced) assert.equal(glow.outline, 'solid');
    else assert.ok(glow.mask.split(', ').every(mask => mask === 'exclude'));
    await page.screenshot({path:resolve(output, `${name}-quote-${reduced}.png`)});
    await page.locator('.message-row.is-reply-focus').waitFor({state:'detached'});
    const url = base + '/api/messages/' + id + '/forward';
    const save = async () => {
      const [response] = await Promise.all([page.waitForResponse(url), menu(source,'save')]);
      return response.status();
    };
    const before = await page.evaluate(() => window.feedback.flights.length);
    await page.route(url, route => route.fulfill({status:400, json:{error:'Тестовый отказ'}}), {times:1});
    assert.equal(await save(), 400);
    await settleAuditLayout(code => page.evaluate(code));
    assert.equal(await page.evaluate(() => window.feedback.flights.length), before);
    assert.ok([200,201].includes(await save()));
    assert.equal(await page.locator('[data-toast][data-tone="saved"]').isVisible(), false);
    if (!reduced && !mobile) {
      await page.waitForFunction(() => window.feedback.flights.length > 0);
      await page.screenshot({path:resolve(output, `${name}-star.png`)});
      await page.waitForFunction(() => window.feedback.waves.length > 0);
      await page.screenshot({path:resolve(output, name+'-wave.png')});
    } else {
      await source.locator('.saved-message-confirmation').waitFor();
    }
    await page.locator('.saved-message-flight, .saved-card-ripple, .saved-message-confirmation').first().waitFor({state:'detached'});
    const {sends,flights,detached} = await page.evaluate(() => window.feedback);
    assert.deepEqual(detached, [], 'Confirmation must keep live outgoing text rows attached');
    Object.assign(result, {sends, flights:flights.slice(before)});
    assert.deepEqual(sends, expectedMotion.map(body => ({body, pending:true, duration:210})));
    assert.equal(result.flights.length, reduced || mobile ? 0 : 1);
    assert.deepEqual(await page.evaluate(() => window.feedback.waves), mobile ? [] : [
      {landed:true, centered:true, covers:true, clipped:true}
    ]);
    for (const flight of result.flights) {
      assert.equal(flight.duration, 510);
      assert.equal(flight.hidden, 'true');
      assert.equal(flight.icon, true);
      const target = await page.locator('.view-card.is-saved .avatar').boundingBox();
      assert.ok(target && flight.x >= target.x && flight.x <= target.x + target.width
        && flight.y >= target.y && flight.y <= target.y + target.height, JSON.stringify({target,flight}));
    }
    // The second use now removes the private bookmark even under reduced motion.
    const remove = page.waitForResponse(response => response.request().method() === 'DELETE'
      && new URL(response.url()).pathname === '/api/messages/' + id + '/saved');
    await press(source.locator('.message-body'));
    const undo = page.locator('[data-action="menu-save"]:enabled');
    await undo.waitFor();
    assert.equal(await undo.innerText(), 'Удалить из избранного');
    await press(undo);
    assert.equal((await remove).status(), 200);
    assert.equal((await (await context.request.get(base + '/api/messages/' + id + '/saved')).json()).copy_id, null);
    assert.equal(await page.evaluate(() => window.feedback.flights.length), flights.length);
  }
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
  await auditDevice('macos', 1440, 900);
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
