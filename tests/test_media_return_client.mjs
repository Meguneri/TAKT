import {imageSources, mediaPreviews} from './helpers/image-context.mjs';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const cache=readFileSync(new URL('../static/js/conversation-cache.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const script=`${imageSources}
${mediaPreviews}
${cache}
const area=document.querySelector('main'), noop=()=>{};
const previews=TaktMediaPreviews({...TaktImageSources,messageArea:area,recordUiMetric:noop,motionPreference:{matches:false}});
const views=TaktConversationCache({
  messageArea:area,getRenderedChatId:()=>1,setRenderedChatId:noop,followsEnd:()=>true,setFollowsEnd:noop,
  releaseObservedMedia:previews.releaseObservedMedia,captureConversationViewport:noop,captureInlineMessageDraft:noop,
  scheduleConversationViewportCapture:noop,syncConversationJumpBottom:noop
});
window.mount=(id,video)=>{
  const row=document.createElement('div');
  row.className='message-row has-media';
  row.innerHTML='<figure class="message-media is-loading attachment-'+(video?'video':'image')+'"><button class="message-media-open"></button></figure>';
  const figure=row.firstChild;
  const img=previews.attachmentPreviewImage({url:'/api/attachments/'+id,content_type:video?'video/mp4':'image/png'},'display',
    ()=>figure.classList.remove('is-loading'),partial=>figure.classList.add(partial?'is-preview-retry':'is-unavailable'));
  figure.firstChild.append(img);area.replaceChildren(row);
};
window.leave=()=>views.cacheConversationView(1);
window.reopen=()=>views.restoreConversationView(1)();
window.clearReady=()=>{
  const frame=area.querySelector('figure:not(.is-loading) img[data-preview-quality=display]:not(.attachment-preview-upgrade)');
  return frame?.naturalWidth===720 && getComputedStyle(frame).opacity==='1';
};`;

test('returning to a cached chat restarts interrupted photo and video previews, even with a stalled thumb',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  t.after(()=>browser.close());
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:800}});
    const pending=[], requests=[];
    let hold=true;
    // Playwright interception disables the HTTP cache. Use the same response
    // headers as the attachment route so the request counts reflect the app.
    const server=createServer((req,res)=>{
      const u=new URL(req.url,'http://localhost');
      if(u.pathname==='/'){
        res.setHeader('content-type','text/html');
        res.end('<!doctype html><style>'+css+'</style><main style="height:600px;width:100%;overflow:auto"></main>');
        return;
      }
      if(!u.pathname.startsWith('/api/attachments/')){
        res.writeHead(404).end();
        return;
      }
      const thumb=u.searchParams.get('preview')==='thumb', size=thumb?160:720;
      requests.push(u.pathname+'-'+size);
      const send=()=>{
        res.writeHead(200,{'content-type':'image/svg+xml','cache-control':'private, max-age=86400'});
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="'+size+'" height="160"><rect width="100%" height="100%" fill="teal"/></svg>');
      };
      if((hold && !thumb)|| (thumb && u.pathname.endsWith('/3')))pending.push(send);
      else send();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.addScriptTag({content:script});
    for(const id of [1,2]){
      hold=true;
      const started=page.waitForRequest(r=>r.url().endsWith('/'+id+'?preview=display'));
      await page.evaluate(id=>mount(id,id===2),id);
      await started;
      await page.waitForFunction(()=>document.querySelector('figure:not(.is-loading) img')?.naturalWidth===160);
      assert.equal(await page.locator('figure img').first().evaluate(img=>getComputedStyle(img).filter),'none');
      await page.evaluate(()=>leave());
      hold=false;
      for(const send of pending.splice(0))send();
      await page.evaluate(()=>reopen());
      await page.waitForFunction(()=>clearReady(),null,{timeout:4500});
      const previous=requests.length;
      await page.evaluate(()=>leave());
      await page.evaluate(()=>reopen());
      assert.equal(await page.evaluate(()=>clearReady()),true,`ready preview ${id} at ${width}px must stay visible`);
      assert.equal(requests.length,previous);
    }
    await page.evaluate(()=>mount(3,true));
    await page.waitForFunction(()=>clearReady(),null,{timeout:4500});
    for(const send of pending.splice(0))send();
    assert.equal(await page.evaluate(()=>clearReady()),true);
    // A far-off tile should not take a clear-frame slot from visible media.
    await page.evaluate(()=>{
      mount(4,false);
      document.querySelector('.message-row').style.marginTop='4000px';
    });
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.ok(!requests.includes('/api/attachments/4-720'));
    await page.evaluate(()=>document.querySelector('main').scrollTop=4000);
    await page.waitForFunction(()=>clearReady(),null,{timeout:4500});
    assert.equal(requests.filter(path=>path==='/api/attachments/4-720').length,1);
    await page.close();
  }
});
