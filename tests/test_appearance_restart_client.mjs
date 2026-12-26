import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/appearance-sync.js', import.meta.url), 'utf8');
const themes=['dark','graphite','cosmos','kda-firestar','aurora','aestryon','light'],colors=['auto','blue','rose'];
const harness=({storage=new Map(),userId=7,theme='cosmos',color='rose',clock=Date,request=async(_url,options)=>({appearance:JSON.parse(options.body)})}={})=>{
  const root={dataset:{messageColor:color}};
  const appliedThemes=[];
  const timers = new Map();
  const state = { current_user: { id: userId } };
  let storageListener, scopeListener, onlineListener, nextTimer = 0;
  const control = { addEventListener: (_type, listener) => { scopeListener = listener; } };
  const context=vm.createContext({document:{documentElement:root, querySelector: () => control}, Date:clock,
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    window:{setTimeout(callback){timers.set(++nextTimer, callback); return nextTimer;},
      clearTimeout(id){timers.delete(id);},addEventListener(type,listener){if(type==='storage')storageListener=listener;if(type==='online')onlineListener=listener;}}});
  vm.runInContext(source, context);
  const { scheduleAppearanceSave: schedule, syncAppearanceFromState: sync, resetAppearanceSync: reset } = context.window.TaktAppearanceSync({
    getState: () => state, themeSequence: themes, messageColorSequence: colors,
    normalizeMessageColor: value => colors.includes(value) ? value : 'auto', currentTheme: () => theme,
    setTheme: value => { appliedThemes.push(value); theme = value; }, setMessageColor: value => { root.dataset.messageColor = value; },
    requestJson: request, showToast: () => assert.fail('Scope could not be saved'), tr: ru => ru,
  });
  const flush = async () => {
    const [entry] = timers;
    if (!entry) return;
    const [id, callback] = entry;
    timers.delete(id);
    await callback();
  };
  return {schedule, sync, flush, reset, online: () => onlineListener?.(), timer: () => nextTimer, dirty: () => timers.size > 0, scope: value => scopeListener({target: {value}}),
    storage,root,appliedThemes,theme:()=>theme,storageChanged:key=>storageListener?.({key}),choose:(next,color)=>{theme=next;root.dataset.messageColor=color;}};
};

for (const firstField of ['theme','message_color']) test(`two live windows preserve the other window's pending ${firstField}`,async()=>{
  const storage=new Map(),writes=[];
  const base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  const first=harness({storage,theme:'cosmos',color:'blue'});
  const second=harness({storage,theme:'cosmos',color:'blue',request:async(_url,options)=>{
    const value=JSON.parse(options.body);writes.push(value);
    return {appearance:{...value,updated_at:'2026-11-07T10:01:00Z'}};
  }});
  first.sync(base);second.sync(base);
  first.choose(firstField==='theme'?'kda-firestar':'cosmos',firstField==='message_color'?'rose':'blue');
  first.schedule({fields:[firstField]});
  second.choose(firstField==='theme'?'cosmos':'kda-firestar',firstField==='theme'?'rose':'blue');
  second.schedule({fields:[firstField==='theme'?'message_color':'theme']});
  await second.flush();
  assert.equal(writes[0].theme,'kda-firestar');assert.equal(writes[0].message_color,'rose');
  assert.deepEqual(new Set(writes[0].fields),new Set(['theme','message_color']));
  assert.equal(second.theme(),'kda-firestar');assert.equal(second.root.dataset.messageColor,'rose');
});

for (const firstField of ['theme','message_color']) test(`device-only edits in another window preserve the saved ${firstField}`,async()=>{
  const storage=new Map();let writes=0;
  const request=async()=>{writes++;throw Error('Device-only appearance must not be sent');};
  const base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  const first=harness({storage,theme:'cosmos',color:'blue',request});
  first.sync(base);first.scope('device');
  const second=harness({storage,theme:'cosmos',color:'blue',request});second.sync(base);
  first.choose(firstField==='theme'?'kda-firestar':'cosmos',firstField==='message_color'?'rose':'blue');
  first.schedule({fields:[firstField]});
  second.choose(firstField==='theme'?'cosmos':'kda-firestar',firstField==='theme'?'rose':'blue');
  second.schedule({fields:[firstField==='theme'?'message_color':'theme']});
  await first.flush();await second.flush();
  const restarted=harness({storage,request});restarted.sync(base);
  assert.equal(restarted.theme(),'kda-firestar');assert.equal(restarted.root.dataset.messageColor,'rose');
  assert.equal(writes,0);
});

