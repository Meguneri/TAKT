import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const soundSource = readFileSync(new URL('../static/js/chat-sounds.js', import.meta.url), 'utf8');
const source = readFileSync(new URL('../static/js/notification-sounds.js', import.meta.url), 'utf8');
function harness(initial = {}, bridge) {
  const storage = new Map(Object.entries(initial)), audios = [];
  class Audio {
    constructor(src) { this.src = String(src); this.plays = 0; this.pauses = 0; audios.push(this); }
    pause() { this.pauses++; }
    async play() { this.plays++; }
  }
  const context = vm.createContext({URL, Audio, TaktFirebasePush: bridge,
    document: {currentScript: {src: 'https://takt.test/static/js/notification-sounds.js'}},
    localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key)}});
  vm.runInContext(source, context);
  return {api:context.TaktNotificationSounds, storage, audios};
}
test('shipped v1 notification sounds keep their channel names, samples, order and saved preferences', () => {
  const originals = {
    classic:'dba918691dcea1f5fcb5f7d201af86c47633428efc0249bd5de9e683bba1cb0e',
    drop:'561422f42338482b1d92572e77a8bc464129242c61b488b059bee8566f3af6f9',
    crystal:'8d94312fffe0b4c5cb0496894a4f5c3ce71cc81be2d8f74458a6145fc2d564fb',
    velvet:'57813d05fd3037e2a6b898bd6392fec917feff48135ce19d1d001fb4ab1de3bb',
    orbit:'f15953dccbb4a9a2f28a40b3bdf493e7f9b15b4d1626a163eb920622ec2f62d7',
    pulse:'9844f2e1fd032c0b1b7ce7c387ce1393ad7d064f1b1bf7a803a67b652202cc43',
  };
  assert.deepEqual(Array.from(harness().api.catalog, ([id])=>id).slice(0,6),Object.keys(originals));
  for(const [id,digest] of Object.entries(originals)){
    const wav=readFileSync(new URL('../static/sounds/'+id+'-v1.wav',import.meta.url));
    assert.equal(createHash('sha256').update(wav).digest('hex'),digest,id);
    assert.equal(harness({'takt.notificationTone':id}).api.selected(),id);
    assert.equal(harness({}, {getNotificationTone:()=>id}).api.selected(),id);
  }
});
test('default and corrupt preferences retain the original tone without prefetching the pack', () => {
  for (const value of [undefined, 'missing', '../outside.wav']) {
    const h = harness(value ? {'takt.notificationTone':value} : {});
    assert.equal(h.api.selected(),'classic'); assert.equal(h.audios.length,0);
    assert.throws(()=>h.api.select('../outside.wav'));
  }
});
test('previews do not select a tone or unmute sounds; repeated previews stop the previous one',async()=>{
  const h=harness({'takt.sounds':'off'});
  await h.api.play('drop',true); await h.api.play('pulse',true);
  assert.equal(h.api.selected(),'classic'); assert.equal(h.storage.get('takt.sounds'),'off');
  assert.equal(h.audios[0].pauses,1); assert.equal(h.audios[1].plays,1);
  h.api.stopPreview();assert.equal(h.audios[1].pauses,1);
  h.api.select('orbit');assert.equal(h.api.selected(),'orbit');
  const restarted=harness(Object.fromEntries(h.storage));
  assert.equal(restarted.api.selected(),'orbit'); assert.equal(restarted.audios.length,1);
  assert.match(restarted.audios[0].src,/\/static\/sounds\/orbit-v1.wav$/);
});
test('Android keeps its system default and a failed native save rolls back the web preference',()=>{
  let tone='system'; const h=harness({}, {getNotificationTone:()=>tone,setNotificationTone:id=>{if(id==='drop')return false;tone=id;return true;}});
  assert.equal(h.api.selected(),'system');assert.equal(h.audios.length,0);
  assert.throws(()=>h.api.select('drop'));assert.equal(h.storage.has('takt.notificationTone'),false);
  h.api.select('velvet');assert.equal(h.api.selected(),'velvet');
});

