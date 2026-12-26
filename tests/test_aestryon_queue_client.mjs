import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/aestryon-theme.js',import.meta.url),'utf8');

function fixture({download,wait,slots=8,saveData=false}={}){
  const events={}, idle=new Map(), calls=[], controls=[{dataset:{action:'save-aestryon-original'}}];
  let id=0,decoded=0,peak=0,running=0;
  const listen=(name,cb)=>events[name]=cb;
  const window={addEventListener:listen,requestIdleCallback:cb=>{idle.set(++id,cb);return id;},cancelIdleCallback:key=>idle.delete(key)};
  const document={hidden:false,addEventListener:listen,createElement:tag=>tag==='canvas'?{getContext:()=>({drawImage(){},getImageData:()=>({data:new Uint8Array(4096)})})}:{append(){}}};
  const mobile={matches:false,addEventListener:listen};
  const root={dataset:{},style:{setProperty(){},removeProperty(){}}};
  const context=vm.createContext({window,document,URL,Blob,Uint8Array,AbortController,atob,navigator:{connection:{saveData}},
    setTimeout:()=>0,clearTimeout(){},Image:class{async decode(){decoded++;this.naturalWidth=mobile.matches?1080:2560;this.naturalHeight=1440;}},
    fetch:async(url,options)=>{
      const params=new URL(url,'https://takt.test').searchParams;
      const slot=Number(params.get('slot')||0);
      calls.push([slot,params.get('layout'),options.priority]);
      peak=Math.max(peak,++running);await wait?.(slot,options.signal);running--;
      return {ok:true,json:async()=>({slot,slots,image:'YQ==',type:'image/webp',original:'https://safebooru.org/'+slot+'.png',
        download:download??'/api/appearance/aestryon/original/a.b.'+slot,source_page:'https://safebooru.org/index.php?page=post&s=view&id='+slot})};
    }});
  vm.runInContext(source,context);
  const theme=window.TaktAestryonTheme.create({root,layer:{append(){}},controls,mobile});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const drain=async()=>{
    await flush();
    for(let i=0;idle.size && i<14;i++){
      const [key,fn]=idle.entries().next().value;idle.delete(key);fn();await flush();
    }
    assert.equal(idle.size,0);
  };
  return {controls,theme,document,mobile,calls,events,flush,drain,decoded:()=>decoded,peak:()=>peak};
}

test('Aestryon warms five successive slots serially and decodes only the selected wallpaper',async()=>{
  const f=fixture(); f.theme.setActive(true);await f.flush();
  assert.equal(f.calls.length,1);
  await f.drain();
  assert.deepEqual(f.calls.map(x=>x[0]),[0,1,2,3,4,5]);
  assert.ok(f.calls.slice(1).every(x=>x[2]==='low'));
  assert.equal(f.peak(),1);
  assert.equal(f.decoded(),1);
  await f.theme.step(1);
  assert.equal(f.calls.length,6);
  assert.match(f.theme.source(),/id=1$/);
  assert.match(f.theme.original().url,/a\.b\.1$/);
  assert.match(f.theme.original().download,/\.png$/);
  assert.equal(f.theme.original().kind,'image');
  await f.drain();assert.deepEqual(f.calls.map(x=>x[0]),[0,1,2,3,4,5,6]);
  await f.theme.step(-1); await f.drain();
  assert.equal(f.calls.length,7);
  f.theme.setActive(false);
  assert.equal(f.theme.original(),null);
});

test('hidden and disabled themes stop work and portrait never reuses landscape',async()=>{
  const f=fixture();f.theme.setActive(true);await f.flush();
  f.document.hidden=true;f.events.visibilitychange();await f.drain();
  assert.equal(f.calls.length,1);
  f.document.hidden=false;f.events.visibilitychange();await f.drain();
  assert.equal(f.calls.length,6);
  f.mobile.matches=true;f.events.change();await f.flush();
  assert.deepEqual(f.calls.at(-1).slice(0,2),[0,'mobile']);
  f.theme.setActive(false);await f.drain();assert.equal(f.calls.length,7);
});

test('a tap on a pending slot shares its request and switching theme cancels background work',async()=>{
  let release,signal;
  const f=fixture({wait:(slot,s)=>{
    if(slot===1)return new Promise(resolve=>{release=resolve;});
    if(slot===2)return new Promise(resolve=>{signal=s;s.addEventListener('abort',resolve);});
  }});
  f.theme.setActive(true);await f.drain();
  assert.deepEqual(f.calls.map(x=>x[0]),[0,1]);
  const next=f.theme.step(1);
  release();await next;
  assert.equal(f.calls.length,2);
  assert.match(f.theme.source(),/id=1$/);
  await f.drain();f.theme.setActive(false);
  assert.equal(signal.aborted,true);
  await f.drain();
  assert.equal(f.theme.original(),null);
  assert.equal(f.calls.length,3);
});

test('short collections and data saver do not cause redundant transfers',async()=>{
  for(const [options,expected] of [[{slots:1},1],[{slots:3},3],[{saveData:true},1]]){
    const f=fixture(options);f.theme.setActive(true);await f.drain();
    assert.equal(f.calls.length,expected);
    f.theme.setActive(false);
  }
});

test('wrapping a short collection reuses its first image without asking the server again',async()=>{
  const f=fixture({slots:3});f.theme.setActive(true);await f.drain();
  for (let i=0;i<3;i++) {await f.theme.step(1);await f.drain();}
  assert.match(f.theme.source(),/id=0$/);
  await f.theme.step(-1);
  assert.match(f.theme.source(),/id=2$/);
  assert.equal(f.calls.length,3);
  f.theme.setActive(false);
});

test('original action handles native resource URLs without caching or sharing the resource token',async()=>{
  const path='/api/appearance/aestryon/original/.abc.def-ghi_T';
  for(const host of ['https://takt-api.localhost','http://takt-api.localhost','takt-api://localhost','https://invalid.example']){
    const f=fixture({download:host+path+'?__takt_native_token=test'});
    f.theme.setActive(true);await f.flush();
    const valid=!host.includes('invalid');
    assert.equal(f.controls[0].hidden,!valid);
    assert.equal(f.theme.original()?.url,valid?path:undefined);
  }
});
