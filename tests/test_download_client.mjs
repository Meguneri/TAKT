import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/media-download.js',import.meta.url),'utf8');
function harness(ok=true,native=null){
 const button={disabled:false,title:'Скачать',dataset:{}},secondaryButton={disabled:false,title:'',dataset:{}},calls=[];const context=vm.createContext({URL,AbortController,location:{href:'https://takt.test/',origin:'https://takt.test'},viewerItems:[{url:'/api/attachments/7',kind:'video',download:'original.webm'}],viewerIndex:0,mediaViewerDownload:button,mediaViewerVideoDownload:secondaryButton,tr:ru=>ru,waitForClientOperation:p=>p,fetch:async(url,options)=>{calls.push({url:String(url),options});return {ok,headers:{get:()=>ok?'video/webm':'application/json'}};},window:{TaktNativeDownloads:native,TaktDownloads:{download:(...args)=>{calls.push(args);return true;}}},showToast:message=>calls.push(message)});
 vm.runInContext(source + 'globalThis.api = window.TaktMediaDownload({ ...globalThis, getItem: () => viewerItems[viewerIndex] });',context);
 return {button,secondaryButton,calls,context,download:context.api.downloadViewerMedia,reset:context.api.resetDownloadStatus};
}
test('Android receives the original attachment URL, filename and server MIME after authenticated preflight',async()=>{const h=harness();await h.download();assert.equal(h.calls[0].options.credentials,'same-origin');assert.equal(h.calls[0].options.method,'HEAD');assert.equal(h.calls[1][0],'https://takt.test/api/attachments/7?download=1');assert.equal(h.calls[1][1],'original.webm');assert.equal(h.calls[1][2],'video/webm');assert.equal(h.button.disabled,false);});
test('an authorization error is never handed to the downloader as a video file',async()=>{const h=harness(false);await h.download();assert.equal(h.calls.some(Array.isArray),false);assert.match(h.calls.at(-1),/Не удалось скачать/);assert.equal(h.button.disabled,false);});

test('native documents preserve names and unusual or absent extensions, progress restores the button',async()=>{
 for(const name of ['README','main.c','данные.parquet','архив.tar.gz','.gitignore']) {
  let received;
  const h=harness(true,{download:async(url,fileName,onProgress)=>{
   received={url,fileName}; onProgress({received:65536,total:131072});
   assert.equal(h.button.dataset.downloadProgress,'50%'); assert.equal(h.button.disabled,true);
   return {status:'saved'};
  }});
  await h.download({url:'takt-api://localhost/api/attachments/7',kind:'file',download:name,mime:'application/octet-stream'});
  assert.equal(received.fileName,name); assert.equal(h.calls.length,1);
  assert.equal(h.button.disabled,false); assert.equal(h.button.title,'Скачать'); assert.equal(h.button.dataset.downloadProgress,undefined);
 }
});

test('native cancellation stays silent and an IO failure releases the button without downloading again',async()=>{
 for(const fails of [false,true]) {
  const h=harness(true,{download:async()=>{if(fails)throw new Error('disk full');return {status:'cancelled'};}});
  await h.download(); assert.equal(h.button.disabled,false); assert.equal(h.calls.length,fails?1:0);
  if(fails) assert.match(h.calls[0],/Не удалось скачать/);
 }
});

test('both viewer download controls share progress and prevent duplicate requests until publication completes',async()=>{
 let complete,calls=0,progressUpdates=0;
 const h=harness(true,{download:async(_url,_name,onProgress)=>{
  calls++;
  onProgress({received:500,total:1000});
  onProgress({received:504,total:1000});
  return new Promise(resolve=>complete=resolve);
 }});
 h.button.dataset = new Proxy(h.button.dataset, { set(target, key, value) {
  if (key === 'downloadProgress') progressUpdates++;
  target[key] = value;
  return true;
 }});
 const pending=h.download();
 assert.equal(progressUpdates,1);
 for(const button of [h.button,h.secondaryButton]) {assert.equal(button.disabled,true);assert.equal(button.dataset.downloadProgress,'50%');}
 await h.download();assert.equal(calls,1);
 complete({status:'saved'});await pending;
 for(const button of [h.button,h.secondaryButton]) {assert.equal(button.disabled,false);assert.equal(button.dataset.downloadBusy,undefined);}
});

test('photo handoff uses the original, skips success UI, and never sends failed checks to the OS',async()=>{
 for(const ok of [true,false]){
  const h=harness(ok);
  await h.download({url:'/api/attachments/12?preview=full',originalUrl:'/api/attachments/12',kind:'image',download:'photo.png'});
  assert.equal(h.calls[0].options.method,'HEAD');
  assert.equal(h.calls[0].url,'https://takt.test/api/attachments/12?download=1');
  assert.equal(h.calls.filter(Array.isArray).length,ok?1:0);
  assert.deepEqual(h.calls.filter(value=>typeof value==='string'),ok?[]:['Не удалось скачать фото']);
  assert.equal(h.button.disabled,false);
 }
});

const photo = id => ({url:'/api/attachments/'+id,kind:'image',download:id+'.jpg'});
const tick = () => new Promise(resolve=>setImmediate(resolve));

test('two active transfers, deduplicated FIFO overflow and no stale jobs after logout', async()=>{
 const started=[];
 const h=harness(true,{download:(url,name)=>new Promise(resolve=>started.push({name,resolve}))});
 const a=h.download(photo(1)), b=h.download(photo(2)), c=h.download(photo(3)), d=h.download(photo(4));
 await h.download(photo(3));
 assert.deepEqual(started.map(job=>job.name),['1.jpg','2.jpg']);
 started[1].resolve({status:'saved'}); await b; await tick();
 assert.deepEqual(started.map(job=>job.name),['1.jpg','2.jpg','3.jpg']);
 h.reset();
 started[0].resolve({status:'saved'}); started[2].resolve({status:'saved'});
 await Promise.all([a,c,d]); assert.equal(started.length,3);
 const again=h.download(photo(4)); assert.equal(started[3].name,'4.jpg');
 started[3].resolve({status:'saved'}); await again;
 assert.deepEqual(h.calls,[]);
});

test('stale browser HEAD and blob results cannot start a download after logout',async()=>{
 for (const attachment of [true,false]) {
  const h=harness();
  if (!attachment) h.context.window.TaktDownloads=null;
  let finish, signal;
  h.context.fetch=(_url,options)=>new Promise(resolve=>{finish=resolve;signal=options.signal;});
  let clicks=0;
  h.context.document={body:{append(){}},createElement:()=>({click(){clicks++;},remove(){}})};
  const job=h.download(attachment ? photo(5) : {kind:'image',url:'/api/avatar/5.png'});
  await tick();
  vm.runInContext(readFileSync(new URL('../static/js/account-actions.js',import.meta.url),'utf8'),h.context);
  const actions=h.context.window.TaktAccountActions({
    session:{}, resetDownloadStatus:h.reset, cancelVoiceRecording(){},clearReadyMediaPreviews(){},
    revealedSpoilers:new Set(),activeUploadRequests:new Set(),hasCall:()=>false,
    persistDraft:()=>new Promise(()=>{}),waitForClientOperation:p=>p,
  });
  // The outgoing request must be invalidated before logout awaits the draft or server.
  actions.logout();
  finish({ok:true,headers:{get:()=> 'image/jpeg'},blob:async()=>new Blob(['test'],{type:'image/jpeg'})});
  await job;
  assert.deepEqual(h.calls,[]); assert.equal(clicks,0); assert.ok(signal.aborted);
 }
});
