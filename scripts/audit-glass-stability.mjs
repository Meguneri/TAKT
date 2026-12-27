import {setAppearanceMedia} from './audit-appearance-media.mjs';
// A moving conversation must not republish a window-sized blur mask.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, openSync, closeSync, readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {dirname, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';
import {settleAuditLayout} from './audit-layout-settled.mjs';

const root = process.cwd(), python = resolveAuditPython(root);
const output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root,'output/ui-audit',`glass-stability-${Date.now()}`));
mkdirSync(dirname(output),{recursive:true});
mkdirSync(output);
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + socket.address().port;
const env = {...process.env, PORT:String(socket.address().port), TAKT_AUDIT_FIXTURE:output,
  TAKT_DATABASE:resolve(output, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER:resolve(output, 'uploads'),
  TAKT_BACKUP_FOLDER:resolve(output, 'backups'), TAKT_DEMO_MODE:'1', TAKT_PRODUCTION:'0', TAKT_COOKIE_SECURE:'0',
  TAKT_FEEDS_ENABLED:'0', TAKT_FEEDS_POLLING_ENABLED:'0', TAKT_FCM_SERVICE_ACCOUNT_B64:'',
  TAKT_FCM_SERVICE_ACCOUNT_JSON:'', TAKT_FCM_SERVICE_ACCOUNT_FILE:'', TAKT_VAPID_PRIVATE_KEY:'', TAKT_ALERT_WEBHOOK_URL:''};
await new Promise(done => socket.close(done));
const seed = spawnSync(python, ['scripts/seed-sync-backlog.py', '--count', '100'], {env, encoding:'utf8'});
assert.equal(seed.status, 0, seed.stderr);
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, ['scripts/run-audit-server.py'], {env, stdio:['pipe', log, log]});
closeSync(log);
let browser;

function watchFrame() {
  const shell = document.querySelector('.app-shell');
  const list = document.querySelector('.list-panel');
  const pane = document.querySelector('.glass-fog');
  const targets = [shell, document.querySelector('#audit-stripes'), pane, document.querySelector('.aestryon-wallpaper')];
  const geometry = () => targets.flatMap(el => {
    const {x,y,width,height} = el.getBoundingClientRect();
    return [x,y,width,height];
  });
  const start = geometry();
  const map = document.querySelector('.message-map');
  const measureMark = () => {
    const style = getComputedStyle(map,'::before');
    if (!map.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) || style.content === 'none') return null;
    const rect = map.getBoundingClientRect();
    return {x:rect.x + parseFloat(style.left), y:rect.y + parseFloat(style.top),
      width:parseFloat(style.width), height:parseFloat(style.height), opacity:style.opacity,
      transform:style.transform, origin:style.transformOrigin, image:style.backgroundImage,
      position:style.backgroundPosition, size:style.backgroundSize};
  };
  const mark = measureMark(), initialMark = JSON.stringify(mark);
  let markChanged = false;
  let rewrites = 0, moved = false, frames = 0, frame;
  const observer = new MutationObserver(records => {
    for (const {target, oldValue} of records) {
      if (/--lens-surfaces|--fog-mask/.test(oldValue + target.getAttribute('style'))) rewrites++;
    }
  });
  observer.observe(document.getElementById('messenger-app'), {subtree:true, attributes:true, attributeFilter:['style'], attributeOldValue:true});
  function sample() {
    frames++;
    moved ||= geometry().some((v,i) => Math.abs(v - start[i]) > .5);
    markChanged ||= JSON.stringify(measureMark()) !== initialMark;
    frame = requestAnimationFrame(sample);
  }
  sample();
  window.finishGlassAudit = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    return {frames, moved, rewrites, markChanged, sidebarOnly:pane.isConnected && pane.clientWidth > 0 &&
      pane.getBoundingClientRect().right <= list.getBoundingClientRect().right + 1};
  };
  if (!mark) return null;
  // Include the rotation about the SVG centre when locating the open wallpaper.
  const [ox,oy] = mark.origin.split(' ').map(parseFloat);
  const matrix = new DOMMatrixReadOnly(mark.transform);
  const corners = [0,mark.width].flatMap(x => [0,mark.height].map(y => matrix.transformPoint({x:x-ox,y:y-oy})));
  return {...mark, left:mark.x+ox+Math.min(...corners.map(p=>p.x)), right:mark.x+ox+Math.max(...corners.map(p=>p.x))};
}

