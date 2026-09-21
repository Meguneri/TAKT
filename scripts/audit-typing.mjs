// Isolated UI regression audit. Test hooks are injected only into the local response.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', `typing-${Date.now()}`);
mkdirSync(output, { recursive: true });
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}/`;
const python = process.env.TAKT_PYTHON || resolve(root, '.venv/Scripts/python.exe');
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  PORT: String(port), TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0' };
const seed = spawnSync(python, ['scripts/seed-performance.py'], { cwd: root, env, encoding: 'utf8', windowsHide: true });
assert.equal(seed.status, 0, seed.stderr);
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, ['scripts/run-audit-server.py'], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const source = readFileSync(resolve(root, 'static/js/messenger.js'), 'utf8');
const injected = source.replace('  const startRealtime =', `
  window.__typingAudit = {
    type(group = false) {
      const chat = serverState.chats.find(item => Number(item.id) === Number(activeChatId));
      chat.kind = group ? 'group' : 'direct';
      remoteTypingByChat.set(Number(activeChatId), new Map([[2, {user_id:2,name:'Аня',typing:true,expires_at:new Date(Date.now()+60000).toISOString()}]]));
      refreshHeaderStatus();
    },
    stop() { remoteTypingByChat.delete(Number(activeChatId)); refreshHeaderStatus(); },
    receive() {
      const current = conversationCache.get(Number(activeChatId));
      const id = Math.max(...current.messages.map(message => Number(message.id))) + 1;
      const message = { ...current.messages.find(message => !message.mine), id, sender_id:2, sender:'Аня',
        mine:false, provisional:false, body:'Ответ вместо индикатора', kind:'text', attachments:[], attachment:null,
        media:null, reply:null, created_at:new Date().toISOString() };
      renderMessages({...current,messages:[...current.messages,message]},true);
    },
    release() { releaseConversationEnd(); }
  };
  const startRealtime =`);
assert.notEqual(source, injected);
const report = { scenarios: [], errors: [] };
let browser;
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(base+'api/version')).ok) break; } catch {}
    assert.equal(server.exitCode, null);
    await new Promise(done => setTimeout(done, 100));
  }
  browser = await chromium.launch({ executablePath: process.env.TAKT_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  for (const [platform,width,height] of [['android',390,844],['browser',320,720],['windows',1280,800],['macos',1920,1080]]) {
    const context = await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'api/auth/demo');
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${platform}: ${error.message}`));
    await page.route('**/static/js/messenger.js?*', route => route.fulfill({contentType:'application/javascript',body:injected}));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row').first().waitFor();
    await page.waitForTimeout(500);
    // Exercise the shared UI under each shell's CSS, without pretending to run its OS.
    await page.evaluate(platform => { document.documentElement.dataset.appShell=platform==='browser'?'web':'native'; document.documentElement.dataset.nativePlatform=platform; },platform);
    for (const [theme,variant] of [['light',''],['dark',''],['dark','cosmos'],['dark','graphite']]) {
      await page.evaluate(({theme,variant}) => {document.documentElement.dataset.theme=theme;document.documentElement.dataset.themeVariant=variant;window.__typingAudit.type();},{theme,variant});
      await page.waitForTimeout(450);
      const geometry = await page.evaluate(() => {
        const bubble=document.querySelector('.chat-typing-bubble').getBoundingClientRect();
        const label=document.querySelector('[data-chat-typing-label]');
        const area=document.querySelector('.message-area');
        const last=[...area.querySelectorAll('.message-row:not(.is-window-retained)')].at(-1).getBoundingClientRect();
        const incoming=area.querySelector('.message-row:not(.outgoing) .message-bubble').getBoundingClientRect();
        return {width:bubble.width,left:bubble.left,top:bubble.top,bottom:bubble.bottom,
          composerTop:document.querySelector('.composer').getBoundingClientRect().top,
          lastBottom:last.bottom,aligned:Math.abs(incoming.left-bubble.left)<2,
          accessible:label.textContent.includes('печатает'),labelClipped:getComputedStyle(label).clipPath==='inset(50%)',
          overflow:document.documentElement.scrollWidth>innerWidth};
      });
      assert.ok(geometry.width>=48 && geometry.width<=64,JSON.stringify(geometry));
      assert.ok(geometry.aligned,JSON.stringify({platform,geometry}));
      assert.ok(geometry.lastBottom<=geometry.top && geometry.bottom<=geometry.composerTop,JSON.stringify(geometry));
      assert.ok(geometry.accessible && geometry.labelClipped && !geometry.overflow);
      await page.screenshot({path:resolve(output,`${platform}-${variant||theme}.png`)});
      report.scenarios.push({platform,theme,variant,geometry});
      await page.evaluate(()=>window.__typingAudit.stop());
    }
    await page.evaluate(()=>window.__typingAudit.type());
    await page.waitForTimeout(400);
    const exitPositions=await page.evaluate(()=>new Promise(resolve=>{
      const area=document.querySelector('.message-area');
      const last=[...area.querySelectorAll('.message-row:not(.is-window-retained)')].at(-1);
      const positions=[last.getBoundingClientRect().bottom], started=performance.now();
      window.__typingAudit.stop();
      const sample=()=>{
        positions.push(last.getBoundingClientRect().bottom);
        if(performance.now()-started<450)requestAnimationFrame(sample);else resolve(positions);
      };
      requestAnimationFrame(sample);
    }));
    const first=exitPositions[0],last=exitPositions.at(-1);
    assert.ok(last-first>8,'temporary typing space is released');
    assert.ok(exitPositions.some(value=>value>first+1 && value<last-1),'space must collapse gradually, not jump');
    await page.locator('[data-message-input]').fill('Черновик остаётся');
    await page.evaluate(()=>{window.__typingAudit.release();document.querySelector('.message-area').scrollTop-=220;});
    const oldTop=await page.locator('.message-area').evaluate(area=>area.scrollTop);
    await page.evaluate(()=>window.__typingAudit.type(true));
    await page.waitForTimeout(350);
    assert.equal(await page.locator('.message-area').evaluate(area=>area.scrollTop),oldTop);
    assert.equal(await page.locator('[data-chat-typing-author]').textContent(),'Аня');
    await page.evaluate(()=>window.__typingAudit.receive());
    await page.locator('[data-chat-typing]').waitFor({state:'hidden'});
    assert.equal(await page.locator('[data-message-input]').inputValue(),'Черновик остаётся');
    assert.equal(await page.locator('.message-area').evaluate(area=>area.scrollTop),oldTop);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(()=>window.__typingAudit.type());
    assert.equal(await page.locator('.chat-typing-signal i').first().evaluate(dot=>getComputedStyle(dot).animationName),'none');
    await page.evaluate(()=>window.__typingAudit.stop());
    await page.locator('[data-chat-typing]').waitFor({state:'hidden'});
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
