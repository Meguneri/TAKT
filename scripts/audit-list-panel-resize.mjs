import {setAuditAppearance} from './audit-appearance.mjs';
// Isolated demo accounts: no production data or external notifications.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`list-panel-resize-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,activePage;

const dimensions = page => page.evaluate(() => {
  const box = selector => {const node=document.querySelector(selector),r=node.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width};};
  const list=document.querySelector('[data-inbox-list]');
  return {list:box('.list-panel'),chat:box('.chat-panel'),title:box('.list-header h1'),actions:box('.list-header-actions'),
    horizontalOverflow:list.scrollWidth-list.clientWidth,pageOverflow:document.documentElement.scrollWidth-innerWidth,
    horizontalScroll:getComputedStyle(list).overflowX};
});
async function checkLayout(page,name) {
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const result=await dimensions(page);
  assert.ok(result.horizontalOverflow<=1&&result.pageOverflow<=1,`${name}: ${JSON.stringify(result)}`);
  assert.equal(result.horizontalScroll,'hidden');
  assert.ok(result.title.right<=result.actions.left+1&&result.actions.right<=result.list.right,`${name}: header controls fit`);
  assert.ok(await page.locator('.view-card[data-chat-id="1"]').evaluate(card=>{
    const title=card.querySelector('.view-card-heading strong'),time=card.querySelector('time');
    return title.getBoundingClientRect().right+3<=time.getBoundingClientRect().left;
  }),`${name}: name and timestamp remain separate`);
  return result;
}
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.equal(ready,true);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const [name,width,platform,theme] of [['desktop',1280,null,'cosmos'],['windows',1280,'windows','dark'],['macos',1280,'macos','cosmos'],['phone',390,null,'cosmos']]) {
    const context=await browser.newContext({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821,reducedMotion:'reduce',serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    await setAuditAppearance(context,base,auth.csrf_token,{theme,message_color:'auto'});
    const page=await context.newPage();activePage=page;page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();await page.evaluate(()=>document.fonts.ready);
    if(platform) await page.evaluate(platform=>{document.documentElement.dataset.appShell='native';document.documentElement.dataset.nativePlatform=platform;},platform);
    const handle=page.locator('[data-list-resizer]');
    if(width<821) {
      assert.equal(await handle.isVisible(),false);await checkLayout(page,name);
      await page.screenshot({path:resolve(output,`${name}.png`)});
      await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.message-row').first().waitFor();
      await page.locator('[data-message-input]').fill('Мобильный черновик');
      assert.equal(await handle.isVisible(),false);
      report.scenarios.push({name,passed:true});await context.close();continue;
    }
    assert.equal(await handle.isVisible(),true);
    await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.message-row').first().waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.message-row').length===3);
    await page.locator('[data-message-input]').fill('Черновик после изменения ширины');
    const messages=await page.locator('.message-row').allTextContents();
    const original=(await dimensions(page)).list.width;
    const bounds=await handle.boundingBox();await page.mouse.move(bounds.x+4,bounds.y+140);await page.mouse.down();await page.mouse.move(bounds.x+124,bounds.y+140,{steps:10});await page.mouse.up();
    const expanded=await checkLayout(page,`${name}-expanded`);assert.ok(Math.abs(expanded.list.width-original-120)<=2);
    assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),'Черновик после изменения ширины');
    assert.deepEqual(await page.locator('.message-row').allTextContents(),messages,'Resizing must not replace history');
    await handle.focus();await page.keyboard.press('End');await checkLayout(page,`${name}-maximum`);
    await page.screenshot({path:resolve(output,`${name}-wide.png`)});
    await page.keyboard.press('Home');const narrow=await checkLayout(page,`${name}-minimum`);assert.equal(Math.round(narrow.list.width),240);
    await page.screenshot({path:resolve(output,`${name}-narrow.png`)});
    const card=page.locator('.view-card[data-chat-id="1"]');await card.click({button:'right'});await page.locator('[data-chat-card-menu]').waitFor({state:'visible'});await page.keyboard.press('Escape');
    await handle.focus();await page.keyboard.press('End');
    await page.waitForFunction(()=>Math.round(document.querySelector('.list-panel').getBoundingClientRect().width)===Number(document.querySelector('[data-list-resizer]').getAttribute('aria-valuemax')));
    const saved=(await dimensions(page)).list.width;
    assert.equal(await page.evaluate(()=>Number(localStorage.getItem('takt.chat-list-width.v1'))),saved,'Resizing persists the preference before reload');
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();
    // The resize observer restores the preference when the authenticated shell first has a width.
    await page.waitForFunction(expected=>document.querySelector('.list-panel').getBoundingClientRect().width===expected,saved,{timeout:1500});
    assert.equal((await dimensions(page)).list.width,saved,'A real reload restores the saved width');
    await page.setViewportSize({width:900,height:844});await page.waitForTimeout(100);
    const small=await checkLayout(page,`${name}-small-window`);assert.ok(small.chat.width>=399);
    await page.setViewportSize({width:1280,height:844});await page.waitForTimeout(100);assert.equal((await dimensions(page)).list.width,saved);
    await handle.dblclick();
    await page.waitForFunction(original=>Math.round(document.querySelector('.list-panel').getBoundingClientRect().width)===Math.round(original),original);
    assert.equal((await dimensions(page)).list.width,original);
    report.scenarios.push({name,expanded,narrow,small,passed:true});console.log('Passed',name);await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error) {report.error=error.stack;process.exitCode=1;if(activePage&&!activePage.isClosed())await activePage.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally {writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
