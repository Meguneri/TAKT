import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const code=readFileSync(new URL('../static/js/wallpaper-preferences.js',import.meta.url),'utf8');
const launch=(store,blocked=false,desktop=false,platform='')=>{
 const handlers={};const toggle={addEventListener:(name,fn)=>handlers.toggle=fn};const select={options:[],append(option){this.options.push(option);},replaceChildren(){this.options=[];},addEventListener:(name,fn)=>handlers.select=fn};
 const root={dataset:{nativePlatform:platform}};let ready;
 const media={matches:desktop,addEventListener:(name,fn)=>handlers.resize=fn};
 vm.runInNewContext(code,{matchMedia:()=>media,localStorage:{getItem:key=>{if(blocked)throw Error();return store.get(key)??null;},setItem:(key,value)=>{if(blocked)throw Error();store.set(key,value);}},document:{readyState:'loading',documentElement:root,addEventListener:(name,fn)=>ready=fn,createElement:()=>({}),querySelector:()=>({querySelector:selector=>selector==='input'?toggle:select})}});
 ready();return {root,toggle,select,handlers,media};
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


test('desktop rotates through all nine approved images without changing mobile rotation',()=>{
 const store=new Map(),order=['evelynn','evelynn-allout','akali','akali-metro','ahri-baddest','ahri','kda-allout','kda-rooftop','kaisa'];
 for(let i=0;i<18;i++){
  const page=launch(store,false,true);assert.equal(page.root.dataset.desktopWallpaper,order[i%9]);
  assert.equal(page.root.dataset.mobileWallpaper,['evelynn','kaisa','ahri','akali'][i%4]);
  assert.equal(page.select.options.length,12);
 }
});

test('desktop selection survives restart and viewport changes while mobile keeps its portrait',()=>{
 const store=new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected','akali']]);
 const page=launch(store,false,true);assert.equal(page.root.dataset.desktopWallpaper,'akali');
 page.select.value='kda-rooftop';page.handlers.select();assert.equal(page.root.dataset.desktopWallpaper,'kda-rooftop');
 assert.equal(store.get('takt.wallpaper.selected'),'akali');assert.equal(store.get('takt.wallpaper.rotate'),'false');
 page.media.matches=false;page.handlers.resize();assert.equal(page.select.value,'akali');assert.equal(page.select.options.length,7);
 page.media.matches=true;page.handlers.resize();assert.equal(page.select.value,'kda-rooftop');assert.equal(page.select.options.length,12);
 assert.equal(launch(store,false,true).root.dataset.desktopWallpaper,'kda-rooftop');
 assert.equal(launch(store).root.dataset.mobileWallpaper,'akali');
});

test('every approved desktop asset matches its manifest and has actual full HD or better resolution',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../static/images/kda-desktop-sources.json',import.meta.url),'utf8'));
 assert.equal(manifest.images.length,9);
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 for(const image of manifest.images){
  const bytes=readFileSync(new URL('../static/images/'+image.file,import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),image.sha256);
  assert.ok(image.width>=1920&&image.height>=1080);assert.ok(image.width<=image.original_width&&image.height<=image.original_height);
  assert.ok(css.includes('data-desktop-wallpaper="'+image.id+'"'));assert.ok(code.includes("'"+image.id+"'"));
 }
});

test('migrated static desktop preference stays independent when the mobile portrait changes',()=>{
 const store=new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected','akali']]);
 const page=launch(store,false,true);assert.equal(page.root.dataset.desktopWallpaper,'akali');
 page.media.matches=false;page.handlers.resize();page.select.value='ahri';page.handlers.select();
 assert.equal(launch(store).root.dataset.mobileWallpaper,'ahri');
 assert.equal(launch(store,false,true).root.dataset.desktopWallpaper,'akali');
});

test('Android retains the seven original mobile wallpapers even on a wide screen',()=>{
 const page=launch(new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected','akali']]),false,true,'android');
 assert.equal(page.select.options.length,7);assert.equal(page.select.value,'akali');
 page.select.value='ahri';page.handlers.select();assert.equal(page.root.dataset.mobileWallpaper,'ahri');
});
