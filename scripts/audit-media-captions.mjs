// Real message layout: captions can widen the card without enlarging its photo.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,openSync,closeSync,readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
import {settleAuditLayout} from './audit-layout-settled.mjs';
const root=process.cwd(),output=resolve('output/ui-audit',`media-captions-${Date.now()}`);mkdirSync(output,{recursive:true});
const python=resolveAuditPython(root),socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));const port=socket.address().port;await new Promise(done=>socket.close(done));
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_ALERT_WEBHOOK_URL:'',TAKT_VAPID_PRIVATE_KEY:''};
const log=openSync(resolve(output,'server.log'),'w'),server=spawn(python,['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const base=`http://127.0.0.1:${port}`,report={scenarios:[],errors:[]};let browser;
try{
 let ready=false;for(let i=0;i<300;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
 browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 const owner=await browser.newContext(),peer=await browser.newContext();
 const auth=await(await owner.request.post(base+'/api/auth/demo')).json(),other=await(await peer.request.post(base+'/api/auth/login',{data:{username:'anton',password:'demo12345'}})).json();
 const long='Представь, как мы гуляем по каменной стене замка. На улице полночь, и лишь тихая спокойная луна указывает нам путь. '.repeat(6);
 const cases=[];
 for(const [kind,w,h]of [['portrait',230,380],['tiny',96,80],['landscape',1600,900]]){
  const file=resolve(output,kind+'.png');const generated=spawnSync(python,['-c','from PIL import Image; import sys; Image.new("RGB",(int(sys.argv[2]),int(sys.argv[3])),"#316054").save(sys.argv[1])',file,String(w),String(h)]);assert.equal(generated.status,0);
  for(const [direction,context,session]of [['outgoing',owner,auth],['incoming',peer,other]]){
   const ids={};for(const [label,body]of [['plain',''],['short','Под луной'],['long',long]]){
    const response=await context.request.post(base+'/api/chats/1/attachments',{headers:{'X-CSRF-Token':session.csrf_token},multipart:{body,width:String(w),height:String(h),file:{name:kind+'.png',mimeType:'image/png',buffer:readFileSync(file)}}});assert.equal(response.status(),201,await response.text());ids[label]=(await response.json()).message.id;
   }cases.push({kind,direction,w,h,ids});
  }
 }
 for(const [name,width,platform]of [['web',1280,''],['windows',1440,'windows'],['android',390,'android'],['android-small',320,'android'],['tablet',768,'android']]){
  const context=await browser.newContext({viewport:{width,height:1000},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});await context.request.post(base+'/api/auth/demo');
  const page=await context.newPage();page.on('pageerror',e=>report.errors.push(e.message));await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();await page.locator(`.message-row[data-message-id="${cases.at(-1).ids.long}"]`).waitFor();
  await page.evaluate(platform=>{if(platform){document.documentElement.dataset.appShell='native';document.documentElement.dataset.nativePlatform=platform;}},platform);
  await settleAuditLayout(source=>page.evaluate(source));
  for(const c of cases){
   const sizes={};for(const [label,id]of Object.entries(c.ids)){
    const row=page.locator(`.message-row[data-message-id="${id}"]`);await row.scrollIntoViewIfNeeded();
    // This audit measures geometry, including photos that started offscreen.
    // Eagerly decode the sampled image without waiting on a lazy-loading slot.
    await row.locator('.message-media-open img').first().evaluate(image=>{image.loading='eager';});
    await page.waitForFunction(id=>{
      const image=document.querySelector(`.message-row[data-message-id="${id}"] .message-media-open img`);
      return image?.complete && image.naturalWidth>0;
    },id,{timeout:10000});
    sizes[label]=await row.evaluate(row=>{const image=row.querySelector('.message-media-open img');const rect=n=>{const r=n.getBoundingClientRect();return {width:r.width,height:r.height,left:r.left,right:r.right};};return {image:rect(image),figure:rect(row.querySelector('.message-media')),line:rect(row.querySelector('.message-bubble-line')),bubble:rect(row.querySelector('.message-bubble')),body:row.querySelector('.message-body')&&rect(row.querySelector('.message-body')),overflow:document.documentElement.scrollWidth>innerWidth+1,fit:getComputedStyle(image).objectFit};});
    assert.equal(sizes[label].overflow,false);assert.equal(sizes[label].fit,'contain');
    const edge=width<=820 && c.direction==='outgoing' ? 'right' : 'left';
    assert.ok(Math.abs(sizes[label].bubble[edge]-sizes[label].line[edge])<1,
      name+'/'+c.direction+'/'+c.kind+': photo must follow the message edge');
    assert.ok(sizes[label].image.width<=Math.min(c.w,380)+1,`${name}/${c.kind}: image enlarged`);
    assert.ok(Math.abs(sizes[label].image.width/sizes[label].image.height-c.w/c.h)<.02);
   }
   for(const label of ['short','long']){
    assert.ok(Math.abs(sizes[label].image.width-sizes.plain.image.width)<1,`${name}/${c.direction}/${c.kind}: ${label} caption changed photo size ${JSON.stringify(sizes)}`);
    assert.ok(sizes[label].figure.left>=sizes[label].bubble.left && sizes[label].figure.right<=sizes[label].bubble.right,'Photo must stay inside its card');
   }
   if(c.kind==='portrait'){
    // Equal available card widths even when phone messages use opposite edges.
    const available=width<=520?sizes.long.line.width:sizes.long.line.width-48;
    const peer=report.scenarios.find(item=>item.name===name && item.kind===c.kind && item.direction!==c.direction);
    if(peer){
     for(const label of ['plain','short','long']){
      const other=peer.sizes[label].bubble;
      assert.ok(Math.abs(other.width-sizes[label].bubble.width)<1,
        name+' must use equal photo card widths for both authors');
     }
    }
    assert.ok(Math.abs(sizes.long.bubble.width-Math.min(520,available))<1,`${name}: long caption must use the available card width ${JSON.stringify(sizes)}`);
    if(width>820)assert.ok(sizes.long.body.width>=460,`${name}: caption remains narrow ${JSON.stringify(sizes)}`);
    const center=r=>r.left+r.width/2;assert.ok(Math.abs(center(sizes.long.image)-center(sizes.long.bubble))<1,'Photo centered in card');
   }
   report.scenarios.push({name,...c,sizes});
  }
  const row=page.locator(`.message-row[data-message-id="${cases[1].ids.long}"]`);await row.scrollIntoViewIfNeeded();await row.screenshot({path:resolve(output,name+'.png')});await context.close();
 }
 assert.deepEqual(report.errors,[]);console.log(JSON.stringify({passed:true,scenarios:report.scenarios.length,output}));
}catch(error){report.failure=error.stack;process.exitCode=1;console.error(error);}finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();setTimeout(()=>server.kill(),1000).unref();}

