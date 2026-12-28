import {createMediaContext, mediaPreviews} from './helpers/image-context.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const gallerySource = readFileSync(new URL('../static/js/media-gallery.js', import.meta.url), 'utf8');
const datesSource = readFileSync(new URL('../static/js/conversation-dates.js', import.meta.url), 'utf8');
const storageSource = readFileSync(new URL('../static/js/conversation-storage.js', import.meta.url), 'utf8');
const messageMedia = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');
const mediaPickerSource = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

test('a native confirmation closes its source menu immediately while ordinary closes still animate',async()=>{
  const window={addEventListener(){}};
  const context=vm.createContext({window,document:{addEventListener(){},createElement:()=>({dataset:{}})},clearTimeout});
  for(const file of ['conversation-menus','message-actions']){
    vm.runInContext(readFileSync(new URL('../static/js/'+file+'.js',import.meta.url),'utf8'),context);
  }
  const menu={hidden:false,append(){},querySelector(){return this;},querySelectorAll(){return [];},addEventListener(){}};
  let animated=0,confirmations=0;
  const {closeFloatingMenus}=window.TaktConversationMenus({
    app:{querySelectorAll:()=>[],addEventListener(){}},
    messageMenu:menu,messageArea:{querySelectorAll:()=>[],addEventListener(){}},
    hidePopover(node){if(node===menu)animated++;},
  });
  const message={id:23,chat_id:1,mine:true};
  const {deleteSelectedMessage,updatePinnedMessage}=window.TaktMessageActions({
    getState:()=>({chats:[{id:1}]}),getChatId:()=>1,getSessionGeneration:()=>1,
    getMenuMessage:()=>message,tr:text=>text,closeFloatingMenus,
    requestAppConfirmation(){confirmations++;assert.equal(menu.hidden,true);return false;},
  });
  await deleteSelectedMessage();
  menu.hidden=false;
  await updatePinnedMessage(message,false);
  assert.equal(confirmations,2);
  assert.equal(animated,0);
  menu.hidden=false;
  closeFloatingMenus();
  assert.equal(animated,1);
});

test('opening a hidden menu skips a forced animation lookup and reopening interrupts a pending close',()=>{
  const window={};
  vm.runInNewContext(readFileSync(new URL('../static/js/popovers.js',import.meta.url),'utf8'),{window});
  const {showPopover,hidePopover}=window.TaktPopovers({motionPreference:{matches:false},motionValue:()=>140});
  let reads=0,cancelled=0,active;
  const listeners={};
  const panel={
    hidden:true,dataset:{},
    getAnimations(){reads++;return active?[active]:[];},
    animate(){
      active={addEventListener(type,callback){listeners[type]=callback;},
        cancel(){cancelled++;listeners.cancel?.();active=null;}};
      return active;
    },
  };
  showPopover(panel);
  assert.equal(reads,0);
  assert.equal(panel.hidden,false);
  hidePopover(panel);
  assert.equal(panel.dataset.closing,'true');
  showPopover(panel);
  assert.equal(cancelled,1);
  assert.equal(panel.hidden,false);
  assert.equal(panel.dataset.closing,undefined);
  hidePopover(panel);
  listeners.finish();
  assert.equal(panel.hidden,true);
  const before=reads;
  showPopover(panel);
  assert.equal(reads,before);
});

test('confirmed deletion yields after modal dismissal and revalidates the active account before removing a row',async()=>{
  const source=readFileSync(new URL('../static/js/message-actions.js',import.meta.url),'utf8');
  const window={},calls=[];
  let resume,generation=1;
  const scheduler={yield:()=>new Promise(resolve=>{resume=resolve;calls.push('yield');})};
  vm.runInNewContext(source,{window,scheduler});
  const mine={id:23,mine:true};
  const {deleteSelectedMessage}=window.TaktMessageActions({
    getState:()=>({chats:[{id:1}]}),getChatId:()=>1,getSessionGeneration:()=>generation,
    getMenuMessage:()=>mine,messagesById:new Map([['23',mine]]),tr:text=>text,
    closeFloatingMenus(){},requestAppConfirmation:()=>true,
    removeConversationMessage:()=>calls.push('remove'),enqueueOutboxOperation:()=>calls.push('queue'),
  });
  const stale=deleteSelectedMessage();
  await Promise.resolve();
  assert.deepEqual(calls,['yield']);
  generation++;
  resume();
  await stale;
  assert.deepEqual(calls,['yield']);
  const current=deleteSelectedMessage();
  await Promise.resolve();
  assert.deepEqual(calls,['yield','yield']);
  resume();
  await current;
  assert.deepEqual(calls,['yield','yield','remove','queue']);
});

