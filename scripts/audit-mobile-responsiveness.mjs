// Unchanged cards retain DOM; fresh server metadata and safe unpin still work on both layouts.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium,webkit} from 'playwright-core';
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
  // CI runs the CPU-throttled mobile scenario on Linux before this job.
  // Repeat both desktop layouts on macOS. Local and unmatched builds run all three.
  const validated = process.env.TAKT_RESPONSIVENESS_SHA;
  const mobileVerified = process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_JOB === 'macos' && process.env.GITHUB_REPOSITORY === 'Meguneri/TAKT'
    && process.env.GITHUB_REF === 'refs/heads/development' && /^[a-f0-9]{40}$/.test(validated || '')
    && validated === process.env.GITHUB_SHA && validated === execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  // The Apple app embeds WebKit. Chromium/CDP still covers all three layouts
  // in the required Linux job, including the 4x mobile CPU slowdown.
  browser = mobileVerified ? await webkit.launch({headless:true})
    : await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const scenarios = [[1280,null],[1280,'macos']];
  if (!mobileVerified) scenarios.unshift([390,null]);
  else console.log('Repeating desktop scenarios in WebKit after full Chromium validation of', validated);
  for(const [width,platform] of scenarios) {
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
    const geometry=await chatCard.evaluate(card=>{
      const row=card.getBoundingClientRect(),time=card.querySelector('time').getBoundingClientRect();
      const counter=card.querySelector('.view-card-count'),badge=counter.getBoundingClientRect();
      return {edge:Math.abs((badge.top+badge.bottom)/2-(time.top+time.bottom)/2),separate:badge.right<=time.left,
        inside:badge.right<=row.right&&badge.left>=row.left,marks:counter.childElementCount,
        label:counter.getAttribute('aria-label'),text:counter.textContent,visible:badge.width>0&&badge.height>0};
    });
    assert.equal(geometry.marks,0);
    assert.equal(geometry.text,'3');
    assert.match(geometry.label,/: 3$/);
    assert.ok(geometry.edge<=2&&geometry.separate&&geometry.inside&&geometry.visible,JSON.stringify(geometry));
    await page.unrouteAll({ behavior: 'wait' });
    await page.screenshot({path:resolve(output,`${width}${platform?'-'+platform:''}-cards.png`)});
    await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.pinned-message-unpin').waitFor();
    let deletes=0;page.on('request',r=>{if(r.method()==='DELETE'&&r.url().endsWith('/pin'))deletes++;});
    await page.locator('.pinned-message-unpin').click();await page.locator('[data-confirm-dialog]').waitFor();
    assert.equal(deletes,0);await page.keyboard.press('Escape');assert.equal(deletes,0);
    await page.locator('.pinned-message-unpin').click();await page.locator('[data-confirm-accept]').click();
    await page.waitForFunction(()=>document.querySelector('[data-pinned-message-bar]')?.hidden||document.querySelector('.pinned-message-bar')?.hidden);
    assert.equal(deletes,1);
    const cdp=width<821 ? await context.newCDPSession(page) : null;
    if(cdp) await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
    const typing=await page.evaluate(async()=>{
      const editor=document.querySelector('[data-message-input]');editor.focus();
      const nextPaint=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      editor.value='Проверка отзывчивости '.repeat(20);
      editor.dispatchEvent(new Event('input',{bubbles:true}));
      await nextPaint();
      const samples=[];
      for(let i=0;i<24;i++) {
        const start=performance.now();
        editor.richEditor.insertText(String(i%10));
        await nextPaint();
        samples.push(performance.now()-start);
      }
      editor.value='Коротко';editor.dispatchEvent(new Event('input',{bubbles:true}));
      await nextPaint();
      samples.sort((a,b)=>a-b);
      return {p95:samples[Math.floor(samples.length*.95)],max:samples.at(-1)};
    });
    await page.waitForFunction(()=>document.querySelector('[data-message-input]')?.clientHeight<60);
    typing.shortHeight=await page.locator('[data-message-input]').evaluate(editor=>editor.clientHeight);
    report.scenarios.at(-1).typing=typing;
    assert.ok(typing.p95<100 && typing.max<200,`Typing responsiveness: ${JSON.stringify(typing)}`);
    assert.ok(typing.shortHeight<60,`Editor must shrink: ${JSON.stringify(typing)}`);
    if(cdp) await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
    await page.screenshot({path:resolve(output,`${width}.png`)});await context.close();
  }
  assert.deepEqual(report.errors,[]);
}finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();console.log(output);}
