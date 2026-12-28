// Keyboard and selected-state regressions against an isolated localhost fixture.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const baseline = process.argv.includes('--baseline');
const root = process.cwd(), output = resolve(process.env.TAKT_AUDIT_OUTPUT ||
  resolve(root, 'output/ui-audit', `navigation-${baseline ? 'before' : 'after'}-${Date.now()}`));
mkdirSync(output, {recursive:true});
assert.equal(existsSync(resolve(output,'audit.sqlite3')), false, 'Use a fresh fixture directory.');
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
const checkHeaderActions = async page => {
  const trigger=page.locator('.chat-header [data-action="chat-menu"]');
  const menu=page.locator('[data-header-menu]');
  const closed=async()=>{
    await menu.waitFor({state:'hidden',timeout:3000});
    assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  };
  await closed();
  for(const key of ['Enter','Space']) {
    await trigger.focus(); await page.keyboard.press(key);
    await menu.waitFor({state:'visible',timeout:3000});
    const first=menu.locator('button:visible:enabled').first();
    assert.equal(await first.evaluate(node=>node===document.activeElement),true,key+' must focus the first chat action');
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');
    assert.ok(await menu.getAttribute('id'));
    assert.equal(await trigger.getAttribute('aria-controls'),await menu.getAttribute('id'));
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await trigger.evaluate(node=>node===document.activeElement),true,'Escape must return to chat actions');
  }
  const pointerOpen=async()=>{
    await trigger.click();
    await menu.waitFor({state:'visible',timeout:3000});
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');
    assert.equal(await menu.evaluate(node=>node.contains(document.activeElement)),false,'Pointer open moved focus into the menu');
  };
  await pointerOpen(); await trigger.click(); await closed();
  await pointerOpen();
  const editor=page.locator('[data-message-input]');
  await editor.click(); await closed();
  assert.equal(await editor.evaluate(node=>node===document.activeElement),true,'Outside dismissal stole editor focus');
  await trigger.focus(); await page.keyboard.press('Enter');
  await menu.waitFor({state:'visible',timeout:3000});
  await editor.focus(); await page.keyboard.press('Escape'); await closed();
  assert.equal(await editor.evaluate(node=>node===document.activeElement),true,'Escape stole focus from the editor');
  await pointerOpen();
  await menu.locator('[data-action="settings"]').click();
  const dialog=page.locator('[data-settings-dialog]');
  await dialog.waitFor({state:'visible'});
  await closed();
  assert.equal(await dialog.evaluate(node=>node.contains(document.activeElement)),true,'Command took focus from its dialog');
  await page.locator('[data-action="close-settings"]').click();
};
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
      assert.equal(await page.locator('.chat-panel').isVisible(),true);
      if (!baseline && chatId===1) await checkHeaderActions(page);
      if(width<821) {
        await page.locator('[data-action="mobile-back"]').click();
        if(!baseline) assert.equal(await card.getAttribute('aria-current'),null);
      }
    }
    // The chat's actions remain keyboard-accessible without a visible button.
    const card=page.locator('.view-card[data-chat-id="1"]');
    const cardMenu=page.locator('[data-chat-card-menu]');
    if (baseline) {
      const menu=page.locator('.view-card[data-chat-id="1"] [data-action="chat-card-menu"]');
      await menu.focus(); await page.keyboard.press('Space');
    } else {
      await card.focus(); await page.keyboard.press('Shift+F10');
    }
    await cardMenu.waitFor({state:'visible'});
    if (!baseline) assert.equal(await cardMenu.evaluate(menu=>menu.contains(document.activeElement)),true);
    await page.keyboard.press('Escape');
    await cardMenu.waitFor({state:'hidden'});
    if (!baseline) {
      const focused = locator => locator.evaluate(node=>node===document.activeElement);
      assert.equal(await focused(card),true,name+' Escape should return to the chat card');
      await card.click({button:'right'});
      await cardMenu.waitFor({state:'visible'});
      await page.keyboard.press('Escape');
      await cardMenu.waitFor({state:'hidden'});
      assert.equal(await focused(card),true,name+' Escape after a right-click should return to the chat card');
      const chats=page.locator('[data-view="chats"]');
      await card.click({button:'right'});
      await cardMenu.waitFor({state:'visible'});
      await chats.click();
      await cardMenu.waitFor({state:'hidden'});
      assert.equal(await focused(chats),true,name+' Dismissing the menu should leave focus at the click target');
      const previousFont=await page.evaluate(()=>{
        const previous=document.documentElement.style.fontSize;
        document.documentElement.style.fontSize='200%';
        return previous;
      });
      await card.focus(); await page.keyboard.press('Shift+F10');
      await cardMenu.waitFor({state:'visible'});
      const fits=await cardMenu.evaluate(menu=>{
        const rect=menu.getBoundingClientRect();
        return rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight
          && menu.scrollWidth<=menu.clientWidth+1;
      });
      assert.equal(fits,true,name+' Chat actions overflow with a 200% root font');
      await chats.focus(); await page.keyboard.press('Escape');
      await cardMenu.waitFor({state:'hidden'});
      assert.equal(await focused(chats),true,name+' Escape must not retrieve focus from another control');
      await page.evaluate(value=>document.documentElement.style.fontSize=value,previousFont);
      if(width>=821) {
        const toggle=page.locator('[data-theme-toggle]');
        await toggle.focus();
        await page.locator('[data-theme-picker] [data-theme-choice]').first().focus();
        await page.keyboard.press('Escape');
        assert.equal(await focused(toggle),true,'Closing the theme picker restores its own focus');
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      }
    }
    if(width<821) await page.locator('.mobile-settings-button').click();
    else {
      await page.locator('[data-action="profile"]:visible').first().click();
      await page.locator('[data-profile-popover] [data-action="settings"]').click();
    }
    await page.locator('[data-settings-dialog]').waitFor({state:'visible'});
    if(!baseline) {
      // Settings replaces the selected navigation tab only on phones.
      await page.waitForFunction(()=>document.querySelector('.mobile-settings-button')?.getAttribute('aria-expanded')==='true');
      assert.equal(await page.locator('.mobile-settings-button').getAttribute('aria-current'),width<821?'page':null);
      assert.equal(await page.locator('[data-view="chats"]').getAttribute('aria-current'),width<821?null:'page');
      assert.equal(await page.locator('[data-view][aria-current="page"]').count(),width<821?0:1);
    }
    await page.locator('[data-action="close-settings"]').click();
    if(!baseline) await page.waitForFunction(()=>document.querySelector('[data-view="chats"]')?.getAttribute('aria-current')==='page');
    await page.screenshot({path:resolve(output,name+'.png')});
    report.scenarios.push({name,states,enterAndSpace:true,nestedMenuPreserved:true,settingsRestored:true,
      ...(!baseline && {keyboardFocusRestored:true,contextFocusRestored:true,outsideClickKeptFocus:true,
        headerActions:true,rootFont200:true})});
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
