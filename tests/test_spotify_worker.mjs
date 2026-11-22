import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../worker/index.mjs',import.meta.url),'utf8');
const block=source.slice(source.indexOf('async function spotifyLinkPreview('),source.indexOf('async function unreadCountForUser('));
const id='0VjIjW4GlUZAMYd2vXMi3b';
function harness(fetch){const c=vm.createContext({fetch,Response,URL,AbortSignal,Uint8Array,TextDecoder,json:(data,status=200,headers={})=>Response.json(data,{status,headers})});vm.runInContext(block+'globalThis.preview=spotifyLinkPreview;',c);return c.preview;}
test('Worker Spotify card decodes metadata, keeps cover same origin and refuses redirects',async()=>{
  const requests=[];const preview=harness(async(url,options)=>{requests.push(url);assert.equal(options.redirect,'error');return new Response('<meta property="og:title" content="Song &amp; title"><meta property="og:description" content="Artist · Album"><meta property="og:image" content="https://i.scdn.co/image/'+'a'.repeat(40)+'">',{headers:{'content-type':'text/html'}});});
  assert.deepEqual(await(await preview(id)).json(),{title:'Song & title',artist:'Artist',cover_url:`/api/link-preview/spotify/track/${id}/cover`});
  assert.deepEqual(requests,[`https://open.spotify.com/track/${id}`]);
  assert.equal((await preview('invalid')).status,404);
});
test('Worker rejects arbitrary covers and bounds responses before parsing',async()=>{
  const requests=[];const p=harness(async url=>{requests.push(url);return new Response('<meta property="og:title" content="Song"><meta property="og:image" content="https://private.invalid/image/'+'a'.repeat(40)+'">',{headers:{'content-type':'text/html'}});});
  assert.equal((await p(id,true)).status,404);assert.equal(requests.length,1);
  const oversized=harness(async()=>new Response('x'.repeat(512*1024+1),{headers:{'content-type':'text/html'}}));assert.equal((await oversized(id)).status,502);
  const offline=harness(async()=>{throw Error('offline');});assert.equal((await offline(id)).status,502);
});
