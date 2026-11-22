import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Blob, File } from 'node:buffer';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/voice-recording.js', import.meta.url), 'utf8');
const uploadSource = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const uploadSection = (a, b) => uploadSource.slice(uploadSource.indexOf(a), uploadSource.indexOf(b, uploadSource.indexOf(a)));
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  let lastRecorder = null, clock;
  class Recorder {
    constructor() { lastRecorder = this; }
    state = 'inactive'; mimeType = 'audio/webm'; handlers = new Map();
    addEventListener(name, callback) { this.handlers.set(name, callback); }
    start() { this.state = 'recording'; }
    stop() {
      this.handlers.get('dataavailable')?.({ data: new Blob(['voice from A']) });
      this.state = 'inactive'; this.handlers.get('stop')?.();
    }
  }
  const queued = [], timers = [], tracks = [{ stops: 0, stop() { this.stops++; } }];
  const nodes = new Map();
  const node = key => {
    if (!nodes.has(key)) nodes.set(key, {hidden:true, disabled:false, textContent:'', dataset:{},
      src:'', pause() {}, load() {}, removeAttribute(name) { delete this[name]; }, setAttribute() {},
      querySelector: node, addEventListener() {}, focus() {}});
    return nodes.get(key);
  };
  const context = vm.createContext({ Blob, File, MediaRecorder: Recorder,
    URL: {createObjectURL: () => 'blob:voice', revokeObjectURL() {}},
    app: {querySelector: node}, document: {activeElement:null},
    window: { MediaRecorder: Recorder, setTimeout: (callback, ms) => { timers.push({callback,ms}); return timers.length; }, clearTimeout() {},
      setInterval: callback => { clock = callback; return 42; }, clearInterval() {}, addEventListener() {} },
    navigator: { mediaDevices: { getUserMedia: async () => ({getTracks: () => tracks}) } },
    activeChatId: 7, serverState: {current_user: {id: 1}, chats:[{id:7,title:'Original chat'}]},
    currentLocale: 'ru',
    recordingOwnerEpoch: 0,
    tr: ru => ru, showToast() {},
    prepareAttachmentForUpload: async (file, kind, transcript) => ({file,fileName:file.name,kind,transcript}),
    enqueueOutboxItem: async item => queued.push(item),
  });
  vm.runInContext(uploadSection('  const uploadAttachment =', '  const uploadAttachmentAlbum =')
    + source + `const getChatId = () => activeChatId; const getUserId = () => serverState?.current_user?.id;
    const getRecordingEpoch = () => recordingOwnerEpoch;
    const voice = window.TaktVoiceRecording({ ...globalThis, uploadAttachment, getChatId, getEpoch: getRecordingEpoch,
      getState: () => serverState, getLocale: () => currentLocale });
      globalThis.record = voice.startRecording; globalThis.cancel = voice.cancelVoiceRecording;
      globalThis.review = voice.stopVoiceRecording; globalThis.send = voice.sendVoiceRecording;`, context);
  const status = () => { const panel = node('[data-voice-recording]'); return panel.hidden ? null : panel.dataset.state; };
  return {context,queued,timers,tracks,nodes,status,recorder: () => lastRecorder, clock: () => clock()};
}

test('voice fast-send keeps the chat selected before microphone permission', async () => {
  const h = harness(); let permit;
  h.context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {permit = () => resolve({getTracks: () => h.tracks});});
  const start = h.context.record(); h.context.activeChatId = 8; permit(); await start;
  await h.context.record(); await tick();
  assert.equal(h.queued.length, 1); assert.equal(h.queued[0].chatId, 7); assert.equal(h.queued[0].userId, 1);
  assert.equal(await h.queued[0].file.text(), 'voice from A'); assert.equal(h.tracks[0].stops, 1);
});

test('recording remains visibly controllable and stopping opens review', async () => {
  const h = harness(); await h.context.record();
  assert.equal(h.nodes.get('[data-voice-recording]')?.hidden, false);
  assert.equal(h.nodes.get('[data-voice-recording]')?.dataset.state, 'recording');
  h.context.review(); await tick();
  assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
  assert.equal(h.status(), 'review');
  assert.equal(h.nodes.get('[data-voice-preview]')?.src, 'blob:voice');
  await h.context.send();
  assert.equal(h.queued.length, 1); assert.equal(h.status(), null);
});

test('120 second limit stops microphone and keeps a review without auto-sending', async () => {
  const h = harness(); await h.context.record();
  h.timers.find(timer => timer.ms === 120000).callback(); await tick();
  assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
  assert.equal(h.status(), 'review');
});

