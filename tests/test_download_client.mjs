import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
function harness(ok=true){
 const button={disabled:false},calls=[];const context=vm.createContext({URL,AbortController,location:{href:'https://takt.test/',origin:'https://takt.test'},viewerItems:[{url:'/api/attachments/7',kind:'video',download:'original.webm'}],viewerIndex:0,mediaViewerDownload:button,tr:ru=>ru,waitForClientOperation:p=>p,fetch:async(url,options)=>{calls.push({url:String(url),options});return {ok,headers:{get:()=>ok?'video/webm':'application/json'}};},window:{TaktDownloads:{download:(...args)=>{calls.push(args);return true;}}},showToast:message=>calls.push(message)});
 const start=source.indexOf('  const downloadViewerMedia =');vm.runInContext(source.slice(start,source.indexOf('  const openMediaViewer =',start))+'globalThis.download=downloadViewerMedia;',context);return {button,calls,download:context.download};
}
test('Android receives the original attachment URL, filename and server MIME after authenticated preflight',async()=>{const h=harness();await h.download();assert.equal(h.calls[0].options.credentials,'same-origin');assert.equal(h.calls[0].options.method,'HEAD');assert.equal(h.calls[1][0],'https://takt.test/api/attachments/7?download=1');assert.equal(h.calls[1][1],'original.webm');assert.equal(h.calls[1][2],'video/webm');assert.equal(h.button.disabled,false);});
test('an authorization error is never handed to the downloader as a video file',async()=>{const h=harness(false);await h.download();assert.equal(h.calls.some(Array.isArray),false);assert.match(h.calls.at(-1),/Не удалось скачать/);assert.equal(h.button.disabled,false);});
