// Two live windows share storage; an independent old client must not reset them.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
const root=process.cwd(),output=resolve(root,'output/ui-audit',`appearance-multiwindow-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>done(p));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [1280,390]) {
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    const headers={'X-CSRF-Token':auth.csrf_token};
    const state=async()=> (await context.request.get(base+'/api/state')).json();
    const remote=async(theme,message_color)=>{
      const appearance=(await state()).appearance;
      const r=await context.request.patch(base+'/api/preferences/appearance',{headers,data:{theme,message_color,expected_updated_at:appearance.updated_at}});
      assert.equal(r.status(),200);return (await r.json()).appearance;
    };
    await remote('cosmos','violet');
    const a=await context.newPage(),b=await context.newPage();
    for(const page of [a,b]){page.on('pageerror',e=>report.errors.push(e.message));await page.goto(base);await page.locator('.view-card').first().waitFor();}
    const choice=(page,theme)=>page.locator(`[data-mobile-theme-choice="${theme}"]`).evaluate(n=>n.click());
    const color=(page,value)=>page.locator(`[data-message-color-choice="${value}"]`).evaluate(n=>n.click());
    const matches=(page,theme,value)=>page.waitForFunction(({theme,value})=>{
      const r=document.documentElement;return (r.dataset.themeVariant||r.dataset.theme)===theme&&(r.dataset.messageColor||'auto')===value;
    },{theme,value});
    const offline=route=>route.request().method()==='PATCH'?route.abort():route.continue();
    await context.route('**/api/preferences/appearance',offline);
    await choice(a,'kda-firestar');await matches(b,'kda-firestar','violet');
    await color(b,'rose');await matches(a,'kda-firestar','rose');
    // Foreground/resume notifications and background refreshes retain the shared queue.
    for(const page of [a,b])await page.evaluate(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));});
    await a.waitForTimeout(600);await matches(a,'kda-firestar','rose');await matches(b,'kda-firestar','rose');
    for(const page of [a,b])await page.evaluate(()=>{
      window.appearanceRollbacks=[];
      new MutationObserver(()=>{const d=document.documentElement.dataset;
        if(d.themeVariant==='cosmos'||d.messageColor==='violet')window.appearanceRollbacks.push({theme:d.themeVariant,color:d.messageColor});
      }).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme-variant','data-message-color']});
    });
    await a.bringToFront();
    const periodic=await a.waitForResponse(r=>new URL(r.url()).pathname==='/api/state',{timeout:30000});
    assert.equal((await periodic.json()).appearance.theme,'cosmos','The timer really fetched the old server palette while saving was offline');
    await matches(a,'kda-firestar','rose');await matches(b,'kda-firestar','rose');
    for(const page of [a,b])assert.deepEqual(await page.evaluate(()=>window.appearanceRollbacks),[],'No transient reset during a periodic refresh');
    await context.unroute('**/api/preferences/appearance',offline);
    await a.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('takt.appearance-pending.v1:')),null,{timeout:18000});
    const saved=(await state()).appearance;assert.equal(saved.theme,'kda-firestar');assert.equal(saved.message_color,'rose');
    // A legacy client's late blind save must neither create a revision nor reset any window.
    for(let i=0;i<3;i++) {
      const old=await context.request.patch(base+'/api/preferences/appearance',{headers,data:{theme:'cosmos',message_color:'violet'}});
      assert.equal(old.status(),409);assert.deepEqual((await old.json()).appearance,saved);
    }
    await b.reload();await matches(b,'kda-firestar','rose');await matches(a,'kda-firestar','rose');
    const scope=async(page,value)=>page.locator('[data-appearance-scope]').evaluate((n,v)=>{n.value=v;n.dispatchEvent(new Event('change',{bubbles:true}));},value);
    await scope(a,'device');await choice(a,'graphite');await matches(b,'graphite','rose');
    await color(b,'blue');await matches(a,'graphite','blue');
    await remote('light','raspberry');
    await a.reload();await matches(a,'graphite','blue');await matches(b,'graphite','blue');
    assert.equal((await state()).appearance.theme,'light','Device-only choices must not overwrite the account');
    await scope(a,'account');
    await a.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('takt.appearance-pending.v1:')),null,{timeout:18000});
    const newest=await remote('kda-firestar','raspberry');
    for(const page of [a,b]){await page.reload();await matches(page,newest.theme,newest.message_color);}
    await a.screenshot({path:resolve(output,`${width}.png`)});
    report.scenarios.push({width,sharedPending:true,resume:true,periodicStaleRefresh:true,legacyResetRejected:true,deviceScope:true,deliberateRemoteChange:true});
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;throw error;}
finally {writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();console.log(output);}
