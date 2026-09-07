import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/service-worker.js',import.meta.url),'utf8');
function setup(){
 const entries=new Map();
 const cache={keys:async()=>[...entries.keys()].map(url=>new Request(url)),delete:async key=>entries.delete(key.url),
 put:async(key,value)=>entries.set(key.url,value),match:async key=>entries.get(key.url)?.clone()};
 const context=vm.createContext({URL,Headers,Response,Request});
 vm.runInContext(source.slice(0,source.indexOf("self.addEventListener('install'"))+'globalThis.store=storeStaticAsset;',context);
 return {cache,entries,store:context.store};
}
test('static cache replaces old releases and limits stored entry count',async()=>{
 const {cache,entries,store}=setup();
 await store(cache,new Request('https://takt.test/static/app.js?v=1'),new Response('old'));
 await store(cache,new Request('https://takt.test/static/app.js?v=2'),new Response('new'));
 assert.equal(entries.has('https://takt.test/static/app.js?v=1'),false);
 await Promise.all(Array.from({length:55},(_,i)=>store(cache,new Request(`https://takt.test/static/${i}.js`),new Response('data'))));
 assert.equal(entries.size,48);
});
test('static cache has a byte ceiling and skips oversized assets',async()=>{
 const {cache,entries,store}=setup();
 for(let i=0;i<6;i++)await store(cache,new Request(`https://takt.test/static/${i}.jpg`),new Response(new Uint8Array(7*1024*1024)));
 assert.equal(entries.size,4);
 await store(cache,new Request('https://takt.test/static/huge.jpg'),new Response(new Uint8Array(9*1024*1024)));
 assert.equal(entries.has('https://takt.test/static/huge.jpg'),false);
 assert.ok([...entries.values()].reduce((sum,response)=>sum+Number(response.headers.get('x-takt-cache-bytes')),0)<=32*1024*1024);
});