test('an already-open window overlays shared pending fields onto the newest acknowledged appearance',()=>{
  const storage=new Map(),base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  const first=harness({storage}),second=harness({storage});first.sync(base);second.sync(base);
  first.choose('kda-firestar','blue');first.schedule({fields:['theme']});
  const queued=storage.get('takt.appearance-pending.v1:7');
  second.sync({...base,message_color:'rose',updated_at:'2026-11-07T10:01:00Z'});
  assert.equal(second.theme(),'kda-firestar');assert.equal(second.root.dataset.messageColor,'rose');
  assert.equal(storage.get('takt.appearance-pending.v1:7'),queued,'A background refresh must not rewrite or promote another window intent');
  assert.equal(second.dirty(),false,'The already-open observing window does not take over the pending writer');
});

test('an already-open device-only window reloads shared local settings without adopting remote ones',()=>{
  const storage=new Map(),base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  const first=harness({storage});first.sync(base);first.scope('device');
  const second=harness({storage});second.sync(base);
  first.choose('kda-firestar','rose');first.schedule();
  second.sync({...base,theme:'graphite',updated_at:'2026-11-07T10:01:00Z'});
  assert.equal(second.theme(),'kda-firestar');assert.equal(second.root.dataset.messageColor,'rose');
  assert.equal(second.dirty(),false);
});

test('storage notifications refresh pending, acknowledged and device choices without an API poll',async()=>{
  const storage=new Map(),base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  const first=harness({storage,request:async(_url,options)=>({appearance:{...JSON.parse(options.body),updated_at:'2026-11-07T10:01:00Z'}})});
  const second=harness({storage});first.sync(base);second.sync(base);
  first.choose('kda-firestar','blue');first.schedule({fields:['theme']});
  second.storageChanged('takt.appearance-pending.v1:8');assert.equal(second.theme(),'cosmos','Other accounts stay isolated');
  second.storageChanged('takt.appearance-pending.v1:7');assert.equal(second.theme(),'kda-firestar');assert.equal(second.dirty(),false);
  await first.flush();second.storageChanged('takt.appearance-revision.v1:7');second.storageChanged('takt.appearance-pending.v1:7');
  assert.equal(second.theme(),'kda-firestar');assert.equal(second.dirty(),false);
  first.scope('device');first.choose('graphite','rose');first.schedule();
  second.storageChanged('takt.appearance-device.v1:7');assert.equal(second.theme(),'graphite');assert.equal(second.root.dataset.messageColor,'rose');
});

test('refresh during an in-flight appearance save does not schedule a stale extra save',async()=>{
  let finish;const first=harness({request:()=>new Promise(resolve=>{finish=resolve;})});
  const base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};first.sync(base);
  first.choose('kda-firestar','blue');first.schedule({fields:['theme']});const saving=first.flush();
  first.sync(base);assert.equal(first.dirty(),false);
  finish({appearance:{...base,theme:'kda-firestar',updated_at:'2026-11-07T10:01:00Z'}});await saving;
  assert.equal(first.dirty(),false);assert.equal(first.theme(),'kda-firestar');
});

test('same-millisecond intents from different windows cannot acknowledge each other',async()=>{
  class FrozenDate extends Date { static now(){return 1794070000000;} }
  const storage=new Map(),base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  let finish;const first=harness({storage,clock:FrozenDate,request:()=>new Promise(resolve=>{finish=resolve;})});
  const second=harness({storage,clock:FrozenDate});first.sync(base);second.sync(base);
  first.choose('kda-firestar','blue');first.schedule({fields:['theme']});
  const firstId=JSON.parse(storage.get('takt.appearance-pending.v1:7')).intent_id;
  const saving=first.flush();
  second.choose('kda-firestar','blue');second.schedule({fields:['theme']});
  const secondId=JSON.parse(storage.get('takt.appearance-pending.v1:7')).intent_id;
  assert.notEqual(firstId,secondId);
  finish({appearance:{...base,theme:'kda-firestar',updated_at:'2026-11-07T10:01:00Z'}});await saving;
  assert.equal(JSON.parse(storage.get('takt.appearance-pending.v1:7')).intent_id,secondId);
});

