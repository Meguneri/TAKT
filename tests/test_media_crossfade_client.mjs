import { imageSources, mediaPreviews } from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const script=`${imageSources}
${mediaPreviews}
const recordUiMetric=()=>{};
const { attachmentPreviewImage, cachedMediaPreview } = window.TaktMediaPreviews({
  ...window.TaktImageSources, recordUiMetric,
});

const figure=document.querySelector('figure'),button=figure.querySelector('button');
window.previewNotifications=0;
const baseImage=attachmentPreviewImage({url:'/api/attachments/1',content_type:'image/png'},'display',()=>{window.previewNotifications++;figure.classList.remove('is-loading');});
baseImage.crossOrigin='anonymous';button.append(baseImage);
const firstDisplay=new MutationObserver(records=>{
  for(const record of records)for(const img of record.addedNodes){
    if(img.dataset?.previewQuality!=='display')continue;
    const fading=img.classList.contains('attachment-preview-upgrade');
    const visible=fading?baseImage:img;
    window.firstDisplay={fading,decoded:img.complete&&img.naturalWidth>0,
      visible:visible.isConnected&&visible.complete&&visible.naturalWidth>0&&getComputedStyle(visible).opacity==='1'};
    // Exercise the no-store failure even when Chromium would coalesce the
    // cache request with the decoded frame. The displayed image stays intact.
    if (innerWidth === 1280) {
      const copy = cachedMediaPreview(img.src);
      if (copy) {
        // Force a real failure on the otherwise lazy, detached cache entry.
        copy.src = img.src + '&cache-copy=1';
        copy.loading = 'eager';
      }
    }
    firstDisplay.disconnect();
    return;
  }
});
firstDisplay.observe(button,{childList:true});
window.sampledFrames=[];let seen=false;
const sample=()=>{const visible=[...button.querySelectorAll('img')].some(img=>img.complete&&img.naturalWidth&&getComputedStyle(img).opacity>.02);if(visible)seen=true;if(seen)window.sampledFrames.push(visible);requestAnimationFrame(sample);};requestAnimationFrame(sample);`;
for(const thumbFailed of [false,true]) test(`decoded display frame stays visible and completes loading with ${thumbFailed?'failed':'available'} thumbnail`, {timeout:process.env.TAKT_SLOW_CI === '1' ? 180000 : 45000},async()=>{
  let displayRequests=0;const svg='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#17bfc8"/></svg>';
  const server=createServer((req,res)=>{
    if(req.url==='/'){res.setHeader('content-type','text/html');res.end(`<style>figure{width:240px;height:150px}button{position:relative;width:100%;height:100%;padding:0;border:0;background:#33224c}img{position:absolute;inset:0;width:100%;height:100%}.is-loading img{opacity:0}.attachment-preview-upgrade{transition:opacity 220ms}</style><div class="message-row has-media"><figure class="message-media attachment-image is-loading"><button class="message-media-open"></button></figure></div>`);return;}
    const display=req.url.includes('preview=display');if(display)displayRequests++;
    const failed=display?displayRequests>1:thumbFailed;
    setTimeout(()=>{res.writeHead(failed?503:200,{'content-type':'image/svg+xml','cache-control':'no-store','access-control-allow-origin':'*'});res.end(failed?'temporarily unavailable':svg);},display?90:30);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));let browser;
  try{
    browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
    for(const width of [390,1280]){
      displayRequests=0;const page=await browser.newPage({viewport:{width,height:800}});
      await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.addScriptTag({content:script});
      await page.waitForTimeout(1200);
      await page.waitForFunction(()=>window.sampledFrames.length>20);
      if(width===1280) assert.ok(displayRequests>1,'The separate cache request must reach the rejecting server');
      const frames=await page.evaluate(()=>window.sampledFrames);
      const output=`output/ui-audit/crossfade-${Date.now()}-${width}`;mkdirSync(output,{recursive:true});
      await page.screenshot({path:output+'/frame.png'});writeFileSync(output+'/report.json',JSON.stringify({width,frames:frames.length,gaps:frames.filter(v=>!v).length,displayRequests}));
      assert.ok(frames.length>20);assert.equal(frames.filter(v=>!v).length,0,`Displayed photo vanished at ${width}px`);
      assert.deepEqual(await page.evaluate(()=>window.firstDisplay),{fading:!thumbFailed,decoded:true,visible:true},
        'A failed thumbnail needs an immediately visible preview, a ready thumbnail must stay visible under the crossfade');
      assert.deepEqual(await page.evaluate(()=>({loading:document.querySelector('figure').classList.contains('is-loading'),notifications:window.previewNotifications})),{loading:false,notifications:1});
      // The server rejects another display request. Recreate a virtualized
      // row and inspect the same JS turn, before an image load could finish.
      const remounted=await page.evaluate(()=>{
        figure.classList.add('is-loading');
        button.replaceChildren();
        const frame=attachmentPreviewImage({url:'/api/attachments/1',content_type:'image/png'},'display',()=>figure.classList.remove('is-loading'));
        button.append(frame);
        return {ready:frame.complete && frame.naturalWidth>0,quality:frame.dataset.previewQuality,opacity:getComputedStyle(frame).opacity};
      });
      assert.deepEqual(remounted,{ready:true,quality:'display',opacity:'1'});
      await page.close();
    }
  }finally{await browser?.close();await new Promise(done=>{server.close(done);server.closeAllConnections();});}
});
