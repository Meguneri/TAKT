import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../static/js/viewer-scrub.js', import.meta.url), 'utf8');
function setup() {
  class Events {
    handlers = {};
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    fire(type, data = {}) { for (const fn of this.handlers[type] || []) fn(data); }
  }
  class Decoder extends Events {
    currentTime = 0;
    readyState = 0;
    duration = 24;
    videoWidth = 1920;
    videoHeight = 1080;
    pause() {}
    removeAttribute(key) { if (key === 'src') this.src = ''; }
    load() { this.detached = !this.src; this.loads=(this.loads || 0)+1; }
    metadata() { this.readyState = 1; this.fire('loadedmetadata'); }
    complete() { this.readyState = 2; this.fire('seeked'); }
  }
  const canvas = () => ({
    width:256,height:144,dataset:{},frames:[],
    getContext(){ return {clearRect:()=>{},drawImage:source=>this.frames.push(source.currentTime)}; },
  });
  const samples = {dataset:{},children:[],replaceChildren(...items){this.children=items;}};
  const preview = canvas(), label = {}, decoders = [], timers = new Map();
  const elements = {'.viewer-samples':samples,'.viewer-preview canvas':preview,'.viewer-preview span':label};
  const strip = {hidden:true, querySelector:s=>elements[s],style:{setProperty(k,v){this[k]=v;},removeProperty(k){delete this[k];}}};
  const progress = Object.assign(new Events(),{min:'0',max:'1000',value:'500',getBoundingClientRect:()=>({width:480,left:10})});
  const video = {duration:24,currentTime:7,currentSrc:'blob:demo',paused:false,muted:false};
  const document = {createElement(tag){if(tag==='canvas')return canvas();const d=new Decoder();decoders.push(d);return d;}};
  const window = {setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}};
  const images = [];
  class Image {
    naturalWidth=432;
    naturalHeight=576;
    constructor(){images.push(this);}
  }
  vm.runInNewContext(code,{document,window,Image});
  const scrub=window.TaktViewerScrub({video,progress,strip});
  return {video,progress,strip,samples,preview,label,decoders,images,scrub,
    tick(ms=900){for(const [fn,delay] of [...timers])if(delay<=ms && timers.delete(fn))fn();}};
}

test('scrubbing decodes lazily without seeking the playing video, then reuses the filmstrip',()=>{
  const h=setup();
  const move=x=>h.progress.fire('pointermove',{pointerType:'mouse',clientX:x});
  assert.equal(h.decoders.length,0);
  move(250);h.progress.fire('pointerleave');h.tick();
  assert.equal(h.decoders.length,0);
  move(250);h.tick();
  const d=h.decoders[0];
  assert.equal(d.src,h.video.currentSrc);assert.equal(d.muted,true);
  assert.equal(h.strip.style['--seek-position'],'50%');assert.equal(h.label.textContent,'0:12');
  d.metadata();assert.equal(d.currentTime,12);d.complete();
  assert.deepEqual(h.preview.frames,[12]);assert.equal(h.preview.dataset.ready,'true');
  const seek=d.currentTime;move(58);move(370);
  assert.equal(d.currentTime,seek,'only one seek at a time');
  d.complete();assert.equal(d.currentTime,18,'latest pointer wins before the next sample');
  d.complete();assert.equal(h.preview.frames.at(-1),18);
  const thumbnails=h.samples.children;assert.equal(thumbnails.length,12);
  assert.equal(h.samples.dataset.painted,undefined,'never display a row of empty cells beside the first frame');
  for(const _ of thumbnails)d.complete();
  assert.equal(h.samples.dataset.painted,'true');
  assert.ok(thumbnails.every(c=>c.frames.length===1&&c.dataset.ready==='true'));
  assert.equal(thumbnails[0].frames[0],1);assert.equal(thumbnails.at(-1).frames[0],23);
  h.progress.fire('pointerleave');assert.equal(h.strip.hidden,true);assert.equal(d.detached,true);
  move(370);h.tick();assert.equal(h.decoders.length,1,'completed strip and unchanged position reuse all canvases');
  move(330);h.tick();assert.equal(h.samples.children[0],thumbnails[0]);
  assert.deepEqual(h.video,{duration:24,currentTime:7,currentSrc:'blob:demo',paused:false,muted:false});
});

