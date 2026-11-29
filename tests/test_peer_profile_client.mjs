import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=messengerAssemblySource;
const viewer=readFileSync(new URL('../static/js/media-viewer.js',import.meta.url),'utf8');
const profile=readFileSync(new URL('../static/js/peer-profile.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const html=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const section=(start,end,code=source)=>{const first=code.indexOf(start);assert.ok(first>=0,`Missing ${start}`);const last=code.indexOf(end,first);assert.ok(last>first,`Missing ${end}`);return code.slice(first,last);};
function geometry(){const context=vm.createContext({});vm.runInContext(`${section('  const peerProfilePanelGeometry =','  const positionPeerProfilePanel =',profile)} globalThis.rect=peerProfilePanelGeometry;`,context);return context.rect;}

test('peer profile alone is a glass drawer and keeps all existing identity and safety controls',()=>{
  assert.match(css,/dialog\.peer-profile-dialog\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/);
  assert.match(css,/\.peer-profile-dialog::backdrop\s*\{[^}]*background:\s*transparent;[^}]*backdrop-filter:\s*none;/);
  assert.match(css,/\.peer-profile-dialog\s*>\s*\.peer-profile-shell\s*\{[^}]*position:\s*absolute;[^}]*background:\s*color-mix/);
  assert.match(html,/class="peer-profile-cover"/);
  for(const binding of ['data-peer-profile-name','data-peer-profile-display-name','data-peer-profile-avatar','data-peer-profile-username','data-peer-profile-presence','data-peer-profile-bio','data-peer-shared-materials','data-peer-block-action'])assert.ok(html.includes(binding),binding);
  assert.match(html,/data-peer-profile-results/);
  assert.match(html,/data-peer-profile-kind="media"/);
});

test('desktop profile is anchored inside the existing chat without changing its rectangle',()=>{
  const rect=geometry(),chat=Object.freeze({left:400,top:40,right:1400,bottom:860,width:1000,height:820});
  const output=rect(chat,{width:1440,height:900});
  assert.deepEqual(JSON.parse(JSON.stringify(output)),{left:1028,top:52,width:360,height:796});
  assert.equal(chat.left,400);assert.equal(chat.width,1000);
});

test('profile respects a small viewport, keyboard and visual viewport offsets',()=>{
  const rect=geometry();
  for(const viewport of [{width:320,height:720},{width:390,height:310},{width:667,height:375},{width:180,height:240,offsetLeft:90,offsetTop:45}]){
    const output=rect(null,viewport),left=(viewport.offsetLeft||0),top=(viewport.offsetTop||0);
    assert.ok(output.left>=left+8);assert.ok(output.top>=top+8);
    assert.ok(output.left+output.width<=left+viewport.width-8);
    assert.ok(output.top+output.height<=top+viewport.height-8);
  }
});

test('a hidden or offscreen mobile chat never places the profile outside the viewport',()=>{
  const rect=geometry();
  const output=rect({left:390,top:0,right:780,bottom:844,width:390,height:844},{width:390,height:844});
  assert.deepEqual(JSON.parse(JSON.stringify(output)),{left:22,top:8,width:360,height:828});
});

function previewHarness(){
  const requests=[],items=[],attributes=new Map(),status={},retry={},tabs=['media','files','links'].map(kind=>({dataset:{peerProfileKind:kind},setAttribute(){}}));
  const owner={userId:1,peerId:2,chatId:7,kind:'media',controller:null};
  const context=vm.createContext({AbortController,peerProfilePreview:owner,peerProfilePreviewRevision:0,
    peerProfileDialog:{open:true,querySelectorAll:()=>tabs},serverState:{current_user:{id:1}},
    peerProfileResults:{dataset:{},get children(){return items;},get childElementCount(){return items.length;},classList:{toggle(){}},setAttribute(key,value){attributes.set(key,value);},removeAttribute(key){attributes.delete(key);},replaceChildren(...next){items.splice(0,items.length,...next);},append(...next){items.push(...next);}},
    peerProfileStatus:status,peerProfileRetry:retry,tr:ru=>ru,window:{setTimeout(){return 1;},clearTimeout(){}},
    peerProfileWarm:null,peerProfileCacheEpoch:0,conversationCache:new Map(),cachedPeerProfilePage:()=>null,rememberPeerProfilePage(){},peerProfilePageKey:(chat,kind)=>`${chat}:${kind}`,
    sharedAttachments:message=>message.attachments||[],renderSharedItems:message=>(message.attachments?.length?message.attachments:[message]).map(item=>({...item,dataset:{sharedPreviewKey:String(item.id)}})),
    requestJson:(url,options)=>new Promise((resolve,reject)=>requests.push({url,options,resolve,reject})),
  });
  context.getState = () => context.serverState;
  vm.runInContext(`${section('  const resetPeerProfilePreview =','  const startPeerProfilePreview =',profile)} globalThis.load=loadPeerProfilePreview;globalThis.reset=resetPeerProfilePreview;`,context);
  return{context,owner,requests,items,attributes,status,retry};
}

