import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython} from './audit-python.mjs';
const root=process.cwd(),output=resolve(root,'output/ui-audit',`settings-keyboard-${Date.now()}`);
mkdirSync(output,{recursive:true});
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));const port=socket.address().port;await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`,log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env:{...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',PORT:String(port)},stdio:['pipe',log,log]});closeSync(log);
let browser;const report=[];
try {
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:process.env.TAKT_BROWSER||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 for(const width of [1280,320]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<820,hasTouch:width<820,serviceWorkers:'block'});
  await context.request.post(base+'/api/auth/demo');const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
  const tabTo=async selector=>{
   for(let i=0;i<160;i++){
    if(await page.evaluate(s=>document.activeElement?.matches(s),selector))return;
    await page.keyboard.press('Tab');
   }
   console.log(JSON.stringify(await page.evaluate(()=>({focus:document.activeElement?.outerHTML,profileHidden:document.querySelector('[data-profile-popover]').hidden,dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>d.outerHTML.slice(0,150)),settings:[...document.querySelectorAll('[data-action="settings"]')].map(b=>({html:b.outerHTML,rect:b.getBoundingClientRect().toJSON()}))}))));
   await page.screenshot({path:resolve(output,`failed-${width}.png`)});
   throw new Error('Keyboard cannot reach '+selector);
  };
  await tabTo('.view-card[data-chat-id="1"]');await page.keyboard.press('Enter');
  await page.keyboard.press('Control+f');await page.locator('[data-search-dialog]').waitFor({state:'visible'});
  await page.waitForFunction(() => document.activeElement?.closest('[data-search-dialog]'));
  await page.keyboard.type('7');await page.keyboard.press('Escape');
  await page.locator('[data-search-dialog]').waitFor({state:'hidden'});
  if(width>=820){await tabTo('[data-action="profile"]');await page.keyboard.press('Enter');}
  else {await tabTo('[data-action="mobile-back"]');await page.keyboard.press('Enter');}
  await tabTo('[data-action="settings"]');await page.keyboard.press('Enter');
  const dialog=page.locator('[data-settings-dialog]');await dialog.waitFor({state:'visible'});
  assert.equal(await dialog.locator('[data-action="close-settings"]').count(),1);
  await tabTo('[data-settings-dialog] [data-action="profile-settings"]');await page.keyboard.press('Enter');
  await page.locator('[data-profile-dialog]').waitFor({state:'visible'});await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.action),'profile-settings');
  await tabTo('[data-settings-dialog] [data-action="privacy"]');await page.keyboard.press('Enter');
  await page.locator('[data-privacy-dialog]').waitFor({state:'visible'});await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(),true);assert.equal(await page.evaluate(()=>document.activeElement?.dataset.action),'privacy');
  if (width<=820) {
   await tabTo('[data-settings-page="appearance"]');await page.keyboard.press('Enter');
   await dialog.locator('.settings-shell[data-page="appearance"]').waitFor({state:'visible'});
  }
  await tabTo('[data-mobile-theme-choice="dark"]');await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.mobileThemeChoice),'graphite');
  await page.keyboard.press('Enter');
  for(const theme of ['dark','graphite','cosmos','light']) {
   await tabTo(`[data-mobile-theme-choice="${theme}"]`);await page.keyboard.press('Enter');
   await page.waitForTimeout(250);
   await dialog.screenshot({path:resolve(output,`${width}-${theme}.png`)});
   const g=await dialog.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,right:el.getBoundingClientRect().right}));
   assert.ok(g.scroll<=g.width+1 && g.right<=width,JSON.stringify(g));
  }
  if (width<=820) {
   await tabTo('[data-settings-back]');await page.keyboard.press('Enter');
  }
  await tabTo('[data-settings-page="data"]');await page.keyboard.press('Enter');
  await dialog.locator('[data-cache-current]').waitFor({state:'visible'});
  await tabTo('.cache-details summary');await page.keyboard.press('Enter');
  assert.equal(await dialog.locator('[data-cache-settings-hint]').isVisible(),true);
  if (width<=820) {
   await tabTo('[data-settings-back]');await page.keyboard.press('Enter');
  }
  const language = dialog.locator('[data-action="language"]');
  await language.click();
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  assert.equal(await language.locator('[data-language-label]').textContent(), 'Русский');
  assert.equal(await page.evaluate(() => localStorage.getItem('takt.locale')), 'en');
  await language.click();
  await page.waitForFunction(() => document.documentElement.lang === 'ru');
  assert.equal(await language.locator('[data-language-label]').textContent(), 'English');
  assert.equal(await page.evaluate(() => localStorage.getItem('takt.locale')), 'ru');
  await page.keyboard.press('Escape');assert.equal(await dialog.isVisible(),false);
  assert.deepEqual(errors,[]);report.push({width,keyboardNavigation:true,nestedFocusReturn:true,themeArrows:true,themes:4,localeSwitch:true});await context.close();
 }
 console.log(JSON.stringify(report));
} finally {
 writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));server.kill();await Promise.race([browser?.close(),new Promise(r=>setTimeout(r,5000))]);
}
console.log(output);
