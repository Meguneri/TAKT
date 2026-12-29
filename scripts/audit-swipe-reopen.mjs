// Mobile swipe feedback and immediate reopening, on isolated data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAuditPython } from './audit-python.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root, 'output/ui-audit', `swipe-${new Date().toISOString().replaceAll(':', '-')}`));
mkdirSync(output, { recursive: true });
const python = resolveAuditPython(root);
const playwright = process.env.TAKT_PLAYWRIGHT_PATH
  ? createRequire(resolve(process.env.TAKT_PLAYWRIGHT_PATH))('playwright')
  : await import('playwright-core');
const executablePath = process.env.TAKT_BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(existsSync);
assert.ok(executablePath, 'Set TAKT_BROWSER to an available Chromium browser.');
const port = await new Promise(done => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => { const port = socket.address().port; socket.close(() => done(port)); });
});
const base = `http://127.0.0.1:${port}/`;
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0',
  TAKT_HOST: '127.0.0.1', TAKT_SECRET_KEY: 'isolated-swipe-audit-secret',
  TAKT_VAPID_PUBLIC_KEY: '', TAKT_VAPID_PRIVATE_KEY: '', TAKT_FCM_SERVICE_ACCOUNT_B64: '',
  TAKT_ALERT_WEBHOOK_URL: '', TAKT_ALERT_WEBHOOK_TOKEN: '' };
assert.equal(existsSync(env.TAKT_DATABASE), false, 'Use a fresh fixture directory.');
const seed = spawnSync(python, [resolve(root, 'scripts/seed-performance.py')], { cwd: root, env, encoding: 'utf8', windowsHide: true });
assert.equal(seed.status, 0, seed.stderr || seed.stdout);
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, [resolve(root, 'scripts/run-audit-server.py')], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const report = { scenarios: [], errors: [] };
let browser;
let page;
const delay = ms => new Promise(done => setTimeout(done, ms));