test('an interrupted or failed preview never displays another source or retries on each mouse move',()=>{
  const h=setup();
  const enter=x=>h.progress.fire('pointerenter',{pointerType:'mouse',clientX:x});
  enter(130);h.tick();
  const d=h.decoders[0];d.metadata();d.complete();
  assert.equal(h.preview.dataset.ready,'true');
  h.video.currentSrc='blob:replacement';d.complete();
  assert.equal(h.strip.hidden,true);assert.equal(h.preview.dataset.ready,undefined);
  enter(250);h.tick();
  h.decoders.at(-1).fire('error');
  for(const x of [90,180,250]){
    h.progress.fire('pointermove',{pointerType:'mouse',clientX:x});h.tick();
  }
  assert.equal(h.decoders.length,2);assert.equal(h.label.textContent,'0:12');
  assert.equal(h.samples.hidden,true);
  h.progress.fire('pointerleave');enter(300);h.tick();
  assert.equal(h.decoders.length,3);assert.equal(h.samples.hidden,false);
});

test('touch, keyboard and reset keep native range semantics and discard stale decoders',()=>{
  const h=setup();
  h.progress.fire('pointerdown',{pointerType:'touch',clientX:130});h.tick();
  const first=h.decoders[0];first.metadata();assert.equal(first.currentTime,6);
  h.progress.value='750';h.progress.fire('input');
  assert.equal(h.label.textContent,'0:18');
  h.progress.fire('pointerup');assert.equal(h.strip.hidden,true);
  h.progress.fire('keydown',{key:'ArrowRight'});h.progress.value='800';h.progress.fire('input');
  assert.equal(h.strip.hidden,false);assert.equal(h.strip.style['--seek-position'],'80%');
  first.complete();assert.equal(h.preview.frames.length,0);
  h.tick();assert.equal(h.strip.hidden,true);
  h.progress.fire('pointerdown',{clientX:30});h.scrub.reset();
  assert.equal(h.samples.children.length,0);assert.equal(h.strip.hidden,true);
  assert.ok(h.decoders.every(d=>d.detached));assert.equal(h.video.currentTime,7);
  h.video.currentSrc='blob:second';h.progress.fire('pointerdown',{clientX:490});
  assert.equal(h.decoders.at(-1).src,'blob:second');assert.equal(h.label.textContent,'0:24');
});

test('disabled, unavailable or live video never allocates a decoder',()=>{
  const h=setup();
  for (const duration of [0,NaN,Infinity]) {
    h.video.duration=duration;h.progress.fire('pointerdown',{clientX:90});
  }
  h.video.duration=4;h.video.currentSrc='';h.progress.fire('pointerdown',{clientX:90});
  h.progress.disabled=true;h.video.currentSrc='blob:again';h.progress.fire('pointerdown',{clientX:90});h.tick();
  assert.equal(h.decoders.length,0);assert.equal(h.strip.hidden,true);
});

