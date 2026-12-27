import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/media-viewer.js', import.meta.url), 'utf8');
const fullscreenSource = readFileSync(new URL('../static/js/viewer-fullscreen.js', import.meta.url), 'utf8');
const nativeSource = readFileSync(new URL('../static/js/native-video-source.js', import.meta.url), 'utf8');
const playbackSource = readFileSync(new URL('../static/js/video-playback.js', import.meta.url), 'utf8');
const code = playbackSource.slice(playbackSource.indexOf('  const viewerVideoQualities ='), playbackSource.indexOf('  return { waitForVideoPlayback'));
const tick = () => new Promise(resolve => setImmediate(resolve));

function fullscreenHarness() {
  let complete;
  const calls = [];
  const document = {fullscreenElement:null,exitFullscreen:async()=>{calls.push('exit');document.fullscreenElement=null;}};
  const shell = {requestFullscreen(){calls.push('enter');return new Promise(resolve=>{complete=()=>{document.fullscreenElement=shell;resolve();};});}};
  const mediaViewer = {open:true,dataset:{inlineVideoExpanded:'true'},querySelector:()=>shell};
  const context = vm.createContext({mediaViewer,document,mediaViewerVideo:{videoWidth:1920,videoHeight:1080},packagedAndroid:true,window:{TaktVideoLayout:{setFullscreen:value=>calls.push(value?'orient-enter':'orient-exit')}},tr:text=>text,showToast(){},showViewerVideoControls(){},syncViewerFullscreen(){},playMotion(){calls.push('fade');},motionValue:(_,value)=>value});
  vm.runInContext(fullscreenSource + 'globalThis.toggle = window.TaktViewerFullscreen(globalThis).openViewerVideoFullscreen;',context);
  return {context,calls,mediaViewer,document,complete:()=>complete()};
}

test('embedded and denied fullscreen stay inside the app and leave the host alone', async () => {
  for (const embedded of [true,false]) {
    const h=fullscreenHarness();
    const shell=h.mediaViewer.querySelector();
    if (embedded) {
      h.context.window.top = {};
      h.document.fullscreenElement = {host:true};
    } else shell.requestFullscreen=()=>Promise.reject(new Error('denied'));
    await h.context.toggle();
    assert.equal(h.mediaViewer.dataset.layoutFullscreen, 'true');
    assert.equal(h.mediaViewer.dataset.videoFullscreen, 'true');
    await h.context.toggle();
    assert.equal(h.mediaViewer.dataset.layoutFullscreen, undefined);
    assert.equal(h.mediaViewer.dataset.videoFullscreen, undefined);
    assert.equal(h.calls.includes('enter') || h.calls.includes('exit'), false);
    if (embedded) assert.equal(h.document.fullscreenElement.host,true);
  }
});

test('repeated fullscreen clicks during entry share one transition without toggling exit', async () => {
  const h=fullscreenHarness();
  const first=h.context.toggle();
  await h.context.toggle();
  assert.deepEqual(h.calls,['enter'],'A second click must not exit while the first fullscreen request is pending.');
  h.complete();await first;
  assert.equal(h.calls.filter(call=>call==='enter').length,1);
  assert.equal(h.calls.filter(call=>call==='exit').length,0);
});

test('fullscreen finishing after the viewer was closed cannot revive its surface or orientation', async () => {
  const h=fullscreenHarness();
  const first=h.context.toggle();
  h.mediaViewer.open=false;
  h.complete();await first;
  assert.equal(h.document.fullscreenElement,null);
  assert.equal(h.calls.includes('orient-enter'),false);
});

test('desktop inline video returns to the chat when system fullscreen exits once', () => {
  const start = source.indexOf('  const syncViewerFullscreen =');
  const section = source.slice(start, source.indexOf("  document.addEventListener('fullscreenchange'", start));
  const shell = {}, button = {setAttribute(){}, querySelector:()=>({setAttribute(){}})};
  const mediaViewer = {dataset:{inlineVideoExpanded:'true'},open:true,querySelector:selector=>selector==='.media-viewer-shell'?shell:button};
  const document = {fullscreenElement:shell};
  const calls = [];
  const context = vm.createContext({mediaViewer,document,packagedAndroid:false,mediaViewerVideo:{},setVideoFullscreenOrientation(){},tr:text=>text,scheduleVideoLayout(){},showViewerVideoControls(){},closeMediaViewer:()=>calls.push('close')});
  vm.runInContext(`${section}; globalThis.sync = syncViewerFullscreen;`,context);
  context.sync();
  document.fullscreenElement = null;
  context.sync();
  assert.deepEqual(calls,['close'],'The first OS fullscreen exit must also leave the expanded inline viewer.');
});

