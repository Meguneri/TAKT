// Search scope, literal queries and visible match context across desktop and mobile.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';
const root=process.cwd(), output=resolve(root,'output/ui-audit',`search-usability-${Date.now()}`);
mkdirSync(output,{recursive:true});
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env:{...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',PORT:String(port)},stdio:['pipe',log,log]});closeSync(log);
let browser;const report=[];
try {
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 for(const width of [1280,320]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<820,hasTouch:width<820,serviceWorkers:'block'});
  const auth=await (await context.request.post(base+'/api/auth/demo')).json();
  const headers={'X-CSRF-Token':auth.csrf_token};
  const needle=`клен${width}`;
  const response=await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:'Вступление. '.repeat(70)+`Отчёт ${needle} готов 7`}});
  assert.equal(response.status(),201);const source=(await response.json()).message;
  const otherResponse=await context.request.post(base+'/api/chats/2/messages',{headers,data:{body:`Другой чат ${needle}`}});
  assert.equal(otherResponse.status(),201);
  const otherSource=(await otherResponse.json()).message;
  const upload=await context.request.post(base+'/api/chats/1/attachments',{headers,multipart:{file:{name:`${needle}-смета.txt`,mimeType:'text/plain',buffer:Buffer.from('File contents')}}});
  assert.equal(upload.status(),201);
  const seeded=spawnSync(resolveAuditPython(root),['-c', `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
 user=db.execute('SELECT sender_id FROM messages WHERE id=?',(sys.argv[2],)).fetchone()[0]
 db.executemany("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,?,?,'2026-09-28')",((user,'Рабочая запись без маркера') for i in range(1200)))
`,resolve(output,'audit.sqlite3'),String(source.id)],{encoding:'utf8'});
  assert.equal(seeded.status,0,seeded.stderr);
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
  await page.keyboard.press('Control+f');
  const dialog=page.locator('[data-search-dialog]'), input=page.locator('[data-global-search]');
  await dialog.waitFor({state:'visible'});
  assert.equal(await page.locator('[data-search-scope="current"]').getAttribute('aria-pressed'),'true');
  assert.ok(await page.locator('[data-search-scope-label]').textContent());
  const searchRequests=[];
  page.on('request',request=>{if(request.url().includes('/api/search?') && new URL(request.url()).searchParams.get('q')===needle)searchRequests.push(request.url());});
  await input.fill(needle);
  const card=page.locator(`[data-search-message-id="${source.id}"]`);
  await card.waitFor();
  assert.equal(searchRequests.length,1);
  assert.equal(await card.locator('mark').textContent(),needle);
  assert.ok((await card.locator('.search-source-excerpt').textContent()).startsWith('…'));
  assert.equal(await page.locator('.search-source[data-search-chat-id="2"]').count(),0);
  await page.locator('[data-search-scope="all"]').click();
  await page.locator('.search-source[data-search-chat-id="2"]').waitFor();
  await page.locator('[data-search-kind="files"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-search-filter="kind"]').value==='files' && document.querySelectorAll('.search-source').length===1);
  assert.equal(await input.inputValue(),needle);
  assert.ok((await page.locator('.search-source-excerpt').textContent()).includes(needle));
  assert.equal(await page.locator('[data-search-kind="files"]').getAttribute('aria-pressed'),'true');
  await page.screenshot({path:resolve(output,`files-${width}.png`)});
  await page.locator('[data-search-kind="files"]').click();
  assert.equal(await page.locator('[data-search-kind="files"]').getAttribute('aria-pressed'),'false');
  const shortResponse=page.waitForResponse(r=>r.url().includes('/api/search?') && new URL(r.url()).searchParams.get('q')==='7');
  await input.fill('7'); await shortResponse;
  await page.waitForFunction(()=>[...document.querySelectorAll('.search-source mark')].some(el=>el.textContent==='7'));
  await card.waitFor();
  assert.ok(await card.locator('mark').count());
  const refreshed=page.waitForResponse(r=>r.url().includes('/api/search?') && new URL(r.url()).searchParams.get('q')===needle);
  await input.fill(needle);await refreshed;await card.waitFor();
  await page.waitForFunction(expected=>[...document.querySelectorAll('.search-source mark')].some(el=>el.textContent===expected),needle);
  const fragment=await card.locator('.search-source-excerpt').evaluate(el=>({height:el.clientHeight,scroll:el.scrollHeight}));
  assert.ok(fragment.height>=fragment.scroll-1,JSON.stringify(fragment));
  const geometry=await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,viewport:innerWidth,scroll:el.scrollWidth,width:el.clientWidth};});
  assert.ok(geometry.left>=0 && geometry.right<=width && geometry.scroll<=geometry.width+1,JSON.stringify(geometry));
  await page.screenshot({path:resolve(output,`search-${width}.png`)});
  const historyRequests=[];
  page.on('request',request=>{if(request.url().includes('/api/chats/1/messages') && new URL(request.url()).searchParams.get('focus')===String(source.id)) historyRequests.push(request.url());});
  await card.click();
  await dialog.waitFor({state:'hidden'});
  const row=page.locator('.message-row[data-message-id="'+source.id+'"]');
  const highlighted=page.locator('.message-row.is-search-focus[data-message-id="'+source.id+'"]');
  await highlighted.waitFor();
  const highlight=await row.evaluate(el=>{
    const strip=getComputedStyle(el,'::before');
    const area=el.closest('.message-area').getBoundingClientRect(), bounds=el.getBoundingClientRect();
    return {paint:strip.backgroundImage,duration:strip.animationDuration,visible:bounds.bottom>area.top&&bounds.top<area.bottom};
  });
  assert.equal(highlight.visible,true);
  assert.match(highlight.paint,/linear-gradient/);
  assert.equal(highlight.duration,'1s');
  assert.equal(await page.locator('[data-history-actions]').isVisible(),false);
  await highlighted.waitFor({state:'hidden'});
  assert.equal(await page.locator('[data-history-actions]').isVisible(),false);
  assert.equal(historyRequests.length,1);
  await page.keyboard.press('Control+f');
  await dialog.waitFor({state:'visible'});
  if (await page.locator('[data-search-scope="all"]').getAttribute('aria-pressed')!=='true') {
    await page.locator('[data-search-scope="all"]').click();
  }
  await input.fill(needle);
  await page.locator('[data-search-message-id="'+otherSource.id+'"]').click();
  await page.locator('.message-row.is-search-focus[data-message-id="'+otherSource.id+'"]').waitFor();
  assert.equal(await page.locator('.view-card[aria-current="true"][data-chat-id="2"]').count(),1);
  assert.equal(await page.locator('[data-history-actions]').isVisible(),false);
  assert.deepEqual(errors,[]);
  report.push({width,geometry,oldHistoryInOneRequest:true,scope:true,filters:true,excerpt:true,singleCharacter:true,highlight,historyActionsHidden:true,crossChat:true});
  await context.close();
 }
 console.log(JSON.stringify(report));
} finally {
 writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
 server.kill();await Promise.race([browser?.close(),new Promise(r=>setTimeout(r,5000))]);
}
console.log(output);
