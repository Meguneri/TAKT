import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const boot=readFileSync(new URL('../static/js/boot.js',import.meta.url),'utf8');
const source=readFileSync(new URL('../static/js/cosmos-background.js',import.meta.url),'utf8');
const candidates='/fast.jpg 2560w, /full.jpg 3200w, /detail.webp 6000w';
const sizes='max(125.28vw, 250.56vh)';

test('the panorama and its eager preload offer the same pixel budgets without a low-quality first image',()=>{
  const image=html.match(/<img class="cosmos-panorama[^>]+>/)?.[0];
  const script=html.match(/<script src="[^>]+data-cosmos-image[^>]+>/)?.[0];
  for(const tag of [image,script]) {
    assert.ok(tag);assert.match(tag,/data-cosmos-srcset="[^"]+2560w,[^"]+3200w,[^"]+6000w/);
    assert.ok(tag.includes(`data-cosmos-sizes="${sizes}"`));
  }
  assert.doesNotMatch(image,/\ssrc=/,'Non-Cosmos themes must not fetch the panorama');
});

test('the selected desktop Cosmos preload uses responsive candidates; mobile keeps its SVG alone',()=>{
  for(const mobile of [false,true]) for(const theme of ['cosmos','dark']) {
    const preloads=[];
    const context=vm.createContext({localStorage:{getItem:key=>key==='takt.theme'?theme:null},
      document:{documentElement:{dataset:{}},currentScript:{dataset:{cosmosImage:'/fast.jpg',cosmosSrcset:candidates,cosmosSizes:sizes}},
        head:{append:node=>preloads.push(node)},createElement:()=>({}),addEventListener(){}},
      window:{setTimeout(){},matchMedia:()=>({matches:mobile})}});
    vm.runInContext(boot,context);
    assert.equal(preloads.length,theme==='cosmos'&&!mobile?1:0);
    if(preloads.length) {assert.equal(preloads[0].imageSrcset,candidates);assert.equal(preloads[0].imageSizes,sizes);}
  }
});

test('the panorama selects resolution before requesting pixels and coalesces concurrent loads',async()=>{
  const assigned=[];
  const panorama={dataset:{cosmosSrc:'/fast.jpg',cosmosSrcset:candidates,cosmosSizes:sizes},
    complete:true,naturalWidth:6000,fetchPriority:'auto',getAttribute:()=>'',decode:async()=>{},classList:{add(){}},
    set sizes(value){assigned.push(['sizes',value]);},set srcset(value){assigned.push(['srcset',value]);},set src(value){assigned.push(['src',value]);}};
  const context=vm.createContext({Promise,cosmosPanorama:panorama,mobileLayoutPreference:{matches:false}});
  const from=source.indexOf('  let cosmosPanoramaPromise ='),until=source.indexOf('  const makeCosmosRandom =',from);
  vm.runInContext(`${source.slice(from,until)}globalThis.load=loadCosmosPanorama;`,context);
  const first=context.load(),second=context.load();assert.equal(first,second);assert.equal(await first,true);
  assert.deepEqual(assigned,[['sizes',sizes],['srcset',candidates],['src','/fast.jpg']]);
  await context.load();assert.equal(assigned.length,3,'Keep the chosen image rather than swapping it after load');
});

test('mobile theme controls never start the hidden desktop panorama',async()=>{
  const image={get src(){throw Error('Mobile must not request the desktop image');}};
  const context=vm.createContext({Promise,cosmosPanorama:image,mobileLayoutPreference:{matches:true}});
  const from=source.indexOf('  let cosmosPanoramaPromise ='),until=source.indexOf('  const makeCosmosRandom =',from);
  vm.runInContext(`${source.slice(from,until)}globalThis.load=loadCosmosPanorama;`,context);
  assert.equal(await context.load(),false);
});

test('desktop star cache moves in backing pixels without an oversized DOM canvas',()=>{
  const blits=[];
  const context=vm.createContext({
    cosmosStarfield:{before(){assert.fail('overscan must stay offscreen');}},
    cosmosWidth:2560,cosmosHeight:1440,cosmosPixelRatio:.65,
    cosmosStars:[],cosmosStaticLayer:null,cosmosSceneDirty:true,cosmosPointerX:0,cosmosPointerY:0,
    cosmosContext:{clearRect(){},setTransform(){},drawImage(...args){blits.push(args);}},
    drawCosmosLuminaries(){},document:{createElement:()=>({getContext:()=>({setTransform(){}})})}
  });
  const part=(from,to)=>source.slice(source.indexOf('  const '+from+' ='),source.indexOf('  const '+to+' ='));
  vm.runInContext(part('cacheCosmosStars','drawCosmosHalo')+part('drawCosmosStarfield','resizeCosmosStarfield')+
    'globalThis.cache=cacheCosmosStars;globalThis.draw=drawCosmosStarfield;',context);
  context.cache();
  context.draw(0,{passiveX:0,passiveY:0,elapsed:0});
  context.draw(100,{passiveX:.5,passiveY:.5,elapsed:.1});
  assert.equal(blits[0][0],blits[1][0]);
  assert.notEqual(blits[0][1],blits[1][1]);
  assert.ok(blits.every(args=>args.length===3&&args.slice(1).every(Number.isInteger)));
});

test('slow compositor reuses the full filtered panorama and releases it on resize',()=>{
  let removed=0,painted=0;
  const ctx={filter:'none',drawImage(){painted++;}};
  const layer={style:{},remove(){removed++;},getContext:()=>ctx};
  const image={naturalWidth:6000,naturalHeight:3000,style:{},getBoundingClientRect:()=>({width:3208,height:1804}),before(){}};
  const context=vm.createContext({cosmosPanorama:image,cosmosRetainedPanorama:null,cosmosPointerX:0,cosmosPointerY:0,
    mobileLayoutPreference:{matches:false},window:{devicePixelRatio:1,getComputedStyle:()=>({filter:'brightness(.78)'})},
    document:{createElement:()=>layer}});
  vm.runInContext(source.slice(source.indexOf('  let panoramaCache ='),source.indexOf('  const drawCosmosStarfield ='))+
    'globalThis.cache=cachePanorama;globalThis.clear=clearPanoramaCache;globalThis.move=renderCosmosPanorama;',context);
  context.cache(); context.cache();
  assert.equal(painted,1);
  assert.equal(ctx.filter,'brightness(.78)');
  assert.equal(layer.width,3208);
  context.move({passiveX:1,passiveY:1});
  assert.equal(layer.style.transform,image.style.transform);
  context.clear();
  assert.equal(removed,1);
  assert.equal(image.style.opacity,'');
  context.window.devicePixelRatio=2;
  context.cache();
  assert.equal(painted,1);
});

test('startup reuses the loaded panorama and retains a frame only for responsive sources',async()=>{
  for (const responsive of [false,true]) {
    const dataset={cosmosSrc:'/fast.jpg'};
    if(responsive) Object.assign(dataset,{cosmosSrcset:candidates,cosmosSizes:sizes});
    const attrs={src:dataset.cosmosSrc,srcset:dataset.cosmosSrcset,sizes:dataset.cosmosSizes};
    const requests=[];
    const panorama={dataset,complete:true,naturalWidth:2560,currentSrc:'/fast.jpg',
      getAttribute:name=>attrs[name],decode:async()=>{},classList:{add(){}},style:{},before(){},
      set sizes(value){requests.push(value);},set srcset(value){requests.push(value);},set src(value){requests.push(value);}};
    class Image {
      constructor(){this.style={};this.dataset={};}
      set src(url){requests.push(url);}
      async decode(){}
    }
    const context=vm.createContext({Image,window:{addEventListener(){}},cosmosPanorama:panorama,mobileLayoutPreference:{matches:false}});
    const from=source.indexOf('  let cosmosRetainedPanorama ='),until=source.indexOf('  const makeCosmosRandom =',from);
    vm.runInContext(source.slice(from,until)+'globalThis.load=loadCosmosPanorama;',context);
    assert.equal(await context.load(),true);
    assert.deepEqual(requests,responsive?['/fast.jpg']:[]);
  }
});

test('repeated window resizes never reload the selected 6K source into the backup image',async()=>{
  const requests=[],frames=[];
  let resize,backup;
  const panorama={currentSrc:'/fast.jpg',complete:true,naturalWidth:2560,style:{},
    before(image){backup=image;},decode:async()=>{}};
  class Image {
    constructor(){this.style={};this.dataset={};this.complete=true;this.naturalWidth=2560;}
    replaceWith(image){backup=image;}
    set src(url){requests.push(url);}
    async decode(){}
  }
  const context=vm.createContext({Image,cosmosPanorama:panorama,mobileLayoutPreference:{matches:false},
    window:{addEventListener(type,fn){if(type==='resize')resize=fn;},requestAnimationFrame(fn){frames.push(fn);}}});
  vm.runInContext(source.slice(source.indexOf('  let cosmosRetainedPanorama ='),source.indexOf('  const makeCosmosRandom ='))+
    'globalThis.retain=retainCosmosDuringResize;',context);
  await context.retain();
  for(const src of ['/detail.webp','/full.jpg','/detail.webp']){
    panorama.currentSrc=src;
    resize();
    assert.equal(backup.style.visibility,'visible');
    while(frames.length) await frames.shift()();
    assert.equal(backup.style.visibility,'hidden');
    assert.equal(panorama.style.visibility,'');
    assert.deepEqual(requests,['/fast.jpg']);
  }
});