test('system fullscreen exit preserves a viewer opened from the gallery', () => {
  const start = source.indexOf('  const syncViewerFullscreen =');
  const section = source.slice(start, source.indexOf("  document.addEventListener('fullscreenchange'", start));
  const shell = {}, button = {setAttribute(){}, querySelector:()=>({setAttribute(){}})};
  const mediaViewer = {dataset:{},open:true,querySelector:selector=>selector==='.media-viewer-shell'?shell:button};
  const document = {fullscreenElement:shell};
  let closed = false;
  const context = vm.createContext({mediaViewer,document,packagedAndroid:false,mediaViewerVideo:{},setVideoFullscreenOrientation(){},tr:text=>text,scheduleVideoLayout(){},showViewerVideoControls(){},closeMediaViewer:()=>{closed=true;}});
  vm.runInContext(`${section}; globalThis.sync = syncViewerFullscreen;`,context);
  context.sync(); document.fullscreenElement=null; context.sync();
  assert.equal(closed,false,'The image/gallery viewing flow must remain available.');
});

test('Android system fullscreen exit restores orientation while app fallback stays expanded', () => {
  const start = source.indexOf('  const syncViewerFullscreen =');
  const section = source.slice(start, source.indexOf("  document.addEventListener('fullscreenchange'", start));
  const mediaViewer = {dataset:{videoFullscreen:'true'}, open:false, querySelector: selector => selector === '.media-viewer-shell' ? shell : button};
  const shell = {};
  const button = {setAttribute(){}, querySelector:()=>({setAttribute(){}})};
  const calls = [];
  const document = {fullscreenElement:null};
  const context = vm.createContext({mediaViewer,document,packagedAndroid:true,mediaViewerVideo:{},setVideoFullscreenOrientation:(_,expanded)=>calls.push(expanded),tr:text=>text,scheduleVideoLayout(){},showViewerVideoControls(){}});
  vm.runInContext(`${section}; globalThis.sync = syncViewerFullscreen;`, context);
  context.sync();
  assert.equal(mediaViewer.dataset.videoFullscreen,'true');
  document.fullscreenElement = shell;
  context.sync();
  document.fullscreenElement = null;
  context.sync();
  assert.equal(mediaViewer.dataset.videoFullscreen,undefined);
  assert.deepEqual(calls,[false]);
});

test('Android original uses bounded streaming without selecting a converted rendition', () => {
  const context = vm.createContext({URL, window: {}, packagedAndroid: true, isNativeApiResource: url => url.includes('/api/attachments/'), location: {href:'https://takt.test/'}});
  vm.runInContext(nativeSource + 'globalThis.stream = window.TaktNativeVideoSource(globalThis).streamNativeVideoSource;', context);
  assert.equal(new URL(context.stream('/api/attachments/7')).searchParams.get('playback'), 'original');
  assert.equal(new URL(context.stream('/api/attachments/7?playback=compat')).searchParams.get('playback'), 'compat');
  assert.equal(context.stream('https://external.test/video.mp4'), 'https://external.test/video.mp4');
});

test('a superseded native video load releases its own URL and keeps the current video', async () => {
  const requests = [], revoked = [];
  let token = 1;
  class TestUrl extends URL {
    static createObjectURL(blob) { return `blob:${blob.id}`; }
    static revokeObjectURL(url) { revoked.push(url); }
  }
  const context = vm.createContext({ window: {}, URL: TestUrl, AbortController, packagedMac: true,
    isNativeApiResource: () => true, location: { href: 'https://takt.test/' }, getRenderToken: () => token,
    fetch: (url, { signal }) => new Promise(resolve => requests.push({ url, signal, resolve })),
  });
  vm.runInContext(nativeSource + 'globalThis.video = window.TaktNativeVideoSource(globalThis);', context);
  const first = context.video.prepareViewerVideoSource({ url: '/api/attachments/1' }, token);
  const second = context.video.prepareViewerVideoSource({ url: '/api/attachments/2' }, ++token);
  assert.equal(requests[0].signal.aborted, true);
  const response = id => ({ ok: true, headers: { get: () => 'video/mp4' }, blob: async () => ({ id }) });
  requests[0].resolve(response('old'));
  assert.equal(await first, '');
  assert.equal(requests[1].signal.aborted, false);
  requests[1].resolve(response('current'));
  assert.equal(await second, 'blob:current');
  assert.deepEqual(revoked, ['blob:old']);
  context.video.releaseViewerVideoSource();
  assert.deepEqual(revoked, ['blob:old', 'blob:current']);
});

test('expanded landscape video rotates on Android and exit restores orientation', async () => {
  const calls = [];
  const context = vm.createContext({packagedAndroid:true, window:{TaktVideoLayout:{setFullscreen:(...args)=>calls.push(args)}}});
  vm.runInContext(fullscreenSource + 'globalThis.orient = window.TaktViewerFullscreen(globalThis).setVideoFullscreenOrientation;', context);
  await context.orient({videoWidth:1920,videoHeight:1080}, true);
  await context.orient({videoWidth:1080,videoHeight:1920}, true);
  await context.orient(null, false);
  assert.deepEqual(calls, [[true,true],[true,false],[false,false]]);
  const bridge = readFileSync(new URL('../src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/VideoLayoutBridge.kt', import.meta.url), 'utf8');
  assert.match(bridge, /previousOrientation = activity.requestedOrientation/);
  assert.match(bridge, /SCREEN_ORIENTATION_SENSOR_LANDSCAPE/);
  assert.match(bridge, /previousOrientation\?\.let \{ activity.requestedOrientation = it \}/);
});

