import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const boot=readFileSync(new URL('../static/js/boot.js',import.meta.url),'utf8');
test('saved cosmos theme is applied before the main client starts',()=>{
 const root={dataset:{}};vm.runInNewContext(boot,{document:{documentElement:root,addEventListener(){}},localStorage:{getItem:()=> 'cosmos'},window:{setTimeout(){}}});assert.equal(root.dataset.theme,'dark');assert.equal(root.dataset.themeVariant,'cosmos');
});
test('blocked theme storage does not prevent the early loader from starting',()=>{
 let registered=false;vm.runInNewContext(boot,{document:{documentElement:{dataset:{}},addEventListener(){registered=true;}},localStorage:{getItem(){throw Error('denied');}},window:{setTimeout(){}}});assert.equal(registered,true);
});
test('release-specific cached script starts while network is stalled',async()=>{
 const listeners=new Map();let response;const cached={cached:true};const timers=[];
 vm.runInNewContext(readFileSync(new URL('../static/js/service-worker.js',import.meta.url),'utf8'),{
 URL,Request,AbortController,setTimeout:(fn)=>{timers.push(fn);return timers.length;},clearTimeout(){},
 self:{location:{origin:'https://example.test'},addEventListener:(n,fn)=>listeners.set(n,fn)},
 caches:{open:async()=>({match:async request=>request.url.endsWith('?v=release')?cached:null})},fetch:()=>new Promise(()=>{}),
 });
 listeners.get('fetch')({request:new Request('https://example.test/static/js/messenger.js?v=release'),waitUntil(){},respondWith:p=>response=p});assert.equal(await response,cached);
});

test('update gives immediate feedback and leaves database closure to navigation',async()=>{
 const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');const start=source.indexOf("  const reloadApp = () => {");const end=source.indexOf("  window.addEventListener('pagehide', (event)",start);
 const classes=new Set();const button={setAttribute(){}};let finish,reloads=0;const saving=new Promise(resolve=>finish=resolve);
 const context=vm.createContext({packagedMac:true,app:{classList:{contains:v=>classes.has(v),add:v=>classes.add(v)},querySelectorAll:()=>[button]},tr:ru=>ru,showToast(){},persistDraft:()=>saving,waitForClientOperation:op=>op,realtimeRunning:true,realtimeAbort:{abort(){}},clientDatabases:new Set([{close(){throw Error('Premature close');}}]),window:{addEventListener:(type,callback)=>{context.shortcut=callback;},requestAnimationFrame:fn=>fn(),location:{reload:()=>reloads++}}});
 vm.runInContext(`(() => {${source.slice(start,end)}})()
 `,context);let prevented=false;
 context.shortcut({key:'r',metaKey:true,shiftKey:true,preventDefault:()=>{prevented=true;}});
 assert.equal(prevented,false);
 context.shortcut({key:'r',metaKey:true,preventDefault:()=>{prevented=true;}});
 assert.equal(prevented,true);assert.equal(button.disabled,true);assert.equal(classes.has('is-updating'),true);assert.equal(reloads,0);finish();await new Promise(setImmediate);assert.equal(reloads,1);
});
