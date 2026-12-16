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

test('desktop keeps one independently moving layer for faint stars across resizes',()=>{
  const canvas={before(node){node.parentNode=this;layers.add(node);}};
  const layers=new Set();
  const context=vm.createContext({
    cosmosStarfield:canvas,cosmosWidth:2560,cosmosHeight:1440,cosmosPixelRatio:.65,
    cosmosStars:[],cosmosStaticLayer:null,cosmosSceneDirty:true,cosmosPointerX:0,cosmosPointerY:0,
    cosmosContext:{clearRect(){},setTransform(){},drawImage(){assert.fail('full sky copied onto animation frame');}},
    drawCosmosLuminaries(){},document:{createElement:()=>({
      style:{},getContext:()=>({setTransform(){}}),remove(){layers.delete(this);}
    })}
  });
  const part=(from,to)=>source.slice(source.indexOf('  const '+from+' ='),source.indexOf('  const '+to+' ='));
  vm.runInContext(part('cacheCosmosStars','drawCosmosHalo')+part('drawCosmosStarfield','resizeCosmosStarfield')+
    'globalThis.cache=cacheCosmosStars;globalThis.draw=drawCosmosStarfield;',context);
  context.cache();
  const first=context.cosmosStaticLayer;
  context.draw(0,{passiveX:0,passiveY:0,elapsed:0});
  const initial=first.style.transform;
  context.draw(100,{passiveX:.5,passiveY:.5,elapsed:.1});
  assert.notEqual(first.style.transform,initial);
  context.cache();
  assert.equal(layers.size,1);
  assert.ok(layers.has(context.cosmosStaticLayer));
  context.cosmosWidth=390;context.cache();
  assert.equal(layers.size,0);
});
