import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const brandSource=readFileSync(new URL('../scripts/takt-brand.mjs',import.meta.url),'utf8');
const iconGenerator=readFileSync(new URL('../scripts/generate-icons.mjs',import.meta.url),'utf8');
test('brand uses softened diagonals and high-quality small-size sampling',()=>{
  assert.match(brandSource,/shape-rendering="geometricPrecision"/);
  assert.match(brandSource,/C44\.2 25\.62 25\.8 31\.93 15\.2 35\.55/);
  assert.match(brandSource,/C19\.8 38\.38 38\.2 32\.07 48\.8 28\.45/);
  assert.match(iconGenerator,/const samples = 8;/);
  const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
  assert.match(css,/\.brand-mark \.takt-brand \{ position: absolute; top: 50%; left: 50%; display: block; width: 64px; height: 64px; max-width: none; transform: translate\(-50%,-50%\) scale\(\.5\); transform-origin: center; filter: blur\(\.3px\)/);
  assert.match(css,/\.brand-mark \.takt-brand \{ width: 80px; height: 80px; \}/);
});
test('Windows ICO exposes a full-resolution first entry for Tauri and retains native small sizes',()=>{
  const ico=readFileSync(new URL('../src-tauri/icons/icon.ico',import.meta.url));
  assert.equal(ico.readUInt16LE(2),1);
  const sizes=Array.from({length:ico.readUInt16LE(4)},(_,i)=>{
    const offset=6+i*16,size=ico[offset]||256;
    const pngOffset=ico.readUInt32LE(offset+12);
    assert.equal(ico.readUInt32BE(pngOffset+16),size);
    assert.equal(ico.readUInt32BE(pngOffset+20),size);
    return size;
  });
  assert.equal(sizes[0],256);
  assert.deepEqual([...sizes].sort((a,b)=>a-b),[16,24,32,48,64,128,256]);
});
test('brand feedback coalesces incoming bursts and stops on backgrounding',()=>{
  const classes=new Set();let callback,visibility,schedules=0;
  const mark={classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)}};
  const context=vm.createContext({
    app:{querySelector:()=>mark,classList:{toggle(){}}},document:{hidden:false,addEventListener:(_event,fn)=>visibility=fn},
    motionPreference:{matches:false},syncConnectionBrandAnimation(){},window:{setTimeout:fn=>{callback=fn;schedules++;return schedules;},clearTimeout(){}},
  });
  vm.runInContext(source.slice(source.indexOf('  let brandMessageTimer ='),source.indexOf('  const refreshVisiblePresence ='))+'globalThis.animate=animateBrandMessage;',context);
  context.animate();context.animate();assert.equal(schedules,1);assert.ok(classes.has('is-message'));
  callback();assert.equal(classes.size,0);
  context.animate();context.document.hidden=true;visibility();assert.equal(classes.size,0);
  context.animate();assert.equal(schedules,2);
  context.document.hidden=false;context.motionPreference.matches=true;context.animate();assert.equal(schedules,2);
});
