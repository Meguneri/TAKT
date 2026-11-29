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

test('snapshot retention avoids cloning every conversation below its limit and still prunes the oldest', async()=>{
  for(const count of [2,7]) {
    const deleted=[],puts=[];let fullReads=0;
    const records=Array.from({length:count},(_,index)=>({key:`1:${index+1}`,updatedAt:index}));
    const index={count:()=>Promise.resolve(count),getAll:()=>{fullReads++;return Promise.resolve(records);}};
    const store={put:record=>puts.push(record),delete:key=>deleted.push(key),index:()=>index};
    const db={transaction:()=>({objectStore:()=>store,addEventListener:(type,callback)=>{if(type==='complete')queueMicrotask(callback);}})};
    const context=createMediaContext({serverState:{current_user:{id:1}},conversationCacheLimit:6,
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
  const stores={snapshots:{index:()=>({getAll:()=>Promise.resolve([{chatId:2,payload}])})},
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

test('unchanged dates retain their elements and equal widths without another layout measurement', () => {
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
  assert.equal(first[0].style.values.get('--date-divider-inline-size'),first[1].style.values.get('--date-divider-inline-size'));
  assert.equal(indicator.style.values.get('--date-divider-inline-size'),first[0].style.values.get('--date-divider-inline-size'));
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
