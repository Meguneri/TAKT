import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
function harness(){
  const timers=[];let token=0;
  const context=vm.createContext({crypto:{randomUUID:()=>String(++token)},window:{setTimeout:fn=>timers.push(fn)}});
  const start=source.indexOf('  const loadImageSource =');
  vm.runInContext(source.slice(start,source.indexOf('  const previewableAttachmentTypes =',start))+'globalThis.load=loadImageSource;',context);
  const image=new EventTarget();image.dataset={};image.src='';
  return {load:context.load,image,timers};
}
test('a delayed image retry cannot replace a newer successfully loaded source',()=>{
  const {load,image,timers}=harness();
  load(image,'old-preview');image.dispatchEvent(new Event('error'));
  assert.equal(timers.length,1);
  load(image,'new-preview');image.dispatchEvent(new Event('load'));
  timers.shift()();assert.equal(image.src,'new-preview');
});
test('a successful preview removes its error handler before a later source upgrade',()=>{
  const {load,image,timers}=harness();let failed=0;
  load(image,'thumbnail',{retries:0,onError:()=>failed++});
  image.dispatchEvent(new Event('load'));
  image.src='full-image';image.dispatchEvent(new Event('error'));
  assert.equal(failed,0);assert.equal(timers.length,0);
});

test('retrying an album item preserves its position and album layout',()=>{
  let click, replacement;
  const classes=new Set();
  const next={classList:{add:name=>classes.add(name)},dataset:{}};
  const figure={classList:{contains:name=>name==='message-media-album-item'},dataset:{albumPosition:'2'},
    querySelectorAll:()=>[],append:()=>{},replaceWith:value=>{replacement=value;}};
  const context=vm.createContext({make:()=>({addEventListener:(_event,handler)=>{click=handler;}}),
    tr:ru=>ru,releaseObservedMedia:()=>{},messageAttachment:()=>next});
  const start=source.indexOf('  const appendMediaRetry =');
  vm.runInContext(source.slice(start,source.indexOf('  const messageAttachment =',start))+'globalThis.appendRetry=appendMediaRetry;',context);
  context.appendRetry(figure,{});click({stopPropagation(){}});
  assert.equal(replacement,next);
  assert.ok(classes.has('message-media-album-item'));
  assert.equal(next.dataset.albumPosition,'2');
});
