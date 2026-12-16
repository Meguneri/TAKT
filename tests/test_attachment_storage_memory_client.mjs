import { clientStorageSource, workflowSection } from './helpers/client-workflows.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const storageSource = readFileSync(new URL('../static/js/composer-storage.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const code = `
const waitForClientOperation = operation => operation;
${workflowSection(clientStorageSource, "  const clientDatabases =", "  let devicePublicKey")}
${storageSource}
const { durableComposerSnapshot, durableBlobCopy } = window.TaktComposerStorage({ tr: ru => ru, openClientDatabase, waitForClientOperation });
window.copySnapshot = durableComposerSnapshot;
window.copyFile = durableBlobCopy;
window.database = openClientDatabase;
`;

test('large albums use bounded detached reads and survive a real IndexedDB reload without staging records', {timeout:120000}, async () => {
  const server = createServer((request, response) => { response.setHeader('content-type','text/html'); response.end('<!doctype html><title>Isolated attachment persistence</title>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
    for (const mobile of [false,true]) {
      const context = await browser.newContext({isMobile:mobile,hasTouch:mobile,viewport:{width:mobile?390:1280,height:844}});
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.addScriptTag({content:code});
      const stats = await page.evaluate(async large => {
        const originalRead = Blob.prototype.arrayBuffer;
        const stats = {maximumRead:0,maximumActive:0,active:0,reads:0};
        Blob.prototype.arrayBuffer = async function() {
          stats.maximumRead=Math.max(stats.maximumRead,this.size); stats.reads++;
          if(this.size>1024*1024) throw new Error('A full-file copy would exceed the memory budget');
          stats.active++;stats.maximumActive=Math.max(stats.maximumActive,stats.active);
          try { return await originalRead.call(this); } finally { stats.active--; }
        };
        const bytes=new Uint8Array(1024*1024);bytes[0]=37;bytes[bytes.length-1]=219;
        const unit=new Blob([bytes]);const size=large?100:12;
        const attachments=Array.from({length:8},(_,index)=>({id:`attachment-${index}`,kind:'video',
          file:new File(Array(size).fill(unit),`video-${index}.mp4`,{type:'video/mp4',lastModified:1234})}));
        const [record, repeated] = await Promise.all([
          window.copySnapshot({key:'album',attachments}),
          window.copySnapshot({key:'same-source',attachments:[attachments[0]]}),
        ]);
        if(record.attachments[0].file!==repeated.attachments[0].file) throw new Error('A shared source was copied twice');
        Blob.prototype.arrayBuffer=originalRead;
        const db=await window.database('test-destination',db=>db.createObjectStore('records',{keyPath:'key'}));
        await new Promise((resolve,reject)=>{const tx=db.transaction('records','readwrite');tx.objectStore('records').put(record);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
        db.close();return {...stats,bytesPerFile:size*1024*1024};
      }, process.env.TAKT_LARGE_MEDIA_AUDIT === '1');
      assert.ok(stats.maximumRead<=1024*1024);
      assert.equal(stats.maximumActive,1,'Only one detached read may allocate payload buffers, even across simultaneous snapshots');
      await page.reload(); await page.addScriptTag({content:code});
      const restored = await page.evaluate(async () => {
        const db=await window.database('test-destination',()=>{});
        const record=await new Promise((resolve,reject)=>{const request=db.transaction('records').objectStore('records').get('album');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
        const result=[];
        for(const attachment of record.attachments) {
          const file=attachment.file;
          result.push({size:file.size,name:file.name,type:file.type,lastModified:file.lastModified,
            first:new Uint8Array(await file.slice(0,1).arrayBuffer())[0],last:new Uint8Array(await file.slice(-1).arrayBuffer())[0]});
        }
        const staging=await window.database('takt-blob-staging',()=>{});
        const count=await new Promise((resolve,reject)=>{const request=staging.transaction('chunks').objectStore('chunks').count();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
        return {result,count};
      });
      assert.equal(restored.count,0,'Scratch chunk records must be released after detachment');
      assert.equal(restored.result.length,8);
      restored.result.forEach((file,index)=>assert.deepEqual(file,{size:stats.bytesPerFile,name:`video-${index}.mp4`,type:'video/mp4',lastModified:1234,first:37,last:219}));
      const recovery=await page.evaluate(async()=>{
        const scratch=await window.database('takt-blob-staging',()=>{});
        await new Promise((resolve,reject)=>{const tx=scratch.transaction('chunks','readwrite');tx.objectStore('chunks').put({key:'terminated-tab',createdAt:Date.now()-2*86400000,blob:new Blob(['abandoned scratch'])});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
        const file=new File([new Uint8Array(3*1024*1024)],'retry.mp4',{type:'video/mp4'});
        const originalSlice=file.slice, originalReader=FileReader.prototype.readAsArrayBuffer;
        const inaccessible=new WeakSet();
        let reads=0;
        file.slice=function(...args){
          const chunk=originalSlice.apply(this,args);
          if(++reads===2){
            inaccessible.add(chunk);
            chunk.arrayBuffer=async()=>{throw new Error('Picker backing file disappeared');};
          }
          return chunk;
        };
        FileReader.prototype.readAsArrayBuffer=function(blob){
          if(inaccessible.has(blob)) throw new DOMException('Backing file disappeared','NotReadableError');
          return originalReader.call(this,blob);
        };
        let unreadable='';
        try{await window.copyFile(file);}catch(error){unreadable=error.code;}
        finally{delete file.slice;FileReader.prototype.readAsArrayBuffer=originalReader;}
        const retried=await window.copyFile(file);
        const cameraBytes=new Uint8Array(2*1024*1024);
        cameraBytes.set([255,216,255]);
        cameraBytes[cameraBytes.length-1]=217;
        const camera=new File([cameraBytes],'camera.jpg',{type:'image/jpeg'});
        camera.slice=(...args)=>{
          const chunk=originalSlice.apply(camera,args);
          chunk.arrayBuffer=async()=>new ArrayBuffer(0);
          return chunk;
        };
        const copiedCamera=await window.copyFile(camera);
        const actualCameraBytes=new Uint8Array(await copiedCamera.arrayBuffer());
        if(copiedCamera.name!==camera.name || copiedCamera.type!==camera.type
          || actualCameraBytes.length!==cameraBytes.length
          || !actualCameraBytes.every((byte,index)=>byte===cameraBytes[index])) throw new Error('FileReader must preserve camera bytes after an incomplete read');
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args){if(this.name==='chunks')throw new DOMException('Disk full','QuotaExceededError');return put.apply(this,args);};
        let quota='';try{await window.copyFile(new File([file],'quota.mp4'));}catch(error){quota=error.code;}finally{IDBObjectStore.prototype.put=put;}
        const afterQuota=await window.copyFile(new File([file],'after-quota.mp4'));
        const staging=await window.database('takt-blob-staging',()=>{});
        const count=await new Promise((resolve,reject)=>{const request=staging.transaction('chunks').objectStore('chunks').count();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
        return{unreadable,quota,size:retried.size,afterQuota:afterQuota.size,count};
      });
      assert.deepEqual(recovery,{unreadable:'INVALID_LOCAL_FILE',quota:'LOCAL_BLOB_STAGING_FAILED',size:3*1024*1024,afterQuota:3*1024*1024,count:0});
      await context.close();
    }
  } finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
});
