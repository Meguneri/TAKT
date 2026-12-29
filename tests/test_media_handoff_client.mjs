import { imageSources, mediaPreviews } from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const outboxMessagesSource = readFileSync(new URL('../static/js/outbox-messages.js', import.meta.url), 'utf8');
const renderSource = readFileSync(new URL('../static/js/conversation-render.js', import.meta.url), 'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const messageMedia = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');

test('upload progress reuses the optimistic card and computes its content signature once', () => {
  const optimistics = new Map([['pending-photo', {}]]);
  const row = { dataset: { messageSignature: 'same-content' } };
  const optimisticMessagesByChat = new Map([[7, optimistics]]);
  let signatureCalls = 0;
  const updates = [];
  const window = {};
  vm.runInNewContext(outboxMessagesSource, { window });
  const { renderOutboxItem } = window.TaktOutboxMessages({
    getChatId: () => 7,
    getState: () => ({ current_user: { id: 1, display_name: 'You' }, chats: [{ id: 7, kind: 'direct' }] }),
    outboxPreviewUrl: () => 'blob:thumbnail',
    optimisticMessagesByChat, failedSendsByChat: new Map(), conversationDirty: new Set(),
    messageArea: {
      querySelector: () => row,
      get lastElementChild() { assert.fail('Progress must not traverse the conversation rows'); },
    },
    messageSignature() { signatureCalls++; return 'same-content'; },
    syncMessageRowState: (...args) => updates.push(args),
    messageRow() { assert.fail('Progress must not recreate the card'); },
  });
  renderOutboxItem({ chatId: 7, clientId: 'photo', type: 'attachment', status: 'sending', progress: 43 });
  assert.equal(optimisticMessagesByChat.get(7), optimistics);
  assert.equal(optimistics.get('pending-photo').upload_progress, 43);
  assert.equal(signatureCalls, 1);
  assert.deepEqual(updates, [[row, optimistics.get('pending-photo'), 'direct', 'same-content']]);
});

test('sending and confirming media keeps a decoded frame until its replacement is ready',async()=>{
  assert.match(outboxMessagesSource.slice(outboxMessagesSource.indexOf('  const renderOutboxItem ='),outboxMessagesSource.indexOf('  const applyConfirmedOutboxResponse =')),/retainMessageMedia\(current, nextRow, message\)/);
  assert.match(renderSource,/retainMessageMedia\(existing, row, message\)/);
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try{
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});
      await page.setContent(`<style>${css}</style><main></main>`);
      await page.addScriptTag({content:`const mediaFullObserver=null;const messageAuthorKey=message=>String(message.sender_id);${messageMedia} window.retain=window.TaktMessageMedia({ messageAuthorKey, mediaFullObserver }).retainMessageMedia;`});
      const result=await page.evaluate(async()=>{
        const blob=new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="violet"/></svg>'],{type:'image/svg+xml'});
        const url=URL.createObjectURL(blob);
        const row=(id,client,src,spoiler=false,title='photo.svg')=>{
          const node=document.createElement('article');node.className='message-row has-media';
          Object.assign(node.dataset,{messageId:id,outboxClientId:client,messageAuthorKey:'1'});
          node.innerHTML=`<figure class="message-media attachment-image ${src?'':'is-loading'} ${spoiler?'is-spoiler':''}"><button class="message-media-open" data-media-kind="image"><img data-preview-quality="display"></button></figure>`;
          node.querySelector('button').dataset.mediaTitle=title;
          node.querySelector('button').dataset.mediaUrl=src||'/server-original';
          if(src)node.querySelector('img').src=src;
          return node;
        };
        const old=row('pending-a','a',url);document.querySelector('main').append(old);const original=old.querySelector('img');await original.decode();
        const confirmed=row('10','a','');window.retain(old,confirmed,{id:10,client_id:'a',sender_id:1});old.replaceWith(confirmed);URL.revokeObjectURL(url);
        const kept=confirmed.querySelector('.attachment-preview-retained');
        const held=kept===original&&kept.complete&&kept.naturalWidth===320&&!confirmed.querySelector('figure').classList.contains('is-loading');
        // Another receipt/group update while the server image is pending must
        // keep the same frame, including after the local URL was revoked.
        const next=row('10','a','');window.retain(confirmed,next,{id:10,client_id:'a',sender_id:1});confirmed.replaceWith(next);
        const continuous=next.querySelector('.attachment-preview-retained')===original;
        const incoming=next.querySelector('img:not(.attachment-preview-retained)');
        incoming.src='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="cyan"/></svg>';
        await incoming.decode();await new Promise(done=>setTimeout(done,650));
        const retired=!next.querySelector('.attachment-preview-retained')&&incoming.naturalWidth===320;
        const unrelated=row('11','b','');window.retain(next,unrelated,{id:11,client_id:'b',sender_id:1});
        const isolated=!unrelated.querySelector('.attachment-preview-retained');
        const spoiler=row('10','a','',true);window.retain(next,spoiler,{id:10,client_id:'a',sender_id:1});
        const title='photo-'+('x'.repeat(242))+'.svg';
        const long=row('pending-long','long',incoming.src,false,title);document.querySelector('main').append(long);
        await long.querySelector('img').decode();
        const normalized=row('12','long','',false,title.slice(0,240));
        window.retain(long,normalized,{id:12,client_id:'long',sender_id:1});long.replaceWith(normalized);
        const normalizedNameSafe=Boolean(normalized.querySelector('.attachment-preview-retained'));
        // A summary may already contain the exact low-resolution poster later
        // decoded by the full row. Only that poster can replace itself early.
        const transferThumb=async(id,samePoster)=>{
          const summary=row(id,'',incoming.src),replacement=row(id,'',incoming.src);
          const prior=summary.querySelector('img'),thumb=replacement.querySelector('img');
          thumb.dataset.previewQuality='thumb';
          prior.dataset.previewQuality=samePoster?'thumb':'display';
          document.querySelector('main').append(summary);
          await Promise.all([prior.decode(),thumb.decode()]);
          window.retain(summary,replacement,{id,client_id:'',sender_id:1});
          summary.replaceWith(replacement);
          return replacement;
        };
        const duplicate=await transferThumb('14',true),sharp=await transferThumb('15',false);
        await new Promise(done=>setTimeout(done,480));
        const onePoster=duplicate.querySelectorAll('img').length===1 && duplicate.querySelector('img').naturalWidth>0;
        const preservedSharp=Boolean(sharp.querySelector('.attachment-preview-retained'));
        return{held,continuous,retired,isolated,spoilerSafe:!spoiler.querySelector('.attachment-preview-retained'),normalizedNameSafe,onePoster,preservedSharp};
      });
      assert.deepEqual(result,{held:true,continuous:true,retired:true,isolated:true,spoilerSafe:true,normalizedNameSafe:true,onePoster:true,preservedSharp:true},String(width));
      await page.close();
    }
  }finally{await browser.close();}
});

