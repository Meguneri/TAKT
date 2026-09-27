import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('  const viewerVideoQualities ='), source.indexOf('  let viewerVideoPlayback ='));
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness(prepare = async url => url) {
  const video = { playbackRate: 1, currentTime: 0, duration: 90, paused: false, error: null,
    pause() { this.paused = true; }, removeAttribute() {}, load() { this.error = null; },
    play() { this.paused = false; return Promise.resolve(); } };
  const changes = [], errors = [], ready = [];
  const context = vm.createContext({ URL, location: { href: 'https://takt.test/' }, tr: ru => ru });
  vm.runInContext(`${code} globalThis.create = createViewerVideoPlayback;`, context);
  const player = context.create({ item: { originalUrl: '/api/attachments/7', url: '/api/attachments/7?playback=1' }, video,
    prepare, isCurrent: () => true, onReady: () => ready.push(true), onError: () => errors.push(true),
    onQuality: (_, selected, fallback) => changes.push([selected.id, fallback]) });
  return { player, video, changes, errors, ready };
}
test('original is untouched; manual quality switching preserves time, pause and speed', async () => {
  const {player,video,changes}=harness();
  await player.select('original');
  assert.equal(video.src, '/api/attachments/7');
  video.onloadeddata(); video.currentTime=32; video.paused=true; video.playbackRate=1.5;
  await player.select('hd'); video.onloadedmetadata();
  assert.equal(new URL(video.src).searchParams.get('playback'),'1');
  assert.equal(video.currentTime,32); assert.equal(video.paused,true); assert.equal(video.playbackRate,1.5);
  assert.deepEqual(changes,[['original',false],['hd',false]]);
});
test('decode failures downgrade once per source through HD and low on any device', async () => {
  const {player,video,changes,errors}=harness();
  await player.select('original');
  video.onloadeddata(); video.currentTime=15;
  const stale=video.onerror;
  video.error={code:3}; video.onerror(); stale(); await tick();
  assert.equal(new URL(video.src).searchParams.get('playback'),'1');
  video.onloadedmetadata(); assert.equal(video.currentTime,15);
  video.error={code:4}; video.onerror(); await tick();
  assert.equal(new URL(video.src).searchParams.get('playback'),'compat');
  video.error={code:3}; video.onerror(); await tick();
  assert.deepEqual(changes,[['original',false],['hd',true],['low',true]]);
  assert.equal(errors.length,1);
});
test('network failures and autoplay denial do not blame device or lower quality', async () => {
  const h=harness(); await h.player.select('original'); h.video.error={code:2}; h.video.onerror(); await tick();
  assert.equal(h.changes.length,1); assert.equal(h.errors.length,1);
  const blocked=harness(); blocked.video.play=()=>Promise.reject({name:'NotAllowedError'});
  await blocked.player.select('original'); await tick(); assert.equal(blocked.errors.length,0); assert.equal(blocked.changes.length,1);
  const transport=harness(async()=>{throw new Error('503');}); transport.video.error={code:3};
  await transport.player.select('original'); assert.equal(transport.changes.length,1); assert.equal(transport.errors.length,1);
});
test('late source completion and old play failure cannot replace a newer selection or reopen a closed player', async () => {
  const pending=[]; const h=harness(url=>new Promise(resolve=>pending.push({url,resolve})));
  const first=h.player.select('original'); const second=h.player.select('low');
  pending[1].resolve(pending[1].url); await second;
  pending[0].resolve(pending[0].url); await first;
  assert.equal(new URL(h.video.src).searchParams.get('playback'),'compat');
  const oldError=h.video.onerror; h.player.dispose(); h.video.error={code:3}; oldError(); await tick();
  assert.equal(h.errors.length,0); assert.equal(h.changes.length,2);
});
