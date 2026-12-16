// Unchanged cards retain DOM; fresh server metadata and safe unpin still work on both layouts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`mobile-responsiveness-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({headless:true});
  const control=await browser.newPage({viewport:{width:1280,height:844}});
  await control.setContent('<textarea></textarea>');
  console.log('Control',await control.evaluate(async()=>{
    const input=document.querySelector('textarea');input.focus();
    const samples=[];
    for(let i=0;i<24;i++){
      const start=performance.now();input.value+='a';
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      samples.push(Math.round(performance.now()-start));
    }
    return samples.sort((a,b)=>a-b).slice(-3);
  }));
  await control.close();
  for(const [width,platform] of [[1280,null],[1280,'macos']]) {
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    await context.request.put(base+'/api/messages/1/pin',{headers:{'X-CSRF-Token':auth.csrf_token}});
    page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    if(platform==='macos') {
      await page.evaluate(()=>{document.documentElement.dataset.appShell='native';document.documentElement.dataset.nativePlatform='macos';});
      const card=page.locator('.view-card[data-chat-id="1"]');
      assert.equal(await card.locator('.view-card-menu-button').isVisible(),false,'macOS cards use context actions without an ellipsis button');
      await card.click({button:'right'});
      await page.locator('[data-chat-card-menu]').waitFor({state:'visible'});
      await page.keyboard.press('Escape');
      await card.focus();await page.keyboard.press('Shift+F10');
      await page.locator('[data-chat-card-menu]').waitFor({state:'visible'});
      assert.ok(await page.locator('[data-chat-card-menu] button:visible').count()>1,'Context actions remain available');
      await page.keyboard.press('Escape');
    }
    const reuse=await page.evaluate(()=>{
      const list=document.querySelector('[data-inbox-list]');
      const cards=[...list.querySelectorAll('.view-card')];
      const copies=cards.map(card=>card.querySelector('.view-card-copy'));
      const query=list.querySelectorAll;
      let avatarScans=0;
      list.querySelectorAll=function(selector) {
        if(selector==='.view-card') avatarScans++;
        return query.call(this,selector);
      };
      const start=performance.now();
      try {
        for(let i=0;i<30;i++) document.querySelector('[data-view="chats"]').click();
      } finally {
        delete list.querySelectorAll;
      }
      return {milliseconds:performance.now()-start,avatarScans,
        retained:copies.filter((copy,index)=>copy===cards[index].querySelector('.view-card-copy')).length,total:cards.length};
    });
    report.scenarios.push({width,platform,reuse});
    assert.equal(reuse.retained,reuse.total,'Unchanged chat cards must retain their content');
    assert.equal(reuse.avatarScans,0,'Unchanged chat lists must skip the avatar scan');
    const chatCard = page.locator('.view-card[data-chat-id="1"]');
    const online = await chatCard.evaluate(card => {
      window.auditedChatCard = { copy: card.querySelector('.view-card-copy'), avatar: card.querySelector('.avatar') };
      return card.querySelector('.online-dot').hidden;
    });
    // Keep interception installed across both refreshes. Disabling and
    // re-enabling it between focus events can let a real response through.
    let updateTitle = false, titleResponses = 0;
    await page.route('**/api/state*', async route => {
      const response = await route.fetch();
      const state = await response.json();
      const chat = state.chats.find(chat => Number(chat.id) === 1);
      if (updateTitle) {
        chat.title = 'Updated chat title';
        chat.unread_count = 3;
        titleResponses++;
      } else chat.online = online;
      await route.fulfill({ response, json: state });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(expected => document.querySelector('.view-card[data-chat-id="1"] .online-dot')?.hidden === !expected, online);
    assert.ok(await chatCard.evaluate(card => {
      const retained = card.querySelector('.view-card-copy') === window.auditedChatCard.copy
        && card.querySelector('.avatar') === window.auditedChatCard.avatar;
      delete window.auditedChatCard;
      return retained;
    }), 'An online status update must retain the preview and avatar nodes');
    updateTitle = true;
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(()=>document.querySelector('.view-card[data-chat-id="1"] strong')?.textContent==='Updated chat title');
    assert.ok(titleResponses > 0, 'The renamed chat must arrive through a refreshed state response');
    assert.equal(await page.locator('.view-card[data-chat-id="1"] .view-card-count').textContent(),'3');
    if(platform==='macos') {
      const geometry=await page.locator('.view-card[data-chat-id="1"]').evaluate(card=>{
        const row=card.getBoundingClientRect(),time=card.querySelector('time').getBoundingClientRect(),badge=card.querySelector('.view-card-count').getBoundingClientRect();
        return {centerOffset:Math.abs((badge.top+badge.bottom-row.top-row.bottom)/2),columnOffset:Math.abs((badge.left+badge.right-time.left-time.right)/2),separate:time.bottom<=badge.top,inside:badge.right<=row.right&&badge.left>=row.left};
      });
      assert.ok(geometry.centerOffset<=1&&geometry.columnOffset<=1&&geometry.separate&&geometry.inside,JSON.stringify(geometry));
    }
    await page.unrouteAll({ behavior: 'wait' });
    await page.screenshot({path:resolve(output,`${width}${platform?'-'+platform:''}-cards.png`)});
    await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.pinned-message-unpin').waitFor();
    let deletes=0;page.on('request',r=>{if(r.method()==='DELETE'&&r.url().endsWith('/pin'))deletes++;});
    await page.locator('.pinned-message-unpin').click();await page.locator('[data-confirm-dialog]').waitFor();
    assert.equal(deletes,0);await page.keyboard.press('Escape');assert.equal(deletes,0);
    await page.locator('.pinned-message-unpin').click();await page.locator('[data-confirm-accept]').click();
    await page.waitForFunction(()=>document.querySelector('[data-pinned-message-bar]')?.hidden||document.querySelector('.pinned-message-bar')?.hidden);
    assert.equal(deletes,1);
    const cdp=await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:width<821?4:1});
    const typing=await page.evaluate(async()=>{
      const editor=document.querySelector('[data-message-input]');editor.focus();
      const nextPaint=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      editor.value='Проверка отзывчивости '.repeat(20);
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      await nextPaint();
      const samples=[], details=[], longFrames=[];
      const observer=new PerformanceObserver(entries=>{
        for(const e of entries.getEntries()) longFrames.push([Math.round(e.startTime),Math.round(e.duration),Math.round(e.renderStart-e.startTime),...e.scripts.map(s=>[s.sourceFunctionName,s.sourceURL.split('/').pop().split('?')[0],Math.round(s.duration),Math.round(s.forcedStyleAndLayoutDuration)])]);
      });
      observer.observe({type:'long-animation-frame'});
      for(let i=0;i<24;i++) {
        const start=performance.now();
        editor.richEditor.insertText(String(i%10));
        const entered=performance.now();
        await nextPaint();
        details.push([Math.round(start),Math.round(entered-start),Math.round(performance.now()-start)]);
        samples.push(performance.now()-start);
      }
      editor.value='Коротко';editor.dispatchEvent(new Event('input',{bubbles:true}));
      await nextPaint();
      samples.sort((a,b)=>a-b);
      observer.disconnect();return {details,longFrames,p95:samples[Math.floor(samples.length*.95)],max:samples.at(-1)};
    });
    await page.waitForFunction(()=>document.querySelector('[data-message-input]')?.clientHeight<60);
    typing.shortHeight=await page.locator('[data-message-input]').evaluate(editor=>editor.clientHeight);
    report.scenarios.at(-1).typing=typing;
    assert.ok(typing.p95<100 && typing.max<200,`Typing responsiveness: ${JSON.stringify(typing)}`);
    assert.ok(typing.shortHeight<60,`Editor must shrink: ${JSON.stringify(typing)}`);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
    await page.screenshot({path:resolve(output,`${width}.png`)});await context.close();
  }
  assert.deepEqual(report.errors,[]);
}finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();console.log(output);}