test('outbox uses bounded prepared images while keeping originals, animated GIFs and URL cleanup intact',()=>{
  const urls=new Map(),released=[];
  const context=vm.createContext({Blob,Map,Number,String,Boolean,window:{},
    URL:{createObjectURL(blob){const url=`blob:fixture-${urls.size}`;urls.set(url,blob);return url;},revokeObjectURL(url){released.push(url);}},
    serverState:{current_user:{id:1,display_name:'You'}},tr:value=>value});
  const section=(first,last)=>source.slice(source.indexOf(first),source.indexOf(last,source.indexOf(first)));
  vm.runInContext(mediaPreviews + 'const { outboxPreviewUrl, releaseOutboxPreview } = window.TaktMediaPreviews({});'
    +'const getState = () => serverState;\n'
    +outboxMessagesSource.slice(outboxMessagesSource.indexOf('  const outboxMessage ='), outboxMessagesSource.indexOf('  const removeOutboxVisual ='))
    +'globalThis.api={outboxMessage,releaseOutboxPreview};',context);
  const original=new Blob(['large original']),preview=new Blob(['prepared display']);
  const photo={clientId:'single',type:'attachment',status:'sending',kind:'image',file:original,preview,fileType:'image/jpeg'};
  const message=context.api.outboxMessage(photo);
  assert.equal(urls.get(message.attachment.url),original,'Gallery/download still receive the original bytes');
  assert.equal(urls.get(message.attachment.local_preview_url),preview,'Pending bubble decodes its existing bounded preview');
  assert.equal(context.api.outboxMessage(photo).attachment.local_preview_url,message.attachment.local_preview_url,'Progress updates share object URLs');
  const album={clientId:'album',type:'album',status:'sending',attachments:[
    {...photo,clientId:'a'}, {...photo,clientId:'b',fileType:'video/mp4',kind:'video'}, {...photo,clientId:'c',fileType:'image/gif'},
  ]};
  const attachments=context.api.outboxMessage(album).attachments;
  assert.equal(urls.get(attachments[0].local_preview_url),preview);
  assert.equal(urls.get(attachments[1].local_preview_url),preview,'Prepared video poster does not decode the full video');
  assert.equal(attachments[2].local_preview_url,attachments[2].url,'Animated GIFs retain the original source');
  context.api.releaseOutboxPreview('album');
  assert.ok(attachments.every(item => released.includes(item.url) && released.includes(item.local_preview_url)));
  assert.ok(!released.includes(message.attachment.url) && !released.includes(message.attachment.local_preview_url));
  context.api.releaseOutboxPreview('single');
  assert.equal(released.length,urls.size,'No prepared or original object URLs survive settlement');
});

