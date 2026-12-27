import {clientMetricsSource} from './helpers/client-workflows.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

function client({supported = ['longtask','long-animation-frame'], requestJson, ...options} = {}) {
  const observers = new Map(), listeners = new Map(), sent = [], timers = new Map();
  let time = 100, id = 123, generation = 1, timerId = 0;
  class PerformanceObserver {
    static supportedEntryTypes = supported;
    constructor(callback) { this.callback = callback; }
    observe({type}) { observers.set(type, this.callback); }
  }
  const document = {documentElement: {dataset:{shellVersion:'0.8.135'}}, visibilityState: 'visible',
    addEventListener: (event, fn) => listeners.set(event, fn)};
  const context = vm.createContext({window: {
    clearTimeout: key => timers.delete(key),
    setTimeout: (fn, delay) => { timers.set(++timerId, {fn, delay}); return timerId; },
  }, performance:{now:() => time}, PerformanceObserver,
  navigator: {onLine:true, userAgent:'Windows private-agent-details'}, document});
  vm.runInContext(clientMetricsSource, context);
  const metrics = context.window.TaktClientMetrics({
    getUserId: () => id, getSessionGeneration: () => generation, mobileLayoutPreference: {matches:false},
    requestJson: requestJson || (async (path, options) => { sent.push([path, JSON.parse(options.body)]); }), ...options,
  });
  return {...metrics, sent, timers, advance: ms => { time += ms; },
    switchUser: user => { id = user; generation += 1; },
    visibility: state => { document.visibilityState = state; listeners.get('visibilitychange')(); },
    entry: (type, duration, startTime = time) => observers.get(type)?.({getEntries: () => [
      {duration, startTime, name: 'Secret text', scripts:[{sourceURL:'https://private.invalid/'}]},
    ]}),
  };
}

test('metrics identify app platform and public release without private context',async()=>{
  for (const [platform,android,desktop,mac,mobile] of [
    ['android',true,false,false,true],['windows',false,true,false,false],['macos',false,true,true,false],
    ['web-mobile',false,false,false,true],['web-desktop',false,false,false,false],
  ]) {
    const hash='sha256-'+'a'.repeat(64);
    const instance = client({packagedAndroid:android,packagedDesktop:desktop,packagedMac:mac,nativeShellDetected:android||desktop,
      clientRelease:hash,mobileLayoutPreference:{matches:mobile}});
    instance.recordUiMetric('chat_open_ms','warm',123);
    await instance.flushOperationalMetrics();
    assert.deepEqual(instance.sent,[['/api/metrics',{samples:[{metric:'chat_open_ms',dimension:'warm',value:123}],
      platform,release:android||desktop?'0.8.135':hash}]]);
  }
});

test('failed metric submission retains a bounded batch for the existing retry path',async()=>{
  let ok = false; const batches = [];
  const instance = client({requestJson:async(path,{body}) => {
    batches.push(JSON.parse(body)); if (!ok) throw new Error('offline');
  }});
  instance.recordOperationalMetric('ui_render_ms','mobile',70);
  await instance.flushOperationalMetrics();
  assert.deepEqual([...instance.timers.values()].map(t => t.delay),[15000]);
  ok = true;
  await instance.flushOperationalMetrics();
  assert.deepEqual(batches[0],batches[1]);
  assert.equal(batches[1].release, 'unknown');
  assert.deepEqual(batches[1].samples,[{metric:'ui_render_ms',dimension:'mobile',value:70}]);
  assert.equal(instance.timers.size, 0);
});

test('local minute keeps frame and local message timing apart from telemetry and forgets expired entries', async () => {
  const instance = client();
  const {localTiming: stats} = instance;
  const complete = stats.beginSend();
  instance.advance(77); complete();
  stats.retryPreview();
  instance.entry('long-animation-frame', 49);
  instance.entry('long-animation-frame', 58.4);
  instance.entry('long-animation-frame', 198.9);
  instance.entry('long-animation-frame', NaN);
  assert.equal(instance.timers.size,0);
  await instance.flushOperationalMetrics();
  assert.equal(instance.sent.length,0);
  instance.entry('longtask', 691);
  instance.entry('longtask', 692);
  assert.deepEqual({...stats.report()}, {seconds:1,source:'long-animation-frame',slow:2,longest:199,sends:1,maxSend:77,previews:1});
  await instance.flushOperationalMetrics();
  assert.equal(instance.sent.length,1);
  assert.deepEqual(instance.sent[0][1].samples, [{metric:'ui_long_task_ms', dimension:'desktop',value:691}]);
  instance.advance(59500);
  stats.retryPreview();
  instance.advance(500);
  assert.deepEqual({...stats.report()}, {seconds:60,source:'long-animation-frame',slow:0,longest:0,sends:0,maxSend:0,previews:1});
});

test('fallbacks distinguish unsupported frame measurement, background time and outdated sends', () => {
  const instance = client({supported:['longtask']});
  const {localTiming:stats} = instance;
  instance.entry('longtask', 50);
  const complete = stats.beginSend();
  instance.advance(80); instance.visibility('hidden'); instance.advance(700);
  assert.equal(stats.report(),null);
  instance.entry('longtask', 700); stats.retryPreview();
  instance.visibility('visible'); complete();
  instance.entry('longtask', 650, 120);
  assert.deepEqual({...stats.report()}, {seconds:1,source:'longtask',slow:1,longest:50,sends:0,maxSend:0,previews:0});
  assert.equal(client({supported:[]}).localTiming.report().source,'');
});

test('account and session changes discard local samples, queued uploads and in-flight retries',async()=>{
  const requests=[];
  let reject;
  const instance = client({requestJson:async(path,{body}) => {
    requests.push(JSON.parse(body).samples);
    if (requests.length === 1) return new Promise((_,no) => { reject=no; });
  }});
  const {localTiming:stats}=instance;
  const done=stats.beginSend();
  instance.entry('longtask',70);
  const pending = instance.flushOperationalMetrics();
  stats.retryPreview();
  instance.advance(50); instance.switchUser(456);
  done(); reject(new Error('late'));
  await pending;
  assert.equal(stats.report().previews,0);
  assert.equal(stats.report().sends,0);
  assert.equal(instance.timers.size,0);
  instance.entry('long-animation-frame',100,100);
  assert.equal(stats.report().slow,0);
  instance.entry('longtask',90);
  instance.switchUser(456);
  await instance.flushOperationalMetrics();
  assert.equal(requests.length,1);
  instance.entry('longtask',150);
  await instance.flushOperationalMetrics();
  assert.deepEqual(requests[1],[{metric:'ui_long_task_ms',dimension:'desktop',value:150}]);
  instance.switchUser(null);
  assert.equal(stats.report(),null);
});
