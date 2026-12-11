import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, openSync, closeSync, readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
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
    TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0', TAKT_FCM_SERVICE_ACCOUNT_B64: '',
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
      bubble: '.message-row.outgoing .message-bubble', receipt: '.message-row.outgoing .message-receipt',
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
  await locator.evaluate(async element => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    await Promise.all(element.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {})));
  });
  // Closing a chat can replace the invitation during the transition.
  return locator.evaluate(element => {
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
}

async function checkCenteredHint(page) {
  const hint = page.locator('.has-no-chat .empty-conversation');
  const paint = await glassPaint(hint);
  const {width, height, dx, dy} = await hint.evaluate(el => {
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
  await page.waitForFunction(({x, y}) => {
    const spot = document.querySelector('.glass-pointer-spot');
    if (!spot || getComputedStyle(spot).opacity !== '1') return false;
    const b = spot.getBoundingClientRect();
    return Math.abs(b.x + b.width / 2 - x) <= 2 && Math.abs(b.y + b.height / 2 - y) <= 2;
  }, {x, y}, {timeout: 3000});
}

async function checkPointerBlur(page) {
  const hint = page.locator('.has-no-chat .empty-conversation');
  const art = page.locator('[data-aestryon-wallpaper]');
  const stripeContrast = async target => {
    const png = await target.screenshot({scale: 'css'});
    return page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      // Sample blank glass above the lettering, one stripe period on each side.
      return [64, img.width - 64].map(x => {
        const row = ctx.getImageData(x - 24, 9, 48, 1).data;
        const light = Array.from({length: 48}, (_, i) => row[i * 4 + 1]);
        return Math.max(...light) - Math.min(...light);
      });
    }, png.toString('base64'));
  };
  const pointAt = async (target, side) => {
    const box = await target.boundingBox();
    await moveOverGlass(page, box.x + (side ? box.width - 64 : 64), box.y + 14);
  };
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await art.evaluate(el => {
    el.style.backgroundImage = 'repeating-linear-gradient(90deg, #eee 0 24px, #222 24px 48px)';
    el.querySelector('img').style.visibility = 'hidden';
  });
  try {
    const box = await hint.boundingBox();
    const outside = () => page.mouse.move(box.x + box.width + 90, box.y + 16);
    await outside();
    const rest = await stripeContrast(hint);
    assert.ok(rest.every(range => range > 10), 'The unmodified glass should show both test stripes: ' + rest);
    for (const index of [0, 1]) {
      await pointAt(hint, index);
      const active = await stripeContrast(hint);
      assert.ok(active[index] < rest[index] * .7, 'Cursor must soften the stripes beneath it: ' + [rest, active]);
      assert.ok(Math.abs(active[1 - index] - rest[1 - index]) <= 2, 'The far side of the panel must keep its original detail');
    }
    await outside();
    await page.locator('.glass-pointer-plane').waitFor({state: 'detached'});
    assert.deepEqual(await stripeContrast(hint), rest);

    const chat = page.locator('.view-card[data-chat-id="1"]');
    await pointAt(chat, 0);
    const left = await stripeContrast(chat);
    await pointAt(chat, 1);
    const right = await stripeContrast(chat);
    assert.ok(left[0] < .75 * right[0] && right[1] < .75 * left[1], 'The blur should move inside a chat card: ' + [left, right]);
    assert.equal(await page.locator('.glass-pointer-plane').count(), 1);
    assert.equal(await chat.evaluate(el => el.contains(document.elementFromPoint(el.getBoundingClientRect().x + 20, el.getBoundingClientRect().y + 20))), true);
    await page.emulateMedia({contrast: 'more'});
    await page.locator('.glass-pointer-plane').waitFor({state: 'detached'});
    await page.emulateMedia({reducedMotion: 'reduce', contrast: 'no-preference'});
    await chat.hover();
    assert.equal(await page.locator('.glass-pointer-plane').count(), 0);
  } finally {
    await page.emulateMedia({reducedMotion: 'reduce', contrast: 'no-preference'});
    await art.evaluate(el => {
      el.style.removeProperty('background-image');
      el.querySelector('img').style.removeProperty('visibility');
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
    });
    const page = await context.newPage();
    if (!mobile) await page.route(`${base}/`, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('<html ', '<html data-app-shell="native" data-native-platform="macos" ');
      await route.fulfill({response, body});
    });
    const size = mobile ? [1440, 1920] : [3840, 2160];
    const frames = await artworkFrames(page, mobile, size);
    let frame = 0;
    const start = Date.now();
    await page.clock.setFixedTime(start);
    let offline = false;
    await page.route('**/api/appearance/aestryon?*', route => {
      assert.equal(new URL(route.request().url()).searchParams.get('layout'), mode);
      return offline ? route.fulfill({status: 503}) : route.fulfill({
        json: {image: frames[frame], type: 'image/webp', original: frame ? original.replace('original', 'art-' + frame) : original,
          source_page: mobile ? 'https://unapproved.test/post' : sourcePage},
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
      await checkCenteredHint(page);
      await page.setViewportSize({width: 1000, height: 620});
      await checkCenteredHint(page);
      await page.setViewportSize({width: 1470, height: 859});
      await checkPointerBlur(page);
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
      await page.emulateMedia({reducedMotion: 'no-preference'});
      await chat.click();
      await page.locator('.view-card.is-active[data-chat-id="1"]').waitFor();
      const header = await page.locator('.chat-header').boundingBox();
      const dragPoint = {x: header.x + header.width / 2, y: header.y + 14};
      const canDrag = () => page.evaluate(({x, y}) => document.elementFromPoint(x, y)?.matches('[data-tauri-drag-region]'), dragPoint);
      assert.equal(await canDrag(), true, 'The title bar should accept window drags');
      await moveOverGlass(page, dragPoint.x, dragPoint.y);
      assert.equal(await canDrag(), true, 'Hovering the glass must preserve the native drag target');
      await page.emulateMedia({reducedMotion: 'reduce'});
      await page.mouse.move(900, 110);
      const opened = await glassPaint(chat);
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
      await checkSource(page.locator(`[data-header-menu] ${control}`), original);
      assert.equal(await page.locator('[data-header-menu]').isVisible(), false);
    } else await checkSource(page.locator('.chat-actions ' + control), sourcePage);
    await page.locator('.message-row.outgoing .message-receipt use').first().waitFor({state: 'attached'});
    const receipt = page.locator('.message-row.outgoing .message-receipt use').first();
    const envelope = await receipt.getAttribute('href');
    assert.match(envelope, /^#icon-mail(?:-open)?$/);
    for (const selector of ['[data-theme-icon]', '[data-theme-choice="aestryon"] use', '[data-mobile-theme-choice="aestryon"] use']) {
      assert.equal(await page.locator(selector).getAttribute('href'), '#icon-aestryon');
    }
    const cool = await visiblePalette(page);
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
    assert.equal(await bubblePaint(), custom);
    const neutral = await page.locator('.rail-button.is-active').evaluate(el => {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    });
    assert.ok(Math.max(...neutral) - Math.min(...neutral) < 9, 'Monochrome art should keep controls neutral: ' + neutral);
    await chooseColor('auto');
    await rotate();
    await page.screenshot({path: resolve(fixture, mode + '-original.png'), scale: 'css'});
    if (!mobile) {
      const sidebarPaint = () => page.locator('.list-panel').evaluate(el => {
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return {alpha: ctx.getImageData(0, 0, 1, 1).data[3], filter: getComputedStyle(el.parentElement, '::before').backdropFilter};
      });
      assert.ok((await sidebarPaint()).alpha < 180, 'The Mac sidebar must let the wallpaper show through');
      await page.emulateMedia({contrast: 'more'});
      await page.waitForFunction(() => matchMedia('(prefers-contrast: more)').matches
        && getComputedStyle(document.querySelector('.app-shell'), '::before').backdropFilter === 'none');
      assert.deepEqual(await sidebarPaint(), {alpha: 255, filter: 'none'});
      const accessibleCard = await glassPaint(savedCard);
      assert.equal(accessibleCard.fill[3], 255);
      assert.equal(accessibleCard.filter, 'none');
      await page.emulateMedia({contrast: 'no-preference'});
      await page.locator('[data-theme-toggle]').hover();
      await page.locator('[data-theme-choice="light"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      assert.equal(await wallpaper.count(), 0);
      assert.equal(await page.locator('[data-theme-icon]').getAttribute('href'), '#icon-sun');
    } else {
      await page.locator('[data-action="mobile-back"]').click();
      await chat.waitFor({state: 'visible'});
      assert.equal(await page.locator('.view-card.is-active').count(), 0);
      assert.equal(await page.locator('.glass-pointer-plane').count(), 0);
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
