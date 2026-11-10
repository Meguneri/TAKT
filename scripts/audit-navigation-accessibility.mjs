// Keyboard and selected-state regressions against an isolated localhost fixture.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const baseline = process.argv.includes('--baseline');
const root = process.cwd(), output = resolve(root, 'output/ui-audit', `navigation-${baseline ? 'before' : 'after'}-${Date.now()}`);
mkdirSync(output, {recursive:true});
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const env = {...process.env, TAKT_AUDIT_FIXTURE:output, TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'), TAKT_BACKUP_FOLDER:resolve(output,'backups'),
  TAKT_DEMO_MODE:'1', TAKT_PRODUCTION:'0', TAKT_COOKIE_SECURE:'0', TAKT_FEEDS_ENABLED:'0',
  TAKT_HOST:'127.0.0.1', PORT:String(port), TAKT_SECRET_KEY:'isolated-navigation-audit',
  TAKT_FCM_SERVICE_ACCOUNT_B64:'', TAKT_VAPID_PRIVATE_KEY:'', TAKT_ALERT_WEBHOOK_URL:''};
const log = openSync(resolve(output,'server.log'),'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd:root,env,stdio:['pipe',log,log],windowsHide:true});
closeSync(log);
const report = {baseline,scenarios:[],errors:[]};
let browser, page;
try {
  for(let i=0;i<100;i++) {
    assert.equal(server.exitCode,null,'Fixture exited');
    try { if((await fetch(base + '/api/version')).ok) break; } catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const [name,width,height] of [['desktop',1280,900],['mobile',390,844]]) {
    const context=await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    assert.equal((await context.request.post(base+'/api/auth/demo')).status(),200);
    page=await context.newPage();
    page.on('pageerror',error=>report.errors.push(name+': '+error.message));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').waitFor();
    const states=[];
    for(const view of ['spaces','feeds','calls','inbox','chats']) {
      const button=page.locator(`[data-view="${view}"]`);
      await button.focus(); await page.keyboard.press('Enter');
      await page.waitForFunction(view=>document.querySelector('[data-list-header]')?.dataset.listView===view
        || document.querySelector('.list-header')?.dataset.listView===view,view);
      const current=await button.getAttribute('aria-current'); states.push({view,current});
      if(!baseline) {
        assert.equal(current,'page',view);
        assert.equal(await page.locator('[data-view][aria-current="page"]').count(),1);
      }
    }
    for(const [chatId,key] of [[1,'Enter'],[2,'Space']]) {
      const card=page.locator(`.view-card[data-chat-id="${chatId}"]`);
      await card.focus(); await page.keyboard.press(key);
      await page.waitForFunction(id=>document.querySelector('.view-card.is-active')?.dataset.chatId===String(id),chatId);
      if(!baseline) assert.equal(await card.getAttribute('aria-current'),'true');
      const header=await page.locator('.chat-header [data-chat-name]').count();
      assert.equal(await page.locator('.chat-panel').isVisible(),true);
      if(width<821) {
        await page.locator('[data-action="mobile-back"]').click();
        if(!baseline) assert.equal(await card.getAttribute('aria-current'),null);
      }
    }
    // The chat's actions remain keyboard-accessible without a visible button.
    if (baseline) {
      const menu=page.locator('.view-card[data-chat-id="1"] [data-action="chat-card-menu"]');
      await menu.focus(); await page.keyboard.press('Space');
    } else {
      await card.focus(); await page.keyboard.press('Shift+F10');
    }
    await page.locator('[data-chat-card-menu]').waitFor({state:'visible'});
    await page.keyboard.press('Escape');
    if(width<821) await page.locator('.mobile-settings-button').click();
    else {
      await page.locator('[data-action="profile"]:visible').first().click();
      await page.locator('[data-profile-popover] [data-action="settings"]').click();
    }
    await page.locator('[data-settings-dialog]').waitFor({state:'visible'});
    if(!baseline) {
      await page.waitForFunction(()=>document.querySelector('.mobile-settings-button')?.getAttribute('aria-current')==='page');
      assert.equal(await page.locator('[data-view][aria-current="page"]').count(),0);
    }
    await page.locator('[data-action="close-settings"]').click();
    if(!baseline) await page.waitForFunction(()=>document.querySelector('[data-view="chats"]')?.getAttribute('aria-current')==='page');
    await page.screenshot({path:resolve(output,name+'.png')});
    report.scenarios.push({name,states,enterAndSpace:true,nestedMenuPreserved:true,settingsRestored:true});
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error) {
  report.failure=String(error.stack||error);
  await page?.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close(); server.stdin.end();
  await new Promise(done=>server.exitCode!==null?done():server.once('exit',done));
  console.log(resolve(output,'report.json'));
}
