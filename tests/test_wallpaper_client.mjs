import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const code=readFileSync(new URL('../static/js/wallpaper-preferences.js',import.meta.url),'utf8');
const mobileOriginals=['evelynn','kaisa','ahri','akali','nebula','milky-way','stars'];
const desktopOriginals=['evelynn','evelynn-allout','akali','akali-metro','ahri-baddest','ahri','kda-allout','kda-rooftop','kaisa','nebula','milky-way','stars'];
const launch=(store,blocked=false,desktop=false,platform='',dataset={})=>{
 const handlers={};const toggle={addEventListener:(name,fn)=>handlers.toggle=fn};const select={options:[],append(option){this.options.push(option);},replaceChildren(){this.options=[];},addEventListener:(name,fn)=>handlers.select=fn};
 const root={dataset:{nativePlatform:platform,...dataset}};let ready;
 const media={matches:desktop,addEventListener:(name,fn)=>handlers.resize=fn};
 const sandbox={matchMedia:()=>media,localStorage:{getItem:key=>{if(blocked)throw Error();return store.get(key)??null;},setItem:(key,value)=>{if(blocked)throw Error();store.set(key,value);}},document:{readyState:'loading',documentElement:root,addEventListener:(name,fn)=>ready=fn,createElement:()=>({}),querySelector:()=>({querySelector:selector=>selector==='input'?toggle:select})}};
 vm.runInNewContext(code,sandbox);
 ready();return {root,toggle,select,handlers,media,step:sandbox.TaktWallpaperPreferences.step};
};
test('KDA arrows wrap the art set, keep launch rotation and update only the visible layout',()=>{
 for(const [wide,platform,last] of [[true,'','kaisa'],[false,'','akali'],[true,'android','akali']]){
  const store=new Map(), page=launch(store,false,wide,platform);
  page.step(-1);assert.equal(page.select.value,last);assert.equal(page.toggle.checked,true);
  page.step(1);assert.equal(page.select.value,'evelynn');
  page.step(1);assert.equal(page.root.dataset[wide&&!platform?'mobileWallpaper':'desktopWallpaper'],'evelynn');
  page.toggle.checked=false;page.handlers.toggle();
  page.step(-1);assert.equal(launch(store,false,wide,platform).select.value,'evelynn');
 }
});
test('adding built-in choices preserves existing order, identities and personal override on every layout',()=>{
 const personal=JSON.stringify({wallpaper:'local-1',dim:31});
 for(const [wide,platform,choices] of [[false,'',mobileOriginals],[true,'android',mobileOriginals],[true,'',desktopOriginals]]){
  const prefix=wide&&!platform?'takt.wallpaper.desktop.':'takt.wallpaper.';
  for(const choice of choices){
   const store=new Map([['takt.custom-appearance.v1',personal],[prefix+'rotate','false'],[prefix+'selected',choice]]);
   const page=launch(store,false,wide,platform,{personalWallpaper:'true'});
   assert.deepEqual(page.select.options.slice(0,choices.length).map(option=>option.value),choices);
   assert.equal(page.select.value,choice);
   assert.equal(page.root.dataset.personalWallpaper,'true');
   assert.equal(store.get('takt.custom-appearance.v1'),personal);
  }
 }
});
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
  assert.equal(page.select.options.length,desktopOriginals.length+1);
 }
});

