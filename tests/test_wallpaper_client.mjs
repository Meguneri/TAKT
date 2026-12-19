import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const code=readFileSync(new URL('../static/js/wallpaper-preferences.js',import.meta.url),'utf8');
const mobileChoices=['evelynn','kaisa','ahri','akali','evelynn-allout','akali-metro','ahri-baddest','kaisa-portrait'];
const desktopChoices=['evelynn','evelynn-allout','akali','akali-metro','ahri-baddest','ahri','kda-allout','kda-rooftop','kaisa','firestar'];
const launch=(store,blocked=false,desktop=false,platform='',dataset={})=>{
 const handlers={};const toggle={addEventListener:(name,fn)=>handlers.toggle=fn};const select={options:[],append(option){this.options.push(option);},replaceChildren(){this.options=[];},addEventListener:(name,fn)=>handlers.select=fn};
 const root={dataset:{nativePlatform:platform,...dataset}};let ready;
 const media={matches:desktop,addEventListener:(name,fn)=>handlers.resize=fn};
 const sandbox={matchMedia:()=>media,localStorage:{getItem:key=>{if(blocked)throw Error();return store.get(key)??null;},setItem:(key,value)=>{if(blocked)throw Error();store.set(key,value);}},document:{readyState:'loading',documentElement:root,addEventListener:(name,fn)=>ready=fn,createElement:()=>({}),querySelector:()=>({querySelector:selector=>selector==='input'?toggle:select})}};
 vm.runInNewContext(code,sandbox);
 ready();return {root,toggle,select,handlers,media,step:sandbox.TaktWallpaperPreferences.step};
};
test('KDA arrows wrap the art set, keep launch rotation and update only the visible layout',()=>{
 for(const [wide,platform,last] of [[true,'','firestar'],[false,'','kaisa-portrait'],[true,'android','kaisa-portrait']]){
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
 for(const [wide,platform,choices] of [[false,'',mobileChoices],[true,'android',mobileChoices],[true,'',desktopChoices]]){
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
 const store=new Map();for(let i=0;i<12;i++)assert.equal(launch(store).root.dataset.mobileWallpaper,mobileChoices[i%mobileChoices.length]);
});
test('static selection disables rotation, persists and can be enabled again',()=>{
 const store=new Map();const page=launch(store);page.select.value='ahri';page.handlers.select();assert.equal(page.root.dataset.mobileWallpaper,'ahri');assert.equal(page.toggle.checked,false);
 for(let i=0;i<3;i++)assert.equal(launch(store).root.dataset.mobileWallpaper,'ahri');
 const next=launch(store);next.toggle.checked=true;next.handlers.toggle();assert.equal(launch(store).root.dataset.mobileWallpaper,'akali');
});
test('all static backgrounds survive reload and inaccessible storage does not break boot',()=>{
 for(const selected of mobileChoices)assert.equal(launch(new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected',selected]])).root.dataset.mobileWallpaper,selected);
 assert.equal(launch(new Map(),true).root.dataset.mobileWallpaper,'evelynn');
});


test('desktop rotates through the full KDA collection without changing mobile rotation',()=>{
 const store=new Map(),order=desktopChoices;
 for(let i=0;i<order.length*2;i++){
  const page=launch(store,false,true);assert.equal(page.root.dataset.desktopWallpaper,order[i%order.length]);
  assert.equal(page.root.dataset.mobileWallpaper,mobileChoices[i%mobileChoices.length]);
  assert.equal(page.select.options.length,desktopChoices.length);
 }
});

test('desktop selection survives restart and viewport changes while mobile keeps its portrait',()=>{
 const store=new Map([['takt.wallpaper.rotate','false'],['takt.wallpaper.selected','akali']]);
 const page=launch(store,false,true);assert.equal(page.root.dataset.desktopWallpaper,'akali');
 page.select.value='kda-rooftop';page.handlers.select();assert.equal(page.root.dataset.desktopWallpaper,'kda-rooftop');
 assert.equal(store.get('takt.wallpaper.selected'),'akali');assert.equal(store.get('takt.wallpaper.rotate'),'false');
 page.media.matches=false;page.handlers.resize();assert.equal(page.select.value,'akali');assert.equal(page.select.options.length,mobileChoices.length);
 page.media.matches=true;page.handlers.resize();assert.equal(page.select.value,'kda-rooftop');assert.equal(page.select.options.length,desktopChoices.length);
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
 assert.equal(page.select.options.length,mobileChoices.length);assert.equal(page.select.value,'akali');
 page.select.value='ahri';page.handlers.select();assert.equal(page.root.dataset.mobileWallpaper,'ahri');
});

test('obsolete KDA choices fall back locally without turning rotation back on',()=>{
 for(const value of ['aurora','stars','nebula','milky-way']){
  for(const wide of [false,true]){
   const prefix=wide?'takt.wallpaper.desktop.':'takt.wallpaper.';
   const store=new Map([[prefix+'rotate','false'],[prefix+'selected',value],[prefix+'last',value]]);
   const page=launch(store,false,wide);
   assert.equal(page.select.value,'evelynn');
   assert.equal(page.toggle.checked,false);
   assert.equal(store.get(prefix+'selected'),'evelynn');
   assert.deepEqual(page.select.options.map(o=>o.value),wide?desktopChoices:mobileChoices);
   page.step(1);
   assert.equal(launch(store,false,wide).select.value,wide?'evelynn-allout':'kaisa');
  }
 }
});
test('late wallpaper initialization accepts KDA portraits only',()=>{
 const controls=readFileSync(new URL('../static/js/appearance-controls.js',import.meta.url),'utf8');
 for(const value of ['aurora',...mobileChoices]){
  const root={dataset:{}};
  const values=new Map([['takt.theme','kda-firestar'],['takt.wallpaper.selected',value]]);
  vm.runInNewContext(controls+';window.TaktAppearancePreferences();',{
   window:{},localStorage:{getItem:key=>values.get(key)},document:{documentElement:root,querySelector:()=>null}
  });
  assert.equal(root.dataset.mobileWallpaper,value==='aurora'?'evelynn':value);
 }
});

test('one scene stays behind both panels, yields to personal appearance and stops on exit',()=>{
 const script=readFileSync(new URL('../static/js/aurora-wallpaper.js',import.meta.url),'utf8');
 const data={theme:'dark',themeVariant:'kda-firestar',mobileWallpaper:'aurora',desktopWallpaper:'stars'};
 const root={dataset:data},input={};
 const panel=()=>({append(canvas){canvas.parentNode=this;}});
 let chatOpen=false;
 const chat=panel();
 const app={...panel(),querySelector:()=>chat,classList:{contains:key=>key==='chat-open'&&chatOpen}};
 const observers=new Map();
 class MutationObserver {
  constructor(notify){this.notify=notify;}
  observe(target,options){this.target=target;observers.set(target,key=>{if(options.attributeFilter.includes(key))this.notify();});}
  disconnect(){observers.delete(this.target);}
 }
 const canvases=[];let stops=0;
 vm.runInNewContext(script,{
  window:input,MutationObserver,
  document:{documentElement:root,getElementById:()=>app,
   createElement:tag=>({tag,setAttribute(key,value){this[key]=value;},remove(){this.parentNode=null;}})},
  TaktAurora:{mount(canvas,options){
   assert.equal(options.input,input);assert.equal(options.wallpaper,true);
   canvases.push(canvas);return ()=>{stops++;};
  }},
 });
 assert.equal(canvases.length,0,'a legacy KDA choice never loads the Aurora renderer');
 const change=observers.get(root);
 data.themeVariant='aurora';change('data-theme-variant');
 const canvas=canvases[0];
 assert.equal(canvas.tag,'canvas');assert.equal(canvas['aria-hidden'],'true');
 assert.equal(canvas.parentNode,app);
 chatOpen=true;observers.get(app)?.('class');assert.equal(canvas.parentNode,app);
 chatOpen=false;observers.get(app)?.('class');assert.equal(canvas.parentNode,app);
 assert.equal(canvases.length,1);assert.equal(stops,0);
 data.personalWallpaper='true';change('data-personal-wallpaper');
 assert.equal(canvas.parentNode,null);assert.equal(stops,1);
 data.customTheme='local-theme';change('data-custom-theme');
 delete data.personalWallpaper;change('data-personal-wallpaper');
 assert.equal(canvases.length,1,'custom theme stays solid');
 delete data.customTheme;change('data-custom-theme');
 assert.equal(canvases.length,2);
 data.themeVariant='cosmos';change('data-theme-variant');
 assert.equal(stops,2);
 data.themeVariant='kda-firestar';change('data-theme-variant');
 assert.equal(canvases.length,2);
 data.nativePlatform='android';change('data-native-platform');
 assert.equal(canvases.length,2,'Android also keeps KDA separate from Aurora');
 assert.equal(stops,2);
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

test('a native upgrade preserves both KDA layouts on first launch then resumes rotation',()=>{
 for(const [wide,platform] of [[true,'windows'],[false,'android']]){
  const store=new Map([['takt.theme','kda-firestar'],['takt.wallpaper.last','ahri'],['takt.wallpaper.desktop.last','akali']]);
  const open=version=>launch(store,false,wide,platform,{appShell:'native',shellVersion:version});
  for(const version of ['0.8.200','0.8.201']){
   const mobile=store.get('takt.wallpaper.last'),desktop=store.get('takt.wallpaper.desktop.last');
   const first=open(version);
   assert.equal(first.root.dataset.mobileWallpaper,mobile);
   assert.equal(first.root.dataset.desktopWallpaper,desktop);
   assert.equal(first.toggle.checked,true);
   assert.equal(store.get('takt.theme'),'kda-firestar');
   const second=open(version);
   assert.notEqual(second.root.dataset.mobileWallpaper,mobile);
   assert.notEqual(second.root.dataset.desktopWallpaper,desktop);
  }
 }
});