test('plain hover requests real frames, coalesces measurements and handles a late canplay',()=>{
  const h=setup();
  const move=x=>h.progress.fire('pointermove',{pointerType:'mouse',clientX:x});
  let reads=0;
  h.progress.getBoundingClientRect=()=>{reads++;return {left:10,width:480};};
  for(let i=0;i<=120;i++) move(10+i*2);
  h.tick();
  assert.ok(reads<=2,'A pointer sweep measured the track '+reads+' times');
  const [frame]=h.decoders;
  assert.equal(frame.preload,'auto');
  assert.equal(frame.loads,1);
  frame.metadata();
  frame.fire('seeked'); // HAVE_METADATA, no picture yet in the WebView
  assert.equal(h.preview.frames.length,0);
  frame.readyState=3;
  frame.fire('canplay');
  assert.deepEqual(h.preview.frames,[12]);
  assert.equal(h.preview.dataset.ready,'true');
  assert.equal(h.video.currentTime,7);
  h.progress.fire('pointerleave');
  h.tick();
  assert.equal(h.decoders.length,1);
  assert.equal(frame.detached,true);
});

test('an unresponsive decoder is released and a later hover can recover',()=>{
  const h=setup();
  const enter=()=>h.progress.fire('pointerenter',{pointerType:'mouse',clientX:226});
  enter();h.tick();
  const stalled=h.decoders[0];
  stalled.metadata();
  h.tick(4500);
  assert.equal(stalled.detached,true);
  assert.equal(h.samples.hidden,true);
  assert.equal(h.preview.dataset.ready,undefined);
  assert.equal(h.label.textContent,'0:10');
  h.progress.fire('pointerleave');
  enter();h.tick();
  const retry=h.decoders.at(-1);
  retry.metadata();retry.complete();
  assert.equal(h.preview.dataset.ready,'true');
  assert.equal(h.video.currentTime,7);
});

test('a ready lightweight rendition supplies thumbnails and falls back to the playing source once',()=>{
  const h=setup();
  h.video.currentSrc='https://example.test/api/attachments/2';
  h.scrub.setPreviewSource('https://example.test/api/attachments/2?playback=1&playback_ready=1');
  h.progress.fire('pointerdown',{pointerType:'touch',clientX:245});
  const initial=h.decoders[0];
  assert.match(initial.src,/playback=1/);
  initial.fire('error');
  assert.equal(initial.detached,true);
  const original=h.decoders[1];
  assert.equal(original.src,h.video.currentSrc);
  original.metadata();original.complete();
  initial.complete();
  assert.equal(h.preview.frames.length,1);
  assert.equal(h.video.currentTime,7);
  h.scrub.reset();
  h.video.currentSrc='blob:different';
  h.progress.fire('pointerdown',{pointerType:'touch',clientX:245});
  assert.equal(h.decoders.at(-1).src,'blob:different');
});

test('a private timeline fills the strip before the first seek and survives decoder loss',()=>{
  const h=setup();
  h.scrub.setPreviewSource('', '/api/attachments/2?preview=timeline');
  h.scrub.setPreviewSource('', '/api/attachments/2?preview=timeline');
  assert.equal(h.images.length,1);
  const [image]=h.images;
  image.onload();
  const move=x=>h.progress.fire('pointermove',{pointerType:'mouse',clientX:x});
  move(200);
  assert.equal(h.decoders.length,0);
  assert.equal(h.samples.children.length,12);
  assert.equal(h.samples.children.every(c=>c.dataset.ready==='true'),true);
  assert.equal(h.preview.dataset.ready,'true');
  assert.ok(h.preview.height>h.preview.width);
  for(let x=200;x<450;x++)move(x);
  assert.equal(h.preview.frames.length<=8,true,'A sweep only paints once per tile');
  h.tick();
  const [frame]=h.decoders;
  frame.metadata();
  frame.fire('error');
  assert.equal(h.samples.hidden,false);
  move(60);
  assert.equal(h.preview.dataset.ready,'true');
  assert.equal(h.video.currentTime,7);
  h.scrub.reset();
  h.scrub.setPreviewSource('', '/api/attachments/3?preview=timeline');
  const late=h.images[1].onload;
  h.scrub.reset();late();
  h.video.currentSrc='blob:other';move(30);
  assert.equal(h.preview.dataset.ready,undefined);
  assert.equal(h.samples.children.some(c=>c.dataset.ready),false);
});
