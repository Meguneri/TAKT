// Isolated real-app reading position and theme-visible reply source checks.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,openSync,closeSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
const baseline=process.argv.includes('--baseline');
const output=resolve('output/ui-audit',`reading-focus-${baseline?'before':'after'}-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`,root=process.cwd();
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_SECRET_KEY:'isolated-reading-position',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const seeded=spawnSync(resolveAuditPython(root),['scripts/seed-sync-backlog.py','--count','100','--prefix','История для проверки чтения'],{cwd:root,env,encoding:'utf8',windowsHide:true});assert.equal(seeded.status,0,seeded.stderr);
const initial=JSON.parse(seeded.stdout);
const log=openSync(resolve(output,'server.log'),'w');const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={baseline,scenarios:[],errors:[]};let browser,page;
async function checkReplyHighlight(row, motion) {
  const style = await row.locator('.message-bubble').evaluate(async bubble => {
    // The highlight can start a frame after scrolling. Sample its visible
    // phase in the browser, before the eventual 1400 ms fade-out.
    const start = performance.now();
    const s = getComputedStyle(bubble, '::after');
    while (performance.now() - start < 950) {
      if (bubble.closest('.is-reply-focus') && s.content === '""' && Number(s.opacity) > .8) break;
      await new Promise(requestAnimationFrame);
    }
    return {
      focused: Boolean(bubble.closest('.is-reply-focus')),
      content: s.content, outline: s.outlineStyle, width: parseFloat(s.outlineWidth),
      color: s.outlineColor, shadow: s.boxShadow, opacity: Number(s.opacity),
      pointer: s.pointerEvents, animation: s.animationName, gradient: s.backgroundImage,
      padding: parseFloat(s.paddingTop), mask: s.maskComposite, layers: s.maskImage,
    };
  });
  assert.ok(style.focused, 'The requested row must be highlighted');
  assert.equal(style.content, '""');
  assert.equal(style.pointer, 'none');
  assert.ok(style.opacity > .8, JSON.stringify(style));
  if (motion === 'reduce') {
    assert.equal(style.animation, 'none');
    assert.equal(style.outline, 'solid');
    assert.ok(style.width >= 2);
  } else {
    assert.equal(style.animation, 'reply-focus');
    assert.match(style.gradient, /linear-gradient/);
    assert.equal(style.layers.match(/linear-gradient/g)?.length, 2);
    assert.ok(style.mask.split(', ').every(layer => layer === 'exclude'));
    assert.ok(style.padding >= 2);
  }
  return style;
}
try{
 let ready=false;for(let i=0;i<300;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
 browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 const sender=await browser.newContext();const login=await sender.request.post(base+'/api/auth/login',{data:{username:'anton',password:'demo12345'}});assert.equal(login.status(),200);const senderAuth=await login.json();
 const send=async body=>{const response=await sender.request.post(base+'/api/chats/1/messages',{headers:{'X-CSRF-Token':senderAuth.csrf_token},data:{body}});assert.equal(response.status(),201);return(await response.json()).message;};
 const owner=await browser.newContext();const auth=await(await owner.request.post(base+'/api/auth/demo')).json();
 const source=await send('Исходное сообщение для проверки подсветки');
 const reply=await(await owner.request.post(base+'/api/chats/1/messages',{headers:{'X-CSRF-Token':auth.csrf_token},data:{body:'Ответ на исходное сообщение',reply_to_id:source.id}})).json();assert.ok(reply.message?.id);
 const oldReply=await(await owner.request.post(base+'/api/chats/1/messages',{headers:{'X-CSRF-Token':auth.csrf_token},data:{body:'Ответ за пределами загруженного окна',reply_to_id:initial.firstMessageId}})).json();assert.ok(oldReply.message?.id);
 for(const width of [1440,390]){
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});await context.request.post(base+'/api/auth/demo');
  page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
  if(baseline){const {execFileSync}=await import('node:child_process');for(const file of ['messenger.js'])await page.route('**/static/js/'+file+'?*',route=>route.fulfill({contentType:'application/javascript',body:execFileSync('git',['show','HEAD:static/js/'+file],{encoding:'utf8',maxBuffer:4*1024*1024})}));}
  await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();await page.locator(`.message-row[data-message-id="${oldReply.message.id}"]`).waitFor();
  // The card preview can paint the very last message before history arrives.
  // Start the queued-scroll regression only once the real 600px scroll exists.
  await page.waitForFunction(id=>{
    const area=document.querySelector('.message-area');
    return area?.querySelector('.message-row[data-message-id="'+id+'"]') && area.scrollTop>600
      && area.scrollHeight-area.scrollTop-area.clientHeight<3;
  },source.id);
  // The queued old bottom scroll arrives after input, before default scrolling.
  const before=await page.evaluate(()=>{const area=document.querySelector('.message-area');area.dispatchEvent(new WheelEvent('wheel',{deltaY:-600,bubbles:true}));area.dispatchEvent(new Event('scroll'));area.scrollTop-=600;area.dispatchEvent(new Event('scroll'));const viewport=area.getBoundingClientRect();const row=[...area.querySelectorAll('.message-row')].find(row=>{const box=row.getBoundingClientRect();return box.top>=viewport.top&&box.bottom<=viewport.bottom;});return {id:row.dataset.messageId,offset:row.getBoundingClientRect().top-viewport.top,top:area.scrollTop};});
  assert.ok(before.top>0,'The reading probe must be inside loaded history');
  const incoming=await send(`Новое входящее ${width}`);await page.waitForFunction(id=>document.querySelector(`.view-card[data-chat-id="1"]`)?.textContent.includes('Новое входящее'),incoming.id);await page.waitForTimeout(400);
  const after=await page.evaluate(id=>{const area=document.querySelector('.message-area'),row=area.querySelector(`[data-message-id="${id}"]`);return {offset:row?.getBoundingClientRect().top-area.getBoundingClientRect().top,top:area.scrollTop,jump:!document.querySelector('[data-conversation-jump-bottom]').hidden,unread:document.querySelector('.view-card[data-chat-id="1"]')?.textContent};},before.id);
  console.log("Reading:",JSON.stringify({width,before,after}));report.scenarios.push({width,kind:'incoming-while-reading',before,after});
  assert.ok(Math.abs(after.offset-before.offset)<2,'Incoming message must preserve the exact reading anchor');assert.equal(after.jump,true);
  await page.locator('[data-action="jump-to-bottom"]').click();await page.waitForTimeout(220);const followed=await send(`Сообщение у конца ${width}`);
  await page.waitForFunction(id=>document.querySelector(`.message-row[data-message-id="${id}"]`),followed.id);await page.waitForTimeout(200);
  assert.ok(await page.locator('.message-area').evaluate(area=>area.scrollHeight-area.scrollTop-area.clientHeight<3),'Following at the end stays intact');
  report.scenarios.push({width,kind:'bottom-follow-and-explicit-return',passed:true});
  // Make both recent and remote reply links visible without changing the draft.
  for(const motion of ['reduce','no-preference']){
   await page.emulateMedia({reducedMotion:motion});
   for(const theme of ['light','dark','graphite','cosmos','kda-firestar']){
    await page.locator(`[data-mobile-theme-choice="${theme}"]`).evaluate(button=>button.click());
    const quote=page.locator(`.message-row[data-message-id="${reply.message.id}"] [data-reply-id]`);await quote.scrollIntoViewIfNeeded();await quote.click();
    const target=page.locator(`.message-row[data-message-id="${source.id}"]`);
    const style=await checkReplyHighlight(target,motion);
    await page.screenshot({path:resolve(output,`${width}-${theme}-${motion}.png`)});
    report.scenarios.push({width,theme,motion,kind:'reply-highlight',style});
    await page.waitForFunction(id=>!document.querySelector(`.message-row[data-message-id="${id}"]`)?.classList.contains('is-reply-focus'),source.id);
   }
  }
  await page.locator(`.message-row[data-message-id="${oldReply.message.id}"] [data-reply-id]`).scrollIntoViewIfNeeded();await page.locator(`.message-row[data-message-id="${oldReply.message.id}"] [data-reply-id]`).click();
  await page.waitForFunction(id=>document.querySelector(`.message-row[data-message-id="${id}"]`)?.classList.contains('is-reply-focus'),initial.firstMessageId);
  const remotelyFocused=page.locator(`.message-row[data-message-id="${initial.firstMessageId}"]`);
  await checkReplyHighlight(remotelyFocused,'no-preference');
  report.scenarios.push({width,kind:'remote-reply-source',passed:true});await context.close();
 }
 await owner.close();await sender.close();assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;console.error(error.stack);await page?.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
