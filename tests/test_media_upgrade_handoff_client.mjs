import { imageSources, mediaPreviews } from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const messageMedia = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');
const implementation=`${imageSources}
${mediaPreviews}
const recordUiMetric=()=>{};
const messageAuthorKey=message=>String(message.sender_id);
const { attachmentPreviewImage, mediaFullObserver } = window.TaktMediaPreviews({
  ...window.TaktImageSources, recordUiMetric,
});

${messageMedia}
const { retainMessageMedia } = window.TaktMessageMedia({ messageAuthorKey, mediaFullObserver });
window.runTransfer=(stage)=>{
  const createRow=()=>{
    const row=document.createElement('article');row.className='message-row has-media';
    Object.assign(row.dataset,{messageId:'1',outboxClientId:'photo',messageAuthorKey:'1'});
    row.innerHTML='<figure class="message-media attachment-image is-loading"><button class="message-media-open" data-media-kind="image" data-media-url="/api/attachments/1" data-media-title="photo.png"></button></figure>';
    return row;
  };
  const old=createRow();document.querySelector('main').append(old);
  const oldButton=old.querySelector('button'),oldFigure=old.querySelector('figure');
  const original=attachmentPreviewImage({url:'/api/attachments/1',content_type:'image/png'},'display',()=>oldFigure.classList.remove('is-loading'));
  oldButton.append(original);
  window.transferState={stage,transferred:false};
  // Catch both asynchronous owners: the queued animation frame and the
  // 220 ms promotion timer. A real row update may occur at either point.
  const observer=new MutationObserver(()=>{
    const upgrade=oldButton.querySelector('.attachment-preview-upgrade');
    if(!upgrade || (stage==='fading' && upgrade.style.opacity!=='1'))return;
    observer.disconnect();
    const next=createRow(),nextButton=next.querySelector('button');
    const waiting=document.createElement('img');waiting.dataset.previewQuality='display';
    // The server replacement is deliberately unavailable during the handoff.
    // Its only painted image must be the fully decoded frame just transferred.
    nextButton.append(waiting);
    retainMessageMedia(old,next,{id:1,client_id:'photo',sender_id:1});old.replaceWith(next);
    window.transferState.transferred=true;
    window.transferState.wasExactNode=nextButton.querySelector('.attachment-preview-retained')===upgrade;
    window.retainedAtTransfer=upgrade;
  });
  observer.observe(oldButton,{childList:true,subtree:true,attributes:true,attributeFilter:['style']});
};`;

for(const stage of ['queued','fading'])for(const width of [390,1280]){
  test(`row update keeps the painted display frame during ${stage} upgrade at ${width}px`,{timeout:20000},async()=>{
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#17bfc8"/></svg>';
    const server=createServer((req,res)=>{
      if(req.url==='/'){
        res.setHeader('content-type','text/html');
        res.end(`<style>${css}\nbody{margin:0;background:#090715}main{padding:20px}.message-row{display:block!important;opacity:1!important;transform:none!important}.message-media{width:320px!important;height:200px!important;max-width:none!important;margin:0!important}.message-media-open{display:block!important;width:320px!important;height:200px!important;padding:0!important;border:0!important;aspect-ratio:auto!important}</style><main></main>`);
        return;
      }
      setTimeout(()=>{res.writeHead(200,{'content-type':'image/svg+xml','cache-control':'no-store'});res.end(svg);},req.url.includes('preview=display')?80:10);
    });
    await new Promise(done=>server.listen(0,'127.0.0.1',done));let browser;
    const output=`output/ui-audit/upgrade-handoff-${Date.now()}-${stage}-${width}`;
    mkdirSync(output,{recursive:true});
    try{
      browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
      const page=await browser.newPage({viewport:{width,height:800}});
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.addScriptTag({content:implementation});await page.evaluate(stage=>window.runTransfer(stage),stage);
      await page.waitForFunction(()=>window.transferState.transferred);
      await page.waitForTimeout(500);
      const state=await page.evaluate(()=>({...window.transferState,stillConnected:window.retainedAtTransfer.isConnected}));
      const rect=await page.locator('.message-media-open').boundingBox();
      // Decode a screenshot of the rendered page, rather than drawing the
      // source <img> to canvas: an unpainted/covered node must fail this check.
      const screenshot=await page.screenshot({path:output+'/frame.png'});
      const pixel=await page.evaluate(async({png,x,y})=>{
        const image=new Image();image.src=png;await image.decode();
        const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
        const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return [...ctx.getImageData(x,y,1,1).data];
      },{png:`data:image/png;base64,${screenshot.toString('base64')}`,x:Math.floor(rect.x+rect.width/2),y:Math.floor(rect.y+rect.height/2)});
      writeFileSync(output+'/report.json',JSON.stringify({width,...state,pixel},null,2));
      assert.equal(state.wasExactNode,true,'The regression must exercise transfer of the decoded upgrade node');
      assert.deepEqual(pixel,[23,191,200,255],`The photo vanished after a row update; rendered screenshot is in ${output}`);
      assert.equal(state.stillConnected,true,'An obsolete animation must not remove the frame now owned by a newer row');
      // A server update can turn a lone upload into a photo album, then
      // add a video. The retained frame must follow the new tile's crop.
      const crops=await page.evaluate(()=>{
        const frame=window.retainedAtTransfer,figure=frame.closest('figure');
        const fit=()=>getComputedStyle(frame).objectFit;
        const single=fit(), album=document.createElement('div');
        album.className='message-media-album';
        figure.before(album);album.append(figure);
        const photos=fit();
        album.classList.add('has-video');
        return [single,photos,fit()];
      });
      assert.deepEqual(crops,['contain','cover','contain']);
    }finally{await browser?.close();await new Promise(done=>server.close(done));}
  });
}
