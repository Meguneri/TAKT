import {setAuditAppearance} from './audit-appearance.mjs';
// Contact profile only: no production accounts, database or external push are used.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`peer-profile-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,activePage;
const seed=String.raw`
import os,sqlite3
from pathlib import Path
from PIL import Image,ImageDraw
root=Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
database=Path(os.environ['TAKT_DATABASE']).resolve()
assert database==root/'audit.sqlite3'
uploads=Path(os.environ['TAKT_UPLOAD_FOLDER']).resolve()
assert uploads==root/'uploads'
uploads.mkdir(exist_ok=True)
db=sqlite3.connect(database)
db.execute("UPDATE users SET display_name=? WHERE id=2",('🌿 Очень длинное имя собеседника без потери полного имени 🌿',))
db.execute("UPDATE users SET bio=? WHERE id=2",('Фотографии, музыка и немного космоса. Люблю замечать красивое в обычных днях.',))
stamp='2026-10-25T12:00:00+00:00'
for i in range(8):
    key=f'profile-photo-{i}.png'
    image=Image.new('RGB',(360,240),(55+i*16,85+i*13,150+i*8))
    ImageDraw.Draw(image).text((32,32),f'Photo {i+1}',fill='white')
    image.save(uploads/key)
    aid=db.execute('INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,width,height,kind,created_at) VALUES(1,2,?,?,?,?,360,240,?,?)',(key,key,'image/png',(uploads/key).stat().st_size,'file',stamp)).lastrowid
    mid=db.execute("INSERT INTO messages(chat_id,sender_id,body,kind,attachment_id,created_at) VALUES(1,2,'','text',?,?)",(aid,stamp)).lastrowid
    db.execute('INSERT INTO message_attachments(message_id,attachment_id,position) VALUES(?,?,0)',(mid,aid))
key='profile-document.txt'
(uploads/key).write_text('Profile shared document',encoding='utf8')
aid=db.execute('INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,kind,created_at) VALUES(1,2,?,?,?,?,?,?)',(key,key,'text/plain',23,'file',stamp)).lastrowid
db.execute("INSERT INTO messages(chat_id,sender_id,body,kind,attachment_id,created_at) VALUES(1,2,'','text',?,?)",(aid,stamp))
db.execute("INSERT INTO messages(chat_id,sender_id,body,kind,created_at) VALUES(1,2,?,'text',?)",('https://example.invalid/profile-material',stamp))
db.commit();db.close()
`;
async function settled(locator){await locator.evaluate(async node=>{await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});}
async function geometry(page){return page.evaluate(()=>{
  const rect=selector=>{const node=document.querySelector(selector),r=node.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,transform:getComputedStyle(node).transform};};
  const area=document.querySelector('.message-area'),input=document.querySelector('[data-message-input]');
  return{rail:rect('.nav-rail'),list:rect('.list-panel'),chat:rect('.chat-panel'),area:rect('.message-area'),composer:rect('.composer'),sky:rect('[data-cosmos-parallax]'),scrollTop:area.scrollTop,draft:input.value};
});}
try{
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null,'Fixture server exited');try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.equal(ready,true);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const setup=await browser.newContext();assert.equal((await setup.request.post(base+'/api/auth/demo')).status(),200);
  const seeded=spawnSync(resolveAuditPython(root),['-c',seed],{cwd:root,env,encoding:'utf8',windowsHide:true});assert.equal(seeded.status,0,seeded.stderr);await setup.close();
  const cases=[['desktop',1440,900,'cosmos',false],['compact',1024,768,'dark',false],['phone',390,844,'cosmos',false],['small',320,720,'light',false],['landscape',667,375,'graphite',false],['large-text',390,844,'cosmos',true],['desktop-motion',1440,900,'cosmos',false,true],['phone-motion',390,844,'cosmos',false,true]];
  for(const[name,width,height,theme,largeText,motion=false]of cases){
    const context=await browser.newContext({viewport:{width,height},reducedMotion:motion?'no-preference':'reduce',isMobile:width<=667,hasTouch:width<=667,serviceWorkers:'block'});
    await context.addInitScript(({theme,largeText})=>{localStorage.setItem('takt.theme',theme);if(largeText)document.addEventListener('DOMContentLoaded',()=>document.documentElement.style.fontSize='200%');},{theme,largeText});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();await setAuditAppearance(context,base,auth.csrf_token,{theme,message_color:'auto'});const page=await context.newPage();activePage=page;page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    let failLinks=false,holdMedia=false,previewRequests=0;const pending=[];
    await page.route('**/api/chats/*/shared?*',async route=>{
      const url=new URL(route.request().url());
      if(url.searchParams.get('kind')==='media'&&url.searchParams.get('limit')==='6')previewRequests++;
      if(failLinks&&url.searchParams.get('kind')==='links'){failLinks=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture retry'})});return;}
      if(holdMedia&&url.searchParams.get('kind')==='media'){await new Promise(done=>pending.push(done));}
      await route.continue().catch(()=>{});
    });
    await page.goto(base);await page.evaluate(()=>document.fonts.ready);
    const fullName='🌿 Очень длинное имя собеседника без потери полного имени 🌿';
    const chatCard=page.locator('.view-card[data-chat-id="1"]');
    await chatCard.waitFor();
    assert.equal(await chatCard.locator('.view-card-heading strong').getAttribute('title'),fullName);
    assert.ok(await chatCard.evaluate(card=>{
      const title=card.querySelector('.view-card-heading strong'),time=card.querySelector('time');
      return title.getBoundingClientRect().right+3<=time.getBoundingClientRect().left;
    }),`${name}: the complete date has its own space beside the name`);
    await page.screenshot({path:resolve(output,`${name}-chat-list.png`)});
    await chatCard.click();await page.locator('.message-row').first().waitFor();
    assert.equal(await page.locator('.chat-person strong').getAttribute('title'),fullName);
    await page.locator('[data-message-input]').fill('Сохранить черновик и положение переписки');
    // Finish the existing desktop/mobile chat entry before recording the baseline.
    // Keep exact geometry assertions throughout the subsequent profile animation.
    await Promise.all(['.message-area','.chat-panel','.list-panel','.nav-rail','.composer','.chat-profile-trigger'].map(selector=>settled(page.locator(selector))));
    const areaBounds=await page.locator('.message-area').boundingBox();await page.mouse.move(areaBounds.x+4,areaBounds.y+areaBounds.height*.5);await page.mouse.wheel(0,-500);
    await page.waitForFunction(()=>{const area=document.querySelector('.message-area');return area.scrollHeight-area.clientHeight-area.scrollTop>100;});
    await page.locator('.message-area').evaluate(node=>new Promise(done=>{let value=node.scrollTop,stable=0,frames=0;const check=()=>{if(node.scrollTop===value)stable++;else{value=node.scrollTop;stable=0;}if(stable>=6||++frames>=90)done();else requestAnimationFrame(check);};requestAnimationFrame(check);}));
    const before=await geometry(page);
    await page.locator('.chat-profile-trigger').click();const dialog=page.locator('[data-peer-profile-dialog]'),shell=dialog.locator('.peer-profile-shell');
    await dialog.waitFor({state:'visible'});
    if(motion)for(let i=0;i<6;i++){assert.deepEqual(await geometry(page),before,`${name}: unchanged layout during entry animation`);await page.waitForTimeout(25);}
    await settled(shell);
    assert.equal(await dialog.locator('[data-peer-profile-display-name]').textContent(),fullName);
    assert.ok(await dialog.locator('[data-peer-profile-display-name]').evaluate(node=>node.scrollWidth<=node.clientWidth+1),`${name}: the profile wraps the complete name`);
    await page.waitForFunction(()=>!document.querySelector('[data-peer-profile-results]').hasAttribute('aria-busy'));
    assert.equal(await dialog.locator('[data-peer-profile-results] [data-open-media]').count(),6,'Profile shows a bounded real preview');
    assert.equal(await dialog.locator('[data-peer-profile-results].is-media .shared-source').count(),0,'The profile grid has no source-button rows');
    assert.equal(await dialog.locator('[data-peer-profile-results] .shared-media-kind').count(),6);
    assert.equal(await dialog.locator('[data-peer-profile-results] img[loading="eager"]').count(),6);
    assert.deepEqual(await geometry(page),before,`${name}: opening profile must not alter the app layout, wallpaper, history or draft`);
    const pane=await shell.evaluate(node=>{const r=node.getBoundingClientRect(),style=getComputedStyle(node);return{x:r.x,y:r.y,width:r.width,height:r.height,background:style.backgroundColor,blur:style.backdropFilter,horizontalOverflow:node.scrollWidth>node.clientWidth+1,scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,overflowing:[...node.querySelectorAll('*')].filter(item=>{const b=item.getBoundingClientRect();return b.right>r.right+1||b.left<r.left-1;}).slice(0,10).map(item=>({tag:item.tagName,classes:item.className,left:item.getBoundingClientRect().left,right:item.getBoundingClientRect().right,width:item.getBoundingClientRect().width}))};});
    assert.equal(pane.horizontalOverflow,false,JSON.stringify(pane));assert.ok(pane.x>=0&&pane.y>=0&&pane.x+pane.width<=width+1&&pane.y+pane.height<=height+1,JSON.stringify(pane));assert.match(pane.blur,/blur/);
    assert.ok(await dialog.locator('[data-peer-profile-avatar]').evaluate(node=>node.getBoundingClientRect().width)>=84,'Avatar is larger than the old 72px');
    await page.screenshot({path:resolve(output,`${name}-profile.png`)});
    await dialog.locator('[data-peer-profile-kind="files"]').click();await dialog.locator('[data-shared-download]').first().waitFor();
    failLinks=true;await dialog.locator('[data-peer-profile-kind="links"]').click();await dialog.locator('[data-peer-profile-retry]').waitFor({state:'visible'});await dialog.locator('[data-peer-profile-retry]').click();await dialog.locator('[data-peer-profile-results] a').first().waitFor();
    await dialog.locator('[data-peer-profile-kind="links"]').focus();await page.keyboard.press('Home');assert.equal(await dialog.locator('[data-peer-profile-kind="media"]').getAttribute('aria-selected'),'true');
    await page.keyboard.press('Escape');assert.equal(await dialog.evaluate(node=>node.open),false);assert.deepEqual(await geometry(page),before);
    if(motion)for(let i=0;i<6;i++){assert.deepEqual(await geometry(page),before,`${name}: unchanged layout during exit animation`);await page.waitForTimeout(25);}
    const priorRequests=previewRequests;holdMedia=true;
    await page.locator('.chat-profile-trigger').click();await settled(shell);await page.waitForFunction(()=>!document.querySelector('[data-peer-profile-results]').hasAttribute('aria-busy'));
    assert.equal(previewRequests,priorRequests,'Reopening uses the prepared page without waiting for the network');holdMedia=false;
    await dialog.locator('[data-open-media]').first().click();await page.locator('[data-media-viewer]').waitFor({state:'visible'});await page.locator('[data-action="close-media-viewer"]').click();await dialog.waitFor({state:'visible'});
    await dialog.locator('[data-peer-shared-materials]').click();await page.locator('[data-shared-dialog]').waitFor({state:'visible'});assert.equal(await dialog.evaluate(node=>node.open),false);
    await page.keyboard.press('Escape');
    holdMedia=true;await page.locator('.chat-profile-trigger').click();await settled(shell);await dialog.locator('[data-action="close-peer-profile"]').click();holdMedia=false;pending.splice(0).forEach(done=>done());
    assert.equal(await dialog.evaluate(node=>node.open),false);assert.deepEqual(await geometry(page),before);
    await page.locator('.chat-profile-trigger').click();await settled(shell);await dialog.locator('[data-peer-profile-write]').click();assert.equal(await dialog.evaluate(node=>node.open),false);assert.equal(await page.locator('[data-message-input]').evaluate(node=>node.value),before.draft);
    report.scenarios.push({name,width,height,theme,largeText,pane,stationaryApp:true,preservedControls:true,previewRetryAndCancellation:true,passed:true});console.log('Passed',name);await context.close();
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.error=error.stack;process.exitCode=1;if(activePage&&!activePage.isClosed())await activePage.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