test('profile preview is bounded to six actual media items even for a large album',async()=>{
  const h=previewHarness(),pending=h.context.load();assert.match(h.requests[0].url,/chats\/7\/shared\?kind=media&limit=6$/);
  h.requests[0].resolve({messages:[{id:10,attachments:Array.from({length:10},(_,id)=>({id}))},{id:9,attachments:[{id:20}]}]});await pending;
  assert.equal(h.items.length,6);assert.deepEqual(h.items.map(item=>item.id),[0,1,2,3,4,5]);assert.equal(h.attributes.has('aria-busy'),false);
});

test('late preview from another category cannot replace the current profile tab',async()=>{
  const h=previewHarness(),first=h.context.load();h.owner.kind='links';const second=h.context.load();assert.equal(h.requests[0].options.signal.aborted,true);
  h.requests[1].resolve({messages:[{id:9}]});await second;h.requests[0].resolve({messages:[{id:10}]});await first;
  assert.deepEqual(h.items.map(item=>item.id),[9]);assert.equal(h.attributes.get('aria-labelledby'),'peer-profile-tab-links');
});

test('late profile data is discarded after close and after switching accounts',async()=>{
  for(const action of ['close','account','reset']){
    const h=previewHarness(),pending=h.context.load();
    if(action==='close')h.context.peerProfileDialog.open=false;
    if(action==='account')h.context.serverState.current_user.id=2;
    if(action==='reset')h.context.reset(true);
    h.requests[0].resolve({messages:[{id:10}]});await pending;assert.equal(h.items.length,0,action);
    if(action==='reset')assert.equal(h.requests[0].options.signal.aborted,true);
  }
});

test('a new profile owns its preview independently of an older pending request',async()=>{
  const h=previewHarness(),first=h.context.load();h.context.reset(true);h.context.peerProfilePreview={userId:1,peerId:3,chatId:8,kind:'media'};
  const second=h.context.load();h.requests[0].resolve({messages:[{id:10}]});await first;assert.equal(h.items.length,0);
  assert.equal(h.attributes.has('aria-busy'),true,'The old request cannot clear the new loading state');
  h.requests[1].resolve({messages:[{id:20}]});await second;assert.deepEqual(h.items.map(item=>item.id),[20]);
});

test('a profile media failure retains a working retry instead of blocking the profile',async()=>{
  const h=previewHarness(),first=h.context.load();h.requests[0].reject(new Error('network'));await first;
  assert.equal(h.retry.hidden,false);assert.match(h.status.textContent,/Не удалось/);assert.equal(h.attributes.has('aria-busy'),false);
  const second=h.context.load();h.requests[1].resolve({messages:[{id:11}]});await second;assert.equal(h.retry.hidden,true);assert.deepEqual(h.items.map(item=>item.id),[11]);
});

test('profile thumbnails open their own gallery without replacing normal conversation gallery behavior',()=>{
  for(const inProfile of [false,true]){
    const trigger={closest:selector=>inProfile&&selector.includes('[data-peer-profile-results]')?{}:null};
    const item={trigger,url:'photo.png'};
    const context=vm.createContext({mediaViewer:{open:false,dataset:{}},viewerItems:[],viewerIndex:-1,viewerPointerStart:null,viewerSuppressClick:false,
      mediaItemsIn:()=>[item],mediaItemsInConversation:()=>[item],stopInlinePlayback(){},document:{body:{classList:{add(){}}}},
      openAppDialog(dialog){dialog.open=true;},syncCosmosAnimation(){},renderMediaViewer(){},
    });
    vm.runInContext(`${section('  const openMediaViewer =','  const openStandaloneMedia =',viewer)} globalThis.open=openMediaViewer;`,context);context.open(trigger);
    assert.equal(context.mediaViewer.open,true);assert.equal(context.viewerItems[context.viewerIndex].trigger,trigger);assert.equal(context.viewerIndex,0);
  }
});

