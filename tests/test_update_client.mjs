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

test('a failed shell keeps the previous worker for retry but does not block first-time push', async()=>{
  const source = readFileSync(new URL('../static/js/service-worker.js',import.meta.url),'utf8');
  for (const active of [null,{}]) {
    const handlers = {};
    let skipped = false, installation;
    vm.runInNewContext(source,{
      URL, AbortController, setTimeout, clearTimeout,
      self:{location:new URL('https://example.test/service-worker.js?v=new'),registration:{active},
        addEventListener:(event,handler)=>{handlers[event]=handler;}, skipWaiting:()=>{skipped=true;}},
      fetch:async()=>{throw new Error('disconnected');},
    });
    handlers.install({waitUntil:promise=>{installation=promise;}});
    if (active) await assert.rejects(installation,/disconnected/);
    else await installation;
    assert.equal(skipped,!active);
  }
});

test('offline shell repair shares a retry and skips warm, external and superseded requests', async()=>{
  const source = readFileSync(new URL('../static/js/service-worker.js',import.meta.url),'utf8');
  const location = new URL('https://example.test/service-worker.js?v=current');
  const registration = {active:{scriptURL:location.href}};
  const handlers = {};
  let stored, checks=0, fetches=0;
  vm.runInNewContext(source,{
    URL, AbortController, setTimeout, clearTimeout,
    self:{location,registration,addEventListener:(event,handler)=>{handlers[event]=handler;}},
    caches:{match:async()=>{checks++;return stored;}},
    fetch:async()=>{fetches++;return new Response(null,{status:503});},
  });
  const report = (release='current', url=location.origin) => {
    let task;
    handlers.message({data:{type:'takt-check-offline-shell',release},source:{url},waitUntil:p=>{task=p;}});
    return task;
  };
  await report('older');
  await report('current','https://other.test');
  registration.installing = {};
  await report();
  registration.installing = null;
  assert.equal(checks,0);
  await Promise.all([report(),report()]);
  assert.deepEqual([checks,fetches],[1,1]);
  stored = new Response(null,{headers:{'X-Takt-Offline-Shell':'current'}});
  await report();
  assert.deepEqual([checks,fetches],[2,1]);
});

test('update gives immediate feedback and leaves database closure to navigation',async()=>{
 const source = readFileSync(new URL('../static/js/settings-commands.js', import.meta.url), 'utf8');
 const classes=new Set();const button={setAttribute(){}};let finish,reloads=0;const saving=new Promise(resolve=>finish=resolve);
 const context=vm.createContext({getSessionGeneration:()=>1,app:{classList:{contains:v=>classes.has(v),add:v=>classes.add(v)},querySelectorAll:()=>[button]},tr:ru=>ru,showToast(){},persistDraft:()=>saving,waitForClientOperation:op=>op,realtimeRunning:true,realtimeAbort:{abort(){}},clientDatabases:new Set([{close(){throw Error('Premature close');}}]),window:{requestAnimationFrame:fn=>fn(),location:{reload:()=>reloads++}}});
 context.realtime = context;
 vm.runInContext(source + "window.TaktSettingsCommands(globalThis)['reload-app']();",context);assert.equal(button.disabled,true);assert.equal(classes.has('is-updating'),true);assert.equal(reloads,0);finish();await new Promise(setImmediate);assert.equal(reloads,1);
});
