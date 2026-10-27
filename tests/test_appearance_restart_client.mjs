import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=source.slice(source.indexOf('  const currentAppearance ='),source.indexOf('  const toggleLocale ='));
const themes=['dark','graphite','cosmos','light'],colors=['auto','blue','rose'];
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
    globalThis.appearance={schedule:scheduleAppearanceSave,flush:flushAppearanceSave,sync:syncAppearanceFromState,dirty:()=>appearanceDirty};`,context);
  return {...context.appearance,storage,root,theme:()=>theme};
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
