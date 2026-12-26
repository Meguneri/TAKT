import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const soundSource = readFileSync(new URL('../static/js/chat-sounds.js', import.meta.url), 'utf8');
const source=readFileSync(new URL('../static/js/status-toast.js',import.meta.url),'utf8');
const nativeDeliverySource = readFileSync(new URL('../static/js/native-notifications.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const nativeDeliverySection = (start, end) => {
  const from = nativeDeliverySource.indexOf(start);
  const to = end === '  const pushKeyMatches =' ? nativeDeliverySource.indexOf('  return {\n', from) : nativeDeliverySource.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Missing native delivery section');
  return 'var getSoundsEnabled = () => soundsEnabled;\n' + nativeDeliverySource.slice(from, to);
};
function harness(){
 const timers=new Map(),listeners={},classes=new Set(),attributes=new Map([['popover','manual']]);let timer=0,popover=false,closed=0,activeDialog=null;
 const copy={},icon={},dismiss={setAttribute(){},addEventListener:(name,fn)=>{listeners['dismiss:'+name]=fn;}};
 const app={append(el){el.parentElement=this;},querySelector:()=>null,style:{removeProperty(){}}};
 const toast={dataset:{},style:{setProperty(){}},parentElement:app,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x),toggle:(x,on)=>on?classes.add(x):classes.delete(x)},
 querySelector:selector=>selector.includes('copy')?copy:selector.includes('icon')?icon:dismiss,
 addEventListener:(name,fn)=>{listeners[name]=fn;},matches:selector=>selector===':popover-open'&&popover,showPopover:()=>{popover=true;},hidePopover:()=>{popover=false;closed++;},
 setAttribute:(name,value)=>attributes.set(name,value),removeAttribute:name=>attributes.delete(name),hasAttribute:name=>attributes.has(name)};
 const context=vm.createContext({toast,app,document:{},cancelMotion(){},motionPreference:{matches:false},motionValue:()=>200,playMotion(){},iconMarkup:x=>x,tr:ru=>ru,topAppDialog:()=>activeDialog,
 window:{setTimeout:fn=>{timers.set(++timer,fn);return timer;},clearTimeout:id=>timers.delete(id)}});
 vm.runInContext(source + 'globalThis.api=window.TaktStatusToast(globalThis);',context);
 return {...context.api,toast,copy,timers,listeners,closed:()=>closed,attributes,document:context.document,window:context.window,setDialog:value=>{activeDialog=value;}};
}
test('only mobile Inbox confirmations reserve space below the tabs, security and global notices stay at the top',()=>{
 const h=harness(), app=h.toast.parentElement, spacing=new Map();
 let mobile=true;
 h.window.matchMedia=()=>({matches:mobile});
 h.window.innerWidth=390;
 app.classList={contains:()=>false};
 app.style={setProperty:(name,value)=>spacing.set(name,value),removeProperty:name=>spacing.delete(name)};
 const tabs={hidden:false,getBoundingClientRect:()=>({bottom:112,height:44})};
 const panel={querySelector:()=>tabs,getBoundingClientRect:()=>({width:390,left:0,right:390})};
 app.querySelector=s=>s==='.list-panel'?panel:s.includes('data-filter-row')?tabs:null;
 h.toast.offsetHeight=58;
 h.showToast('Restored',{inbox:true});
 assert.equal(h.toast.dataset.dock,'inbox');
 assert.equal(spacing.get('--toast-inbox-space'),'62px');
 for(const options of [{tone:'security'},{}]){
   h.showToast('Global',options);
   assert.equal(h.toast.dataset.placement,'top');
   assert.equal(h.toast.dataset.dock,undefined);
   assert.equal(spacing.size,0);
 }
 mobile=false;
 h.showToast('Desktop',{inbox:true});
 assert.equal(h.toast.dataset.placement,'top');
 assert.equal(h.toast.dataset.dock,undefined);
});
test('replacing a dismissing status cannot let its old completion hide the new message',()=>{
 const h=harness();h.showToast('Old');h.listeners['dismiss:click']();const old=[...h.timers.values()][0];h.showToast('<b>New</b>');old();
 assert.equal(h.copy.textContent,'<b>New</b>');assert.equal(h.closed(),0);assert.ok(h.toast.classList.contains('is-visible'));
});
test('status dismissal and modal placement work without the Popover API', () => {
  const h = harness();
  delete h.toast.hidePopover;
  delete h.toast.showPopover;
  h.toast.matches = () => { throw new SyntaxError('Unsupported :popover-open'); };
  h.showToast('First');
  h.listeners['dismiss:click']();
  [...h.timers.values()][0]();
  assert.equal(h.toast.classList.contains('is-visible'), false);
  h.setDialog({append(el) { el.parentElement = this; }});
  h.showToast('Modal');
  assert.equal(h.toast.classList.contains('is-dialog-toast'), true);
});
test('reading pauses status dismissal and leaving a closing card keeps its exit timer',()=>{
 const h=harness();h.showToast('x'.repeat(500));assert.equal(h.toast.dataset.duration,'8000');
 h.listeners.focusin();assert.equal(h.timers.size,0);h.listeners.focusout();assert.equal(h.timers.size,1);
 h.listeners['dismiss:click']();const close=[...h.timers.values()][0];h.listeners.pointerenter();h.listeners.pointerleave();
 assert.equal([...h.timers.values()][0],close);close();assert.equal(h.closed(),1);
});
test('modal status avoids Safari nested-popover sizing and restores popover outside the dialog',()=>{
 const h=harness();const dialog={append(el){el.parentElement=this;}};h.setDialog(dialog);h.showToast('Modal');
 assert.equal(h.toast.parentElement,dialog);assert.equal(h.attributes.has('popover'),false);assert.ok(h.toast.classList.contains('is-dialog-toast'));
 h.setDialog(null);h.showToast('Global');assert.equal(h.toast.parentElement!==dialog,true);assert.equal(h.attributes.get('popover'),'manual');assert.equal(h.toast.classList.contains('is-dialog-toast'),false);
});
test('download status appears inside the fullscreen player and normal status keeps its placement', () => {
  const h = harness();
  const fullscreen = { append(el) { el.parentElement = this; } };
  const dialog = { contains: el => el === fullscreen, append(el) { el.parentElement = this; } };
  h.setDialog(dialog);
  h.document.fullscreenElement = fullscreen;
  h.showToast('File saved', { placement: 'bottom', tone: 'success' });
  assert.equal(h.toast.parentElement, fullscreen);
  assert.equal(h.toast.dataset.placement, 'bottom');
  assert.equal(h.toast.dataset.tone, 'success');
  h.showToast('Status');
  assert.equal(h.toast.parentElement, dialog);
  assert.equal(h.toast.dataset.placement, 'top');
});
test('Mac uses only OS delivery for background messages and explicit tests', async () => {
  const calls = [], banners = [];
  let visible = true, allowed = true, optOut = false, permission = 'granted', sound = true;
  const context = vm.createContext({
    window: { setTimeout: fn => setTimeout(fn, 1), clearTimeout },
    fetch: () => new Promise(() => {}), document: {hidden: false},
  });
  vm.runInContext(nativeDeliverySource, context);
  const {showNativeNotification} = context.window.TaktNativeNotifications({
    packagedDesktop: true, packagedMac: true, nativeNotificationsSupported: () => true,
    nativeNotificationInvoke: () => async (cmd,payload) => { calls.push([cmd,payload]); return true; },
    nativeFcmSupported: () => false, nativeUpdateState: () => null, getSoundsEnabled: () => sound,
    nativeNotificationsOptedOut: () => optOut, nativeNotificationPermission: async () => permission,
    waitForNotification: p => p, showToast: text => banners.push(text), tr: text => text,
  });
  const send = () => showNativeNotification('Анна','Привет','/slow-avatar',7,true,() => allowed && !visible);
  assert.equal(await send(), false);
  assert.deepEqual(banners, []);
  assert.deepEqual(calls, []);
  assert.equal(await showNativeNotification('Такт','Тест'), true);
  assert.equal(calls[0][0], 'show_native_notification');
  sound = false;
  visible = false;
  assert.equal(await send(), true);
  assert.equal(calls[1][0], 'show_native_notification');
  assert.equal(calls[1][1].avatar, '');
  assert.equal(calls[1][1].sound, false);
  assert.equal(calls[1][1].chatId, 7);
  const stale = send();
  await Promise.resolve();
  allowed = false;
  assert.equal(await stale, false);
  allowed = true;
  optOut = true;
  assert.equal(await send(), false);
  optOut = false;
  permission = 'denied';
  assert.equal(await send(), false);
  assert.equal(calls.length, 2);
  assert.deepEqual(banners, []);
});
test('native notifications receive the current sound preference without changing title, body or avatar',async()=>{
 const calls=[];const context=vm.createContext({soundsEnabled:false,packagedDesktop:true,packagedMac:false,nativeUpdateState:()=>({installed_version:'0.8.54'}),nativeFcmSupported:()=>false,nativeNotificationInvoke:()=>async(...args)=>calls.push(args),nativeNotificationsOptedOut:()=>false,nativeNotificationPermission:async()=>'granted',nativeNotificationAvatar:async()=> 'avatar',waitForNotification:p=>p,tr:ru=>ru,window:{setTimeout,clearTimeout}});
 vm.runInContext(nativeDeliverySection('  const boundedNativeNotificationAvatar =','  const pushKeyMatches =')+'globalThis.show=showNativeNotification;',context);
 await context.show('Sender','Message','/avatar');assert.equal(calls[0][1].sound,false);assert.equal(calls[0][1].avatar,'avatar');
 context.soundsEnabled=true;await context.show('Sender','Message');assert.equal(calls[1][1].sound,true);
 const native=readFileSync(new URL('../src-tauri/src/lib.rs',import.meta.url),'utf8');
 assert.match(native,/Toast::new[^;]+\.sound\(None\)/s);assert.match(native,/if sound.unwrap_or\(true\) \{ notification_sound::play\(tone\.as_deref\(\)\)/);
 assert.match(native,/if sound\.unwrap_or\(true\) \{ notification_sound::play\(tone\.as_deref\(\)\)\?; \}/);
 assert.match(native,/macos_notification::enable_foreground_presentation\(\)\?;/);
 const macos=readFileSync(new URL('../src-tauri/src/macos_notification.rs',import.meta.url),'utf8');
 assert.match(macos,/userNotificationCenter:shouldPresentNotification:/);
 assert.match(macos,/fn should_present_notification[\s\S]+-> bool \{\s+true/);
 assert.match(macos,/\.app_icon\(avatar\)/);
 assert.match(macos,/\.content_image\(avatar\)/);
 assert.match(native,/notification_avatar_file\(&app, value\)[\s\S]+show_with_sender_avatar/);
 assert.match(nativeDeliverySource,/context\.arc\(92, 92, 84/);
 assert.match(nativeDeliverySource,/loadImage\('\/static\/icons\/favicon\.svg'\)/);
 const sound=readFileSync(new URL('../src-tauri/src/notification_sound.rs',import.meta.url),'utf8');
 assert.doesNotMatch(sound,/use windows_sys::Win32::Media::Audio::\{[^}]*SND_SYSTEM/);
 assert.match(sound,/SND_MEMORY \| SND_ASYNC \| SND_NODEFAULT/);
 assert.match(sound,/incoming_wave\(4\.0\)/);
 assert.match(sound,/\.args\(\["-v", "1\.0"\]\)/);
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 assert.match(css,/\.toast\.is-dialog-toast \{[^}]*position: absolute;[^}]*inline-size: max-content;[^}]*block-size: auto;/s);
 assert.match(css,/max-width: min\(320px,/);
});
test('Windows suppressed system popup has a visible foreground fallback without a second sound',async()=>{
 const banners=[],calls=[];
 const context=vm.createContext({soundsEnabled:true,packagedDesktop:true,packagedMac:false,
  nativeUpdateState:()=>({installed_version:'0.8.78'}),nativeFcmSupported:()=>false,
  nativeNotificationInvoke:()=>async(...args)=>{calls.push(args);return context.popup;},
  nativeNotificationsOptedOut:()=>false,nativeNotificationPermission:async()=>'granted',
  nativeNotificationAvatar:async()=>'',waitForNotification:p=>p,tr:ru=>ru,
  document:{hidden:false,hasFocus:()=>true},showToast:text=>banners.push(text),
  window:{setTimeout,clearTimeout},popup:false});
 vm.runInContext(nativeDeliverySection('  const boundedNativeNotificationAvatar =','  const pushKeyMatches =')+'globalThis.show=showNativeNotification;',context);
 assert.equal(await context.show('Sender','<b>Message</b>'),true);
 assert.deepEqual(banners,['Sender: <b>Message</b>']);
 assert.equal(calls.length,1);assert.equal(calls[0][1].sound,true);
 context.document.hidden=true;await context.show('Sender','Background');assert.equal(banners.length,1);
 context.document.hidden=false;context.document.hasFocus=()=>false;
 await context.show('Sender','Unfocused');assert.equal(banners.length,2,'The native foreground result takes precedence over a stale WebView focus flag');
 context.document.hasFocus=()=>true;
 for(const result of [true,null,undefined]){context.popup=result;await context.show('Sender','Legacy');}
 assert.equal(banners.length,2,'Accepted popups and older native shells must not duplicate banners');
 context.popup=false;context.packagedMac=true;await context.show('Sender','Mac');assert.equal(banners.length,2);
 context.packagedMac=false;context.nativeNotificationsOptedOut=()=>true;
 assert.equal(await context.show('Sender','Disabled'),false);assert.equal(banners.length,2);
 context.nativeNotificationsOptedOut=()=>false;context.nativeNotificationPermission=async()=>'denied';
 assert.equal(await context.show('Sender','Denied'),false);assert.equal(banners.length,2);
});

test('macOS sender portrait is cropped and receives a compact Takt badge',async()=>{
 const draws=[];const arcs=[];
 class Reader {readAsDataURL(){this.result='data:image/jpeg;base64,cG9ydHJhaXQ=';this.onload();}}
 class Picture {set src(value){this.source=value;this.naturalWidth=value.startsWith('data:')?400:64;this.naturalHeight=value.startsWith('data:')?200:64;this.onload();}}
 const drawing={save(){},beginPath(){},arc(...args){arcs.push(args);},clip(){},drawImage(...args){draws.push(args);},restore(){},fill(){},stroke(){}};
 const canvas={getContext:()=>drawing,toDataURL:()=> 'data:image/png;base64,YmFkZ2Vk'};
 const context=vm.createContext({packagedMac:true,packagedDesktop:true,fetch:async()=>({ok:true,blob:async()=>({type:'image/jpeg',size:1024})}),FileReader:Reader,Image:Picture,
  document:{createElement:()=>canvas},Promise,Math});
 vm.runInContext(nativeDeliverySection('  const nativeNotificationAvatar =','  const desktopNativeSoundSupported =')+'globalThis.avatar=nativeNotificationAvatar;',context);
 assert.equal(await context.avatar('/avatar.jpg'),'data:image/png;base64,YmFkZ2Vk');
 assert.deepEqual(arcs[0],[92,92,84,0,Math.PI*2]);
 assert.deepEqual(draws[0].slice(1),[100,0,200,200,8,8,168,168]);
 assert.deepEqual(draws[1].slice(1),[123,123,54,54]);
 context.packagedMac=false;
 assert.equal(await context.avatar('/avatar.jpg'),'data:image/jpeg;base64,cG9ydHJhaXQ=');
});
test('notification test reports a false native result as failure',async()=>{
 const context=vm.createContext({tr:ru=>ru});
 vm.runInContext(nativeDeliverySection('  const requireNotificationTestDelivery =','  const pushKeyMatches =')+'globalThis.requireDelivery=requireNotificationTestDelivery;',context);
 await assert.rejects(context.requireDelivery(Promise.resolve(false)),/не было отправлено/);
 assert.equal(await context.requireDelivery(Promise.resolve(true)),true);
});
test('Windows and macOS can play the application notification sound without showing a second toast',async()=>{
 const calls=[];const context=vm.createContext({soundsEnabled:true,packagedDesktop:true,packagedMac:false,
  nativeNotificationsSupported:()=>true,nativeFcmSupported:()=>false,
  nativeNotificationInvoke:()=>async(command)=>{calls.push(command);},waitForNotification:p=>p});
 vm.runInContext(nativeDeliverySection('  const desktopNativeSoundSupported =','  const showNativeNotification =')+'globalThis.play=playNativeNotificationSound;',context);
 assert.equal(await context.play(),true);assert.deepEqual(calls,['play_native_notification_sound']);
 context.packagedMac=true;assert.equal(await context.play(),true);assert.deepEqual(calls,['play_native_notification_sound','play_native_notification_sound']);
 context.soundsEnabled=false;assert.equal(await context.play(),false);assert.equal(calls.length,2);
});


test('desktop audio fallback remains available behind a game without enabling hidden browser or sent sounds',()=>{
 const started=[];
 const param={setValueAtTime(){},exponentialRampToValueAtTime(){}};
 const context=vm.createContext({soundsEnabled:true,audioUnlocked:true,packagedDesktop:true,packagedMac:false,
  document:{hidden:true},unlockSounds(){},soundOutput:()=>({}),
  audioContext:{currentTime:0,createOscillator:()=>({frequency:{},connect:()=>({connect(){}}),start:()=>started.push(true),stop(){}}),
   createGain:()=>({gain:param})}});
 vm.runInContext('const getSoundsEnabled = () => soundsEnabled;'+soundSource.slice(soundSource.indexOf('  const playSound ='), soundSource.indexOf('  return { unlockSounds'))+'globalThis.play=playSound;',context);
 context.play('incoming');assert.equal(started.length,2);
 context.play('sent');assert.equal(started.length,2);
 context.packagedDesktop=false;context.play('incoming');assert.equal(started.length,2);
 context.packagedDesktop=true;context.soundsEnabled=false;context.play('incoming');assert.equal(started.length,2);
 context.soundsEnabled=true;context.audioUnlocked=false;context.play('incoming');assert.equal(started.length,2);
});

test('global notices retain the requested top placement outside dialogs',()=>{
  const h=harness();
  h.showToast('New sign-in');
  assert.equal(h.toast.dataset.placement,'top');
  assert.notEqual(h.toast.dataset.dock,'list');
  h.showToast('Saved',{placement:'bottom'});
  assert.equal(h.toast.dataset.placement,'bottom');
});
