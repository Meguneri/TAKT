import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/media-viewer.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const start=source.indexOf('    if (!isVideo && item.previewUrl && item.previewUrl !== item.url) {');
const end=source.indexOf('\n  };\n\n  const { downloadViewerMedia }',start);
assert.ok(start>0 && end>start,'Viewer upgrade section must exist');
const upgrade=source.slice(start,end);
const tick=()=>new Promise(setImmediate);

function harness({kind='image',url='/api/attachments/99',decode='pending',isVideo=false,previewUrl='/api/attachments/99?preview=display'}={}) {
  const images=[],requests=[];
  let resolveDecode,rejectDecode,decodeCalls=0;
  const decoded=new Promise((resolve,reject)=>{resolveDecode=resolve;rejectDecode=reject;});
  class FakeImage {
    constructor() {
      this.listeners={};images.push(this);
      if(decode!=='unsupported') this.decode=()=>{decodeCalls++;return decode==='reject'?Promise.reject(new Error('decoder unavailable')):decoded;};
    }
    addEventListener(type,listener) {this.listeners[type]=listener;}
  }
  const context=vm.createContext({Image:FakeImage,item:{kind,url,previewUrl},isVideo,token:5,viewerRenderToken:5,attemptedOriginal:false,
    hasPhotoPreview:kind==='image',photoRetry:{},revealed:true,upgradeFailed:false,syncPhotoQuality(){},
    mediaViewerImage:{src:previewUrl},adoptViewerImage:image=>image,reveal(){},loadImageSource:(image,url)=>{image.src=url;requests.push(url);}});
  vm.runInContext(upgrade,context);
  return {context,images,requests,resolveDecode,rejectDecode,get decodeCalls(){return decodeCalls;},load:()=>images[0].listeners.load()};
}

test('viewer keeps the visible preview until the original is decoded',async()=>{
  const h=harness();
  const loading=h.load();await tick();
  assert.equal(h.decodeCalls,1);
  assert.equal(h.context.mediaViewerImage.src,'/api/attachments/99?preview=display');
  assert.equal(h.context.attemptedOriginal,false);
  h.resolveDecode();await loading;
  assert.equal(h.context.mediaViewerImage,h.images[0]);
  assert.deepEqual(h.requests,['/api/attachments/99']);
  assert.equal(h.context.mediaViewerImage.src,'/api/attachments/99');
  assert.equal(h.context.attemptedOriginal,true);
});

for(const action of ['close','navigate']) test(`viewer ${action} during decode prevents a late original replacing the current content`,async()=>{
  const h=harness();const loading=h.load();await tick();
  h.context.viewerRenderToken++;
  h.context.mediaViewerImage.src=action==='close'?'':'/api/attachments/100?preview=display';
  h.resolveDecode();await loading;
  assert.equal(h.context.mediaViewerImage.src,action==='close'?'':'/api/attachments/100?preview=display');
  assert.equal(h.context.attemptedOriginal,false);
});

test('stale original load does not spend work decoding a closed or replaced viewer',async()=>{
  const h=harness();h.context.viewerRenderToken++;await h.load();
  assert.equal(h.decodeCalls,0);
  assert.equal(h.context.attemptedOriginal,false);
});

for(const decode of ['reject','unsupported']) test(`viewer retains its usable preview when original decode is ${decode}`,async()=>{
  const h=harness({decode});await h.load();await tick();
  assert.equal(h.context.mediaViewerImage.src,'/api/attachments/99?preview=display');
  assert.equal(h.context.attemptedOriginal,false);
  assert.equal(h.context.upgradeFailed,true);
});

for(const [kind,url] of [['gif','https://example.test/moving.gif'],['sticker','https://example.test/sprite.svg#hero'],['sticker','https://example.test/sticker.webp']]) {
  test(`decoded ${kind} keeps its original URL and format`,async()=>{
    const h=harness({kind,url});const loading=h.load();h.resolveDecode();await loading;
    assert.equal(h.context.mediaViewerImage.src,url);
    assert.equal(h.requests[0],url,'Do not rasterize animated media or remove SVG fragments');
  });
}

test('direct originals and videos never enter the image preview upgrade path',()=>{
  for(const options of [{previewUrl:''},{previewUrl:'/api/attachments/99'},{isVideo:true}]) assert.equal(harness(options).images.length,0);
});
