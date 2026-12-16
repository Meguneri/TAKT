// Confirm delivery on the server while the conversation stays closed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, closeSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';
const root=process.cwd(), output=resolve(root,'output/ui-audit',`background-send-${Date.now()}`);
mkdirSync(output,{recursive:true});
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env:{...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',PORT:String(port)},stdio:['pipe',log,log],windowsHide:true});closeSync(log);
let browser;const report=[];
try {
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 for(const width of [1280,390]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<820,hasTouch:width<820,serviceWorkers:'block'});
  await context.request.post(base+'/api/auth/demo');
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));

  await page.goto(base);
  const card=page.locator('.view-card[data-chat-id="1"]');
  const input=page.locator('[data-message-input]');
  const photo=readFileSync(resolve(root,'static/icons/app-icon-192.png'));
  const other=page.locator('.view-card.is-saved');
  const leaveChat=async()=>{
    if(width<820) await page.locator('[data-action="mobile-back"]').click();
    else await page.keyboard.press('Escape');
    await page.locator('.chat-panel.has-no-chat').waitFor({state:'attached',timeout:3000});
  };
  for(const count of [1,0,2,3]) {
   const body='Delivery '+width+'-'+count;
   if(count===1) await card.click();
   await input.fill(body);
   if(count) await page.locator('[data-file-input]').setInputFiles(Array.from({length:count},(_,i)=>({
     name:'test-'+i+'.png',mimeType:'image/png',buffer:photo
   })));
   const path='**/api/chats/1/'+(count?'attachments':'messages');
   let release;
   const gate=new Promise(done=>release=done);
   await page.route(path,async route=>{
     if(route.request().method()==='POST') await gate;
     await route.continue();
   });
   const posted=page.waitForRequest(req=>req.method()==='POST' && req.url().endsWith(path.slice(2)),{timeout:8000});
   await page.locator('[data-action="send"]').click();
   if(count===2) await posted;
   // Switch away before the three-picture album is ready. Make sure a
   // background acknowledgement cannot replace the next conversation's draft.
   if(count===3) {
     if(width<820) await leaveChat();
     await other.click();
     await input.fill('Draft in Saved '+width);
   } else await leaveChat();
   await posted;
   release();
   const history=async()=> (await (await context.request.get(base+'/api/chats/1/messages?peek=1')).json()).messages.filter(m=>m.body===body);
   for(let i=0;i<60 && !(await history()).length;i++) await page.waitForTimeout(100);
   const rows=await history();
   assert.equal(rows.length,1,body);
   assert.equal(rows[0].attachments?.length||0,count);
   console.log(body,'confirmed',rows[0].id,errors);
   await page.waitForFunction(body=>document.querySelector('.view-card[data-chat-id="1"]').textContent.includes(body),body,{timeout:6000});
   if(count===3) {
     assert.ok(await other.evaluate(node=>node.classList.contains('is-active')));
     assert.equal(await input.evaluate(node=>node.value),'Draft in Saved '+width);
     assert.equal(await page.locator('.message-row[data-message-id="'+rows[0].id+'"]').count(),0);
     await leaveChat();
   }
   assert.equal(await page.locator('.messenger-app.chat-open').count(),0);
   await page.unroute(path);
   await page.route('**/api/chats/1/messages?**',route=>route.abort());
   await card.click();
   await page.locator('[data-message-id="'+rows[0].id+'"]').waitFor({state:'attached',timeout:2000});
   assert.equal(await page.locator('.message-row[data-message-id^="pending-"]').count(),0);
   await page.unroute('**/api/chats/1/messages?**');
   assert.deepEqual(errors,[]);
   assert.equal((await history()).length,1,'Reopening must not duplicate '+body);
   report.push({width,count,id:rows[0].id});
  }
  await context.close();
 }
 console.log(JSON.stringify(report));
} finally {
 writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
 server.kill();await Promise.race([browser?.close(),new Promise(r=>setTimeout(r,5000))]);
}
console.log(output);
