import {setAuditAppearance} from './audit-appearance.mjs';
// Isolated real-app coverage for excerpts, formatting and explicit drop quality.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync,readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
const root=process.cwd(),output=resolve(root,'output/ui-audit',`composer-design-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>done(port));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w'),server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try{
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const[name,width,height]of [['desktop',1440,1000],['phone',390,844]]){
    const context=await browser.newContext({viewport:{width,height},isMobile:width<821,hasTouch:width<821,reducedMotion:'no-preference',serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json(),headers={'X-CSRF-Token':auth.csrf_token};
    await setAuditAppearance(context,base,auth.csrf_token,{theme:'cosmos',message_color:'rose'});
    const text='Начало. **Нужный** отрывок ✨. Конец.';
    const source=(await(await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:text}})).json()).message;
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();const input=page.locator('[data-message-input][data-rich-editor]');await page.locator(`.message-row[data-message-id="${source.id}"]`).waitFor();
    assert.deepEqual(await input.evaluate(node=>({tag:node.tagName,rich:node.isRich,editable:node.isContentEditable})),{tag:'DIV',rich:true,editable:true});
    await input.fill('До Форматирование После');await input.focus();
    // Begin a real touch gesture after replacing the draft. Late selection events
    // from the previous draft are intentionally ignored by the editor.
    if(name==='phone') await input.tap();
    const composerBefore=await page.locator('.composer').boundingBox();
    assert.equal(await page.locator('.text-formatting-toggle').count(),0);
    await input.evaluate(node=>{node.setSelectionRange(3,17);node.dispatchEvent(new Event('select',{bubbles:true}));});
    if(name==='desktop')await input.dispatchEvent('contextmenu',{clientX:width-260,clientY:height-100});
    if(name==='desktop'){
      await page.locator('[data-formatting-submenu]').hover();
      await page.locator('[data-text-format="bold"]').waitFor({state:'visible'});
      assert.equal(await page.locator('.text-format-context-primary').isVisible(),true,'Hover opens a side submenu without replacing the main actions');
    }else await page.locator('[data-formatting-submenu]').click();
    await page.screenshot({path:resolve(output,`${name}-selection-menu.png`)});
    const composerAfter=await page.locator('.composer').boundingBox();assert.ok(Math.abs(composerBefore.height-composerAfter.height)<1&&Math.abs(composerBefore.y-composerAfter.y)<1,'Selection menu must not move the composer');
    await page.locator('[data-text-format="bold"]').click();assert.equal(await input.evaluate(node=>node.value),'До **Форматирование** После');
    assert.equal(await input.locator('strong').innerText(),'Форматирование');
    assert.equal(await input.innerText(),'До Форматирование После','Formatting displays the final text without wire delimiters');
    await page.screenshot({path:resolve(output,`${name}-rich-formatting.png`)});
    const sentFormat=page.waitForResponse(response=>response.url().endsWith('/api/chats/1/messages')&&response.request().method()==='POST');await page.locator('.send-button').click();
    const formatted=(await(await sentFormat).json()).message;await page.locator(`.message-row[data-message-id="${formatted.id}"] .message-body strong`).waitFor();
    await page.waitForFunction(()=>document.querySelector('.view-card[data-chat-id="1"] .chat-card-preview-copy strong')?.textContent==='Форматирование');
    assert.equal(await page.locator('.view-card[data-chat-id="1"] .chat-card-preview-copy strong').textContent(),'Форматирование');
    await input.evaluate(node=>node.blur());
    const selectedSource=page.locator(`.message-row[data-message-id="${source.id}"] .message-body`);
    await selectedSource.scrollIntoViewIfNeeded();
    await selectedSource.evaluate(node=>{
      // A real text-selection gesture leaves the composer. Do this together
      // with the synthetic range: a delayed post-send focus can run between
      // separate Playwright calls and leave ProseMirror owning that range.
      document.activeElement?.blur?.();
      const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT),nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
      const all=node.textContent,start=all.indexOf('Нужный'),end=start+'Нужный отрывок ✨'.length,range=document.createRange();let offset=0;
      for(const text of nodes){const next=offset+text.length;if(start>=offset&&start<next)range.setStart(text,start-offset);if(end>offset&&end<=next)range.setEnd(text,end-offset);offset=next;}
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:200}));
    });
    if(name==='phone'){
      await page.waitForFunction(()=>document.querySelector('.message-row.is-text-selected'));
      assert.equal(await page.locator(`.message-row[data-message-id="${source.id}"] .message-body`).evaluate(node=>getComputedStyle(node).userSelect),'text');
      assert.equal(await page.evaluate(()=>TaktMessageSelection.nativeSelectionAvailable()),true);
      assert.equal(await input.evaluate(node=>document.activeElement===node),false,'Selecting a message leaves the composer keyboard focus');
      // Mobile browser keeps native text handles, then uses the existing more
      // action. Android adds Reply directly to that same native selection bar.
      const more=page.locator(`.message-row[data-message-id="${source.id}"] .message-menu-trigger`),bounds=await more.boundingBox();
      assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width,'The selected outgoing message action must stay inside the phone viewport');
      await more.tap();
    }
    await page.locator('[data-action="menu-reply"]').click();
    assert.equal(await page.locator('[data-quote-dialog]').count(),0);
    assert.equal(await input.evaluate(node=>node.value),'');assert.equal(await page.locator('.send-button').isEnabled(),true);
    const sentQuote=page.waitForResponse(response=>response.url().endsWith('/api/chats/1/messages')&&response.request().method()==='POST');await page.locator('.send-button').click();
    const quoted=(await(await sentQuote).json()).message;assert.equal(quoted.body,'');assert.equal(quoted.reply.quote,'Нужный отрывок ✨');
    const quoteRow=page.locator(`.message-row[data-message-id="${quoted.id}"]`);await quoteRow.waitFor();assert.equal(await quoteRow.locator('.message-quote-text').innerText(),'Нужный отрывок ✨');assert.equal(await quoteRow.locator('.message-body').count(),0);
    await page.screenshot({path:resolve(output,`${name}-quotes.png`)});
    // Android's system selection actions use the same rich range, and must
    // reject a captured range after the draft changes or selection collapses.
    await input.fill('native guard');await input.focus();
    const nativeGuard=await input.evaluate(node=>{
      node.setSelectionRange(0,6);const available=window.TaktTextFormatting.nativeSelectionAvailable();
      node.value='changed draft';node.dispatchEvent(new Event('input',{bubbles:true}));
      const staleRejected=!window.TaktTextFormatting.applyNativeSelection('italic');
      node.value='native guard';node.setSelectionRange(0,6);window.TaktTextFormatting.nativeSelectionAvailable();
      const applied=window.TaktTextFormatting.applyNativeSelection('italic');
      node.setSelectionRange(0,0);const collapsedRejected=!window.TaktTextFormatting.nativeSelectionAvailable();
      return{available,staleRejected,applied,collapsedRejected,wire:node.value,visible:node.innerText};
    });
    assert.deepEqual(nativeGuard,{available:true,staleRejected:true,applied:true,collapsedRejected:true,wire:'*native* guard',visible:'native guard'});
    await input.fill('');
    report.scenarios.push({name,richFormatting:true,selectedRangeOnly:true,nativeSelectionGuard:true,quoteOnly:true});
    const sticker=(await(await context.request.post(base+'/api/chats/1/media',{headers,data:{provider:'takt',kind:'sticker',provider_id:'hots-murky'}})).json()).message;
    await page.locator(`.message-row[data-message-id="${sticker.id}"]`).waitFor();
    const dragBlocked=await page.evaluate(id=>{const node=document.querySelector(`.message-row[data-message-id="${id}"] .provider-media img`);const event=new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()});node.dispatchEvent(event);return event.defaultPrevented;},sticker.id);assert.equal(dragBlocked,true);
    const emoji=(await(await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:':hots_murky_angry:'}})).json()).message;
    const emojiReply=(await(await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:'',reply_to_id:emoji.id}})).json()).message;
    await page.locator(`.message-row[data-message-id="${emojiReply.id}"] .message-quote-text .hots-emoji`).waitFor();
    if(name==='phone'){
      const spoiler=(await(await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:'||Скрытый текст||'}})).json()).message;
      const button=page.locator(`.message-row[data-message-id="${spoiler.id}"] .text-format-spoiler`);await button.waitFor();
      await page.evaluate(id=>document.querySelector(`.message-row[data-message-id="${id}"] .text-format-spoiler`).scrollIntoView({block:'nearest',behavior:'instant'}),spoiler.id);
      // Realtime may replace a message between locator resolution and an
      // evaluate call. Resolve and dispatch in one browser task so a detached
      // fixture node cannot bypass the application's delegated handlers.
      const swipe = await page.evaluate(id=>{const node=document.querySelector(`.message-row[data-message-id="${id}"] .text-format-spoiler`),r=node.getBoundingClientRect(),x=r.x+r.width*.75,y=r.y+r.height/2,events=[];for(const[type,dx]of [['pointerdown',0],['pointermove',-80],['pointerup',-80]]){node.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,isPrimary:true,button:0,pointerId:17,pointerType:'touch',clientX:x+dx,clientY:y}));events.push({type,connected:node.isConnected,replyHidden:document.querySelector('[data-replying]').hidden,chatOpen:document.querySelector('.messenger-app').classList.contains('chat-open')});}node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));return{x,y,events};},spoiler.id);
      assert.equal(await button.getAttribute('aria-expanded'),'false','A reply swipe does not reveal a text spoiler');
      await page.locator('[data-replying]').waitFor({state:'visible',timeout:5000}).catch(error=>{throw new Error(JSON.stringify(swipe),{cause:error});});
      await page.locator('[data-action="cancel-reply"]').click();
    }
    for(const compressed of [true,false]){
      const filename=`drop-${name}-${compressed}.jpg`;
      const originalSize=await page.evaluate(async filename=>{
        const canvas=document.createElement('canvas');canvas.width=1800;canvas.height=1400;const ctx=canvas.getContext('2d'),pixels=ctx.createImageData(canvas.width,canvas.height);let seed=1;
        for(let i=0;i<pixels.data.length;i+=4){seed=(seed*1664525+1013904223)>>>0;pixels.data[i]=seed&255;pixels.data[i+1]=(seed>>>8)&255;pixels.data[i+2]=(seed>>>16)&255;pixels.data[i+3]=255;}ctx.putImageData(pixels,0,0);
        const blob=await new Promise(done=>canvas.toBlob(done,'image/jpeg',1));window.__dropAuditFile=new File([blob],filename,{type:'image/jpeg'});const transfer=new DataTransfer();transfer.items.add(window.__dropAuditFile);document.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:innerWidth/2,clientY:innerHeight/2}));return blob.size;
      },filename);assert.ok(originalSize>1024*1024);
      const zone=page.locator('[data-attachment-drop-zone]');await zone.waitFor({state:'visible'});
      const geometry=await zone.evaluate(node=>{const area=document.querySelector('.message-area').getBoundingClientRect(),r=node.getBoundingClientRect(),choices=[...node.children].map(choice=>{const b=choice.getBoundingClientRect();return{x:b.x,y:b.y,width:b.width,height:b.height};});return{inside:r.top>=area.top&&r.bottom<=area.bottom&&r.left>=area.left&&r.right<=area.right,choices};});
      assert.equal(geometry.inside,true,JSON.stringify(geometry));assert.ok(Math.abs(geometry.choices[0].width-geometry.choices[1].width)<1&&Math.abs(geometry.choices[0].height-geometry.choices[1].height)<1);
      await page.screenshot({path:resolve(output,`${name}-drop-zones.png`)});
      const choice=zone.locator(`[data-drop-compress="${compressed}"]`),bounds=await choice.boundingBox();
      await page.evaluate(({x,y})=>{const transfer=new DataTransfer();transfer.items.add(window.__dropAuditFile);for(const type of ['dragover','drop'])document.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:x,clientY:y}));},{x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2});
      await page.locator('.photo-shot, .composer-attachment').first().waitFor();
      // Sample painted frames across optimistic row replacement and the server
      // acknowledgement, rather than merely inspecting transition declarations.
      await page.evaluate(filename=>{const stem=filename.replace(/\.[^.]+$/,'');window.__mediaFrames=[];window.__sampleMedia=true;let seen=false;const sample=()=>{const button=[...document.querySelectorAll('.message-area .message-media-open')].find(node=>node.dataset.mediaTitle?.startsWith(stem));if(button){const visible=[...button.querySelectorAll('img')].some(image=>image.complete&&image.naturalWidth&&parseFloat(getComputedStyle(image).opacity)>.01);if(visible)seen=true;if(seen)window.__mediaFrames.push(visible);}else if(seen)window.__mediaFrames.push(false);if(window.__sampleMedia)requestAnimationFrame(sample);};requestAnimationFrame(sample);},filename);
      const sentPhoto=page.waitForResponse(response=>response.url().endsWith('/api/chats/1/attachments')&&response.request().method()==='POST');await page.locator('.send-button').click();const response=await sentPhoto;assert.equal(response.status(),201);
      const photo=(await response.json()).message;await page.locator(`.message-row[data-message-id="${photo.id}"] img:not(.attachment-preview-retained)`).waitFor();await page.waitForTimeout(750);
      const frames=await page.evaluate(()=>{window.__sampleMedia=false;return window.__mediaFrames;});assert.ok(frames.length>5);assert.equal(frames.every(Boolean),true,'The sent preview must stay painted across acknowledgement');
      if(compressed)assert.ok(photo.attachment.size<originalSize*.85,JSON.stringify({compressed:photo.attachment.size,originalSize}));else assert.equal(photo.attachment.size,originalSize);
      report.scenarios.push({name,compressed,originalSize,uploadedSize:photo.attachment.size,continuousFrames:frames.length,passed:true});
    }
    await page.locator('[data-action="shared-materials"]').evaluate(node=>node.click());
    const shared=page.locator('[data-shared-dialog]');await shared.waitFor({state:'visible'});
    await shared.locator('.shared-preview').first().waitFor();
    const tiles=await shared.locator('.shared-media-card').evaluateAll(cards=>cards.map(card=>{
      const image=card.querySelector('.shared-preview').getBoundingClientRect(),style=getComputedStyle(card);
      return {padding:parseFloat(style.padding),square:Math.abs(image.width-image.height)<1,icons:!!card.querySelector('.shared-media-kind'),sourceOverlay:!!card.querySelector('.shared-source.is-overlay')};
    }));
    assert.ok(tiles.length>=2&&tiles.every(tile=>tile.padding===0&&tile.square&&tile.icons&&tile.sourceOverlay),JSON.stringify(tiles));
    await page.screenshot({path:resolve(output,`${name}-shared-tiles.png`)});
    await shared.evaluate(node=>node.close());
    await input.fill('Черновик после Escape');await input.focus();await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('.view-card.is-active'));
    // Reopen from the list: exiting must save the rich draft and one Escape
    // from the focused editor must suffice; no intermediate click is needed.
    await page.locator('.view-card[data-chat-id="1"]').click();
    assert.equal(await input.evaluate(node=>node.value),'Черновик после Escape');
    await context.close();console.log('Passed',name);
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.error=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
