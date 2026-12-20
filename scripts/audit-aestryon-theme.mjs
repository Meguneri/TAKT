import {setAppearanceMedia} from './audit-appearance-media.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, openSync, closeSync, readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {settleAuditLayout} from './audit-layout-settled.mjs';
import {setAuditAppearance} from './audit-appearance.mjs';
import {resolveAuditBrowser, resolveAuditPython} from './audit-python.mjs';

const root = process.cwd();
const audits = resolve(root, 'output/ui-audit');
mkdirSync(audits, {recursive: true});
const fixture = mkdtempSync(resolve(audits, 'aestryon-'));
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const log = openSync(resolve(fixture, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {
  stdio: ['pipe', log, log],
  env: {...process.env, PORT: String(port), TAKT_AUDIT_FIXTURE: fixture,
    TAKT_DATABASE: resolve(fixture, 'audit.sqlite3'), TAKT_UPLOAD_FOLDER: resolve(fixture, 'uploads'),
    TAKT_BACKUP_FOLDER: resolve(fixture, 'backups'), TAKT_PRODUCTION: '0', TAKT_DEMO_MODE: '1',
    TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '1', TAKT_FEEDS_POLLING_ENABLED: '0', TAKT_FCM_SERVICE_ACCOUNT_B64: '',
    TAKT_FCM_SERVICE_ACCOUNT_JSON: '', TAKT_FCM_SERVICE_ACCOUNT_FILE: '', TAKT_VAPID_PRIVATE_KEY: '', TAKT_ALERT_WEBHOOK_URL: ''},
});
closeSync(log);
const serverClosed = once(server, 'close');
const sourcePage = 'https://konachan.net/post/show/12345';
const original = 'https://konachan.net/image/original.png';
const control = '[data-action="open-aestryon-original"]';
let browser;

// Exercise the actual image decoder and rotation with reproducible, local artwork.
async function artworkFrames(page, mobile, size) {
  const file = mobile ? 'wallpaper-ahri.png' : 'kda-desktop-akali-metro.webp';
  const data = readFileSync(resolve(root, 'static/images', file)).toString('base64');
  return page.evaluate(async ({size: [w, h], data, type}) => {
    const art = new Image();
    art.src = 'data:image/' + type + ';base64,' + data;
    await art.decode();
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const scale = Math.max(w / art.width, h / art.height);
    return ['#4386ab', '#c18637', '#888888', null].map(tint => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(art, (w - art.width * scale) / 2, (h - art.height * scale) / 2, art.width * scale, art.height * scale);
      if (tint) {
        ctx.globalCompositeOperation = 'color';
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, w, h);
      }
      if (tint === '#4386ab') {
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = 'rgba(255,255,255,.56)';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#b97e53';
        ctx.fillRect(0, 0, w * .13, h);
      }
      return canvas.toDataURL('image/webp', .82).split(',')[1];
    });
  }, {size, data, type: mobile ? 'png' : 'webp'});
}

function visiblePalette(page) {
  return page.evaluate(() => {
    const selectors = {
      saved: '.view-card.is-saved .avatar', selected: '.rail-button.is-active',
      button: '.list-header-actions .icon-button', theme: '[data-theme-toggle]',
      bubble: '.message-row.outgoing .message-bubble', incoming: '.message-row:not(.outgoing) .message-bubble',
      receipt: '.message-row.outgoing .message-receipt',
      badge: '.brand-mark', picker: '.theme-picker', compose: '.composer-row',
    };
    return Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
      const style = getComputedStyle(document.querySelector(selector));
      const paint = name === 'receipt' ? style.color : style.backgroundColor + ' ' + style.backgroundImage;
      return [name, paint];
    }));
  });
}

async function glassPaint(locator) {
  // Closing a chat can replace the invitation while its transition settles.
  // Only retry a detached node. A connected node with wrong paint must fail.
  for (let attempt = 0; attempt < 3; attempt++) {
    const paint = await locator.evaluate(async element => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await Promise.all(element.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {})));
      if (!element.isConnected) return null;
      const style = getComputedStyle(element);
      const ctx = document.createElement('canvas').getContext('2d');
      const rgba = color => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      };
      return {fill: rgba(style.backgroundColor), edge: rgba(style.borderTopColor), filter: style.backdropFilter};
    });
    if (paint) return paint;
  }
  throw new Error('Glass element did not stay connected: ' + locator);
}