test('an older failed save cannot retry a whole stale pair after another window acknowledged it',async()=>{
  const storage=new Map(),base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-07T10:00:00Z'};
  let rejectFirst,writes=0;
  const first=harness({storage,request:()=>{writes++;return new Promise((_resolve,reject)=>{rejectFirst=reject;});}});
  const second=harness({storage,request:async(_url,options)=>({appearance:{...JSON.parse(options.body),updated_at:'2026-11-07T10:01:00Z'}})});
  first.sync(base);second.sync(base);
  first.choose('kda-firestar','blue');first.schedule({fields:['theme']});const saving=first.flush();
  second.choose('cosmos','rose');second.schedule({fields:['message_color']});await second.flush();
  first.storageChanged('takt.appearance-revision.v1:7');first.storageChanged('takt.appearance-pending.v1:7');
  rejectFirst(Error('Older request failed'));await saving;
  assert.equal(first.dirty(),false,'The cleared queue must not be recreated from the stale window');
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');
  await first.flush();assert.equal(writes,1);
});

test('acknowledging the chosen theme does not reapply it and interrupt its running transition',async()=>{
  const saved={theme:'kda-firestar',message_color:'rose',updated_at:'2026-11-04T10:01:00Z'};
  const first=harness({request:async()=>({appearance:saved})});
  first.sync({theme:'cosmos',message_color:'rose',updated_at:'2026-11-04T10:00:00Z'});
  first.choose('kda-firestar','rose');first.schedule({fields:['theme']});first.appliedThemes.length=0;
  await first.flush();first.sync(saved);
  assert.deepEqual(first.appliedThemes,[],'Saving and polling the same choice must let the original visual transition finish');
});

test('device-only appearance tracks the shared revision without replacing its local choice',async()=>{
  const writes=[];
  const first=harness({request:async(_url,options)=>{const value=JSON.parse(options.body);writes.push(value);return {appearance:value};}});
  first.sync({theme:'cosmos',message_color:'rose',updated_at:'2026-11-04T10:00:00Z'});
  first.scope('device');first.choose('kda-firestar','blue');first.schedule();
  first.sync({theme:'graphite',message_color:'auto',updated_at:'2026-11-04T10:01:00Z'});
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'blue');
  first.scope('account');await first.flush();
  assert.equal(writes.length,1);assert.equal(writes[0].expected_updated_at,'2026-11-04T10:01:00Z');
  assert.equal(writes[0].theme,'kda-firestar');assert.equal(writes[0].message_color,'blue');
});

test('a fresh color action must not rebase an older offline theme along with it',async()=>{
  const latest={theme:'kda-firestar',message_color:'auto',updated_at:'2026-11-04T10:01:00Z'};
  const writes=[];
  const storage=new Map([['takt.appearance-pending.v1:7',JSON.stringify({theme:'cosmos',message_color:'blue',fields:['theme','message_color'],expected_updated_at:'2026-11-04T10:00:00Z',intent_id:'previous-process'})]]);
  const first=harness({storage,request:async(_url,options)=>{const value=JSON.parse(options.body);writes.push(value);
    if(writes.length===1)throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:latest});
    return {appearance:{...latest,theme:value.theme,message_color:value.message_color,updated_at:'2026-11-04T10:02:00Z'}};}});
  first.sync(latest);first.choose('cosmos','rose');first.schedule({fields:['message_color']});await first.flush();
  assert.deepEqual(writes[1].fields,['message_color']);assert.equal(writes[1].theme,'kda-firestar');
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');
});

test('theme and color selected in the same fresh burst both survive one conflict',async()=>{
  const latest={theme:'graphite',message_color:'auto',updated_at:'2026-11-04T10:01:00Z'},writes=[];
  const first=harness({request:async(_url,options)=>{const value=JSON.parse(options.body);writes.push(value);
    if(writes.length===1)throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:latest});
    return {appearance:{...value,updated_at:'2026-11-04T10:02:00Z'}};}});
  first.sync({theme:'cosmos',message_color:'blue',updated_at:'2026-11-04T10:00:00Z'});
  first.choose('kda-firestar','blue');first.schedule({fields:['theme']});
  first.choose('kda-firestar','rose');first.schedule({fields:['message_color']});await first.flush();
  assert.deepEqual(writes[1].fields,['theme','message_color']);assert.equal(writes[1].theme,'kda-firestar');
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');
});