test('recording timer updates the clock without querying the other controls', async () => {
  const h = harness();
  await h.context.record();
  const panel = h.nodes.get('[data-voice-recording]');
  let queries = 0;
  const lookup = panel.querySelector;
  panel.querySelector = selector => { queries++; return lookup(selector); };
  h.clock();
  assert.equal(queries, 0);
  h.context.currentLocale = 'en';
  h.clock();
  assert.ok(queries > 0, 'A locale switch still refreshes the recording controls');
});

test('cancel stops recording and discards review without queueing a message', async () => {
  for (const reviewFirst of [false,true]) {
    const h = harness(); await h.context.record();
    if (reviewFirst) h.context.review();
    h.context.cancel(); await tick();
    assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
    assert.equal(h.status(), null);
    assert.equal(h.nodes.get('[data-voice-recording]')?.hidden, true);
  }
});

test('cancel while microphone permission is pending closes a late granted stream', async () => {
  const h = harness(); let permit;
  h.context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {permit = () => resolve({getTracks: () => h.tracks});});
  const pending = h.context.record(); h.context.cancel(); permit(); await pending;
  assert.equal(h.recorder(), null); assert.equal(h.tracks[0].stops, 1);
  assert.equal(h.queued.length, 0); assert.equal(h.status(), null);
});

test('logout or account switch discards a recording and stops its microphone', async () => {
  for (const user of [null,2,1]) {
    const h = harness(); await h.context.record();
    h.context.recordingOwnerEpoch++;
    h.context.serverState = user ? {current_user:{id:user}} : null;
    h.timers.find(timer => timer.ms === 120000).callback(); await tick();
    assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
  }
});

test('an account change during upload preparation cannot relabel the voice as the new user', async () => {
  const h = harness(); let prepare;
  h.context.prepareAttachmentForUpload = (file,kind) => new Promise(resolve => {prepare = () => resolve({file,fileName:file.name,kind});});
  await h.context.record(); void h.context.record();
  h.context.serverState.current_user.id = 2; prepare(); await tick();
  assert.equal(h.queued.length, 0);
});

test('account change before microphone permission resolves releases the stream without recording', async () => {
  const h = harness(); let permit;
  h.context.navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {permit = () => resolve({getTracks: () => h.tracks});});
  const start = h.context.record(); h.context.recordingOwnerEpoch++; h.context.serverState.current_user.id = 2;
  permit(); await start;
  assert.equal(h.status(), null);
  assert.equal(h.recorder(), null); assert.equal(h.queued.length, 0); assert.equal(h.tracks[0].stops, 1);
});

test('recorder construction failure releases the microphone', async () => {
  const h = harness();
  h.context.MediaRecorder = class { constructor() { throw new Error('codec unavailable'); } };
  await h.context.record();
  assert.equal(h.tracks[0].stops,1);assert.equal(h.status(),null);
  assert.equal(h.queued.length,0);
});

test('repeated send while saving queues one recording and a failed save keeps review retryable', async () => {
  const h = harness(); await h.context.record(); h.context.review();
  let complete;
  h.context.prepareAttachmentForUpload = file => new Promise(resolve => { complete = () => resolve({file}); });
  const sending = h.context.send();
  await h.context.send(); complete(); await sending;
  assert.equal(h.queued.length,1);
  const failed = harness(); await failed.context.record(); failed.context.review();
  failed.context.enqueueOutboxItem = async () => { throw new Error('Storage is unavailable'); };
  await failed.context.send();
  assert.equal(failed.status(),'review');
  failed.context.enqueueOutboxItem = async item => failed.queued.push(item);
  await failed.context.send();
  assert.equal(failed.queued.length,1);
});

test('cancellation during preparation cannot enqueue the discarded recording', async () => {
  const h = harness(); await h.context.record(); h.context.review();
  let complete;
  h.context.prepareAttachmentForUpload = file => new Promise(resolve => { complete = () => resolve({file}); });
  const pending=h.context.send(); h.context.cancel(); complete(); await pending;
  assert.equal(h.queued.length,0); assert.equal(h.status(),null);
});

test('recorder errors release the microphone without sending partial data', async () => {
  const h = harness(); await h.context.record();
  h.recorder().handlers.get('error')(); await tick();
  assert.equal(h.queued.length,0); assert.equal(h.tracks[0].stops,1);
  assert.equal(h.status(),null);
});