async function checkCenteredHint(page) {
  const hint = page.locator('.has-no-chat .empty-conversation');
  const paint = await glassPaint(hint);
  const {width, height, dx, dy} = await page.evaluate(() => {
    const el = document.querySelector('.has-no-chat .empty-conversation');
    const box = el.getBoundingClientRect();
    const pane = el.closest('.chat-panel').getBoundingClientRect();
    return {width: box.width, height: box.height,
      dx: (box.left + box.right - pane.left - pane.right) / 2,
      dy: (box.top + box.bottom - pane.top - pane.bottom) / 2};
  });
  assert.ok(width <= 340 && height < 120, 'The invitation should fit in a compact panel');
  assert.ok(Math.abs(dx) <= 2 && Math.abs(dy) <= 2, 'Offset from the conversation centre: ' + [dx, dy].join(', '));
  assert.ok(paint.fill[3] > 0 && paint.fill[3] < 160 && paint.edge[3] > 0, 'Artwork should show through the invitation: ' + JSON.stringify(paint));
  assert.match(paint.filter, /blur\(/);
}

async function moveOverGlass(page, x, y) {
  await page.mouse.move(x, y);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function greenScanline(page, clip) {
  const png = await page.screenshot({clip, scale: 'css'});
  return page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, img.width, 1).data;
    return Array.from({length: img.width}, (_, i) => pixels[i * 4 + 1]);
  }, png.toString('base64'));
}

async function checkMessageLight(page, bubble) {
  await settleAuditLayout(source => page.evaluate(source));
  await bubble.scrollIntoViewIfNeeded();
  const box = await bubble.boundingBox();
  const x = Math.floor(box.x + 7), y = Math.floor(box.y + box.height / 2);
  const pixel = async () => (await greenScanline(page, {x, y, width: 2, height: 2}))[0];
  const base = await glassPaint(bubble);
  const before = await pixel();
  await moveOverGlass(page, x, y);
  await settleAuditLayout(source => page.evaluate(source));
  const light = await bubble.evaluate(el => {
    const style = getComputedStyle(el, '::before');
    return {visible: style.content !== 'none', filter: style.backdropFilter};
  });
  const lit = await pixel();
  assert.ok(light.visible && lit > before + 3, 'Hover must visibly illuminate the message: ' + [before, lit]);
  assert.equal(light.filter, 'none', 'Message highlight must not change the backdrop blur');
  assert.equal((await glassPaint(bubble)).filter, base.filter);
  await page.mouse.down();
  const pressed = await pixel();
  assert.ok(Math.abs(pressed - lit) <= 2, 'Pressing the highlighted bubble should not change its light: ' + [lit, pressed]);
  assert.equal(await bubble.getAttribute('data-glass-active'), '');
  // Release outside the bubble so a click menu cannot cover the next sample.
  await page.mouse.move(300, 640);
  await page.mouse.up();
  await page.locator('.message-bubble[data-glass-active]').waitFor({state: 'detached'});
  await settleAuditLayout(source => page.evaluate(source));
  const after = await pixel();
  assert.ok(Math.abs(before - after) <= 2, 'Moving away restores the original bubble: ' + [before, lit, after]);
}

