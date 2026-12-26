// Full messenger + real CSS + generated large upload. Exercise both a visible
// thumbnail while display is pending and recovery from a failed thumbnail.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
import {generateAuditPhoto,assertVisiblePhoto} from './audit-photo-fixture.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`media-photo-visibility-${Date.now()}`);
mkdirSync(output,{recursive:true});
const photo=generateAuditPhoto(root,resolve(output,'photo.png'));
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
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});
closeSync(log);
const report={scenarios:[],errors:[]};
let browser,page,releaseDisplay;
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
  const upload=await setup.request.post(base+'/api/chats/1/attachments',{headers:{'X-CSRF-Token':auth.csrf_token},multipart:{
    client_id:'visible-gradient',message_client_id:'visible-gradient',width:'2048',height:'1536',
    file:{name:'gradient.png',mimeType:'image/png',buffer:photo},
  }});
  assert.equal(upload.status(),201,await upload.text());
  const payload=await upload.json(),message=payload.message;
  const attachment=message.attachments?.[0] || message.attachment || payload.attachment;
  assert.ok(attachment?.url,JSON.stringify(payload));
  const attachmentPath=new URL(attachment.url,base).pathname;
  await setup.close();
  for(const [name,width,height] of [['mobile',390,844],['desktop',1280,900]]) for(const failedThumbnail of [false,true]) {
    const scenario=`${name}-${failedThumbnail?'failed-thumbnail':'cold-display'}`;
    report.current=scenario;
    const context=await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.addInitScript(({attachmentPath})=>{
      const decode=HTMLImageElement.prototype.decode;
      window.viewerPendingDecodes=[];
      HTMLImageElement.prototype.decode=function() {
        const decoded=decode.call(this),url=new URL(this.src,location.href);
        if(window.holdViewerDecode && !this.isConnected && url.pathname===attachmentPath && !url.searchParams.has('preview')) {
          return decoded.then(()=>new Promise(resolve=>window.viewerPendingDecodes.push({resolve})));
        }
        return decoded;
      };
    },{attachmentPath});
    const requests={original:0,thumb:0,display:0};
    const displayGate=new Promise(done=>releaseDisplay=done);
    await context.route('**/api/attachments/**',async route=>{
      const url=new URL(route.request().url());
      if(url.pathname!==attachmentPath) return route.continue();
      const variant=url.searchParams.get('preview');
      if(!variant) requests.original++;
      if(variant==='thumb') {
        requests.thumb++;
        if(failedThumbnail) return route.fulfill({status:503,contentType:'application/json',headers:{'cache-control':'no-store','retry-after':'2'},body:'{"code":"PREVIEW_UNAVAILABLE"}'});
      }
      if(variant==='display') {requests.display++;await displayGate;}
      return route.continue();
    });
    assert.equal((await context.request.post(base+'/api/auth/demo')).status(),200);
    page=await context.newPage();
    page.on('pageerror',error=>report.errors.push(scenario+': '+error.message));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    const figure=page.locator(`.message-row[data-message-id="${message.id}"] .attachment-image`).first();
    const image=figure.locator('.message-media-open > img:not(.attachment-preview-upgrade, .attachment-preview-retained)');
    await figure.waitFor({state:'visible'});
    let thumbnail=null;
    if(!failedThumbnail) {
      await page.waitForFunction(id=>{
        const image=document.querySelector(`.message-row[data-message-id="${id}"] .message-media-open > img`);
        return image?.naturalWidth>0 && !image.closest('.is-loading') && Number(getComputedStyle(image).opacity)>0.99;
      },message.id);
      thumbnail=await assertVisiblePhoto(root,image,resolve(output,scenario+'-thumbnail.png'));
      assert.equal(await image.getAttribute('data-preview-quality'),'thumb','Display gate must still be closed');
      await page.screenshot({path:resolve(output,scenario+'-pending-app.png')});
    } else {
      await page.waitForFunction(id=>{
        const image=document.querySelector(`.message-row[data-message-id="${id}"] .message-media-open > img`);
        return image?.complete && image.naturalWidth===0;
      },message.id);
      assert.ok((await figure.getAttribute('class')).includes('is-loading'));
    }
    assert.ok(requests.display>0,'Cold/failing thumbnail must begin clear preview preparation');
    const releasedAt=Date.now();releaseDisplay();
    await page.waitForFunction(id=>{
      const figure=document.querySelector(`.message-row[data-message-id="${id}"] .attachment-image`);
      const image=figure?.querySelector('.message-media-open > img');
      return image?.dataset.previewQuality==='display' && image.naturalWidth>0 && !figure.querySelector('.attachment-preview-upgrade')
        && !figure.classList.contains('is-loading') && Number(getComputedStyle(image).opacity)>0.99
        && Number(getComputedStyle(figure,'::after').opacity)<0.01;
    },message.id,{timeout:15000});
    const visibleAfterReleaseMs=Date.now()-releasedAt;
    const finalPhoto=await assertVisiblePhoto(root,image,resolve(output,scenario+'-display.png'));
    // Repeat after the crossfade has finished: source replacement/decode may
    // not re-hide an image which was already made visible.
    await page.waitForTimeout(350);
    assert.equal(await image.evaluate(image=>getComputedStyle(image).opacity),'1');
    assert.equal(requests.original,0,'Chat preview unexpectedly requested the full original');
    await page.screenshot({path:resolve(output,scenario+'-app.png')});
    const previewRequests={...requests};
    let viewer=null;
    if(!failedThumbnail) {
      await page.evaluate(()=>window.holdViewerDecode=true);
      await figure.locator('[data-open-media]').click();
      await page.waitForFunction(()=>window.viewerPendingDecodes.length===1);
      const viewerImage=page.locator('[data-media-viewer-image]');
      await page.waitForFunction(()=>{
        const image=document.querySelector('[data-media-viewer-image]');
        // A slow full-quality upgrade has its own status below the preview.
        // It must never hide, replace or dim the available frame.
        return !!image.closest('.is-photo-preview') && image.naturalWidth>0 && Number(getComputedStyle(image).opacity)>0.99;
      });
      assert.equal(new URL(await viewerImage.getAttribute('src'),base).searchParams.get('preview'),'display');
      const pendingPhoto=await assertVisiblePhoto(root,viewerImage,resolve(output,scenario+'-viewer-pending.png'));
      await page.keyboard.press('Escape');
      await page.locator('[data-media-viewer]').waitFor({state:'hidden'});
      const closedSource=await viewerImage.getAttribute('src');
      await page.evaluate(()=>window.viewerPendingDecodes[0].resolve());
      await page.waitForTimeout(50);
      assert.equal(await viewerImage.getAttribute('src'),closedSource,'Late decode may not revive a closed viewer');
      await figure.locator('[data-open-media]').click();
      await page.waitForFunction(()=>window.viewerPendingDecodes.length===2);
      assert.equal(new URL(await viewerImage.getAttribute('src'),base).searchParams.get('preview'),'display');
      await page.evaluate(()=>window.viewerPendingDecodes[1].resolve());
      await page.waitForFunction(()=>{
        const image=document.querySelector('[data-media-viewer-image]');
        return image.naturalWidth===2048 && !new URL(image.src).searchParams.has('preview') && Number(getComputedStyle(image).opacity)>0.99;
      });
      const originalPhoto=await assertVisiblePhoto(root,viewerImage,resolve(output,scenario+'-viewer-original.png'));
      viewer={pendingPhoto,originalPhoto,closeRejectsLateDecode:true};
      await page.keyboard.press('Escape');
    }
    report.scenarios.push({scenario,requests:previewRequests,thumbnail,finalPhoto,visibleAfterReleaseMs,viewer});
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
  report.status='passed';
} catch(error) {
  report.status='failed';report.failure=String(error.stack||error);process.exitCode=1;
  await page?.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});
  console.error(error);
} finally {
  releaseDisplay?.();
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close();server.stdin.end();
  await new Promise(done=>server.exitCode!==null?done():server.once('exit',done));
  console.log(resolve(output,'report.json'));
}
