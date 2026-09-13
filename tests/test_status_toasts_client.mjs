import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
function harness(){
 const timers=new Map(),listeners={},classes=new Set();let timer=0,popover=false,closed=0;
 const copy={},icon={},dismiss={setAttribute(){},addEventListener:(name,fn)=>{listeners['dismiss:'+name]=fn;}};
 const app={append(el){el.parentElement=this;}};
 const toast={dataset:{},parentElement:app,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)},
 querySelector:selector=>selector.includes('copy')?copy:selector.includes('icon')?icon:dismiss,
 addEventListener:(name,fn)=>{listeners[name]=fn;},matches:()=>popover,showPopover:()=>{popover=true;},hidePopover:()=>{popover=false;closed++;}};
 const context=vm.createContext({toast,app,toastTimer:0,activeAnimations:new Map(),motionPreference:{matches:false},motionValue:()=>200,playMotion(){},iconMarkup:x=>x,tr:ru=>ru,topAppDialog:()=>null,
 window:{setTimeout:fn=>{timers.set(++timer,fn);return timer;},clearTimeout:id=>timers.delete(id)}});
 vm.runInContext(part('  const hideToast =','  const syncSoundControl =')+'globalThis.api={showToast,hideToast};',context);
 return {...context.api,toast,copy,timers,listeners,closed:()=>closed};
}
test('replacing a dismissing status cannot let its old completion hide the new message',()=>{
 const h=harness();h.showToast('Old');h.hideToast();const old=[...h.timers.values()][0];h.showToast('<b>New</b>');old();
 assert.equal(h.copy.textContent,'<b>New</b>');assert.equal(h.closed(),0);assert.ok(h.toast.classList.contains('is-visible'));
});
test('reading pauses status dismissal and leaving a closing card keeps its exit timer',()=>{
 const h=harness();h.showToast('x'.repeat(500));assert.equal(h.toast.dataset.duration,'8000');
 h.listeners.focusin();assert.equal(h.timers.size,0);h.listeners.focusout();assert.equal(h.timers.size,1);
 h.listeners['dismiss:click']();const close=[...h.timers.values()][0];h.listeners.pointerleave();
 assert.equal([...h.timers.values()][0],close);close();assert.equal(h.closed(),1);
});
test('native notifications receive the current sound preference without changing title, body or avatar',async()=>{
 const calls=[];const context=vm.createContext({soundsEnabled:false,nativeUpdateState:()=>({installed_version:'0.8.54'}),nativeFcmSupported:()=>false,nativeNotificationInvoke:()=>async(...args)=>calls.push(args),nativeNotificationsOptedOut:()=>false,nativeNotificationPermission:async()=>'granted',nativeNotificationAvatar:async()=> 'avatar',waitForNotification:p=>p,tr:ru=>ru});
 vm.runInContext(part('  const showNativeNotification =','  const pushKeyMatches =')+'globalThis.show=showNativeNotification;',context);
 await context.show('Sender','Message','/avatar');assert.equal(calls[0][1].sound,false);assert.equal(calls[0][1].avatar,'avatar');
 context.soundsEnabled=true;await context.show('Sender','Message');assert.equal(calls[1][1].sound,true);
 const native=readFileSync(new URL('../src-tauri/src/lib.rs',import.meta.url),'utf8');
 assert.match(native,/Toast::new[^;]+\.sound\(None\)/s);assert.match(native,/if sound.unwrap_or\(true\) \{ notification_sound::play\(\)/);
 const sound=readFileSync(new URL('../src-tauri/src/notification_sound.rs',import.meta.url),'utf8');
 assert.doesNotMatch(sound,/use windows_sys::Win32::Media::Audio::\{[^}]*SND_SYSTEM/);
 assert.match(sound,/SND_MEMORY \| SND_ASYNC \| SND_NODEFAULT\);/);
});
test('Windows can play the application notification sound without showing a second toast',async()=>{
 const calls=[];const context=vm.createContext({soundsEnabled:true,packagedDesktop:true,packagedMac:false,
  nativeNotificationsSupported:()=>true,nativeFcmSupported:()=>false,
  nativeNotificationInvoke:()=>async(command)=>{calls.push(command);},waitForNotification:p=>p});
 vm.runInContext(part('  const windowsNativeSoundSupported =','  const showNativeNotification =')+'globalThis.play=playNativeNotificationSound;',context);
 assert.equal(await context.play(),true);assert.deepEqual(calls,['play_native_notification_sound']);
 context.soundsEnabled=false;assert.equal(await context.play(),false);assert.equal(calls.length,1);
});
