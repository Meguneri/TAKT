import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source = readFileSync(new URL('../native-shell/android-requests.js', import.meta.url), 'utf8');
test('bundled mutation transport is authorized on Android, macOS and Windows only', () => {
  const capability = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/android-request-body.json', import.meta.url), 'utf8'));
  for (const platform of ['android', 'macOS', 'windows']) assert.ok(capability.platforms.includes(platform), `${platform} must be allowed to send`);
  for (const permission of ['allow-native-request-start', 'allow-native-request-chunk', 'allow-native-request-cancel']) assert.ok(capability.permissions.includes(permission));
  assert.equal(capability.local, true);
  assert.equal(capability.remote, undefined);
  assert.deepEqual(capability.webviews, ['main']);
  assert.equal(capability.windows, undefined);
});
class Progress extends Event { constructor(type, values) { super(type); Object.assign(this, values); } }
function harness({platform = 'Android', binary = false, hold = false, brokenReads = false, stalledReads = false, earlyResponse = false, nativeRealtimeStatus = 200, nativeRealtimeFailure = false, requestClass = Request} = {}) {
  const calls = [], pending = new Map(), webviewReads = [];
  class XHR extends EventTarget {
    constructor() { super(); this.upload = new EventTarget(); }
    open() {} setRequestHeader() {} send() { throw Error('body sent through broken WebView path'); } abort() {}
  }
  const fallback = async (input) => { webviewReads.push(String(input)); if (stalledReads) return new Promise(() => {}); if (brokenReads) throw new TypeError('Failed to fetch'); return new Response('fallback'); };
  const invoke = async (command, args, options) => {
    calls.push({command, args});
    if (command === 'native_request_capabilities') return binary;
    if (command === 'native_request_start') {
      if (nativeRealtimeFailure && args.path.startsWith('/api/events')) throw new TypeError('Native connection unavailable');
      pending.set(args.id, {...args, chunks:[], loaded:0});
      if (args.total === 0 && !hold) {
        const media = args.path.includes('__takt_native_complete=1');
        args.events.onmessage({type:'response', status:args.path.startsWith('/api/events') ? nativeRealtimeStatus : 200, headers:{'content-type':media?'video/mp4':'application/json'},
          body:Buffer.from(media?'video-fixture':'{"ok":true}').toString('base64')});
      }
    }
    if (command === 'native_request_cancel') pending.delete(args.id);
    if (command === 'native_request_chunk' || command === 'native_request_binary_chunk') {
      const id = command === 'native_request_binary_chunk' ? options.headers['x-takt-request-id'] : args.id;
      const request = pending.get(id), bytes = command === 'native_request_binary_chunk' ? Buffer.from(args) : Buffer.from(args.body, 'base64');
      if (earlyResponse && !request.loaded) {
        pending.delete(id);
        setTimeout(() => request.events.onmessage({type:'response', status:429,
          headers:{'content-type':'application/json','retry-after':'60'},
          body:Buffer.from('{"error":"Rate limited","retry_after":60}').toString('base64')}), 0);
        throw new Error('Request finished');
      }
      request.chunks.push(bytes); request.loaded += bytes.length;
      request.events.onmessage({type:'progress', loaded:request.loaded, total:request.total});
      if (request.loaded === request.total && !hold) request.events.onmessage({type:'response', status:200, headers:{'content-type':'application/json'}, body:Buffer.from('{"ok":true}').toString('base64')});
    }
  };
  const window = {fetch:fallback, __TAURI__:{core:{invoke, Channel:class {}}}};
  vm.runInNewContext(source, {window, navigator:{userAgent:platform}, location:{href:'https://tauri.localhost/',origin:'https://tauri.localhost'}, XMLHttpRequest:XHR,
    URL, Request:requestClass, Response, Headers, AbortController, DOMException, Event, ProgressEvent:Progress, crypto, atob, btoa, Uint8Array,
    setTimeout:(callback, delay)=>setTimeout(callback, stalledReads && delay===3500 ? 10 : delay), clearTimeout});
  return {window, calls, pending, XHR, fallback, webviewReads};
}
test('WebViews without throwIfAborted send once and respect pre-cancelled mutations', async () => {
  class OlderRequest extends Request {
    constructor(...args) {
      super(...args);
      Object.defineProperty(this.signal, 'throwIfAborted', {value: undefined});
    }
  }
  const h = harness({requestClass: OlderRequest});
  const url = '/api/chats/7/messages', init = {method: 'POST', body: 'hello'};
  assert.equal((await h.window.fetch(url, init)).ok, true);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.window.fetch(url, {...init, signal: controller.signal}), {name: 'AbortError'});
  assert.equal(h.calls.filter(call => call.command === 'native_request_start').length, 1);
  assert.equal(h.webviewReads.length, 0);
});
for (const binary of [false,true]) test(`${binary?'binary':'legacy'} early HTTP rejection wins over a late native upload chunk error`, async () => {
  const h = harness({earlyResponse:true,binary}), xhr = new h.XHR();
  let networkErrors = 0;
  xhr.open('POST','/api/chats/1/attachments'); xhr.responseType='json';
  xhr.addEventListener('error',()=>networkErrors++);
  const done = new Promise(resolve=>xhr.addEventListener('loadend',resolve));
  const form = new FormData();
  form.append('file',new Blob([new Uint8Array(150000)],{type:'image/png'}),'photo.png');
  xhr.send(form); await done;
  assert.equal(networkErrors,0);
  assert.equal(xhr.status,429);
  assert.equal(xhr.response.retry_after,60);
  assert.equal(xhr.getResponseHeader('Retry-After'),'60');
  if(binary) assert.ok(!h.calls.some(call=>call.command==='native_request_chunk'),'Never resend a possibly accepted binary chunk');
});
for (const platform of ['Android', 'Macintosh', 'Windows']) {
  test(`${platform} forwards exact message JSON and headers through IPC`, async () => {
    const h = harness({platform}), body = JSON.stringify({body:'Сообщение с macOS', client_id:'fixture-id'});
    const response = await h.window.fetch('/api/chats/1/messages', {method:'POST',headers:{'Content-Type':'application/json'},body});
    assert.deepEqual(await response.json(), {ok:true});
    const request = [...h.pending.values()][0];
    assert.equal(Buffer.concat(request.chunks).toString(),body);
    assert.equal(request.path,'/api/chats/1/messages'); assert.equal(request.headers['content-type'],'application/json');
  });
}
for (const platform of ['Android', 'Macintosh', 'Windows']) for (const binary of [false,true]) {
  test(`${platform} ${binary?'binary':'legacy'} multipart upload preserves every byte, boundary, spoiler, progress and JSON response`, async () => {
    const h = harness({platform,binary}), xhr = new h.XHR(), progress=[];
    xhr.open('POST','/api/chats/1/attachments'); xhr.responseType='json'; xhr.setRequestHeader('X-CSRF-Token','fixture');
    xhr.upload.addEventListener('progress', event=>progress.push(event.loaded));
    const done = new Promise((resolve,reject)=>{xhr.addEventListener('loadend',resolve);xhr.addEventListener('error',reject);});
    const bytes = new Uint8Array(150000).map((_,i)=>i%256), form=new FormData();
    form.append('file',new Blob([bytes],{type:'image/png'}),'test.png'); form.append('spoiler','1');
    xhr.send(form); await done;
    assert.equal(xhr.status,200); assert.equal(xhr.response.ok,true);
    const request=[...h.pending.values()][0];
    assert.equal(request.headers['x-csrf-token'],'fixture');
    const decoded=await new Response(Buffer.concat(request.chunks),{headers:{'content-type':request.headers['content-type']}}).formData();
    assert.deepEqual(new Uint8Array(await decoded.get('file').arrayBuffer()),bytes);
    assert.equal(decoded.get('spoiler'),'1'); assert.ok(progress.length>=3);
    assert.equal(progress.at(-1),request.total); assert.ok(request.chunks.every(chunk=>chunk.length<=65536));
  });
}
test('aborted XHR emits abort/loadend and cancels native work', async () => {
  const h=harness({hold:true}),xhr=new h.XHR(); let aborted=false;
  xhr.open('POST','/api/chats/1/attachments');
  xhr.upload.addEventListener('progress',()=>xhr.abort());
  xhr.addEventListener('abort',()=>{aborted=true;});
  const done=new Promise(resolve=>xhr.addEventListener('loadend',resolve));
  xhr.send('fixture');await done;
  assert.equal(aborted,true);assert.equal(xhr.status,0);assert.ok(h.calls.some(call=>call.command==='native_request_cancel'));
});
test('Windows GET and all external requests retain their existing transport', async () => {
  const h=harness();
  assert.equal(await (await h.window.fetch('https://outside.test/api/send',{method:'POST',body:'x'})).text(),'fallback');
  assert.equal(h.calls.length,0);
  for (const platform of ['Windows']) {
    const desktop=harness({platform});
    assert.equal(await (await desktop.window.fetch('/api/session')).text(),'fallback');
    assert.equal(await (await desktop.window.fetch('https://outside.test/api/send',{method:'POST',body:'x'})).text(),'fallback');
    assert.equal(desktop.calls.length,0);
  }
});
test('Android synchronization avoids suspended WebView reads from the first request', async () => {
  const h=harness({platform:'Android',stalledReads:true});
  for (const path of ['/api/state', '/api/session', '/api/version', '/api/chats/7/messages?peek=1&limit=80']) {
    assert.deepEqual(await (await h.window.fetch(path)).json(), {ok:true});
  }
  assert.equal(h.webviewReads.length,0,'resuming must not spend 3.5 seconds on a suspended WebView before every native fallback');
  assert.equal(h.calls.filter(call=>call.command==='native_request_start').length,4);
});