test('desktop previews and incoming tones share a quieter level while Android retains its level',async()=>{
  const desktop=harness();await desktop.api.play('drop',true);await desktop.api.play('pulse');
  assert.deepEqual(desktop.audios.map(audio=>audio.volume),[.32,.32]);
  const phone=harness({}, {getNotificationTone:()=> 'drop'});await phone.api.play('drop',true);
  assert.equal(phone.audios.at(-1).volume,1);
});
test('soft tones preview independently, persist per device and play on both web and native',async()=>{
  const soft = ['north','dew','dusk','spark'];
  const desktop=harness();
  let native='system';
  const android=harness({}, {getNotificationTone:()=>native,setNotificationTone:id=>{native=id;return true;}});
  for(const device of [desktop,android]){
    assert.deepEqual(Array.from(device.api.catalog,([id])=>id).slice(-soft.length),soft);
    for(const lang of [1,2])assert.equal(new Set(device.api.catalog.map(t=>t[lang])).size,device.api.catalog.length);
    for(const id of soft){
      const before=device.api.selected();
      await device.api.play(id,true);
      assert.equal(device.api.selected(),before);
      device.api.select(id);
      if(device===android)assert.equal(native,id);
      const restarted=harness(Object.fromEntries(device.storage));
      assert.equal(restarted.api.selected(),id);
      await restarted.api.play();
      assert.equal(restarted.audios.length,1);
      assert.ok(restarted.audios[0].src.endsWith('/sounds/'+id+'-v1.wav'));
      assert.equal(restarted.audios[0].src,device.audios.at(-1).src);
    }
  }
});
test('all PCM assets are distinct, bounded and decode to clean silence at the edges',()=>{
  const h=harness(), assets=new Set();let total=0;
  for(const [id] of h.api.catalog){
    const wav=readFileSync(new URL(`../static/sounds/${id}-v1.wav`,import.meta.url));total+=wav.length;
    assert.equal(wav.toString('ascii',0,4),'RIFF'); assert.equal(wav.toString('ascii',8,12),'WAVE');
    assert.equal(wav.readUInt32LE(24),44100); assert.equal(wav.readUInt16LE(22),1);
    assert.equal(wav.readUInt32LE(40),wav.length-44);
    assert.equal(wav.readInt16LE(44),0); assert.ok(Math.abs(wav.readInt16LE(wav.length-2))<2);
    let peak=0; for(let n=44;n<wav.length;n+=2) peak=Math.max(peak,Math.abs(wav.readInt16LE(n)));
    assert.ok(peak>24000&&peak<31000); assets.add(wav.toString('base64'));
  }
  assert.equal(assets.size,10); assert.equal(assets.size,h.api.catalog.length);assert.ok(total<490000);
});

test('selected tone reaches both Windows notification commands without bypassing the sound switch',async()=>{
  const messenger=readFileSync(new URL('../static/js/native-notifications.js',import.meta.url),'utf8').replace(/\r\n/g, '\n');
  const calls=[];
  const context=vm.createContext({soundsEnabled:true,packagedDesktop:true,packagedMac:false,
    TaktNotificationSounds:{selected:()=>'pulse'},nativeNotificationsSupported:()=>true,nativeFcmSupported:()=>false,
    nativeUpdateState:()=>({installed_version:'0.8.162'}),nativeNotificationInvoke:()=>async(...args)=>{calls.push(args);return true;},
    nativeNotificationsOptedOut:()=>false,nativeNotificationPermission:async()=>'granted',nativeNotificationAvatar:async()=>'',
    waitForNotification:p=>p,tr:ru=>ru,window:{setTimeout,clearTimeout}});
  vm.runInContext(messenger, context);
  const { playNativeNotificationSound: sound, showNativeNotification: notify } = context.window.TaktNativeNotifications({
    packagedDesktop: true, packagedMac: false, getSoundsEnabled: () => context.soundsEnabled,
    nativeNotificationInvoke: context.nativeNotificationInvoke, nativeNotificationsSupported: context.nativeNotificationsSupported,
    nativeFcmSupported: context.nativeFcmSupported, nativeUpdateState: context.nativeUpdateState,
    nativeNotificationsOptedOut: context.nativeNotificationsOptedOut, nativeNotificationPermission: context.nativeNotificationPermission,
    waitForNotification: context.waitForNotification, showToast: () => assert.fail('Unexpected popup fallback'),
    playSound: () => assert.fail('Unexpected audio fallback'), tr: context.tr,
  });
  await sound();await notify('User','Message');
  assert.equal(calls[0][1].tone,'pulse');assert.equal(calls[1][1].tone,'pulse');assert.equal(calls[1][1].sound,true);
  context.soundsEnabled=false;assert.equal(await sound(),false);await notify('User','Message');
  assert.equal(calls.length,3);assert.equal(calls[2][1].sound,false);
});

test('superseded audio does not produce a second classic tone; genuine playback failure falls back once',async()=>{
  const messenger=messengerAssemblySource;
  const a=soundSource.indexOf('  const playSound ='),b=soundSource.indexOf('  return { unlockSounds',a);
  let notes=0,error=Object.assign(new Error('superseded'),{name:'AbortError'});
  const param={setValueAtTime(){},exponentialRampToValueAtTime(){}};
  const context=vm.createContext({soundsEnabled:true,audioUnlocked:true,packagedDesktop:true,packagedMac:false,
    document:{hidden:true},unlockSounds(){},soundOutput:()=>({}),
    TaktNotificationSounds:{selected:()=>'pulse',play:()=>Promise.reject(error)},
    audioContext:{currentTime:0,createOscillator:()=>({frequency:{},connect:()=>({connect(){}}),start:()=>notes++,stop(){}}),createGain:()=>({gain:param})}});
  vm.runInContext('const getSoundsEnabled = () => soundsEnabled;'+soundSource.slice(a,b)+'globalThis.play=playSound;',context);
  context.play('incoming');await new Promise(setImmediate);assert.equal(notes,0);
  error=new Error('device unavailable');context.play('incoming');await new Promise(setImmediate);assert.equal(notes,2);
  context.play('incoming');context.soundsEnabled=false;await new Promise(setImmediate);assert.equal(notes,2);
});
