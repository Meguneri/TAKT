import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { imageSources, mediaPreviews } from './helpers/image-context.mjs';
function setup(){
  let now=0;const loads=[];
  class Image {constructor(){this.dataset={};}addEventListener(){}}
  const context=vm.createContext({window:{},queueMicrotask,Image,Date:{now:()=>now},URL,location:{href:'https://takt.test/'},
    document:{createElement:()=>new Image()},previewableAttachmentKind:type=>type.startsWith('video')?'video':'image',
    loadImageSource:(image,url)=>{loads.push(url);image.src=url;}});
  vm.runInContext(imageSources + mediaPreviews, context);
  context.api = context.window.TaktMediaPreviews({
    ...context.window.TaktImageSources,
    loadImageSource: context.loadImageSource,
    previewableAttachmentKind: context.previewableAttachmentKind,
    recordUiMetric: context.recordUiMetric,
  });
  return {api:context.api,loads,tick:(hours=25)=>now+=hours*3600000};
}
test('warm cards start with the clear preview and retain no message DOM node',()=>{
  const {api,loads}=setup(),url='https://takt.test/api/attachments/1?preview=display';
  const node={naturalWidth:960,naturalHeight:540};
  api.rememberMediaPreview(url,node,0);
  assert.notEqual(api.cachedMediaPreview(url),node);
  const deferred = api.cachedMediaPreview(url);
  assert.equal(deferred.loading,'lazy');
  deferred.complete = false;
  api.rememberMediaPreview(url, node, 0);
  const retained = api.cachedMediaPreview(url);
  assert.notEqual(retained,deferred,'A new visible load gets a fresh opportunity to share its decoded frame');
  Object.assign(retained,node,{complete:true});
  api.rememberMediaPreview(url, { ...node }, 0);
  assert.equal(api.cachedMediaPreview(url), retained, 'A repeated load keeps the existing cached image');
  retained.complete = true;
  retained.naturalWidth = 0;
  api.rememberMediaPreview(url, node, 0);
  assert.notEqual(api.cachedMediaPreview(url), retained, 'A failed cache image is replaced after a successful visible load');
  api.attachmentPreviewImage({url:'/api/attachments/1',content_type:'image/png'},'display');
  assert.equal(loads[0],url);
});
test('preview cache evicts least recently used images within its decoded byte budget',()=>{
  const {api}=setup(),node={naturalWidth:960,naturalHeight:960};
  for(let i=0;i<4;i++)api.rememberMediaPreview(String(i),node,0);
  api.cachedMediaPreview('0');api.rememberMediaPreview('4',node,0);
  assert.equal(api.cachedMediaPreview('1'),null);
  assert.ok(api.cachedMediaPreview('0'));
});
test('expired previews and late loads from a previous session are not reused',()=>{
  const {api,tick}=setup(),node={naturalWidth:960,naturalHeight:540};
  api.rememberMediaPreview('a',node,0);tick();assert.equal(api.cachedMediaPreview('a'),null);
  api.rememberMediaPreview('b',node,0);api.clearReadyMediaPreviews();
  api.rememberMediaPreview('late',node,0);
  assert.equal(api.cachedMediaPreview('b'),null);assert.equal(api.cachedMediaPreview('late'),null);
});

test('an overnight return reuses the clear preview without a thumbnail round trip',()=>{
  const {api,loads,tick}=setup(),url='https://takt.test/api/attachments/1?preview=display';
  api.rememberMediaPreview(url,{naturalWidth:960,naturalHeight:540},0);
  tick(12);
  api.attachmentPreviewImage({url:'/api/attachments/1',content_type:'image/png'},'display');
  assert.equal(loads[0],url);
});

test('temporary outbox Blob previews do not occupy the persistent decoded cache',()=>{
  const {api}=setup(),url='blob:temporary-outbox';
  api.rememberMediaPreview(url,{naturalWidth:1280,naturalHeight:960},0);
  assert.equal(api.cachedMediaPreview(url),null);
});

for (const kind of ['image','video']) test('remounting a decoded '+kind+' tile immediately paints a warm frame',()=>{
  const {api,loads}=setup();
  const url='https://takt.test/api/attachments/8?preview=display';
  const node={naturalWidth:960,naturalHeight:540};
  api.rememberMediaPreview(url,node,0);
  const cached=api.cachedMediaPreview(url);
  Object.assign(cached,node,{complete:true});
  let visible;
  const frame=api.attachmentPreviewImage({url:'/api/attachments/8',content_type:kind==='video'?'video/mp4':'image/jpeg'},'display',image=>visible=image);
  assert.equal(frame,cached);
  assert.equal(visible,frame);
  assert.equal(loads.length,0);
  assert.notEqual(api.cachedMediaPreview(url),frame,'the cache must never hold a mounted row');
  assert.equal(api.cachedMediaPreview(url).loading,'lazy','Replenishing the cache must not force another transfer');
});

test('a scroll back through large previews can immediately use a small cached poster',()=>{
  const {api,loads}=setup();
  const url='https://takt.test/api/attachments/1?preview=thumb';
  const small={naturalWidth:160,naturalHeight:120};
  api.rememberMediaPreview(url,small,0);
  const cached=Object.assign(api.cachedMediaPreview(url),small,{complete:true});
  for(let i=1;i<=5;i++)api.rememberMediaPreview('https://takt.test/api/attachments/'+i+'?preview=display',{naturalWidth:1280,naturalHeight:1280},0);
  assert.ok(api.getMediaPreviewBytes()<=16*1024*1024);
  assert.equal(api.cachedMediaPreview(url.replace('thumb','display')),null);
  let ready;
  const frame=api.attachmentPreviewImage({url:'/api/attachments/1',content_type:'video/mp4'},'display',img=>ready=img);
  assert.equal(ready,cached);
  assert.equal(frame.dataset.previewQuality,'thumb');
  assert.equal(loads.length,0);
  frame.isConnected=false;
});

test('failed detached frames release their bytes and cannot mask the thumbnail',()=>{
  const {api}=setup();
  api.rememberMediaPreview('test',{naturalWidth:10,naturalHeight:10},0);
  Object.assign(api.cachedMediaPreview('test'),{complete:true,naturalWidth:0});
  assert.equal(api.cachedMediaPreview('test'),null);
  assert.equal(api.getMediaPreviewBytes(),0);
});

test('an evicted no-store preview can hand off the released sharp frame exactly once',()=>{
  for (const state of ['failed','loading','mounted','parented','stale','different','fading','cleared']) {
    const {api,tick}=setup(),url='https://takt.test/api/attachments/8?preview=display';
    const frame={src:url,complete:true,naturalWidth:960,naturalHeight:540,dataset:{previewQuality:'display'},
      isConnected:state==='mounted',parentNode:state==='parented'?{}:null,classList:{contains:()=>state==='fading'}};
    api.rememberMediaPreview(url,frame,0,true);
    const copy=api.cachedMediaPreview(url);
    Object.assign(copy,{complete:state!=='loading',naturalWidth:0});
    if(state==='stale')tick();
    if(state==='different')frame.src='https://takt.test/other';
    if(state==='cleared')api.clearReadyMediaPreviews();
    const ready=api.takeMediaPreview(url);
    assert.equal(ready,['failed','loading'].includes(state)?frame:null,state);
    assert.equal(api.takeMediaPreview(url),null,state+' cannot reuse a handed-off frame');
  }
});
