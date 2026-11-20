import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const outboxSource = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const transport=readFileSync(new URL('../native-shell/native-transport.js',import.meta.url),'utf8');
// An isolated historical source can demonstrate the same regression without
// changing the working application or weakening any assertion.
const requests=readFileSync(process.env.TAKT_NATIVE_PHOTO_REQUEST_SOURCE
  ||new URL('../native-shell/android-requests.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const fixture=`
const mediaFullObserver=null, messageAuthorKey=m=>String(m.sender_id);
const materializeUploadBlob=async value=>value, cancelledUploadIds=new Set(), activeUploadRequests=new Map();
const csrfToken='',deviceId='fixture',deviceLabel='fixture',devicePublicKey='',tr=value=>value;
const getUploadCredentials=()=>({csrfToken,devicePublicKey});
${outboxSection('  const uploadOutboxAttachment =', '  const requestOutboxJson =')}
${section('  const retainMessageMedia =','  const retainMessageAvatar =')}
window.runPhotoConfirmation=async()=>{
  const row=(message)=>{
    const node=document.createElement('article');node.className='message-row has-media';
    Object.assign(node.dataset,{messageId:String(message.id),messageAuthorKey:'1'});
    // Match messageRow: only optimistic rows carry the outbox client marker.
    if(message.pending)node.dataset.outboxClientId=message.client_id;
    node.innerHTML='<figure class="message-media attachment-image is-loading"><button class="message-media-open" data-media-kind="image" data-media-title="photo.png"><img data-preview-quality="display"></button></figure>';
    node.querySelector('button').dataset.mediaUrl=message.attachment.url;
    return node;
  };
  const data='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="%2317bfc8"/></svg>';
  const pending=row({id:'pending-photo',client_id:'photo',pending:true,attachment:{url:'blob:local'}});
  document.querySelector('main').append(pending);
  pending.querySelector('img').src=data;await pending.querySelector('img').decode();
  pending.querySelector('figure').classList.remove('is-loading');
  const response=await uploadOutboxAttachment({clientId:'photo',chatId:7,file:new Blob(['fixture']),fileName:'photo.png',fileType:'image/png',kind:'image'},()=>{});
  const confirmed=row(response.message);
  retainMessageMedia(pending,confirmed,response.message);pending.replaceWith(confirmed);
  const visibleAtAck=!!confirmed.querySelector('.attachment-preview-retained');
  // The real shell normalizes Response.json() history, whereas the native
  // upload path uses XMLHttpRequest.response. Exercise both actual paths.
  const history=await (await fetch('/api/chats/7/messages')).json();
  const refreshed=row(history.messages[0]);
  retainMessageMedia(confirmed,refreshed,history.messages[0]);confirmed.replaceWith(refreshed);
  await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  return {visibleAtAck,visibleAfterHistory:!!refreshed.querySelector('.attachment-preview-retained'),
    uploadUrl:response.message.attachment.url,historyUrl:history.messages[0].attachment.url};
};
window.fixtureReady=true;`;

for(const platform of ['browser','windows','android'])test(`uploaded photo survives the first history refresh through ${platform} transport`,{timeout:20000},async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const message={id:21,client_id:'photo',sender_id:1,attachment:{url:'/api/attachments/5',name:'photo.png',content_type:'image/png'}};
  const width=platform==='android'?390:1280;
  const output=`output/ui-audit/native-photo-confirmation-${Date.now()}-${platform}`;mkdirSync(output,{recursive:true});
  try{
    const page=await browser.newPage({viewport:{width,height:800},userAgent:platform==='android'
      ?'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36'
      :'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36'});
    await page.addInitScript(({message})=>{
      window.__TAURI__={core:{Channel:class {},invoke:async(command,args)=>{
        if(command==='native_transport_token')return 'isolated-test-token-0000000000000000';
        if(command==='native_request_start')queueMicrotask(()=>args.events.onmessage({type:'response',status:args.method==='GET'?200:201,
          headers:{'content-type':'application/json'},body:btoa(JSON.stringify(args.method==='GET'?{messages:[message]}:{message}))}));
      }}};
    },{message});
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.pathname.startsWith('/api/'))return route.fulfill({status:url.pathname.endsWith('/attachments')?201:200,
        contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify(url.pathname.endsWith('/attachments')?{message}:{messages:[message]})});
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<style>body{margin:20px;background:#171025}figure{margin:0;width:300px;height:200px}button{position:relative;display:block;padding:0;border:0;width:300px;height:200px;background:#352647}img{position:absolute;inset:0;width:100%;height:100%}.is-loading img{opacity:0}</style><main></main>${platform==='browser'?'':'<script src="/native-transport.js"></script>'}`});
      const js=url.pathname==='/native-transport.js'?transport:url.pathname==='/android-requests.js'?requests:url.pathname==='/static/js/messenger.js'?fixture:'';
      return route.fulfill({contentType:'application/javascript',body:js});
    });
    await page.goto('https://tauri.localhost/');
    if(platform==='browser')await page.addScriptTag({content:fixture});
    await page.waitForFunction(()=>window.fixtureReady);
    const result=await page.evaluate(()=>window.runPhotoConfirmation());
    const screenshot=await page.screenshot({path:output+'/after-history.png'});
    const pixel=await page.evaluate(async png=>{const img=new Image();img.src=png;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);return [...ctx.getImageData(170,120,1,1).data];},`data:image/png;base64,${screenshot.toString('base64')}`);
    writeFileSync(output+'/report.json',JSON.stringify({...result,pixel},null,2));
    assert.equal(result.visibleAtAck,true,'The initial acknowledgement must still show the local frame');
    assert.deepEqual(pixel,[23,191,200,255],`Photo disappeared after confirmation, as in the user recording: ${output}`);
    assert.equal(result.uploadUrl,result.historyUrl,'Upload and history must identify the same authenticated resource');
    assert.equal(result.visibleAfterHistory,true);
  }finally{await browser.close();}
});