test('Android realtime uses cancellable native IPC while media retain WebView caching', async () => {
  const h=harness({platform:'Android',hold:true}), controller=new AbortController();
  assert.equal(await (await h.window.fetch('/api/attachments/7?preview=thumb')).text(),'fallback');
  const realtime=h.window.fetch('/api/events?after=4&wait=20000',{signal:controller.signal});
  await new Promise(resolve=>setImmediate(resolve));
  const started=h.calls.filter(call=>call.command==='native_request_start');
  assert.deepEqual(started.map(call=>call.args.path),['/api/events?after=4&wait=20000']);
  controller.abort();
  await assert.rejects(realtime,error=>error.name==='AbortError');
  assert.ok(h.calls.some(call=>call.command==='native_request_cancel'));
});
test('Android realtime falls back to WebView if native session or transport fails, but not after cancellation', async () => {
  for (const options of [{nativeRealtimeStatus:401}, {nativeRealtimeFailure:true}]) {
    const h=harness({platform:'Android',...options});
    assert.equal(await (await h.window.fetch('/api/events?after=4&wait=20000')).text(),'fallback');
    assert.equal(h.calls.filter(call=>call.command==='native_request_start').length,1);
  }
  const h=harness({platform:'Android',hold:true}),controller=new AbortController();
  const request=h.window.fetch('/api/events?after=4&wait=20000',{signal:controller.signal});
  await new Promise(resolve=>setImmediate(resolve));controller.abort();
  await assert.rejects(request,{name:'AbortError'});
  assert.equal(h.calls.filter(call=>call.command==='native_request_start').length,1);
});
test('macOS uses cancellable IPC for API reads while media and external URLs retain their cached transport', async () => {
  const h=harness({platform:'Macintosh'});
  assert.deepEqual(await (await h.window.fetch('/api/session')).json(),{ok:true});
  assert.deepEqual(await (await h.window.fetch('/api/events?after=4&wait=20000')).json(),{ok:true});
  assert.equal(await (await h.window.fetch('/api/users/1/avatar')).text(),'fallback');
  assert.equal(await (await h.window.fetch('https://outside.test/api/state')).text(),'fallback');
  const reads=h.calls.filter(call=>call.command==='native_request_start');
  assert.deepEqual(reads.map(call=>call.args.path),['/api/session','/api/events?after=4&wait=20000']);
  assert.ok(reads.every(call=>call.args.method==='GET'&&call.args.total===0));
});
test('macOS complete video Blob bypasses the unsupported custom-protocol fetch through IPC', async () => {
  const h=harness({platform:'Macintosh'});
  const response=await h.window.fetch('takt-api://localhost/api/attachments/7?playback=1&__takt_native_token=secret&__takt_native_complete=1');
  assert.equal(response.headers.get('content-type'),'video/mp4');
  assert.equal(await response.text(),'video-fixture');
  const reads=h.calls.filter(call=>call.command==='native_request_start');
  assert.equal(reads.length,1);
  assert.equal(reads[0].args.path,'/api/attachments/7?playback=1&__takt_native_complete=1');
  assert.equal(reads[0].args.method,'GET');
  assert.equal(reads[0].args.total,0);
  const android=harness({platform:'Android'});
  assert.equal(await (await android.window.fetch('/api/attachments/7?__takt_native_complete=1')).text(),'fallback');
  assert.equal(android.calls.length,0);
});
test('already aborted login never reaches native transport', async () => {
  const h=harness(),controller=new AbortController();controller.abort();
  await assert.rejects(h.window.fetch('/api/auth/login',{method:'POST',body:'{}',signal:controller.signal}),{name:'AbortError'});
  assert.equal(h.calls.length,0);
});


