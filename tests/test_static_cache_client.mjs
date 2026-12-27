import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/service-worker.js',import.meta.url),'utf8');
function setup(){
 const entries=new Map();
 const cache={keys:async()=>[...entries.keys()].map(url=>new Request(url)),delete:async key=>entries.delete(key.url),
 put:async(key,value)=>entries.set(key.url,value),match:async key=>entries.get(key.url)?.clone()};
 const context=vm.createContext({URL,Headers,Response,Request});
 vm.runInContext(source.slice(0,source.indexOf("self.addEventListener('install'"))+'globalThis.store=storeStaticAsset;',context);
 return {cache,entries,store:context.store};
}
test('static cache replaces old releases and limits stored entry count',async()=>{
 const {cache,entries,store}=setup();
 await store(cache,new Request('https://takt.test/static/app.js?v=1'),new Response('old'));
 await store(cache,new Request('https://takt.test/static/app.js?v=2'),new Response('new'));
 assert.equal(entries.has('https://takt.test/static/app.js?v=1'),false);
 await Promise.all(Array.from({length:55},(_,i)=>store(cache,new Request(`https://takt.test/static/${i}.js`),new Response('data'))));
 assert.equal(entries.size,48);
});
test('static cache has a byte ceiling and skips oversized assets',async()=>{
 const {cache,entries,store}=setup();
 for(let i=0;i<6;i++)await store(cache,new Request(`https://takt.test/static/${i}.jpg`),new Response(new Uint8Array(7*1024*1024)));
 assert.equal(entries.size,4);
 await store(cache,new Request('https://takt.test/static/huge.jpg'),new Response(new Uint8Array(9*1024*1024)));
 assert.equal(entries.has('https://takt.test/static/huge.jpg'),false);
 assert.ok([...entries.values()].reduce((sum,response)=>sum+Number(response.headers.get('x-takt-cache-bytes')),0)<=32*1024*1024);
});

function intercept({cache, fetch}) {
  const handlers = {};
  vm.runInNewContext(source, {
    self: {location: {origin: 'https://takt.test'}, addEventListener: (name, handler) => handlers[name] = handler},
    caches: {open: async () => cache}, URL, Headers, Request, Response, AbortController, setTimeout, clearTimeout, fetch,
  });
  return async (path, headers) => {
    const writes = [];
    let response;
    handlers.fetch({
      request: new Request('https://takt.test' + path, {headers}),
      waitUntil: task => writes.push(task), respondWith: task => response = task,
    });
    const result = await response;
    await Promise.all(writes);
    return result;
  };
}

test('warm release hits need no network or disk writes, cold hits use one request', async () => {
  const {cache, entries} = setup();
  let requests = 0;
  const get = intercept({cache, fetch: async request => {
    requests++;
    const result = new Response(request.url);
    Object.defineProperty(result, 'type', {value: 'basic'});
    return result;
  }});
  for (const path of ['/assets/js/client.js', '/static/css/messenger.css']) {
    for (const version of ['old','new']) {
      const key = path + '?v=' + version;
      const before = requests;
      assert.equal(await (await get(key)).text(), 'https://takt.test' + key);
      const item = entries.get('https://takt.test' + key);
      assert.ok(item);
      assert.equal(await (await get(key)).text(), 'https://takt.test' + key);
      assert.equal(requests - before, 1);
      assert.equal(entries.get('https://takt.test' + key), item);
    }
  }
  assert.equal(await get('/api/state'), undefined);
  assert.equal(await get('/static/clip.mp4', {Range: 'bytes=0-15'}), undefined);
});

test('cache failure never blocks the network and unversioned assets still work offline', async () => {
  const fresh = new Response('fresh');
  const broken = intercept({cache: {match: async () => { throw Error('unavailable'); }}, fetch: async () => fresh});
  assert.equal(await (await broken('/static/js/example.js?v=3')).text(), 'fresh');
  const offline = intercept({cache: {match: async () => new Response('saved')}, fetch: async () => { throw Error('offline'); }});
  assert.equal(await (await offline('/static/image.png')).text(), 'saved');
});

