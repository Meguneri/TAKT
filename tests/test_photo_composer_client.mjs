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
    messageInput, messageArea:$('.chat-panel'), composerAttachments:$('[data-composer-attachments]'), composerAttachmentCount:$('[data-composer-attachment-count]'),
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
    canCompressImage:()=>true, prepareAttachmentForUpload:async (file,kind,_,quality) => ({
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
    await p.waitForFunction(()=>[...document.querySelectorAll('.photo-thumb img')].every((img,i)=>
      img.naturalWidth>0 && img.src!==fixture.deps.composerDraftAttachments()[i].previewUrl));
    const sources=()=>p.locator('.photo-thumb img').evaluateAll(images=>images.map(img=>img.src));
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
    const summary = p.locator('.photo-count');
    assert.equal(await p.locator('.photo-stage').isVisible(),false);
    assert.equal(await p.locator('.photo-shot').count(),0);
    await summary.tap();
    assert.equal(await p.locator('.photo-rack').isVisible(),false);
    assert.equal(await p.locator('.photo-stage').isVisible(),true);
    assert.deepEqual(await p.locator('.photo-shot').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).gridColumnEnd)),['span 2','span 2','span 2']);
    await summary.tap();
    await number(p,1).tap();
    assert.deepEqual(await p.evaluate(()=>fixture.ids()),['1.png','3.png']);
    assert.equal(await p.locator('.is-checked').count(),2);
    await action(p,'grid').tap();
    await number(p,1).tap();
    assert.deepEqual(await p.evaluate(()=>fixture.ids()),['1.png','3.png','2.png']);
    await cells(p).nth(0).locator('.photo-thumb').tap();
    await action(p,'later').tap();
    await action(p,'spoiler').tap();
    assert.equal(await p.locator('.photo-tile.is-concealed img:visible').count(),0);
    await action(p,'view').tap();
    assert.deepEqual(await p.evaluate(()=>fixture.previews),['1.png']);
    await summary.tap();
    assert.equal(await p.locator('.photo-shot.is-concealed').count(),1);
    assert.equal(await p.locator('.photo-shot.is-concealed img:visible').count(),0);
    await summary.press('Escape');
    assert.equal(await action(p,'grid').getAttribute('aria-expanded'),'true');
    assert.equal(await p.locator('.photo-stage').isVisible(),false);
    assert.equal(await p.locator('.photo-quality select').count(),0);
    const hd=p.getByRole('radio',{name:/^HD/}),sd=p.getByRole('radio',{name:/^SD/});
    assert.equal(await sd.getAttribute('aria-checked'),'true');
    await hd.tap();
    assert.equal(await hd.getAttribute('aria-checked'),'true');
    assert.equal(await p.locator('.photo-quality').evaluate(el=>el.getAnimations({subtree:true}).length),0);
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
    assert.ok(await sd.isDisabled());
    await p.evaluate(()=>{fixture.pending(false);fixture.a.clearComposerAttachments();});
    assert.equal(await p.evaluate(()=>fixture.active.size),0);
    assert.equal(await p.locator('[data-composer-attachments]').isVisible(),false);
    await p.close();
  } finally {await browser.close();}
});

test('mobile SD and HD apply only to this album, animate in place and preserve saved compression settings', async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const p=await fixture(browser,320,568);
  const sd=p.getByRole('radio',{name:/^SD/}),hd=p.getByRole('radio',{name:/^HD/});
  await p.evaluate(()=>fixture.add(1));
  await settle(p);
  const size=await p.locator('.photo-quality').boundingBox();
  assert.ok(size.width>=88 && size.height>=44);
  const transition=await p.locator('.photo-quality').evaluate(el=>{
    el.querySelector('[data-quality=hd]').click();
    return el.getAnimations({subtree:true}).some(a=>a.transitionProperty==='transform');
  });
  assert.ok(transition,'the indicator should slide between positions');
  assert.equal(await hd.getAttribute('aria-checked'),'true');
  await settle(p);
  assert.deepEqual(await p.locator('.photo-quality').boundingBox(),size);
  await hd.press('ArrowLeft');
  assert.equal(await sd.getAttribute('aria-checked'),'true');
  await p.evaluate(()=>fixture.add(2));
  const settings=()=>p.evaluate(()=>fixture.deps.composerDraftAttachments().map(a=>a.compression));
  assert.deepEqual(await settings(),['balanced','balanced']);
  await sd.press('ArrowRight');
  assert.deepEqual(await settings(),[false,false]);
  await p.evaluate(()=>{fixture.other();fixture.add(3);});
  assert.equal(await sd.getAttribute('aria-checked'),'true');
  await p.evaluate(()=>fixture.other());
  assert.equal(await hd.getAttribute('aria-checked'),'true');
  await p.evaluate(()=>fixture.add(4));
  assert.deepEqual(await settings(),[false,false,false]);
  assert.equal(await p.evaluate(()=>fixture.deps.getCompression()),'balanced');
  await p.close();
});

