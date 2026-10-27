// Persistent microphone controls against an isolated local fixture and Chromium fake audio.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const root = process.cwd(), output = resolve(root, 'output/ui-audit', 'voice-' + Date.now());
mkdirSync(output, {recursive:true});
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = 'http://127.0.0.1:' + port;
const env = {...process.env, TAKT_AUDIT_FIXTURE:output, TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'), TAKT_BACKUP_FOLDER:resolve(output,'backups'),
  TAKT_DEMO_MODE:'1', TAKT_PRODUCTION:'0', TAKT_COOKIE_SECURE:'0', TAKT_FEEDS_ENABLED:'0',
  TAKT_HOST:'127.0.0.1', PORT:String(port), TAKT_SECRET_KEY:'isolated-voice-audit',
  TAKT_FCM_SERVICE_ACCOUNT_B64:'', TAKT_VAPID_PRIVATE_KEY:'', TAKT_ALERT_WEBHOOK_URL:''};
const log = openSync(resolve(output,'server.log'),'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'],
  {cwd:root,env,stdio:['pipe',log,log],windowsHide:true});
closeSync(log);
const report = {scenarios:[],errors:[]};
let browser, page;
try {
  for(let i=0;i<100;i++) {
    assert.equal(server.exitCode,null,'Fixture exited');
    try { if((await fetch(base + '/api/version')).ok) break; } catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true,
    args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']});
  for (const [name,width,height,theme,motion] of [
    ['desktop',1280,900,'dark','no-preference'], ['mobile',390,844,'cosmos','no-preference'],
    ['mobile-small-reduced',320,740,'light','reduce'],
  ]) {
    const context = await browser.newContext({viewport:{width,height},hasTouch:width<821,
      isMobile:width<821,serviceWorkers:'block',permissions:['microphone'],reducedMotion:motion});
    const auth = await(await context.request.post(base + '/api/auth/demo')).json();
    const preferences = await context.request.patch(base + '/api/preferences/appearance', {
      headers:{'X-CSRF-Token':auth.csrf_token},data:{theme,message_color:'auto'}});
    assert.equal(preferences.status(),200);
    await context.addInitScript(() => {
      window.auditVoiceTracks = [];
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => {
        const stream = await get(options); window.auditVoiceTracks.push(...stream.getTracks()); return stream;
      };
      const schedule = window.setTimeout.bind(window);
      window.setTimeout = (callback, ms, ...args) => {
        if(ms===120000 && String(callback).includes("stopVoiceRecording")) window.auditVoiceAutoStop = callback;
        return schedule(callback, ms, ...args);
      };
    });
    page = await context.newPage();
    page.on('pageerror', error=>report.errors.push(name + ': ' + error.message));
    const uploads=[];
    page.on('request', request=>{if(/\/api\/chats\/\d+\/attachments$/.test(new URL(request.url()).pathname)) uploads.push(request.url());});
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.waitForFunction(()=>document.querySelector('.message-area')?.getAttribute('aria-busy')!=='true');
    const draft = 'Keep my text draft ' + name;
    await page.locator('[data-message-input]').fill(draft);
    const panel=page.locator('[data-voice-recording]');
    const start = async()=>{
      await page.locator('[data-action="attach"]').click();
      await page.locator('[data-attachment="voice"]').click();
      await page.waitForFunction(()=>document.querySelector('[data-voice-recording]')?.dataset.state==='recording');
    };
    const tracksStopped=async()=>assert.ok(await page.evaluate(()=>window.auditVoiceTracks.every(track=>track.readyState==='ended')));
    await start();
    await page.waitForTimeout(name==='desktop'?9000:1300);
    assert.equal(await panel.isVisible(),true);
    const elapsed=await panel.locator('[data-voice-time]').innerText();
    assert.notEqual(elapsed,'0:00');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    const rect=await panel.boundingBox();
    assert.ok(rect.x>=0 && rect.y>=0 && rect.x+rect.width<=width+1 && rect.y+rect.height<=height+1);
    await page.screenshot({path:resolve(output,name+'-recording.png')});
    if(width>821) {await panel.locator('[data-voice-stop]').focus(); await page.keyboard.press('Enter');}
    else await panel.locator('[data-voice-stop]').click();
    await page.waitForFunction(()=>document.querySelector('[data-voice-recording]')?.dataset.state==='review');
    await tracksStopped();
    assert.equal(uploads.length,0);
    await page.locator('[data-voice-preview]').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(()=>document.querySelector('[data-voice-preview]').currentTime>0);
    await page.screenshot({path:resolve(output,name+'-review.png')});
    await panel.locator('[data-voice-cancel]').click();
    assert.equal(await panel.isVisible(),false);
    assert.equal(uploads.length,0);
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),draft);

    // Navigating away must not silently change the destination or lose the indicator.
    await start();
    const originalTitle=await panel.locator('[data-voice-destination]').innerText();
    if(width<821) await page.locator('[data-action="mobile-back"]').click();
    const other=page.locator('.view-card[data-chat-id]:not([data-chat-id="1"])').first();
    await other.click();
    await page.waitForFunction(()=>document.querySelector('.message-area')?.getAttribute('aria-busy')!=='true');
    assert.equal(await panel.isVisible(),true);
    assert.equal(await panel.locator('[data-voice-destination]').innerText(),originalTitle);
    await page.waitForTimeout(1000);
    const sent=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/chats/1/attachments'&&response.request().method()==='POST');
    // Existing repeated Voice selection remains the fast-send gesture.
    await page.locator('[data-action="attach"]').click();
    await page.locator('[data-attachment="voice"]').click();
    assert.equal((await sent).status(),201);
    await panel.waitFor({state:'hidden'});
    assert.equal(uploads.length,1);
    await tracksStopped();

    if(width<821) await page.locator('[data-action="mobile-back"]').click();
    await page.locator('.view-card[data-chat-id="1"]').click();
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),draft);
    await start(); await page.waitForTimeout(800);
    await page.evaluate(()=>window.auditVoiceAutoStop());
    await page.waitForFunction(()=>document.querySelector('[data-voice-recording]')?.dataset.state==='review');
    assert.equal(uploads.length,1,'Auto-stop must not upload');
    await tracksStopped();
    await panel.locator('[data-voice-cancel]').click();

    await start();
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
    assert.equal(await panel.isVisible(),false);
    assert.equal(uploads.length,1);
    await tracksStopped();
    if(motion==='reduce') assert.equal(await panel.evaluate(el=>getComputedStyle(el).animationName),'none');
    report.scenarios.push({name,viewport:[width,height],persistentIndicator:true,elapsed,previewPlayback:true,
      originalChatFastSend:true,draftPreserved:true,cancelNeverUploads:true,autoStopReview:true,pagehideStopsMic:true,keyboard:width>821,reducedMotion:motion==='reduce'});
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error) {
  report.failure=String(error.stack||error);
  await page?.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close();
  server.stdin.end();
  await new Promise(done=>server.exitCode!==null?done():server.once('exit',done));
  console.log(resolve(output,'report.json'));
}
