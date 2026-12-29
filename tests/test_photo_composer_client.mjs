import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const template = read('templates/messenger.html');
const css = read('static/css/messenger.css');
const svg = template.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const composer = template.match(/<p class="composer-attachment-count"[\s\S]*?<div class="composer-row">[\s\S]*?<\/div>/)[0];

// Exercise the actual intake, album layout, draft changes and send snapshot.
// All photos, channels and the database are in-memory fixtures.
function setup(android) {
  let serial = 0;
  crypto.randomUUID ??= () => 'fixture-' + (++serial);
  const $ = s => document.querySelector(s), noop = () => {};
  const app = $('.messenger-app'), messageInput = $('[data-message-input]');
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const saves = [], previews = [], notes = [];
  let chat = 7, picks = 0;
  $('[data-attachment="photo"]').onclick = () => picks++;
  const url = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
  const active = new Set();
  URL.createObjectURL = file => { const value = url(file); active.add(value); return value; };
  URL.revokeObjectURL = value => { active.delete(value); revoke(value); };
  const key = id => '1:' + id;
  const drafts = new Map();
  let finishCopy;
  const copies = new Promise(resolve=>{finishCopy=resolve;});
  const composerDraftAttachments = (id = chat) => drafts.get(id) || [];
  const ids = () => composerDraftAttachments().map(a => a.file.name);
  const mediaAlbumLayout = window.TaktMessageMedia({}).mediaAlbumLayout;
  const deps = {
    app, tr:ru => ru, getLocale:() => 'ru', make, iconMarkup:name => '<svg><use href="#icon-' + name + '"/></svg>',
    messageInput, composerAttachments:$('[data-composer-attachments]'), composerAttachmentCount:$('[data-composer-attachment-count]'),
    composerAttachmentDrafts:drafts, composerPreparationStates:new Map(), composerImagePreparations:new WeakMap(),
    preparedComposerUploadBlobs:new WeakSet(), localComposerDrafts:new Map(), composerKey:key, getChatId:()=>chat,
    getCompression:()=>'balanced', mobileLayoutPreference:matchMedia('(max-width: 820px)'),
    focusComposer:noop, dismissMobileKeyboard:noop, prepareVideoThumbnail:noop, normalizedImageFile:f=>f,
    syncComposerState:noop, showToast:text=>notes.push(text), formatSize:n=>String(n)+' Б', mediaAlbumLayout,
    openStandaloneMedia:({url,title})=>{previews.push(title); URL.revokeObjectURL(url);},
    composerDraftAttachments, persistDraft: async () => {saves.push(ids());},
    androidBlobStorage:android, durableBlobCopy:async file=>file,
    durableAttachmentCopy:async item=>{
      await copies;
      return {...item,thumbnail:item.thumbnail.slice(0,item.thumbnail.size,item.thumbnail.type)};
    },
    prepareAttachmentForUpload:async (file,kind,_,quality) => ({
      file, kind, clientId:crypto.randomUUID(), fileName:file.name, fileSize:file.size, thumbnail:file.slice(0,file.size,file.type), preview:file, quality,
      width:file.name === '1.png' ? 800 : 400, height:500,
    }),
  };
  const a = window.TaktComposerAttachments(deps);
  const send = window.TaktComposerSend({...deps, renderComposerAttachments:noop, getCompressUploads:deps.getCompression, waitForClientOperation:task=>task});
  app.addEventListener('click',a.handleComposerAttachmentClick);
  const canvas = make('canvas'); canvas.width=8;canvas.height=10;
  const bytes = atob(canvas.toDataURL().split(',')[1]);
  const photo = name => new File([Uint8Array.from(bytes,c => c.charCodeAt(0))],name+'.png',{type:'image/png'});
  window.fixture = { a, deps, saves, previews, notes, ids, active, finishCopy, picks:()=>picks,
    add:(...names)=>a.stageComposerFiles(names.map(photo)), other:()=>{ chat=chat===7?8:7; a.renderComposerAttachments(); },
    snapshot: async ()=> (await send.prepareComposerItems({body:messageInput.value,attachments:composerDraftAttachments(),chatId:chat,userId:1}))[0],
    pending:value=>{deps.localComposerDrafts.set(key(chat),{pendingItems:value?[{}]:null});a.renderComposerAttachments();},
  };
}
const fixture = async (browser,width,height,options={},android=false) => {
  const page = await browser.newPage({viewport:{width,height},hasTouch:true,...options});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('close',()=>assert.deepEqual(errors,[]));
  page.setDefaultTimeout(5000);
  await page.setContent(`<!doctype html><html lang="ru" data-theme="dark" data-theme-variant="aurora"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
   body{margin:0} .messenger-app .app-shell .chat-panel{display:flex;flex-direction:column;position:fixed;inset:0;justify-content:end;width:auto;height:auto;transform:none}
   .composer{width:100%}</style>${svg}<div class="messenger-app chat-open"><div class="app-shell"><div class="chat-panel"><form class="composer">
     <button type="button" hidden data-attachment="photo"></button>${composer}</form></div></div></div></html>`);
  for(const script of ['message-media','composer-send','photo-composer','composer-attachments']) {
    await page.addScriptTag({content:read('static/js/'+script+'.js')});
  }
  await page.evaluate(setup,android);
  return page;
};
const action = (p,name) => p.locator('[data-photo-action="'+name+'"]');
const cells = p => p.locator('.photo-tile');
const number = (p,index) => cells(p).nth(index).locator('.photo-mark');
const settle = p => p.evaluate(() => Promise.all([...document.querySelectorAll('[data-photo-composer], [data-photo-composer] *')]
  .flatMap(el => el.getAnimations().map(a => a.finished.catch(()=>{})))));
