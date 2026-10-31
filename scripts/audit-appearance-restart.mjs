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
    // No init script reseeds storage: the new document must recover the local
    // choice even after receiving the server's still-old dark appearance.
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),'cosmos');
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.theme,'dark');
    if(width<821) {
      assert.match(await page.locator('.messenger-app').evaluate(node=>getComputedStyle(node).backgroundImage),/cosmos-mobile-nebula\.png/);
      assert.equal(await page.locator('[data-cosmos-panorama]').getAttribute('src'),null);
    } else await page.waitForFunction(()=>document.querySelector('[data-cosmos-panorama]').naturalWidth>0);
    await page.screenshot({path:resolve(output,`${width}-restored.png`)});
    await page.unroute('**/api/preferences/appearance');
    await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')),null,{timeout:18000});
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.theme,'cosmos');
    assert.equal((await setRemote('graphite')).status(),200);
    await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='graphite');
    report.scenarios.push({width,failedDeliveryRestored:true,pendingAcknowledged:true,laterRemoteThemeSynchronized:true});
    await context.close();console.log('Passed appearance restart',width);
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
