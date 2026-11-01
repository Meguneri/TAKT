import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=source.slice(source.indexOf('  const currentAppearance ='),source.indexOf('  const toggleLocale ='));
const themes=['dark','graphite','cosmos','kda-firestar','light'],colors=['auto','blue','rose'];
const harness=({storage=new Map(),userId=7,theme='cosmos',color='rose',request=async(_url,options)=>({appearance:JSON.parse(options.body)})}={})=>{
  const root={dataset:{messageColor:color}};
  const context=vm.createContext({document:{documentElement:root},themeSequence:themes,messageColorSequence:colors,
    normalizeMessageColor:value=>colors.includes(value)?value:'auto',currentTheme:()=>theme,
    setTheme:value=>{theme=value;},setMessageColor:value=>{root.dataset.messageColor=value;},
    serverState:{current_user:{id:userId}},requestJson:request,
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    window:{setTimeout:()=>1,clearTimeout(){}}});
  vm.runInContext(`let appearanceSyncUserId=null,appearanceDirty=false,appearanceSaveRunning=false,appearanceSaveTimer=0,appearanceRetryMs=1000;
    ${section}
    globalThis.appearance={schedule:scheduleAppearanceSave,flush:flushAppearanceSave,sync:syncAppearanceFromState,dirty:()=>appearanceDirty,
      scope:typeof setAppearanceScope==='function'?setAppearanceScope:null};`,context);
  return {...context.appearance,storage,root,theme:()=>theme,choose:(next,color)=>{theme=next;root.dataset.messageColor=color;}};
};

test('a pending background choice survives update restart until its server acknowledgement',async()=>{
  const first=harness();first.sync({theme:'cosmos',message_color:'rose'});first.schedule();
  const restarted=harness({storage:first.storage});
  restarted.sync({theme:'dark',message_color:'auto'});
  assert.equal(restarted.theme(),'cosmos','A stale pre-update snapshot must not erase the unsaved background');
  assert.equal(restarted.root.dataset.messageColor,'rose');assert.equal(restarted.dirty(),true);
  await restarted.flush();
  const confirmed=harness({storage:first.storage});confirmed.sync({theme:'light',message_color:'blue'});
  assert.equal(confirmed.theme(),'light','After acknowledgement, later changes on another device still synchronize');
  assert.equal(confirmed.root.dataset.messageColor,'blue');
});

test('failed preference delivery remains recoverable after restart without affecting another account',async()=>{
  const first=harness({request:async()=>{throw Error('Offline');}});first.schedule();await first.flush();
  const other=harness({storage:first.storage,userId:8});other.sync({theme:'graphite',message_color:'blue'});
  assert.equal(other.theme(),'graphite');assert.equal(other.dirty(),false);
  const restarted=harness({storage:first.storage});restarted.sync({theme:'dark',message_color:'auto'});
  assert.equal(restarted.theme(),'cosmos');assert.equal(restarted.dirty(),true);
});

test('a newer preference selected during an in-flight save is not cleared by its older acknowledgement',async()=>{
  let finish;
  const first=harness({request:()=>new Promise(resolve=>{finish=resolve;})});first.schedule();
  const saving=first.flush();first.root.dataset.messageColor='blue';first.schedule();
  finish({appearance:{theme:'cosmos',message_color:'rose'}});await saving;
  const restarted=harness({storage:first.storage});restarted.sync({theme:'cosmos',message_color:'rose'});
  assert.equal(restarted.root.dataset.messageColor,'blue');assert.equal(restarted.dirty(),true);
});

test('delayed state cannot reset an acknowledged message color, including after restart',async()=>{
  const latest={theme:'kda-firestar',message_color:'rose',updated_at:'2026-11-01T12:00:02.123456+00:00'};
  const stale={theme:'cosmos',message_color:'auto',updated_at:'2026-11-01T12:00:01+00:00'};
  const first=harness({request:async()=>({appearance:latest})});
  first.sync(stale);first.schedule();await first.flush();first.sync(latest);first.sync(stale);
  assert.equal(first.root.dataset.messageColor,'rose');assert.equal(first.theme(),'kda-firestar');
  const restarted=harness({storage:first.storage,theme:'kda-firestar',color:'rose'});restarted.sync(stale);
  assert.equal(restarted.root.dataset.messageColor,'rose');assert.equal(restarted.theme(),'kda-firestar');
  restarted.sync({...latest,theme:'light',message_color:'blue',updated_at:'2026-11-01T12:00:03+00:00'});
  assert.equal(restarted.theme(),'light');assert.equal(restarted.root.dataset.messageColor,'blue');
});

test('the exact requested theme survives restart before its animated DOM update',()=>{
  const first=harness({theme:'cosmos'});first.schedule({desired:{theme:'kda-firestar',message_color:'rose'}});
  const restarted=harness({storage:first.storage});restarted.sync({theme:'dark',message_color:'auto'});
  assert.equal(restarted.theme(),'kda-firestar');
});

test('device-only appearance survives restart without sending changes or accepting another device theme',async()=>{
  let writes=0;
  const first=harness({request:async()=>{writes++;return{appearance:{theme:'light',message_color:'blue'}};}});
  first.sync({theme:'cosmos',message_color:'rose'});
  assert.equal(typeof first.scope,'function');first.scope('device');
  first.choose('kda-firestar','blue');first.schedule();await first.flush();
  first.sync({theme:'light',message_color:'auto'});
  assert.equal(writes,0);assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'blue');
  const restarted=harness({storage:first.storage,theme:'dark',color:'auto'});
  restarted.sync({theme:'light',message_color:'auto'});
  assert.equal(restarted.theme(),'kda-firestar');assert.equal(restarted.root.dataset.messageColor,'blue');
  const other=harness({storage:first.storage,userId:8});other.sync({theme:'light',message_color:'blue'});
  assert.equal(other.theme(),'light');
});

test('returning to all devices explicitly publishes the current local appearance',async()=>{
  const writes=[];const first=harness({request:async(_url,options)=>{const value=JSON.parse(options.body);writes.push(value);return {appearance:value};}});
  first.sync({theme:'cosmos',message_color:'rose'});
  assert.equal(typeof first.scope,'function');first.scope('device');first.choose('kda-firestar','blue');first.schedule();
  first.scope('account');await first.flush();assert.equal(writes.length,1);
  assert.equal(writes[0].theme,'kda-firestar');assert.equal(writes[0].message_color,'blue');
  first.sync({theme:'light',message_color:'rose'});assert.equal(first.theme(),'light');
});

test('switching to device-only during a failed account save does not restart account retries',async()=>{
  let fail;const first=harness({request:()=>new Promise((_resolve,reject)=>{fail=reject;})});
  first.sync({theme:'cosmos',message_color:'rose'});first.schedule();const sending=first.flush();
  assert.equal(typeof first.scope,'function');first.scope('device');first.choose('kda-firestar','blue');first.schedule();
  fail(Error('Offline'));await sending;assert.equal(first.dirty(),false);
  const restarted=harness({storage:first.storage});restarted.sync({theme:'dark',message_color:'auto'});
  assert.equal(restarted.theme(),'kda-firestar');assert.equal(restarted.dirty(),false);
});
