import { createMediaContext, imageSources } from './helpers/image-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
function harness(){
  const timers=[];const fetches=[];const revoked=[];let token=0;let objectUrl=0;
  const context=vm.createContext({
    crypto:{randomUUID:()=>String(++token)},
    window:{setTimeout:fn=>timers.push(fn)},
    URL:{createObjectURL:()=>`blob:native-avatar-${++objectUrl}`,revokeObjectURL:value=>revoked.push(value)},
    fetch:(value,options)=>new Promise((resolve,reject)=>fetches.push({value,options,resolve,reject})),
  });
  vm.runInContext(imageSources, context);
  const image=new EventTarget();image.dataset={};image.src='';
  return {context,load:context.window.TaktImageSources.loadImageSource,
    clearAvatars:context.window.TaktImageSources.clearAvatarImageCache,image,timers,fetches,revoked};
}
test('one stalled avatar body cannot hold all copies or poison a later retry',async()=>{
  const {context,load,image,timers,fetches}=harness();
  context.AbortController=AbortController;
  context.window.clearTimeout=()=>{};
  const source='https://takt-api.localhost/api/users/7/avatar?v=one';
  let endBody, failures=0;
  const options={protectedBlob:true,retainAvatar:true,retries:0,onError:()=>failures++};
  load(image,source,options);
  const second=Object.assign(new EventTarget(),{dataset:{}});
  load(second,source,options);
  fetches[0].resolve({ok:true,blob:()=>new Promise(resolve=>{endBody=resolve;})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.length,1);
  timers.shift()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(fetches[0].options.signal.aborted,true);
  assert.equal(failures,2);
  load(image,source,options);
  assert.equal(fetches.length,2);
  const blob={type:'image/png',size:50};
  endBody(blob);
  fetches[1].resolve({ok:true,blob:async()=>blob});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,'blob:native-avatar-1');
  assert.equal(second.src,undefined);
});