test('a browser orientation lock completing after close is immediately released', async () => {
  let complete, unlocked = 0;
  const context = vm.createContext({packagedAndroid:false, window:{matchMedia:()=>({matches:true}), screen:{orientation:{lock:()=>new Promise(resolve=>{complete=resolve;}),unlock:()=>unlocked++}}}});
  vm.runInContext(fullscreenSource + 'globalThis.orient = window.TaktViewerFullscreen(globalThis).setVideoFullscreenOrientation;', context);
  const opening = context.orient({videoWidth:1920,videoHeight:1080}, true);
  await context.orient(null, false); complete(); await opening;
  assert.equal(unlocked, 1);
});
function harness(prepare = async url => url, checkPrepared = async () => {}, discoverQualities = async () => null, initialState, preferCompatibleSource = false) {
  const video = { playbackRate: 1, currentTime: 0, duration: 90, readyState: 0, paused: false, ended: false, muted: false, volume: 1, error: null, loads: 0,
    pause() { this.paused = true; }, removeAttribute() {}, load() { this.loads++; this.error = null; this.currentTime = 0; this.ended = false; },
    play() { this.paused = false; return Promise.resolve(); } };
  const changes = [], errors = [], ready = [], options = [], labels = [], blocked = [], waiting = [], timers = new Map();
  const document = { hidden: false, listeners: new Map(),
    addEventListener(name, handler) { this.listeners.set(name, handler); },
    removeEventListener(name, handler) { if (this.listeners.get(name) === handler) this.listeners.delete(name); } };
  let timerId = 0;
  const context = vm.createContext({ URL, AbortController, document, loadVideoQualities: async () => null, waitForVideoPlayback: async () => {}, waitForClientOperation: p => p, location: { href: 'https://takt.test/' }, tr: ru => ru,
    window: { setTimeout: fn => { const id = ++timerId; timers.set(id, () => { timers.delete(id); fn(); }); return id; }, clearTimeout: id => timers.delete(id) } });
  vm.runInContext(`${code} globalThis.create = createViewerVideoPlayback;`, context);
  const player = context.create({ item: { originalUrl: '/api/attachments/7', url: '/api/attachments/7?playback=1' }, video,
    prepare, checkPrepared, discoverQualities, initialState, preferCompatibleSource, onOptions: qualities => {options.push(qualities.map(q=>q.id)); labels.push(qualities.map(q=>q.label));}, isCurrent: () => true, onReady: () => ready.push(true), onError: error => errors.push(error),
    onBlocked: error => blocked.push(error), onWaiting: value => waiting.push(value),
    onQuality: (_, selected, fallback) => changes.push([selected.id, fallback]) });
  return { player, video, changes, errors, ready, options, labels, blocked, waiting, timers, document };
}

test('a paused fullscreen handoff reveals its video only after the saved position is restored', async () => {
  const h=harness(undefined,undefined,undefined,{time:12,paused:true,rate:1.5});
  await h.player.select('original');
  h.video.readyState=2;h.video.onloadedmetadata();h.video.onloadeddata();h.video.oncanplay();
  assert.equal(h.ready.length,0,'Metadata and an old decoded frame must not restart the opening animation before seeking finishes.');
  h.video.onseeked();
  assert.equal(h.ready.length,1);
  assert.equal(h.video.currentTime,12);
  assert.equal(h.video.playbackRate,1.5);
  assert.equal(h.video.paused,true);
});

test('a silent middle-playback stall retries the same full-resolution source with position and sound intact', async () => {
  const h = harness(undefined, undefined, undefined, undefined, true);
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying();
  h.video.currentTime = 45; h.video.playbackRate = 1.5; h.video.muted = true; h.video.volume = .35;
  h.video.ontimeupdate();
  assert.equal(h.timers.size, 1, 'progress monitoring must remain armed after playback starts');
  const staleTimeupdate = h.video.ontimeupdate;
  const staleDeadline = [...h.timers.values()][0]; staleDeadline(); await tick();
  assert.equal(h.video.loads, 2, 'no waiting/error event is required to notice stopped progress');
  assert.equal(new URL(h.video.src).searchParams.get('playback'), 'full');
  h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.currentTime, 45); assert.equal(h.video.playbackRate, 1.5);
  assert.equal(h.video.paused, false); assert.equal(h.video.muted, true); assert.equal(h.video.volume, .35);
  const timerIds = [...h.timers.keys()]; staleTimeupdate(); staleDeadline();
  assert.deepEqual([...h.timers.keys()], timerIds, 'obsolete events cannot rearm the old source');
  assert.ok(h.changes.every(([quality, fallback]) => quality === 'original' && !fallback));
  assert.equal(h.errors.length, 0);
});