test('draft photo preview keeps the open image and releases a rejected object URL', () => {
  const revoked = [];
  const context = vm.createContext({
    mediaViewer: { open: false, dataset: {} }, viewerItems: [], viewerIndex: -1,
    viewerPointerStart: null, viewerSuppressClick: false,
    URL: { revokeObjectURL: url => revoked.push(url) }, isAvatarImage: url => url.startsWith('blob:'),
    document: { body: { classList: { add() {} } } }, openAppDialog: dialog => { dialog.open = true; },
    syncCosmosAnimation() {}, renderMediaViewer() {},
  });
  vm.runInContext(`${section('  const openStandaloneMedia =', '  const navigateMediaViewer =', viewer)}
    globalThis.open = openStandaloneMedia;`, context);
  context.open({ url: 'blob:current', ownsUrl: true });
  context.open({ url: 'blob:duplicate', ownsUrl: true });
  assert.equal(context.viewerItems[0].ownedPreviewUrl, 'blob:current');
  assert.deepEqual(revoked, ['blob:duplicate']);
});

function pageCacheHarness(){
  const requests=[],images=[];
  const context=vm.createContext({AbortController,peerProfilePages:new Map(),peerProfileWarm:null,peerProfileCacheEpoch:0,
    peerProfileDialog:{open:false},peerProfilePreview:null,serverState:{current_user:{id:1},chats:[{id:7,last_message_id:20}]},
    window:{setTimeout:()=>1,clearTimeout(){}},requestJson:(url,options)=>new Promise(resolve=>requests.push({url,options,resolve})),
    sharedAttachments:message=>message.attachments||[],attachmentPreviewUrl:item=>`${item.url}?preview=thumb`,cachedMediaPreview:()=>null,
    Image:class{decoding='';addEventListener(){}},readyMediaPreviewEpoch:0,rememberMediaPreview(){},loadImageSource:(_image,url)=>images.push(url),
  });
  context.getState = () => context.serverState;
  context.getMediaPreviewEpoch = () => context.readyMediaPreviewEpoch;
  vm.runInContext(`${section('  const peerProfilePageKey =','  const resetPeerProfilePreview =',profile)}globalThis.cache={get:cachedPeerProfilePage,put:rememberPeerProfilePage,warm:warmPeerProfilePreview,invalidate:invalidatePeerProfilePages};`,context);
  return{context,requests,images};
}

test('prepared profile pages are scoped to account and chat version and bounded in memory',()=>{
  const h=pageCacheHarness(),payload={messages:[{id:20}]};h.context.cache.put(7,'media',payload);assert.equal(h.context.cache.get(7,'media'),payload);
  h.context.serverState.current_user.id=2;assert.equal(h.context.cache.get(7,'media'),null);h.context.serverState.current_user.id=1;
  h.context.serverState.chats[0].last_message_id=21;assert.equal(h.context.cache.get(7,'media'),null);
  for(let i=1;i<=30;i++)h.context.cache.put(i,'media',payload);assert.equal(h.context.peerProfilePages.size,12);
  h.context.cache.invalidate();assert.equal(h.context.peerProfilePages.size,0);
});

test('warming coalesces requests, downloads only six tiny previews, and ignores unrelated chat changes',async()=>{
  const h=pageCacheHarness(),first=h.context.cache.warm(7),second=h.context.cache.warm(7);assert.equal(first,second);assert.equal(h.requests.length,1);
  h.context.cache.invalidate(8);assert.equal(h.requests[0].options.signal.aborted,false);
  h.requests[0].resolve({messages:[{id:20,attachments:Array.from({length:12},(_,i)=>({url:`/api/attachments/${i+1}`}))}]});await first;
  assert.equal(h.images.length,6);assert.ok(h.images.every(url=>url.endsWith('preview=thumb')));assert.ok(h.context.cache.get(7,'media'));
  await h.context.cache.warm(7);assert.equal(h.requests.length,1,'An already prepared page is reused');
});

test('an authentication reset cancels warm requests and rejects late pages even for the same account',async()=>{
  const h=pageCacheHarness(),first=h.context.cache.warm(7);h.context.cache.invalidate();assert.equal(h.requests[0].options.signal.aborted,true);
  h.requests[0].resolve({messages:[{id:20}]});await first;assert.equal(h.context.cache.get(7,'media'),null);assert.equal(h.images.length,0);
});
