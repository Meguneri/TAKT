import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
test('brand feedback coalesces incoming bursts and stops on backgrounding',()=>{
  const classes=new Set();let callback,visibility,schedules=0;
  const mark={classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)}};
  const context=vm.createContext({
    app:{querySelector:()=>mark,classList:{toggle(){}}},document:{hidden:false,addEventListener:(_event,fn)=>visibility=fn},
    motionPreference:{matches:false},window:{setTimeout:fn=>{callback=fn;schedules++;return schedules;},clearTimeout(){}},
  });
  vm.runInContext(source.slice(source.indexOf('  let brandMessageTimer ='),source.indexOf('  const refreshVisiblePresence ='))+'globalThis.animate=animateBrandMessage;',context);
  context.animate();context.animate();assert.equal(schedules,1);assert.ok(classes.has('is-message'));
  callback();assert.equal(classes.size,0);
  context.animate();context.document.hidden=true;visibility();assert.equal(classes.size,0);
  context.animate();assert.equal(schedules,2);
  context.document.hidden=false;context.motionPreference.matches=true;context.animate();assert.equal(schedules,2);
});
