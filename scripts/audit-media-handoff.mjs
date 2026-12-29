import {setAuditAppearance} from './audit-appearance.mjs';
// Real uploads with delayed server previews, including album and caption updates.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
import {assertVisiblePhoto, generateAuditPhoto} from './audit-photo-fixture.mjs';
const root=process.cwd(),output=resolve(root,'output/ui-audit',`media-handoff-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>done(port));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w'),server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try{
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const[name,width,height]of [['desktop',1440,1000],['phone',390,844],['phone-small',320,740]]){
    const context=await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,reducedMotion:width===320?'reduce':'no-preference',serviceWorkers:'block'});
    if(width===320)await context.addInitScript(()=>{
      const decode=HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode=function(){const result=decode.call(this);return this.src.startsWith('blob:')?result.then(()=>new Promise(done=>setTimeout(done,250))):result;};
    });
    const auth=await(await context.request.post(base+'/api/auth/demo')).json(),headers={'X-CSRF-Token':auth.csrf_token};
    await setAuditAppearance(context,base,auth.csrf_token,{theme:'cosmos',message_color:'rose'});
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    let holdPreviews=true;const previewWaiters=[];
    await page.route('**/api/attachments/*?preview=*',async route=>{if(holdPreviews)await new Promise(done=>previewWaiters.push(done));await route.continue().catch(()=>{});});
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();await page.locator('.composer').waitFor();
    for(const[count,longName,withCaption]of [[1,true,true],[1,false,false],[3,false,true]]){
      holdPreviews=true;
      const stem=longName?'photo-'+('x'.repeat(242)):`album-${name}`;
      const caption=withCaption?`${name}: ${count} photos with caption`:`${stem}-0.jpg`;
      await page.evaluate(async({count,stem})=>{
        const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1280;
        const context=canvas.getContext('2d'),transfer=new DataTransfer();
        for(let index=0;index<count;index++){
          const gradient=context.createLinearGradient(0,0,1920,1280);
          gradient.addColorStop(0,['#31c5ca','#964cde','#dc755b'][index]);
          gradient.addColorStop(1,['#167dbb','#e9539c','#eab047'][index]);
          context.fillStyle=gradient;context.fillRect(0,0,1920,1280);
          context.fillStyle='#ffffff';context.font='bold 200px sans-serif';context.fillText(String(index+1),380,380);
          const blob=await new Promise(done=>canvas.toBlob(done,'image/jpeg',.95));
          transfer.items.add(new File([blob],`${stem}-${index}.jpg`,{type:'image/jpeg'}));
        }
        const input=document.querySelector('[data-file-input]');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
      },{count,stem});
      await page.locator(width < 821 ? (count === 1 ? '.photo-shot' : '.photo-tile.is-checked') : '.composer-attachment').nth(count-1).waitFor();
      await page.locator('[data-message-input]').fill(withCaption?caption:'');
      await page.evaluate(caption=>{
        window.__handoffFrames=[];window.__handoffRunning=true;let seen=false;
        const sample=()=>{
          const row=[...document.querySelectorAll('.message-area .message-row')].find(node=>node.dataset.messageBody?.startsWith(caption));
          const buttons=[...row?.querySelectorAll('.message-media-open')||[]];
          // During a swap the first img may still be loading behind a retained preview.
          // Measure every painted layer and reject even one oversized visible image.
          const visible=buttons.map(button=>[...button.querySelectorAll('img')].filter(image=>{
            if(!image.isConnected||!image.complete||!image.naturalWidth||image.hidden)return false;
            const r=image.getBoundingClientRect();if(r.width<1||r.height<1)return false;
            for(let node=image;node&&node!==document.body;node=node.parentElement){const style=getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden'||Number(style.opacity)<.02)return false;}
            const figure=image.closest('figure');const cover=figure&&getComputedStyle(figure,'::after');return !cover||Number(cover.opacity)<.98;
          }));
          const frames=visible.map(images=>images.length>0);
          const widths=visible.map(images=>Math.max(0,...images.map(image=>image.naturalWidth)));
          // A fully transparent entrance-animation frame paints no bubble.
          // Once the bubble paints, its first frame must already contain pixels.
          if(row&&Number(getComputedStyle(row).opacity)>.02)seen=true;
          if(seen)window.__handoffFrames.push({id:row?.dataset.messageId,frames,widths,sizes:buttons.map(button=>{const rect=button.getBoundingClientRect();return[rect.width,rect.height];}),opacity:row&&getComputedStyle(row).opacity,images:buttons.map(button=>[...button.querySelectorAll('img')].map(image=>({opacity:getComputedStyle(image).opacity,cover:getComputedStyle(image.closest('figure'),'::after').opacity,classes:image.closest('figure').className})))});
          if(window.__handoffRunning)requestAnimationFrame(sample);
        };requestAnimationFrame(sample);
      },caption);
      const confirmed=page.waitForResponse(response=>response.url().endsWith('/api/chats/1/attachments')&&response.request().method()==='POST'&&response.request().postData()?.includes(`name="position"\r\n\r\n${count-1}`));
      // A local POST can complete before the first non-transparent animation
      // frame. Keep the real upload pending until one frame is sampled. Do not
      // wait for a valid width or decoded image: the first bad frame must fail.
      let startUpload;
      const sampled = new Promise(resolve => { startUpload = resolve; });
      const holdUpload = async route => {
        if (route.request().method() === 'POST') await sampled;
        await route.continue().catch(() => {});
      };
      const uploadUrl = base + '/api/chats/1/attachments';
      await page.route(uploadUrl, holdUpload);
      try {
        await page.locator('.send-button').click();
        await page.waitForFunction(() => window.__handoffFrames.some(frame => frame.id?.startsWith('pending-')),
          null, {timeout: 8000});
      } catch (error) {
        confirmed.catch(() => {});
        throw new Error(`${name}, ${count} photos, caption=${withCaption}: no pending frame before upload. ${error.message}`);
      } finally {
        startUpload();
        await page.unroute(uploadUrl, holdUpload);
      }
      const response=await confirmed;assert.equal(response.status(),201);const message=(await response.json()).message;
      await page.locator(`.message-row[data-message-id="${message.id}"]`).waitFor();
      await page.waitForTimeout(450);
      const edited=await context.request.patch(base+`/api/messages/${message.id}`,{headers,data:{body:caption+' edited while previews load'}});
      assert.equal(edited.status(),200);
      await page.locator(`.message-row[data-message-id="${message.id}"] .message-body`).filter({hasText:'edited while previews load'}).waitFor();
      await page.waitForTimeout(450);
      const screenshotStem=`${name}-${count}-${withCaption?'caption':'no-caption'}`;
      const paintedFrames=[];
      for(let index=0;index<count;index++)paintedFrames.push(await assertVisiblePhoto(root,
        page.locator(`.message-row[data-message-id="${message.id}"] .attachment-preview-retained`).nth(index),
        resolve(output,`${screenshotStem}-${index}-painted.png`)));
      await page.screenshot({path:resolve(output,`${screenshotStem}-delayed.png`)});
      holdPreviews=false;while(previewWaiters.length)previewWaiters.shift()();
      // Follow-up display requests now run normally after their tiny thumbnails.
      await page.waitForTimeout(1000);
      const samples=await page.evaluate(()=>{window.__handoffRunning=false;return window.__handoffFrames;});
      const gaps=samples.filter(frame=>frame.frames.length!==count||!frame.frames.every(Boolean));
      const pending=samples.filter(frame=>frame.id?.startsWith('pending-'));
      report.scenarios.push({name,count,longName,withCaption,samples:samples.length,gaps:gaps.length,firstGap:gaps[0],paintedFrames,pendingFrames:pending.length,pendingPreviewMaxWidth:Math.max(...pending.flatMap(frame=>frame.widths))});
      assert.ok(samples.length>20,'Sample the real optimistic and confirmed rows');
      assert.equal(gaps.length,0,JSON.stringify(report.scenarios.at(-1)));
      assert.ok(pending.length, 'Expected a sampled pending bubble');
      for (const frame of pending) {
        assert.ok(frame.widths.length === count && frame.widths.every(width=>width>0&&width<=1280),
          `${name}, ${count} photos, caption=${withCaption}: pending preview widths ${JSON.stringify(frame.widths)} must be 1..1280px`);
      }
      assert.equal(await page.locator(`.message-row[data-message-id="${message.id}"] img.attachment-preview-retained`).count(),0);
    }
    if (width === 320) {
      // Go through the actual gallery, queue and upload route. Refuse the
      // second part exactly once, after a real acknowledgement of the first.
      const buffer = generateAuditPhoto(root,resolve(output,'retry.png'),260,320);
      const photo = n => ({name:'retry-'+n+'.png',mimeType:'image/png',buffer});
      const caption = 'Порядок и повторная отправка';
      const url = base + '/api/chats/1/attachments', sent = [];
      const rejectSecond = route => {
        const body = route.request().postDataBuffer().toString('latin1');
        const field = name => body.split(`name="${name}"\r\n\r\n`)[1]?.split('\r\n')[0];
        const position = Number(field('position'));
        sent.push({position, id:field('client_id'), album:field('message_client_id')});
        if (position === 1 && sent.length === 2) return route.fulfill({status:413,json:{error:'Лимит 100 МБ'}});
        return route.continue();
      };
      await page.route(url,rejectSecond);
      await page.locator('[data-file-input]').setInputFiles([photo(1),photo(2)]);
      const choose = page.waitForEvent('filechooser');
      await page.locator('[data-photo-action=add]').tap();
      await (await choose).setFiles([photo(3)]);
      const picked = page.locator('.photo-tile.is-checked');
      await picked.nth(2).waitFor();
      assert.equal(await page.locator('.photo-stage').isVisible(),false);
      const ids = cells => cells.evaluateAll(list=>list.map(node=>node.dataset.photoId));
      const [one,two,three] = await ids(picked);
      const [from,to] = await Promise.all([picked.first().boundingBox(),picked.last().boundingBox()]);
      const input = await context.newCDPSession(page);
      const touch = (type,cell) => input.send('Input.dispatchTouchEvent',{
        type,touchPoints:cell ? [{x:cell.x+16,y:cell.y+cell.height*.68,id:1}] : [],
      });
      await touch('touchStart',from);
      await page.locator('.photo-tile.is-dragging').waitFor({timeout:1800});
      await touch('touchMove',to);
      await touch('touchEnd');
      assert.deepEqual(await ids(picked),[two,three,one]);
      assert.equal(await page.locator('.photo-context').isVisible(),false);
      await touch('touchStart',from);
      await page.locator('[data-photo-action=spoiler]').waitFor({timeout:1800});
      await touch('touchEnd');
      await input.detach();
      await page.locator('[data-photo-action=spoiler]').tap();
      assert.equal(await picked.first().locator('.photo-veil').isVisible(),true);
      await page.locator('.photo-count').tap();
      assert.equal(await page.locator('.photo-rack').isVisible(),false);
      assert.deepEqual(await ids(page.locator('.photo-shot')),[two,three,one]);
      await page.locator('.photo-count').tap();
      await page.locator('[data-message-input]').fill(caption);
      await page.locator('.send-button').tap();
      const failed = page.locator('.message-row.is-failed').filter({hasText:caption});
      const status = failed.locator('.photo-unsent');
      await status.waitFor({timeout:6000});
      assert.equal(await status.getAttribute('aria-expanded'),'false');
      assert.match(await status.innerText(),/^Не отправлено\s*!$/);
      assert.equal(await failed.locator('.message-send-error:visible,.message-retry:visible,.message-discard:visible,[data-attachment-upload-state]:visible').count(),0);
      assert.equal(await page.locator('[data-composer-feedback]').isVisible(),false);
      await page.screenshot({path:resolve(output,'mobile-photo-failure.png')});
      await status.tap();
      assert.match(await failed.locator('.message-send-error').innerText(),/Фото №2.*100 МБ/);
      for (const action of ['.message-retry','.message-discard']) {
        const rect = await failed.locator(action).boundingBox();
        assert.ok(rect && rect.x >= 0 && rect.x+rect.width <= width && rect.height >= 44,action);
      }
      await failed.locator('.message-retry').tap();
      await page.waitForFunction(c => [...document.querySelectorAll('.message-row')].some(row =>
        Number(row.dataset.messageId)>0 && row.textContent.includes(c) && row.querySelector('.message-media-album')),caption);
      await page.unroute(url,rejectSecond);
      assert.equal(await page.locator('.message-row').filter({hasText:caption}).count(),1);
      assert.deepEqual(sent.map(item=>item.position),[0,1,1,2]);
      assert.ok(sent[1].id && sent[1].id === sent[2].id);
      assert.ok(sent[0].album && sent.every(item=>item.album===sent[0].album));
      const published=page.locator('.message-row').filter({hasText:caption});
      const cover=published.locator('.media-spoiler-cover');
      await cover.waitFor();
      assert.equal(await cover.count(),1);
      const first=published.locator('.message-media-open').first();
      assert.ok(await first.isDisabled());
      await cover.tap();
      assert.ok(await first.isEnabled());
      assert.equal(await published.locator('.photo-veil').count(),0);
      report.scenarios.push({name,holdToReorder:true,albumReview:true,partialUploadRetry:true,spoilerPreserved:true});

      // The uncropped, captionless single-photo layout has a separate
      // footer. Its status must work without opening the image viewer.
      const refuse = route => route.fulfill({status:415,json:{error:'Формат не поддерживается'}});
      await page.route(url,refuse);
      await page.locator('[data-file-input]').setInputFiles(photo(4));
      await page.locator('.photo-live.is-single').waitFor();
      await page.locator('.send-button').tap();
      const single = page.locator('.message-row.has-photo-failure');
      const singleStatus = single.getByRole('button',{name:'Не отправлено',exact:true});
      await singleStatus.waitFor({timeout:6000});
      assert.equal(await single.locator('.message-media-album,.message-send-error:visible,.message-receipt,.message-discard:visible').count(),0);
      await page.screenshot({path:resolve(output,'mobile-single-failure.png')});
      await singleStatus.press('Enter');
      assert.match(await single.locator('.message-send-error').innerText(),/Формат не поддерживается/);
      await page.keyboard.press('Escape');
      assert.equal(await singleStatus.getAttribute('aria-expanded'),'false');
      assert.ok(await singleStatus.evaluate(button => button === document.activeElement));
      await singleStatus.tap();
      await single.getByRole('button',{name:'Убрать',exact:true}).tap();
      await single.waitFor({state:'detached',timeout:5000});
      await page.unroute(url,refuse);
      assert.equal(await published.count(),1);
      report.scenarios.push({name,singlePhotoFailure:true,keyboardDismiss:true,manualDiscard:true});
    }
    await context.close();console.log('Passed',name);
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.error=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
