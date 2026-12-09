import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { imageSources, mediaPreviews } from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source = messengerAssemblySource;
const uploadSource = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const uploadSection = (a, b) => uploadSource.slice(uploadSource.indexOf(a), uploadSource.indexOf(b, uploadSource.indexOf(a)));
const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const messageMedia = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');
const outboxMessagesSource = readFileSync(new URL('../static/js/outbox-messages.js', import.meta.url), 'utf8');
const section = (first, last, code = source) => code.slice(code.indexOf(first), code.indexOf(last, code.indexOf(first)));
const script = `
const activeChatId=7, serverState={current_user:{id:1,display_name:'You'}}, getState=()=>serverState, tr=value=>value;
const recordUiMetric=()=>{};
const waitForClientOperation=(promise,timeout)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Timed out')),timeout))]);
${imageSources}
${mediaPreviews}
const { attachmentPreviewImage, outboxPreviewUrl, prepareOutboxPreviewFrames } = window.TaktMediaPreviews({
  ...window.TaktImageSources, recordUiMetric, waitForClientOperation, isCurrentOutboxItem: () => true,
});
const { previewableAttachmentKind } = window.TaktImageSources;
${section('  const outboxMessage =', '  const removeOutboxVisual =', outboxMessagesSource)}
${uploadSection('  const encodeUploadPreviews =', '  const readUploadMediaDimensions =')}
window.createPendingPhoto = async () => {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=1280;
  const context=canvas.getContext('2d');
  const pixels=context.createImageData(1280,1280);
  let seed=0x5eeda11;
  for(let index=0;index<pixels.data.length;index+=4){
    seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
    pixels.data[index]=seed&255;pixels.data[index+1]=(seed>>>8)&255;
    pixels.data[index+2]=(seed>>>16)&255;pixels.data[index+3]=255;
  }
  context.putImageData(pixels,0,0);
  // Observe the real encoder result without changing its bytes or return
  // value. Fine detail can exceed the display budget while its thumb fits.
  const originalToBlob=HTMLCanvasElement.prototype.toBlob;let displayBytes=0;
  HTMLCanvasElement.prototype.toBlob=function(callback,type,...args){
    const width=this.width;
    return originalToBlob.call(this,blob=>{if(type==='image/webp'&&width===1280)displayBytes=blob?.size||0;callback(blob);},type,...args);
  };
  let previews;
  try { previews=await encodeUploadPreviews(canvas,1280,1280); }
  finally { HTMLCanvasElement.prototype.toBlob=originalToBlob; }
  window.encoding={displayBytes,hasPreview:previews.preview instanceof Blob,thumbnailBytes:previews.thumbnail?.size||0};
  const file=new File([await new Promise(done=>canvas.toBlob(done,'image/png'))],'photo.png',{type:'image/png'});
  // Use the encoder's actual output, including the deliberately absent display
  // preview. Do not manufacture this branch by deleting a prepared frame.
  const item={clientId:'fallback-photo',userId:1,chatId:7,type:'attachment',kind:'image',status:'queued',
    file,fileName:file.name,fileType:file.type,fileSize:file.size,width:1280,height:1280,...previews};
  const originalDecode=HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode=function(){return originalDecode.call(this).then(()=>new Promise(done=>setTimeout(done,400)));};
  await prepareOutboxPreviewFrames(item);
  const attachment=outboxMessage(item).attachment;
  const figure=document.createElement('figure');figure.className='message-media attachment-image is-loading';
  const button=document.createElement('button');button.className='message-media-open';
  const image=attachmentPreviewImage(attachment,'display',()=>figure.classList.remove('is-loading'));
  button.append(image);figure.append(button);document.querySelector('main').append(figure);
  window.firstFrame={decoded:image.complete&&image.naturalWidth>0,loading:figure.classList.contains('is-loading')};
  window.visibleFrames=[];
  const start=performance.now();
  const sample=()=>{
    window.visibleFrames.push(image.complete&&image.naturalWidth>0&&!figure.classList.contains('is-loading')&&Number(getComputedStyle(image).opacity)>.99);
    if(performance.now()-start<250)requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
};`;

