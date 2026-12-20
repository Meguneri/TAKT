// Exercise the real update dialog on isolated data. The native bridge is a
// controlled sink; no package is downloaded or installed on the host device.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve('output/ui-audit',`app-updates-${Date.now()}`);
mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_SECRET_KEY:'isolated-update-dialog',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={physicalDevice:false,scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<150;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [390,1280]) {
    const context=await browser.newContext({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'/api/auth/demo');
    await context.addInitScript(()=>{
      window.__updateAudit={state:{status:'available',installed_version:'0.8.201',version:'0.8.202',apk_ready:false},calls:[]};
      const emit=patch=>{Object.assign(window.__updateAudit.state,patch);window.dispatchEvent(new Event('takt-native-update'));};
      window.__updateAudit.emit=emit;
      window.TaktAppUpdates={getState:()=>JSON.stringify(window.__updateAudit.state),
        // Like AppUpdateBridge, metadata refresh must retain a verified APK.
        checkForUpdate:()=>{if(['checking','downloading','verifying','installing','permission','ready'].includes(window.__updateAudit.state.status))return;window.__updateAudit.calls.push('check');emit({status:window.__updateAudit.state.apk_ready?'ready':'available'});},
        downloadUpdate:()=>{window.__updateAudit.calls.push('download');emit({status:'downloading',progress:42});},
        installUpdate:()=>{window.__updateAudit.calls.push('install');emit({status:'installing'});}};
    });
    page=await context.newPage();let external=0;
    page.on('popup',()=>external++);page.on('download',()=>external++);
    page.on('pageerror',error=>report.errors.push(`${width}: ${error.message}`));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    const banner=page.locator('[data-update-banner] button');
    const dialog=page.locator('[data-native-update-dialog]'),apply=dialog.locator('[data-native-update-apply]');
    await banner.waitFor({state:'visible'});
    // Focus/foreground may independently check metadata. Count only transfer
    // and install commands: neither may be duplicated by one user action.
    const actions=()=>page.evaluate(()=>window.__updateAudit.calls.filter(action=>action!=='check'));
    await page.evaluate(()=>{window.__updateAudit.calls=[];});
    const captureStrip=state=>page.screenshot({path:resolve(output,`mobile-${state}.png`),clip:{x:0,y:684,width,height:160}});
    if(width===390) {
      await page.locator('[data-mobile-theme-choice="aurora"]').evaluate(el=>el.click());
      await page.locator('canvas.aurora-wallpaper[data-painted]').waitFor();
      await page.evaluate(()=>document.fonts.ready);
      await captureStrip('available');
      await banner.tap();
      assert.equal(await dialog.isVisible(),false);
      assert.equal(await banner.locator('.update-strip-detail').textContent(),'42%');
      assert.equal(await banner.evaluate(el=>el.style.getPropertyValue('--update-progress')),'0.42');
      await banner.evaluate(async el=>Promise.all(el.getAnimations().filter(a=>a.transitionProperty==='transform').map(a=>a.finished)));
      await captureStrip('downloading');
      await banner.tap();
    } else {
      await banner.click();
      await apply.click();
    }
    await dialog.waitFor({state:'visible'});
    assert.deepEqual(await actions(),['download']);
    assert.equal(await apply.isDisabled(),true);
    assert.equal(await dialog.locator('progress').getAttribute('value'),'42');
    await page.evaluate(()=>window.__updateAudit.emit({status:'verifying'}));assert.equal(await apply.isDisabled(),true);
    await page.evaluate(()=>window.__updateAudit.emit({status:'installing',apk_ready:true}));assert.equal(await apply.isDisabled(),true);
    // A ready package is applied directly from the banner with a single tap.
    await dialog.locator('[data-action="close-native-update"]').click();
    await page.evaluate(()=>window.__updateAudit.emit({status:'ready',apk_ready:true}));
    await banner.click();
    await page.waitForFunction(()=>window.__updateAudit.state.status==='installing');
    assert.deepEqual(await actions(),['download','install']);
    assert.equal(await dialog.isVisible(),false);
    // A fresh available state must not inherit the previous APK-ready flag:
    // a foreground check would otherwise switch this action back to Install.
    await page.evaluate(status=>window.__updateAudit.emit({status,apk_ready:false,error:''}),width===390?'verifying':'available');
    await banner.click();
    await dialog.waitFor({state:'visible'});
    // Cancelling OS confirmation keeps the same verified APK available.
    await page.evaluate(()=>window.__updateAudit.emit({status:'ready',error:'cancelled',apk_ready:true}));
    assert.match(await dialog.locator('[data-native-update-status]').textContent(),/повторная загрузка не нужна/);
    await apply.click();assert.deepEqual(await actions(),['download','install','install']);
    await page.evaluate(()=>window.__updateAudit.emit({status:'ready',error:'interrupted',apk_ready:true}));
    assert.equal(await apply.getAttribute('data-update-action'),'install');
    // Returning to foreground must leave cancellation/recovery an explicit tap.
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    assert.deepEqual(await actions(),['download','install','install']);
    await page.evaluate(()=>window.__updateAudit.emit({status:'error',error:'storage',apk_ready:true}));
    await apply.click();assert.deepEqual(await actions(),['download','install','install','install']);
    await page.evaluate(()=>window.__updateAudit.emit({status:'error',error:'network',apk_ready:false}));
    await apply.click();assert.equal(await page.evaluate(()=>window.__updateAudit.calls.at(-1)),'download');
    await page.evaluate(()=>window.__updateAudit.emit({status:'permission',apk_ready:true,error:''}));
    assert.equal(await apply.getAttribute('data-update-action'),'install');
    const geometry=await dialog.evaluate(node=>{const shell=node.querySelector('.dialog-shell');return{overflow:shell.scrollWidth>shell.clientWidth+1,width:shell.getBoundingClientRect().width};});
    assert.equal(geometry.overflow,false);assert.ok(geometry.width<=width);
    await page.screenshot({path:resolve(output,`${width}-permission.png`)});
    assert.equal(new URL(page.url()).origin,base);assert.equal(external,0);
    report.scenarios.push({width,oneDownload:true,cachedInstallRetry:true,failedDownloadRetry:true,permissionAction:true,external,geometry});
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error) {report.failure=error.stack;process.exitCode=1;console.error(error.stack);}
finally {writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
