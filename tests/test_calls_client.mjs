import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('  const callIsCurrent ='), source.indexOf('  const poll = async'));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise((resolve) => setImmediate(resolve));
function track(kind, id) {
  return { kind, id, enabled: true, readyState: 'live', stops: 0, listeners: {},
    stop() { this.stops++; this.readyState = 'ended'; }, getSettings() { return { deviceId: id }; },
    addEventListener(name, fn) { this.listeners[name] = fn; } };
}
class Stream {
  constructor(tracks = []) { this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getVideoTracks() { return this.tracks.filter((item) => item.kind === 'video'); }
  addTrack(item) { this.tracks.push(item); }
  removeTrack(item) { this.tracks = this.tracks.filter((track) => track !== item); }
}
function harness() {
  const nodes = new Map(), requests = [], timers = new Map(), peers = [];
  let timerId = 0;
  const node = (key) => {
    if (!nodes.has(key)) nodes.set(key, { hidden: false, options: [], attrs: {}, textContent: '', value: '',
      setAttribute(key, value) { this.attrs[key] = value; }, replaceChildren() { this.options = []; }, append(item) { this.options.push(item); },
      classList: { add() {}, remove() {} }, querySelector() { return null; } });
    return nodes.get(key);
  };
  class Peer {
    constructor() { this.senders = []; this.events = {}; this.connectionState = 'new'; this.remoteSets = 0; this.answers = 0; peers.push(this); }
    addTrack(track) { this.senders.push({ track, async replaceTrack(next) { this.track = next; } }); }
    getSenders() { return this.senders; }
    addEventListener(name, fn) { this.events[name] = fn; }
    close() { this.closed = true; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async createAnswer() { this.answers++; return { type: 'answer', sdp: 'answer' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription(description) { this.remoteSets++; this.remoteDescription = description; }
    async addIceCandidate(candidate) { (this.candidates ||= []).push(candidate); }
  }
  const context = vm.createContext({
    DOMException, MediaStream: Stream, RTCPeerConnection: Peer, Set, Promise,
    currentCall: null, rtcPeer: null, callStream: null, signalTimer: 0, lastSignalId: 0, pendingIceCandidates: [], dismissedCallIds: new Set(),
    activeChatId: 1, currentView: 'chats', serverState: { current_user: { id: 1 }, chats: [{ id: 1, title: 'First' }, { id: 2, title: 'Second' }] },
    app: { querySelector: node }, headerName: { textContent: 'Chat' }, headerAvatar: node('avatar'), callAvatar: node('avatar'),
    callStatus: node('status'), callTitle: node('title'), localVideo: node('local'), remoteVideo: node('remote'),
    callDialog: { open: false, close() { this.open = false; } },
    openAppDialog(dialog) { dialog.open = true; }, setAvatar() {}, showToast() {}, loadState: async () => {},
    tr: (ru) => ru, make: (_tag, _class, textContent) => ({ textContent }),
    window: { RTCPeerConnection: Peer, setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); } },
    navigator: { mediaDevices: { getUserMedia: async () => new Stream([track('audio', 'mic')]), enumerateDevices: async () => [] } },
    requestJson: async (url, options) => { requests.push({ url, options }); return options?.method === 'POST' ? { call: { id: 'created' } } : url.includes('/signals') ? { signals: [] } : { call: { status: 'ringing' } }; },
    waitForClientOperation: (promise) => promise,
  });
  vm.runInContext(`${section}\nglobalThis.api = { acquireCallMedia, createRtcPeer, startOutgoingCall, showIncomingCall, acceptIncomingCall, endCurrentCall, cleanupCall, pollCallSignals, processSignal, toggleCallTrack, switchCallDevice, refreshCallDevices };`, context);
  return { c: context, api: context.api, node, requests, timers, peers };
}
function ready(h, mode = 'video') {
  const call = h.c.currentCall = { id: 'one', initiator_id: 1, mediaReady: true, mode };
  h.c.callStream = new Stream([track('audio', 'mic'), ...(mode === 'video' ? [track('video', 'front')] : [])]);
  const peer = h.c.rtcPeer = new h.c.RTCPeerConnection();
  h.c.callStream.getTracks().forEach((item) => peer.addTrack(item));
  return { call, peer, stream: h.c.callStream };
}

test('cancelling while permission is pending stops a late microphone without creating a call', async () => {
  const h = harness(), permission = deferred(), mic = track('audio', 'mic');
  h.c.navigator.mediaDevices.getUserMedia = () => permission.promise;
  const start = h.api.startOutgoingCall('audio');
  await h.api.endCurrentCall();
  permission.resolve(new Stream([mic])); await start;
  assert.equal(mic.stops, 1); assert.equal(h.peers.length, 0); assert.equal(h.requests.length, 0);
});
test('a permission timeout releases media that arrives later', async () => {
  const h = harness(), permission = deferred(), timeout = deferred(), mic = track('audio', 'mic');
  h.c.currentCall = {}; h.c.navigator.mediaDevices.getUserMedia = () => permission.promise;
  h.c.waitForClientOperation = (promise) => Promise.race([promise, timeout.promise]);
  const result = h.api.acquireCallMedia(h.c.currentCall, { audio: true });
  timeout.reject(new Error('timeout')); await assert.rejects(result, /timeout/);
  permission.resolve(new Stream([mic])); await tick(); assert.equal(mic.stops, 1);
});
test('double start produces one call and keeps its original chat during navigation', async () => {
  const h = harness(), permission = deferred();
  h.c.navigator.mediaDevices.getUserMedia = () => permission.promise;
  const first = h.api.startOutgoingCall('audio'); h.c.activeChatId = 2;
  await h.api.startOutgoingCall('audio'); permission.resolve(new Stream([track('audio', 'mic')])); await first;
  assert.equal(h.requests.filter((r) => r.url === '/api/chats/1/calls').length, 1);
  assert.equal(h.requests.some((r) => r.url === '/api/chats/2/calls'), false);
});
test('ending releases tracks immediately and a late end response cannot close a new call', async () => {
  const h = harness(), { peer, stream } = ready(h), response = deferred();
  h.c.requestJson = () => response.promise;
  const ending = h.api.endCurrentCall();
  assert.equal(peer.closed, true); assert.ok(stream.getTracks().every((item) => item.stops === 1));
  const newer = h.c.currentCall = { id: 'two' };
  response.resolve({}); await ending; assert.equal(h.c.currentCall, newer);
});
test('an old poll cannot terminate a newer call or advance its cursor', async () => {
  const h = harness(), { call } = ready(h), response = deferred();
  h.c.requestJson = () => response.promise;
  const polling = h.api.pollCallSignals(call); h.api.cleanupCall();
  const newer = h.c.currentCall = { id: 'two' }; h.c.lastSignalId = 73;
  response.resolve({ call: { status: 'ended' } }); await polling;
  assert.equal(h.c.currentCall, newer); assert.equal(h.c.lastSignalId, 73); assert.equal(h.timers.size, 0);
});
test('incoming calls poll terminal state before acceptance without consuming offers', async () => {
  const h = harness(); h.api.showIncomingCall({ id: 'incoming', initiator_id: 2 }); await tick();
  assert.equal(h.requests.some((r) => r.url.includes('/signals')), false);
  h.c.requestJson = async () => ({ call: { status: 'ended' } }); await h.api.pollCallSignals();
  assert.equal(h.c.currentCall, null);
  h.api.showIncomingCall({ id: 'incoming', initiator_id: 2 }); assert.equal(h.c.currentCall, null);
});
test('concurrent polls are serialized and failed answer delivery retries the same offer', async () => {
  const h = harness(), { call, peer } = ready(h), state = deferred();
  let stateReads = 0, answerSends = 0;
  h.c.requestJson = async (url, options) => {
    if (!options && !url.includes('/signals')) { stateReads++; return state.promise; }
    if (!options) return { signals: [{ id: 9, payload: { type: 'offer', description: { type: 'offer' } } }] };
    if (options.method === 'POST' && ++answerSends === 1) throw new Error('network');
    return {};
  };
  const first = h.api.pollCallSignals(call); await h.api.pollCallSignals(call);
  assert.equal(stateReads, 1); state.resolve({ call: { status: 'ringing' } }); await first;
  assert.equal(h.c.lastSignalId, 0);
  await h.api.pollCallSignals(call);
  assert.equal(h.c.lastSignalId, 9); assert.equal(peer.remoteSets, 1); assert.equal(peer.answers, 1); assert.equal(answerSends, 2);
});
test('mic and camera toggles preserve tracks and mute state across device replacement', async () => {
  const h = harness(), { peer, stream } = ready(h), mic = stream.getTracks()[0], camera = stream.getTracks()[1];
  h.api.toggleCallTrack('audio'); h.api.toggleCallTrack('video');
  assert.equal(mic.enabled, false); assert.equal(camera.enabled, false);
  assert.equal(h.node('[data-action="toggle-call-audio"]').attrs['aria-pressed'], 'true');
  const next = track('video', 'back'); h.c.navigator.mediaDevices.getUserMedia = async () => new Stream([next]);
  await h.api.switchCallDevice('video', 'back');
  assert.equal(peer.getSenders()[1].track, next); assert.equal(next.enabled, false); assert.equal(camera.stops, 1); assert.equal(mic.stops, 0);
  h.api.toggleCallTrack('video'); assert.equal(next.enabled, true);
});
test('rejected replacement retains the original device and stops the unused track', async () => {
  const h = harness(), { peer, stream } = ready(h), next = track('audio', 'new');
  peer.getSenders()[0].replaceTrack = async () => { throw new Error('unavailable'); };
  h.c.navigator.mediaDevices.getUserMedia = async () => new Stream([next]);
  await h.api.switchCallDevice('audio', 'new');
  assert.equal(stream.getTracks()[0].stops, 0); assert.equal(next.stops, 1); assert.ok(h.c.currentCall);
  assert.equal(h.node('[data-call-device-status]').hidden, false);
});
test('late device acquisition after hangup cannot replace media in the next call', async () => {
  const h = harness(), { peer } = ready(h), pending = deferred(), next = track('video', 'back');
  h.c.navigator.mediaDevices.getUserMedia = () => pending.promise;
  const switching = h.api.switchCallDevice('video', 'back'); h.api.cleanupCall(); const newer = ready(h).call;
  pending.resolve(new Stream([next])); await switching;
  assert.equal(next.stops, 1); assert.equal(h.c.currentCall, newer); assert.equal(peer.getSenders()[1].track.id, 'front');
});
test('late device enumeration cannot change controls belonging to a new call', async () => {
  const h = harness(), { call } = ready(h), pending = deferred();
  h.c.navigator.mediaDevices.enumerateDevices = () => pending.promise;
  const refresh = h.api.refreshCallDevices(call); h.api.cleanupCall(); ready(h);
  h.node('[data-call-device="audio"]').value = 'new-call-device';
  pending.resolve([{ kind: 'audioinput', deviceId: 'old', label: 'Old' }]); await refresh;
  assert.equal(h.node('[data-call-device="audio"]').value, 'new-call-device');
});

test('cancelled call creation ends only the returned old call and preserves its successor', async () => {
  const h = harness(), created = deferred(), ended = [];
  h.c.requestJson = async (url, options) => {
    if (url === '/api/chats/1/calls') return created.promise;
    ended.push({ url, options }); return {};
  };
  const starting = h.api.startOutgoingCall('audio'); await tick();
  await h.api.endCurrentCall(); const next = h.c.currentCall = { id: 'successor' };
  created.resolve({ call: { id: 'cancelled' } }); await starting;
  assert.equal(h.c.currentCall, next); assert.equal(h.peers[0].closed, true);
  assert.deepEqual(ended.map((item) => item.url), ['/api/calls/cancelled']);
});
test('a hung replaceTrack closes the call and releases both sources before a late completion', async () => {
  const h = harness(), { peer, stream } = ready(h), pending = deferred(), next = track('video', 'back');
  h.c.navigator.mediaDevices.getUserMedia = async () => new Stream([next]);
  peer.getSenders()[1].replaceTrack = () => pending.promise;
  h.c.waitForClientOperation = (promise, duration) => duration === 8000 ? Promise.reject(new Error('timeout')) : promise;
  await h.api.switchCallDevice('video', 'back');
  assert.equal(h.c.currentCall, null); assert.equal(peer.closed, true);
  assert.ok(stream.getTracks().every((item) => item.stops === 1)); assert.equal(next.stops, 1);
  pending.resolve(); await tick(); assert.equal(h.c.currentCall, null);
});
