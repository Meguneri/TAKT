import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser,resolveAuditPython} from './audit-python.mjs';
const root=process.cwd(),output=resolve(root,'output/ui-audit',`spotify-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>done(p));});}),base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const fd=openSync(resolve(output,'server.log'),'w'),server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{env,stdio:['pipe',fd,fd]});closeSync(fd);
let browser;const report=[];
try{
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [390,1280]){
    const context=await browser.newContext({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    const id='0VjIjW4GlUZAMYd2vXMi3b',path=`/api/link-preview/spotify/track/${id}`;
    const message=await(await context.request.post(base+'/api/chats/1/messages',{headers:{'X-CSRF-Token':auth.csrf_token},data:{body:`Слушай https://open.spotify.com/intl-ru/track/${id}?si=tracking`}})).json();
    const page=await context.newPage();let requests=0,offline=true;
    await page.route('**'+path,route=>{requests++;return route.fulfill(offline?{status:502,json:{error:'offline'}}:{json:{title:'Track <b>literal</b>',artist:'Artist & Friend',cover_url:path+'/cover'}});});
    await page.route('**'+path+'/cover',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64')}));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
    if(width>821)await page.evaluate(()=>{document.documentElement.dataset.appShell='native';document.documentElement.dataset.nativePlatform='macos';});
    const card=page.locator(`.message-row[data-message-id="${message.message.id}"] .spotify-preview`);
    await card.waitFor();await card.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>document.querySelector('.spotify-preview[data-spotify-unavailable]'));
    assert.equal(await card.getAttribute('href'),`https://open.spotify.com/track/${id}`);
    offline=false;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.waitForFunction(()=>document.querySelector('.spotify-preview strong')?.textContent==='Track <b>literal</b>');
    assert.equal(await card.locator('small').textContent(),'Artist & Friend');
    assert.equal(await card.locator('strong b,iframe,script').count(),0);
    await card.locator('img').evaluate(image=>image.complete&&image.naturalWidth?true:new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;}));
    const geometry=await card.evaluate(node=>({width:node.getBoundingClientRect().width,overflow:document.documentElement.scrollWidth>innerWidth+1,filter:getComputedStyle(node.querySelector('img')).filter}));
    assert.ok(geometry.width>100&&!geometry.overflow);assert.equal(geometry.filter,'none');assert.equal(requests,2);
    await page.screenshot({path:resolve(output,`${width}.png`)});report.push({width,requests,...geometry});await context.close();
  }
}finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();console.log(output);}
