// Exercise real theme transitions and receipt palettes on mobile and desktop layouts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`theme-switch-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [390,1280]) {
    const context=await browser.newContext({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'/api/auth/demo');
    page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    const results=await page.evaluate(async()=>{
      const results=[];
      for(const theme of ['dark','kda-firestar','cosmos','kda-firestar','graphite']) {
        const gaps=[];let previous=null,running=true;
        const frame=now=>{if(previous!==null)gaps.push(now-previous);previous=now;if(running)requestAnimationFrame(frame);};requestAnimationFrame(frame);
        const start=performance.now();
        document.querySelector(`[data-theme-choice="${theme}"]`).click();
        await new Promise((resolve,reject)=>{
          const poll=()=>{
            if(performance.now()-start>2500){reject(Error('Theme did not settle: '+theme));return;}
            if(!document.documentElement.classList.contains('theme-transitioning'))resolve();else setTimeout(poll,16);
          };setTimeout(poll,32);
        });
        running=false;
        const style=getComputedStyle(document.documentElement);
        results.push({theme,ms:performance.now()-start,maxFrameGap:Math.max(0,...gaps),read:style.getPropertyValue('--message-receipt-read').trim(),sent:style.getPropertyValue('--message-receipt-sent').trim()});
      }
      return results;
    });
    assert.notEqual(results[0].read,results[1].read,'KDA read status must use its own palette');
    assert.notEqual(results[1].read,results[1].sent,'Read and unread must remain distinct');
    assert.equal(results[1].read,results[3].read,'Repeat selection preserves KDA palette');
    const language = page.locator('[data-action="language"]').last();
    const chats = page.locator('[data-view="chats"]').first();
    await language.evaluate(button => button.click());
    assert.equal(await chats.getAttribute('aria-label'), 'Chats');
    await page.reload();
    assert.equal(await chats.getAttribute('aria-label'), 'Chats');
    await language.evaluate(button => button.click());
    assert.equal(await chats.getAttribute('aria-label'), 'Чаты');
    report.scenarios.push({width,results,localeRestored:true});await context.close();
  }
  assert.deepEqual(report.errors,[]);
}finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();console.log(output);}