test('Android recovers failed WebView API reads through native IPC without changing media transport', async () => {
  const h=harness({brokenReads:true});
  assert.deepEqual(await (await h.window.fetch('/api/session')).json(),{ok:true});
  assert.deepEqual(await (await h.window.fetch('/api/state')).json(),{ok:true});
  assert.equal(h.calls.filter(call=>call.command==='native_request_start').length,2);
  assert.ok(h.calls.every(call=>call.command==='native_request_start' && call.args.method==='GET' && call.args.total===0));
  await assert.rejects(h.window.fetch('/api/attachments/7?preview=thumb'),TypeError);
  await assert.rejects(h.window.fetch('/api/users/1/avatar'),TypeError);
  assert.equal(h.calls.length,2);
});


test('stalled Android startup retries before the connection deadline', async () => {
  const h=harness({stalledReads:true});
  assert.deepEqual(await (await h.window.fetch('/api/version?connection=fixture')).json(),{ok:true});
  assert.equal(h.calls[0].args.path,'/api/version?connection=fixture');
});
test('stalled Android and Windows history reads move to native transport promptly', async () => {
  for (const platform of ['Android', 'Windows']) {
    const h=harness({platform,stalledReads:true});
    const history=h.window.fetch('/api/chats/1/messages?read=1&through=42&limit=80');
    const response=await Promise.race([history,new Promise((_,reject)=>setTimeout(()=>reject(Error('history stayed on WebView')),250))]);
    assert.deepEqual(await response.json(),{ok:true});
    assert.equal(h.calls.find(call=>call.command==='native_request_start')?.args.path,'/api/chats/1/messages?read=1&through=42&limit=80');
  }
});
test('cancelled Android read never falls back and native fallback remains cancellable', async () => {
  const h=harness({brokenReads:true,hold:true}),controller=new AbortController();
  const read=h.window.fetch('/api/session',{signal:controller.signal});
  await new Promise(setImmediate);controller.abort();
  await assert.rejects(read,{name:'AbortError'});
  assert.ok(h.calls.some(call=>call.command==='native_request_cancel'));
  const before=h.calls.length;
  await assert.rejects(h.window.fetch('/api/state',{signal:controller.signal}),{name:'AbortError'});
  assert.equal(h.calls.length,before);
});

test('settings reads on Android skip the WebView queue immediately',async()=>{
  const h=harness({platform:'Android'});
  for (const path of ['/api/sessions','/api/account/security','/api/notifications/settings']){
    assert.equal((await h.window.fetch(path)).status,200);
  }
  assert.deepEqual(h.webviewReads,[]);
  assert.equal(h.calls.filter(call=>call.command==='native_request_start').length,3);
});
