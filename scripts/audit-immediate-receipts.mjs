// A real peer reads while the sender's POST response is deliberately held back.
// The realtime envelope must open before that response is allowed to finish.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`immediate-receipts-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>done(p));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'0',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,releaseSend=()=>{};
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [1280,390]) {
    const sender=await browser.newContext({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const peer=await browser.newContext();
    const register=async(context,name)=>{
      const response=await context.request.post(base+'/api/auth/register',{data:{username:`${name}_${width}`,display_name:name,password:'receipt-audit-password'}});
      assert.ok(response.ok(),await response.text());return response.json();
    };
    const senderAuth=await register(sender,'sender'),peerAuth=await register(peer,'reader');
    const created=await sender.request.post(base+'/api/chats',{headers:{'X-CSRF-Token':senderAuth.csrf_token},data:{kind:'direct',usernames:[`reader_${width}`]}});
    assert.ok(created.ok(),await created.text());const chatId=(await created.json()).chat.id;
    const page=await sender.newPage();page.on('pageerror',e=>report.errors.push(e.message));
    await page.goto(base);await page.locator(`.view-card[data-chat-id="${chatId}"]`).click();
    const editor=page.locator('[data-message-input]');await editor.waitFor();
    let messageId,readFinishedAt,sendReleased=false;
    const heldSend=new Promise(done=>{releaseSend=()=>{sendReleased=true;done();};});
    let readReady,readFailed;const reading=new Promise((resolve,reject)=>{readReady=resolve;readFailed=reject;});
    await page.route(`**/api/chats/${chatId}/messages`,async route=>{
      if(route.request().method()!=='POST')return route.continue();
      try {
        const response=await route.fetch();assert.ok(response.ok(),await response.text());
        messageId=(await response.json()).message.id;
        const read=await peer.request.get(`${base}/api/chats/${chatId}/messages?read=1&through=${messageId}&limit=1`,{headers:{'X-CSRF-Token':peerAuth.csrf_token}});
        assert.ok(read.ok(),await read.text());readFinishedAt=Date.now();readReady();
        await heldSend;await route.fulfill({response});
      }catch(error){readFailed(error);await route.abort().catch(()=>{});}
    });
    await editor.fill('Прочитано сразу');await page.locator('.send-button').click();
    await reading;
    const receipt=page.locator(`[data-message-id="${messageId}"] .message-receipt`);
    await page.waitForFunction(id=>document.querySelector(`[data-message-id="${id}"] .message-receipt`)?.dataset.status==='read',messageId,{timeout:3000});
    const elapsed=Date.now()-readFinishedAt;
    assert.equal(sendReleased,false,'Receipt must not wait for the POST acknowledgement');
    releaseSend();await page.waitForTimeout(500);
    assert.equal(await receipt.getAttribute('data-status'),'read','The late acknowledgement must not close the envelope');
    await page.screenshot({path:resolve(output,`${width}-read.png`)});
    await page.unroute(`**/api/chats/${chatId}/messages`);
    await editor.fill('Это сообщение ещё не прочитано');await page.locator('.send-button').click();
    await page.waitForFunction(()=>document.querySelectorAll('.message-receipt[data-status="sent"],.message-receipt[data-status="delivered"]').length===1);
    assert.equal(await receipt.getAttribute('data-status'),'read');
    report.scenarios.push({width,receiptBeforeSendResponse:true,localReadToEnvelopeMs:elapsed,laterMessageUnread:true});
    await sender.close();await peer.close();
  }
  assert.deepEqual(report.errors,[]);
}finally{
  releaseSend();writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close();server.stdin.end();
}
console.log(output);