test('explicit retry reloads the same quality before an error and preserves a paused playback position', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 32; h.video.ontimeupdate();
  h.player.pause(); h.video.playbackRate = 1.75; h.video.muted = true; h.video.volume = .4;
  await h.player.retry(); h.video.onloadedmetadata(); h.video.onseeked();
  assert.equal(h.video.loads, 2); assert.equal(h.video.src, '/api/attachments/7');
  assert.equal(h.video.currentTime, 32); assert.equal(h.video.playbackRate, 1.75);
  assert.equal(h.video.paused, true); assert.equal(h.video.muted, true); assert.equal(h.video.volume, .4);
  assert.equal(h.timers.size, 0); assert.equal(h.errors.length, 0);
});

test('retry during buffering restarts the selected source before the error deadline', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  h.video.readyState = 2; h.video.onwaiting();
  await h.player.retry(); h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.loads, 2); assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false);
  assert.equal(h.errors.length, 0); assert.deepEqual(h.changes, [['original', false], ['original', false]]);
});

test('pausing while an automatic recovery prepares its source preserves the user pause', async () => {
  let prepareCount = 0, resolveRecovery;
  const h = harness(url => ++prepareCount === 1 ? Promise.resolve(url)
    : new Promise(resolve => { resolveRecovery = () => resolve(url); }));
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  [...h.timers.values()][0](); await tick();
  h.player.pause(); resolveRecovery(); await tick();
  h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, true); assert.equal(h.timers.size, 0);
});

test('an automatic recovery prepared in the background resumes its playback intent only when visible', async () => {
  let prepareCount = 0, resolveRecovery;
  const h = harness(url => ++prepareCount === 1 ? Promise.resolve(url)
    : new Promise(resolve => { resolveRecovery = () => resolve(url); }));
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  [...h.timers.values()][0](); await tick();
  h.document.hidden = true; resolveRecovery(); await tick();
  h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.paused, true); assert.equal(h.timers.size, 0);
  h.document.hidden = false; h.document.listeners.get('visibilitychange')(); await tick();
  assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false);
  assert.equal(h.video.loads, 2); assert.equal(h.timers.size, 1); assert.equal(h.errors.length, 0);
});

test('user pause, ended, disposal and newer selection override a recovery deferred until visibility', async () => {
  for (const action of ['pause', 'ended', 'dispose', 'selection']) {
    let prepareCount = 0, resolveRecovery;
    const h = harness(url => ++prepareCount === 2
      ? new Promise(resolve => { resolveRecovery = () => resolve(url); }) : Promise.resolve(url));
    await h.player.select('original');
    h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
    [...h.timers.values()][0](); await tick();
    h.document.hidden = true; resolveRecovery(); await tick();
    h.video.onloadedmetadata(); h.video.onseeked(); await tick();
    const staleVisibility = h.document.listeners.get('visibilitychange');
    if (action === 'pause') h.player.pause();
    if (action === 'ended') { h.video.ended = true; h.video.onended(); }
    if (action === 'dispose') h.player.dispose();
    if (action === 'selection') { await h.player.select('low'); h.video.onloadedmetadata(); h.video.onseeked(); }
    h.document.hidden = false;
    h.document.listeners.get('visibilitychange')?.(); staleVisibility(); await tick();
    assert.equal(h.video.paused, true, `${action} must revoke background recovery's play intent`);
    assert.equal(h.timers.size, 0, `${action} must not revive background recovery's watchdog`);
  }
});

test('play after a user pause while recovery prepares is the latest playback intent', async () => {
  let prepareCount = 0, resolveRecovery;
  const h = harness(url => ++prepareCount === 1 ? Promise.resolve(url)
    : new Promise(resolve => { resolveRecovery = () => resolve(url); }));
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  [...h.timers.values()][0](); await tick();
  h.player.pause(); await h.player.play(); resolveRecovery(); await tick();
  h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false); assert.equal(h.timers.size, 1);
});

test('playing notifications without clock progress never postpone the stall deadline', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  const timerIds = [...h.timers.keys()];
  h.video.onwaiting(); h.video.onplaying(); h.video.onwaiting(); h.video.onplaying();
  assert.deepEqual([...h.timers.keys()], timerIds);
  [...h.timers.values()][0](); await tick();
  assert.equal(h.video.loads, 2); assert.equal(h.errors.length, 0);
});

test('sound changes made while recovery prepares remain the current user sound settings', async () => {
  let prepareCount = 0, resolveRecovery;
  const h = harness(url => ++prepareCount === 1 ? Promise.resolve(url)
    : new Promise(resolve => { resolveRecovery = () => resolve(url); }));
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  [...h.timers.values()][0](); await tick();
  h.video.muted = true; h.video.volume = 0; resolveRecovery(); await tick();
  h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.muted, true); assert.equal(h.video.volume, 0);
  assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false);
});

