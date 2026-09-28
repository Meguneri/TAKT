// Delayed draft echoes after send must not resurrect text or resize the composer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, closeSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython } from './audit-python.mjs';
const root=process.cwd(), output=resolve(root,'output/ui-audit',`send-draft-${Date.now()}`);
mkdirSync(output,{recursive:true});
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env:{...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',PORT:String(port)},stdio:['pipe',log,log]});closeSync(log);
let browser, closing=false;const report=[];
try {
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:process.env.TAKT_BROWSER||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 for(const width of [1280,390]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<820,hasTouch:width<820,serviceWorkers:'block'});
  const auth=await (await context.request.post(base+'/api/auth/demo')).json();
  const headers={'X-CSRF-Token':auth.csrf_token};
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const text=`Отправка ${width}\n`+'Многострочный текст для проверки высоты.\n'.repeat(6);
  let releaseEcho, echoHeld=false;
  const echoGate=new Promise(resolve=>releaseEcho=resolve);
  await page.route('**/api/events?**',async route=>{
   try {
   const response=await route.fetch({timeout:45000});
   const data=await response.json();
   if(!echoHeld && data.events?.some(e=>e.payload?.action==='draft-changed' && e.payload.body===text)) {
    echoHeld=true;await echoGate;
   }
   await route.fulfill({response,json:data});
   } catch { if(!closing && !page.isClosed()) errors.push("Event transport failed during audit"); }
  });
  if(process.env.TAKT_AUDIT_CLIENT_SOURCE) await page.route('**/static/js/messenger.js*', route=>route.fulfill({contentType:'text/javascript',body:readFileSync(process.env.TAKT_AUDIT_CLIENT_SOURCE,'utf8')}));
  await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
  const input=page.locator('[data-message-input]');await input.fill(text);
  await page.waitForResponse(r=>r.request().method()==='PUT' && r.url().endsWith('/draft'));
  for(let i=0;i<100&&!echoHeld;i++)await new Promise(r=>setTimeout(r,50));
  assert.ok(echoHeld,'Hold a real server draft event until its deletion is acknowledged');
  const cleared=page.waitForResponse(r=>r.request().method()==='DELETE' && r.url().endsWith('/draft'));
  await page.locator('[data-action="send"]').click();await cleared;
  await page.waitForFunction(()=>document.querySelector('[data-message-input]').value==='');
  await input.evaluate(el=>{
   window.__draftWrites=[];
   const descriptor=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value');
   Object.defineProperty(el,'value',{get(){return descriptor.get.call(this);},set(value){window.__draftWrites.push(value);descriptor.set.call(this,value);},configurable:true});
  });
  releaseEcho();
  await page.waitForTimeout(600);
  assert.equal(await input.inputValue(),'');
  assert.equal((await page.evaluate(()=>window.__draftWrites)).includes(text),false,'A stale event must never restore the sent body, even briefly');
  // A genuinely later edit from another session is still accepted.
  await context.request.put(base+'/api/chats/1/draft',{headers,data:{body:'Новый черновик с другого устройства'}});
  await page.waitForFunction(()=>document.querySelector('[data-message-input]').value==='Новый черновик с другого устройства');
  await input.fill('');
  for(let i=0;i<3;i++) {
   await input.fill(`Быстрая отправка ${width}-${i}`);
   const sent=page.waitForResponse(r=>r.request().method()==='DELETE' && r.url().endsWith('/draft'));
   await page.locator('[data-action="send"]').click();await sent;
   await page.waitForFunction(()=>document.querySelector('[data-message-input]').value==='');
  }
  await page.waitForTimeout(300);
  const geometry=await page.evaluate(()=>{
   const area=document.querySelector('[data-message-area]') || document.querySelector('.message-area');
   const input=document.querySelector('[data-message-input]');
   return {body:input.value,height:input.getBoundingClientRect().height,focused:document.activeElement===input,bottom:area?area.scrollHeight-area.scrollTop-area.clientHeight:null,overflow:document.documentElement.scrollWidth>innerWidth};
  });
  assert.equal(geometry.body,'');assert.equal(geometry.overflow,false);assert.equal(geometry.focused,true);assert.ok(geometry.height<80);
  if(geometry.bottom!==null)assert.ok(geometry.bottom<4,JSON.stringify(geometry));
  assert.deepEqual(errors,[]);report.push({width,echoHeld,geometry});
  await page.screenshot({path:resolve(output,`send-${width}.png`)});
  await page.unrouteAll({behavior:'ignoreErrors'});await context.close();
 }
 console.log(JSON.stringify(report));
} finally {
 closing=true;
 writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
 server.kill();await Promise.race([browser?.close(),new Promise(r=>setTimeout(r,5000))]);
}
console.log(output);