test('Android previews stay painted while durable copies replace the upload bytes',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    const p=await fixture(browser,390,844,{reducedMotion:'reduce'},true);
    await p.evaluate(()=>fixture.add(1,2,3));
    await p.waitForFunction(()=>[...document.querySelectorAll('.photo-shot img')].every((img,i)=>
      img.naturalWidth>0 && img.src!==fixture.deps.composerDraftAttachments()[i].previewUrl));
    const sources=()=>p.locator('.photo-shot img').evaluateAll(images=>images.map(img=>img.src));
    const before=await sources();
    assert.equal(before.length,3);
    await p.evaluate(async()=>{
      fixture.finishCopy();
      await Promise.all(fixture.deps.composerDraftAttachments().map(a=>fixture.deps.composerImagePreparations.get(a.file).promise));
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    assert.deepEqual(await sources(),before);
    await p.evaluate(()=>fixture.a.clearComposerAttachments());
    assert.equal(await p.evaluate(()=>fixture.active.size),0);
    await p.close();
  } finally {await browser.close();}
});
test('an empty camera result is explained without replacing another selection, and a single portrait fits in landscape', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    const page = await fixture(browser,700,330,{reducedMotion:'reduce'});
    await page.evaluate(()=>{
      fixture.add(2);
      fixture.a.stageComposerFiles([new File([], 'photo.jpg', {type:'image/jpeg'})]);
    });
    assert.match(await page.evaluate(()=>fixture.notes.join(' ')),/не удалось прочитать фото/i);
    assert.deepEqual(await page.evaluate(()=>fixture.ids()),['2.png']);
    assert.equal(await cells(page).first().isVisible(),false);
    await action(page,'add').tap();
    assert.equal(await page.evaluate(()=>fixture.picks()),1);
    await page.waitForFunction(()=>document.querySelector('.photo-shot img')?.naturalWidth);
    const overflow = await page.locator('.photo-stage').evaluate(el=>el.scrollHeight - el.clientHeight);
    assert.ok(overflow <= 1,'a single frame must not need an inner scroll gesture');
    await action(page,'protect').tap();
    assert.equal(await page.locator('.photo-shot.is-concealed').count(),1);
    await action(page,'discard').tap();
    assert.equal(await page.evaluate(()=>fixture.active.size),0);
    await page.close();
  } finally { await browser.close(); }
});
test('mobile photos use the sent layout, reversible selection, order, per-album quality and spoiler settings', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    const p = await fixture(browser,390,844,{reducedMotion:'reduce'});
    await p.evaluate(()=>{document.querySelector('[data-message-input]').value='Подпись';fixture.add(1,2,3);});
    assert.equal(await cells(p).count(),3);
    assert.deepEqual(await p.locator('.photo-shot').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).gridColumnEnd)),['span 2','span 2','span 2']);
    await number(p,1).tap();
    assert.deepEqual(await p.evaluate(()=>fixture.ids()),['1.png','3.png']);
    assert.equal(await p.locator('.photo-shot').count(),2);
    await action(p,'grid').tap();
    await number(p,1).tap();
    assert.deepEqual(await p.evaluate(()=>fixture.ids()),['1.png','3.png','2.png']);
    await cells(p).nth(0).locator('.photo-thumb').tap();
    await action(p,'later').tap();
    await action(p,'spoiler').tap();
    assert.equal(await p.locator('.photo-shot.is-concealed img:visible').count(),0);
    await action(p,'view').tap();
    assert.deepEqual(await p.evaluate(()=>fixture.previews),['1.png']);
    await p.locator('.photo-quality select').selectOption('original');
    await action(p,'add').tap();
    assert.equal(await p.evaluate(()=>fixture.picks()),1);
    await p.evaluate(()=>fixture.add(4));
    const snapshot = await p.evaluate(async()=>{
      const msg=await fixture.snapshot();
      return [msg.type,msg.body,msg.attachments.map(a=>[a.fileName,a.spoiler,a.quality])];
    });
    assert.deepEqual(snapshot,['album','Подпись',[['3.png',false,false],['1.png',true,false],['2.png',false,false],['4.png',false,false]]]);
    await p.evaluate(()=>fixture.pending(true));
    assert.equal(await number(p,1).isDisabled(),true);
    await p.evaluate(()=>{fixture.pending(false);fixture.a.clearComposerAttachments();});
    assert.equal(await p.evaluate(()=>fixture.active.size),0);
    assert.equal(await p.locator('[data-composer-attachments]').isVisible(),false);
    await p.close();
  } finally {await browser.close();}
});

