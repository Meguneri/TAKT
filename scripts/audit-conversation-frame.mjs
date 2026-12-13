// Real reply-source navigation must scroll history without moving the app frame.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve('output/ui-audit',`conversation-frame-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_SECRET_KEY:'isolated-conversation-frame',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
let browser,page;const report={scenarios:[],errors:[]};
try {
  let ready=false;for(let i=0;i<150;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const setup=await browser.newContext();const auth=await(await setup.request.post(base+'/api/auth/demo')).json();
  const send=async(body,reply_to_id)=>{const response=await setup.request.post(base+'/api/chats/1/messages',{headers:{'X-CSRF-Token':auth.csrf_token},data:{body,reply_to_id}});assert.equal(response.status(),201);return(await response.json()).message;};
  const old=await send('Старый источник за пределами последней страницы');
  for(let i=0;i<90;i++)await send(`Строка истории ${i}: проверяем чтение и переходы.`);
  const near=await send('Недавний источник рядом с концом чата');
  const recentReply=await send('Ответ на недавнее сообщение',near.id);
  const oldReply=await send('Ответ на старое сообщение',old.id);await setup.close();
  for(const [name,width,height,native,scale] of [
    ['windows',1280,900,true,1],['windows-hidpi',1920,1080,true,1.25],['windows-wide',2560,1440,true,1],
    ['web',1280,900,false,1],['phone',390,844,false,1],['small-phone',320,740,false,1],
  ]) {
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:scale,isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'/api/auth/demo');page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator(`.message-row[data-message-id="${oldReply.id}"]`).waitFor();
    // The preview alone contains oldReply. Wait for the second quote from
    // the real history page before measuring the frame and testing its source.
    await page.locator(`.message-row[data-message-id="${recentReply.id}"] [data-reply-id]`).waitFor();
    await page.evaluate(native=>{const root=document.documentElement;if(native){root.dataset.appShell='native';root.dataset.nativePlatform='windows';}root.dataset.theme='dark';root.dataset.themeVariant='cosmos';document.querySelector('.message-area').scrollTop=999999;window.scrollTo(0,0);},native);
    await page.waitForTimeout(150);
    const measure=()=>page.evaluate(()=>{const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return{top:r.top,bottom:r.bottom,height:r.height};};return{app:rect('.app-shell'),composer:rect('.composer'),rail:rect('.nav-rail'),root:document.documentElement.scrollTop,body:document.body.scrollTop,gap:innerHeight-document.querySelector('.app-shell').getBoundingClientRect().bottom};});
    const baseline=await measure();await page.screenshot({path:resolve(output,`${name}-before.png`)});
    const jump=async(reply,source,loaded,keyboard=false)=>{
      assert.equal(await page.locator(`.message-row[data-message-id="${source}"]`).count()>0,loaded);
      const quote=page.locator(`.message-row[data-message-id="${reply}"] [data-reply-id]`);
      await quote.waitFor({state:'visible'});
      const bounds=await quote.boundingBox();assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=height,`${name}: quote must be visible before clicking`);
      if(keyboard){await quote.focus();await page.keyboard.press('Enter');}
      else await page.mouse.click(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
      await page.waitForFunction(id=>{const row=document.querySelector(`.message-row[data-message-id="${id}"]`);if(!row)return false;const r=row.getBoundingClientRect(),area=row.closest('.message-area').getBoundingClientRect();return r.bottom>area.top&&r.top<area.bottom;},source);
      await page.waitForTimeout(450);
      const after=await measure();report.scenarios.push({name,source:loaded?'cached':'remote',action:keyboard?'keyboard':'pointer',baseline,after});
      // Check at the intended 450ms checkpoint. Screenshot encoding on a busy
      // HiDPI host can outlast the entire highlight and is not its lifetime.
      assert.ok(await page.locator(`.message-row[data-message-id="${source}"]`).evaluate(row=>row.classList.contains('is-reply-focus')),'Source highlight must remain');
      await page.screenshot({path:resolve(output,`${name}-${loaded?'cached':'remote'}.png`)});
      for(const selector of ['app','composer','rail'])assert.ok(Math.abs(after[selector].bottom-baseline[selector].bottom)<1,`${name}: ${selector} moved ${after[selector].bottom-baseline[selector].bottom}px`);
      assert.equal(after.root,baseline.root);assert.equal(after.body,baseline.body);
    };
    await jump(recentReply.id,near.id,true);
    await page.evaluate(()=>{document.querySelector('.message-area').scrollTop=999999;});await page.waitForTimeout(100);
    await jump(recentReply.id,near.id,true,true);
    await page.evaluate(()=>{document.querySelector('.message-area').scrollTop=999999;});await page.waitForTimeout(100);
    await jump(oldReply.id,old.id,false);
    // Returning to the end must still load later history and keep the frame.
    await page.locator('[data-action="jump-to-bottom"]').click();
    await page.waitForFunction(id=>document.querySelector(`.message-row[data-message-id="${id}"]`),oldReply.id);
    await page.waitForTimeout(150);const end=await measure();assert.ok(Math.abs(end.app.bottom-baseline.app.bottom)<1);
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error) {report.failure=error.stack;process.exitCode=1;console.error(error.stack);}
finally {writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