test('a delayed save response cannot roll back a newer account revision received while saving',async()=>{
  let finish;
  const first=harness({request:()=>new Promise(resolve=>{finish=resolve;})});
  first.sync({theme:'cosmos',message_color:'rose',updated_at:'2026-11-04T10:00:00Z'});
  first.choose('kda-firestar','rose');first.schedule({fields:['theme']});const saving=first.flush();
  first.sync({theme:'graphite',message_color:'blue',updated_at:'2026-11-04T10:02:00Z'});
  finish({appearance:{theme:'kda-firestar',message_color:'rose',updated_at:'2026-11-04T10:01:00Z'}});await saving;
  assert.equal(first.theme(),'graphite');assert.equal(first.root.dataset.messageColor,'blue');assert.equal(first.dirty(),false);
});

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

test('background snapshots cannot roll KDA and color back within the same millisecond',()=>{
  const latest={theme:'kda-firestar',message_color:'rose',updated_at:'2026-11-04T10:00:00.123900+00:00'};
  const stale={theme:'cosmos',message_color:'auto',updated_at:'2026-11-04T10:00:00.123100+00:00'};
  assert.equal(Date.parse(latest.updated_at),Date.parse(stale.updated_at),'Reproduce JavaScript timestamp precision loss');
  const first=harness();first.sync(latest);first.sync(stale);
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');
  const restarted=harness({storage:first.storage});restarted.sync(stale);
  assert.equal(restarted.theme(),'kda-firestar');assert.equal(restarted.root.dataset.messageColor,'rose');
});

test('an equal acknowledged revision cannot carry different background settings',()=>{
  const latest={theme:'kda-firestar',message_color:'rose',updated_at:'2026-11-04T10:00:00.123Z'};
  const first=harness();first.sync(latest);
  first.sync({...latest,theme:'dark',message_color:'auto'});
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');
  // A genuinely later choice on another device still synchronizes normally.
  first.sync({...latest,theme:'light',message_color:'blue',updated_at:'2026-11-04T10:00:00.124Z'});
  assert.equal(first.theme(),'light');assert.equal(first.root.dataset.messageColor,'blue');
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

test('an old background retry adopts a newer account appearance instead of overwriting it',async()=>{
  const old={theme:'cosmos',message_color:'blue',updated_at:'2026-11-04T10:00:00.000100+00:00'};
  const latest={theme:'kda-firestar',message_color:'rose',updated_at:'2026-11-04T10:01:00.000100+00:00'};
  let offline=true;
  const first=harness({request:async()=>{if(offline)throw Error('Offline');throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:latest});}});
  first.sync(old);first.choose('cosmos','auto');first.schedule();await first.flush();
  offline=false;await first.flush();
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');
  assert.equal(first.dirty(),false);assert.equal(first.storage.has('takt.appearance-pending.v1:7'),false);
});

test('a fresh color change rebases on the latest account theme without reverting KDA',async()=>{
  const old={theme:'cosmos',message_color:'blue',updated_at:'2026-11-04T10:00:00.000100+00:00'};
  const latest={theme:'kda-firestar',message_color:'blue',updated_at:'2026-11-04T10:01:00.000100+00:00'};
  const writes=[];
  const first=harness({request:async(_url,options)=>{const payload=JSON.parse(options.body);writes.push(payload);if(writes.length===1)throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:latest});return {appearance:{...latest,message_color:payload.message_color,updated_at:'2026-11-04T10:02:00.000100+00:00'}};}});
  first.sync(old);first.choose('cosmos','rose');first.schedule({fields:['message_color']});await first.flush();
  assert.equal(writes.length,2);assert.equal(writes[0].expected_updated_at,old.updated_at);
  assert.equal(writes[1].expected_updated_at,latest.updated_at);assert.equal(writes[1].theme,'kda-firestar');
  assert.equal(first.theme(),'kda-firestar');assert.equal(first.root.dataset.messageColor,'rose');assert.equal(first.dirty(),false);
});

test('an offline choice survives a restart when the server revision changed but its selected fields did not',async()=>{
  const base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-06T10:00:00Z'};
  const first=harness({request:async()=>{throw Error('Offline');}});
  first.sync(base);first.choose('kda-firestar','rose');first.schedule();await first.flush();
  const latest={...base,updated_at:'2026-11-06T10:01:00Z'},writes=[];
  const restarted=harness({storage:first.storage,request:async(_url,options)=>{
    const value=JSON.parse(options.body);writes.push(value);
    if(writes.length===1)throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:latest});
    return {appearance:{...value,updated_at:'2026-11-06T10:02:00Z'}};
  }});
  restarted.sync(latest);await restarted.flush();
  assert.equal(restarted.theme(),'kda-firestar');assert.equal(restarted.root.dataset.messageColor,'rose');
  assert.equal(restarted.dirty(),false);assert.equal(writes.length,2);
});