test('desktop selection survives restart and viewport changes while mobile keeps its portrait',()=>{
 const store=new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected','akali']]);
 const page=launch(store,false,true);assert.equal(page.root.dataset.desktopWallpaper,'akali');
 page.select.value='kda-rooftop';page.handlers.select();assert.equal(page.root.dataset.desktopWallpaper,'kda-rooftop');
 assert.equal(store.get('takt.wallpaper.selected'),'akali');assert.equal(store.get('takt.wallpaper.rotate'),'false');
 page.media.matches=false;page.handlers.resize();assert.equal(page.select.value,'akali');assert.equal(page.select.options.length,mobileOriginals.length+1);
 page.media.matches=true;page.handlers.resize();assert.equal(page.select.value,'kda-rooftop');assert.equal(page.select.options.length,desktopOriginals.length+1);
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

test('Android uses the mobile wallpaper set even on a wide screen',()=>{
 const page=launch(new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected','akali']]),false,true,'android');
 assert.equal(page.select.options.length,mobileOriginals.length+1);assert.equal(page.select.value,'akali');
 page.select.value='ahri';page.handlers.select();assert.equal(page.root.dataset.mobileWallpaper,'ahri');
});

test('Northern Lights is opt-in, persists per layout and never joins rotation',()=>{
 for(const [wide,platform,active,other] of [[false,'','mobileWallpaper','desktopWallpaper'],[true,'android','mobileWallpaper','desktopWallpaper'],[true,'','desktopWallpaper','mobileWallpaper']]){
  const store=new Map();
  const open=()=>launch(store,false,wide,platform);
  const page=open();
  assert.deepEqual(page.select.options.slice(-1).map(o=>[o.value,o.textContent]),[['aurora','Северное сияние']]);
  assert.equal(page.root.dataset[active],'evelynn');
  page.select.value='aurora';page.handlers.select();
  assert.equal(page.toggle.checked,false);
  assert.equal(page.root.dataset[active],'aurora');
  assert.equal(page.root.dataset[other],'evelynn');
  const next=open();
  assert.equal(next.select.value,'aurora');
  next.toggle.checked=true;next.handlers.toggle();
  assert.equal(open().select.value,'evelynn');
 }
});

test('late wallpaper preferences do not reset a saved Aurora at theme startup',()=>{
 const controls=readFileSync(new URL('../static/js/appearance-controls.js',import.meta.url),'utf8');
 const root={dataset:{}};
 const values=new Map([['takt.theme','kda-firestar'],['takt.wallpaper.selected','aurora']]);
 vm.runInNewContext(controls+';window.TaktAppearancePreferences();',{
  window:{},localStorage:{getItem:key=>values.get(key)},document:{documentElement:root,querySelector:()=>null}
 });
 assert.equal(root.dataset.mobileWallpaper,'aurora');
});

test('one scene follows the active panel, yields to personal appearance and stops on exit',()=>{
 const script=readFileSync(new URL('../static/js/aurora-wallpaper.js',import.meta.url),'utf8');
 const data={theme:'dark',themeVariant:'kda-firestar',mobileWallpaper:'aurora',desktopWallpaper:'stars'};
 const root={dataset:data},input={};
 const panel=()=>({append(canvas){canvas.parentNode=this;}});
 let chatOpen=false;
 const chat=panel();
 const app={...panel(),querySelector:()=>chat,classList:{contains:key=>key==='chat-open'&&chatOpen}};
 const media=matches=>({matches,addEventListener(name,fn){this.change=fn;}});
 const desktop=media(true),mobile=media(false);
 const observers=new Map();
 class MutationObserver {
  constructor(notify){this.notify=notify;}
  observe(target,options){this.target=target;observers.set(target,key=>{if(options.attributeFilter.includes(key))this.notify();});}
  disconnect(){observers.delete(this.target);}
 }
 const canvases=[];let stops=0;
 vm.runInNewContext(script,{
  window:input,MutationObserver,matchMedia:query=>query.startsWith('(min-width:')?desktop:mobile,
  document:{documentElement:root,getElementById:()=>app,
   createElement:tag=>({tag,setAttribute(key,value){this[key]=value;},remove(){this.parentNode=null;}})},
  TaktAurora:{mount(canvas,options){
   assert.equal(options.input,input);assert.equal(options.wallpaper,true);
   canvases.push(canvas);return ()=>{stops++;};
  }},
 });
 assert.equal(canvases.length,0,'the desktop still uses Stars');
 desktop.matches=false;mobile.matches=true;desktop.change();mobile.change();
 const canvas=canvases[0];
 assert.equal(canvas.tag,'canvas');assert.equal(canvas['aria-hidden'],'true');
 assert.equal(canvas.parentNode,app);
 chatOpen=true;observers.get(app)('class');assert.equal(canvas.parentNode,chat);
 chatOpen=false;observers.get(app)('class');assert.equal(canvas.parentNode,app);
 assert.equal(canvases.length,1);assert.equal(stops,0);
 const change=observers.get(root);
 data.personalWallpaper='true';change('data-personal-wallpaper');
 assert.equal(canvas.parentNode,null);assert.equal(stops,1);
 data.customTheme='local-theme';change('data-custom-theme');
 delete data.personalWallpaper;change('data-personal-wallpaper');
 assert.equal(canvases.length,1,'custom theme stays solid');
 delete data.customTheme;change('data-custom-theme');
 assert.equal(canvases.length,2);
 data.themeVariant='cosmos';change('data-theme-variant');
 assert.equal(stops,2);
 desktop.matches=true;mobile.matches=false;desktop.change();mobile.change();
 data.themeVariant='kda-firestar';change('data-theme-variant');
 assert.equal(canvases.length,2);
 data.nativePlatform='android';change('data-native-platform');
 assert.equal(canvases.length,3,'wide Android still uses the mobile preference');
 data.mobileWallpaper='akali';change('data-mobile-wallpaper');
 assert.equal(stops,3);
});

test('Northern Lights has its own boot variant, desktop and mobile choices, independent of KDA artwork', () => {
  const html = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
  for (const attr of ['data-theme-choice', 'data-mobile-theme-choice']) {
    assert.equal(html.split(attr + '="aurora"').length, 2);
  }
  const dataset = {desktopWallpaper:'ahri', mobileWallpaper:'akali'};
  const box = {window:{}, localStorage:{getItem:key => key === 'takt.theme' ? 'aurora' : null},
    document:{documentElement:{dataset,style:{getPropertyValue:()=>''}}, querySelector:()=>null}};
  vm.runInNewContext(readFileSync(new URL('../static/js/appearance-controls.js', import.meta.url), 'utf8'), box);
  const prefs = box.window.TaktAppearancePreferences();
  assert.equal(prefs.initialTheme, 'aurora');
  assert.equal(dataset.themeVariant, 'aurora');
  assert.equal(dataset.theme, 'dark');
  prefs.applyThemeAttributes('kda-firestar');
  assert.equal(dataset.desktopWallpaper, 'ahri');
  assert.equal(dataset.mobileWallpaper, 'akali');
  prefs.applyThemeAttributes('aurora');
  assert.equal(dataset.themeVariant, 'aurora');
});