test('large photo albums bound parallel first-frame decodes and use the thumbnail when the display budget is exceeded', async () => {
  const sources=new Map(), decoded=[];
  let active=0, peak=0;
  class Image {
    async decode() {
      decoded.push(sources.get(this.src));
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      --active;
    }
  }
  const context=vm.createContext({Blob,Image,window:{},document:{},URL:{
    createObjectURL(blob) { const url='blob:batch-'+sources.size; sources.set(url,blob); return url; },
    revokeObjectURL(url) {sources.delete(url);},
  }});
  vm.runInContext(mediaPreviews,context);
  const api=context.window.TaktMediaPreviews({
    previewableAttachmentKind:()=> 'image',isCurrentOutboxItem:()=>true,waitForClientOperation:promise=>promise,
  });
  const attachments=Array.from({length:20},(_,i)=>({fileType:'image/jpeg',kind:'image',clientId:'frame'+i,
    file:new Blob(['original']),preview:i%2 ? new Blob(['display']) : null,thumbnail:new Blob(['thumb'])}));
  const item={type:'album',clientId:'many',attachments};
  await api.prepareOutboxPreviewFrames(item);
  assert.equal(decoded.length,20);
  assert.ok(peak<=2,'concurrent decodes: '+peak);
  for(const [index,part] of attachments.entries()) {
    assert.equal(decoded[index],part.preview||part.thumbnail);
    assert.equal(sources.get(api.outboxPreviewUrl(item,part,true)),decoded[index]);
    assert.equal(sources.get(api.outboxPreviewUrl(item,part)),part.file);
  }
  api.releaseOutboxPreview(item.clientId);
  assert.equal(sources.size,0);
  decoded.length=0;
  const aborted=api.prepareOutboxPreviewFrames(item);
  api.releaseOutboxPreview(item.clientId);
  await aborted;
  assert.ok(decoded.length<=2);
  assert.equal(sources.size,0,'a late decode must never recreate discarded preview URLs');
});

test('first-frame preparation waits for decode and discards stale, revoked or failed frames', async () => {
  for (const outcome of ['ready','account','chat','epoch','revoked','decode-error']) {
    const decodes = [];
    let chatId = 7, userId = 1, urlCount = 0;
    class Image {
      dataset = {};
      addEventListener() {}
      decode() { return new Promise((resolve, reject) => decodes.push({ resolve, reject, image: this })); }
      removeAttribute(name) { delete this[name]; }
    }
    const context = vm.createContext({ Blob, Image, window: {}, document: { createElement: () => new Image() },
      URL: { createObjectURL: () => 'blob:prepared-' + (++urlCount), revokeObjectURL() {} },
    });
    vm.runInContext(imageSources + mediaPreviews, context);
    const api = context.window.TaktMediaPreviews({ ...context.window.TaktImageSources,
      loadImageSource(image, url) { image.src = url; },
      isCurrentOutboxItem: item => item.chatId === chatId && item.userId === userId,
      waitForClientOperation: promise => promise,
    });
    const item = { userId: 1, chatId: 7, clientId: 'photo', type: 'attachment', fileType: 'image/jpeg', preview: new Blob(['bounded preview']) };
    const preparation = api.prepareOutboxPreviewFrames(item);
    assert.equal(decodes.length, 1);
    const frame = decodes[0].image;
    const attachment = { url: frame.src, content_type: 'image/jpeg' };
    assert.notEqual(api.attachmentPreviewImage(attachment, 'display'), frame, 'A pending decode is unavailable for rendering');
    if (outcome === 'account') userId = 2;
    if (outcome === 'chat') chatId = 8;
    if (outcome === 'epoch') api.clearReadyMediaPreviews();
    if (outcome === 'revoked') api.releaseOutboxPreview(item.clientId);
    if (outcome === 'decode-error') decodes[0].reject(new Error('invalid local preview')); else decodes[0].resolve();
    await preparation;
    assert.equal(api.attachmentPreviewImage(attachment, 'display') === frame, outcome === 'ready', outcome);
    assert.notEqual(api.attachmentPreviewImage(attachment, 'display'), frame, 'A decoded frame can be handed off only once');
  }
});