test('an offline theme and a newer remote color merge independently after restart',async()=>{
  const base={theme:'cosmos',message_color:'blue',updated_at:'2026-11-06T10:00:00Z'};
  const first=harness({request:async()=>{throw Error('Offline');}});
  first.sync(base);first.choose('kda-firestar','blue');first.schedule({fields:['theme']});await first.flush();
  const latest={...base,message_color:'rose',updated_at:'2026-11-06T10:01:00Z'},writes=[];
  const restarted=harness({storage:first.storage,request:async(_url,options)=>{
    const value=JSON.parse(options.body);writes.push(value);
    if(writes.length===1)throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:latest});
    return {appearance:{...value,updated_at:'2026-11-06T10:02:00Z'}};
  }});
  restarted.sync(latest);await restarted.flush();
  assert.equal(restarted.theme(),'kda-firestar');assert.equal(restarted.root.dataset.messageColor,'rose');
  assert.deepEqual(writes[1].fields,['theme']);
});

test('native upgrade preserves previous account device choice before a different synchronized snapshot',()=>{
  for (const platform of ['android','windows']) {
    const storage = new Map([['takt.startup.account.v1','7'],['takt.theme','aurora'],['takt.message-color','blue']]);
    const first = harness({storage,theme:'aurora',color:'blue'});
    Object.assign(first.root.dataset,{appShell:'native',nativePlatform:platform,shellVersion:'0.8.202'});
    first.sync({theme:'aestryon',message_color:'rose',updated_at:'2026-12-20T18:00:00Z'});
    assert.equal(first.theme(),'aurora');
    assert.equal(first.root.dataset.messageColor,'blue');
    assert.equal(first.dirty(),false);
    const other = harness({storage,userId:8,theme:'aurora',color:'blue'});
    Object.assign(other.root.dataset,{appShell:'native',nativePlatform:platform,shellVersion:'0.8.202'});
    other.sync({theme:'light',message_color:'auto',updated_at:'2026-12-20T18:00:00Z'});
    assert.equal(other.theme(),'light');
  }
});

const bootSource = readFileSync(new URL('../static/js/boot.js', import.meta.url), 'utf8');
const controlsSource = readFileSync(new URL('../static/js/appearance-controls.js', import.meta.url), 'utf8');
const nativeStartup = (storage, platform) => {
  const documentElement = {dataset: {appShell:'native', shellVersion:'0.8.204'}};
  const context = vm.createContext({
    window: {setTimeout() {}}, navigator: {userAgent: platform},
    document: {documentElement, querySelector: () => null, addEventListener() {}},
    localStorage: {getItem: key => storage.get(key) ?? null},
  });
  vm.runInContext(bootSource, context);
  const firstFrame = {...documentElement.dataset};
  vm.runInContext(controlsSource, context);
  const preferences = context.window.TaktAppearancePreferences();
  return {firstFrame, theme: preferences.initialTheme, color: preferences.initialMessageColor};
};

for (const platform of ['Android', 'Windows']) {
  for (const scope of ['account', 'device']) test(`${platform} ${scope} shows Aurora from first paint through offline restarts and old replies`, async () => {
    const remote = {theme:'aestryon',message_color:'rose',updated_at:'2026-12-23T16:55:00Z'};
    const storage = new Map([['takt.startup.account.v1','7'],['takt.theme','aestryon'],['takt.message-color','rose']]);
    const first = harness({storage,theme:'aestryon'});
    Object.assign(first.root.dataset,{appShell:'native',nativePlatform:platform,shellVersion:'0.8.204'});
    first.sync(remote);
    if (scope === 'device') first.scope('device');
    first.choose('aurora','rose');
    first.schedule({fields:['theme']});
    let online = false, writes = 0;
    for (let round = 0; round < 4; ++round) {
      // A stale shell wrote its unscoped pair before exit.
      storage.set('takt.theme','aestryon');
      storage.set('takt.message-color','blue');
      const {firstFrame,theme,color} = nativeStartup(storage,platform);
      assert.equal(firstFrame.themeVariant,'aurora');
      assert.equal(firstFrame.messageColor,'rose');
      assert.equal(theme,'aurora');
      assert.equal(color,'rose');
      const client = harness({storage,theme,color,request: async (_url,options) => {
        writes++;
        if (!online) throw Error('Offline');
        return {appearance:{...JSON.parse(options.body),updated_at:'2026-12-23T16:56:00Z'}};
      }});
      Object.assign(client.root.dataset,firstFrame);
      client.sync(remote);
      await client.flush();
      client.sync(remote);
      assert.equal(client.theme(),'aurora');
      assert.deepEqual(client.appliedThemes,[]);
      online = true;
    }
    assert.equal(writes,scope === 'device' ? 0 : 2);
  });
}

