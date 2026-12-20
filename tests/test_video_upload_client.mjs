import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {imageSources} from './helpers/image-context.mjs';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('  const readUploadMediaDimensions ='), source.indexOf('  const prepareAttachmentForUpload ='));
function harness(duration = 8, pixels = [64]) {
  const listeners = new Map(), captures = [], revoked = [];
  let deadline, releases = 0;
  const video = { duration, currentTime: 0, videoWidth: 1920, videoHeight: 1080,
    addEventListener: (name, fn) => listeners.set(name, fn), pause() {}, removeAttribute() {}, load() { releases++; } };
  const canvas = {getContext:()=>({drawImage(){},getImageData(){
    const data = new Uint8ClampedArray(16*16*4);
    for(let i=0;i<data.length;i+=4)data.fill(pixels[(i/4)%pixels.length],i,i+3);
    return { data };
  }})};
  const context = vm.createContext({ Number, document: { createElement: tag => tag==='canvas'?canvas:video },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: url => revoked.push(url) },
    window: { setTimeout: fn => { deadline = fn; return 1; }, clearTimeout() {} },
    encodeUploadPreviews: async (frame, width, height) => { captures.push({ time: frame.currentTime, width, height }); return { display: 'poster-data' }; },
  });
  vm.runInContext(`${imageSources}
${code}; globalThis.read = readUploadMediaDimensions;`, context);
  return { video, captures, revoked, releases: () => releases, emit: name => listeners.get(name)?.(),
    expire: () => deadline(), read: () => context.read({ type: 'video/mp4' }) };
}

test('video upload poster captures after a bounded seek, preserving original dimensions and releasing media', async () => {
  const h = harness(); const pending = h.read();
  h.emit('loadeddata');
  assert.equal(h.video.currentTime, .5); assert.equal(h.captures.length, 0);
  await h.emit('seeked');
  const result = await pending;
  assert.equal(result.display, 'poster-data');
  assert.deepEqual(h.captures, [{ time: .5, width: 1920, height: 1080 }]);
  assert.equal(h.releases(), 1); assert.deepEqual(h.revoked, ['blob:test']);
});

test('very short clips seek inside their duration and a failed seek never blocks the upload', async () => {
  const short = harness(.08); const shortResult = short.read();
  short.emit('loadeddata'); assert.equal(short.video.currentTime, .02);
  await short.emit('seeked'); await shortResult;
  const failed = harness(); const failedResult = failed.read();
  failed.emit('loadeddata'); failed.expire();
  const dimensions = await failedResult;
  assert.equal(dimensions.width, 1920); assert.equal(dimensions.display, undefined);
  await failed.emit('seeked'); assert.equal(failed.captures.length, 0);
  assert.equal(failed.releases(), 1);
});

test('an almost black intro gets one later poster, but a dark scene with detail is preserved',async()=>{
  const black=harness(8,[1,2,3]);
  const result=black.read();
  black.emit('loadeddata');
  await black.emit('seeked');
  assert.ok(black.video.currentTime>.5 && black.video.currentTime<8);
  assert.equal(black.captures.length,0);
  await black.emit('seeked');
  assert.equal((await result).display,'poster-data');
  assert.equal(black.captures.length,1);
  const detail=harness(8,[0,0,0,36]);
  const normal=detail.read();
  detail.emit('loadeddata');await detail.emit('seeked');await normal;
  assert.equal(detail.captures[0].time,.5);
});
