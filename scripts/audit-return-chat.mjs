// Full return journey with a real local database, a 600-message history and generated photos.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,openSync,closeSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
import {generateAuditPhoto} from './audit-photo-fixture.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`return-chat-${Date.now()}-${process.pid}`);
mkdirSync(output,{recursive:true});
const photo=generateAuditPhoto(root,resolve(output,'photo.png'),960,720);
const socket=createServer();
await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;
await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),
  TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',
  TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_SECRET_KEY:'isolated-photo-visibility-audit',
  TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const seed=spawnSync(resolveAuditPython(root),['scripts/seed-performance.py'],{env,cwd:root,encoding:'utf8'});
assert.equal(seed.status,0,seed.stderr);
// Use TAKT_RETURN_IDLE_MS=120000 for a longer idle sample. Chrome's renderer
// task duration is not a GPU, device temperature or native power reading.
const widths=process.env.TAKT_RETURN_WIDTH?[Number(process.env.TAKT_RETURN_WIDTH)]:[1280,390];
assert.ok(widths.every(width=>width===1280 || width===390));
const idleMs=Number(process.env.TAKT_RETURN_IDLE_MS || 1500);
assert.ok(Number.isFinite(idleMs) && idleMs>=0);
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});
closeSync(log);
const report={scenarios:[],errors:[]};
let browser;
try {
  let ready=false;
  for(let index=0;index<100;index++) {
    assert.equal(server.exitCode,null,'Fixture exited');
    try { if((await fetch(base+'/api/version')).ok) {ready=true;break;} } catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  assert.ok(ready,'Fixture did not start');
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const setup=await browser.newContext();
  const auth=await (await setup.request.post(base+'/api/auth/demo')).json();
  const ids=[];
  for(let index=0;index<4;index++) {
    const id='return-photo-'+index;
    const upload=await setup.request.post(base+'/api/chats/1/attachments',{headers:{'X-CSRF-Token':auth.csrf_token},multipart:{
      client_id:id,message_client_id:id,width:'960',height:'720',file:{name:id+'.png',mimeType:'image/png',buffer:photo},
    }});
    assert.equal(upload.status(),201,await upload.text());
    ids.push((await upload.json()).message.id);
  }
  await setup.close();
  for(const width of widths) for(const theme of ['graphite','aurora']) {
    const mobile=width<821;
    const context=await browser.newContext({viewport:{width,height:844},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    assert.equal((await context.request.post(base+'/api/auth/demo')).status(),200);
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>report.errors.push(error.message));
    const scenario={width,theme,idleMs};
    report.scenarios.push(scenario);
    const press=locator=>mobile?locator.tap():locator.click();
    const chat=id=>page.locator('.view-card[data-chat-id="'+id+'"]');
    // The inbox can re-sort as unread counts settle after restart. Activate
    // the selected row, never an obsolete coordinate from a prior frame.
    const open=async id=>{
      await chat(id).waitFor();
      await chat(id).evaluate(button=>button.click());
    };
    const area=page.locator('.message-area');
    const row=id=>area.locator('.message-row[data-message-id="'+id+'"]');
    await page.goto(base);
    await chat(1).waitFor();
    await page.locator('.messenger-app:not(.is-booting)').waitFor();
    // Let first-run account initialization settle before making a choice.
    await page.waitForFunction(()=>Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-revision.v1:'))
      && !Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')));
    await page.locator('[data-'+(mobile?'mobile-':'')+'theme-choice="'+theme+'"]').evaluate(node=>node.click());
    await page.waitForFunction(theme=>document.documentElement.dataset.themeVariant===theme,theme);
    await page.waitForFunction(theme=>Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-revision.v1:')
      && JSON.parse(localStorage.getItem(key)).theme===theme),theme);
    await page.reload();
    await chat(1).waitFor();
    await page.locator('.messenger-app:not(.is-booting)').waitFor();
    const restored=await page.evaluate(()=>document.documentElement.dataset.themeVariant);
    if(restored!==theme) scenario.appearance=await page.evaluate(()=>Object.fromEntries(
      Object.entries(localStorage).filter(([key])=>key.startsWith('takt.appearance-')||key==='takt.theme')));
    assert.equal(restored,theme);
    await open(1);
    const id=ids.at(-1);
    const focusPhoto=async()=>{
      await row(id).waitFor();
      await area.evaluate(node=>node.scrollTop=node.scrollHeight);
      await page.waitForFunction(id=>{
        const picture=document.querySelector('.message-row[data-message-id="'+id+'"] .message-media-open > img');
        return picture?.dataset.previewQuality==='display' && picture.naturalWidth>0 && !picture.closest('.is-loading');
      },id);
    };
    await focusPhoto();
    await page.waitForTimeout(1000);
    const cdp=await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const metric=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
    const before=await metric();
    await page.waitForTimeout(idleMs);
    const idle=await metric();
    scenario.idleTaskMs=Math.round(1000*(idle.TaskDuration-before.TaskDuration));
    scenario.scroll=await area.evaluate(async(area,id)=>{
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      const photo=()=>area.querySelector('.message-row[data-message-id="'+id+'"] .message-media-open > img');
      const gap=()=>area.scrollHeight-area.clientHeight-area.scrollTop;
      const samples=[];
      const start=photo().getBoundingClientRect().top;
      let last=await frame();
      for(const direction of [-1,1]) for(let step=0;step<30;step++) {
        area.scrollTop+=direction*100;
        const now=await frame();
        samples.push(now-last);last=now;
      }
      area.scrollTop=area.scrollHeight;
      await frame();
      const first=photo();
      const ready=first?.naturalWidth>0 && first.dataset.previewQuality==='display' && !first.closest('.is-loading');
      await new Promise(done=>setTimeout(done,300));
      samples.sort((a,b)=>a-b);
      return {p95Ms:Math.round(samples[Math.floor(samples.length*.95)]),slow:samples.filter(ms=>ms>50).length,
        ready:!!ready,jump:Math.abs(photo().getBoundingClientRect().top-start),gap:gap()};
    },id);
    // Force a real virtual-window eviction, then inspect the returning row
    // synchronously at insertion, before a slow image request could hide a miss.
    const old=await row(id).elementHandle();
    for(let i=0;i<4 && await old.evaluate(el=>el.isConnected);i++) {
      await area.evaluate(area=>{
        area.dispatchEvent(new WheelEvent('wheel',{deltaY:-600,bubbles:true}));
        area.scrollTop=60;
      });
      await page.waitForTimeout(350);
    }
    assert.equal(await old.evaluate(el=>el.isConnected),false,'the original photo row never left the window');
    await old.dispose();
    await area.evaluate((area,id)=>{
      window.photoRestored=null;
      const observer=new MutationObserver(()=>{
        const img=area.querySelector('.message-row[data-message-id="'+id+'"] .message-media-open > img');
        if(!img) return;
        observer.disconnect();
        window.photoRestored={width:img.naturalWidth,quality:img.dataset.previewQuality,busy:!!img.closest('.is-loading')};
      });
      observer.observe(area,{childList:true,subtree:true});
    },id);
    for(let i=0;i<5 && !await row(id).count();i++) {
      await area.evaluate(node=>node.scrollTop=node.scrollHeight);
      await page.waitForTimeout(200);
    }
    await page.waitForFunction(()=>window.photoRestored);
    scenario.remount=await page.evaluate(()=>window.photoRestored);
    assert.ok(scenario.remount.width>160 && scenario.remount.quality==='display' && !scenario.remount.busy,
      'a cached photo was missing on the first returning frame');
    if(mobile) await press(page.locator('[data-action="mobile-back"]'));
    await open(2);
    await area.locator('.message-row .message-media-open').first().waitFor();
    await row(id).waitFor({state:'detached'});
    if(mobile) await press(page.locator('[data-action="mobile-back"]'));
    await open(1);
    await focusPhoto();
    scenario.viewer=await row(id).locator('[data-open-media]').evaluate(button=>{
      button.click();
      const image=document.querySelector('[data-media-viewer-image]');
      return {ready:image.naturalWidth>0,flash:!!image.closest('.is-loading')};
    });
    await page.waitForFunction(()=>document.querySelector('[data-media-viewer-stage]').getAttribute('aria-busy')==='false');
    // Hold the authenticated HEAD until after the user has closed the
    // viewer and sent a message. Verify the actual browser download.
    let resume;
    const pending=new Promise(resolve=>{resume=resolve;});
    const attachment=/\/api\/attachments\/\d+\?download=1$/;
    const checking=page.waitForRequest(request=>request.method()==='HEAD' && attachment.test(request.url()));
    await page.route(attachment,async route=>{
      if(route.request().method()==='HEAD') await pending;
      await route.continue();
    });
    const downloadButton=page.locator('[data-viewer-download]');
    await press(downloadButton);
    await checking;
    assert.equal(await downloadButton.getAttribute('aria-busy'),'true');
    const panels=page.locator('[data-download-status], [data-toast]:visible');
    assert.equal(await panels.count(),0);
    await page.keyboard.press('Escape');
    await page.locator('[data-media-viewer]').waitFor({state:'hidden'});
    await page.evaluate(()=>{
      const area=document.querySelector('.message-area');
      document.addEventListener('click',event=>{
        if(!event.target.closest('[data-action="send"]')) return;
        const start=performance.now();
        const previous=area.querySelectorAll('.message-row.outgoing').length;
        window.outgoingMs=null;
        const observer=new MutationObserver(()=>{
          if(area.querySelectorAll('.message-row.outgoing').length<=previous) return;
          observer.disconnect();
          requestAnimationFrame(()=>{window.outgoingMs=Math.round(performance.now()-start);});
        });
        observer.observe(area,{childList:true});
      },true);
    });
    const send=async action=>{
      const body=action+' '+width+' '+theme;
      await page.locator('[data-message-input]').fill(body);
      const start=Date.now();
      await press(page.locator('[data-action="send"]'));
      const outgoing=area.locator('.message-row.outgoing[data-message-body="'+body+'"]');
      await outgoing.waitFor();
      scenario[action+'Ms']=Date.now()-start;
      await page.waitForFunction(body=>Number(document.querySelector('.message-row.outgoing[data-message-body="'+body+'"]')?.dataset.messageId)>0,body);
      await page.waitForFunction(()=>window.outgoingMs!==null);
      scenario[action+'FrameMs']=await page.evaluate(()=>window.outgoingMs);
      return outgoing;
    };
    const source=await send('send');
    assert.equal(await panels.count(),0);
    const completed=page.waitForEvent('download');
    resume();
    const saved=await completed;
    assert.equal(await saved.failure(),null);
    scenario.originalDownloaded=readFileSync(await saved.path()).equals(photo);
    assert.ok(scenario.originalDownloaded,'the saved photo must match the original bytes');
    assert.equal(await panels.count(),0);
    await press(source.locator('.message-body'));
    await press(page.locator('[data-action="menu-reply"]'));
    const reply=await send('reply');
    assert.equal(await reply.locator('[data-reply-id]').getAttribute('data-reply-id'),await source.getAttribute('data-message-id'));
    await page.waitForTimeout(350);
    scenario.bottomGap=await area.evaluate(node=>node.scrollHeight-node.clientHeight-node.scrollTop);
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),theme);
    console.log(scenario);
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
  for(const result of report.scenarios) {
    assert.ok(result.scroll.ready,'a repeated photo lost its sharp frame');
    assert.ok(result.scroll.jump<=2 && Math.abs(result.scroll.gap)<=2 && Math.abs(result.bottomGap)<=2,'unstable history');
    assert.deepEqual(result.viewer,{ready:true,flash:false});
  }
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  console.log(output);
  await browser?.close();
  server.stdin.end();
}
