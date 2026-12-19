import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/native-notifications.js', import.meta.url),'utf8');

test('foreground message preference is local to a device, with native Android readback and a safe failure path', () => {
  const values = new Map();
  const localStorage = {getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const window = {};
  vm.runInNewContext(source, {window,localStorage});
  const start = (platform, bridge) => {
    const field = {hidden:true};
    const button = {checked:false, addEventListener: (event, action)=>{button[event]=action;}, closest:()=>field};
    const failures = [];
    const read = window.TaktForegroundAlerts({app:{querySelector:()=>button},
      packagedAndroid:platform==='android', packagedDesktop:['macos','windows'].includes(platform),
      packagedMac:platform==='macos', nativeFcmBridge:()=>bridge,
      showToast:value=>failures.push(value), tr:ru=>ru});
    return {field,button,read,failures};
  };
  const win = start('windows');
  assert.equal(win.read(),false);
  assert.equal(win.field.hidden,false);
  win.button.checked = true;
  win.button.change();
  assert.equal(win.read(),true);
  assert.equal(start('windows').read(),true);
  assert.equal(start('macos').read(),true);
  assert.equal(start('web').read(),false);
  assert.equal(start('web').field.hidden,true);
  assert.equal(start('android').field.hidden,true,'Never promise silent FCM on an old bridge');
  let stored=false;
  const bridge = {getQuietForeground:()=>stored,setQuietForeground:value=>{stored=value;return true;}};
  const phone = start('android',bridge);
  assert.equal(phone.read(),false);
  phone.button.checked=true;
  phone.button.change();
  assert.equal(start('android',bridge).read(),true);
  bridge.setQuietForeground=()=>false;
  phone.button.checked=false;
  phone.button.change();
  assert.equal(phone.button.checked,true);
  assert.equal(phone.read(),true);
  assert.equal(phone.failures.length,1);
});
