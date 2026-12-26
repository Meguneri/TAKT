// Isolated full-client regression: edit drafts must outlive the three-view mobile cache.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const baseline=process.argv.includes('--baseline');
const root=process.cwd(),output=resolve(root,'output/ui-audit',`mobile-edit-${baseline?'before':'after'}-${Date.now()}`);
mkdirSync(output,{recursive:true});
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',
  TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_HOST:'127.0.0.1',PORT:String(port),
  TAKT_SECRET_KEY:'isolated-edit-drafts-audit',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={baseline,scenarios:[],errors:[]};let browser,page;
try {
  for(let i=0;i<100;i++) {
    assert.equal(server.exitCode,null,'Fixture exited');
    try {if((await fetch(base+'/api/version')).ok) break;} catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const [name,width,height] of [['mobile',390,844],['compact',320,740],['desktop',1280,900]]) {
    const context=await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await (await context.request.post(base+'/api/auth/demo')).json();
    const headers={'X-CSRF-Token':auth.csrf_token};
    // All viewport scenarios sign in as the same demo user. Start each with an empty server draft.
    assert.equal((await context.request.delete(base+'/api/chats/1/draft',{headers})).status(),200);
    const posted=await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:`Исходный текст ${name}`,client_id:`edit-audit-${name}`}});
    assert.equal(posted.status(),201,await posted.text());
    const message=(await posted.json()).message;
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    const open=async id=>{
      if(width<821 && await page.locator('.messenger-app.chat-open').count()) {
        await page.locator('[data-action="mobile-back"]').click();
        await page.waitForFunction(()=>!document.querySelector('.messenger-app').classList.contains('chat-open'));
      }
      await page.locator(`.view-card[data-chat-id="${id}"]`).click();
      await page.waitForFunction(id=>document.querySelector('.view-card.is-active')?.dataset.chatId===String(id),id);
      await page.locator('.message-row').first().waitFor();
    };
    await page.goto(base);await open(1);
    if(!baseline) {
      const composer=page.locator('[data-message-input]');await composer.fill('Обычный');await composer.press('Space');await composer.pressSequentially('текст');
      assert.equal(await composer.evaluate(node=>node.value),'Обычный текст','Normal compose keeps its Space key');await composer.fill('');
      if(width>=821) {
        await page.locator('.view-card[data-chat-id="2"]').focus();await page.keyboard.press('Space');
        await page.waitForFunction(()=>document.querySelector('.view-card.is-active')?.dataset.chatId==='2');
        await page.locator('.view-card[data-chat-id="1"]').focus();await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.querySelector('.view-card.is-active')?.dataset.chatId==='1');
      }
    }
    const row=page.locator(`.message-row[data-message-id="${message.id}"]`);
    if(!baseline && width<821) {
      const body=row.locator('.message-body');await body.scrollIntoViewIfNeeded();
      await body.dispatchEvent('pointerdown',{pointerId:77,pointerType:'touch',isPrimary:true,button:0,clientX:100,clientY:200});
      assert.ok((await row.getAttribute('class')).includes('is-tap-pressed'),'A touch receives immediate visual feedback');
      await body.dispatchEvent('pointermove',{pointerId:77,pointerType:'touch',isPrimary:true,clientX:100,clientY:220});
      assert.ok(!(await row.getAttribute('class')).includes('is-tap-pressed'),'Scroll intent cancels visual feedback');
      await body.dispatchEvent('pointercancel',{pointerId:77,pointerType:'touch',isPrimary:true});
      await body.tap();
      assert.ok((await row.getAttribute('class')).includes('is-tap-pressed'),'Feedback remains while resolving tap versus double tap');
      await body.tap();
      await row.locator('.message-reaction.is-mine').waitFor();
      await page.waitForTimeout(420);
      assert.equal(await page.locator('[data-message-menu]').isVisible(),false,'Double tap hearts without opening menu');
      const reactionBox=await row.locator('.message-reaction').boundingBox();
      assert.ok(reactionBox.width>=44 && reactionBox.height>=44,'Reaction touch target must be at least 44 px');
      await body.tap();
      await body.evaluate(element=>element.closest('.message-area').dispatchEvent(new Event('scroll')));
      await page.waitForTimeout(420);
      assert.equal(await page.locator('[data-message-menu]').isVisible(),false,'Scrolling cancels delayed menu');
    }
    await row.locator('.message-body').click({button:'right'});
    await page.locator('[data-menu-more]').click(); await page.locator('[data-action="menu-edit"]').click();
    const draft=`Несохранённая правка ${name}, которая должна пережить смену чата.`;
    const editor=page.locator('[data-inline-message-editor] .inline-message-edit-input');
    if(!baseline) {
      await editor.fill('ПервоеВторое');await editor.evaluate(input=>input.setSelectionRange(6,6));await editor.press('Space');
      assert.equal(await editor.evaluate(node=>node.value),'Первое Второе','A real Space key inserts a space inside an existing message');
      await editor.press('Shift+Enter');assert.equal(await editor.evaluate(node=>node.value),'Первое \nВторое','Shift+Enter inserts a newline without reopening the chat');
      assert.equal(await editor.evaluate(input=>document.activeElement===input),true,'Editing retains keyboard focus');
    }
    await editor.fill(draft);
    await editor.evaluate(input=>input.setSelectionRange(5,14));
    const buttonBox=await page.locator('.inline-message-edit-save').boundingBox();
    for(const id of [2,3,4,5]) await open(id);
    await open(1);
    const afterEviction=await editor.count()?await editor.evaluate(node=>node.value):null;
    const result={name,afterEviction,buttonBox};report.scenarios.push(result);
    if(!baseline) {
      assert.equal(afterEviction,draft,'Unsubmitted edit must survive conversation DOM eviction');
      if(width<821) assert.ok(buttonBox.width>=44 && buttonBox.height>=44,'Mobile edit controls must have 44 px touch targets');
      await page.reload();
      await open(1);
      await editor.waitFor();assert.equal(await editor.evaluate(node=>node.value),draft,'Edit draft survives app reload');
      assert.deepEqual(await editor.evaluate(input=>[input.selectionStart,input.selectionEnd]),[5,14],'Selection survives reload');
      assert.equal(await editor.evaluate(input=>document.activeElement===input),false,'Passive restore must not open the keyboard');
      await page.screenshot({path:resolve(output,name+'-restored.png')});
      await context.request.patch(base+`/api/messages/${message.id}`,{headers,data:{body:'Версия с другого устройства'}});
      await page.waitForFunction(()=>document.querySelector('[data-inline-message-conflict]')?.hidden===false);
      assert.equal(await editor.evaluate(node=>node.value),draft,'Realtime edits must preserve the draft');
      assert.match(await page.locator('[data-inline-message-conflict]').innerText(),/другом устройстве/);
      assert.equal(await page.locator('[data-inline-message-editor] button[type="submit"]').isDisabled(),true);
      await page.screenshot({path:resolve(output,name+'-conflict.png')});
      await page.locator('[data-inline-accept-latest]').click();
      assert.equal(await editor.evaluate(node=>node.value),draft);
      assert.equal(await page.locator('[data-inline-message-editor] button[type="submit"]').isEnabled(),true);
      if(width>=821) await editor.press('Escape');else await page.locator('[data-action="inline-edit-cancel"]').click();
      assert.equal(await editor.count(),0,'Explicit cancel closes the editor immediately');
      assert.equal(await page.evaluate(id=>Object.keys(localStorage).some(key=>key.startsWith('takt.message-edit.')&&key.endsWith(`:1:${id}`)),message.id),false,'Cancel cannot recreate the journal during textarea removal');
      for(const method of ['pointer','focused-activation']) {
        await row.locator('.message-body').click({button:'right'});await page.locator('[data-menu-more]').click(); await page.locator('[data-action="menu-edit"]').click();
        assert.equal(await editor.evaluate(node=>node.value),'Версия с другого устройства','Reopening starts from the message, not the cancelled draft');
        await editor.fill(`Отменённая правка ${method}`);
        const cancel=page.locator('[data-action="inline-edit-cancel"]');
        if(method==='pointer') await cancel.click();else await cancel.dispatchEvent('click');
        assert.equal(await editor.count(),0,`${method}: cancel closes the editor`);
        assert.equal(await page.evaluate(id=>Object.keys(localStorage).some(key=>key.startsWith('takt.message-edit.')&&key.endsWith(`:1:${id}`)),message.id),false,`${method}: cancelled journal stays removed`);
      }
      await page.reload();await open(1);
      assert.equal(await editor.count(),0,'Explicit cancel clears the edit draft');
      await row.locator('.message-body').click({button:'right'});await page.locator('[data-menu-more]').click(); await page.locator('[data-action="menu-edit"]').click();
      await editor.fill('Сохранённая правка');
      const savedResponse=page.waitForResponse(response=>response.request().method()==='PATCH'&&new URL(response.url()).pathname===`/api/messages/${message.id}`);
      if(width>=821) await editor.press('Enter');else await page.locator('.inline-message-edit-save').click();
      assert.equal((await savedResponse).status(),200,'Reload only after the server acknowledges the saved edit');
      await page.waitForFunction(id=>document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent==='Сохранённая правка',message.id);
      await page.reload();await open(1);
      assert.equal(await editor.count(),0,'Saving clears the edit journal');
      await page.waitForFunction(id=>document.querySelector(`.message-row[data-message-id="${id}"] .message-body`)?.textContent==='Сохранённая правка',message.id);
      assert.equal(await row.locator('.message-body').innerText(),'Сохранённая правка');
      await row.locator('.message-body').click({button:'right'});await page.locator('[data-menu-more]').click(); await page.locator('[data-action="menu-edit"]').click();
      await editor.fill('Сохранить даже после удаления оригинала');
      await context.request.delete(base+`/api/messages/${message.id}`,{headers});
      await page.locator('.inline-edit-recovery').waitFor();
      assert.equal(await editor.evaluate(node=>node.value),'Сохранить даже после удаления оригинала');
      assert.equal(await page.locator('.inline-message-edit-save').isDisabled(),true);
      assert.equal(await row.count(),0,'A saved edit must not recreate a deleted message');
      await page.reload();await open(1);
      await page.locator('.inline-edit-recovery').waitFor();assert.equal(await editor.evaluate(node=>node.value),'Сохранить даже после удаления оригинала');
      await page.screenshot({path:resolve(output,name+'-deleted-source.png')});
      // A different account in the same WebView cannot see the prior account's draft.
      const other=await context.request.post(base+'/api/auth/login',{data:{username:'anton',password:'demo12345'}});
      assert.equal(other.status(),200,await other.text());
      await page.reload();
      await page.waitForFunction(()=>document.querySelector('[data-profile-popover] header span')?.textContent==='@anton');
      await open(1);
      assert.equal(await editor.count(),0,'Edit journals are scoped to the authenticated account');
      assert.equal(await page.locator('.inline-edit-recovery').count(),0);
      result.eviction=true;result.reload=true;result.conflict=true;result.cancel=true;result.cancelRemovalBlur=true;result.save=true;result.deletion=true;result.accountIsolation=true;
      if(width<821) Object.assign(result,{immediateTapFeedback:true,scrollCancelsFeedback:true,doubleTapHeartPreserved:true,scrollCancelsMenu:true,reactionTouchTarget44:true});
    }
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error) {report.failure=String(error.stack||error);await page?.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});throw error;}
finally {writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>server.exitCode!==null?done():server.once('exit',done));console.log(resolve(output,'report.json'));}