test('a touch drag changes the live frame before release, persists once and rolls back on cancel',async()=>{
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    const p = await fixture(browser,360,740);
    await p.evaluate(()=>fixture.add(1,2,3,4,5,6));
    assert.equal(await action(p,'add').evaluate(el=>Boolean(el.closest('.photo-head'))), true,
      'adding more photos must be reachable without scrolling to the end of the strip');
    const session = await p.context().newCDPSession(p);
    const frame = () => p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const touch = async(type,x,y) => {
      await session.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchCancel'||type==='touchEnd'?[]:[{x,y,id:1}]});
      await frame();
    };
    const gesture = async (from,to,cancel = false) => {
      const a = await from.boundingBox(), b = await to.boundingBox();
      await touch('touchStart',a.x+28,a.y+14);
      await touch('touchMove',a.x+18,a.y+16);
      await touch('touchMove',b.x+20,b.y+20);
      const proposal = await p.evaluate(()=>({
        ids:fixture.ids(), saves:fixture.saves.length,
        live:[...document.querySelectorAll('.photo-shot')].map(el=>document.querySelector('.photo-tile[data-photo-id="'+el.dataset.photoId+'"]').querySelector('img').getAttribute('src')),
        source:[...document.querySelectorAll('.photo-thumb img')].map(el=>el.getAttribute('src')),
      }));
      assert.deepEqual(proposal.ids,['1.png','2.png','3.png','4.png','5.png','6.png']);
      assert.equal(proposal.saves,1);
      assert.deepEqual(proposal.live,[proposal.source[1],proposal.source[2],proposal.source[0],...proposal.source.slice(3)]);
      await touch(cancel?'touchCancel':'touchEnd');
      await settle(p);
    };
    await settle(p);
    const grip = await action(p,'fold').boundingBox(), x = grip.x+34, y=grip.y+18;
    await touch('touchStart',x,y); await touch('touchMove',x,y-70); await touch('touchEnd');
    await settle(p);
    assert.equal(await action(p,'grid').getAttribute('aria-expanded'),'true');
    await gesture(number(p,0),number(p,2),true);
    assert.equal(await p.evaluate(()=>fixture.saves.length),1);
    await gesture(number(p,0),number(p,2));
    assert.deepEqual(await p.evaluate(()=>fixture.ids()),['2.png','3.png','1.png','4.png','5.png','6.png']);
    assert.equal(await p.evaluate(()=>fixture.saves.length),2);
    await number(p,0).tap();
    assert.equal((await p.evaluate(()=>fixture.ids())).length,5);
    await p.evaluate(()=>fixture.other());
    assert.equal(await cells(p).count(),0);
    await p.evaluate(()=>fixture.other());
    assert.equal(await cells(p).count(),5);
    await p.evaluate(()=>fixture.a.clearComposerAttachments());
    assert.equal(await p.evaluate(()=>fixture.active.size),0);
    await p.close();
  } finally {await browser.close();}
});
test('narrow and landscape surfaces keep actions inside, respect reduced motion and use compact keyboard mode',async()=>{
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    const page = await fixture(browser,320,568,{reducedMotion:'reduce'});
    await page.evaluate(()=>fixture.add(...Array.from({length:21},(_,i)=>i+1)));
    assert.equal(await cells(page).count(),20);
    assert.match(await page.evaluate(()=>fixture.notes[0]),/20/);
    await action(page,'grid').tap();
    await cells(page).first().locator('.photo-thumb').tap({position:{x:14,y:22}});
    for (const [width,height] of [[320,568],[360,640],[390,844],[430,932],[740,360]]) {
      await page.setViewportSize({width,height});
      const boxes = await page.evaluate(()=> {
        const root=document.querySelector('.photo-composer'), box=root.getBoundingClientRect();
        const targets = [...root.querySelectorAll('.photo-head button,.photo-tools button,.photo-quality,.photo-mark')].filter(n=>n.offsetHeight>0);
        return {bottom:box.bottom,top:box.top,minWidth:Math.min(...targets.map(el=>el.offsetWidth)),maxRight:Math.max(...targets.map(el=>el.getBoundingClientRect().right)),
          minHeight:Math.min(...targets.map(el=>el.offsetHeight)),motions:root.getAnimations({subtree:true}).length};
      });
      assert.ok(boxes.top>=0 && boxes.bottom<=height && boxes.maxRight<=width,JSON.stringify({width,...boxes}));
      assert.ok(boxes.minWidth>=44 && boxes.minHeight>=44,JSON.stringify({width,...boxes}));
      assert.equal(boxes.motions,0);
    }
    await page.evaluate(()=>{document.documentElement.dataset.composerKeyboard='true';});
    assert.ok((await page.locator('.photo-composer').boundingBox()).height<=65);
    await page.evaluate(()=>{delete document.documentElement.dataset.composerKeyboard;});
    await page.setViewportSize({width:1200,height:850});
    await page.locator('.composer-attachment').first().waitFor();
    assert.equal(await page.locator('.composer-attachment').count(),20);
    assert.equal(await cells(page).count(),0);
    await page.setViewportSize({width:390,height:844});
    await cells(page).first().waitFor();
    await page.evaluate(()=>fixture.a.stageComposerFiles([new File(['f'],'single.txt',{type:'text/plain'})]));
    assert.equal(await cells(page).count(),20);
    await page.evaluate(()=>{fixture.a.clearComposerAttachments();fixture.add(1);fixture.a.stageComposerFiles([new File(['f'],'file.txt',{type:'text/plain'})]);});
    assert.equal(await page.locator('.composer-attachment').count(),2);
    assert.equal(await cells(page).count(),0);
    await page.evaluate(()=>fixture.a.clearComposerAttachments());
    assert.equal(await page.evaluate(()=>fixture.active.size),0);
    await page.close();
  } finally {await browser.close();}
});
