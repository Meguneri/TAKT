import { notificationPreferencesSource, workflowSection } from './helpers/client-workflows.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source=readFileSync(new URL('../static/js/client-lifecycle.js',import.meta.url),'utf8');
const pushSource=readFileSync(new URL('../static/js/push-registration.js',import.meta.url),'utf8');
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(){
  const remembered=[],stored=[],requests=[];
  // These are the real messenger session names. A fabricated `state.currentUser`
  // used to hide the ReferenceError that prevented Android FCM registration.
  const ctx=vm.createContext({serverState:{current_user:{id:1}},recordingOwnerEpoch:0,deviceId:'device',tr:ru=>ru,
    nativeFcmCanPost:()=>true,requestNativeFcmToken:async()=>'token',
    requestNotificationJson:async(path)=>{requests.push(path);return {registration_key:'key'};},
    nativeFcmBridge:()=>({supportsReadSync:()=>true,rememberRegistration:(...args)=>{remembered.push(args);return true;}}),
    setStoredNativeFcmToken:value=>stored.push(value)});
  ctx.getUserId = () => ctx.serverState?.current_user?.id;
  ctx.getSessionEpoch = () => ctx.recordingOwnerEpoch;
  ctx.getDeviceId = () => ctx.deviceId;
  const start = pushSource.indexOf('  const syncNativeFcmSubscription =');
  vm.runInContext(pushSource.slice(start, pushSource.indexOf('  const nativeNotificationsOptedOut =', start))
    + 'globalThis.sync=syncNativeFcmSubscription;', ctx);
  return {ctx,remembered,stored,requests};
}
test('FCM registration retains its authenticated recipient',async()=>{
  const h=fixture();assert.equal(await h.ctx.sync({native_android_enabled:true}),true);
  assert.deepEqual(h.remembered,[['device','token','key','1']]);assert.deepEqual(h.stored,['token']);
});
test('call wakeups require an explicit native capability and use the authenticated device binding', async () => {
  for (const supported of [false, 'true', true]) {
    const h = fixture(), bridge = h.ctx.nativeFcmBridge();
    bridge.supportsCallAlerts = () => supported;
    h.ctx.nativeFcmBridge = () => bridge;
    h.ctx.requestNotificationJson = async (path, options) => {
      assert.equal(path, '/api/push/native');
      const body = JSON.parse(options.body);
      assert.equal(body.call_alerts, supported === true ? true : undefined);
      assert.equal(body.read_sync, true);
      return {device_id: 'bound-after-account-switch', registration_key: 'key'};
    };
    assert.equal(await h.ctx.sync({native_android_enabled:true}), true);
    assert.deepEqual(h.remembered, [['bound-after-account-switch','token','key','1']]);
  }
});
test('account change before token resolution does not register the new user accidentally',async()=>{
  const h=fixture();let token;
  h.ctx.requestNativeFcmToken=()=>new Promise(r=>{token=r;});
  const pending=h.ctx.sync({native_android_enabled:true});await tick();h.ctx.serverState.current_user.id=2;token('token');
  assert.equal(await pending,false);assert.equal(h.requests.length,0);assert.equal(h.remembered.length,0);
});

test('logout while Firebase resolves a token does not recreate a native registration',async()=>{
  const h=fixture();let token;
  h.ctx.requestNativeFcmToken=()=>new Promise(r=>{token=r;});
  const pending=h.ctx.sync({native_android_enabled:true});await tick();
  h.ctx.serverState=null;h.ctx.recordingOwnerEpoch++;token('token');
  assert.equal(await pending,false);assert.equal(h.requests.length,0);assert.equal(h.remembered.length,0);
});

test('an account switch while registration is in flight cannot persist the previous recipient',async()=>{
  const h=fixture();let registration;
  h.ctx.requestNotificationJson=()=>new Promise(r=>{registration=r;});
  const pending=h.ctx.sync({native_android_enabled:true});await tick();
  h.ctx.serverState={current_user:{id:2}};registration({registration_key:'old-key'});
  assert.equal(await pending,false);assert.equal(h.remembered.length,0);assert.equal(h.stored.length,0);
});