test('send motion starts inside the visible photo or strip without zooming past the final bubble',async t=>{
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const p=await fixture(browser,390,844);
  for (const single of [true,false]) {
    await p.evaluate(single=>fixture.add(...(single?[2]:[1,2,3])),single);
    await settle(p);
    const result=await p.evaluate(async single=>{
      const source=document.querySelector(single?'.photo-live':'.photo-rack').getBoundingClientRect();
      const animate=fixture.a.capturePhotoMotion('capture');
      fixture.a.clearComposerAttachments();
      const row=document.createElement('div'), target=document.createElement('div');
      row.dataset.messageId='pending-capture';
      target.className=single?'attachment-image':'message-media-album';
      target.style.cssText='position:fixed;left:20px;top:100px;width:280px;height:248px';
      row.append(target);fixture.deps.messageArea.append(row);
      const end=target.getBoundingClientRect();
      let first;
      target.animate=frames=>{first=new DOMMatrix(frames[0].transform);};
      animate();
      await new Promise(resolve=>requestAnimationFrame(resolve));
      row.remove();
      return {scale:first?.a,fit:Math.min(1,source.width/end.width,source.height/end.height)};
    },single);
    assert.ok(Math.abs(result.scale-result.fit)<.001,JSON.stringify(result));
  }
  await p.close();
});

