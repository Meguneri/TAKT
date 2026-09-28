import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('  const viewerVideoQualities ='), source.indexOf('  let viewerVideoPlayback ='));
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness(prepare = async url => url, checkPrepared = async () => {}, discoverQualities = async () => null) {
  const video = { playbackRate: 1, currentTime: 0, duration: 90, paused: false, error: null,
    pause() { this.paused = true; }, removeAttribute() {}, load() { this.error = null; },
    play() { this.paused = false; return Promise.resolve(); } };
  const changes = [], errors = [], ready = [], options = [];
  const context = vm.createContext({ URL, AbortController, loadVideoQualities: async () => null, waitForVideoPlayback: async () => {}, waitForClientOperation: p => p, location: { href: 'https://takt.test/' }, tr: ru => ru });
  vm.runInContext(`${code} globalThis.create = createViewerVideoPlayback;`, context);
  const player = context.create({ item: { originalUrl: '/api/attachments/7', url: '/api/attachments/7?playback=1' }, video,
    prepare, checkPrepared, discoverQualities, onOptions: qualities => options.push(qualities.map(q=>q.id)), isCurrent: () => true, onReady: () => ready.push(true), onError: () => errors.push(true),
    onQuality: (_, selected, fallback) => changes.push([selected.id, fallback]) });
  return { player, video, changes, errors, ready, options };
}
test('original is untouched; manual quality switching preserves time, pause and speed', async () => {
  const {player,video,changes}=harness();
  await player.select('original');
  assert.equal(video.src, '/api/attachments/7');
  video.onloadeddata(); video.currentTime=32; video.paused=true; video.playbackRate=1.5;
  await player.select('hd'); video.onloadedmetadata();
  assert.equal(new URL(video.src).searchParams.get('playback'),'1');
  assert.equal(video.currentTime,32); assert.equal(video.paused,true); assert.equal(video.playbackRate,1.5);
  assert.deepEqual(changes,[['original',false],['hd',false]]);
});
test('decode failures downgrade once per source through HD and low on any device', async () => {
  const {player,video,changes,errors}=harness();
  await player.select('original');
  video.onloadeddata(); video.currentTime=15;
  const stale=video.onerror;
  video.error={code:3}; video.onerror(); stale(); await tick();
  assert.equal(new URL(video.src).searchParams.get('playback'),'1');
  video.onloadedmetadata(); assert.equal(video.currentTime,15);
  video.error={code:4}; video.onerror(); await tick();
  assert.equal(new URL(video.src).searchParams.get('playback'),'compat');
  video.error={code:3}; video.onerror(); await tick();
  assert.deepEqual(changes,[['original',false],['hd',true],['low',true]]);
  assert.equal(errors.length,1);
});
test('network failures and autoplay denial do not blame device or lower quality', async () => {
  const h=harness(); await h.player.select('original'); h.video.error={code:2}; h.video.onerror(); await tick();
  assert.equal(h.changes.length,1); assert.equal(h.errors.length,1);
  const blocked=harness(); blocked.video.play=()=>Promise.reject({name:'NotAllowedError'});
  await blocked.player.select('original'); await tick(); assert.equal(blocked.errors.length,0); assert.equal(blocked.changes.length,1);
  const transport=harness(async()=>{throw new Error('503');}); transport.video.error={code:3};
  await transport.player.select('original'); assert.equal(transport.changes.length,1); assert.equal(transport.errors.length,1);
});
test('late source completion and old play failure cannot replace a newer selection or reopen a closed player', async () => {
  const pending=[]; const h=harness(url=>new Promise(resolve=>pending.push({url,resolve})));
  const first=h.player.select('original'); await tick(); const second=h.player.select('low'); await tick();
  pending[1].resolve(pending[1].url); await second;
  pending[0].resolve(pending[0].url); await first;
  assert.equal(new URL(h.video.src).searchParams.get('playback'),'compat');
  const oldError=h.video.onerror; h.player.dispose(); h.video.error={code:3}; oldError(); await tick();
  assert.equal(h.errors.length,0); assert.equal(h.changes.length,2);
});

const preparationCode = source.slice(source.indexOf('  const waitForVideoPlayback ='), source.indexOf('  const viewerVideoQualities ='));
function preparationHarness(states) {
  const calls = [], timers = [];
  const context = vm.createContext({ URL, DOMException, location: {href:'https://takt.test/'}, tr:ru=>ru,
    requestJson:async(url, options)=>{ calls.push({url,options}); const state=states.shift(); if(state instanceof Error)throw state; return {state}; },
    window:{setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:id=>{timers[id-1]=()=>{};}} });
  vm.runInContext(`${preparationCode} globalThis.wait = waitForVideoPlayback;`,context);
  return {wait:context.wait,calls,timers};
}
test('prepared quality polls bounded status requests while original starts directly', async()=>{
  const h=preparationHarness(['queued','preparing','ready']);const controller=new AbortController();let notices=0;
  await h.wait('/api/attachments/7',controller.signal,()=>notices++);assert.equal(h.calls.length,0);
  const pending=h.wait('/api/attachments/7?playback=compat',controller.signal,()=>notices++);
  await tick();h.timers.shift()();await tick();h.timers.shift()();await pending;
  assert.equal(notices,2);assert.equal(h.calls.length,3);
  assert.equal(new URL(h.calls[0].url).searchParams.get('playback_status'),'1');
});
test('closing cancels preparation and conversion errors never diagnose hardware',async()=>{
  const h=preparationHarness(['preparing']);const controller=new AbortController();
  const pending=h.wait('/api/attachments/7?playback=1',controller.signal,()=>{});
  await tick();controller.abort();await assert.rejects(pending,{name:'AbortError'});
  assert.equal(h.calls.length,1);
  const failed=preparationHarness(['failed']);
  await assert.rejects(failed.wait('/api/attachments/7?playback=1',new AbortController().signal),/подготовить/);
});
test('preparation has a finite polling budget',async()=>{
  const h=preparationHarness(Array(40).fill('preparing'));
  const pending=h.wait('/api/attachments/7?playback=1',new AbortController().signal);
  const rejected=assert.rejects(pending,/больше времени/);
  for(let i=0;i<40;i++){await tick();h.timers.shift()();}
  await rejected;assert.equal(h.calls.length,40);
});
test('switching away aborts preparation and does not attach the stale rendition',async()=>{
  let pendingSignal;
  const h=harness(async url=>url,async(url,signal)=>{
    if(new URL(url,'https://takt.test').searchParams.get('playback')==='1') {
      pendingSignal=signal;
      await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject({name:'AbortError'}),{once:true}));
    }
  });
  const old=h.player.select('hd');await tick();
  await h.player.select('original');await old;
  assert.equal(pendingSignal.aborted,true);assert.equal(h.video.src,'/api/attachments/7');
  assert.equal(h.errors.length,0);
});
test('server capabilities update the quality menu without delaying or restarting the original',async()=>{
  let discovered;
  const h=harness(async url=>url,async()=>{},()=>new Promise(resolve=>discovered=resolve));
  await h.player.select('original');assert.equal(h.video.src,'/api/attachments/7');
  discovered([{id:'original'}]);await tick();
  assert.deepEqual(Array.from(h.options[0]),['original']);
  assert.equal(h.changes.length,1);assert.equal(h.video.src,'/api/attachments/7');
  await h.player.select('hd');assert.equal(h.changes.length,1);
});
