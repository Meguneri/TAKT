import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/boot.js',import.meta.url),'utf8').split('// Wallpaper preferences')[1];
const code='// Wallpaper preferences'+source;
const launch=(store,blocked=false)=>{
 const handlers={};const toggle={addEventListener:(name,fn)=>handlers.toggle=fn};const select={append(){},addEventListener:(name,fn)=>handlers.select=fn};
 const root={dataset:{}};let ready;
 vm.runInNewContext(code,{localStorage:{getItem:key=>{if(blocked)throw Error();return store.get(key)??null;},setItem:(key,value)=>{if(blocked)throw Error();store.set(key,value);}},document:{documentElement:root,addEventListener:(name,fn)=>ready=fn,createElement:()=>({}),querySelector:()=>({querySelector:selector=>selector==='input'?toggle:select})}});
 ready();return {root,toggle,select,handlers};
};
test('wallpaper starts with Evelynn and cycles without adjacent repeats across launches',()=>{
 const store=new Map();for(let i=0;i<12;i++)assert.equal(launch(store).root.dataset.mobileWallpaper,['evelynn','kaisa','ahri','akali'][i%4]);
});
test('static selection disables rotation, persists and can be enabled again',()=>{
 const store=new Map();const page=launch(store);page.select.value='ahri';page.handlers.select();assert.equal(page.root.dataset.mobileWallpaper,'ahri');assert.equal(page.toggle.checked,false);
 for(let i=0;i<3;i++)assert.equal(launch(store).root.dataset.mobileWallpaper,'ahri');
 const next=launch(store);next.toggle.checked=true;next.handlers.toggle();assert.equal(launch(store).root.dataset.mobileWallpaper,'akali');
});
test('all static backgrounds survive reload and inaccessible storage does not break boot',()=>{
 for(const selected of ['evelynn','kaisa','ahri','akali','nebula','milky-way','stars'])assert.equal(launch(new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected',selected]])).root.dataset.mobileWallpaper,selected);
 assert.equal(launch(new Map(),true).root.dataset.mobileWallpaper,'evelynn');
});
