// Real composer: software keyboard, long text, reply, attachment, desktop and APK insets.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {dirname,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {settleAuditLayout} from './audit-layout-settled.mjs';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd();
const output=resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root,'output/ui-audit',`compact-composer-${Date.now()}`));
mkdirSync(dirname(output),{recursive:true});mkdirSync(output);

// Portrait themes paint one wallpaper underneath both the status bar and chat.
// Compare the real inset and a narrow gutter clear of bubbles, even as the
// history changes. A coincidentally identical solid background must fail too.
async function wallpaperStrips(page,historyTop) {
  return {
    status:await page.screenshot({clip:{x:1,y:1,width:3,height:16}}),
    chat:await page.screenshot({clip:{x:1,y:Math.ceil(historyTop)+18,width:3,height:64}}),
  };
}
function checkStrips(reference,actual,stage) {
  for(const key of ['status','chat']) assert.ok(reference[key].equals(actual[key]),`${key} wallpaper changed ${stage}`);
}
async function checkSharedWallpaper(page,normal,reference) {
  const shell=page.locator('.app-shell'),app=page.locator('.messenger-app');
  const hide=async(node,name,value)=>node.evaluate((element,{name,value})=>{
    const old=[element.style.getPropertyValue(name),element.style.getPropertyPriority(name)];
    element.style.setProperty(name,value,'important');
    return old;
  },{name,value});
  const restore=async(node,name,old)=>node.evaluate((element,{name,old})=>element.style.setProperty(name,...old),{name,old});
  const opacity=await hide(shell,'opacity','0');
  try {
    assert.equal(await shell.evaluate(n=>getComputedStyle(n).opacity),'0');
    checkStrips(reference,await wallpaperStrips(page,normal.historyTop),'behind the chat panels');
  } finally {await restore(shell,'opacity',opacity);}
  const image=await hide(app,'--wallpaper-image','none');
  try {
    assert.equal(await app.evaluate(n=>getComputedStyle(n,'::before').backgroundImage),'none');
    const blank=await wallpaperStrips(page,normal.historyTop);
    for(const key of ['status','chat']) assert.ok(!reference[key].equals(blank[key]),`${key} must show the app wallpaper`);
  } finally {await restore(app,'--wallpaper-image',image);}
}
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for (const [width,platform] of [[1440,'macos'],[390,'web'],[320,'web'],[1280,'web'],[390,'android']]) {
    const native=platform==='android';
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await (await context.request.post(base+'/api/auth/demo')).json();
    // All viewports share this temporary demo account. Clear the previous
    // attachment caption before the initial state can hydrate the editor.
    assert.ok((await context.request.delete(base+'/api/chats/1/draft',{headers:{'X-CSRF-Token':auth.csrf_token}})).ok());
    assert.ok((await context.request.put(base+'/api/messages/1/pin',{headers:{'X-CSRF-Token':auth.csrf_token}})).ok());
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
    await page.route('**/api/state',async route=>{
      const response=await route.fetch(),state=await response.json();
      const chat=state.chats.find(c=>c.id===1);chat.unread_count=12;chat.avatar='';
      await route.fulfill({response,json:state});
    });
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    if(platform==='macos') await page.evaluate(()=>{
      document.documentElement.dataset.appShell='native';
      document.documentElement.dataset.nativePlatform='macos';
    });
    // The native shell supplies safe areas before opening a chat or focusing the editor.
    if(native) await page.evaluate(()=>{
      document.documentElement.dataset.appShell='native';
      document.documentElement.dataset.nativePlatform='android';
      document.documentElement.style.setProperty('--takt-native-safe-top','24px');
      document.documentElement.style.setProperty('--takt-native-safe-bottom','24px');
      document.documentElement.style.setProperty('--takt-native-safe-left','0px');
      document.documentElement.style.setProperty('--takt-native-safe-right','0px');
    });
    await page.locator('[data-mobile-theme-choice="kda-firestar"]').evaluate(n=>n.click());
    const card=page.locator('.view-card[data-chat-id="1"]');await card.focus();
    assert.equal(await card.locator('time').evaluate(n=>getComputedStyle(n).opacity),'1');
    const indicator=card.locator('.view-card-heading .view-card-count');
    assert.equal(await indicator.textContent(),'12');
    assert.equal(await indicator.locator('i').count(),0);
    assert.match(await indicator.getAttribute('aria-label'),/: 12$/);
    await page.screenshot({path:resolve(output,`${width}-${platform}-list.png`)});
    await page.locator('.view-card[data-chat-id="1"]').click();
    const editor=page.locator('[data-message-input]');await editor.waitFor();await editor.focus();
    const measure=()=>page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      const app=document.querySelector('.messenger-app'),style=getComputedStyle(app,'::before'),bounds=app.getBoundingClientRect();
      const canvas=innerWidth<=820 ? {
        top:bounds.top+parseFloat(style.top),left:bounds.left+parseFloat(style.left),
        height:parseFloat(style.height),width:parseFloat(style.width),
        background:style.backgroundImage,size:style.backgroundSize,position:style.backgroundPosition,repeat:style.backgroundRepeat,
      } : null;
      return {header:rect('.chat-header').height,headerTop:rect('.chat-header').top,pinned:rect('.pinned-message-bar').height,composer:rect('.composer').height,
        canvas,chatImage:getComputedStyle(document.querySelector('.chat-panel'),'::before').backgroundImage,
        history:rect('.message-area').height,historyTop:rect('.message-area').top,bottom:rect('.composer').bottom,
        editor: (()=>{const e=document.querySelector('[data-message-input]');return {height:e.clientHeight,scroll:e.scrollHeight,style:e.getAttribute('style'),text:e.textContent.length};})(),
        keyboard:document.documentElement.hasAttribute('data-composer-keyboard'),
        overflow:document.documentElement.scrollWidth>window.innerWidth,
        targets:[...document.querySelectorAll('.composer-row > button')].map(b=>({width:b.getBoundingClientRect().width,height:b.getBoundingClientRect().height}))};
    });
    // Pin data arrives after the conversation opens. A fixed delay could compare
    // an empty bar with a populated one, or even pass with two absent bars.
    const pinned=page.locator('.pinned-message-bar[data-message-id="1"]');
    await pinned.waitFor({state:'visible',timeout:5000});
    await settleAuditLayout(source => page.evaluate(source));
    const normal=await measure();
    let reference;
    if(width<=820){
      const {top,left,height,size,repeat,background}=normal.canvas;
      assert.deepEqual([top,left,normal.canvas.width,height,size,repeat],[0,0,width,844,'cover','no-repeat']);
      assert.match(background,/^url\(/,'The portrait wallpaper must have a real image');
      assert.equal(normal.chatImage,'none','The chat panel must not paint a second wallpaper');
      reference=await wallpaperStrips(page,normal.historyTop);
    }
    assert.equal(normal.editor.text,0);
    if(native) assert.equal(normal.headerTop,24,'The header must respect the native top inset before the keyboard opens');
    assert.ok(normal.pinned>0,'The pinned message must be painted before the keyboard opens');
    assert.equal(normal.keyboard,false,'Hardware-keyboard focus preserves layout');
    // A formatted paste must grow before the editor scrolls the caret into view.
    // A deferred one-line box can move the entire conversation in WebKit.
    const paste=await editor.evaluate(e=>{
      const data=new DataTransfer();
      data.setData('text/plain','Важно\nВторая строка\nТретья строка');
      data.setData('text/html','<div><strong>Важно</strong></div><div>Вторая строка</div><div>Третья строка</div>');
      e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
      return {height:e.clientHeight,scroll:e.scrollHeight,bold:e.querySelector('strong')?.textContent};
    });
    assert.equal(paste.bold,'Важно');
    assert.ok(paste.height>normal.editor.height && paste.scroll<=paste.height+1,JSON.stringify(paste));
    await settleAuditLayout(source => page.evaluate(source));
    const multiline=await measure();
    assert.equal(multiline.editor.height,paste.height,'No resize jump after a formatted paste');
    assert.equal(multiline.headerTop,normal.headerTop);
    const sendAndCheckReset=async height=>{
      const sent=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/chats/1/messages');
      if(width>820) await editor.press('Enter');
      else await page.locator('.send-button').click();
      assert.equal((await sent).status(),201);
      await page.waitForFunction(()=>!document.querySelector('[data-message-input]').value);
      await settleAuditLayout(source => page.evaluate(source));
      assert.equal((await measure()).editor.height,height,'Sending restores the one-line input');
      await editor.focus();
    };
    await sendAndCheckReset(normal.editor.height);
    await page.setViewportSize({width,height:470});await page.waitForTimeout(200);
    const compact=await measure();
    assert.ok(await pinned.isVisible(),'The same pinned message must stay visible with the keyboard');
    if(width<821){
      assert.equal(compact.keyboard,true);assert.equal(compact.header,normal.header,'Typing must preserve the header');
      assert.equal(compact.headerTop,normal.headerTop);
      assert.equal(compact.pinned,normal.pinned,'The pinned message also stays in place');
      assert.deepEqual(compact.canvas,normal.canvas,'The shared wallpaper must not rescale behind the keyboard');
      assert.equal(compact.chatImage,'none');
      assert.equal(compact.historyTop,normal.historyTop);
      checkStrips(reference,await wallpaperStrips(page,compact.historyTop),'with the keyboard open');
      assert.ok(compact.composer<normal.composer);assert.ok(compact.history>=270,JSON.stringify(compact));
      assert.ok(compact.targets.every(t=>t.width>=44 && t.height>=44));
    } else assert.equal(compact.keyboard,false);
    assert.equal(compact.overflow,false);assert.ok(compact.bottom<=471);
    await editor.fill('Длинный текст '.repeat(90));await page.waitForTimeout(100);
    const expanded=await measure();
    assert.ok(expanded.editor.height>compact.editor.height && expanded.editor.scroll>expanded.editor.height,JSON.stringify(expanded));
    assert.equal(await editor.evaluate(e=>getComputedStyle(e).overflowY),'auto');
    assert.equal(expanded.overflow,false);
    assert.ok(expanded.bottom<=471);
    if(width<821) {
      assert.ok(expanded.editor.height<=Math.ceil(470*.23) && expanded.history>=200,JSON.stringify(expanded));
    } else {
      assert.ok(expanded.editor.height>100 && expanded.editor.height<=Math.ceil(470*.29),JSON.stringify(expanded));
    }
    await page.screenshot({path:resolve(output,`${width}-${platform}-long.png`)});
    await editor.fill('д'.repeat(1800));
    await settleAuditLayout(source => page.evaluate(source));
    const continuous=await measure();
    assert.equal(continuous.editor.height,expanded.editor.height);
    assert.ok(continuous.editor.scroll>continuous.editor.height && !continuous.overflow);
    assert.ok(await editor.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await sendAndCheckReset(compact.editor.height);
    await editor.fill('Короткое сообщение');
    // Preserve reply details, cancel, attachment preview, remove and send targets.
    await page.evaluate(()=>{
      const reply=document.querySelector('[data-replying]');reply.hidden=false;
      reply.querySelector('strong').textContent='Собеседник';reply.querySelector('small').textContent='Текст сообщения, на которое отвечаем';
    });
    await page.locator('[data-file-input]').setInputFiles({name:'preview.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF1kAAAAASUVORK5CYII=','base64')});
    await page.waitForTimeout(200);await editor.focus();
    await page.screenshot({path:resolve(output,`${width}-${platform}-attachment.png`)});
    const withAttachment=await measure();assert.ok(withAttachment.history>100,JSON.stringify(withAttachment));assert.equal(withAttachment.overflow,false);
    await page.setViewportSize({width,height:844});await page.waitForTimeout(200);
    await settleAuditLayout(source => page.evaluate(source));
    const restored=await measure();
    assert.equal(restored.keyboard,false);
    if(width<=820){
      assert.deepEqual(restored.canvas,normal.canvas,'Closing the keyboard must preserve the wallpaper');
      assert.equal(restored.chatImage,'none');
      assert.equal(restored.headerTop,normal.headerTop);
      assert.equal(restored.historyTop,normal.historyTop);
      checkStrips(reference,await wallpaperStrips(page,restored.historyTop),'after closing the keyboard');
      await checkSharedWallpaper(page,normal,reference);
    }
    report.scenarios.push({width,native,platform,normal,paste,compact,continuous,withAttachment,restored});await page.unrouteAll({behavior:'wait'});await context.close();
  }
  assert.deepEqual(report.errors,[]);
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  server.kill();await browser?.close();
}
console.log(output);
