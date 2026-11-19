import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const renderSource = readFileSync(new URL('../static/js/conversation-render.js', import.meta.url), 'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const start=source.indexOf('  const retainMessageMedia =');
const end=source.indexOf('  const retainMessageAvatar =',start);

test('sending and confirming media keeps a decoded frame until its replacement is ready',async()=>{
  assert.ok(start>=0&&end>start,'Media reconciliation must retain the visible frame');
  assert.match(source.slice(source.indexOf('  const renderOutboxItem ='),source.indexOf('  const applyConfirmedOutboxResponse =')),/retainMessageMedia\(current, nextRow, message\)/);
  assert.match(renderSource,/retainMessageMedia\(existing, row, message\)/);
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try{
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});
      await page.setContent(`<style>${css}</style><main></main>`);
      await page.addScriptTag({content:`const mediaFullObserver=null;const messageAuthorKey=message=>String(message.sender_id);${source.slice(start,end)} window.retain=retainMessageMedia;`});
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
        return{held,continuous,retired,isolated,spoilerSafe:!spoiler.querySelector('.attachment-preview-retained'),normalizedNameSafe};
      });
      assert.deepEqual(result,{held:true,continuous:true,retired:true,isolated:true,spoilerSafe:true,normalizedNameSafe:true},String(width));
      await page.close();
    }
  }finally{await browser.close();}
});

test('outbox uses bounded prepared images while keeping originals, animated GIFs and URL cleanup intact',()=>{
  const urls=new Map(),released=[];
  const context=vm.createContext({Blob,Map,Number,String,Boolean,
    URL:{createObjectURL(blob){const url=`blob:fixture-${urls.size}`;urls.set(url,blob);return url;},revokeObjectURL(url){released.push(url);}},
    serverState:{current_user:{id:1,display_name:'You'}},tr:value=>value});
  const section=(first,last)=>source.slice(source.indexOf(first),source.indexOf(last,source.indexOf(first)));
  vm.runInContext('const outboxObjectUrls=new Map(),outboxPreparedFrames=new Map();'+section('  const outboxPreviewUrl =','  const registerOutboxOperation =')
    +section('  const outboxMessage =','  const removeOutboxVisual =')
    +'globalThis.api={outboxMessage,releaseOutboxPreview,outboxObjectUrls};',context);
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
  assert.equal(context.api.outboxObjectUrls.size,2,'Settling one item releases all its album variants and preserves another pending item');
  context.api.releaseOutboxPreview('single');
  assert.equal(context.api.outboxObjectUrls.size,0);
  assert.equal(released.length,urls.size,'No prepared or original object URLs survive settlement');
});

test('first-frame preparation waits for decode and discards stale, revoked or failed frames',async()=>{
  for(const outcome of ['ready','account','chat','epoch','revoked','decode-error']){
    const decodes=[];
    const context=vm.createContext({Blob,Map,Number,String,Boolean,Promise,
      activeChatId:7,serverState:{current_user:{id:1}},readyMediaPreviewEpoch:0,
      outboxObjectUrls:new Map(),outboxPreparedFrames:new Map(),
      URL:{createObjectURL:()=> 'blob:prepared',revokeObjectURL(){}},
      Image:class {decode(){return new Promise((resolve,reject)=>decodes.push({resolve,reject,image:this}));}removeAttribute(name){delete this[name];}},
      waitForClientOperation:promise=>promise,
    });
    vm.runInContext(source.slice(source.indexOf('  const outboxPreviewUrl ='),source.indexOf('  const registerOutboxOperation ='))
      +';globalThis.prepare=prepareOutboxPreviewFrames;globalThis.release=releaseOutboxPreview;',context);
    const item={userId:1,chatId:7,clientId:'photo',type:'attachment',fileType:'image/jpeg',preview:new Blob(['bounded preview'])};
    const preparation=context.prepare(item);
    assert.equal(context.outboxPreparedFrames.size,0,'An undecoded image must never enter the first-frame pool');
    assert.equal(decodes.length,1);
    if(outcome==='account')context.serverState.current_user.id=2;
    if(outcome==='chat')context.activeChatId=8;
    if(outcome==='epoch')context.readyMediaPreviewEpoch++;
    if(outcome==='revoked')context.release(item.clientId);
    if(outcome==='decode-error')decodes[0].reject(new Error('invalid local preview'));else decodes[0].resolve();
    await preparation;
    assert.equal(context.outboxPreparedFrames.size,outcome==='ready'?1:0,outcome);
    if(outcome==='ready'){
      assert.equal(context.outboxPreparedFrames.get('blob:prepared'),decodes[0].image,'Keep the decoded node itself');
      context.release(item.clientId);assert.equal(context.outboxPreparedFrames.size,0);
    }
  }
});