try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(base + 'api/version')).ok) break; } catch {}
    assert.equal(server.exitCode, null, 'Fixture server exited.');
    await delay(100);
  }
  browser = await playwright.chromium.launch({ executablePath, headless: true });
  for (const [name, width, height] of [['small-mobile', 320, 720], ['mobile', 390, 844], ['landscape', 667, 360], ['mobile-wide', 414, 896]]) {
    const mobile = width <= 820;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    const login = await context.request.post(base + 'api/auth/demo');
    assert.equal(login.status(), 200);
    const headers = { 'X-CSRF-Token': (await login.json()).csrf_token };
    const sourceBody = `Источник цитаты ${name}`;
    const quoteBody = `Ответ с цитатой ${name}`;
    const sourceResponse = await context.request.post(base + 'api/chats/1/messages', { headers, data: { body: sourceBody } });
    assert.equal(sourceResponse.status(), 201);
    const sourceId = (await sourceResponse.json()).message.id;
    const quoteResponse = await context.request.post(base + 'api/chats/1/messages', { headers, data: { body: quoteBody, reply_to_id: sourceId } });
    assert.equal(quoteResponse.status(), 201);
    const quoteId = (await quoteResponse.json()).message.id;
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);
    const cdp = await context.newCDPSession(page);
    const listCard = page.locator('.view-card[data-chat-id="2"]');
    await listCard.waitFor();
    await listCard.scrollIntoViewIfNeeded();
    const cardRect = await listCard.boundingBox();
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:cardRect.x+30,y:cardRect.y+cardRect.height/2}]});
    const cardMenu = page.locator('[data-chat-card-menu]');
    await cardMenu.waitFor({state:'visible',timeout:3000});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.messenger-app.chat-open').count(),0,'A long press must not open the dialogue on release');
    assert.equal(await cardMenu.isVisible(),true,'A long press must leave the actions open');
    await page.keyboard.press('Escape');
    await cardMenu.waitFor({state:'hidden'});
    await page.locator('.view-card[data-chat-id="2"]').click();
    const mediaButton = page.locator('.message-area:not([aria-busy="true"]) .message-row:has(.message-media-open):not(:has(.message-body)) .message-media-open').first();
    await mediaButton.waitFor();
    const swipePreview = async (locator, id) => {
      // A cached row can already exist while the chat is sliding in and
      // restoring its viewport. Start the gesture on a stable, visible tile.
      await locator.scrollIntoViewIfNeeded();
      const point = await locator.evaluate(async (preview) => {
        const area = preview.closest('.message-area');
        area.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        preview.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const rect = preview.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        return { x, y, hit: preview.contains(document.elementFromPoint(x, y)) };
      });
      assert.equal(point.hit, true, name + ': preview is outside the touch area at ' + point.x + ', ' + point.y);
      const touch = (type, dx = 0, dy = 0) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: type === 'touchEnd' ? [] : [{ x: point.x + dx, y: point.y + dy, id }],
      });
      await touch('touchStart');
      await touch('touchMove', -35, 2);
      await touch('touchMove', -70, 3);
      await touch('touchEnd');
    };
    await swipePreview(mediaButton, 70);
    assert.equal(await page.locator('[data-replying]').evaluate(element => !element.hidden), true,
      'A swipe across the media preview did not start a reply');
    assert.equal(await page.locator('[data-replying-media]').evaluate(element => !element.hidden), true,
      'The media-only reply lost its preview');
    assert.equal(await page.locator('[data-media-viewer]').evaluate(element => element.open), false,
      'The compatibility click after a media reply swipe opened the viewer');
    await mediaButton.focus();
    await mediaButton.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-media-viewer]')?.open === true);
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.locator('[data-action="cancel-reply"]').click();
    await mediaButton.evaluate(button => {
      const thumbnail = document.createElement('video');
      thumbnail.muted = true; thumbnail.playsInline = true;
      thumbnail.style.cssText = 'display:block;width:100%;height:100%;min-height:100px';
      button.replaceChildren(thumbnail);
    });
    await swipePreview(mediaButton, 71);
    assert.equal(await page.locator('[data-replying]').evaluate(element => !element.hidden), true,
      'A swipe starting on a nested video thumbnail did not start a reply');
    assert.equal(await page.locator('[data-media-viewer]').evaluate(element => element.open), false,
      'The video thumbnail swipe opened the media viewer');
    await page.locator('[data-action="cancel-reply"]').click();
    const youtubeCard = page.locator('.message-row:has(.message-media-open):not(:has(.message-body)) .message-bubble').first();
    await youtubeCard.evaluate(bubble => {
      const link = document.createElement('a');
      link.className = 'message-link-preview youtube-preview';
      link.href = 'https://www.youtube.com/watch?v=M7lc1UVf-VE';
      link.textContent = 'YouTube preview';
      link.style.cssText = 'display:block;width:180px;height:90px';
      bubble.append(link);
    });
    await swipePreview(page.locator('.message-link-preview.youtube-preview').first(), 73);
    assert.equal(await page.locator('[data-replying]').evaluate(element => !element.hidden), true,
      'A swipe across a YouTube preview did not start a reply');
    assert.equal(new URL(page.url()).origin, new URL(base).origin, 'YouTube opened after a reply swipe');
    await page.locator('[data-action="cancel-reply"]').click();
    await page.locator('[data-action="mobile-back"]').tap();
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.waitForTimeout(450);
    const quoteText = page.locator(`.message-row[data-message-id="${quoteId}"] .message-quote-copy > span`);
    await quoteText.scrollIntoViewIfNeeded();
    await quoteText.tap();
    await page.waitForFunction(id => document.querySelector(`.message-row[data-message-id="${id}"]`)?.classList.contains('is-reply-focus'), sourceId);
    assert.equal(await page.locator('[data-replying]').evaluate(element => element.hidden), true,
      'An ordinary quote tap must jump to the source without starting a reply');
    await page.waitForFunction(id => !document.querySelector(`.message-row[data-message-id="${id}"]`)?.classList.contains('is-reply-focus'), sourceId);
    await quoteText.scrollIntoViewIfNeeded();
    await page.evaluate(id => {
      window.__quoteSwipeSourceFocuses = 0;
      new MutationObserver(records => {
        for (const record of records) {
          if (record.target.dataset?.messageId === String(id) && record.target.classList.contains('is-reply-focus')) {
            window.__quoteSwipeSourceFocuses += 1;
          }
        }
      }).observe(document.querySelector('.message-area'), { subtree: true, attributes: true, attributeFilter: ['class'] });
    }, sourceId);
    const quotePoint = await quoteText.evaluate(text => {
      const rect = text.getBoundingClientRect();
      const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      return { ...point, nestedQuoteHit: hit === text || text.contains(hit) };
    });
    assert.equal(quotePoint.nestedQuoteHit, true, 'The swipe must start on the nested quote text');
    const quoteTouch = (type, dx = 0, dy = 0) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x: quotePoint.x + dx, y: quotePoint.y + dy, id: 74 }],
    });
    await quoteTouch('touchStart'); await quoteTouch('touchMove', -35, 2); await quoteTouch('touchMove', -70, 3); await quoteTouch('touchEnd');
    await page.waitForFunction(body => {
      const replying = document.querySelector('[data-replying]');
      return replying && !replying.hidden && replying.querySelector('small')?.textContent === body;
    }, quoteBody, { timeout: 2000 });
    await page.screenshot({ path: resolve(output, `${name}-nested-quote-reply.png`) });
    assert.equal(await page.evaluate(() => window.__quoteSwipeSourceFocuses), 0,
      'The compatibility click after a quote swipe must not also jump to its source');
    await page.locator('[data-action="cancel-reply"]').click();
    await cdp.send('Emulation.setCPUThrottlingRate', {rate: 4});
    await page.locator('.message-area').evaluate(area => {
      // Cancel any queued end restoration exactly as an upward user scroll
      // does before placing the audit away from the end.
      area.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      area.scrollTop = 0;
      area.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    const jumpBottom = page.locator('[data-conversation-jump-bottom]');
    await jumpBottom.waitFor({state:'visible'});
    const jumpStart = await page.locator('.message-area').evaluate(area => ({
      top: area.scrollTop, height: area.scrollHeight, client: area.clientHeight,
      first: area.querySelector('.message-row')?.dataset.messageId,
      last: [...area.querySelectorAll('.message-row')].at(-1)?.dataset.messageId,
    }));
    await jumpBottom.tap();
    try {
      await page.waitForFunction(() => {
        const area=document.querySelector('.message-area');
        return area.scrollHeight-area.scrollTop-area.clientHeight<=2;
      }, null, { timeout: 5000 });
    } catch (error) {
      const metrics = await page.locator('.message-area').evaluate(area => ({
        top: area.scrollTop, height: area.scrollHeight, client: area.clientHeight,
        first: area.querySelector('.message-row')?.dataset.messageId,
        last: [...area.querySelectorAll('.message-row')].at(-1)?.dataset.messageId,
      }));
      throw new Error(`Jump did not reach the end: ${JSON.stringify({ start: jumpStart, end: metrics })}`, { cause: error });
    }
    // Scroll position settles before the throttled requestAnimationFrame that
    // synchronizes this affordance. Verify the painted state, not the gap
    // between those two browser frames.
    await jumpBottom.waitFor({ state: 'hidden', timeout: 2000 });
    // The virtualized history can replace its estimated spacer for a few
    // animation frames after the jump. Wait for the settled, painted row
    // geometry before choosing the gesture target, especially under the CPU
    // throttling used by this audit.
    await page.waitForFunction(() => {
      const area=document.querySelector('.message-area');
      if (!area) return false;
      const bounds=area.getBoundingClientRect();
      return [...area.querySelectorAll('.message-row:not(.is-system):not(.is-deleted):not(.is-pending):not(.is-failed)')]
        .some(row=>row.querySelector('.message-body') && (()=>{
          const rect=row.querySelector('.message-bubble')?.getBoundingClientRect();
          return rect && rect.bottom >= bounds.top+16 && rect.top <= bounds.bottom-16;
        })());
    }, null, {timeout:5000});
    const pointState = await page.locator('.message-area').evaluate(area => {
      const bounds = area.getBoundingClientRect();
      for (const row of [...area.querySelectorAll('.message-row')].reverse()) {
        if (row.matches('.is-system, .is-deleted, .is-pending, .is-failed')) continue;
        // Exercise the row swipe itself. Media controls are covered separately
        // above and can occupy the entire last visible bubble on short screens.
        if (!row.querySelector('.message-body')) continue;
        const bubble = row.querySelector('.message-bubble');
        const rect = bubble?.getBoundingClientRect();
        if (!rect || rect.bottom < bounds.top+16 || rect.top > bounds.bottom-16) continue;
        const x = Math.max(95, Math.min(innerWidth - 100, rect.left + rect.width / 2));
        const y = Math.max(bounds.top+16, Math.min(bounds.bottom-16, rect.top + Math.min(20, rect.height / 2)));
        return {point:{x,y,id:row.dataset.messageId}};
      }
      return {point:null,bounds:{top:bounds.top,bottom:bounds.bottom},rows:[...area.querySelectorAll('.message-row')].slice(-8).map(row=>{
        const rect=row.querySelector('.message-bubble')?.getBoundingClientRect();
        return {id:row.dataset.messageId,classes:row.className,hasBody:Boolean(row.querySelector('.message-body')),top:rect?.top,bottom:rect?.bottom};
      })};
    });
    const point = pointState.point;
    assert.ok(point, `A visible message is needed: ${JSON.stringify(pointState)}`);
    const touch = (type, dx = 0, dy = 0) => cdp.send('Input.dispatchTouchEvent', {type,touchPoints:type==='touchEnd'||type==='touchCancel'?[]:[{x:point.x+dx,y:point.y+dy,id:71}]});
    await touch('touchStart'); await touch('touchMove', -35, 2);
    const indicator = page.locator('.is-reply-swiping .message-reply-indicator');
    await indicator.waitFor({state:'visible'});
    assert.equal(await page.locator('.is-reply-ready').count(),0);
    await touch('touchMove', -70, 4);
    await page.locator('.is-reply-ready').waitFor();
    await page.waitForTimeout(150);
    const indicatorState = await indicator.evaluate(el => {const r=el.getBoundingClientRect();return {opacity:Number(getComputedStyle(el).opacity),left:r.left,right:r.right};});
    assert.ok(indicatorState.opacity > .9 && indicatorState.left >= 0 && indicatorState.right <= width, JSON.stringify(indicatorState));
    await page.screenshot({path:resolve(output, `${name}-reply.png`)});
    await touch('touchEnd');
    assert.equal(await page.locator('[data-replying]').evaluate(el=>!el.hidden),true);
    await page.locator('[data-action="cancel-reply"]').click();
    await touch('touchStart'); await touch('touchMove', -32, 2); await touch('touchEnd');
    assert.equal(await page.locator('[data-replying]').evaluate(el=>el.hidden),true);
    assert.equal(await page.locator('.is-reply-swiping, .is-reply-ready').count(),0);
    await page.waitForTimeout(180);
    // A partial back drag reveals the list progressively; reversing through
    // the start point cancels this gesture rather than turning it into reply.
    const hit = await page.evaluate(({x, y}) =>
      document.elementFromPoint(x, y)?.closest('.message-area .message-row')?.dataset.messageId, point);
    assert.equal(hit, point.id, 'Cancelling reply moved the swipe target off the message');
    const dragBack = async dx => {
      await touch('touchMove', dx, 2);
      // Progress belongs to the list. Sample it with the rendered chat offset
      // in the same frame because follow-up moves are coalesced for painting.
      const sample = await page.waitForFunction(expected => {
        const app = document.querySelector('.messenger-app.is-chat-back-swiping');
        if (!app) return false;
        const list = app.querySelector('.list-panel');
        const progress = Number(list.style.getPropertyValue('--chat-back-progress'));
        const transform = getComputedStyle(app.querySelector('.chat-panel')).transform;
        if (!(Math.abs(progress * innerWidth - expected) < 1) || transform === 'none'
          || Math.abs(new DOMMatrixReadOnly(transform).m41 - expected) >= 1) return false;
        return { progress, opacity: Number(getComputedStyle(list).opacity) };
      }, dx, { timeout: 3000 });
      return sample.jsonValue();
    };
    await touch('touchStart');
    const partial = await dragBack(34);
    const further = await dragBack(62);
    assert.ok(further.progress > partial.progress, 'The list must track the second drag movement');
    assert.ok(further.opacity > partial.opacity, 'The list must follow drag progress, without a fixed-opacity jump');
    await touch('touchMove', -60, 2); await touch('touchEnd');
    assert.equal(await page.locator('[data-replying]').evaluate(el=>el.hidden),true,'A reversed back gesture must not turn into reply');
    assert.equal(await page.locator('.messenger-app.chat-open').count(),1,'A cancelled drag closed the chat');
    await page.waitForTimeout(400);
    assert.ok(Math.abs(await page.locator('.chat-panel').evaluate(node=>new DOMMatrix(getComputedStyle(node).transform).m41))<1,'Cancelled drag did not return to its origin');
    await touch('touchStart'); await touch('touchMove', 92, 4);
    // Prove that navigation is completed by the distinct tap's pointerup. A
    // deliberately blocked compatibility click must not gate the next chat.
    // Arm the measurement before release. Driver round trips under CPU
    // throttling must not consume the one-second window for the separate tap.
    await page.evaluate(() => {
      const app=document.querySelector('.messenger-app');
      window.auditNextTap=new Promise(resolve=>{
        const observer=new MutationObserver(()=>{
          if (app.classList.contains('chat-open')) return;
          observer.disconnect();
          const start=performance.now();
          const findTarget=()=>{
            const card=document.querySelector('.view-card[data-chat-id="2"]');
            const bounds=card?.getBoundingClientRect();
            if (bounds && (bounds.top<0 || bounds.bottom>innerHeight)) {
              card.scrollIntoView({block:'center',behavior:'instant'});
            }
            const x=bounds?.left+32, y=bounds?.top+bounds?.height/2;
            const hit=card && document.elementFromPoint(x,y);
            if (performance.now()-start>900) return resolve(null);
            if (!hit || !card.contains(hit) || hit.closest('[data-action],button,a,input,details')) {
              return requestAnimationFrame(findTarget);
            }
            document.addEventListener('click',event=>{
              event.preventDefault(); event.stopImmediatePropagation();
            },{capture:true,once:true});
            resolve({x,y,id:72});
          };
          findTarget();
        });
        observer.observe(app,{attributes:true,attributeFilter:['class']});
        setTimeout(()=>{observer.disconnect();resolve(null);},3000);
      });
    });
    await touch('touchEnd');
    const target = await page.evaluate(()=>window.auditNextTap);
    assert.ok(target, name + ': no exposed chat card in the fast tap window after swipe close');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[target]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.equal(await page.locator('.messenger-app').evaluate(el=>el.classList.contains('chat-open')),true,'Swipe-close still gates the next chat on compatibility click');
    assert.equal(await page.locator('.view-card.is-active[data-chat-id="2"]').count(),1,'Pointerup opened a different conversation');
    await page.locator('[data-action="mobile-back"]').tap();
    await page.locator('.view-card[data-chat-id="1"]').tap();
    await page.waitForTimeout(400);
    await page.locator('[data-message-input]').fill('Черновик после возврата');
    // A slow history request must never gate navigation or draft restoration.
    await context.route('**/api/chats/*/messages?*', async route => {await delay(5000);await route.continue().catch(()=>{});});
    for (const [index,pause] of [0,80,350,800].entries()) {
      if (index === 0) {
        // Sample the close animation when it is created. The tap round trip can
        // consume the entire animation on the throttled browser.
        await page.locator('.chat-panel').evaluate(panel => {
          const animate = panel.animate;
          panel.animate = function (...args) {
            const animation = animate.apply(this, args);
            const frames = animation.effect.getKeyframes();
            if (frames.length === 2 && frames.every(frame =>
              !String(frame.transform).includes('scale') && Number(frame.opacity) === 1)
              && String(frames.at(-1).transform).includes('translate3d')) {
              delete this.animate;
              this.auditCloseSlide = true;
              animation.pause();
              animation.currentTime = Math.min(130, Number(animation.effect.getTiming().duration) / 2);
            }
            return animation;
          };
        });
      }
      await page.locator('[data-action="mobile-back"]').tap();
      if (index === 0) {
        const sliding = await page.locator('.chat-panel').evaluate(panel => {
          const found = panel.auditCloseSlide === true;
          delete panel.auditCloseSlide;
          delete panel.animate;
          return found;
        });
        assert.equal(sliding, true, 'Smooth close slide is missing');
        await page.screenshot({ path: resolve(output, `${name}-collapse.png`) });
      }
      await page.waitForTimeout(pause);
      const id = index%2 ? '2' : '1';
      // Scroll clipped landscape cards into view and resolve replacements during
      // realtime updates. Keep a short deadline, including touch actionability.
      await page.locator(`.view-card[data-chat-id="${id}"]`).tap({timeout:1500});
      await page.waitForFunction(()=>document.querySelector('.messenger-app').classList.contains('chat-open'),null,{timeout:1500});
      assert.equal(await page.locator(`.view-card.is-active[data-chat-id="${id}"]`).count(),1, 'Tap opened a different conversation');
      assert.equal(await page.locator('.chat-panel').evaluate(el=>el.inert || el.classList.contains('is-collapsing')),false);
      await page.waitForTimeout(450);
      assert.equal(await page.locator('.messenger-app').evaluate(el=>el.classList.contains('chat-open')),true,'Stale close hid a reopened chat');
      if (id==='1') assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Черновик после возврата');
    }
    await context.unroute('**/api/chats/*/messages?*');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('[data-action="mobile-back"]').evaluate(el=>el.click());
    assert.equal(await page.locator('.chat-panel.is-collapsing').count(),0);
    await page.locator('.view-card[data-chat-id="1"]').tap();
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Черновик после возврата');
    await page.evaluate(() => {
      const app=document.querySelector('.messenger-app');
      window.__sendPanelTransitions=[];
      new MutationObserver(() => window.__sendPanelTransitions.push({open:app.classList.contains('chat-open'),at:performance.now()}))
        .observe(app,{attributes:true,attributeFilter:['class']});
    });
    const textBody=`Проверка отправки ${name}`;
    await page.locator('[data-message-input]').fill(textBody);
    await page.locator('[data-message-input]').focus();
    assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-message-input]')),true);
    await page.locator('[data-action="send"]').tap();
    assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-message-input]')),true,
      'Tapping send dismissed the Android composer before the transfer settled');
    await page.waitForTimeout(1500);
    const sendTransitions=await page.evaluate(() => window.__sendPanelTransitions);
    assert.equal(sendTransitions.some(change=>!change.open),false,`Send closed the mobile chat: ${JSON.stringify(sendTransitions)}`);
    assert.equal(await page.locator('.messenger-app').evaluate(el=>el.classList.contains('chat-open')),true);
    assert.equal(await page.locator('.message-row').filter({hasText:textBody}).count()>0,true,'Text tap did not queue a message');
    await page.evaluate(() => { window.__sendPanelTransitions=[]; });
    await page.locator('[data-file-input]').setInputFiles(resolve(root,'static/icons/app-icon-192.png'));
    await page.locator('.photo-shot, .composer-attachment').first().waitFor();
    const photoCaption=`Фото с подписью ${name}`;
    await page.locator('[data-message-input]').fill(photoCaption);
    await page.locator('[data-message-input]').focus();
    await page.locator('[data-action="send"]').tap();
    assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-message-input]')),true,
      'Tapping photo send dismissed the Android caption composer');
    await page.waitForTimeout(1500);
    const photoTransitions=await page.evaluate(() => window.__sendPanelTransitions);
    assert.equal(photoTransitions.some(change=>!change.open),false,`Photo send closed the mobile chat: ${JSON.stringify(photoTransitions)}`);
    assert.equal(await page.locator('.message-row').filter({hasText:photoCaption}).count()>0,true,'Photo tap did not queue a caption');
    report.scenarios.push({name,replyIndicator:indicatorState,mediaOnlyReply:true,nestedQuoteReply:true,quoteTapJump:true,quoteSwipeSourceId:sourceId,quoteSwipeMessageId:quoteId,jumpToBottom:true,immediateReopen:true,delayedServerMs:5000,cpuSlowdown:4,draftPreserved:true,reducedMotion:true,textSendStayedOpen:true,photoCaptionSendStayedOpen:true});
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  await page?.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  report.failure = String(error.stack || error);
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  server.stdin.end();
  await new Promise(done => server.exitCode !== null ? done() : server.once('exit', done));
  console.log(resolve(output, 'report.json'));
}
