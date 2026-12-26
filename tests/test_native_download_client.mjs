import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../native-shell/downloads.js',import.meta.url),'utf8');

test('the download command is registered in both the native handler and its local permission manifest',()=>{
  for(const path of ['../src-tauri/build.rs','../src-tauri/src/lib.rs']) {
    assert.match(readFileSync(new URL(path,import.meta.url),'utf8'),/native_download_attachment/);
  }
  const capability=JSON.parse(readFileSync(new URL('../src-tauri/capabilities/local-native-transport.json',import.meta.url),'utf8'));
  assert.ok(capability.permissions.includes('allow-native-download-attachment'));assert.equal(capability.local,true);assert.equal(capability.remote,undefined);
  assert.match(readFileSync(new URL('../scripts/build-native-client.mjs',import.meta.url),'utf8'),/native-shell\/downloads\.js/);
});

function bridge({handoff=false,status='saved',failure=false,clockStep=0}={}) {
  let time=0;
  const calls=[];const context=vm.createContext({URL,Blob,btoa,Date:clockStep?{now:()=>{const now=time;time+=clockStep;return now;}}:Date,location:{href:'https://tauri.localhost/',origin:'https://tauri.localhost'},
    window:{setTimeout:callback=>queueMicrotask(callback),__TAURI__:{core:{Channel:class {},invoke:async(command,args)=>{
      calls.push({command,args});if(failure)throw new Error('Denied');
      args.onProgress.onmessage({received:65536,total:131072});
      return {fileName:'original.bin',mime:'application/octet-stream',handoffId:handoff?'handoff':null};
    }}},TaktDownloads:{publish:(...args)=>{calls.push(args);return true;},takeStatus:()=>status}}});
  vm.runInContext(source,context);
  return {download:context.window.TaktNativeDownloads.download,saveStickerPng:context.window.TaktNativeDownloads.saveStickerPng,context,calls};
}

test('Android sticker export publishes exact generated PNG bytes and preserves cancel/error states',async()=>{
  for(const status of ['saved','cancelled','failed']) {
    const h=bridge();
    h.context.window.TaktDownloads.saveStickerPng=(...args)=>{h.calls.push(args);return 'sticker-handoff';};
    h.context.window.TaktDownloads.takeStatus=()=>status;
    const bytes=new Uint8Array([0,255,13,10,128]);
    const task=h.saveStickerPng(new Blob([bytes],{type:'image/png'}),'Артас.png');
    if(status==='failed')await assert.rejects(task,/saved/);else assert.equal((await task).status,status);
    assert.deepEqual([...Buffer.from(h.calls[0][0],'base64')],[...bytes]);
    assert.equal(h.calls[0][1],'Артас.png');
  }
  const h=bridge();
  assert.equal(await h.saveStickerPng(new Blob(['x'],{type:'image/png'}),'hero.png'),null);
  h.context.window.TaktDownloads.saveStickerPng=()=>{throw new Error('Must not receive oversized payload');};
  await assert.rejects(h.saveStickerPng(new Blob([new Uint8Array(2*1024*1024+1)],{type:'image/png'}),'hero.png'),/Invalid/);
  await assert.rejects(h.saveStickerPng(new Blob(['x'],{type:'text/plain'}),'hero.png'),/Invalid/);
});
test('all bundled platforms download the original by ID without sending credentials or file bytes to JavaScript',async()=>{
  for(const origin of ['https://takt-api.localhost','http://takt-api.localhost','takt-api://localhost']) {
    const h=bridge(),progress=[];
    const result=await h.download(`${origin}/api/attachments/7?preview=thumb&__takt_native_token=private`,'original.bin',value=>progress.push(value));
    assert.equal(result.status,'saved');assert.equal(h.calls[0].command,'native_download_attachment');
    assert.equal(h.calls[0].args.attachmentId,7);assert.equal(h.calls[0].args.fileName,'original.bin');
    assert.equal(JSON.stringify(h.calls).includes('private'),false);assert.equal(progress[0].received,65536);
  }
});
test('external media keeps the previous downloader and native failures never downgrade to a buffered retry',async()=>{
  const h=bridge();assert.equal(await h.download('https://external.test/api/attachments/7','file'),null);assert.equal(h.calls.length,0);
  assert.equal(await h.download('takt-api://localhost/api/state','file'),null);
  await assert.rejects(h.download('takt-api://localhost/api/attachments/9007199254740993','file'));
  await assert.rejects(bridge({failure:true}).download('takt-api://localhost/api/attachments/7','file'),/Denied/);
});
test('Android waits for publication and distinguishes cancellation from a saved file',async()=>{
  for(const status of ['saved','cancelled','failed']) {
    const h=bridge({handoff:true,status});
    const promise=h.download('takt-api://localhost/api/attachments/7','original.bin');
    if(status==='failed')await assert.rejects(promise,/saved/);else assert.equal((await promise).status,status);
    assert.deepEqual(h.calls[1],['handoff','original.bin','application/octet-stream']);
  }
});

test('returning from a suspended WebView reports a completed Android save before checking the timeout',async()=>{
  const h=bridge({handoff:true,clockStep:11*60*1000});
  assert.equal((await h.download('takt-api://localhost/api/attachments/7','original.bin')).status,'saved');
  await assert.rejects(bridge({handoff:true,status:'pending',clockStep:11*60*1000}).download('takt-api://localhost/api/attachments/7','file'),/timed out/);
});

test('saving Aestryon uses only a local artwork ticket and waits for Android publication',async()=>{
  const h=bridge({handoff:true});
  const path='/api/appearance/aestryon/original/.abc_123.TK-1.sign';
  assert.equal(await h.download('https://example.org'+path,'wallpaper.png'),null);
  assert.equal(await h.download(path+'/other','wallpaper.png'),null);
  assert.equal(h.calls.length,0);
  const result=await h.download(path,'wallpaper.png');
  assert.equal(result.status,'saved');
  assert.equal(h.calls[0].args.wallpaperTicket,'.abc_123.TK-1.sign');
  assert.equal(h.calls[0].args.attachmentId,undefined);
  assert.equal(h.calls[1][0],'handoff');
});

test('Android queues chooser handoffs independently of parallel transfers and skips stale publication', async()=>{
 const h=bridge({handoff:true});
 const bridgeApi=h.context.window.TaktDownloads;
 const published=[];
 let release, active=true;
 bridgeApi.publish=(_id,name)=>{published.push(name);return true;};
 bridgeApi.takeStatus=()=>active?'pending':'saved';
 h.context.window.setTimeout=callback=>{release=callback;};
 const run=id=>h.download('takt-api://localhost/api/attachments/'+id,id+'.jpg',null,()=>id===1||active);
 const first=run(1), second=run(2);
 await new Promise(done=>setImmediate(done));
 assert.equal(h.calls.length,2);
 assert.equal(published.length,1);
 active=false; release();
 assert.equal((await first).status,'saved');
 assert.equal((await second).status,'cancelled');
 assert.equal(published.length,1);
});
