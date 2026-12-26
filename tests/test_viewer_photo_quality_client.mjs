import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=read('templates/messenger.html');
const dialog=html.match(/<dialog class="media-viewer"[\s\S]*?<\/dialog>/)[0];
const sprite=html.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const scripts=['image-sources','video-playback','native-video-source','viewer-fullscreen','media-download',
  'media-viewer-gestures','media-viewer'].map(name=>read('static/js/'+name+'.js')).join('\n;\n');

test('a photo preview remains usable with a quality status until decode, failure, retry or navigation',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:760}});
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    let fail=false;
    await page.route('https://viewer.test/**',route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/') return route.fulfill({contentType:'text/html',
        body:`<!doctype html><style>${read('static/css/messenger.css')}</style>${sprite}<button id="open"></button>${dialog}`});
      if(fail && url.pathname==='/full') return route.abort();
      const size=url.pathname==='/preview'?120:url.pathname==='/thumb'?32:3000;
      return route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#657894"/></svg>`});
    });
    await page.goto('https://viewer.test/');
    await page.addScriptTag({content:scripts});
    await page.evaluate(()=>{
      const trigger=document.querySelector('#open');
      const items=[{trigger,kind:'image',url:'/full',previewUrl:'/preview'},{kind:'image',url:'/second'}];
      const decode=Image.prototype.decode;
      Image.prototype.decode=async function(){
        await decode.call(this);
        if(new URL(this.src).pathname==='/preview') return;
        window.decodedImage=this;
        await new Promise(resolve=>{window.finishDecode=resolve;});
      };
      window.viewer=TaktMediaViewer({
        mediaViewer:document.querySelector('dialog'),mediaViewerFavorite:document.createElement('button'),
        motionPreference:{matches:true},mobileLayoutPreference:matchMedia('(max-width:820px)'),
        tr:text=>text,playMotion(){},motionValue:()=>0,easingValue:()=> 'linear',
        syncCosmosAnimation(){},stopInlinePlayback(){},openAppDialog:d=>d.showModal(),
        mediaItemsInConversation:()=>items,takeMediaPreview:url=>url==='/preview'?window.preparedPreview:window.preparedThumb,
        attachmentPreviewUrl:()=>'/thumb',
        loadImageSource:(img,url,options)=>TaktImageSources.loadImageSource(img,url,{...options,retries:0}),
      });
      window.openPhoto=(url='/full')=>{items[0].url=url;window.finishDecode=null;viewer.openMediaViewer(trigger);};
      openPhoto();
      window.firstPaintStatus=getComputedStyle(document.querySelector('.media-viewer-loading')).display;
    });
    const stage=page.locator('[data-media-viewer-stage]');
    const status=stage.locator('[role=status].media-viewer-loading');
    const retry=stage.locator('[data-viewer-photo-retry]');
    const waitImage=size=>page.waitForFunction(n=>document.querySelector('[data-media-viewer-image]').naturalWidth===n,size);
    await waitImage(120);
    await page.waitForFunction(()=>window.finishDecode);
    assert.equal(await stage.getAttribute('aria-busy'),'true');
    assert.equal(await page.evaluate(()=>window.firstPaintStatus),'none','a fast image must not flash a status');
    await status.waitFor({state:'visible'});
    assert.match(await status.innerText(),/полном качестве/);
    const box=await status.boundingBox(),area=await stage.boundingBox();
    assert.ok(box.y>area.y+area.height/2 && box.x>=area.x && box.x+box.width<=area.x+area.width+1);
    const image=page.locator('[data-media-viewer-image]');
    await image.focus();
    const waitZoom=value=>page.waitForFunction(expected=>
      document.querySelector('[data-media-viewer-image]').getAttribute('aria-pressed')===expected,value);
    await image.press('Enter');
    await waitZoom('true');
    await page.evaluate(()=>finishDecode());
    await waitImage(3000);
    assert.ok(await image.evaluate(el=>el===window.decodedImage && document.activeElement===el),
      'the full decoded frame replaces the preview without reloading or losing keyboard focus');
    assert.equal(await image.getAttribute('aria-pressed'),'true');
    assert.equal(await image.evaluate(el=>el.style.getPropertyValue('--viewer-scale')),'2');
    await image.press('Enter');
    await waitZoom('false');
    await status.waitFor({state:'hidden'});
    assert.equal(await stage.getAttribute('aria-busy'),'false');
    const warm=await page.evaluate(async()=>{
      viewer.closeMediaViewer();
      window.preparedPreview=new Image();
      preparedPreview.src='/preview';
      await new Promise(done=>{preparedPreview.onload=done;});
      openPhoto();
      return document.querySelector('[data-media-viewer-image]')===preparedPreview;
    });
    assert.ok(warm,'use the decoded preview synchronously on return');
    await page.waitForFunction(()=>window.finishDecode);
    await page.evaluate(()=>{window.preparedPreview=null;finishDecode();});
    await waitImage(3000);
    await page.waitForTimeout(400);
    assert.ok(await status.isHidden(),'a completed upgrade cannot light a stale timer');
    const cold=await page.evaluate(async()=>{
      viewer.closeMediaViewer();
      window.preparedThumb=new Image();
      preparedThumb.src='/thumb';
      await new Promise(done=>{preparedThumb.onload=done;});
      openPhoto();
      return document.querySelector('[data-media-viewer-image]')===preparedThumb;
    });
    assert.ok(cold,'keep a cached thumbnail visible when a clear frame is missing');
    await waitImage(120);
    await page.evaluate(()=>{window.preparedThumb=null;viewer.closeMediaViewer();});
    fail=true;
    await page.evaluate(()=>{viewer.closeMediaViewer();openPhoto('/full?uncached');});
    await waitImage(120);
    await retry.waitFor({state:'visible'});
    assert.ok(await status.isHidden());
    assert.equal(await stage.getAttribute('aria-busy'),'false');
    fail=false;
    await retry.click();
    await page.waitForFunction(()=>window.finishDecode);
    assert.ok(await status.isVisible());
    await page.evaluate(()=>finishDecode());
    await waitImage(3000);
    await status.waitFor({state:'hidden'});
    assert.ok(await retry.isHidden());
    await page.evaluate(()=>{viewer.closeMediaViewer();openPhoto('/full?next');});
    await waitImage(120);
    await page.waitForFunction(()=>window.finishDecode);
    await page.evaluate(()=>{viewer.navigateMediaViewer(1);finishDecode();});
    await waitImage(3000);
    assert.equal(await stage.locator('img').getAttribute('src'),'/second');
    assert.ok(await status.isHidden() && await retry.isHidden());
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