test('explicit rate changes during recovery survive a native load rate reset and seeking', async () => {
  let prepareCount = 0, resolveRecovery;
  const h = harness(url => ++prepareCount === 1 ? Promise.resolve(url)
    : new Promise(resolve => { resolveRecovery = () => resolve(url); }));
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45;
  h.video.playbackRate = 1.5; h.video.ontimeupdate();
  [...h.timers.values()][0](); await tick();
  h.player.setRate(1.75);
  h.video.load = function () { this.loads++; this.error = null; this.currentTime = 0; this.playbackRate = 1; this.ended = false; };
  resolveRecovery(); await tick();
  assert.equal(h.video.playbackRate, 1, 'the simulated media load reset must actually occur');
  h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.playbackRate, 1.75); assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false);
});

test('automatic recovery has a finite same-source budget and explicit retry can recover afterwards', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  for (let attempt = 0; attempt < 2; attempt++) {
    [...h.timers.values()][0](); await tick();
    h.video.onloadedmetadata(); h.video.onseeked(); await tick();
    h.video.onplaying();
  }
  assert.equal(h.video.loads, 3);
  [...h.timers.values()][0](); await tick();
  assert.equal(h.errors.length, 1); assert.equal(h.video.loads, 3);
  assert.equal(h.video.paused, true); assert.equal(h.timers.size, 0);
  assert.ok(h.changes.every(([quality, fallback]) => quality === 'original' && !fallback));
  await h.player.retry(); h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.loads, 4); assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false);
});

test('a deferred restoration without seeked or playing stays bounded when play remains pending', async () => {
  let prepareCount = 0, resolveRecovery;
  const h = harness(url => ++prepareCount === 2
    ? new Promise(resolve => { resolveRecovery = () => resolve(url); }) : Promise.resolve(url));
  await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  [...h.timers.values()][0](); await tick();
  h.document.hidden = true; resolveRecovery(); await tick();
  h.video.onloadedmetadata(); h.video.onloadeddata();
  assert.equal(h.video.paused, true, 'select paused the element and hidden preparation never called play');
  assert.equal(h.timers.size, 0, 'the background must not arm a recovery deadline');
  h.video.play = function () { this.paused = false; return new Promise(() => {}); };
  h.document.hidden = false; h.document.listeners.get('visibilitychange')(); await tick();
  assert.equal(h.video.paused, false, 'play removes paused immediately, without promising a playing event');
  assert.equal(h.timers.size, 1, 'restoration needs a deadline before pending play can emit progress');
  for (let attempt = 0; attempt < 2; attempt++) {
    [...h.timers.values()][0](); await tick();
    if (attempt === 0) { h.video.onloadedmetadata(); h.video.onloadeddata(); }
  }
  assert.equal(h.video.loads, 3, 'one original source and at most two automatic recoveries');
  assert.equal(h.errors.length, 1); assert.equal(h.video.paused, true); assert.equal(h.timers.size, 0);
  h.video.play = function () { this.paused = false; return Promise.resolve(); };
  await h.player.retry(); h.video.onloadedmetadata(); h.video.onseeked(); await tick();
  assert.equal(h.video.currentTime, 45); assert.equal(h.video.paused, false);
});

test('paused, ended and hidden videos cannot automatically restart, and disposal detaches visibility', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  const staleDeadline = [...h.timers.values()][0]; h.player.pause(); staleDeadline(); await tick();
  assert.equal(h.video.loads, 1); assert.equal(h.timers.size, 0); assert.equal(h.errors.length, 0);
  await h.player.play(); h.video.ended = true; h.video.onended();
  h.video.onwaiting(); h.video.onstalled();
  assert.equal(h.video.loads, 1); assert.equal(h.timers.size, 0);
  h.video.ended = false; await h.player.play(); h.video.onplaying();
  h.document.hidden = true; h.document.listeners.get('visibilitychange')();
  h.video.onwaiting(); h.video.onstalled();
  assert.equal(h.timers.size, 0); assert.equal(h.video.loads, 1);
  h.document.hidden = false; h.document.listeners.get('visibilitychange')();
  assert.equal(h.timers.size, 1, 'returning to a still-playing video resumes monitoring');
  h.player.dispose();
  assert.equal(h.timers.size, 0); assert.equal(h.document.listeners.size, 0);
});

test('a paused source with decoded data can settle if the WebView omits seeked',async()=>{
  const h=harness(undefined,undefined,undefined,{time:18,paused:true,rate:1.5,volume:.3,muted:true});
  await h.player.select('hd');
  h.video.readyState=3;h.video.seeking=false;
  h.video.onloadedmetadata();h.video.onloadeddata();h.video.oncanplay();
  assert.equal(h.ready.length,0);assert.equal(h.timers.size,1);
  [...h.timers.values()][0]();
  assert.equal(h.ready.length,1);assert.equal(h.timers.size,0);
  assert.equal(h.video.paused,true);assert.equal(h.video.currentTime,18);
  assert.equal(h.video.playbackRate,1.5);assert.equal(h.video.volume,.3);assert.equal(h.video.muted,true);
  h.video.onseeked();assert.equal(h.ready.length,1);
});

