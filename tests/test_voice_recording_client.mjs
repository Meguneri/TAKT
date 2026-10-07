import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Blob, File } from 'node:buffer';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  class Recorder {
    state = 'inactive'; mimeType = 'audio/webm'; handlers = new Map();
    addEventListener(name, callback) { this.handlers.set(name, callback); }
    start() { this.state = 'recording'; }
    stop() {
      this.handlers.get('dataavailable')?.({ data: new Blob(['voice from A']) });
      this.state = 'inactive'; this.handlers.get('stop')?.();
    }
  }
  const queued = [], timers = [], tracks = [{ stops: 0, stop() { this.stops++; } }];
  const context = vm.createContext({ Blob, File, MediaRecorder: Recorder,
    window: { MediaRecorder: Recorder, setTimeout: (callback, ms) => { timers.push({callback,ms}); return timers.length; }, clearTimeout() {} },
    navigator: { mediaDevices: { getUserMedia: async () => ({getTracks: () => tracks}) } },
    activeChatId: 7, serverState: {current_user: {id: 1}}, recorder: null, recordingStream: null,
    recordingParts: [], recordingTranscript: '', recordingTimer: 0, speechRecognition: null, currentLocale: 'ru',
    recordingOwnerEpoch: 0, recordingPermissionPending: false,
    tr: ru => ru, showToast() {},
    prepareAttachmentForUpload: async (file, kind, transcript) => ({file,fileName:file.name,kind,transcript}),
    enqueueOutboxItem: async item => queued.push(item),
  });
  vm.runInContext(`${section('  const uploadAttachment =', '  const uploadAttachmentAlbum =')}
    ${section('  const startRecording =', '  const updateInbox =')}
    globalThis.record = startRecording;`, context);
  return {context,queued,timers,tracks};
}
test('voice auto-stop and manual stop keep the chat selected before microphone permission', async () => {
  for (const manual of [false,true]) {
    const h = harness(); let permit;
    h.context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {permit = () => resolve({getTracks: () => h.tracks});});
    const start = h.context.record(); h.context.activeChatId = 8; permit(); await start;
    if (manual) await h.context.record(); else h.timers[0].callback();
    await tick();
    assert.equal(h.queued.length, 1); assert.equal(h.queued[0].chatId, 7); assert.equal(h.queued[0].userId, 1);
    assert.equal(await h.queued[0].file.text(), 'voice from A'); assert.equal(h.tracks[0].stops, 1);
  }
});
test('logout or account switch discards a recording and stops its microphone', async () => {
  for (const user of [null,2,1]) {
    const h = harness(); await h.context.record();
    h.context.recordingOwnerEpoch++;
    h.context.serverState = user ? {current_user:{id:user}} : null;
    h.timers[0].callback(); await tick();
    assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
  }
});
test('an account change during upload preparation cannot relabel the voice as the new user', async () => {
  const h = harness(); let prepare;
  h.context.prepareAttachmentForUpload = (file,kind) => new Promise(resolve => {prepare = () => resolve({file,fileName:file.name,kind});});
  await h.context.record(); h.timers[0].callback();
  h.context.serverState.current_user.id = 2; prepare(); await tick();
  assert.equal(h.queued.length, 0);
});
test('account change before microphone permission resolves releases the stream without recording', async () => {
  const h = harness(); let permit;
  h.context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {permit = () => resolve({getTracks: () => h.tracks});});
  const start = h.context.record(); h.context.recordingOwnerEpoch++; h.context.serverState.current_user.id = 2;
  permit(); await start;
  assert.equal(h.context.recorder, null); assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
});
test('recorder construction failure releases the microphone', async () => {
  const h = harness();
  h.context.MediaRecorder = class { constructor() { throw new Error('codec unavailable'); } };
  await h.context.record();
  assert.equal(h.tracks[0].stops,1);assert.equal(h.context.recordingStream,null);
  assert.equal(h.context.recordingPermissionPending,false);assert.equal(h.queued.length,0);
});
