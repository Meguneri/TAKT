// Exercise saved appearance through a process/document restart with a failed
// preferences PATCH, using an isolated account/database and normal application.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`appearance-restart-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [1280,390]) {
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    const setRemote=theme=>context.request.patch(base+'/api/preferences/appearance',{headers:{'X-CSRF-Token':auth.csrf_token},data:{theme,message_color:'auto'}});
    assert.equal((await setRemote('dark')).status(),200);
    await context.addInitScript(()=>{localStorage.setItem('takt.wallpaper.rotate','false');localStorage.setItem('takt.wallpaper.selected','nebula');});page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${width}: ${error.message}`));
    let blocked=0;
    await page.route('**/api/preferences/appearance',route=>{if(route.request().method()==='PATCH'){blocked++;return route.abort();}return route.continue();});
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    // Wait for the actual aborted PATCH instead of assuming that background
    // preference delivery starts within 350 ms on every release machine.
    await Promise.all([
      page.waitForEvent('requestfailed',{predicate:request=>request.method()==='PATCH'
        &&new URL(request.url()).pathname==='/api/preferences/appearance',timeout:15000}),
      page.locator(width<821?'[data-mobile-theme-choice="cosmos"]':'[data-theme-choice="cosmos"]').evaluate(button=>button.click()),
    ]);
    await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='cosmos');
    await page.waitForFunction(()=>Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')));
    assert.ok(blocked>0,'Reproduce failed appearance delivery');
    await page.locator('[data-message-color-choice="rose"]').evaluate(button=>button.click());
    // Another device resaves the same values: the revision changed, but neither
    // selected field conflicts. The queued local choice must survive restart.
    assert.equal((await setRemote('dark')).status(),200);
    // No init script reseeds storage: the new document must recover the local
    // choice even after receiving the server's still-old dark appearance.
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),'cosmos');
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.messageColor),'rose');
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.theme,'dark');
    if(width<821) {
      assert.match(await page.locator('.list-panel').evaluate(node=>getComputedStyle(node).backgroundImage),/cosmos-mobile-nebula\.png/);
      assert.equal(await page.locator('[data-cosmos-panorama]').getAttribute('src'),null);
    } else await page.waitForFunction(()=>document.querySelector('[data-cosmos-panorama]').naturalWidth>0);
    await page.screenshot({path:resolve(output,`${width}-restored.png`)});
    await page.unroute('**/api/preferences/appearance');
    await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')),null,{timeout:18000});
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.theme,'cosmos');
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.message_color,'rose');
    assert.equal((await setRemote('graphite')).status(),200);
    await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='graphite');
    // Reproduce a background refresh while the user is already in the app.
    // Server timestamps include microseconds that Date.parse alone discards.
    const chosen=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/api/preferences/appearance'));
    await page.locator(width<821?'[data-mobile-theme-choice="kda-firestar"]':'[data-theme-choice="kda-firestar"]').evaluate(button=>button.click());
    await page.locator('[data-message-color-choice="rose"]').evaluate(button=>button.click());
    await chosen;
    await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')));
    const acknowledged=await page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key=>key.startsWith('takt.appearance-revision.v1:')))));
    assert.equal(acknowledged.theme,'kda-firestar');assert.equal(acknowledged.message_color,'rose');
    const staleStamp=acknowledged.updated_at.replace(/\.(\d{3})\d{3}/,'.$1000');
    assert.equal(Date.parse(staleStamp),Date.parse(acknowledged.updated_at));
    for(const [label,stamp]of [['same-millisecond',staleStamp],['equal-revision',acknowledged.updated_at]]){
      let injected=0;
      const rewrite=async route=>{const response=await route.fetch();const state=await response.json();state.appearance={theme:'dark',message_color:'auto',updated_at:stamp};injected++;await route.fulfill({response,body:JSON.stringify(state)});};
      await page.route('**/api/state',rewrite);
      await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('online'));});
      const deadline=Date.now()+15000;while(!injected&&Date.now()<deadline)await page.waitForTimeout(100);
      assert.ok(injected,`${width}/${label}: background state probe did not run`);
      await page.waitForTimeout(350);
      assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),'kda-firestar',`${width}/${label}: theme rolled back`);
      assert.equal(await page.evaluate(()=>document.documentElement.dataset.messageColor),'rose',`${width}/${label}: color rolled back`);
      await page.unroute('**/api/state',rewrite);
      report.scenarios.push({width,backgroundSnapshot:label,themePreserved:true,colorPreserved:true});
    }
    assert.equal((await setRemote('graphite')).status(),200);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='graphite'&&!document.documentElement.dataset.messageColor,null,{timeout:15000});
    // A different device saves KDA while this page still has a failed PATCH.
    // Its background retry must be rejected and adopt the newer server choice.
    const offline=route=>route.request().method()==='PATCH'?route.abort():route.continue();
    await page.route('**/api/preferences/appearance',offline);
    await Promise.all([
      // Under load the theme PATCH can fail before the next click reaches the
      // page. Reproduce a failed final choice, not an unattempted fresh color.
      page.waitForEvent('requestfailed',{predicate:request=>request.method()==='PATCH'
        &&request.url().endsWith('/api/preferences/appearance')&&request.postDataJSON()?.message_color==='blue'}),
      (async()=>{
        await page.locator(width<821?'[data-mobile-theme-choice="cosmos"]':'[data-theme-choice="cosmos"]').evaluate(button=>button.click());
        await page.locator('[data-message-color-choice="blue"]').evaluate(button=>button.click());
      })(),
    ]);
    const later=await context.request.patch(base+'/api/preferences/appearance',{headers:{'X-CSRF-Token':auth.csrf_token},data:{theme:'kda-firestar',message_color:'raspberry'}});
    assert.equal(later.status(),200);const latest=(await later.json()).appearance;
    const rejected=page.waitForResponse(response=>response.status()===409&&response.url().endsWith('/api/preferences/appearance'));
    await page.unroute('**/api/preferences/appearance',offline);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));await rejected;
    await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')));
    assert.deepEqual((await(await context.request.get(base+'/api/state')).json()).appearance,latest);
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),'kda-firestar');
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.messageColor),'raspberry');
    report.scenarios.push({width,oldOfflineWriteRejected:true,newerAccountChoicePreserved:true});
    // A fresh color change is still allowed: merge it once with the theme
    // another device saves between this page's read and its first PATCH.
    assert.equal((await setRemote('graphite')).status(),200);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='graphite'&&!document.documentElement.dataset.messageColor,null,{timeout:15000});
    const writes=[];
    const race=async route=>{if(route.request().method()==='PATCH'){
      writes.push(route.request().postDataJSON());if(writes.length===1)assert.equal((await setRemote('kda-firestar')).status(),200);
    }await route.continue();};
    await page.route('**/api/preferences/appearance',race);
    await page.locator('[data-message-color-choice="rose"]').evaluate(button=>button.click());
    await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')));
    const merged=(await(await context.request.get(base+'/api/state')).json()).appearance;
    assert.equal(writes.length,2);assert.deepEqual(writes[1].fields,['message_color']);
    assert.equal(merged.theme,'kda-firestar');assert.equal(merged.message_color,'rose');
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),'kda-firestar');
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.messageColor),'rose');
    await page.unroute('**/api/preferences/appearance',race);
    report.scenarios.push({width,freshColorMergedWithoutThemeRollback:true});
    report.scenarios.push({width,failedDeliveryRestored:true,pendingAcknowledged:true,laterRemoteThemeSynchronized:true});
    await context.close();console.log('Passed appearance restart',width);
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
