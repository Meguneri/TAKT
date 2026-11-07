import {setAuditAppearance} from './audit-appearance.mjs';
// Exercise saved appearance through a process/document restart with a failed
// preferences PATCH, using an isolated account/database and normal application.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`kda-firestar-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [1280,390,320]) {
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    const setRemote=theme=>setAuditAppearance(context,base,auth.csrf_token,{theme,message_color:'auto'});
    assert.equal((await setRemote('dark')).status(),200);
    assert.equal((await context.request.put(base+'/api/messages/1/pin',{headers:{'X-CSRF-Token':auth.csrf_token}})).status(),200);
    await context.addInitScript(()=>{localStorage.setItem('takt.wallpaper.rotate','false');localStorage.setItem('takt.wallpaper.selected','akali');});page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${width}: ${error.message}`));
    let blocked=0;
    await page.route('**/api/preferences/appearance',route=>{if(route.request().method()==='PATCH'){blocked++;return route.abort();}return route.continue();});
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    // Wait for the actual aborted PATCH instead of assuming that background
    // preference delivery starts within 350 ms on every release machine.
    await Promise.all([
      page.waitForEvent('requestfailed',{predicate:request=>request.method()==='PATCH'
        &&new URL(request.url()).pathname==='/api/preferences/appearance',timeout:15000}),
      page.locator(width<821?'[data-mobile-theme-choice="kda-firestar"]':'[data-theme-choice="kda-firestar"]').evaluate(button=>button.click()),
    ]);
    await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='kda-firestar');
    await page.waitForFunction(()=>Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')));
    assert.ok(blocked>0,'Reproduce failed appearance delivery');
    // No init script reseeds storage: the new document must recover the local
    // choice even after receiving the server's still-old dark appearance.
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.themeVariant),'kda-firestar');
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.theme,'dark');
    if(width<821) {
      assert.match(await page.locator('.messenger-app').evaluate(node=>getComputedStyle(node,'::before').backgroundImage),/wallpaper-akali\.png/);
      assert.equal(await page.locator('[data-cosmos-panorama]').getAttribute('src'),null);
    }
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-bubble').first().waitFor();
    const palette=await page.evaluate(()=>{const root=getComputedStyle(document.documentElement);return {primary:root.getPropertyValue('--primary').trim(),ink:root.getPropertyValue('--wallpaper-ink').trim(),overflow:document.documentElement.scrollWidth>innerWidth};});
    assert.equal(palette.overflow,false);assert.ok(palette.ink);
    // Cover the reported placeholders, Saved icon, action button and unread
    // badges with the real cascade on desktop and both mobile widths.
    const accents=await page.evaluate(()=>{
      const probe=document.createElement('div');document.body.append(probe);
      probe.innerHTML='<span class="avatar avatar-blue"></span><span class="avatar avatar-lilac"></span><span class="avatar is-saved"></span><button class="message-menu-trigger"></button><b class="view-card-count"></b><div class="view-card has-quiet-unread"><b class="view-card-count"></b></div>';
      const colors=[...probe.children].slice(0,5).map(node=>({bg:getComputedStyle(node).background,fg:getComputedStyle(node).color}));
      const quiet=getComputedStyle(probe.lastElementChild.firstElementChild).background;
      probe.remove();return {colors,quiet};
    });
    for(const color of accents.colors) assert.doesNotMatch(color.bg,/39, 59, 105|64, 52, 95|244, 239, 255|69, 98, 232|116, 73, 223|38, 58, 92/,'KDA must not inherit fixed blue/purple fills');
    assert.notEqual(accents.quiet,accents.colors[4].bg,'Muted unread badges stay quieter than normal unread');
    const receiptColor=await page.evaluate(()=>{const node=document.createElement('span');node.className='message-receipt';node.dataset.status='sent';document.body.append(node);const color=getComputedStyle(node).color;node.remove();return color;});
    assert.notEqual(receiptColor,'rgb(143, 197, 255)','The unread outgoing envelope also follows KDA');
    await page.locator('.pinned-message-bar').waitFor();
    const pinned=await page.locator('.pinned-message-bar').evaluate(node=>getComputedStyle(node).backgroundColor);
    assert.notEqual(pinned,'rgb(24, 35, 56)');
    await page.locator('[data-message-color-choice="rose"]').evaluate(node=>node.click());
    await page.waitForFunction(()=>document.documentElement.dataset.messageColor==='rose');
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    await page.locator('.view-card[data-chat-id="1"]').click();
    await page.waitForFunction(()=>document.documentElement.dataset.messageColor==='rose');
    await page.screenshot({path:resolve(output,`${width}-chat.png`)});
    await page.locator('[data-settings-dialog]').evaluate(node=>node.showModal());
    await page.locator('[data-wallpaper-settings]').scrollIntoViewIfNeeded();
    const box=await page.locator('[data-wallpaper-settings]').boundingBox();assert.ok(box.width<=440);assert.ok(box.height<240);
    assert.ok(await page.locator('[data-mobile-theme-choice="kda-firestar"]').count());
    await page.screenshot({path:resolve(output,`${width}-settings.png`)});
    await page.locator('[data-settings-dialog]').evaluate(node=>node.close());
    await page.unroute('**/api/preferences/appearance');
    await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('takt.appearance-pending.v1:')),null,{timeout:18000});
    assert.equal((await(await context.request.get(base+'/api/state')).json()).appearance.theme,'kda-firestar');
    assert.equal((await setRemote('graphite')).status(),200);
    await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='graphite');
    assert.ok(!/wallpaper-evelynn/.test(await page.locator('.messenger-app').evaluate(node=>getComputedStyle(node).backgroundImage)));
    report.scenarios.push({width,failedDeliveryRestored:true,pendingAcknowledged:true,laterRemoteThemeSynchronized:true});
    await context.close();console.log('Passed appearance restart',width);
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