test('a missing seeked signal cannot reveal a stale, seeking or wrongly positioned frame',async()=>{
  for(const action of ['switch','dispose','seeking','wrong-time','no-data']){
    const h=harness(undefined,undefined,undefined,{time:12,paused:true});
    await h.player.select('original');
    h.video.readyState=3;h.video.seeking=false;h.video.onloadedmetadata();h.video.oncanplay();
    const settle=[...h.timers.values()][0];assert.ok(settle);
    if(action==='switch')await h.player.select('low');
    if(action==='dispose')h.player.dispose();
    if(action==='seeking')h.video.seeking=true;
    if(action==='wrong-time')h.video.currentTime=0;
    if(action==='no-data')h.video.readyState=1;
    settle();assert.equal(h.ready.length,0,action);assert.equal(h.video.paused,true,action);
  }
});

test('the native pause control during an outstanding restore is never treated as a stall', async () => {
  const h = harness(undefined, undefined, undefined, { time: 45, paused: false });
  h.video.play = function () { this.paused = false; return new Promise(() => {}); };
  await h.player.select('original');
  h.video.onloadedmetadata(); h.video.onloadeddata();
  // Native controls operate directly on the same video, not player.pause().
  h.video.pause(); h.video.onpause();
  [...h.timers.values()][0](); await tick();
  assert.equal(h.video.paused, true); assert.equal(h.video.loads, 1);
  assert.equal(h.errors.length, 0); assert.equal(h.timers.size, 0);
});

test('a delayed timeupdate notification cannot restart a clock that is still advancing', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying(); h.video.currentTime = 45; h.video.ontimeupdate();
  h.video.currentTime = 50; [...h.timers.values()][0](); await tick();
  assert.equal(h.video.loads, 1); assert.equal(h.errors.length, 0); assert.equal(h.timers.size, 1);
});

test('Android full resolution prepares a compatible faststart source, while desktop original stays untouched', async () => {
  const checked = [];
  const android = harness(undefined, async url => checked.push(url), undefined, undefined, true);
  await android.player.select('original');
  assert.equal(new URL(android.video.src).searchParams.get('playback'), 'full');
  assert.equal(checked.length, 1);
  android.video.videoHeight = 1080; android.video.readyState = 1; android.video.onloadedmetadata();
  assert.equal(android.labels.at(-1)[0], '1080p');
  const desktop = harness(); await desktop.player.select('original');
  assert.equal(desktop.video.src, '/api/attachments/7');
});

test('pausing during quality restoration cannot restart on a late seek completion', async () => {
  const h = harness(undefined, undefined, undefined, {time: 12, paused: false});
  await h.player.select('hd'); h.player.pause();
  h.video.readyState = 1; h.video.onloadedmetadata();
  h.video.onseeked?.(); await tick();
  assert.equal(h.video.paused, true);
  assert.equal(h.timers.size, 0);
});

test('quality labels update in place and duplicate resolutions retain the selected rendition', () => {
  const context = vm.createContext({make: (tag, className, text) => ({textContent: text})});
  vm.runInContext(`${code} globalThis.sync = syncVideoQualitySelect;`, context);
  const select = {options: [], replaceChildren(...options) {this.options = options;}, value: ''};
  const qualities = [{id:'original', label:'1080p'}, {id:'hd', label:'720p'}, {id:'low', label:'480p'}];
  context.sync(select, qualities, qualities[0]); const initial = [...select.options];
  context.sync(select, qualities, qualities[0]); assert.deepEqual(select.options, initial);
  assert.ok(select.options.every((option, index) => option === initial[index]));
  qualities[0].label = '720p'; context.sync(select, qualities, qualities[1]);
  assert.deepEqual(select.options.map(option => option.value), ['hd', 'low']);
  assert.equal(select.value, 'hd'); assert.equal(select.disabled, false);
});

test('explicit playback requests data and accepts canplay when a WebView omits loadeddata', async () => {
  const h = harness();
  await h.player.select('original');
  assert.equal(h.video.preload, 'auto');
  h.video.readyState = 3;
  h.video.oncanplay();
  assert.equal(h.ready.length, 1);
  h.video.onloadeddata();
  assert.equal(h.ready.length, 1, 'readiness is announced once per source');
});

test('autoplay rejection exposes a paused player after metadata instead of an endless loader', async () => {
  const h = harness();
  h.video.play = () => { h.video.paused = true; return Promise.reject({name:'NotAllowedError'}); };
  await h.player.select('original'); await tick();
  assert.equal(h.blocked.length, 1);
  assert.equal(h.errors.length, 0);
  h.video.readyState = 1;
  h.video.onloadedmetadata();
  assert.equal(h.ready.length, 1);
  assert.equal(h.timers.size, 0, 'a user gesture is required, not a network timeout');
});

