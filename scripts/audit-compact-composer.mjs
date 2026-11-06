// Real composer: software keyboard, long text, reply, attachment, desktop and APK insets.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`compact-composer-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for (const [width,native] of [[390,false],[320,false],[1280,false],[390,true]]) {
    const context=await browser.newContext({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'/api/auth/demo');
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
    if(native) await page.evaluate(()=>{
      document.documentElement.dataset.appShell='native';
      document.documentElement.style.setProperty('--takt-native-safe-top','24px');
      document.documentElement.style.setProperty('--takt-native-safe-bottom','24px');
    });
    const editor=page.locator('[data-message-input]');await editor.waitFor();await editor.focus();
    const measure=()=>page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      return {header:rect('.chat-header').height,composer:rect('.composer').height,
        history:rect('.message-area').height, bottom:rect('.composer').bottom,
        keyboard:document.documentElement.hasAttribute('data-composer-keyboard'),
        overflow:document.documentElement.scrollWidth>window.innerWidth,
        targets:[...document.querySelectorAll('.composer-row > button')].map(b=>({width:b.getBoundingClientRect().width,height:b.getBoundingClientRect().height}))};
    });
    await page.waitForTimeout(150);const normal=await measure();
    assert.equal(normal.keyboard,false,'Hardware-keyboard focus preserves layout');
    await page.setViewportSize({width,height:470});await page.waitForTimeout(200);
    const compact=await measure();
    if(width<821){
      assert.equal(compact.keyboard,true);assert.ok(compact.header<normal.header);
      assert.ok(compact.composer<normal.composer);assert.ok(compact.history>=270,JSON.stringify(compact));
      assert.ok(compact.targets.every(t=>t.width>=44 && t.height>=44));
    } else assert.equal(compact.keyboard,false);
    assert.equal(compact.overflow,false);assert.ok(compact.bottom<=471);
    await editor.fill('Длинный текст '.repeat(90));await page.waitForTimeout(100);
    if(width<821) {
      const size=await editor.evaluate(e=>({height:e.clientHeight,scroll:e.scrollHeight,overflow:getComputedStyle(e).overflowY}));
      assert.ok(size.height<=88 && size.scroll>size.height,JSON.stringify(size));assert.equal(size.overflow,'auto');
    }
    await page.screenshot({path:resolve(output,`${width}-${native?'android':'web'}-long.png`)});
    await editor.fill('Короткое сообщение');
    // Preserve reply details, cancel, attachment preview, remove and send targets.
    await page.evaluate(()=>{
      const reply=document.querySelector('[data-replying]');reply.hidden=false;
      reply.querySelector('strong').textContent='Собеседник';reply.querySelector('small').textContent='Текст сообщения, на которое отвечаем';
    });
    await page.locator('[data-file-input]').setInputFiles({name:'preview.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF1kAAAAASUVORK5CYII=','base64')});
    await page.waitForTimeout(200);await editor.focus();
    await page.screenshot({path:resolve(output,`${width}-${native?'android':'web'}-attachment.png`)});
    const withAttachment=await measure();assert.ok(withAttachment.history>100,JSON.stringify(withAttachment));assert.equal(withAttachment.overflow,false);
    await page.setViewportSize({width,height:844});await page.waitForTimeout(200);
    assert.equal((await measure()).keyboard,false);
    report.scenarios.push({width,native,normal,compact,withAttachment});await context.close();
  }
  assert.deepEqual(report.errors,[]);
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  server.kill();await browser?.close();
}
console.log(output);