test('a touch drag changes the visible order before release, persists once and rolls back on cancel',async()=>{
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
      const slots = () => cells(p).evaluateAll(tiles=>tiles.map(el=>[el.offsetLeft,el.offsetTop]));
      const before = await slots();
      await touch('touchStart',a.x+28,a.y+14);
      await touch('touchMove',a.x+18,a.y+16);
      await touch('touchMove',b.x+20,b.y+20);
      await settle(p);
      assert.deepEqual(await slots(),before,'a proposed reorder should only transform cells, not lay out the grid again');
      const proposal = await p.evaluate(()=>({
        ids:fixture.ids(), saves:fixture.saves.length,
        live:[...document.querySelectorAll('.photo-tile')].map(el=>({r:el.getBoundingClientRect(),src:el.querySelector('img').getAttribute('src')}))
          .sort(({r:a},{r:b})=>Math.abs(a.y-b.y)>a.height/2?a.y-b.y:a.x-b.x).map(entry=>entry.src),
        source:[...document.querySelectorAll('.photo-thumb img')].map(el=>el.getAttribute('src')),
      }));
      assert.deepEqual(proposal.ids,['1.png','2.png','3.png','4.png','5.png','6.png']);
      assert.equal(proposal.saves,1);
      assert.deepEqual(proposal.live,[proposal.source[1],proposal.source[2],proposal.source[0],...proposal.source.slice(3)]);
      await p.evaluate(()=>{
        window.movedTiles=0;
        const observer=new MutationObserver(changes=>{
          window.movedTiles+=changes.reduce((n,change)=>n+change.addedNodes.length,0);
        });
        observer.observe(document.querySelector('.photo-rack'),{childList:true});
        window.endMoveCount=()=>{observer.disconnect();return window.movedTiles;};
      });
      await touch(cancel?'touchCancel':'touchEnd');
      await settle(p);
      assert.equal(await p.evaluate(()=>endMoveCount()),cancel?0:1,'move only the lifted tile at drop');
    };
    await settle(p);
    const grip = await p.locator('.photo-count').boundingBox(), x = grip.x+34, y=grip.y+18;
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
test('a quick swipe scrolls, holding the photo reorders, and edge scrolling stops at the last real slot',async t=>{
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const grid of [false,true]) await t.test(grid ? 'expanded grid' : 'filmstrip',async()=>{
    const page = await fixture(browser,390,844);
    const session = await page.context().newCDPSession(page);
    const touch = (type,x,y) => session.send('Input.dispatchTouchEvent',{
      type,touchPoints:x == null ? [] : [{x,y,id:1}],
    });
    await page.evaluate(()=>fixture.add(...Array.from({length:20},(_,i)=>i+1)));
    await settle(page);
    if (grid) { await action(page,'grid').tap(); await settle(page); }
    const rack = page.locator('.photo-rack');
    const moving = page.locator('.photo-tile.is-dragging');
    const at = async index => {
      const box = await cells(page).nth(index).boundingBox();
      return [box.x+18,box.y+box.height*.66];
    };
    // A finger moving before the hold threshold belongs to native scrolling.
    const [sx,sy] = await at(grid ? 4 : 2);
    await touch('touchStart',sx,sy);
    for(const px of [16,40,70,90]) await touch('touchMove',sx-(grid?0:px),sy-(grid?px:0));
    await touch('touchEnd');
    await page.waitForFunction(grid=>{
      const el=document.querySelector('.photo-rack');
      return (grid?el.scrollTop:el.scrollLeft)>25;
    },grid);
    // A second finger during momentum scrolling first stops that scroll.
    // Begin the long press only after a genuine stationary frame.
    await rack.evaluate(el=>new Promise(resolve=>{
      let previous, still=0;
      const sample=()=>{
        const position=el.scrollTop+el.scrollLeft;
        still=position===previous ? still+1 : 0;
        previous=position;
        if(still>=3) resolve(); else requestAnimationFrame(sample);
      };
      sample();
    }));
    assert.equal(await moving.count(),0);
    assert.equal(await page.evaluate(()=>fixture.saves.length),1);
    const limit = await rack.evaluate((el,grid)=>{
      el.scrollTo({top:0,left:0,behavior:'instant'});
      return grid ? el.scrollHeight-el.clientHeight : el.scrollWidth-el.clientWidth;
    },grid);
    await settle(page);
    const [x,y] = await at(0), view = await rack.boundingBox();
    assert.equal(await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.className,[x,y]),'photo-thumb');
    const toX = view.x+view.width-4, toY = grid ? view.y+view.height-4 : y;
    await touch('touchStart',x,y);
    await moving.waitFor({state:'visible',timeout:1200});
    await touch('touchMove',x+14,y);
    await touch('touchMove',toX,toY);
    await page.waitForFunction(({grid,limit})=>{
      const el=document.querySelector('.photo-rack');
      return (grid?el.scrollTop:el.scrollLeft)>=limit-1;
    },{grid,limit},{timeout:7000});
    // The transformed tile itself must not grow the scrollable surface.
    await page.waitForTimeout(240);
    const metrics = await rack.evaluate((el,grid)=>grid ?
      [el.scrollTop,el.scrollHeight-el.clientHeight] : [el.scrollLeft,el.scrollWidth-el.clientWidth],grid);
    for (const value of metrics) assert.ok(Math.abs(value-limit)<=1,'scroll escaped the album: '+value+' vs '+limit);
    assert.equal(await page.evaluate(()=>fixture.saves.length),1);
    await touch('touchEnd');
    await settle(page);
    assert.equal(await page.evaluate(()=>fixture.ids().at(-1)),'1.png');
    assert.equal(await page.evaluate(()=>fixture.saves.length),2);
    assert.equal(await rack.evaluate(el=>[...el.querySelectorAll('.photo-number')].every((badge,i)=>
      badge.textContent===String(i+1) && badge.scrollWidth<=badge.clientWidth && badge.scrollHeight<=badge.clientHeight)),true);
    assert.equal(await page.locator('.photo-tools').isVisible(),false);
    assert.equal(await moving.count(),0);
    await page.close();
  });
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
