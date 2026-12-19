// Personal appearance must survive reload, preserve originals and keep the
// standard account theme and bundled wallpaper selection independent.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync,statSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`custom-appearance-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [1280,390,320]) {
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'/api/auth/demo');
    page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    const settings=async()=>page.locator('[data-settings-dialog]').evaluate(n=>n.showModal());
    const close=async()=>page.locator('[data-settings-dialog]').evaluate(n=>n.close());
    const personal=name=>page.locator(`[data-personal-${name}]`);
    await settings();await personal('new-theme').click();
    await personal('name').fill('Лес');await personal('background').fill(width===320?'#f3f8f4':'#10251c');await personal('accent').fill('#69d5a3');
    await page.screenshot({path:resolve(output,`${width}-editor.png`)});
    await personal('save-theme').click();
    await page.waitForFunction(()=>!!document.documentElement.dataset.customTheme);
    assert.equal(await page.locator('[data-theme-label]').first().textContent(),'Лес');
    await personal('upload').setInputFiles(resolve(root,'static/images/wallpaper-evelynn.png'));
    await page.waitForFunction(()=>document.documentElement.dataset.personalWallpaper==='true');
    const storedSize=await page.evaluate(()=>new Promise((resolve,reject)=>{const r=indexedDB.open('takt-personal-wallpapers');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const tx=r.result.transaction('images'),q=tx.objectStore('images').getAll();q.onsuccess=()=>resolve(q.result[0].blob.size);};}));
    assert.equal(storedSize,statSync(resolve(root,'static/images/wallpaper-evelynn.png')).size,'The uploaded original is stored without recompression');
    const background = () => page.locator('.messenger-app').evaluate(n=>getComputedStyle(n,innerWidth<821?'::before':null).backgroundImage);
    assert.match(await background(),/blob:/);
    await close();await page.screenshot({path:resolve(output,`${width}-list.png`)});
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.waitForFunction(()=>!!document.documentElement.dataset.customTheme&&document.documentElement.dataset.personalWallpaper==='true');
    await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.message-bubble').first().waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.match(await background(),/blob:/);
    assert.equal(await page.locator('.chat-panel').evaluate(n=>getComputedStyle(n,'::before').backgroundImage),'none');
    await page.screenshot({path:resolve(output,`${width}-chat.png`)});
    await settings();
    const before=await page.evaluate(()=>document.documentElement.style.getPropertyValue('--personal-wallpaper'));
    await personal('upload').setInputFiles({name:'bad.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')});
    await page.waitForFunction(()=>document.querySelector('[data-personal-status]').textContent.includes('Выберите JPG'));
    assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--personal-wallpaper')),before);
    await personal('upload').setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('invalid')});
    await page.waitForFunction(()=>document.querySelector('[data-personal-status]').textContent.includes('Не удалось открыть'));
    assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--personal-wallpaper')),before);
    await personal('new-theme').click();await personal('cancel-theme').click();assert.equal(await personal('editor').isVisible(),false);
    const personalTheme=await personal('themes').inputValue();
    await page.locator('[data-mobile-theme-choice="light"]').evaluate(n=>n.click());
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='light'&&!document.documentElement.dataset.customTheme);
    assert.equal(await personal('themes').inputValue(),'','Standard choice clears the personal override');
    await personal('themes').selectOption(personalTheme);
    await page.waitForFunction(()=>!!document.documentElement.dataset.customTheme);
    await personal('delete-theme').click();await page.waitForFunction(()=>!document.documentElement.dataset.customTheme);
    await personal('delete-wallpaper').click();await page.waitForFunction(()=>!document.documentElement.dataset.personalWallpaper);
    await page.waitForFunction(()=>document.querySelector('[data-personal-wallpapers]').options.length===1);
    await close();await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    assert.equal(await page.evaluate(()=>!!document.documentElement.dataset.customTheme||!!document.documentElement.dataset.personalWallpaper),false);
    report.scenarios.push({width,savedAfterRestart:true,cancelled:true,invalidFilesPreservedWallpaper:true,deleted:true});
    await context.close();console.log('Passed personal appearance',width);
  }

  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
