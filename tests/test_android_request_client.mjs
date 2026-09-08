import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source = readFileSync(new URL('../native-shell/android-requests.js', import.meta.url), 'utf8');
class Progress extends Event { constructor(type, values) { super(type); Object.assign(this, values); } }
function harness({android = true, hold = false} = {}) {
  const calls = [], pending = new Map();
  class XHR extends EventTarget {
    constructor() { super(); this.upload = new EventTarget(); }
    open() {} setRequestHeader() {} send() { throw Error('body sent through broken WebView path'); } abort() {}
  }
  const fallback = async () => new Response('fallback');
  const invoke = async (command, args) => {
    calls.push({command, args});
    if (command === 'native_request_start') pending.set(args.id, {...args, chunks:[], loaded:0});
    if (command === 'native_request_cancel') pending.delete(args.id);
    if (command === 'native_request_chunk') {
      const request = pending.get(args.id), bytes = Buffer.from(args.body, 'base64');
      request.chunks.push(bytes); request.loaded += bytes.length;
      request.events.onmessage({type:'progress', loaded:request.loaded, total:request.total});
      if (request.loaded === request.total && !hold) request.events.onmessage({type:'response', status:200, headers:{'content-type':'application/json'}, body:Buffer.from('{"ok":true}').toString('base64')});
    }
  };
  const window = {fetch:fallback, __TAURI__:{core:{invoke, Channel:class {}}}};
  vm.runInNewContext(source, {window, navigator:{userAgent:android?'Android':'Windows'}, location:{href:'https://tauri.localhost/',origin:'https://tauri.localhost'}, XMLHttpRequest:XHR,
    URL, Request, Response, Headers, AbortController, DOMException, Event, ProgressEvent:Progress, crypto, atob, btoa, Uint8Array, setTimeout, clearTimeout});
  return {window, calls, pending, XHR, fallback};
}
test('Android forwards exact login JSON and headers through IPC rather than bodyless interception', async () => {
  const h = harness(), body = JSON.stringify({username:'Meguneri', password:'fixture-only-💕'});
  const response = await h.window.fetch('/api/auth/login', {method:'POST',headers:{'Content-Type':'application/json'},body});
  assert.deepEqual(await response.json(), {ok:true});
  const request = [...h.pending.values()][0];
  assert.equal(Buffer.concat(request.chunks).toString(),body);
  assert.equal(request.path,'/api/auth/login'); assert.equal(request.headers['content-type'],'application/json');
});
test('multipart upload preserves every byte, boundary, spoiler, progress and JSON response', async () => {
  const h = harness(), xhr = new h.XHR(), progress=[];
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
test('aborted XHR emits abort/loadend and cancels native work', async () => {
  const h=harness({hold:true}),xhr=new h.XHR(); let aborted=false;
  xhr.open('POST','/api/chats/1/attachments');
  xhr.upload.addEventListener('progress',()=>xhr.abort());
  xhr.addEventListener('abort',()=>{aborted=true;});
  const done=new Promise(resolve=>xhr.addEventListener('loadend',resolve));
  xhr.send('fixture');await done;
  assert.equal(aborted,true);assert.equal(xhr.status,0);assert.ok(h.calls.some(call=>call.command==='native_request_cancel'));
});
test('GET, external requests and Windows retain their existing transport', async () => {
  const h=harness(); assert.equal(await (await h.window.fetch('/api/session')).text(),'fallback');
  assert.equal(await (await h.window.fetch('https://outside.test/api/send',{method:'POST',body:'x'})).text(),'fallback');
  assert.equal(h.calls.length,0);const desktop=harness({android:false});assert.equal(desktop.window.fetch,desktop.fallback);
});
test('already aborted login never reaches native transport', async () => {
  const h=harness(),controller=new AbortController();controller.abort();
  await assert.rejects(h.window.fetch('/api/auth/login',{method:'POST',body:'{}',signal:controller.signal}),{name:'AbortError'});
  assert.equal(h.calls.length,0);
});
