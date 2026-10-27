import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
function setup(){
  let now=0;const loads=[];
  class Image {constructor(){this.dataset={};}addEventListener(){}}
  const context=vm.createContext({Image,Date:{now:()=>now},URL,location:{href:'https://takt.test/'},
    document:{createElement:()=>new Image()},previewableAttachmentKind:()=> 'image',
    loadImageSource:(image,url)=>{loads.push(url);image.src=url;}});
  const start=source.indexOf('  const attachmentPreviewUrl =');
  vm.runInContext(source.slice(start,source.indexOf('  const prepareVideoThumbnail =',start))+
    'globalThis.api={rememberMediaPreview,cachedMediaPreview,clearReadyMediaPreviews,attachmentPreviewImage};',context);
  return {api:context.api,loads,tick:(hours=25)=>now+=hours*3600000};
}
test('warm cards start with the clear preview and retain no message DOM node',()=>{
  const {api,loads}=setup(),url='https://takt.test/api/attachments/1?preview=display';
  const node={naturalWidth:960,naturalHeight:540};
  api.rememberMediaPreview(url,node,0);
  assert.notEqual(api.cachedMediaPreview(url),node);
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