test('one delayed write cannot keep the old worker alive for the entire queue during an update', async () => {
  const {cache, entries} = setup();
  const handlers = {}, waiting = [], timers = new Map(), put = cache.put;
  let release;
  const blocked = new Promise(resolve => {release = resolve;});
  cache.put = async (...args) => {await blocked; return put(...args);};
  const context = vm.createContext({
    self: {location:{origin:'https://takt.test'}, addEventListener:(name, fn) => handlers[name] = fn},
    URL, Request, Response, Headers, AbortController, caches: {open: async () => cache},
    setTimeout: (fn, ms) => {timers.set(fn, ms); return fn;},
    clearTimeout: fn => timers.delete(fn),
    fetch: async () => {
      const response = new Response('fresh');
      Object.defineProperty(response, 'type', {value:'basic'});
      return response;
    },
  });
  vm.runInContext(source, context);
  const urls = ['a','b'].map(name => 'https://takt.test/static/' + name + '.js?v=1');
  for (const url of urls) {
    let response;
    handlers.fetch({request:new Request(url), waitUntil:task => waiting.push(task), respondWith:task => response = task});
    assert.equal(await (await response).text(), 'fresh');
  }
  assert.equal(waiting.length, 2);
  assert.deepEqual([...timers.values()], [2500, 2500]);
  for (const fn of timers.keys()) fn();
  await Promise.all(waiting);
  assert.equal(timers.size, 0);
  assert.equal(entries.size, 0);
  release();
  await vm.runInContext('staticCacheWrites', context);
  assert.deepEqual([...entries.keys()], urls);
});

test('a burst of small assets does not reread all cached responses per write', async () => {
  const {cache, store, entries} = setup();
  let matches = 0;
  const lookup = cache.match;
  cache.match = key => { matches++; return lookup(key); };
  await Promise.all(Array.from({length: 55}, (_, i) =>
    store(cache, new Request('https://takt.test/static/' + i + '.js'), new Response('js'))));
  assert.equal(entries.size, 48);
  assert.ok(matches <= 55, 'Repeated cache reads: ' + matches);
});

test('slow cache cannot block boot and its exact response remains useful after a failed network fallback', async () => {
  for (const blocked of [true, false]) {
    const handlers = {}, waiting = [], timers = new Map();
    let response, reads = 0, requests = 0, finish;
    const stall = new Promise(resolve => {finish = resolve;});
    vm.runInNewContext(source, {
      self: {location:{origin:'https://takt.test'}, addEventListener:(name, fn) => handlers[name] = fn},
      URL, Request, Response, Headers, AbortController,
      setTimeout: (fn, ms) => {timers.set(fn, ms); return fn;},
      clearTimeout: fn => timers.delete(fn),
      caches: {open: async () => blocked ? stall : {match() {reads++; return stall;}}},
      fetch: async () => {
        requests++;
        if (!blocked) throw Error('offline');
        const fresh = new Response('fresh');
        Object.defineProperty(fresh, 'type', {value:'basic'});
        return fresh;
      },
    });
    handlers.fetch({request:new Request('https://takt.test/static/js/app.js?v=3'),
      waitUntil:task => waiting.push(task), respondWith:task => response = task});
    await new Promise(setImmediate);
    for (const [fn, ms] of timers) if (ms === 500) fn();
    await new Promise(setImmediate);
    assert.equal(requests, 1);
    if (blocked) {
      assert.equal(await (await response).text(), 'fresh');
      for (const [fn, ms] of timers) if (ms === 1200) fn();
    } else {
      finish(new Response('saved'));
      assert.equal(await (await response).text(), 'saved');
      assert.equal(reads, 1);
    }
    await Promise.all(waiting);
    assert.equal(timers.size, 0);
  }
});
