import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const source = fs.readFileSync(new URL('../macos-native/Assets/call-engine.js', import.meta.url), 'utf8');
const signals = [], constraints = [], tracks = [];
let peer, pendingCapture;
const track = kind => { const value = {kind, enabled: true, stopped: false, stop() { this.stopped = true; }}; tracks.push(value); return value; };
const stream = () => { const list = [track('audio'), track('video')]; return {getTracks: () => list, getAudioTracks: () => list.filter(t => t.kind === 'audio'), getVideoTracks: () => list.filter(t => t.kind === 'video')}; };
class Peer {
  constructor() { peer = this; this.candidates = []; }
  addTrack() {} close() { this.closed = true; }
  async createOffer() { return {type: 'offer', sdp: 'fixture'}; }
  async createAnswer() { return {type: 'answer', sdp: 'fixture'}; }
  async setLocalDescription(value) { this.localDescription = {...value, toJSON: () => value}; }
  async setRemoteDescription(value) { this.remoteDescription = value; }
  async addIceCandidate(value) { assert.ok(this.remoteDescription); this.candidates.push(value); }
}
const elements = {local: {}, remote: {play: async () => {}}};
const context = vm.createContext({window: {webkit: {messageHandlers: {call: {postMessage: data => signals.push(data)}}}},
  document: {getElementById: id => elements[id]}, navigator: {mediaDevices: {getUserMedia: async value => { constraints.push(value); return pendingCapture ? await pendingCapture : stream(); }}},
  RTCPeerConnection: Peer, MediaStream: class { getTracks() { return []; } addTrack() {} }});
vm.runInContext(source, context);
const engine = context.window.takt;
assert.equal(constraints.length, 0, 'loading the engine does not access camera/microphone');
await engine.start(false); assert.equal(constraints[0].video, false, 'audio call never asks for video');
await engine.signal({type: 'candidate', candidate: {candidate: 'early-ice'}});
assert.equal(peer.candidates.length, 0, 'ICE waits for remote description');
await engine.signal({type: 'offer', description: {type: 'offer', sdp: 'remote-fixture'}});
assert.equal(peer.candidates.length, 1, 'queued ICE is applied after offer');
assert.equal(signals.at(-1).signal.type, 'answer', 'answer uses existing TAKT signaling shape');
engine.mute(true); assert.equal(tracks[0].enabled, false);
engine.camera(false); assert.equal(tracks[1].enabled, false);
engine.stop(); assert.ok(tracks.every(t => t.stopped)); assert.equal(elements.local.srcObject, null); assert.ok(peer.closed);
let resolve;
pendingCapture = new Promise(r => { resolve = r; });
const late = engine.start(true); engine.stop(); resolve(stream());
await assert.rejects(late, /отменён/); assert.ok(tracks.every(t => t.stopped), 'late permission result cannot leave a live capture');
console.log('PASS: 11 WebRTC engine lifecycle checks; no real devices or calls used');
