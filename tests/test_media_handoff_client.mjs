import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const start=source.indexOf('  const retainMessageMedia =');
const end=source.indexOf('  const retainMessageAvatar =',start);

test('sending and confirming media keeps a decoded frame until its replacement is ready',async()=>{
  assert.ok(start>=0&&end>start,'Media reconciliation must retain the visible frame');
  assert.match(source.slice(source.indexOf('  const renderOutboxItem ='),source.indexOf('  const applyConfirmedOutboxResponse =')),/retainMessageMedia\(current, nextRow, message\)/);
  assert.match(source.slice(source.indexOf('  const renderMessages ='),source.indexOf('  const mergeHistoryPage =')),/retainMessageMedia\(existing, row, message\)/);
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try{
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});
      await page.setContent(`<style>${css}</style><main></main>`);
      await page.addScriptTag({content:`const mediaFullObserver=null;const messageAuthorKey=message=>String(message.sender_id);${source.slice(start,end)} window.retain=retainMessageMedia;`});
      const result=await page.evaluate(async()=>{
        const blob=new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="violet"/></svg>'],{type:'image/svg+xml'});
        const url=URL.createObjectURL(blob);
        const row=(id,client,src,spoiler=false)=>{
          const node=document.createElement('article');node.className='message-row has-media';
          Object.assign(node.dataset,{messageId:id,outboxClientId:client,messageAuthorKey:'1'});
          node.innerHTML=`<figure class="message-media attachment-image ${src?'':'is-loading'} ${spoiler?'is-spoiler':''}"><button class="message-media-open" data-media-kind="image" data-media-title="photo.svg" data-media-url="${src||'/server-original'}"><img data-preview-quality="display" ${src?`src="${src}"`:''}></button></figure>`;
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
        return{held,continuous,retired,isolated,spoilerSafe:!spoiler.querySelector('.attachment-preview-retained')};
      });
      assert.deepEqual(result,{held:true,continuous:true,retired:true,isolated:true,spoilerSafe:true},String(width));
      await page.close();
    }
  }finally{await browser.close();}
});
