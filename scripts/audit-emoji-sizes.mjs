import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(), python=resolveAuditPython(root);
const fixture=resolve(root,'output/ui-audit/emoji-size-'+Date.now());
mkdirSync(fixture,{recursive:true});
console.log(fixture);
const socket=createServer();
socket.listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port;
await new Promise(done=>socket.close(done));
const base='http://127.0.0.1:'+port;
const env={...process.env, TAKT_AUDIT_FIXTURE:fixture, TAKT_DATABASE:resolve(fixture,'audit.sqlite3'),
 TAKT_UPLOAD_FOLDER:resolve(fixture,'uploads'), TAKT_BACKUP_FOLDER:resolve(fixture,'backups'),
 TAKT_PRIVATE_DOWNLOAD_FOLDER:resolve(fixture,'downloads'), TAKT_HOST:'127.0.0.1', PORT:String(port),
 TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_SECRET_KEY:'isolated-emoji-audit-secret',
 TAKT_FEEDS_ENABLED:'0', TAKT_FEEDS_POLLING_ENABLED:'0', TAKT_VAPID_PUBLIC_KEY:'',TAKT_VAPID_PRIVATE_KEY:'',
 TAKT_ALERT_WEBHOOK_URL:'',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_AI_SERVICE_URL:'',GIPHY_API_KEY:'',PYTHONIOENCODING:'utf-8'};
const server=spawn(python,['-B','scripts/run-audit-server.py'],{env,windowsHide:true,stdio:['pipe','ignore','pipe']});
let log='',browser,page;
const errors=[];
server.stderr.on('data',chunk=>{log=(log+chunk).slice(-1700)});
try {
 for(let i=0;;i++){
   assert.ok(server.exitCode===null && i<110,'Fixture startup');
   if(await fetch(base+'/api/version').then(r=>r.ok,()=>false))break;
   await delay(100);
 }
 browser=await chromium.launch({headless:true,executablePath:resolveAuditBrowser(),
   args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
 for(const [width,height,username] of [[1280,850,'alexey'],[390,844,'anton'],[320,740,'alexey']]){
   const mobile=width<821;
   const ctx=await browser.newContext({viewport:{width,height},hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
   ctx.setDefaultTimeout(6000);
   await ctx.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
   await ctx.routeWebSocket(url=>url.host!==new URL(base).host,ws=>ws.close());
   const auth=await ctx.request.post(base+'/api/auth/login',{data:{username,password:'demo12345'}});
   assert.equal(auth.status(),200);
   const headers={'X-CSRF-Token':(await auth.json()).csrf_token,'X-Takt-Features':'feeds-v1'};
   const sent=[];
   for (const body of [':takt_nox_wave:',':takt_nox_wave:'.repeat(12),'Привет :takt_nox_wave: :hots_murky_happy: 👍🏽','Отлично!']) {
     const response=await ctx.request.post(base+'/api/chats/1/messages',{headers,data:{body}});
     assert.ok(response.ok(),await response.text());
     sent.push((await response.json()).message.id);
   }
   page=await ctx.newPage();
   page.on('pageerror',e=>errors.push(e.message));
   await page.goto(base);
   await page.locator('.view-card[data-chat-id="1"]').click();
   const row=i=>page.locator('.message-row[data-message-id="'+sent[i]+'"]');
   const last=row(3).locator('.message-body');
   await last.waitFor();
   await delay(500);
   if(mobile)await last.tap();else await last.click({button:'right'});
   const choice=page.locator(mobile ? '[data-message-menu] [data-message-reaction="❤️"]' : '[data-quick-reaction="❤️"]');
   await choice.waitFor();
   const picker=await choice.evaluate(n=>parseFloat(getComputedStyle(n).fontSize));
   await choice.click();
   const reaction=row(3).locator('.message-reaction.is-mine');
   await reaction.waitFor();
   await delay(600);
   const heightOf=locator=>locator.evaluate(n=>n.getBoundingClientRect().height);
   const single=await heightOf(row(0).locator('.message-body .takt-emoji'));
   const inline=await heightOf(row(2).locator('.message-body .takt-emoji'));
   const hots=await heightOf(row(2).locator('.message-body .hots-emoji:not(.takt-emoji)'));
   const nativeSize=await row(2).locator('.message-body').evaluate(n=>parseFloat(getComputedStyle(n.querySelector('.inline-emoji')||n).fontSize));
   const symbol=await reaction.evaluate(n=>parseFloat(getComputedStyle(n.querySelector('.reaction-emoji')||n).fontSize));
   const icons=row(1).locator('.message-body img');
   assert.equal(await icons.count(),12);
   assert.equal(single,56);
   assert.ok(await icons.evaluateAll(nodes=>nodes.every(n=>n.getBoundingClientRect().right<=innerWidth && n.getBoundingClientRect().left>=0)));
   if(mobile)assert.ok(await heightOf(reaction)>=44);
   assert.equal(await reaction.getAttribute('aria-pressed'),'true');
   await page.screenshot({path:resolve(fixture,width+'.png')});
   console.log({width,single,inline,hots,nativeSize,symbol,picker});
   if(!process.argv.includes('--baseline')){
     assert.ok(inline>=34 && hots>=32 && nativeSize>=22 && picker>=22);
     // The compact single-vote badge and the larger picker have distinct sizes.
     const badge=await reaction.evaluate(n=>{
       const face=getComputedStyle(n, '::before');
       const side=key=>parseFloat(face[key])||0;
       return [n.classList.contains('is-single'), n.offsetWidth-side('left')-side('right'),
         n.offsetHeight-side('top')-side('bottom')];
     });
     assert.deepEqual(badge,[true,28,28]);
     assert.equal(symbol,14);
     assert.equal(await row(2).locator('.inline-emoji').textContent(),'👍🏽');
     assert.ok(await icons.evaluateAll(nodes=>nodes.every(n=>n.height>=34)));
   }
   await ctx.close();
 }
 assert.deepEqual(errors,[]);
} catch(e){
 console.log(log,errors);
 if(page&&!page.isClosed())await page.screenshot({path:resolve(fixture,'error.png')});
 throw e;
} finally {
 await browser?.close();
 server.stdin.end();
}
