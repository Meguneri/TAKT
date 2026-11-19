// Unchanged cards retain DOM; fresh server metadata and safe unpin still work on both layouts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`mobile-responsiveness-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [390,1280]) {
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    await context.request.put(base+'/api/messages/1/pin',{headers:{'X-CSRF-Token':auth.csrf_token}});
    page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    const reuse=await page.evaluate(()=>{
      const list=document.querySelector('[data-inbox-list]');
      const cards=[...list.querySelectorAll('.view-card')];
      const copies=cards.map(card=>card.querySelector('.view-card-copy'));
      const query=list.querySelectorAll;
      let avatarScans=0;
      list.querySelectorAll=function(selector) {
        if(selector==='.view-card') avatarScans++;
        return query.call(this,selector);
      };
      const start=performance.now();
      try {
        for(let i=0;i<30;i++) document.querySelector('[data-view="chats"]').click();
      } finally {
        delete list.querySelectorAll;
      }
      return {milliseconds:performance.now()-start,avatarScans,
        retained:copies.filter((copy,index)=>copy===cards[index].querySelector('.view-card-copy')).length,total:cards.length};
    });
    report.scenarios.push({width,reuse});
    assert.equal(reuse.retained,reuse.total,'Unchanged chat cards must retain their content');
    assert.equal(reuse.avatarScans,0,'Unchanged chat lists must skip the avatar scan');
    await page.route('**/api/state*',async route=>{
      const response=await route.fetch();const state=await response.json();
      const chat=state.chats.find(chat=>Number(chat.id)===1);
      chat.title='Updated chat title';chat.unread_count=3;
      await route.fulfill({response,json:state});
    });
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(()=>document.querySelector('.view-card[data-chat-id="1"] strong')?.textContent==='Updated chat title');
    assert.equal(await page.locator('.view-card[data-chat-id="1"] .view-card-count').textContent(),'3');
    await page.unroute('**/api/state*');
    await page.screenshot({path:resolve(output,`${width}-cards.png`)});
    await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.pinned-message-unpin').waitFor();
    let deletes=0;page.on('request',r=>{if(r.method()==='DELETE'&&r.url().endsWith('/pin'))deletes++;});
    await page.locator('.pinned-message-unpin').click();await page.locator('[data-confirm-dialog]').waitFor();
    assert.equal(deletes,0);await page.keyboard.press('Escape');assert.equal(deletes,0);
    await page.locator('.pinned-message-unpin').click();await page.locator('[data-confirm-accept]').click();
    await page.waitForFunction(()=>document.querySelector('[data-pinned-message-bar]')?.hidden||document.querySelector('.pinned-message-bar')?.hidden);
    assert.equal(deletes,1);
    const cdp=await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:width<821?4:1});
    const typing=await page.evaluate(async()=>{
      const editor=document.querySelector('[data-message-input]');editor.focus();
      const samples=[];
      for(let i=0;i<24;i++) {
        const start=performance.now();
        editor.value='Проверка отзывчивости '.repeat(20)+String(i);
        editor.dispatchEvent(new Event('input',{bubbles:true}));
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        samples.push(performance.now()-start);
      }
      editor.value='Коротко';editor.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      samples.sort((a,b)=>a-b);
      return {p95:samples[Math.floor(samples.length*.95)],max:samples.at(-1),shortHeight:editor.clientHeight};
    });
    report.scenarios.at(-1).typing=typing;
    assert.ok(typing.p95<100 && typing.max<200,`Typing responsiveness: ${JSON.stringify(typing)}`);
    assert.ok(typing.shortHeight<60,`Editor must shrink: ${JSON.stringify(typing)}`);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
    await page.screenshot({path:resolve(output,`${width}.png`)});await context.close();
  }
  assert.deepEqual(report.errors,[]);
}finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();console.log(output);}
