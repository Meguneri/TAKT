import {auditClientScript} from './audit-client-script.mjs';
// Isolated UI regression audit. Test hooks are injected only into the local response.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser, resolveAuditPython } from './audit-python.mjs';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', `typing-${Date.now()}`);
mkdirSync(output, { recursive: true });
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}/`;
const python = resolveAuditPython(root);
const executablePath = resolveAuditBrowser();
assert.ok(executablePath, 'Set TAKT_BROWSER to an available Chromium browser.');
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0' };
const seed = spawnSync(python, ['scripts/seed-performance.py'], { cwd: root, env, encoding: 'utf8', windowsHide: true });
assert.equal(seed.status, 0, seed.stderr);
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, ['scripts/run-audit-server.py'], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const source = readFileSync(resolve(root, 'static/js/messenger-conversations.js'), 'utf8');
const injected = source.replace('  const { compareMessagesChronologically,', `
  window.__typingAudit = {
    type(group = false) {
      const chat = getState().chats.find(item => Number(item.id) === Number(getActiveChatId()));
      chat.kind = group ? 'group' : 'direct';
      remoteTypingByChat.set(Number(getActiveChatId()), new Map([[2, {user_id:2,name:'Аня',typing:true,expires_at:new Date(Date.now()+60000).toISOString()}]]));
      refreshHeaderStatus(); syncChatCardStatus(getActiveChatId());
    },
    stop() { remoteTypingByChat.delete(Number(getActiveChatId())); refreshHeaderStatus(); syncChatCardStatus(getActiveChatId()); },
    rerender() { renderChats(); },
    receive(reaction = false) {
      const current = conversationCache.get(Number(getActiveChatId()));
      const id = Math.max(...current.messages.map(message => Number(message.id))) + 1;
      const message = { ...current.messages.find(message => !message.mine), id, sender_id:2, sender:'Аня',
        mine:false, provisional:false, body:'Ответ вместо индикатора', kind:'text', attachments:[], attachment:null,
        media:null, reply:null, reactions:reaction ? [{emoji:'❤️',count:1,mine:true,users:[{id:2,name:'Аня',avatar:''}]}] : [], created_at:new Date().toISOString() };
      const payload = {...current,messages:[...current.messages,message]};
      // The virtual window remounts rows from this cache on scroll.
      conversationCache.set(Number(getActiveChatId()),payload);
      renderMessages(payload,true);
      return id;
    },
    release() { releaseConversationEnd(); }
  };
  const { compareMessagesChronologically,`);
assert.notEqual(source, injected);
const report = { scenarios: [], errors: [] };
let browser;
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(base+'api/version')).ok) break; } catch {}
    assert.equal(server.exitCode, null);
    await new Promise(done => setTimeout(done, 100));
  }
  browser = await chromium.launch({ executablePath, headless: true,
    args:['--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'] });
  for (const [platform,width,height] of [['android',390,844],['browser',320,720],['windows',1280,800],['macos',1920,1080]]) {
    const context = await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'api/auth/demo');
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${platform}: ${error.message}`));
    await auditClientScript(page, 'messenger-conversations', () => injected);
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.waitForTimeout(500);
    // Exercise the shared UI under each shell's CSS, without pretending to run its OS.
    await page.evaluate(platform => { document.documentElement.dataset.appShell=platform==='browser'?'web':'native'; document.documentElement.dataset.nativePlatform=platform; },platform);
    const drag = (type,x) => page.locator('.message-area').dispatchEvent(type,{
      pointerType:'touch',isPrimary:true,pointerId:23,button:0,buttons:1,clientX:x,clientY:200,
    });
    const revealList = async () => {
      await drag('pointerdown',8);
      await drag('pointermove',Math.round(width*.6));
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('.list-panel')).visibility==='visible' &&
        document.querySelector('.chat-panel').getBoundingClientRect().left>innerWidth*.4,null,{timeout:5000});
    };
    const cancelSwipe = async () => {
      await drag('pointercancel',8);
      await page.waitForFunction(()=>!document.querySelector('.messenger-app').classList.contains('is-chat-back-swiping')
        && Math.abs(document.querySelector('.chat-panel').getBoundingClientRect().left)<1,null,{timeout:5000});
    };
    for (const [theme,variant] of [['light',''],['dark',''],['dark','cosmos'],['dark','graphite']]) {
      await page.evaluate(({theme,variant}) => {
        const root = document.documentElement;
        root.dataset.theme = theme;
        if (variant) root.dataset.themeVariant = variant;
        else delete root.dataset.themeVariant;
        window.__typingAudit.type();
      }, {theme,variant});
      const shot = resolve(output,`${platform}-${variant||theme}.png`);
      if (width < 821) {
        // Check the chat at rest first. A covered list can skip painting
        // but its status must be current when the user starts to go back.
        await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('[data-chat-typing]')).opacity)>.99,
          null,{timeout:5000});
        const card = page.locator('.view-card[data-chat-id="1"]');
        assert.equal(await card.locator('[data-chat-status]').textContent(),'печатает');
        assert.ok(await card.evaluate(node=>node.classList.contains('is-peer-composing')));
        await page.screenshot({path:shot});
        await revealList();
      }
      // A fixed sleep can end before the first painted frame on a busy runner.
      // Require the actual fade-in to finish; missing indicators still time out.
      await page.waitForFunction(() =>
        Number(getComputedStyle(document.querySelector('[data-chat-typing]')).opacity) > .99 &&
        Number(getComputedStyle(document.querySelector('.view-card[data-chat-id="1"]'),'::after').opacity) > .99,
      null, {timeout:5000});
      const geometry = await page.evaluate(() => {
        const area=document.querySelector('.message-area');
        area.scrollTop=area.scrollHeight;
        const last=[...area.querySelectorAll('.message-row:not(.is-window-retained)')].at(-1).getBoundingClientRect();
        const status=document.querySelector('.chat-person span');
        const card=document.querySelector('.view-card[data-chat-id="1"] [data-chat-status]');
        const indicator=document.querySelector('[data-chat-typing]');
        const indicatorStyle=getComputedStyle(indicator);
        const line=indicator.getBoundingClientRect();
        const stage=document.querySelector('.message-stage').getBoundingClientRect();
        const cardNode=document.querySelector('.view-card[data-chat-id="1"]');
        return {lastBottom:last.bottom,paddingBottom:Number.parseFloat(getComputedStyle(area).paddingBottom),
          status:status.textContent,cardStatus:card.textContent,indicatorText:indicator.textContent.trim(),
          indicatorOpacity:Number(indicatorStyle.opacity),indicatorPosition:indicatorStyle.position,
          indicatorTransition:indicatorStyle.transitionDuration,indicatorTop:line.top,
          lineLeft:line.left,lineRight:line.right,stageLeft:stage.left,stageRight:stage.right,
          cardGlowOpacity:Number(getComputedStyle(cardNode,'::after').opacity),
          statusAnimation:getComputedStyle(status).animationName,
          statusColor:getComputedStyle(status).color,
          labelColor:getComputedStyle(status.querySelector('.chat-header-typing-label')).color,
          dots:[...status.querySelectorAll('.chat-header-typing-dots i')].map(dot=>({
            animation:getComputedStyle(dot).animationName,
            color:getComputedStyle(dot).backgroundColor,
            center:(dot.getBoundingClientRect().top+dot.getBoundingClientRect().bottom)/2,
            offset:new DOMMatrix(getComputedStyle(dot).transform).m42,
          })),
          labelCenter:(()=>{const bounds=status.querySelector('.chat-header-typing-label')?.getBoundingClientRect();return bounds?(bounds.top+bounds.bottom)/2:null;})(),
          overflow:document.documentElement.scrollWidth>innerWidth};
      });
      assert.equal(geometry.status,'печатает',JSON.stringify({platform,geometry}));
      assert.equal(geometry.cardStatus,'печатает',JSON.stringify({platform,geometry}));
      assert.equal(geometry.indicatorText,'печатает',JSON.stringify({platform,geometry}));
      assert.equal(geometry.indicatorPosition,'absolute',JSON.stringify({platform,geometry}));
      assert.ok(geometry.indicatorOpacity>.1 && geometry.indicatorTransition.includes('0.42s'),JSON.stringify({platform,geometry}));
      assert.ok(geometry.cardGlowOpacity>.1 && geometry.cardGlowOpacity<=1,JSON.stringify({platform,geometry}));
      assert.ok(Math.abs(geometry.lineLeft-geometry.stageLeft)<=1 && Math.abs(geometry.lineRight-geometry.stageRight)<=1,JSON.stringify({platform,geometry}));
      assert.ok(geometry.lastBottom<=geometry.indicatorTop+1,JSON.stringify({platform,geometry}));
      assert.equal(geometry.statusAnimation,'none');
      assert.equal(geometry.labelColor,geometry.statusColor);
      assert.equal(geometry.dots.length,3,JSON.stringify({platform,geometry}));
      assert.ok(geometry.dots.every(dot=>dot.animation==='takt-header-typing-dot' &&
        dot.color===geometry.statusColor &&
        Math.abs(dot.center-dot.offset-geometry.labelCenter)<.1 && dot.offset>=-2 && dot.offset<=0),JSON.stringify({platform,geometry}));
      assert.ok(geometry.paddingBottom<=(width<521?19.5:17.5) && geometry.indicatorTop-geometry.lastBottom<24 && !geometry.overflow,JSON.stringify(geometry));
      if (width >= 821) await page.screenshot({path:shot});
      report.scenarios.push({platform,theme,variant,geometry});
      // Observe intermediate frames inside the renderer, without a round trip
      // that can arrive after the entire 420 ms transition has already ended.
      const fade=await page.evaluate(async()=>{
        window.__typingAudit.stop();
        const deadline=performance.now()+5000;
        const intermediate=[false,false];
        while(performance.now()<deadline){
          await new Promise(resolve=>requestAnimationFrame(resolve));
          const opacity=[Number(getComputedStyle(document.querySelector('[data-chat-typing]')).opacity),
            Number(getComputedStyle(document.querySelector('.view-card[data-chat-id="1"]'),'::after').opacity)];
          opacity.forEach((value,index)=>{if(value>0&&value<1)intermediate[index]=true;});
          if(opacity.every(value=>value<.03))return {intermediate,finished:true};
        }
        return {intermediate,finished:false};
      });
      assert.deepEqual(fade,{intermediate:[true,true],finished:true},`${platform}/${theme}/${variant}: both accents must fade progressively`);
      if (width < 821) await cancelSwipe();
    }
    const positions=await page.evaluate(()=>{
      const area=document.querySelector('.message-area');
      const last=[...area.querySelectorAll('.message-row:not(.is-window-retained)')].at(-1);
      const positions=[last.getBoundingClientRect().bottom];
      window.__typingAudit.type();
      positions.push(last.getBoundingClientRect().bottom);
      window.__typingAudit.stop();
      positions.push(last.getBoundingClientRect().bottom);
      return positions;
    });
    assert.ok(Math.max(...positions)-Math.min(...positions)<=1,'typing overlay must not move settled messages');
    if (width < 821) await revealList();
    const stableCard=await page.evaluate(()=>{
      window.__typingAudit.stop();
      const before=document.querySelector('.view-card[data-chat-id="1"]');
      window.__typingAudit.type();
      window.__typingAudit.rerender();
      const after=document.querySelector('.view-card[data-chat-id="1"]');
      return {same:before===after,visible:Number(getComputedStyle(after,'::after').opacity)};
    });
    assert.ok(stableCard.same,'typing card should survive list refreshes so its glow can transition');
    await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('.view-card[data-chat-id="1"]'),'::after').opacity)>.99,null,{timeout:5000});
    const fadingCard=await page.evaluate(async()=>{
      const before=document.querySelector('.view-card[data-chat-id="1"]');
      window.__typingAudit.stop();
      window.__typingAudit.rerender();
      const after=document.querySelector('.view-card[data-chat-id="1"]');
      const result={same:before===after,opacity:Number(getComputedStyle(after,'::after').opacity),progressive:false};
      const deadline=performance.now()+5000;
      while(performance.now()<deadline){
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const opacity=Number(getComputedStyle(after,'::after').opacity);
        if(opacity>0&&opacity<1){result.progressive=true;break;}
        if(opacity===0)break;
      }
      return result;
    });
    assert.ok(fadingCard.same && fadingCard.opacity>.9,'glow must start its exit fade even across a list refresh');
    assert.ok(fadingCard.progressive,'glow should fade out progressively after a list refresh');
    if (width < 821) await cancelSwipe();
    await page.locator('[data-message-input]').fill('Черновик остаётся');
    await page.evaluate(()=>{window.__typingAudit.release();document.querySelector('.message-area').scrollTop-=220;});
    const oldTop=await page.locator('.message-area').evaluate(area=>area.scrollTop);
    // Inspect the UI in the same browser task that installs the synthetic
    // group typing state. A periodic state refresh is allowed to replace the
    // fixture immediately afterwards and must not make this audit flaky.
    const groupTyping=await page.evaluate(()=>{
      window.__typingAudit.type(true);
      return {
        scrollTop:document.querySelector('.message-area').scrollTop,
        status:document.querySelector('.chat-person span').textContent,
      };
    });
    assert.equal(groupTyping.scrollTop,oldTop);
    assert.equal(groupTyping.status,'Аня печатает');
    await page.evaluate(()=>window.__typingAudit.receive());
    assert.equal(await page.locator('.chat-panel').evaluate(panel=>panel.classList.contains('is-peer-composing')),false);
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Черновик остаётся');
    assert.equal(await page.locator('.message-area').evaluate(area=>area.scrollTop),oldTop);
    if (width < 821) {
      for (const viewportHeight of [height, Math.round(height * .58)]) {
        await page.setViewportSize({width,height:viewportHeight});
        for (const reaction of [false,true]) {
          // Finish the scroll from the old reading anchor before testing the
          // live end. A virtual placeholder is not a message or a visual gap.
          await page.evaluate(()=>{
            const area=document.querySelector('.message-area');
            area.scrollTop=area.scrollHeight;
          });
          await page.waitForFunction(()=>!document.querySelector('.conversation-window-spacer.is-bottom'),
            null,{timeout:5000});
          const spacing=await page.evaluate(reactionEnabled=>{
            const received=window.__typingAudit.receive(reactionEnabled);
            const area=document.querySelector('.message-area'); area.scrollTop=area.scrollHeight;
            window.__typingAudit.type();
            const last=[...area.querySelectorAll('.message-row:not(.is-window-retained)')].at(-1);
            if(Number(last.dataset.messageId)!==received) throw new Error('Newest incoming message not mounted');
            for(const animation of last.getAnimations({subtree:true})) if(Number.isFinite(animation.effect.getComputedTiming().endTime)) animation.finish();
            area.scrollTop=area.scrollHeight;
            const reaction=last.querySelector('.message-reaction');
            const control=reaction?.getBoundingClientRect();
            const bubble=last.querySelector('.message-bubble').getBoundingClientRect();
            const bottom=last.getBoundingClientRect().bottom;
            if (reactionEnabled && (!control || control.top >= bubble.bottom || control.bottom <= bubble.bottom
                || Math.abs(control.right - bubble.right) > 12 || control.right > innerWidth)) {
              throw new Error('Incoming reaction must hug the lower right bubble corner');
            }
            const composer=document.querySelector('.composer').getBoundingClientRect();
            const typing=document.querySelector('.chat-composing-status').getBoundingClientRect();
            return {gap:composer.top-bottom,typingGap:typing.top-bottom,touchHeight:control?.height,touchBottom:control?.bottom,composerTop:composer.top};
          },reaction);
          assert.ok(spacing.gap>=17&&spacing.gap<=24,`Compact mobile bottom gap: ${JSON.stringify(spacing)}`);
          assert.ok(spacing.typingGap>=0,`Typing overlaps content: ${JSON.stringify(spacing)}`);
          if(reaction) assert.ok(spacing.touchHeight>=43.5&&spacing.touchBottom<=spacing.composerTop,`Reaction keeps a full target outside the composer: ${JSON.stringify(spacing)}`);
          await page.screenshot({path:resolve(output,`${platform}-compact-${viewportHeight}-${reaction}.png`)});
          report.scenarios.push({platform,viewportHeight,reaction,spacing});
        }
      }
    }
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  if (browser) {
    await Promise.race([
      browser.close(),
      new Promise(done => setTimeout(done, 5000)),
    ]);
  }
  await new Promise(done => {
    if (server.exitCode !== null || server.signalCode !== null) { done(); return; }
    const timer = setTimeout(() => { server.kill('SIGKILL'); done(); }, 5000);
    server.once('exit', () => { clearTimeout(timer); done(); });
    server.stdin.end();
    server.kill();
  });
}
console.log(resolve(output,'report.json'));
