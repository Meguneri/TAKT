// Loopback-only measurements with a generated silent video. Requires ffmpeg, ffprobe and Chromium.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,openSync,closeSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=mkdtempSync(resolve(tmpdir(),'media-fixture-'));
console.log('Isolated media audit', output);
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base='http://127.0.0.1:'+port;
const isolated = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TAKT_')));
const env={...isolated,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'0',
  TAKT_PRODUCTION:'0',TAKT_BREACH_CHECK:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_HOST:'127.0.0.1',PORT:String(port),
  TAKT_SECRET_KEY:'isolated-media-quality-audit',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
let browser;const errors=[];
try {
  for(let i=0;i<80;i++) {
    assert.equal(server.exitCode,null,'fixture closed');
    try {if((await fetch(base+'/api/version')).ok) break;} catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true,args:['--disable-background-networking']});
  const client=async (username,width)=>{
    const context=await browser.newContext({viewport:{width,height:width<640?718:830},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block',reducedMotion:'reduce'});
    await context.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
    const auth=await context.request.post(base+'/api/auth/register',{data:{username,display_name:username+' Морозов',password:'strong-test-password'}});
    assert.equal(auth.status(),201,await auth.text());
    const login=await auth.json(),headers={'X-CSRF-Token':login.csrf_token};
    const api=async (method,path,data,status=200)=>{
      const r=await context.request.fetch(base+path,{method,headers,data});
      assert.equal(r.status(),status,method+' '+path+': '+(r.status()===status?'':await r.text()));return r.json();
    };
    const id=(await api('GET','/api/state')).current_user.id;
    const page=await context.newPage();page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(username+' '+error.message));
    const el=selector=>page.locator(selector);
    const click=selector=>el(selector).click();
    const open=async hash=>{await page.goto(base+'/#'+hash,{waitUntil:'domcontentloaded'});};
    return {id,username,width,page,api,el,open,click,context,headers};
  };
  const phone=await client('videoqa',390),desktop=await client('photoqa',1280);
  const {chat}=await phone.api('POST','/api/chats',{kind:'group',title:'Проверка медиа',usernames:[desktop.username]},201);
  for(const c of [phone,desktop]) {
    await c.open('chat='+chat.id);
    await c.el('.chat-person strong').filter({hasText:chat.title}).waitFor();
  }
  const original=resolve(output,'fixture.mp4');
  execFileSync('ffmpeg',['-nostdin','-loglevel','error','-filter_threads','1',
    '-f','lavfi','-i','testsrc2=size=960x540:rate=24','-f','lavfi','-i','anullsrc=sample_rate=44100:channel_layout=mono',
    '-t','2','-c:v','libx264','-threads:v','2','-pix_fmt','yuv420p','-preset','ultrafast','-crf','24','-c:a','aac','-movflags','+faststart',original]);
  const buffer=readFileSync(original);
  const upload=await desktop.context.request.post(base+'/api/chats/'+chat.id+'/attachments',{
    headers:desktop.headers,multipart:{file:{name:'fixture.mp4',mimeType:'video/mp4',buffer},client_id:'quality-video-fixture'}});
  assert.equal(upload.status(),201,await upload.text());
  const {message}=await upload.json(),url=message.attachment.url;
  const stream=url+'?playback=compat&playback_ready=1';
  const measure=async()=>phone.page.evaluate(async source=>{
    const tr=text=>text, requests=[],controller=new AbortController();
    const start=performance.now(),elapsed=()=>Math.round(performance.now()-start);
    const {waitForClientOperation}=window.TaktClientStorage({tr});
    const {waitForVideoPlayback}=window.TaktVideoPlayback({tr,waitForClientOperation,requestJson:async(path,{signal})=>{
      const sent=elapsed(),response=await fetch(path,{signal,cache:'no-store'});
      if (!response.ok) throw new Error('Media status '+response.status);
      const data=await response.json();
      requests.push({sentMs:sent,requestMs:elapsed()-sent,state:data.state});return data;
    }});
    await waitForVideoPlayback(source,controller.signal);
    const readyMs=elapsed(),video=document.createElement('video');
    video.muted=true;video.playsInline=true;document.body.append(video);
    try{
      await waitForClientOperation(new Promise((resolve,reject)=>{
        video.onerror=()=>reject(new Error(video.error.message));
        video.requestVideoFrameCallback(()=>resolve());
        video.src=source;video.play().catch(reject);
      }),12000);
      return {requests,readyMs,firstFrameMs:elapsed(),width:video.videoWidth,height:video.videoHeight};
    } finally {video.pause();video.removeAttribute('src');video.load();video.remove();}
  },stream);
  // Observe the atomic rename locally without adding status requests to the workload.
  const started=performance.now(),variantExists=()=>readdirSync(output,{recursive:true}).some(path=>path.endsWith('playback-compat.mp4'));
  assert.ok(!variantExists(),'unexpected prewarmed compatibility variant');
  let publishedMs;
  const monitor=setInterval(()=>{
    if (variantExists()) { publishedMs=Math.round(performance.now()-started);clearInterval(monitor); }
  },25);
  const cold=await measure().finally(()=>clearInterval(monitor));
  assert.ok(variantExists(),'compatibility variant missing');
  cold.publishedMs=publishedMs ?? Math.round(performance.now()-started);
  const warm=await measure();
  assert.equal(cold.requests.at(-1).state,'ready');assert.equal(warm.requests.length,1);
  assert.equal(warm.requests[0].state,'ready');assert.ok(cold.width>0 && cold.height>0);
  const request=phone.context.request;
  const partial=await request.get(base+stream,{headers:{Range:'bytes=0-127'}});
  assert.equal(partial.status(),206);assert.equal((await partial.body()).length,128);
  const media=await request.get(base+stream);assert.equal(media.status(),200);
  const variant=resolve(output,'compat.mp4');writeFileSync(variant,await media.body());
  const {streams}=JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_entries','stream=codec_name,profile,width,height,pix_fmt',variant],{encoding:'utf8'}));
  assert.equal(streams[0].codec_name,'h264');assert.match(streams[0].profile,/Baseline/);
  assert.equal(streams[0].pix_fmt,'yuv420p');assert.equal(streams[1].codec_name,'aac');
  assert.ok((await (await request.get(base+url+'?download=1')).body()).equals(buffer),'original changed');
  const menu=async c=>{
    const box=c.el('[data-attachment-popover]'),preset=c.el('[data-compression-preset]');
    if (!await box.isVisible()) await c.click('[data-action="attach"]');
    await box.waitFor();
    const defaults=box.locator('.attachment-defaults summary');
    if (c===phone) {
      assert.equal(await preset.isVisible(),false,'the system preset list should stay out of the mobile picker');
      assert.equal(await box.locator('.attachment-compression').isVisible(),false);
      assert.equal(await defaults.locator('[data-default-quality]').innerText(),
        await c.el('[data-compress-uploads]').isChecked()?'SD':'HD');
      assert.ok((await defaults.boundingBox()).height>=44);
      await defaults.tap();
      await box.locator('.attachment-compression').waitFor();
    } else assert.equal(await defaults.isVisible(),false);
    assert.ok(await box.evaluate(el=>{
      const b=el.getBoundingClientRect();
      return b.left>=0 && b.top>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1 && el.scrollWidth<=el.clientWidth+1;
    }),'clipped attachment chooser on '+c.width);
    return preset;
  };
  for(const c of [phone,desktop]) {
    const selector=await menu(c);
    assert.equal(await selector.inputValue(),'balanced');
    assert.ok((await selector.boundingBox()).height>=44);
    await selector.selectOption('compact');
    await c.click('.attachment-compression > span');await selector.waitFor({state:'hidden'});
    await c.page.reload({waitUntil:'domcontentloaded'});
    const active=c.el('.chat-person strong').filter({hasText:chat.title});
    const card=c.el('.view-card[data-chat-id="'+chat.id+'"]:visible').first();
    await Promise.race([active.waitFor(),card.waitFor()]);
    if(!await active.isVisible()) await card.click();
    await active.waitFor();
    await menu(c);assert.ok(!await selector.isVisible());
    assert.ok(!await c.el('[data-compress-uploads]').isChecked());
    await c.click('.attachment-compression > span');await selector.waitFor();
    assert.equal(await selector.inputValue(),'compact');
    await c.click('[data-action="attach"]');
  }
  const jpeg=resolve(output,'fixture.jpg');
  execFileSync('ffmpeg',['-nostdin','-loglevel','error','-filter_threads','1','-f','lavfi',
    '-i','testsrc2=size=4224x1320:rate=1','-vf','noise=alls=28:all_seed=7','-frames:v','1','-threads:v','1','-q:v','1',jpeg]);
  const originalPhoto=readFileSync(jpeg);assert.ok(originalPhoto.length>=1024*1024);
  const photos={originalBytes:originalPhoto.length};
  for(const [c,preset,width] of [
    [phone,'compact',1920],[desktop,'balanced',3072],[desktop,'detail',4096],
    [phone,'hd',4224],[phone,'off',4224],[phone,'sd',1920],
  ]) {
    // Select a new preset after staging, while the previous warm-up may still be running.
    await c.el('[data-file-input]').setInputFiles(jpeg);
    await c.el('[data-composer-attachments]').waitFor();
    const quality = mode => c.el('[data-quality="'+mode+'"][aria-checked=true]');
    if (c===phone) await quality(preset==='sd'?'hd':'sd').waitFor();
    if (preset==='sd' || preset==='hd') {
      await c.el('[data-quality="'+preset+'"]').tap();
      await quality(preset).waitFor();
      assert.equal(await c.el('[data-compress-uploads]').isChecked(),preset==='hd');
      assert.equal(await c.el('[data-compression-preset]').inputValue(),'compact');
    } else {
      const selector=await menu(c);
      if (preset==='off') await c.click('.attachment-compression > span');
      else await selector.selectOption(preset);
      await c.click('[data-action="attach"]');
      if (c===phone) await quality(preset==='off'?'hd':'sd').waitFor();
    }
    const received=c.page.waitForResponse(r=>r.request().method()==='POST' &&
      new URL(r.url()).pathname==='/api/chats/'+chat.id+'/attachments',{timeout:30000});
    await c.click('[data-action="send"]');
    const response=await received;
    assert.equal(response.status(),201,await response.text());
    const sent=(await response.json()).message.attachment;
    const recipient = c===phone ? desktop : phone;
    const raw=await recipient.context.request.get(base+sent.url+'?download=1');assert.equal(raw.status(),200);
    const photo=await raw.body();
    const dimensions=await phone.page.evaluate(async path=>{
      const bitmap=await createImageBitmap(await (await fetch(path+'?download=1')).blob());
      const result=[bitmap.width,bitmap.height];bitmap.close();return result;
    },sent.url);
    photos[preset]={bytes:photo.length,dimensions};
    assert.deepEqual(dimensions,[width,Math.round(width*5/16)],preset+' dimensions');
    if(preset==='off' || preset==='hd') assert.ok(photo.equals(originalPhoto));
    else {assert.equal(photo.toString('ascii',8,12),'WEBP');assert.ok(photo.length<originalPhoto.length*.92);}
    await c.el('[data-composer-attachments]').waitFor({state:'hidden'});
  }
  assert.ok(photos.compact.bytes<photos.balanced.bytes && photos.balanced.bytes<photos.detail.bytes);
  assert.deepEqual(errors,[]);
  const report={chromium:browser.version(),viewport:phone.width,originalBytes:buffer.length,streams,cold,warm,photos};
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
} finally {
  server.stdin.end();
  await browser?.close();
}
