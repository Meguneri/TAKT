import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/call-controller.js', import.meta.url), 'utf8');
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
    sounds: [], playSound: kind => context.sounds.push(kind),
    tr: (ru) => ru, make: (_tag, _class, textContent) => ({ textContent }),
    window: { RTCPeerConnection: Peer, setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); } },
    navigator: { mediaDevices: { getUserMedia: async () => new Stream([track('audio', 'mic')]), enumerateDevices: async () => [] } },
    requestJson: async (url, options) => { requests.push({ url, options }); return options?.method === 'POST' ? { call: { id: 'created' } } : url.includes('/signals') ? { signals: [] } : { call: { status: 'ringing' } }; },
    waitForClientOperation: (promise) => promise,
  });
  vm.runInContext(source, context);
  context.api = context.window.TaktCallController({...context, state:context,
    requestJson:(...args)=>context.requestJson(...args), waitForClientOperation:(...args)=>context.waitForClientOperation(...args)});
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
test('Android opens the verified dialog without media or a second FCM alert', async () => {
  for (const [claim, mode, sounds] of [[true, 'all', ['call']], [false, 'all', []], [true, 'muted', []]]) {
    const h = harness(), claims = [];
    h.c.serverState.chats[0].notification_mode = mode;
    h.c.window.TaktFirebasePush = {claimCallSound(...args) { claims.push(args); return claim; }};
    h.c.navigator.mediaDevices.getUserMedia = () => assert.fail('media requested before explicit acceptance');
    const incoming = {id:'wake', chat_id:1, initiator_id:2, mode:'video', status:'ringing', created_at:new Date().toISOString()};
    h.api.showIncomingCall(incoming);
    h.api.showIncomingCall(incoming);
    await tick();
    assert.deepEqual(claims, [['1', 'wake']]);
    assert.deepEqual(h.c.sounds, sounds);
    assert.equal(h.c.callDialog.open, true);
    assert.equal(h.node('[data-action="accept-call"]').hidden, false);
    assert.equal(h.peers.length, 0);
    assert.deepEqual(h.requests.map(r => [r.url, r.options]), [['/api/calls/wake', undefined]]);
  }
});
test('expired, answered and cancelled snapshots never open or sound the incoming call', () => {
  const h = harness();
  h.c.window.TaktFirebasePush = {claimCallSound: () => assert.fail('stale alert')};
  for (const status of ['active','ended','declined']) h.api.showIncomingCall({id:status, status, initiator_id:2});
  h.api.showIncomingCall({id:'expired', status:'ringing', initiator_id:2, created_at:new Date(Date.now()-61000).toISOString()});
  assert.equal(h.c.callDialog.open, false);
  assert.equal(h.c.currentCall, null);
  assert.equal(h.requests.length, 0);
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

test('server ICE configuration is applied before the offer and ringing stops on timeout', async () => {
  const h = harness(), sent = [], proto = h.c.RTCPeerConnection.prototype;
  proto.setConfiguration = function(data) { this.applied = data.iceServers; };
  proto.createOffer = async function() {
    assert.equal(this.applied[0].urls[0], 'turn:relay.invalid:3478');
    return { type:'offer', sdp:'v=0' };
  };
  h.c.requestJson = async (url, options) => {
    if (url.endsWith('/ice')) return { ice_servers:[{ urls:['turn:relay.invalid:3478'] }] };
    if (url.endsWith('/calls')) return { call:{ id:'access', ice_routes:true, ring_timeout:60 } };
    if (options) sent.push(JSON.parse(options.body));
    return url.includes('/signals') ? { signals:[] } : {call:{status:'ringing'}};
  };
  await h.api.startOutgoingCall('video'); await tick();
  assert.equal(sent[0].type,'offer');
  h.timers.get(h.c.currentCall.ringTimer)(); await tick();
  assert.equal(h.c.currentCall,null);
  assert.equal(sent.at(-1).status,'ended');
  assert.equal(h.peers[0].closed,true);
  assert.equal(h.timers.size,0);
});
test('only the caller offers after interruptions and the same peer processes a second answer', async () => {
  const h = harness(), {call,peer} = ready(h);
  peer.remoteDescription = {type:'answer',sdp:'first'};
  peer.signalingState = 'stable';
  const requests = [];
  h.c.requestJson = async (url, init) => { requests.push([url,JSON.parse(init.body)]); return {}; };
  peer.createOffer = async opts => {
    assert.equal(opts.iceRestart,true); return {type:'offer',sdp:'second'};
  };
  await h.api.processSignal({payload:{type:'restart'}},call);
  await h.api.processSignal({payload:{type:'restart'}},call);
  assert.equal(requests.length,1);
  assert.equal(requests[0][0],'/api/calls/one/signals');
  assert.equal(requests[0][1].description.sdp,'second');
  await h.api.processSignal({payload:{type:'answer',description:{type:'answer',sdp:'reply-2'}}},call);
  assert.equal(peer.remoteDescription.sdp,'reply-2');
  assert.equal(call.restartDescription,null);
  assert.equal(h.peers.length,1);
});
test('an ICE restart uses the new offer without repeatedly accepting the same call', async () => {
  const h = harness(), {call,peer} = ready(h);
  call.initiator_id = 2;
  for (const id of ['first','second','second']) {
    await h.api.processSignal({payload:{type:'offer',description:{type:'offer',sdp:id}}},call);
  }
  assert.equal(peer.answers,2);
  assert.equal(peer.remoteSets,2);
  assert.equal(h.requests.filter(item=>item.options.method==='PATCH').length,1);
  assert.equal(h.requests.filter(item=>item.options.method==='POST').length,3);
});
test('answered on another device closes the pending dialog without sending a decline', async () => {
  const h = harness();
  h.c.requestJson = async (_,init) => { assert.equal(init,undefined); return {call:{status:'active'}}; };
  h.api.showIncomingCall({id:'elsewhere',initiator_id:2});
  await tick();
  assert.equal(h.c.currentCall,null);
  assert.equal(h.c.callDialog.open,false);
  assert.equal(h.timers.size,0);
});
