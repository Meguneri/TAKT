import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../static/js/'+name+'.js',import.meta.url),'utf8');
const registration = source('push-registration');
const settings = source('settings-commands');
const start = () => {
  const calls = [], owners = [], storage = new Map();
  const state = {user:1, epoch:1, enabled:false};
  const endpoint = 'https://push.invalid/local';
  const subscription = {endpoint,toJSON:()=>({endpoint}),unsubscribe:async()=>{throw new Error('provider offline');}};
  const pushManager = {getSubscription:async()=>subscription, subscribe:async()=>subscription};
  const serviceWorker = {
    addEventListener:(name,listener)=>{serviceWorker[name]=listener;},
    ready:Promise.resolve({pushManager}),controller:{postMessage:data=>owners.push(data)},
    register:async (path,options)=>{calls.push([path,options.updateViaCache]);return {pushManager};},
    getRegistration:async()=>({pushManager}),
  };
  const Notification = {permission:'granted',requestPermission:async()=>{calls.push('permission');return Notification.permission='granted';}};
  const navigator={serviceWorker}, localStorage={getItem:key=>storage.get(key),removeItem:key=>storage.delete(key),setItem:(key,value)=>storage.set(key,value)};
  const window = {setTimeout,clearTimeout,navigator,Notification,PushManager:{}};
  vm.runInNewContext(registration,{window,navigator,Notification,document:{documentElement:{dataset:{}}},localStorage,AbortController,atob});
  const create = ()=>window.TaktPushRegistration({
    clientRelease:'v2',tr:ru=>ru,getUserId:()=>state.user,getSessionEpoch:()=>state.epoch,
    requestJson:async (url,options)=>{calls.push(options.method || url);return {enabled:true,public_key:'AQIDBA'};},
    setPushEnabled:value=>{state.enabled=value;},
  });
  return {create,calls,state,owners,Notification,pushManager,subscription,serviceWorker};
};

test('permission is requested during the gesture, SW registration is shared, opt-out is per account', async () => {
  const h=start(), first=h.create();
  h.Notification.permission='default';
  assert.equal(await first.syncPushSubscription(),false);
  assert.deepEqual(h.calls,[]);
  const enable=first.syncPushSubscription(true);
  assert.deepEqual(h.calls,['permission']);
  assert.equal(await enable,true);
  await first.disablePushSubscription();
  assert.equal(h.state.enabled,false);
  assert.equal(h.owners.at(-1).user_id,0);
  h.serviceWorker.controllerchange();
  assert.equal(h.owners.at(-1).user_id,0);
  const next=h.create();
  h.calls.length=0;
  assert.equal(await next.syncPushSubscription(),false);
  assert.deepEqual(h.calls,[]);
  h.state.user=2;
  await Promise.all([next.ensureServiceWorker(),next.ensureServiceWorker()]);
  assert.deepEqual(h.calls,[['/service-worker.js?v=v2','none']]);
  assert.equal(await next.syncPushSubscription(),true);
  assert.equal(h.owners.at(-1).user_id,2);
  h.state.user=1;
  assert.equal(await next.syncPushSubscription(),false);
  assert.equal(await next.syncPushSubscription(true),true);
  assert.equal(await h.create().syncPushSubscription(),true);
});

test('session changes while subscribing prevent binding the old push to another account', async () => {
  const h=start(), instance=h.create();
  h.pushManager.getSubscription=async()=>null;
  h.pushManager.subscribe=async()=>{h.state.epoch++;return h.subscription;};
  assert.equal(await instance.syncPushSubscription(),false);
  assert.ok(!h.calls.includes('PUT'));
  assert.deepEqual(h.owners,[]);
  h.pushManager.getSubscription=async()=>{h.state.user++;return h.subscription;};
  await instance.disablePushSubscription();
  assert.ok(!h.calls.includes('DELETE'));
  assert.deepEqual(h.owners,[]);
});

async function update({busy=false,volatile=false,change=()=>{},failure=false}={}) {
  const state={busy,volatile,key:'chat-2',revision:1,saves:0,restored:0,reloads:0,errors:0,generation:1};
  const window={requestAnimationFrame:fn=>fn(),location:{reload:()=>state.reloads++}};
  vm.runInNewContext(settings,{window});
  const button={disabled:false,setAttribute(){},title:'Update'};
  const commands=window.TaktSettingsCommands({
    app:{classList:{add(){},remove(){},contains:()=>false},querySelectorAll:()=>[button]},
    getSessionGeneration:()=>state.generation,tr:ru=>ru,showToast(){},realtime:{},
    waitForClientOperation:task=>task,updateDraftState:()=>({...state}),
    persistDraft:async()=>{state.saves++;change(state);},
    waitForComposerWrites:async()=>failure ? [{status:'rejected',reason:new Error('full')}] : [],
    showComposerSaveError:()=>state.errors++,syncNativeUpdateUI:()=>state.restored++,
  });
  commands['reload-app']();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(button.disabled,state.reloads===1);
  return state;
}

test('update waits for a stable draft, second edit, busy composer or failed write leaves chat open',async()=>{
  const revised=await update({change:s=>{if (s.saves===1) s.revision++;}});
  assert.equal(revised.saves,2);
  assert.equal(revised.reloads,1);
  const failed=await update({failure:true});
  assert.equal(failed.errors,1);
  for (const state of [failed,await update({busy:true}),await update({volatile:true}),
    await update({change:s=>s.revision++}),await update({change:s=>s.generation++})]) {
    assert.equal(state.reloads,0);
    assert.equal(state.restored,1);
  }
});