test('a deferred first PATCH cannot make a later Aurora choice look stale after restart',async()=>{
  const base = {theme:'dark',message_color:'blue',updated_at:'2026-12-23T16:55:00Z'};
  const intermediate = {...base,theme:'aestryon',updated_at:'2026-12-23T16:56:00Z'};
  let finish;
  const first = harness({request:()=>new Promise(resolve=>{finish=resolve;})});
  first.sync(base);
  first.choose('aestryon','blue'); first.schedule({fields:['theme']});
  const saving = first.flush();
  first.choose('aurora','blue'); first.schedule({fields:['theme']});
  finish({appearance:intermediate});
  await saving;
  const writes = [];
  const restarted = harness({storage:first.storage,request:async (_url, options) => {
    const desired = JSON.parse(options.body);
    writes.push(desired);
    if (desired.expected_updated_at !== intermediate.updated_at) {
      throw Object.assign(Error('Conflict'),{status:409,code:'APPEARANCE_CONFLICT',appearance:intermediate});
    }
    return {appearance:{...desired,updated_at:'2026-12-23T16:57:00Z'}};
  }});
  restarted.sync(intermediate);
  await restarted.flush();
  assert.equal(restarted.theme(),'aurora');
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].fields,['theme']);
  assert.equal(restarted.dirty(),false);
});

test('refreshes do not starve a failed save and an online event advances it without a new intent',async()=>{
  const base = {theme:'aestryon',message_color:'blue',updated_at:'2026-12-23T16:55:00Z'};
  const writes = [];
  const client = harness({request:async (_url,options)=>{
    const desired = JSON.parse(options.body);
    writes.push(desired);
    if (writes.length === 1) throw Error('Offline');
    return {appearance:{...desired,updated_at:'2026-12-23T16:57:00Z'}};
  }});
  client.sync(base);
  client.choose('aurora','blue');
  client.schedule({fields:['theme']});
  await client.flush();
  const retry = client.timer();
  for (let i=0; i<5; i++) client.sync(base);
  assert.equal(client.timer(),retry);
  client.online();
  assert.ok(client.timer() > retry);
  await client.flush();
  assert.deepEqual(writes[0],writes[1]);
  assert.equal(client.theme(),'aurora');
  assert.equal(client.dirty(),false);
});

test('a post-logout reply cannot clear a new session save or release its in-flight lock',async()=>{
  const base = {theme:'dark',message_color:'blue',updated_at:'2026-12-23T16:55:00Z'};
  const replies = [];
  const client = harness({request:()=>new Promise(resolve=>replies.push(resolve))});
  client.sync(base);
  client.choose('aestryon','blue'); client.schedule({fields:['theme']});
  const old = client.flush();
  client.reset();
  client.sync(base);
  client.choose('aurora','blue'); client.schedule({fields:['theme']});
  const current = client.flush();
  replies[0]({appearance:{...base,theme:'aestryon',updated_at:'2026-12-23T16:56:00Z'}});
  await old;
  client.choose('aurora','rose'); client.schedule({fields:['message_color']});
  assert.equal(client.dirty(),false,'A fresh save waits for its own session PATCH');
  replies[1]({appearance:{...base,theme:'aurora',updated_at:'2026-12-23T16:57:00Z'}});
  await current;
  assert.equal(client.dirty(),true);
  assert.equal(client.theme(),'aurora');
});

test('an interrupted 200 response body is not an acknowledgement of the previous theme',async()=>{
  const prior = {theme:'aestryon',message_color:'rose',updated_at:'2026-12-23T16:55:00Z'};
  // A reload after headers arrive can leave requestJson with an empty body.
  const client = harness({request:async () => ({})});
  client.sync(prior);
  client.choose('aurora','rose');
  client.schedule({fields:['theme']});
  await client.flush();
  assert.equal(client.theme(),'aurora');
  assert.equal(client.dirty(),true);
  const restarted = harness({storage:client.storage});
  restarted.sync(prior);
  assert.equal(restarted.theme(),'aurora');
  assert.equal(restarted.dirty(),true);
});