test('opening a chat during avatar backoff joins the existing retry budget', async () => {
  const {load,image,timers,fetches}=harness();
  const source='/api/users/7/avatar?v=one';
  const second=Object.assign(new EventTarget(),{dataset:{}});
  let errors=0;
  const options={protectedBlob:true,retainAvatar:true,retries:1,onError:()=>errors++};
  load(image,source,options);
  fetches[0].reject(new Error('disconnected'));
  await new Promise(resolve=>setImmediate(resolve));
  load(second,source,options);
  assert.equal(fetches.length,1);
  assert.equal(timers.length,1);
  timers.shift()();
  assert.equal(fetches.length,2);
  fetches[1].reject(new Error('disconnected'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(errors,2);
  assert.equal(timers.length,0);
});

test('an undecodable cached avatar is replaced on retry without discarding other avatars',async()=>{
  const {load,image,timers,fetches,revoked}=harness();
  const source='/api/users/7/avatar?v=one';
  const options={protectedBlob:true,retainAvatar:true,retries:1};
  load(image,source,options);
  fetches[0].resolve({ok:true,blob:async()=>({type:'image/gif',size:90})});
  await new Promise(resolve=>setImmediate(resolve));
  image.dispatchEvent(new Event('load'));timers.shift()();
  load(image,source,options);
  image.dispatchEvent(new Event('error'));timers.shift()();
  assert.equal(fetches.length,2);
  assert.equal(fetches[1].options.cache,'reload');
  assert.deepEqual(revoked,['blob:native-avatar-1']);
});
test('a delayed image retry cannot replace a newer successfully loaded source',()=>{
  const {load,image,timers}=harness();
  load(image,'old-preview');image.dispatchEvent(new Event('error'));
  assert.equal(timers.length,1);
  load(image,'new-preview');image.dispatchEvent(new Event('load'));
  timers.shift()();assert.equal(image.src,'new-preview');
});
test('a successful preview removes its error handler before a later source upgrade',()=>{
  const {load,image,timers}=harness();let failed=0;
  load(image,'thumbnail',{retries:0,onError:()=>failed++});
  image.dispatchEvent(new Event('load'));
  image.src='full-image';image.dispatchEvent(new Event('error'));
  assert.equal(failed,0);assert.equal(timers.length,0);
});

test('a protected native avatar is fetched and assigned through a revocable blob URL',async()=>{
  const {load,image,timers,fetches,revoked}=harness();
  load(image,'takt-api://localhost/api/users/7/avatar?token=secret',{protectedBlob:true,retries:0});
  assert.equal(image.src,'');
  assert.equal(fetches.length,1);
  assert.equal(fetches[0].value,'takt-api://localhost/api/users/7/avatar?token=secret');
  assert.equal(fetches[0].options.cache,'force-cache');
  fetches[0].resolve({ok:true,status:200,blob:async()=>({type:'image/webp',size:25010})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,'blob:native-avatar-1');
  image.dispatchEvent(new Event('load'));
  assert.equal(timers.length,1);
  timers.shift()();
  assert.deepEqual(revoked,['blob:native-avatar-1']);
});

test('a protected browser avatar is fetched with its authenticated session',async()=>{
  const {load,image,fetches}=harness();
  load(image,'/api/users/7/avatar',{protectedBlob:true,retries:0});
  assert.equal(image.src,'');
  assert.equal(fetches.length,1);
  assert.equal(fetches[0].options.credentials,'include');
  fetches[0].resolve({ok:true,status:200,blob:async()=>({type:'image/webp',size:90})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,'blob:native-avatar-1');
});

test('a delayed protected avatar cannot replace a newer avatar',async()=>{
  const {load,image,fetches}=harness();
  load(image,'https://takt-api.localhost/api/users/7/avatar',{protectedBlob:true,retries:0});
  load(image,'data:image/png;base64,AA==',{protectedBlob:true,retries:0});
  fetches[0].resolve({ok:true,status:200,blob:async()=>({type:'image/png',size:100})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,'data:image/png;base64,AA==');
});

test('avatar URLs retain the concrete user identity used by the P0 gate',()=>{
  const { avatarUserId } = createMediaContext().window.TaktImageSources;
  assert.equal(avatarUserId('/api/users/27/avatar?v=revision'),27);
  assert.equal(avatarUserId('https://takt-api.localhost/api/users/31/avatar?__takt_native_token=secret'),31);
  assert.equal(avatarUserId('takt-api://localhost/api/users/42/avatar'),42);
  assert.equal(avatarUserId('/api/notification-avatars/27?token=secret'),0);
  assert.equal(avatarUserId('data:image/png;base64,AA=='),0);
});

test('retrying an album item preserves its position and album layout',()=>{
  let click, replacement;
  const classes=new Set();
  const copiedStyle={};
  const next={classList:{add:name=>classes.add(name)},dataset:{},style:{setProperty:(name,value)=>{copiedStyle[name]=value;}}};
  const figure={classList:{contains:name=>name==='message-media-album-item'},dataset:{albumPosition:'2'},
    style:{getPropertyValue:name=>name==='--album-item-span'?'2':name==='--album-tile-ratio'?'.88':''},
    querySelectorAll:()=>[],append:()=>{},replaceWith:value=>{replacement=value;}};
  const context=vm.createContext({make:()=>({addEventListener:(_event,handler)=>{click=handler;}}),
    tr:ru=>ru,releaseObservedMedia:()=>{},messageAttachment:()=>next});
  const messageMedia = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');
  const start=messageMedia.indexOf('  const appendMediaRetry =');
  vm.runInContext(messageMedia.slice(start,messageMedia.indexOf('  const messageAttachment =',start))+'globalThis.appendRetry=appendMediaRetry;',context);
  context.appendRetry(figure,{});click({stopPropagation(){}});
  assert.equal(replacement,next);
  assert.ok(classes.has('message-media-album-item'));
  assert.equal(next.dataset.albumPosition,'2');
  assert.deepEqual(copiedStyle,{'--album-item-span':'2','--album-tile-ratio':'.88'});
});

test('simultaneous copies of an avatar share one authenticated load until every image releases it',async()=>{
  const {load,image,timers,fetches,revoked}=harness();
  const second=new EventTarget();second.dataset={};second.src='';
  const source='/api/users/7/avatar?v=one';
  load(image,source,{protectedBlob:true,retries:0});
  load(second,source,{protectedBlob:true,retries:0});
  assert.equal(fetches.length,1);
  fetches[0].resolve({ok:true,blob:async()=>({type:'image/webp',size:90})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,second.src);
  image.dispatchEvent(new Event('load'));timers.shift()();
  assert.deepEqual(revoked,[], 'Another image still needs the shared URL');
  second.dispatchEvent(new Event('load'));timers.shift()();
  assert.deepEqual(revoked,['blob:native-avatar-1']);
  load(image,source,{protectedBlob:true,retries:0});
  assert.equal(fetches.length,2, 'Completed loads must not retain stale avatars');
});

test('a decoded avatar is reused immediately until its revision or account changes', async () => {
  const { load, clearAvatars, image, timers, fetches, revoked } = harness();
  const loadAvatar = url => load(image, url, { protectedBlob: true, retainAvatar: true, retries: 0 });
  const receive = async index => {
    fetches[index].resolve({ ok: true, blob: async () => ({ type: 'image/gif', size: 90 }) });
    await new Promise(resolve => setImmediate(resolve));
    image.dispatchEvent(new Event('load'));
    timers.shift()();
  };
  const original = '/api/users/7/avatar?v=one';
  loadAvatar(original);
  await receive(0);
  loadAvatar(original);
  assert.equal(fetches.length, 1);
  assert.equal(image.src, 'blob:native-avatar-1');
  image.dispatchEvent(new Event('load'));
  timers.shift()();
  loadAvatar('/api/users/7/avatar?v=two');
  assert.equal(fetches.length, 2);
  await receive(1);
  clearAvatars();
  assert.deepEqual(revoked, ['blob:native-avatar-1', 'blob:native-avatar-2']);
  loadAvatar(original);
  assert.equal(fetches.length, 3);
});

test('a late avatar response cannot refill the cache after the account locks', async () => {
  const { load, clearAvatars, image, timers, fetches, revoked } = harness();
  const source = '/api/users/7/avatar?v=one';
  const options = { protectedBlob: true, retainAvatar: true, retries: 0 };
  load(image, source, options);
  clearAvatars();
  fetches[0].resolve({ ok: true, blob: async () => ({ type: 'image/gif', size: 90 }) });
  await new Promise(resolve => setImmediate(resolve));
  image.dispatchEvent(new Event('load'));
  timers.shift()();
  assert.deepEqual(revoked, ['blob:native-avatar-1']);
  load(image, source, options);
  assert.equal(fetches.length, 2);
});

test('failed or superseded shared avatars release resources and allow a new request',async()=>{
  const {load,image,fetches,revoked}=harness();let failures=0;
  const source='/api/users/7/avatar?v=two';
  load(image,source,{protectedBlob:true,retries:0,onError:()=>failures++});
  fetches[0].reject(new Error('offline'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(failures,1);
  load(image,source,{protectedBlob:true,retries:0});
  assert.equal(fetches.length,2);
  load(image,'data:image/png;base64,AA==');
  fetches[1].resolve({ok:true,blob:async()=>({type:'image/webp',size:90})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,'data:image/png;base64,AA==');
  assert.deepEqual(revoked,['blob:native-avatar-1']);
});

test('an error from the previous image does not cancel the pending protected source',async()=>{
  const {load,image,fetches,revoked,timers}=harness();
  load(image,'/api/users/7/avatar',{protectedBlob:true,retries:0});
  image.dispatchEvent(new Event('error'));
  fetches[0].resolve({ok:true,blob:async()=>({type:'image/webp',size:90})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(image.src,'blob:native-avatar-1');
  image.dispatchEvent(new Event('load'));timers.shift()();
  assert.deepEqual(revoked,['blob:native-avatar-1']);
});