try {
  for (let i=0; i<100; i++) {
    if (await fetch(base + '/api/version').then(r=>r.ok, ()=>false)) break;
    await delay(100);
  }
  browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  const context = await browser.newContext({viewport:{width:1440, height:860}, serviceWorkers:'block', reducedMotion:'no-preference'});
  await context.route(url => ![base, 'null'].includes(url.origin), route => route.abort());
  assert.ok((await context.request.post(base + '/api/auth/demo')).ok());
  const page = await context.newPage(), errors = [];
  await setAppearanceMedia(page, {reducedMotion:'no-preference'});
  page.setDefaultTimeout(7500);
  page.on('pageerror', e => errors.push(e.message));
  await page.route(base + '/', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<html ', '<html data-app-shell="native" data-native-platform="macos" ');
    await route.fulfill({response, body});
  });
  const image = readFileSync('static/images/kda-desktop-akali-metro.webp').toString('base64');
  await page.route('**/api/appearance/aestryon?*', route => route.fulfill({json:{image, type:'image/webp',
    original:'https://konachan.net/image/original.png', source_page:'https://konachan.net/post/show/12345'}}));
  await page.goto(base);
  await page.locator('.view-card[data-chat-id="1"]').click();
  const bottom = () => page.waitForFunction(() => {
    const area = document.querySelector('.message-area');
    return area.scrollTop > 600 && area.scrollHeight - area.clientHeight - area.scrollTop < 3;
  });
  await bottom();
  await page.evaluate(() => {
    const stripes = document.createElement('div');
    stripes.id = 'audit-stripes';
    stripes.style.cssText = 'position:fixed;inset:0;pointer-events:none;background:repeating-linear-gradient(45deg,#222 0 8px,#eee 8px 16px)';
    document.querySelector('#messenger-app > .glass-fog, .app-shell').before(stripes);
  });
  // The dark map carries a rotated translucent logo over the right side. Its
  // antialiased edges can be composited differently while a row animates.
  // Keep the open wallpaper probe clear of that artwork and check both layers.
  const area = await page.locator('.message-area').boundingBox();
  const right = {x:Math.round(area.x + area.width * 3 / 4), y:Math.round(area.y + area.height / 2), width:64, height:16};
  const capture = async clip => {
    const clear = await page.evaluate(({x,y,width,height}) => {
      const intersects = r => r.right > x && r.left < x+width && r.top < y+height && r.bottom > y;
      const area = document.querySelector('.message-area').getBoundingClientRect();
      return area.left <= x && area.right >= x+width && area.top <= y && area.bottom >= y+height
        && ![...document.querySelectorAll('.message-area :is(.message-bubble, .date-divider, .message-author-avatar), .message-map')]
          .some(node=>intersects(node.getBoundingClientRect()));
    },clip);
    assert.ok(clear,'The glass probe must sample empty conversation wallpaper');
    return page.screenshot({clip, scale:'css'});
  };
  const themes = await page.locator('[data-theme-choice]').evaluateAll(nodes => nodes.map(n => n.dataset.themeChoice));
  assert.ok(themes.includes('aestryon') && themes.length >= 6);
  for (const theme of [...themes, 'custom']) {
    if (theme === 'custom') {
      await page.locator('[data-personal-new-theme]').evaluate(b=>b.click());
      await page.locator('[data-personal-save-theme]').evaluate(b=>b.click());
    } else await page.locator('[data-theme-choice="' + theme + '"]').evaluate(b=>b.click());
    await page.waitForFunction(name => {
      const root = document.documentElement;
      return (name === 'custom' ? root.dataset.customTheme : (root.dataset.themeVariant || root.dataset.theme) === name)
        && !root.classList.contains('theme-transitioning') && !document.activeViewTransition
        && document.querySelector('.glass-fog');
    }, theme);
    if (theme === 'aestryon') await page.locator('[data-aestryon-wallpaper] img').waitFor();
    await bottom();
    await settleAuditLayout(source => page.evaluate(source));
    const mark = await page.evaluate(watchFrame);
    assert.equal(Boolean(mark),theme === 'dark',theme + ': unexpected map artwork visibility');
    const clip = mark ? {...right,x:Math.round(area.x + area.width * .51)} : right;
    if (mark) {
      assert.match(mark.image,/\/icons\/favicon\.svg/);
      assert.equal(Number(mark.opacity),.05);
      assert.ok(clip.x+clip.width < mark.left && mark.left < right.x && right.x+right.width < mark.right,
        'The wallpaper and artwork probes must sample separate regions');
    }
    const logo = mark && await capture(right);
    const still = await capture(clip);
    // A solid overlay could otherwise pass every byte comparison.
    const inspect = png => page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, img.width, img.height).data;
      const green = rgba.filter((value, i) => i % 4 === 1);
      const colored = rgba.some((r,i) => i % 4 === 0 && (r !== rgba[i+1] || r !== rgba[i+2]));
      return {contrast:Math.max(...green) - Math.min(...green), colored};
    }, png.toString('base64'));
    const {contrast,colored} = await inspect(still);
    assert.ok(contrast > 170, theme + ': open stripes must be sharp, contrast ' + contrast);
    if (logo) assert.ok(!colored && (await inspect(logo)).colored, 'Only the map probe should show the colored logo');
    const check = async step => assert.ok(still.equals(await capture(clip)), theme + ': open wallpaper changed at ' + step);
    await page.mouse.move(clip.x, clip.y);
    await page.mouse.wheel(0, -580);
    await page.waitForFunction(() => {
      const area = document.querySelector('.message-area');
      return area.scrollHeight - area.clientHeight - area.scrollTop > 400;
    });
    await check('scroll');
    await page.mouse.wheel(0, 660);
    await bottom();
    // A wheel can reach the estimated spacer before the measured tail mounts.
    // Verify the final offset as well as the first frame at the bottom.
    const remaining = () => page.locator('.message-area').evaluate(n => n.scrollHeight-n.clientHeight-n.scrollTop);
    await settleAuditLayout(source => page.evaluate(source));
    assert.ok(Math.abs(await remaining()) < 3, theme + ': measured rows detached the live edge');
    await check('return');
    if (theme === 'dark') {
      await page.mouse.wheel(0, -32);
      await page.waitForFunction(() => {
        const area = document.querySelector('.message-area');
        return area.scrollHeight-area.clientHeight-area.scrollTop > 2;
      });
      await settleAuditLayout(source => page.evaluate(source));
      const offset = await remaining();
      assert.ok(offset > 2 && offset < 72, 'Reading just above the live edge must not jump to the end');
      await check('near bottom');
      await page.mouse.wheel(0, 64);
      await bottom();
    }
    for (const method of ['Enter', 'button']) {
      const editor = page.locator('[data-message-input]');
      const text = theme + ' ' + method;
      await editor.fill(text);
      await check('input');
      const sent = page.waitForResponse(r => r.url() === base + '/api/chats/1/messages' && r.request().method() === 'POST');
      if (method === 'Enter') await editor.press('Enter');
      else await page.locator('.send-button').click();
      await check(method);
      const response = await sent;
      assert.equal(response.status(), 201);
      const id = (await response.json()).message.id;
      await page.locator('.message-row[data-message-id="' + id + '"]').filter({hasText:text}).waitFor();
      await bottom();
      await check(method + ' acknowledged');
      if (logo) {
        await settleAuditLayout(source => page.evaluate(source));
        assert.ok(logo.equals(await capture(right)),theme + ': map artwork changed after ' + method);
      }
    }
    const result = await page.evaluate(() => window.finishGlassAudit());
    console.log(theme, {contrast, ...result});
    assert.equal(result.rewrites, 0, theme + ': global mask was rewritten');
    assert.equal(result.markChanged,false,theme + ': map artwork moved or changed appearance');
    assert.ok(result.frames > 1 && !result.moved && result.sidebarOnly, theme + ': unstable glass geometry');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  server.stdin.end();
  console.log(output);
}