test('no authenticated session gives a readable error before requesting Firebase or the server',async()=>{
  const h=fixture();h.ctx.serverState=null;
  await assert.rejects(h.ctx.sync({native_android_enabled:true}),/Сначала войдите в аккаунт/);
  assert.equal(h.requests.length,0);assert.equal(h.remembered.length,0);
});
test('logout and re-login as the same user reject a stale registration response',async()=>{
  const h=fixture();let registration;
  h.ctx.requestNotificationJson=()=>new Promise(r=>{registration=r;});
  const pending=h.ctx.sync({native_android_enabled:true});await tick();h.ctx.recordingOwnerEpoch++;
  registration({registration_key:'old-key'});
  assert.equal(await pending,false);assert.equal(h.remembered.length,0);assert.equal(h.stored.length,0);
});
test('an old-account notification click cannot open a chat in the new account; desktop clicks remain supported',()=>{
  const navigated=[];let handler,consumed=0;
  const ctx=vm.createContext({session:{serverState:{current_user:{id:2},chats:[{id:8}]}},
    document:{addEventListener() {}},
    window:{setInterval() {},addEventListener:(name,fn)=>{if(name==='takt-open-chat') handler=fn;}},
    syncBrandVisibility() {}, checkConnection() {},
    nativeFcmBridge:()=>({consumePendingChatId:()=>{consumed++;return '8';}}),navigateToChat:id=>navigated.push(id)});
  vm.runInContext(source + 'window.TaktClientLifecycle(globalThis).bindClientLifecycle();',ctx);
  handler({detail:{chatId:8,userId:1}});assert.deepEqual(navigated,[]);assert.equal(consumed,0);
  handler({detail:{chatId:8,userId:2}});handler({detail:{chatId:8}});assert.deepEqual(navigated,[8,8]);
});

test('a cancelled FCM registration cannot make the Enable button report success',async()=>{
  const ctx=vm.createContext({notificationDeviceState:'disabled',notificationToggle:{},notificationStatusTitle:{},
    notificationStatusCopy:{},notificationDeviceRequest:0,getSessionGeneration:()=>1,tr:ru=>ru,showToast(){},
    syncPushSubscription:async()=>false,disablePushSubscription:async()=>{},
    renderNotificationDeviceState:value=>{ctx.notificationDeviceState=value;}});
  vm.runInContext(workflowSection(notificationPreferencesSource, "  let notificationOperation =", "  const refreshNotificationDeviceState =")
    +'globalThis.toggle=toggleDeviceNotifications;',ctx);
  await ctx.toggle();
  assert.equal(ctx.notificationDeviceState,'disabled');
});

test('queued and pending notification toggles cannot change a subsequent login', async()=>{
  for (const queued of [true, false]) {
    let generation=1, rejectOld, finish, disabled=0;
    const errors=[];
    const ctx=vm.createContext({notificationDeviceState:'enabled',notificationToggle:{},notificationStatusTitle:{},
      notificationStatusCopy:{},notificationDeviceRequest:0,getSessionGeneration:()=>generation,tr:ru=>ru,
      showToast:message=>errors.push(message),disablePushSubscription:()=>{
        disabled++;
        return queued ? Promise.resolve() : new Promise((_resolve,reject)=>{rejectOld=reject;});
      }, renderNotificationDeviceState:value=>{ctx.notificationDeviceState=value;}});
    vm.runInContext(workflowSection(notificationPreferencesSource, "  let notificationOperation =", "  const refreshNotificationDeviceState =")
      +'globalThis.toggle=toggleDeviceNotifications;globalThis.run=runNotificationOperation;',ctx);
    if (queued) void ctx.run(()=>new Promise(resolve=>{finish=resolve;}));
    const request=ctx.toggle();
    await tick();
    generation++;
    ctx.notificationDeviceState='disabled';
    if (queued) finish(); else rejectOld(new Error('Previous account'));
    await request;
    assert.equal(disabled,queued?0:1);
    assert.equal(ctx.notificationDeviceState,'disabled');
    assert.deepEqual(errors,[]);
  }
});
