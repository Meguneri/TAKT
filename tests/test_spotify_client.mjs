import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/link-previews.js',import.meta.url),'utf8');
const context=vm.createContext({});vm.runInContext(source.slice(source.indexOf('  const spotifyTrackId ='),source.indexOf('  const spotifyRequests ='))+'globalThis.track=spotifyTrackId;',context);
test('Spotify track cards accept canonical and localized share links but reject lookalikes and other entities',()=>{
  const id='0VjIjW4GlUZAMYd2vXMi3b';
  for(const path of [`/track/${id}`,`/intl-ru/track/${id}?si=tracking`])assert.equal(context.track(new URL('https://open.spotify.com'+path)),id);
  for(const url of ['http://open.spotify.com/track/'+id,'https://open.spotify.com.evil.test/track/'+id,'https://user@open.spotify.com/track/'+id,'https://open.spotify.com/album/'+id,'https://open.spotify.com/track/invalid'])assert.equal(context.track(new URL(url)),'');
});

test('moving the same preview card only changes intersection tracking when its final membership changes', async () => {
  let mutations, intersections;
  const connected = new Set(), observed = [], released = [];
  const card = {
    dataset: { spotifyTrack: '0VjIjW4GlUZAMYd2vXMi3b' },
    matches: () => true, querySelectorAll: () => [],
    querySelector: () => ({}),
  };
  const wrapper = { matches: () => false, querySelectorAll: () => [card] };
  const run = { window: { addEventListener() {} },
    MutationObserver: class { constructor(callback) { mutations = callback; } observe() {} },
    IntersectionObserver: class {
      constructor(callback) { intersections = callback; }
      observe(target) { observed.push(target); }
      unobserve(target) { released.push(target); }
    },
  };
  vm.runInNewContext(source, run);
  let requests = 0;
  run.window.TaktLinkPreviews({
    messageArea: { contains: element => connected.has(element) },
    requestJson: async () => { requests++; return { title: 'Track', artist: 'Artist' }; },
  });
  const changed = (addedNodes, removedNodes) => ({ addedNodes, removedNodes });
  connected.add(card);
  mutations([changed([wrapper], []), changed([card], [card])]);
  assert.deepEqual(observed, [card]);
  mutations([changed([card], [card])]);
  assert.deepEqual(observed, [card]);
  assert.deepEqual(released, []);
  connected.delete(card);
  mutations([changed([], [wrapper, card])]);
  assert.deepEqual(released, [card]);
  connected.add(card);
  mutations([changed([wrapper], [])]);
  assert.deepEqual(observed, [card, card]);
  intersections([{ target: card, isIntersecting: true }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(card.dataset.spotifyState, 'ready');
  assert.equal(requests, 1);
  assert.deepEqual(released, [card, card]);
});