test('hidden mobile author images wait for a wide visible chat and never resume under another account',async()=>{
  const {chromium}=await import('playwright-core');
  const {resolveAuditBrowser}=await import('../scripts/audit-python.mjs');
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.route('http://127.0.0.1/**',route=>route.fulfill({contentType:'text/html',
      body:'<style>@media(max-width:820px){.message-author-avatar{display:none}}</style><main></main>'}));
    await page.goto('http://127.0.0.1/portrait-fixture');
    await page.addScriptTag({content:readFileSync(new URL('../static/js/avatars.js',import.meta.url),'utf8')});
    await page.evaluate(()=>{
      const app=document.querySelector('main');
      window.loaded=[];
      window.user=42;
      const {setAvatar}=window.TaktAvatars({app,mobileLayoutPreference:matchMedia('(max-width:820px)'),
        getUserId:()=>window.user,isAvatarImage:()=>true,avatarUserId:value=>Number(value.slice(1)),
        loadImageSource:(_,src)=>window.loaded.push(src)});
      window.portrait=(name,id,owner=id)=>{
        const button=document.createElement('button');
        button.className='message-author-avatar';
        setAvatar(button,'/'+id,name,owner);
        return button;
      };
      window.parked=window.portrait('Bob',2);
      window.previous=window.portrait('Al',3);
      app.append(window.portrait('Иван',1),window.portrait('Other',9,7));
    });
    assert.deepEqual(await page.evaluate(()=>window.loaded),[]);
    assert.deepEqual(await page.locator('button').allTextContents(),['И','O']);
    await page.setViewportSize({width:1280,height:900});
    await page.waitForFunction(()=>window.loaded.includes('/1'),null,{timeout:3000});
    await page.evaluate(()=>document.querySelector('main').append(window.parked));
    await page.waitForFunction(()=>window.loaded.includes('/2'),null,{timeout:3000});
    await page.evaluate(async()=>{
      window.user=48;
      document.querySelector('main').append(window.previous);
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    assert.deepEqual(await page.evaluate(()=>window.loaded),['/1','/2']);
  } finally {await browser.close();}
});

test('snapshot retention avoids cloning every conversation below its limit and still prunes the oldest', async()=>{
  for(const count of [2,7]) {
    const deleted=[],puts=[];let fullReads=0;
    const records=Array.from({length:count},(_,index)=>({key:`1:${index+1}`,updatedAt:index}));
    const index={count:()=>Promise.resolve(count),getAll:()=>{fullReads++;return Promise.resolve(records);}};
    const store={put:record=>puts.push(record),delete:key=>deleted.push(key),index:()=>index};
    const db={transaction:()=>({objectStore:()=>store,addEventListener:(type,callback)=>{if(type==='complete')queueMicrotask(callback);}})};
    const context=createMediaContext({serverState:{current_user:{id:1},chats:[{id:1}]},conversationCacheLimit:6,
      openConversationDatabase:async()=>db,indexedRequest:request=>request,conversationSnapshotKey:(user,chat)=>`${user}:${chat}`,Date});
    context.getState = () => context.serverState;
    vm.runInContext(storageSource.slice(storageSource.indexOf('  const persistConversationSnapshot ='), storageSource.indexOf('  const persistMediaDimensions ='))+'globalThis.persist=persistConversationSnapshot;',context);
    await context.persist({chat:{id:1},messages:Array.from({length:600},(_,id)=>({id:id+1}))});
    assert.equal(puts[0].payload.messages.length,500);
    assert.equal(puts[0].payload.next_before,101);
    assert.equal(fullReads,count>6?1:0);
    assert.deepEqual(deleted,count>6?['1:1']:[]);
  }
});

test('startup retains only a bounded recent media-dimension cache and prunes old records', async()=>{
  const records=Array.from({length:1100},(_,index)=>({key:`1:media:${index}`,userId:1,mediaKey:`media:${index}`,width:100,height:100,updatedAt:index}));
  const deleted=[];
  const stores={
    snapshots:{index:()=>({getAll:()=>Promise.resolve([])})},
    mediaDimensions:{index:()=>({getAll:()=>Promise.resolve(records)}),delete:key=>deleted.push(key)},
  };
  const database={transaction:name=>({objectStore:()=>stores[name]})};
  const context=createMediaContext({
    serverState:{current_user:{id:1},chats:[]},conversationHydrationGeneration:0,
    conversationCacheUserId:1,conversationCacheLimit:12,mediaDimensionCacheLimit:1024,
    conversationCache:new Map(),conversationRenderStart:new Map(),conversationWindows:new Map(),conversationDirty:new Set(),
    mediaDimensionCache:new Map(),mediaPreviewLayoutCache:new Map(),reportedMediaDimensions:new Set(),
    clearReadyMediaPreviews(){},revealedSpoilers:new Set(),clearConversationViewCache(){},
    openConversationDatabase:async()=>database,indexedRequest:request=>request,Set,Map,Number,
  });
  context.getState = () => context.serverState;
  vm.runInContext(storageSource.slice(storageSource.indexOf('  const hydrateConversationCache ='), storageSource.indexOf('  const isConversationCacheOwner ='))+'globalThis.hydrate=hydrateConversationCache;',context);
  await context.hydrate(1,[]);
  assert.equal(context.mediaDimensionCache.size,1024);
  assert.equal(context.mediaDimensionCache.has('media:0'),false);
  assert.equal(context.mediaDimensionCache.has('media:1099'),true);
  assert.equal(deleted.length,76);
});

test('restored conversation snapshots renew native media credentials before the first render',async()=>{
  const payload={chat:{id:2},messages:[{attachment:{url:'previous-launch'}}]};
  let normalized=0;
  const stores={snapshots:{index:()=>({getAll:()=>Promise.resolve([{userId:1,chatId:2,payload}])})},
    mediaDimensions:{index:()=>({getAll:()=>Promise.resolve([])})}};
  const context=createMediaContext({window:{taktNativeNormalizeApiUrls:value=>{
    normalized++;value.messages[0].attachment.url='current-launch';return value;
  }},serverState:{current_user:{id:1},chats:[{id:2}]},conversationHydrationGeneration:0,
    conversationCacheUserId:1,conversationCacheLimit:12,mediaDimensionCacheLimit:1024,
    conversationCache:new Map(),conversationDirty:new Set(),mediaDimensionCache:new Map(),
    openConversationDatabase:async()=>({transaction:name=>({objectStore:()=>stores[name]})}),
    indexedRequest:request=>request});
  context.getState = () => context.serverState;
  vm.runInContext(storageSource.slice(storageSource.indexOf('  const hydrateConversationCache ='), storageSource.indexOf('  const isConversationCacheOwner ='))+'globalThis.hydrate=hydrateConversationCache;',context);
  await context.hydrate(1,[{id:2}]);
  assert.equal(normalized,1);
  assert.equal(context.conversationCache.get(2).messages[0].attachment.url,'current-launch');
});

test('attachment previews preserve native credentials, originals and legacy video fallback', async () => {
  const loads = [], nodes = [], timers = [];
  const context = createMediaContext({ URL, location:{href:'https://takt.test/', origin:'https://takt.test'},
    document:{createElement:tag=>{const node={tag,dataset:{},style:{},addEventListener(){},getAttribute(name){return this[name];},removeAttribute(name){delete this[name];},replaceWith(next){this.replacement=next;}};nodes.push(node);return node;}},
    window:{setTimeout:callback=>{timers.push(callback);return callback;},clearTimeout:callback=>{const index=timers.indexOf(callback);if(index>=0)timers.splice(index,1);}},
    fetch:async()=>({ok:false,status:404}),
    loadImageSource:(node,url,options)=>{node.src=url;loads.push({node,url,options});},
  });
  context.Image=function(){return context.document.createElement('img');};
  vm.runInContext(mediaPreviews + messageMedia.slice(messageMedia.indexOf('  const attachmentDownloadUrl ='), messageMedia.indexOf('  const attachmentUploadState ='))
    + 'globalThis.api={ ...window.TaktImageSources, ...window.TaktMediaPreviews({ ...window.TaktImageSources, loadImageSource }), attachmentDownloadUrl };',context);
  const url='takt-api://localhost/api/attachments/7?__takt_native_token=secret';
  assert.equal(new URL(context.api.attachmentPreviewUrl({url},'thumb')).searchParams.get('__takt_native_token'),'secret');
  assert.equal(new URL(context.api.attachmentPreviewUrl({url},'thumb')).searchParams.get('preview'),'thumb');
  assert.equal(context.api.attachmentPreviewUrl({url:'blob:https://takt.test/local'}),'blob:https://takt.test/local');
  assert.equal(new URL(context.api.attachmentDownloadUrl(url)).searchParams.get('download'),'1');
  context.api.attachmentPreviewImage({url,content_type:'video/mp4'},'display');
  assert.equal(nodes.filter(node=>node.tag==='video').length,0,'a ready poster does not fetch any video bytes');
  loads.at(-1).options.onError();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(new URL(loads.at(-1).url).searchParams.get('preview'),'display');
  assert.equal(nodes.filter(node=>node.tag==='video').length,0,'a missing thumbnail must try the display poster before the full video');
  loads.at(-1).options.onError();
  await new Promise(resolve=>setImmediate(resolve));
  const video = nodes.find(node => node.tag === 'video');
  assert.equal(new URL(video.src).searchParams.get('__takt_native_token'),'secret');
  assert.equal(new URL(video.src).searchParams.get('playback'),'1');
  assert.equal(video.preload,'metadata');
  assert.equal(timers.length,0,'missing legacy posters keep their immediate video fallback');
});

test('windowing keeps every cached album and provider item in the media gallery', () => {
  let rowLookups = 0;
  const trigger = { dataset: { mediaUrl: '/api/attachments/2' }, querySelector: () => null,
    closest: selector => { if (selector === '.message-row') { rowLookups++; return { dataset: { messageId: '2' } }; } return null; } };
  const context=createMediaContext({activeChatId:1, messageArea:{querySelectorAll:()=>[trigger]},concealedSpoiler:attachment=>Boolean(attachment.spoiler),
    conversationWindows:new Map([[1,{messages:[{id:1,attachments:[
      {url:'/api/attachments/1',content_type:'video/mp4'}, {url:'/api/attachments/2',content_type:'image/png'},
      {url:'/api/attachments/3',content_type:'application/pdf'}]},
      {id:2,attachment:{url:'/api/attachments/2',content_type:'image/png'}},
      {id:3,media:{url:'https://giphy.test/full',preview_url:'https://giphy.test/preview',kind:'gif',provider_id:'gif-id'}},
      {id:4,deleted:true,attachment:{url:'/deleted',content_type:'image/png'}}]}]]),
    previewableAttachmentKind:type=>type.startsWith('video/')?'video':type.startsWith('image/')?'image':'',
    attachmentPreviewUrl:attachment=>attachment.url+'?preview=display',tr:value=>value,
    attachmentPlaybackUrl:attachment=>attachment.url+'?playback=1',
  });
  vm.runInContext(mediaPickerSource.slice(mediaPickerSource.indexOf('  const mediaFavoriteKey ='), mediaPickerSource.indexOf('  const favoriteItem ='))
    + gallerySource + 'globalThis.items=window.TaktMediaGallery({ ...globalThis, mediaFavoriteKey, getMessages: () => conversationWindows.get(activeChatId).messages }).mediaItemsInConversation();',context);
  assert.equal(context.items.length,4);
  assert.equal(context.items[0].posterUrl,'/api/attachments/1?preview=display');
  assert.equal(context.items[1].trigger, undefined, "A shared URL must stay associated with the correct message");
  assert.equal(context.items[2].trigger,trigger);
  assert.equal(rowLookups, 1, "Each mounted item needs only one DOM row lookup");
  assert.equal(context.items[3].providerId,'gif-id');
});

test('gallery lookup stays linear when many messages share the same media URL', () => {
  let rowLookups = 0, posterLookups = 0;
  const media = { url: 'https://giphy.test/full', kind: 'gif' };
  const messages = Array.from({ length: 240 }, (_, index) => ({ id: index + 1, media }));
  const triggers = messages.map(({ id }) => ({
    dataset: { mediaUrl: media.url, mediaKind: 'gif' }, querySelector: () => { posterLookups++; return null; },
    closest(selector) {
      if (selector !== '.message-row') return null;
      rowLookups++;
      return { dataset: { messageId: String(id) } };
    },
  }));
  const context = createMediaContext({ messageArea: { querySelectorAll: () => triggers },
    getMessages: () => messages, tr: text => text });
  vm.runInContext(gallerySource + 'globalThis.items = window.TaktMediaGallery(globalThis).mediaItemsInConversation();', context);
  assert.deepEqual(Array.from(context.items, item => item.trigger), triggers);
  assert.equal(rowLookups, messages.length);
  assert.equal(posterLookups, 0);
});

test('only a selected Cosmos theme eagerly loads its original panorama', () => {
  const boot = readFileSync(new URL('../static/js/boot.js',import.meta.url),'utf8');
  for (const theme of ['dark','light','graphite','cosmos']) {
    const preloads=[];
    const context=createMediaContext({localStorage:{getItem:key=>key==='takt.theme'?theme:null},
      document:{documentElement:{dataset:{}},currentScript:{dataset:{cosmosImage:'/sky.jpg'}},
        head:{append:node=>preloads.push(node)},createElement:()=>({}),addEventListener(){}},window:{setTimeout(){}}});
    vm.runInContext(boot,context);
    assert.equal(preloads.length,theme==='cosmos'?1:0);
    if (theme==='cosmos') assert.deepEqual(preloads[0],{rel:'preload',as:'image',href:'/sky.jpg',fetchPriority:'high'});
  }
});

test('unchanged dates retain their elements without any layout measurement', () => {
  let reads = 0;
  const node = (day = '', id = '') => ({
    dateTime: day, dataset: {messageId:id}, textContent: '', attributes: {}, parentNode: null,
    style: {values: new Map(), setProperty(k,v) {this.values.set(k,v);}, removeProperty(k) {this.values.delete(k);}},
    setAttribute(k,v) {this.attributes[k]=v;}, getAttribute(k) {return this.attributes[k];},
    get scrollWidth() {reads++; return this.textContent.length * 7 + 20;},
    get nextSibling() {return this.parentNode ? area.children[area.children.indexOf(this)+1] || null : null;},
    remove() {area.children.splice(area.children.indexOf(this),1); this.parentNode=null;},
  });
  const rows=[node('', '1'),node('', '2'),node('', '3')];
  const area={children:rows.slice(), querySelectorAll(selector) {return this.children.filter(n=>selector==='.date-divider' ? n.dateTime : n.dataset.messageId);},
    insertBefore(n,before) {if(n.parentNode)n.remove();this.children.splice(this.children.indexOf(before),0,n);n.parentNode=this;},
  };
  rows.forEach(r=>r.parentNode=area);
  const indicator=node();
  const context=createMediaContext({messageArea:area, dateScrollIndicator:indicator, currentLocale:'ru',
    calendarDateKey:v=>new Date(v).toISOString().slice(0,10), formatConversationDate:v=>v.toISOString().slice(0,10),
    Intl,Date, make:(_tag,_class,text)=>{const n=node();n.textContent=text;return n;},
    document:{fonts:{status:'loaded'},createElement:()=>({getContext:()=>null})},window:{requestAnimationFrame:fn=>fn()},
  });
  vm.runInContext(datesSource, context);
  context.sync = context.window.TaktConversationDates({
    messageArea: area, dateScrollIndicator: indicator, getLocale: () => context.currentLocale,
    calendarDateKey: context.calendarDateKey, formatConversationDate: context.formatConversationDate, make: context.make,
  }).syncConversationDateDividers;
  const messages=[{id:1,created_at:'2026-09-01T12:00:00Z'},{id:2,created_at:'2026-09-01T13:00:00Z'},{id:3,created_at:'2026-09-02T12:00:00Z'}];
  context.sync(messages);
  const first=area.querySelectorAll('.date-divider');
  assert.equal(first.length,2);
  const measured=reads;
  context.sync(messages);
  assert.deepEqual(area.querySelectorAll('.date-divider'),first);
  assert.equal(reads,measured,'receipt updates must not measure unchanged date labels');
  assert.equal(measured,0,'date widths should be intrinsic from the first render');
  context.sync(messages.slice(2));
  assert.equal(area.querySelectorAll('.date-divider').length,1);
  // Server ID order can revisit a date, for example after a delayed album send.
  const revisited = [messages[0], messages[2], messages[1]];
  context.sync(revisited);
  const dividers = area.querySelectorAll('.date-divider');
  assert.equal(dividers.length, 3);
  context.sync(revisited);
  assert.deepEqual(area.querySelectorAll('.date-divider'), dividers);
  context.sync([]);
  assert.equal(area.querySelectorAll('.date-divider').length, 0);
});

test('compact phones mount two history chunks without shrinking the page or changing taller and desktop layouts', () => {
  const timeline = readFileSync(new URL('../static/js/conversation-timeline.js', import.meta.url), 'utf8');
  for (const [width, height, mobile, expected] of [[320, 640, true, 36], [390, 844, true, 36],
    [844, 390, true, 36], [768, 1024, true, 48], [1280, 800, false, 72]]) {
    const window = {innerWidth: width, innerHeight: height};
    const limits = [];
    for (const part of ['HistoryControls', 'Dates', 'Window', 'Render', 'History', 'Pagination', 'Cache']) {
      window['TaktConversation' + part] = options => {
        if (part === 'Window' || part === 'Render') {
          assert.equal(options.conversationRenderChunkSize, 18);
          limits.push(options.conversationRenderLimit);
        }
        return {};
      };
    }
    vm.runInNewContext(timeline, {window});
    window.TaktConversationTimeline({mobileLayoutPreference: {matches: mobile}});
    assert.deepEqual(limits, [expected, expected]);
  }
});

test('scrolling checks only real window edges, ignoring playing media and protected editors', () => {
  const source = readFileSync(new URL('../static/js/conversation-window.js', import.meta.url), 'utf8');
  for (const limit of [36, 48, 72]) {
    const messages = Array.from({ length: 500 }, (_, index) => ({ id: index + 1 }));
    const state = { start: 100, end: 100 + limit, messages };
    const frames = [], renders = [], reads = [];
    let scans = 0;
    const window = { requestAnimationFrame: callback => frames.push(callback) };
    const row = (id, top, regular = true) => ({
      dataset: { messageId: String(id) }, top, matches: () => regular,
      getBoundingClientRect() { reads.push(id); return { top: this.top, bottom: this.top + 100 }; },
    });
    const rows = messages.slice(state.start, state.end).map(({ id }, index) => row(id, index * 100 - 900));
    const nodes = [row('protected', -5000, false), row('date', -925, false), ...rows, row('retained', 30000, false)];
    nodes.forEach((node, index) => {
      node.previousElementSibling = nodes[index - 1]; node.nextElementSibling = nodes[index + 1];
    });
    const messageArea = {
      firstElementChild: nodes[0], lastElementChild: nodes.at(-1), scrollTop: 10000,
      getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
      querySelectorAll: () => { scans++; return rows; },
      querySelector: () => rows[limit - 12],
    };
    const starts = new Map();
    vm.runInNewContext(source, { window, CSS: { escape: String } });
    const { scheduleConversationWindow } = window.TaktConversationWindow({
      messageArea, conversationWindows: new Map([[7, state]]), conversationCache: new Map([[7, { messages }]]),
      conversationRenderLimit: limit, conversationRenderChunkSize: 18, conversationRenderStart: starts,
      getActiveChatId: () => 7, getRenderedChatId: () => 7, isClosing: () => false,
      isLoadingEarlier: () => false, setLoadingEarlier() {}, renderMessages: () => renders.push(starts.get(7)),
    });
    scheduleConversationWindow(); scheduleConversationWindow();
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.deepEqual(reads, [101, 100 + limit]);
    assert.equal(scans, 0);
    rows.forEach((row, i) => { row.top = (i - limit + 12) * 100 - 10; });
    scheduleConversationWindow(); frames.shift()();
    assert.deepEqual(renders, [100 + limit - 12 - 18], 'an edge crossing must still re-center on the visible anchor');
    frames.shift()();
    state.start = 0; state.end = messages.length;
    reads.length = 0;
    scheduleConversationWindow(); frames.shift()();
    assert.deepEqual(reads, [], 'a fully mounted history needs no edge measurements');
  }
});

for (const limit of [36, 48, 72]) test('long jumps fill the ' + limit + '-row buffer across two frames', () => {
  const source = readFileSync(new URL('../static/js/conversation-window.js', import.meta.url), 'utf8');
  const messages = Array.from({length: 500}, (_, i) => ({id: i + 1}));
  const state = {start: 150, end: 150 + limit, messages, heights: new Map(messages.map(m => [String(m.id), 100]))};
  const frames = [], starts = new Map(), renders = [];
  let activeChat = 7;
  const window = {requestAnimationFrame: task => frames.push(task)};
  const area = {
    scrollHeight: 50000, clientHeight: 600, scrollTop: 60,
    getBoundingClientRect: () => ({top: 0, bottom: 600, height: 600}),
    querySelectorAll: () => messages.slice(state.start, state.end).map((_, i) => row(state.start + i)),
    querySelector: key => key === '.earlier-messages' ? null : row(Number(key.match(/data-message-id="(\d+)"/)[1]) - 1),
    get firstElementChild() {return row(state.start);},
    get lastElementChild() {return row(state.end - 1);},
  };
  const row = i => ({dataset: {messageId: String(i + 1)}, matches: () => true,
    getBoundingClientRect: () => ({top: i * 100 - area.scrollTop, bottom: (i + 1) * 100 - area.scrollTop})});
  vm.runInNewContext(source, {window, CSS: {escape: String}});
  const {scheduleConversationWindow} = window.TaktConversationWindow({
    messageArea: area, conversationWindows: new Map([[7, state]]), conversationCache: new Map([[7, {messages}]]),
    conversationRenderLimit: limit, conversationRenderChunkSize: 18, conversationRenderStart: starts,
    getActiveChatId: () => activeChat, getRenderedChatId: () => 7, isClosing: () => false, isLoadingEarlier: () => false,
    setLoadingEarlier() {}, renderMessages(payload, preserve, force, count = limit) {
      state.start = starts.get(7);
      state.end = Math.min(state.start + count, messages.length);
      renders.push([state.start, state.end]);
    },
  });
  for (const top of [60, 800, 49400, 48000]) {
    area.scrollTop = top;
    scheduleConversationWindow();
    frames.shift()();
    if (top === 60 || top === 49400) {
      const [start, end] = renders.at(-1);
      assert.equal(end - start, limit / 2);
    }
    while (frames.length) frames.shift()();
    assert.equal(area.scrollTop, top);
    assert.equal(state.end - state.start, limit);
  }
  assert.deepEqual(renders, [[0, limit / 2], [0, limit], [500 - limit / 2, 500], [500 - limit, 500]]);
  area.scrollTop = 60;
  scheduleConversationWindow();
  frames.shift()();
  activeChat = 8;
  while (frames.length) frames.shift()();
  assert.equal(renders.length, 5, 'a deferred expansion must not redraw a different conversation');

  activeChat = 7;
  area.scrollTop = 25130;
  scheduleConversationWindow();
  frames.shift()();
  const [start, end] = renders.at(-1);
  assert.equal(end - start, limit / 2, 'a jump into a middle spacer should paint the viewport first');
  assert.ok(start <= 251 && end >= 258, 'the first frame covers the complete visible range');
  while (frames.length) frames.shift()();
  assert.equal(area.scrollTop, 25130);
  assert.deepEqual(renders.at(-1), [251 - 18, 251 - 18 + limit]);

  // Slow frames should reduce the work per slice, never the final range.
  state.slowRenderUntil = Date.now() + 5000;
  for (const top of [60, 49400]) {
    area.scrollTop = top;
    const previous = renders.length;
    scheduleConversationWindow();
    while (frames.length) frames.shift()();
    assert.deepEqual(renders.slice(previous).map(([a,b])=>b-a),[limit/3,limit*2/3,limit]);
    assert.equal(area.scrollTop,top);
    assert.equal(top === 60 ? state.start : state.end, top === 60 ? 0 : messages.length);
  }
  area.scrollTop = 60;
  scheduleConversationWindow();
  frames.shift()();
  frames.shift()();
  const duringExpansion = renders.length;
  activeChat = 8;
  while (frames.length) frames.shift()();
  assert.equal(renders.length,duringExpansion);

  // A protected editor is still visible when we jump far beyond the buffer.
  activeChat = 7;
  state.start = 0;
  state.end = limit;
  state.visibleIndexes = [...Array(limit).keys(), 499];
  area.querySelectorAll = () => state.visibleIndexes.map(row);
  area.scrollTop = 49910;
  scheduleConversationWindow();
  frames.shift()();
  assert.equal(state.end, 500);
  assert.equal(state.end - state.start, limit / 3);
  while (frames.length) frames.shift()();
  assert.deepEqual(renders.at(-1), [500 - limit, 500]);
  assert.equal(area.scrollTop, 49910);
});

test('the floating date follows the current conversation without a full DOM search on each frame', () => {
  const window = {};
  vm.runInNewContext(datesSource, { window });
  let scans = 0, writes = 0, hidden = true;
  const divider = (text, top) => ({ textContent: text, dateTime: text, getAttribute: () => text, getBoundingClientRect: () => ({ top }) });
  const days = [divider('A', -200), divider('B', 0), divider('C', 200)];
  const messageArea = {
    getBoundingClientRect: () => ({ top: 0 }), getElementsByClassName: () => days,
    querySelectorAll: () => { scans++; return days; },
  };
  const dateScrollIndicator = { get hidden() { return hidden; }, set hidden(value) { writes++; hidden = value; },
    getAttribute() { return this.label; }, setAttribute(key, value) { this.label = value; } };
  const { syncConversationDateIndicator } = window.TaktConversationDates({ messageArea, dateScrollIndicator });
  syncConversationDateIndicator(); syncConversationDateIndicator();
  assert.equal(dateScrollIndicator.textContent, 'B');
  days.splice(0, days.length, divider('D', -20));
  syncConversationDateIndicator();
  assert.equal(dateScrollIndicator.label, 'D');
  days.length = 0;
  syncConversationDateIndicator();
  assert.ok(hidden);
  assert.equal(writes, 2);
  assert.equal(scans, 0);
});

// Flinging across a short page used to discard most of the target buffer
// only to rebuild the same rows on the next animation frame.
function jumpHarness({total, limit, start, cost, top, height=600, followsEnd=()=>false, hasActiveEndMotion, nextAfter, nextBefore, growth=0}) {
  const source = readFileSync(new URL('../static/js/conversation-window.js', import.meta.url), 'utf8');
  const messages = Array.from({length:total}, (_, i) => ({id:i + 1}));
  const state = {start, end: start + limit, messages, recentRowCost:cost,
    heights:new Map(messages.map(m => [String(m.id),100]))};
  const frames = [], starts = new Map(), renders = [];
  let loading = false, chat = 7, serial = 0;
  const window = {requestAnimationFrame: task => { frames.push(task); return ++serial; }};
  const row = i => ({dataset:{messageId:String(i + 1)},matches:()=>true,
    getBoundingClientRect:()=>({top:i*100-area.scrollTop, bottom:(i+1)*100-area.scrollTop})});
  const area = {scrollHeight:total*100, clientHeight:height, scrollTop:top,
    getBoundingClientRect:()=>({top:0,bottom:area.clientHeight,height:area.clientHeight}),
    querySelectorAll:()=>messages.slice(state.start,state.end).map((_, i)=>row(state.start+i)),
    querySelector:selector=>selector==='.earlier-messages' ? null : row(Number(selector.match(/data-message-id="(\d+)"/)[1])-1),
    get firstElementChild(){return row(state.start)}, get lastElementChild(){return row(state.end-1)}};
  vm.runInNewContext(source,{window,CSS:{escape:String}});
  const {scheduleConversationWindow: schedule}=window.TaktConversationWindow({
    messageArea:area,conversationWindows:new Map([[7,state]]),conversationCache:new Map([[7,{messages,next_after:nextAfter,next_before:nextBefore}]]),
    conversationRenderLimit:limit,conversationRenderChunkSize:18,conversationRenderStart:starts,
    getActiveChatId:()=>chat,getRenderedChatId:()=>chat,isClosing:()=>false,followsEnd,hasActiveEndMotion,
    isLoadingEarlier:()=>loading,setLoadingEarlier:value=>{loading=value;},
    renderMessages(payload,preserve,force,count) {
      const lo=starts.get(7),hi=lo+count;
      const reused=Math.max(0,Math.min(state.end,hi)-Math.max(state.start,lo));
      renders.push({lo,hi,added:count-reused});
      state.start=lo;state.end=hi;
      area.scrollHeight+=growth;
    },
  });
  const frame=time=>{ assert.ok(frames.length); frames.shift()(time); };
  const flush=()=>{ let left=50;while(frames.length){assert.ok(left--);frame();}assert.equal(loading,false); };
  return {schedule,frame,flush,state,area,renders,leave:()=>{chat=9;}};
}

test('window expansion cannot cancel native arrival scrolling and resumes on user input',()=>{
  let moving=true;
  const h=jumpHarness({total:100,limit:36,start:64,cost:0,top:6570,
    hasActiveEndMotion:id=>id===7 && moving,followsEnd:()=>moving});
  h.schedule();h.flush();
  assert.deepEqual(h.renders,[]);
  moving=false;
  h.schedule();h.flush();
  assert.ok(h.state.start<64);
  assert.equal(h.area.scrollTop,6570);
});

test('replacing a bottom spacer preserves the live edge and respects a detached reading anchor',()=>{
  for (const [following,nextAfter,remaining,pinned] of [
    [true,null,0,true],[true,null,2,true],[true,null,3,false],[false,null,0,false],[true,101,0,false],
  ]) {
    const top=9400-remaining;
    const h=jumpHarness({total:100,limit:36,start:60,cost:0,top,growth:8,followsEnd:()=>following,nextAfter});
    h.schedule();h.flush();
    assert.equal(h.state.end,100);
    assert.equal(h.area.scrollTop,pinned ? 9408 : top);
  }
});

test('successive tail measurements stop following immediately when the reader scrolls away',()=>{
  for (const released of [false,true]) {
    let following=true;
    const h=jumpHarness({total:500,limit:36,start:0,cost:8,top:49400,growth:4,followsEnd:()=>following});
    h.schedule();h.frame();
    assert.equal(h.area.scrollTop,49404);
    if (released) {following=false;h.area.scrollTop-=100;}
    h.flush();
    assert.ok(h.renders.length>1);
    assert.equal(h.area.scrollTop,released ? 49304 : h.area.scrollHeight-h.area.clientHeight);
  }
});

test('jumping between overlapping history windows mounts only the missing edge',()=>{
  const h=jumpHarness({total:81,limit:72,start:0,cost:2,top:7500});
  h.schedule();h.flush();
  assert.deepEqual(h.renders,[{lo:9,hi:81,added:9}]);
  h.area.scrollTop=60;h.schedule();h.flush();
  assert.deepEqual(h.renders.at(-1),{lo:0,hi:72,added:9});
  assert.equal(h.renders.length,2);
});

test('overscan yields when a history page already filled this frame, but never defers a blank spacer',()=>{
  const h=jumpHarness({total:500,limit:36,start:150,cost:8,top:15060});
  h.state.lastHistoryPaint=120;
  h.schedule();h.frame(100);
  assert.equal(h.renders.length,0);
  h.frame(130);
  assert.equal(h.renders.length,1);
  h.flush();
  h.state.lastHistoryPaint=180;
  h.area.scrollTop=60;
  h.schedule();h.frame(170);
  assert.equal(h.state.start,0);
  h.flush();
});

test('expensive history fills the viewport first, then grows in bounded steps and yields to a second jump',()=>{
  for(const limit of [36,48,72]) {
    const h=jumpHarness({total:500,limit,start:150,cost:5,top:60});
    h.schedule();h.frame();
    assert.ok(h.state.start===0 && h.state.end>=7 && h.state.end<=12);
    h.flush();
    assert.equal(h.state.end,limit);
    assert.ok(h.renders.slice(1).every(r=>r.added<=5));
    h.area.scrollTop=49400;h.schedule();h.frame();
    assert.equal(h.state.end,500);
    const n=h.renders.length;
    h.area.scrollTop=60;h.schedule();h.flush();
    assert.equal(h.state.start,0);
    assert.equal(h.state.end,limit);
    assert.equal(h.area.scrollTop,60);
    assert.ok(h.renders.slice(n).every(r=>r.hi<=limit),'no more work at the abandoned end of the list');
    h.area.scrollTop=25130;h.schedule();h.frame();
    assert.ok(h.state.start<=251 && h.state.end>=258);
    h.flush();
    assert.equal(h.area.scrollTop,25130);
    assert.deepEqual([h.state.start,h.state.end],[251-18,251-18+limit]);
    h.area.scrollTop=49400;h.schedule();h.frame();
    const atExit=h.renders.length;h.leave();h.flush();assert.equal(h.renders.length,atExit);
  }
});

test('costly measured rows keep a viewport-sized buffer and leave room to scroll in either direction',()=>{
  const h=jumpHarness({total:500,limit:72,start:0,cost:5,top:24900});
  h.state.typicalHeight=100;
  h.schedule();h.flush();
  const {start,end}=h.state;
  assert.ok(end-start<=30);
  assert.ok(start<=243 && end>=262);
  assert.equal(h.area.scrollTop,24900);
  const n=h.renders.length;
  h.schedule();h.flush();
  assert.equal(h.renders.length,n,'a settled window should not render again');
  h.area.scrollTop=49400;h.schedule();h.flush();
  assert.equal(h.state.end,500);
  assert.ok(h.state.end-h.state.start<=30);
});

test('a slow chat reduces overscan at the oldest edge but keeps recent messages for editing', () => {
  const h = jumpHarness({total:500, limit:36, start:150, cost:5, top:60});
  h.state.typicalHeight = 80;
  h.schedule(); h.frame();
  assert.ok(h.renders[0].added < 16);
  h.flush();
  assert.equal(h.state.start, 0);
  assert.ok(h.state.end >= 15 && h.state.end <= 22);
  const hops = h.renders.length;
  h.area.scrollTop = 49400; h.schedule(); h.frame();
  assert.ok(h.renders[hops].added < 16);
  h.flush();
  assert.equal(h.state.end, 500);
  assert.ok(500 - h.state.start >= 28 && 500 - h.state.start <= 36);
});

test('a jump to earlier history prioritizes the preceding page once the viewport is covered',()=>{
  const jump=()=>{
    const h=jumpHarness({total:500,limit:36,start:150,cost:8,top:60,nextBefore:100});
    Object.assign(h.state,{typicalHeight:72,rowSpacing:100});
    h.schedule();h.frame();
    return h;
  };
  const h=jump();
  h.flush();
  assert.equal(h.renders.length,1);
  assert.equal(h.state.start,0);
  assert.equal(h.state.prependLimit,h.state.end+h.state.prependCount);
  assert.ok(h.state.end*100>=h.area.clientHeight+h.area.scrollTop);
  h.area.scrollTop=300;
  h.schedule();h.flush();
  assert.ok(h.renders.length>1,'scrolling back down must resume overscan');
  const reversed=jump();
  reversed.area.scrollTop=175;
  reversed.flush();
  assert.ok(reversed.renders.length>1);
  const resized=jump();
  resized.area.clientHeight=840;
  resized.flush();
  assert.ok(resized.state.end*100>=900,'never leave a blank slice after resize');
});

test('a costly measured history keeps a full viewport while limiting the next prepend',()=>{
  for (const height of [600,970]) {
    const h=jumpHarness({total:500,limit:36,start:150,cost:8,top:60,height});
    h.state.typicalHeight=72;
    h.state.rowSpacing=100;
    h.state.heights.clear();
    h.schedule();h.frame();
    assert.equal(h.state.start,0);
    const viewport=Math.ceil(height/100);
    assert.ok(h.state.end>=viewport+1 && h.state.end<=viewport+3);
    h.flush();
    assert.equal(h.state.prependCount,4);
    assert.ok(h.state.prependLimit>=h.state.end-h.state.start+h.state.prependCount,
      'a page prepend must keep the mounted lower edge of the top window');
    assert.ok(h.state.prependLimit>=h.state.prependCount+viewport+1);
    assert.ok(h.state.prependLimit<18+viewport);
    h.area.scrollTop=50000-height;
    h.schedule();h.frame();
    assert.equal(h.state.end,500);
    assert.ok(h.state.end-h.state.start>=viewport);
    h.flush();
    assert.ok(h.state.end-h.state.start>=Math.ceil(height/40)+2);
    assert.equal(h.area.scrollTop,50000-height);
  }
});

test('only a measured live edge at the current width can trim excess rows above the viewport',()=>{
  const tail=(change=()=>{})=>{
    const h=jumpHarness({total:500,limit:36,start:0,cost:8,top:49300,height:700});
    h.area.clientWidth=390;
    Object.assign(h.state,{width:390,typicalHeight:72,rowSpacing:100});
    change(h);
    h.schedule();h.frame();h.flush();
    assert.equal(h.area.scrollTop,49300);
    assert.equal(h.state.end,500);
    return h.state.end-h.state.start;
  };
  const full=Math.ceil(700/40)+2;
  const measured=tail();
  assert.ok(measured>=15 && measured<full,'a measured tail keeps over two screens of rows');
  assert.equal(tail(h=>h.state.heights.delete('493')),full,'unknown height');
  assert.equal(tail(h=>h.area.clientWidth=680),full,'a changed viewport invalidates the estimate');
  assert.equal(tail(h=>{
    for(let i=480;i<=500;i++)h.state.heights.set(String(i),40);
    h.state.heights.set('500',1600);
  }),full,'a single very tall photo must not collapse the reserve for short replies');
});
