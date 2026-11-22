import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/link-previews.js',import.meta.url),'utf8');
const context=vm.createContext({});vm.runInContext(source.slice(source.indexOf('  const spotifyTrackId ='),source.indexOf('  const spotifyRequests ='))+'globalThis.track=spotifyTrackId;',context);
test('Spotify track cards accept canonical and localized share links but reject lookalikes and other entities',()=>{
  const id='0VjIjW4GlUZAMYd2vXMi3b';
  for(const path of [`/track/${id}`,`/intl-ru/track/${id}?si=tracking`])assert.equal(context.track(new URL('https://open.spotify.com'+path)),id);
  for(const url of ['http://open.spotify.com/track/'+id,'https://open.spotify.com.evil.test/track/'+id,'https://user@open.spotify.com/track/'+id,'https://open.spotify.com/album/'+id,'https://open.spotify.com/track/invalid'])assert.equal(context.track(new URL(url)),'');
});