test('autoplay denial without metadata still has a bounded load error', async () => {
  const h = harness();
  h.video.play = () => { h.video.paused = true; return Promise.reject({name:'NotAllowedError'}); };
  await h.player.select('original'); await tick();
  assert.equal(h.timers.size, 1, 'denial must not conceal a stalled metadata request');
  [...h.timers.values()][0]();
  assert.equal(h.errors.length, 1);
});

test('repeated waiting and stalled events cannot extend one buffering deadline indefinitely', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying();
  h.video.readyState = 2; h.video.onwaiting();
  const firstDeadline = [...h.timers.keys()][0];
  h.video.onwaiting(); h.video.onstalled(); h.video.onwaiting();
  assert.deepEqual([...h.timers.keys()], [firstDeadline]);
  [...h.timers.values()][0](); assert.equal(h.errors.length, 1);
});

test('explicit play uses the same decode fallback and autoplay feedback as initial playback', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 2; h.video.onloadeddata();
  h.video.play = () => Promise.reject({name:'NotAllowedError'});
  await h.player.play();
  assert.equal(h.blocked.length, 1); assert.equal(h.errors.length, 0);
  let calls = 0;
  h.video.play = () => ++calls === 1 ? Promise.reject({name:'NotSupportedError'}) : Promise.resolve();
  await h.player.play(); await tick();
  assert.equal(new URL(h.video.src).searchParams.get('playback'), '1');
  assert.deepEqual(h.changes.at(-1), ['hd', true]);
});

test('a late user-initiated play rejection cannot alter a newer quality', async () => {
  const h = harness(); await h.player.select('original');
  let reject;
  h.video.play = () => new Promise((_, fail) => { reject = fail; });
  const pending = h.player.play();
  h.video.play = () => Promise.resolve();
  await h.player.select('low');
  reject({name:'NotSupportedError'}); await pending;
  assert.equal(h.changes.length, 2); assert.equal(h.errors.length, 0);
});

test('inline to viewer handoff restores position, pause, speed and sound before drawing', async () => {
  const h = harness(undefined, undefined, undefined, {time:28, paused:true, rate:1.75, muted:true, volume:.35});
  assert.equal(h.video.muted, true); assert.equal(h.video.volume, .35);
  await h.player.select('low');
  h.video.readyState = 1; h.video.onloadedmetadata();
  assert.equal(h.video.currentTime, 28); assert.equal(h.video.playbackRate, 1.75);
  assert.equal(h.video.paused, true); assert.equal(h.ready.length, 0);
  h.video.readyState = 2; h.video.onseeked();
  assert.equal(h.ready.length, 1);
  assert.equal(h.timers.size, 0);
});

test('a stalled first frame has a bounded retryable error without a misleading codec downgrade', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 2; h.video.onloadeddata();
  assert.equal(h.timers.size, 1, 'loadeddata alone does not prove playback advances');
  [...h.timers.values()][0]();
  assert.equal(h.errors.length, 1); assert.match(h.errors[0].message, /ответ|загруз|видео/i);
  assert.equal(h.changes.length, 1);
  assert.equal(h.video.paused, true, 'failed playback cannot continue behind the error surface');
  await h.player.select('original');
  assert.equal(h.video.paused, false, 'retry restores playback intent before the error paused it');
});

test('empty current source is reported instead of leaving a permanent loading surface', async () => {
  const h = harness(async () => '');
  await h.player.select('original');
  assert.equal(h.errors.length, 1);
  assert.equal(h.changes.length, 1);
});

test('buffering is observable, progress renews monitoring, and disposal cancels all stale callbacks', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onplaying();
  assert.equal(h.timers.size, 1);
  h.video.onwaiting(); assert.equal(h.waiting.at(-1), true); assert.equal(h.timers.size, 1);
  h.video.currentTime = 2; h.video.ontimeupdate();
  assert.equal(h.waiting.at(-1), false); assert.equal(h.timers.size, 1);
  h.video.onwaiting(); const stale = h.video.onwaiting;
  h.player.dispose(); stale();
  assert.equal(h.timers.size, 0); assert.equal(h.video.onwaiting, null); assert.equal(h.errors.length, 0);
});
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

test('seek completion resumes a playing selection but never starts a paused selection', async () => {
  const h = harness(); await h.player.select('original');
  let plays = 0; h.video.play = () => { plays++; return Promise.resolve(); };
  h.video.onseeking(); h.video.onseeked(); await tick();
  assert.equal(plays, 1);
  const paused = harness(undefined, undefined, undefined, {paused:true,time:15});
  await paused.player.select('hd');
  paused.video.play = () => { throw new Error('Paused video must not autoplay'); };
  paused.video.onseeked();
  assert.equal(paused.ready.length, 1);
});