for (const width of [390, 1280]) test(`a detailed photo exceeding the display-preview budget is visible in its first pending frame at ${width}px`, {timeout:45000}, async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  try {
    const page = await browser.newPage({viewport:{width,height:800}});
    await page.route('http://127.0.0.1/**', route => route.fulfill({contentType:'text/html',body:`<style>
      body{margin:16px;background:#160d24}main{width:300px}figure{margin:0;width:300px;height:200px}
      button{position:relative;padding:0;border:0;width:100%;height:100%;background:#352647}
      img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}.is-loading img{opacity:0}
    </style><main></main>`}));
    await page.goto('http://127.0.0.1/first-frame-fixture');
    await page.addScriptTag({content:script});
    await page.evaluate(() => window.createPendingPhoto());
    const output = `output/ui-audit/first-frame-fallback-${Date.now()}-${width}`;
    mkdirSync(output,{recursive:true});
    // Screenshot before the delayed decode finishes, rather than waiting for
    // visibility and thereby skipping the exact empty frame under test.
    const screenshot=await page.screenshot({path:output+'/first-frame.png'});
    const painted=await page.evaluate(async png=>{
      // Inspect the actual screenshot pixels, not the source photograph.
      const bytes=Uint8Array.from(atob(png),character=>character.charCodeAt(0));
      const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
      const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
      const context=canvas.getContext('2d');context.drawImage(bitmap,0,0);bitmap.close();
      const data=context.getImageData(116,66,100,100).data,colors=new Set();let green=0;
      for(let index=0;index<data.length;index+=4){green+=data[index+1];colors.add((data[index]<<16)|(data[index+1]<<8)|data[index+2]);}
      return{distinctColors:colors.size,meanGreen:green/(data.length/4)};
    },screenshot.toString('base64'));
    await page.waitForTimeout(280);
    const result = {...await page.evaluate(() => ({encoding:window.encoding,first:window.firstFrame,frames:window.visibleFrames})),painted};
    writeFileSync(output+'/report.json',JSON.stringify(result,null,2));
    assert.ok(result.encoding.displayBytes>512*1024,'Exercise the real oversized display-preview branch');
    assert.equal(result.encoding.hasPreview,false,'Use the encoder output without manually removing a preview');
    assert.ok(result.encoding.thumbnailBytes>0&&result.encoding.thumbnailBytes<=512*1024,'The small thumbnail remains available');
    assert.deepEqual(result.first,{decoded:true,loading:false},'The pending bubble appeared before its actual fallback source was decoded');
    assert.ok(painted.distinctColors>100&&painted.meanGreen>90,`The first painted frame contains a placeholder instead of the photo: ${JSON.stringify(painted)}`);
    assert.ok(result.frames.length>3,'Observe multiple actual animation frames');
    assert.equal(result.frames.filter(visible=>!visible).length,0,'The photo disappeared during its initial pending frames');
  } finally { await browser.close(); }
});

test('a second acknowledgement keeps an opaque frame while the previous handoff is fading out', {timeout:45000}, async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  try {
    for (const width of [390,1280]) {
      const page = await browser.newPage({viewport:{width,height:800}});
      await page.setContent(`<style>${css}
        body{margin:16px;background:#160d24}main{width:300px}.message-row{display:block;width:300px}
        .message-media{margin:0;width:300px;--media-aspect-ratio:1.5}.message-media-open{position:relative;border:0;padding:0}
      </style><main></main>`);
      await page.addScriptTag({content:`
        const mediaFullObserver=null,messageAuthorKey=message=>String(message.sender_id);
        ${messageMedia}
        const { retainMessageMedia } = window.TaktMessageMedia({ messageAuthorKey, mediaFullObserver });
        window.retain=retainMessageMedia;
      `});
      const result = await page.evaluate(async () => {
        const originalTimer=window.setTimeout.bind(window), retiring=[];
        // Hold only retirement callbacks: the CSS fade still runs normally.
        // This makes the narrow pre-removal window deterministic on loaded CI.
        window.setTimeout=(callback,delay,...args)=>delay===260 ? (retiring.push(()=>callback(...args)),0) : originalTimer(callback,delay,...args);
        const blob=new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#24d8c7"/></svg>'],{type:'image/svg+xml'});
        const url=URL.createObjectURL(blob);
        const row=(id,src)=>{
          const node=document.createElement('article');node.className='message-row has-media';
          Object.assign(node.dataset,{messageId:id,outboxClientId:'same-send',messageAuthorKey:'1'});
          node.innerHTML='<figure class="message-media attachment-image"><button class="message-media-open" data-media-kind="image" data-media-title="photo.png"><img data-preview-quality="display"></button></figure>';
          node.querySelector('button').dataset.mediaUrl=src||'/server-original';
          if(src)node.querySelector('img').src=src;
          return node;
        };
        const queued=row('pending-same-send',url);document.querySelector('main').append(queued);
        await queued.querySelector('img').decode();
        const sending=row('pending-same-send',url);
        window.retain(queued,sending,{id:'pending-same-send',client_id:'same-send',sender_id:1});queued.replaceWith(sending);
        const oldFrame=sending.querySelector('.attachment-preview-retained');
        await sending.querySelector('img:not(.attachment-preview-retained)').decode();
        const fadedOpacity=await new Promise((resolve,reject)=>{
          const deadline=performance.now()+1500;
          const check=()=>{
            const opacity=Number(getComputedStyle(oldFrame).opacity);
            if(opacity<.03&&oldFrame.style.opacity==='0')resolve(opacity);
            else if(performance.now()>deadline)reject(new Error('Retained frame never entered its retirement fade'));
            else requestAnimationFrame(check);
          };requestAnimationFrame(check);
        });
        const confirmed=row('10','');
        window.retain(sending,confirmed,{id:10,client_id:'same-send',sender_id:1});sending.replaceWith(confirmed);
        retiring.splice(0).forEach(callback=>callback());
        const opacities=[];
        await new Promise(done=>{
          const sample=()=>{
            opacities.push(Math.max(0,...[...confirmed.querySelectorAll('img')].filter(image=>image.complete&&image.naturalWidth>0).map(image=>Number(getComputedStyle(image).opacity))));
            if(opacities.length<8)requestAnimationFrame(sample);else done();
          };requestAnimationFrame(sample);
        });
        window.setTimeout=originalTimer;
        URL.revokeObjectURL(url);
        return {fadedOpacity,opacities};
      });
      assert.ok(result.fadedOpacity<.03,'Exercise an almost fully retired frame');
      assert.ok(result.opacities.every(opacity=>opacity>=.95),`Acknowledgement exposed a fading frame at ${width}px: ${JSON.stringify(result)}`);
      await page.close();
    }
  } finally { await browser.close(); }
});
