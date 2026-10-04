// Isolated browser regressions: original video, fallback, full quotes and history search.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython } from './audit-python.mjs';
const root=process.cwd();
const output=resolve(root,'output/ui-audit',`video-search-${Date.now()}`);
mkdirSync(output,{recursive:true});
const python=resolveAuditPython(root);
const socket=createServer(); await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port; await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_HOST:'127.0.0.1',PORT:String(port)};
const movie=resolve(output,'detail.mp4');
const generated=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=1920x1080:rate=24','-t',String(Number(process.env.TAKT_AUDIT_VIDEO_SECONDS)||8),'-c:v','libx264','-preset','ultrafast',...(Number(process.env.TAKT_AUDIT_VIDEO_SECONDS)>8 ? ['-b:v','2500k','-maxrate','3000k','-bufsize','6000k'] : ['-crf','18']),'-pix_fmt','yuv420p','-movflags','+faststart',movie],{encoding:'utf8'});
assert.equal(generated.status,0,generated.stderr);
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(python,['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log]}); closeSync(log);
let browser;
const report={scenarios:[],errors:[]};
try {
  for(let i=0;i<100;i++) { assert.equal(server.exitCode,null,'Fixture server exited'); try {if((await fetch(base+'/api/version')).ok) break;} catch {} await new Promise(done=>setTimeout(done,100)); }
  const executablePath=process.env.TAKT_BROWSER || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
  browser=await chromium.launch({executablePath,headless:true});
  const setup=await browser.newContext();
  const auth=await (await setup.request.post(base+'/api/auth/demo')).json();
  const headers={'X-CSRF-Token':auth.csrf_token};
  const quote='Полная цитата: '+ 'Подробности договора и условия доставки. '.repeat(15)+'\nПоследняя строка цитаты.';
  const sent=await setup.request.post(base+'/api/chats/1/messages',{headers,data:{body:quote}}); assert.equal(sent.status(),201);
  const source=(await sent.json()).message;
  const reply=await setup.request.post(base+'/api/chats/1/messages',{headers,data:{body:'Ответ с полной цитатой',reply_to_id:source.id}}); assert.equal(reply.status(),201);
  const replyId=(await reply.json()).message.id;
  const uploaded=await setup.request.post(base+'/api/chats/1/attachments',{headers,multipart:{file:{name:'detail.mp4',mimeType:'video/mp4',buffer:readFileSync(movie)}}}); assert.equal(uploaded.status(),201);
  const videoMessage=(await uploaded.json()).message;
  const attachmentPath=videoMessage.attachment.url;
  await setup.close();
  for(const [name,width,height] of [['windows',1280,800],['mobile',390,844]]) {
    const context=await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.request.post(base+'/api/auth/demo');
    const page=await context.newPage(); page.on('pageerror',error=>report.errors.push(error.message));
    await page.goto(base); await page.locator('.view-card[data-chat-id="1"]').click();
    if(name==='windows') await page.evaluate(()=>{document.documentElement.dataset.appShell='native';document.documentElement.dataset.nativePlatform='windows';});
    const row=page.locator(`.message-row[data-message-id="${replyId}"]`);
    await row.waitFor();
    assert.equal(await row.locator('.message-quote-copy > span').textContent(),quote);
    const geometry=await row.locator('.message-quote-copy > span').evaluate(el=>({height:el.clientHeight,scroll:el.scrollHeight,overflow:document.documentElement.scrollWidth>innerWidth}));
    assert.ok(geometry.height>=geometry.scroll-1 && !geometry.overflow,JSON.stringify(geometry));
    assert.equal(await row.locator('.message-quote-expand').count(),0);
    await row.scrollIntoViewIfNeeded(); await page.screenshot({path:resolve(output,`${name}-quote.png`)});
    console.log(name, 'quote passed');
    await page.keyboard.press('Control+f');
    await page.locator('[data-search-dialog]').waitFor({state:'visible'});
    assert.equal(await page.locator('[data-search-filter="chat_id"]').inputValue(),'1');
    const searchResponse=page.waitForResponse(response=>response.url().includes('/api/search?') && new URL(response.url()).searchParams.get('q')==='условия доставки');
    await page.locator('[data-global-search]').fill('условия доставки');
    await searchResponse;
    await page.waitForFunction(()=>document.querySelectorAll('.search-source').length>0);
    assert.ok(await page.locator(`.search-source[data-search-message-id="${source.id}"]`).count());
    console.log(name,'search passed');
    await page.locator('[data-search-dialog] button[type="submit"]').click();
    const trigger=page.locator(`.message-row[data-message-id="${videoMessage.id}"] [data-open-media]`);
    const preparationPolls = new Map();
    await page.route(`**${attachmentPath}*`,route=>{
      const url=new URL(route.request().url());
      if(url.searchParams.get('playback_options')==='1') return route.continue();
      if(url.searchParams.get('playback_status')==='1') {
        const variant=url.searchParams.get('playback'), count=preparationPolls.get(variant)||0;
        preparationPolls.set(variant,count+1);
        if(count<2) return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({state:'preparing',retry_after:3})});
        return route.continue();
      }
      if(name==='mobile' && !url.searchParams.has('preview') && url.searchParams.get('playback')!=='compat') {
        return route.fulfill({status:200,contentType:'video/mp4',body:'invalid test video'});
      }
      return route.continue();
    });
    await trigger.click();
    if(name==='mobile') {
      await page.locator('[data-viewer-video-notice]').filter({hasText:'Готовим выбранное качество'}).waitFor();
      await page.screenshot({path:resolve(output,`${name}-preparing.png`)});
    }
    const video=page.locator(name==='windows'?'.message-youtube-player video':'[data-media-viewer-video]');
    await page.waitForFunction(()=>{const v=document.querySelector('.message-youtube-player video') || document.querySelector('[data-media-viewer-video]');return v.readyState>=2 && !v.hidden;},null,{timeout:120000});
    const dimensions=await video.evaluate(v=>[v.videoWidth,v.videoHeight]);
    const quality=page.locator(name==='windows'?'.inline-video-quality select':'[data-viewer-video-quality]');
    if(name==='windows') {
      assert.deepEqual(dimensions,[1920,1080]); assert.equal(await quality.inputValue(),'original');
      await video.evaluate(v=>{v.pause();v.currentTime=2;v.playbackRate=1.5;});
      await page.locator('.message-video-menu summary').click();
      await quality.selectOption('hd');
      await page.locator('.inline-video-error').filter({hasText:'Готовим видео'}).waitFor();
      assert.equal(await page.locator('.inline-video-error').evaluate(el=>{
        const r=el.getBoundingClientRect();return document.elementFromPoint(r.left+8,r.top+8)===el;
      }),true);
      await page.screenshot({path:resolve(output,`${name}-preparing.png`)});
      await page.waitForFunction(()=>{const v=document.querySelector('.message-youtube-player video');return v.readyState>=2 && v.videoWidth===1280;},null,{timeout:120000});
      const retained=await video.evaluate(v=>({time:v.currentTime,paused:v.paused,rate:v.playbackRate}));
      assert.ok(Math.abs(retained.time-2)<.2 && retained.paused && retained.rate===1.5,JSON.stringify(retained));
    } else {
      assert.equal(await quality.inputValue(),'low');
      assert.ok(dimensions[0]<=720 && dimensions[1]<=480);
      assert.equal(await page.locator('[data-viewer-video-notice]').isVisible(),true);
      assert.match(await page.locator('[data-viewer-video-notice]').textContent(), /совместимая версия|compatible version/i,
        'Automatic fallback must explain why the displayed video quality changed');
    }
    await page.mouse.move(width/2,height/2);
    const controls=await page.locator(name==='windows'?'.message-youtube-player':'[data-media-viewer-video-controls]').evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom,scroll:el.scrollWidth,width:el.clientWidth};});
    assert.ok(controls.left>=0 && controls.right<=width && controls.bottom<=height && (name==='windows' || controls.scroll<=controls.width+1),JSON.stringify(controls));
    await page.screenshot({path:resolve(output,`${name}-video.png`)});
    report.scenarios.push({name,dimensions,quote:geometry,controls,preparationPolls:Object.fromEntries(preparationPolls)}); await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch (error) {
  console.error(error); report.errors.push(String(error)); throw error;
} finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  server.kill();
  await Promise.race([browser?.close(),new Promise(done=>setTimeout(done,5000))]);
}
console.log(resolve(output,'report.json'));