async function checkGlassThemes(page) {
  await setAppearanceMedia(page, {reducedMotion: 'no-preference'});
  const checkGlass = async theme => {
    // The theme class can settle before Chromium removes the transition
    // snapshot. Until then pointer events can still target the root element.
    await page.waitForFunction(() => !document.activeViewTransition);
    await page.keyboard.press('Shift');
    await settleAuditLayout(source => page.evaluate(source));
    const list = await page.locator('.list-panel').boundingBox();
    const x = Math.round(list.x + list.width - 55), y = Math.round(list.y + list.height - 86);
    await page.waitForFunction(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.list-panel'), [x, y]);
    const sample = async () => {
      const png = await page.screenshot({clip: {x, y, width: 8, height: 8}, scale: 'css'});
      return page.evaluate(async data => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(image, 0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }, png.toString('base64'));
    };
    // Use a fixed test patch behind this one measurement. The Cosmos canvas
    // and parallax keep moving, even while the cursor is stationary.
    if (theme === 'cosmos') await page.evaluate(({x, y}) => {
      const patch = document.createElement('div');
      patch.id = 'cosmos-glass-sample';
      patch.style.cssText = 'position:fixed;pointer-events:none;width:220px;height:220px;background:#25223a';
      patch.style.left = (x - 110) + 'px';
      patch.style.top = (y - 110) + 'px';
      document.querySelector('.app-shell').before(patch);
    }, {x, y});
    // Palette transitions on <html> sit outside settleAuditLayout's body root.
    await page.waitForFunction(() => !document.documentElement.classList.contains('theme-transitioning'));
    await page.evaluate(() => Promise.all(document.documentElement.getAnimations()
      .filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
    await settleAuditLayout(source => page.evaluate(source));
    const rest = await sample();
    await page.mouse.move(x - 30, y);
    await moveOverGlass(page, x + 3, y + 3);
    const active = await sample();
    assert.deepEqual(active, rest, theme + ': navigation glass must stay still');
    assert.equal(await page.locator('.glass-fog[data-glass-active]').count(), 0);
    for (const action of ['down', 'up']) {
      await page.mouse[action]();
      assert.deepEqual(await sample(), active, theme + ' changed on mouse ' + action);
    }
    if (theme === 'cosmos') await page.evaluate(() => document.getElementById('cosmos-glass-sample').remove());
    await page.keyboard.press('Shift');
    assert.equal(await page.locator('[data-glass-active]').count(), 0);
  };
  // A local palette takes precedence even if Aestryon is still the account preference.
  await page.locator('[data-personal-new-theme]').evaluate(button => button.click());
  await page.locator('[data-personal-save-theme]').evaluate(button => button.click());
  await page.waitForFunction(() => !!document.documentElement.dataset.customTheme);
  assert.equal(await page.locator('[data-aestryon-wallpaper] img').count(), 0);
  assert.equal(await page.locator('[data-action="open-aestryon-original"]:not([hidden])').count(), 0);
  await checkGlass('custom');
  for (const theme of ['light', 'dark', 'graphite', 'cosmos', 'kda-firestar']) {
    await page.locator('[data-theme-choice="' + theme + '"]').evaluate(button => button.click());
    await page.waitForFunction(expected => {
      const root = document.documentElement;
      return (root.dataset.themeVariant || root.dataset.theme) === expected && !root.classList.contains('theme-transitioning')
        && document.querySelector('.glass-fog');
    }, theme);
    await checkGlass(theme);
  }
  await setAppearanceMedia(page, {reducedMotion: 'reduce'});
  await page.locator('.glass-fog').waitFor({state: 'detached'});
}

// Measure the painted padding alongside each label. CSS opacity alone misses
// the combined effects of the shared sidebar, the tile sheen and the wallpaper.
async function checkGlassContrast(page, art) {
  const image = art.locator('img').last();
  const original = await image.getAttribute('src');
  const measure = async fill => {
    await image.evaluate(async (el, fill) => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      el.src = canvas.toDataURL();
      await el.decode();
    }, fill);
    const png = await page.screenshot({scale: 'css'});
    return page.evaluate(async data => {
      const shot = new Image();
      shot.src = 'data:image/png;base64,' + data;
      await shot.decode();
      const canvas = document.createElement('canvas');
      canvas.width = shot.width;
      canvas.height = shot.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(shot, 0, 0);
      const luminance = rgb => rgb.slice(0, 3).map(c => c / 255)
        .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
        .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
      const results = {};
      function sample(selector, labels, inset = 6) {
        const el = document.querySelector(selector);
        const rect = el.getBoundingClientRect();
        const bg = ctx.getImageData(rect.left + inset, rect.top + rect.height / 2, 1, 1).data;
        const background = luminance([...bg]);
        for (const label of labels) {
          ctx.fillStyle = getComputedStyle(label ? el.querySelector(label) : el).color;
          ctx.fillRect(0, 0, 1, 1);
          const foreground = luminance([...ctx.getImageData(0, 0, 1, 1).data]);
          results[(selector + ' ' + label).trim()] = {green: bg[1], ratio: (foreground + .05) / (background + .05)};
        }
      }
      sample('.view-card[data-chat-id="1"]', ['strong', 'time', '.chat-card-preview', '.chat-card-status']);
      sample('.view-card.is-saved', ['strong']);
      sample('.rail-nav', ['[data-view="feeds"]'], 3);
      sample('.brand-mark', ['']);
      sample('.list-header [data-action="new-chat"]', [''], 4);
      sample('.empty-conversation', ['strong', 'p']);
      sample('.aestryon-source-empty', ['']);
      sample('.aestryon-save-empty', ['']);
      return results;
    }, png.toString('base64'));
  };
  try {
    const bright = await measure('white');
    const dark = await measure('black');
    const minimum = Math.min(...Object.values(bright).map(sample => sample.ratio));
    console.log('Aestryon desktop minimum contrast on white: ' + minimum.toFixed(2));
    for (const [label, {ratio, green}] of Object.entries(bright)) {
      assert.ok(ratio >= 4.5, label + ' loses contrast over white: ' + ratio.toFixed(2));
      assert.ok(green - dark[label].green >= 30, label + ' obscures the artwork');
    }
  } finally {
    await image.evaluate(async (img, src) => { img.src = src; await img.decode(); }, original);
  }
}

async function checkSteadyGlass(page) {
  const hint = page.locator('.has-no-chat .empty-conversation');
  const art = page.locator('[data-aestryon-wallpaper]');
  const contrastAt = async (x, y) => {
    const clip = {x: Math.round(x) - 13, y: Math.round(y), width: 26, height: 2};
    const green = await greenScanline(page, clip);
    return Math.max(...green) - Math.min(...green);
  };
  await setAppearanceMedia(page, {reducedMotion: 'no-preference'});
  await settleAuditLayout(source => page.evaluate(source));
  await page.screenshot({path: resolve(fixture, 'macos-static-glass.png'), scale: 'css'});
  await checkGlassContrast(page, art);
  // Use decoded stripes so local contrast measures the actual backdrop blur.
  await art.evaluate(async el => {
    const canvas = document.createElement('canvas');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ececec';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#242424';
    for (let x = 0; x < canvas.width; x += 44) ctx.fillRect(x, 0, 22, canvas.height);
    const img = el.querySelector('img');
    img.dataset.original = img.src;
    img.src = canvas.toDataURL();
    await img.decode();
  });
  const clean = () => page.keyboard.press('Shift');
  try {
    const list = await page.locator('.list-panel').boundingBox();
    const y = list.y + list.height - 155;
    // Each rising edge must stay aligned to the same 44px grid through the
    // sidebar and out into the uncovered artwork, even with the tint applied.
    const line = await greenScanline(page, {x: 0, y: Math.round(y), width: 528, height: 2});
    for (let x = 22; x < line.length; x += 44) {
      if (Math.abs(x - list.x) < 12 || Math.abs(x - list.x - list.width) < 12) continue;
      const mid = (line[x - 11] + line[x + 11]) / 2;
      assert.ok(line[x - 3] < mid && line[x + 2] > mid, 'Wallpaper edge shifted at ' + x);
    }
    // Centre both samples on stripe boundaries. The rail width varies by
    // platform and can otherwise put the edge at the end of a 26px clip.
    const positions = [list.x - 26, list.x + 26].map(x => Math.round(x / 22) * 22);
    const sample = () => Promise.all(positions.map(x => contrastAt(x, y)));
    for (const section of ['chats', 'feeds']) {
      await page.locator('.rail-button[data-view="' + section + '"]').click();
      if (section === 'feeds') {
        const card = page.locator('.feed-card[data-feed-key="news"]');
        await card.waitFor();
        const paint = await glassPaint(card);
        assert.ok(paint.fill[3] > 0 && paint.fill[3] < 230, 'News must use the same translucent card material');
      }
      await clean();
      const rest = await sample();
      await moveOverGlass(page, list.x + 3, y);
      const active = await sample();
      assert.deepEqual(active, rest, 'Hover changed the glass in ' + section);
      assert.ok(rest.every(v => v > 100 && v < 164), 'Keep detail behind the translucent sidebar: ' + rest);
      await page.mouse.down();
      assert.deepEqual(await sample(), rest, 'Press must not change sidebar glass');
      await page.mouse.up();
      assert.deepEqual(await sample(), rest, 'Release must not change sidebar glass');
      await moveOverGlass(page, list.x + list.width - 22, y);
      const restored = await sample();
      assert.ok(restored.every((v, i) => Math.abs(v - rest[i]) <= 2), 'No trail may remain across the seam: ' + [rest, restored]);
    }
    await page.locator('.feed-card[data-feed-key="news"] .feed-subscribe-button').click();
    await page.locator('[data-feed-notice]').waitFor();
    await settleAuditLayout(source => page.evaluate(source));
    const header = await page.locator('.chat-header').boundingBox();
    const hx = header.x + header.width / 2, hy = header.y + header.height / 2;
    await clean();
    const feedRest = await contrastAt(hx, hy);
    await moveOverGlass(page, hx, hy);
    const feedActive = await contrastAt(hx, hy);
    assert.equal(feedActive, feedRest, 'Hover changed the news header');
    await page.keyboard.press('Escape');
    await page.locator('.rail-button[data-view="chats"]').click();
    await hint.waitFor();
    await settleAuditLayout(source => page.evaluate(source));
    const h = await hint.boundingBox();
    const x = h.x + h.width - 38, top = h.y + 9;
    await clean();
    const idle = await contrastAt(x, top);
    await moveOverGlass(page, x, top);
    const hovered = await contrastAt(x, top);
    assert.equal(hovered, idle, 'Hover changed the invitation');
    const outside = {x: h.x + h.width + 58, y: top};
    const untouched = await contrastAt(outside.x, outside.y);
    await page.mouse.move(outside.x, outside.y);
    await page.locator('[data-glass-active]').waitFor({state: 'detached'});
    assert.ok(Math.abs(await contrastAt(outside.x, outside.y) - untouched) <= 2, 'Exposed artwork stays sharp and unscaled');
    await page.locator('.view-card[data-chat-id="1"]').click();
    // The latest outgoing preview is replaced when the full conversation arrives.
    await page.locator('.message-area .message-row:not(.outgoing) .message-bubble').first().waitFor();
    const row = page.locator('.message-area .message-row.outgoing').filter({hasText: 'Вечером покажу ещё один вариант.'});
    const menu = row.locator('.message-menu-trigger');
    await menu.waitFor({state: 'visible'});
    await glassPaint(row.locator('.message-bubble'));
    assert.equal(await menu.evaluate(button => getComputedStyle(button.parentElement).opacity), '0');
    const mb = await menu.boundingBox();
    const hiddenContrast = await contrastAt(mb.x + mb.width / 2, mb.y + mb.height / 2);
    assert.ok(hiddenContrast > 85, 'A hidden message menu left a frosted square on the artwork: ' + hiddenContrast);
    await checkMessageLight(page, row.locator('.message-bubble'));
    await checkMessageLight(page, page.locator('.message-area .message-row:not(.outgoing) .message-bubble').last());
    await page.keyboard.press('Escape');
    await hint.waitFor();
    await setAppearanceMedia(page, {contrast: 'more'});
    await page.locator('.glass-fog').waitFor({state: 'detached'});
  } finally {
    await setAppearanceMedia(page, {reducedMotion: 'reduce', contrast: 'no-preference'});
    await art.evaluate(async el => {
      const img = el.querySelector('img');
      img.src = img.dataset.original;
      delete img.dataset.original;
      await img.decode();
    });
  }
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    assert.equal(server.exitCode, null, `Fixture failed, see ${fixture}/server.log`);
    ready = await fetch(`${base}/api/version`).then(response => response.ok, () => false);
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready);
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for (const mode of ['desktop', 'mobile']) {
    const mobile = mode === 'mobile';
    const context = await browser.newContext({serviceWorkers: 'block', reducedMotion: 'reduce',
      // boot.js derives the native platform again before the first paint.
      userAgent: mobile ? undefined : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      viewport: mobile ? {width: 390, height: 844} : {width: 1470, height: 859},
      deviceScaleFactor: mobile ? 3 : 2, isMobile: mobile, hasTouch: mobile});
    await context.route(url => ![base, 'null'].includes(url.origin), route => route.abort());
    const auth = await (await context.request.post(`${base}/api/auth/demo`)).json();
    assert.ok((await setAuditAppearance(context, base, auth.csrf_token, {theme: 'aestryon', message_color: 'auto'})).ok());
    assert.ok((await context.request.post(base + '/api/chats/1/messages', {
      headers: {'X-CSRF-Token': auth.csrf_token}, data: {body: 'Вечером покажу ещё один вариант.'},
    })).ok());
    await context.addInitScript(() => {
      localStorage.setItem('takt.theme', 'aestryon');
      window.open = url => { window.auditOpenedSource = url; };
      window.TaktNativeDownloads = {download:async url => {
        window.auditDownloadPath = new URL(url).pathname;
        return {status:'cancelled'};
      }};
    });
    const page = await context.newPage();
    await setAppearanceMedia(page, {});
    if (!mobile) await page.route(`${base}/`, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('<html ', '<html data-app-shell="native" data-native-platform="macos" ');
      await route.fulfill({response, body});
    });
    const size = mobile ? [1440, 1920] : [3840, 2160];
    const frames = await artworkFrames(page, mobile, size);
    let frame = 0;
    const manualRequests = [];
    const start = Date.now();
    await page.clock.setFixedTime(start);
    let offline = false;
    await page.route('**/api/appearance/aestryon?*', route => {
      assert.equal(new URL(route.request().url()).searchParams.get('layout'), mode);
      const slot = new URL(route.request().url()).searchParams.get('slot');
      if (slot) {
        if (slot === '2') return route.fulfill({status:503});
        manualRequests.push(slot);
        return offline ? route.fulfill({status:503}) : route.fulfill({json:{
          image:frames[1], type:'image/webp', original:original.replace('original', 'manual'),
          download:'/api/appearance/aestryon/original/second.test.key', source_page:sourcePage + '6', slot:1, slots:3,
        }});
      }
      return offline ? route.fulfill({status: 503}) : route.fulfill({
        json: {image: frames[frame], type: 'image/webp', slot:0, slots:3, original: frame ? original.replace('original', 'art-' + frame) : original,
          download:'/api/appearance/aestryon/original/first.test.key', source_page: mobile ? 'https://unapproved.test/post' : sourcePage},
      });
    });
    await page.goto(base);
    const chat = page.locator('.view-card[data-chat-id="1"]');
    await chat.waitFor();
    const wallpaper = page.locator('[data-aestryon-wallpaper] img');
    await wallpaper.waitFor();
    assert.deepEqual(await wallpaper.evaluate(img => [img.naturalWidth, img.naturalHeight]), size);
    const checkSource = async (target, url) => {
      await page.evaluate(() => { window.auditOpenedSource = ''; });
      await target.click();
      assert.equal(await page.evaluate(() => window.auditOpenedSource), url);
    };
    const emptySource = page.locator('.aestryon-source-empty');
    if (!mobile) {
      await checkSource(emptySource, sourcePage);
      await page.locator('.art-corner [data-art-step="1"]').click({timeout:3000});
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-art-loading'));
      await checkSource(emptySource, sourcePage + '6');
      const save = page.locator('.art-corner [data-action="save-aestryon-original"]');
      await page.mouse.move(5, 5);
      let previous = await page.locator('.art-corner .art-pager').boundingBox();
      for (const [button, icon] of [[save, '#icon-download'],[emptySource, '#icon-external-link']]) {
        const rect = await button.boundingBox();
        assert.equal(rect.x - previous.x - previous.width, 5, 'Keep a visible gap between wallpaper controls');
        previous = rect;
        assert.equal(rect.width, rect.height);
        assert.ok(rect.width >= 32 && rect.width <= 36);
        assert.equal(await button.innerText(), '');
        assert.equal(await button.locator('use').getAttribute('href'), icon);
        assert.equal(await button.getAttribute('title'), null);
        const label = await button.getAttribute('aria-label');
        assert.ok(label);
        await button.hover();
        const hint = page.locator('.chrome-hint');
        assert.equal(await hint.count(), 1, 'Show the hint immediately on hover');
        assert.equal(await hint.innerText(), label);
        const bounds = await hint.boundingBox();
        const tip = await hint.evaluate(el => {
          const arrow = getComputedStyle(el, '::before');
          if (arrow.content === 'none') return NaN;
          return parseFloat(arrow.left) + el.clientLeft;
        });
        assert.ok(bounds.x >= 8 && bounds.x + bounds.width <= page.viewportSize().width - 8);
        assert.ok(Math.abs(bounds.x + tip - rect.x - rect.width / 2) <= 1);
        assert.ok(bounds.y > rect.y + rect.height);
      }
      await page.mouse.move(5, 5);
      assert.equal(await page.locator('.chrome-hint').count(), 0);
      assert.deepEqual(await glassPaint(save), await glassPaint(emptySource));
      await save.click();
      assert.equal(await page.evaluate(() => window.auditDownloadPath), '/api/appearance/aestryon/original/second.test.key');
      await page.locator('.art-corner [data-art-step="-1"]').click();
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-art-loading'));
      await checkSource(emptySource, sourcePage);
      assert.deepEqual(manualRequests, ['1']);
      await setAppearanceMedia(page, {transparency:'reduce'});
      await page.waitForFunction(() => matchMedia('(prefers-reduced-transparency: reduce)').matches);
      const opaqueHint = await glassPaint(page.locator('.has-no-chat .empty-conversation'));
      assert.equal(opaqueHint.fill[3], 255);
      assert.equal(opaqueHint.filter, 'none');
      await setAppearanceMedia(page, {transparency:'no-preference'});
      await checkCenteredHint(page);
      await page.setViewportSize({width: 1000, height: 620});
      await checkCenteredHint(page);
      await page.setViewportSize({width: 1470, height: 859});
      await checkSteadyGlass(page);
      await page.screenshot({path: resolve(fixture, 'macos-empty.png'), scale: 'css'});
      offline = true;
      await page.reload();
      await chat.waitFor();
      await checkSource(emptySource, sourcePage);
      offline = false;
    } else assert.equal(await emptySource.isVisible(), false);
    const savedCard = page.locator('.view-card.is-saved');
    const rest = await glassPaint(chat);
    for (const paint of [rest, await glassPaint(savedCard)]) {
      assert.ok(paint.fill[3] > 0 && paint.fill[3] < 230 && paint.edge[3] > 0, 'Each resting conversation must have its own translucent fill and visible edge');
    }
    if (!mobile) {
      await chat.hover();
      const hover = await glassPaint(chat);
      assert.notDeepEqual(hover.fill, rest.fill);
      assert.notDeepEqual(hover.edge, rest.edge);
      await setAppearanceMedia(page, {reducedMotion: 'no-preference'});
      await chat.click();
      await page.locator('.view-card.is-active[data-chat-id="1"]').waitFor();
      await settleAuditLayout(source => page.evaluate(source));
      const header = await page.locator('.chat-header').boundingBox();
      const dragPoint = {x: header.x + header.width / 2, y: header.y + 14};
      const canDrag = () => page.evaluate(({x, y}) => document.elementFromPoint(x, y)?.matches('[data-tauri-drag-region]'), dragPoint);
      assert.equal(await canDrag(), true, 'The title bar should accept window drags');
      await moveOverGlass(page, dragPoint.x, dragPoint.y);
      assert.equal(await canDrag(), true, 'Hovering the glass must preserve the native drag target');
      await setAppearanceMedia(page, {reducedMotion: 'reduce'});
      await page.mouse.move(900, 110);
      const opened = await glassPaint(chat);
      assert.ok(rest.fill[3] < hover.fill[3] && hover.fill[3] < opened.fill[3] && opened.fill[3] < 230,
        'Resting, hovered and selected chat cards must remain distinct and translucent');
      assert.notDeepEqual(opened.fill, hover.fill);
      assert.notDeepEqual(opened.edge, rest.edge);
      await chat.hover();
      assert.deepEqual(await glassPaint(chat), opened, 'Hovering the open conversation should keep its selection');
      const nextChat = page.locator('.view-card[data-chat-id]:not(.is-saved, .is-active)').first();
      await nextChat.hover();
      await glassPaint(nextChat);
      await page.locator('.list-panel').screenshot({path: resolve(fixture, 'macos-card-states.png'), scale: 'css'});
      await savedCard.click();
      await page.locator('.view-card.is-saved.is-active').waitFor();
      assert.deepEqual(await glassPaint(chat), rest, 'Opening a different chat restores the previous card');
    }
    await chat.click();
    assert.equal(await emptySource.isVisible(), false);
    assert.equal(await page.locator('.has-no-chat .empty-conversation').isVisible(), false);
    if (mobile) {
      assert.equal(await page.locator('.aestryon-original-desktop').isVisible(), false);
      await page.locator('[data-action="chat-menu"]').click();
      await page.locator('[data-header-menu] [data-action="save-aestryon-original"]').click();
      assert.equal(await page.evaluate(() => window.auditDownloadPath), '/api/appearance/aestryon/original/first.test.key');
      await page.locator('[data-action="chat-menu"]').click();
      await checkSource(page.locator(`[data-header-menu] ${control}`), original);
      assert.equal(await page.locator('[data-header-menu]').isVisible(), false);
    } else await checkSource(page.locator('.chat-actions ' + control), sourcePage);
    if (mobile) await page.locator('[data-action="chat-menu"]').click();
    const nav = mobile ? '[data-header-menu]' : '.chat-actions';
    const currentInk = () => page.locator('html').evaluate(el => el.style.getPropertyValue('--aestryon-ink'));
    const originalInk = await currentInk();
    const manual = async step => {
      await page.locator(nav + ' [data-art-step="' + step + '"]').click();
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-art-loading'));
    };
    await manual(1);
    assert.notEqual(await currentInk(), originalInk);
    const requestsAfterNext = manualRequests.length;
    offline = true;
    await manual(-1);
    assert.equal(await currentInk(), originalInk);
    await manual(1);
    await manual(-1);
    assert.equal(manualRequests.length, requestsAfterNext, 'Recent art must work in both directions offline');
    await manual(-1);
    assert.equal(manualRequests.at(-1), '-1');
    assert.equal(await currentInk(), originalInk, 'A failed request keeps the current palette');
    await manual(1);
    await manual(-1);
    assert.equal(manualRequests.length, requestsAfterNext + 1, 'A failed request must keep the history');
    offline = false;
    if (mobile) await checkSource(page.locator('[data-header-menu] ' + control), original);
    await settleAuditLayout(source => page.evaluate(source));
    await page.locator('.message-row.outgoing .message-receipt use').first().waitFor({state: 'attached'});
    const receipt = page.locator('.message-row.outgoing .message-receipt use').first();
    const envelope = await receipt.getAttribute('href');
    assert.match(envelope, /^#icon-mail(?:-open)?$/);
    for (const selector of ['[data-theme-icon]', '[data-theme-choice="aestryon"] use', '[data-mobile-theme-choice="aestryon"] use']) {
      assert.equal(await page.locator(selector).getAttribute('href'), '#icon-aestryon');
    }
    const cool = await visiblePalette(page);
    const bubbleColours = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      return ['.message-row:not(.outgoing)', '.message-row.outgoing'].map(row => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = getComputedStyle(document.querySelector(row + ' .message-bubble')).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      });
    });
    const [incoming, outgoing] = bubbleColours;
    assert.ok(incoming[2] > incoming[0] + 8 && outgoing[0] > outgoing[2] + 8,
      'Blue art with an amber detail gives the two speakers different artwork colours: ' + bubbleColours);
    const rotate = async () => {
      const old = await page.locator('html').evaluate(el => el.style.getPropertyValue('--aestryon-ink'));
      frame++;
      // Returning to a due wallpaper uses the normal rotation path. Leave the
      // browser's animation clock alone so computed styles reflect real paint.
      await page.clock.setFixedTime(start + frame * 301_000);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForFunction(previous => document.documentElement.style.getPropertyValue('--aestryon-ink') !== previous, old);
      await page.waitForFunction(() => !document.querySelector('.rail-button.is-active').getAnimations().length);
    };
    await rotate();
    const warm = await visiblePalette(page);
    for (const name of Object.keys(cool)) assert.notEqual(warm[name], cool[name], mode + ': ' + name + ' must follow the displayed art');
    assert.equal(await receipt.getAttribute('href'), envelope);
    await page.screenshot({path: resolve(fixture, mode + '-chat.png'), scale: 'css'});
    if (!mobile) {
      await page.keyboard.press('Escape');
      await page.locator('.has-no-chat .empty-conversation').waitFor();
      await checkCenteredHint(page);
      await page.screenshot({path: resolve(fixture, 'macos-empty-warm.png'), scale: 'css'});
      await chat.click();
      await receipt.waitFor({state: 'attached'});
    }
    const bubble = page.locator('.outgoing .message-bubble').first();
    const bubblePaint = () => bubble.evaluate(el => getComputedStyle(el).background);
    const chooseColor = async color => {
      const saved = page.waitForResponse(response => response.url().endsWith('/api/preferences/appearance')
        && response.request().method() === 'PATCH' && response.ok());
      await page.locator('[data-message-color-choice="' + color + '"]').evaluate(button => button.click());
      await saved;
    };
    await chooseColor('violet');
    const custom = await bubblePaint();
    await rotate();
    const tinted = await bubblePaint();
    assert.notEqual(tinted, custom, 'Artwork tints the chosen hue');
    assert.equal(await page.locator('html').getAttribute('data-message-color'), 'violet');
    const neutral = await page.locator('.rail-button.is-active').evaluate(el => {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    });
    assert.ok(Math.max(...neutral) - Math.min(...neutral) < 9, 'Monochrome art should keep controls neutral: ' + neutral);
    await chooseColor('auto');
    assert.notEqual(await bubblePaint(), tinted, 'Auto immediately restores the displayed artwork colour');
    await rotate();
    await page.screenshot({path: resolve(fixture, mode + '-original.png'), scale: 'css'});
    if (!mobile) {
      const sidebarPaint = () => page.locator('.list-panel').evaluate(el => {
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return {alpha: ctx.getImageData(0, 0, 1, 1).data[3], filter: getComputedStyle(el.parentElement, '::before').backdropFilter};
      });
      const {alpha} = await sidebarPaint();
      assert.ok(alpha > 0 && alpha < 61, 'The Mac sidebar must let the wallpaper show through');
      await setAppearanceMedia(page, {contrast: 'more'});
      await page.waitForFunction(() => matchMedia('(prefers-contrast: more)').matches
        && getComputedStyle(document.querySelector('.app-shell'), '::before').backdropFilter === 'none');
      assert.deepEqual(await sidebarPaint(), {alpha: 255, filter: 'none'});
      const accessibleCard = await glassPaint(savedCard);
      assert.equal(accessibleCard.fill[3], 255);
      assert.equal(accessibleCard.filter, 'none');
      await setAppearanceMedia(page, {contrast: 'no-preference'});
      await checkGlassThemes(page);
      const kda = () => page.locator('html').getAttribute('data-desktop-wallpaper');
      const oldKda = await kda();
      await manual(1);
      assert.notEqual(await kda(), oldKda);
      await manual(-1);
      assert.equal(await kda(), oldKda);
      await page.locator('[data-theme-toggle]').hover();
      await page.locator('[data-theme-choice="light"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      assert.equal(await wallpaper.count(), 0);
      assert.equal(await page.locator('[data-art-step]:visible').count(), 0);
      assert.equal(await page.locator('[data-theme-icon]').getAttribute('href'), '#icon-sun');
    } else {
      await page.locator('[data-action="mobile-back"]').click();
      await chat.waitFor({state: 'visible'});
      assert.equal(await page.locator('.view-card.is-active').count(), 0);
      await setAppearanceMedia(page, {reducedMotion: 'no-preference'});
      assert.equal(await page.locator('.glass-fog').count(), 0);
      assert.equal(await page.locator('html.has-glass-fog').count(), 0);
      assert.deepEqual(await glassPaint(chat), await glassPaint(savedCard), 'Touch navigation should restore the resting card');
    }
    await context.close();
    console.log(`Aestryon ${mode}: ${size.join('×')}, warm, cool and neutral palettes, custom bubbles, envelopes and artwork source passed.`);
  }
} finally {
  await browser?.close();
  server.stdin.end();
  await serverClosed;
}
