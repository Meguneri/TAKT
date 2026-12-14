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
    load() { this.detached = !this.src; }
    metadata() { this.readyState = 1; this.fire('loadedmetadata'); }
    complete() { this.readyState = 2; this.fire('seeked'); }
  }
  const canvas = () => ({
    width:256,height:144,dataset:{},frames:[],
    getContext(){ return {clearRect:()=>{},drawImage:source=>this.frames.push(source.currentTime)}; },
  });
  const samples = {children:[],replaceChildren(...items){this.children=items;}};
  const preview = canvas(), label = {}, decoders = [], timers = new Set();
  const elements = {'.viewer-samples':samples,'.viewer-preview canvas':preview,'.viewer-preview span':label};
  const strip = {hidden:true, querySelector:s=>elements[s],style:{setProperty(k,v){this[k]=v;},removeProperty(k){delete this[k];}}};
  const progress = Object.assign(new Events(),{min:'0',max:'1000',value:'500',getBoundingClientRect:()=>({width:480,left:10})});
  const video = {duration:24,currentTime:7,currentSrc:'blob:demo',paused:false,muted:false};
  const document = {createElement(tag){if(tag==='canvas')return canvas();const d=new Decoder();decoders.push(d);return d;}};
  const window = {setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}};
  vm.runInNewContext(code,{document,window});
  const scrub=window.TaktViewerScrub({video,progress,strip});
  return {video,progress,strip,samples,preview,label,decoders,scrub,
    tick(){for(const fn of [...timers])if(timers.delete(fn))fn();}};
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
  for(const _ of thumbnails)d.complete();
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