test('switching again during restoration retains the last confirmed playback position', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onloadedmetadata(); h.video.currentTime = 32; h.video.ontimeupdate();
  await h.player.select('hd'); h.video.onloadedmetadata();
  h.video.seeking = true; h.video.currentTime = 0; h.video.onloadeddata();
  await h.player.select('low'); h.video.seeking = false; h.video.onloadedmetadata();
  assert.equal(h.video.currentTime, 32);
});

test('quality labels omit ceilings and use the decoded height when it is known', async () => {
  const h = harness(); await h.player.select('hd');
  h.video.videoHeight = 360; h.video.onloadedmetadata();
  assert.equal(h.changes.at(-1)[0], 'hd');
  assert.doesNotMatch(source, /До 720|до 480|Up to 720|up to 480/);
  assert.equal(h.options.length, 1);
  assert.equal(h.labels.at(-1)[1], '360p');
});

test('manual paused scrub immediately before a quality change preserves the requested time and rate', async () => {
  const h = harness(); await h.player.select('original');
  h.video.readyState = 3; h.video.onloadeddata();
  h.video.pause(); h.video.onpause();
  h.video.currentTime = 20; h.video.playbackRate = 1.5; h.video.seeking = true;
  await h.player.select('hd'); h.video.seeking = false; h.video.onloadedmetadata();
  assert.equal(h.video.currentTime, 20); assert.equal(h.video.playbackRate, 1.5);
  assert.equal(h.video.paused, true);
});

test('a load time reset before metadata cannot overwrite the saved quality-switch position', async () => {
  const h = harness(); await h.player.select('original');
  h.video.onloadedmetadata(); h.video.onloadeddata();
  h.video.pause(); h.video.currentTime = 20; h.player.setRate(1.5);
  await h.player.select('hd');
  h.video.playbackRate = 1;
  h.video.ontimeupdate();
  assert.equal(h.ready.length, 1, 'the reset must not reveal the new source');
  h.video.onloadedmetadata(); h.video.onseeked();
  assert.equal(h.video.currentTime, 20);
  assert.equal(h.video.playbackRate, 1.5);
  assert.equal(h.video.paused, true);
  assert.equal(h.ready.length, 2);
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

const preparationCode = playbackSource.slice(playbackSource.indexOf('  const waitForVideoPlayback ='), playbackSource.indexOf('  const viewerVideoQualities ='));
function preparationHarness(states, waitForClientOperation=promise=>promise) {
  const calls = [], timers = [], delays=[];
  const context = vm.createContext({ URL, DOMException, AbortController, waitForClientOperation, location: {href:'https://takt.test/'}, tr:ru=>ru,
    requestJson:async(url, options)=>{ calls.push({url,options}); const state=states.shift(); if(state instanceof Error)throw state; return typeof state==='object'?state:{state}; },
    window:{setTimeout:(fn,delay)=>{delays.push(delay);timers.push(fn);return timers.length;},clearTimeout:id=>{timers[id-1]=()=>{};}} });
  vm.runInContext(`${preparationCode} globalThis.wait = waitForVideoPlayback;`,context);
  return {wait:context.wait,calls,timers,delays};
}
test('short preparations check early then back off, respecting queue and old server intervals',async()=>{
  const h=preparationHarness([...Array(5).fill({state:'preparing',retry_after_ms:250}),
    {state:'queued',retry_after_ms:3500},{state:'preparing',retry_after:4},'ready']);
  const pending=h.wait('/api/attachments/7?playback=compat',new AbortController().signal);
  for(let i=0;i<7;i++){await tick();h.timers.shift()();}
  await pending;
  assert.deepEqual(h.delays,[250,500,1000,2000,3000,3500,4000]);
});
test('a stuck status request is cancelled individually without aborting the whole viewer',async()=>{
  const controller=new AbortController();
  const h=preparationHarness(['preparing'],(_request,ms,cancel)=>{
    assert.equal(ms,10000);cancel();return Promise.reject(new Error('timeout'));
  });
  await assert.rejects(h.wait('/api/attachments/7?playback=compat',controller.signal),/timeout/);
  assert.ok(h.calls[0].options.signal.aborted);assert.ok(!controller.signal.aborted);
});
test('a fallback video poster never enters the synchronous legacy playback route',()=>{
  const s=readFileSync(new URL('../static/js/image-sources.js',import.meta.url),'utf8');
  const start=s.indexOf('  const attachmentPlaybackUrl =');
  const resolve=vm.runInNewContext(s.slice(start,s.indexOf('\n  };',start)+5)+'\nattachmentPlaybackUrl',{URL,location:{href:'https://takt.test/'}});
  const src=new URL(resolve({url:'/api/attachments/7?fixture=1'}));
  assert.equal(src.searchParams.get('playback_ready'),'1');assert.equal(src.searchParams.get('fixture'),'1');
  assert.equal(resolve({url:'blob:source'}),'blob:source');
});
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
