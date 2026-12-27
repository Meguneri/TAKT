// A disposable Takt server and two Chrome profiles. No production domain,
// physical device, microphone or camera. For --relay run check-turn.py.
import {strict as assert} from 'node:assert';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readFileSync, mkdtempSync, mkdirSync, openSync, closeSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {chromium} from 'playwright-core';

const relay = process.argv.includes('--relay');
const localRelay = process.env.TAKT_FIXTURE_TURN || '';
assert(!relay || /^turn:127\.0\.0\.1:\d{4,5}\?transport=(udp|tcp)$/.test(localRelay));
const ephemeral = relay ? readFileSync(0,'utf8').trim() : '';
assert(!relay || /^[a-f0-9]{64}$/.test(ephemeral));
const local = createServer();
local.listen(0,'127.0.0.1'); await once(local,'listening');
const port = String(local.address().port); local.close(); await once(local,'close');
const base = 'http://127.0.0.1:' + port;
const workspace = resolve('.test-tmp'); mkdirSync(workspace,{recursive:true});
const dir = mkdtempSync(join(workspace,'takt-rtc-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TAKT_|GOOGLE_|OPENAI_)/.test(key)));
Object.assign(env,{TAKT_AUDIT_FIXTURE:dir,TAKT_DATABASE:join(dir,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:join(dir,'uploads'),
  TAKT_BACKUP_FOLDER:join(dir,'backup'),TAKT_HOST:'127.0.0.1',PORT:port,TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',
  TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_BREACH_CHECK:'0',
  TAKT_STUN_URLS:'', TAKT_TURN_URLS:relay ? localRelay : '',TAKT_TURN_SECRET:ephemeral,TAKT_SECRET_KEY:randomBytes(32).toString('hex')});
const log = openSync(join(dir,'server.log'),'wx',0o600);
const server = spawn(process.env.TAKT_AUDIT_PYTHON || (process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
    ['-I','scripts/run-audit-server.py'],{env,stdio:['pipe',log,log]});
closeSync(log);
const template = readFileSync('templates/messenger.html','utf8').match(/<dialog class="call-dialog"[^]*?<\/dialog>/)?.[0];
assert(template);
let browser;
const seen = [], issues = [];
const responders = new Set();
let releaseAnswers;
const bothReady = new Promise(resolve=>{ releaseAnswers = resolve; });
async function client(first) {
  const context = await browser.newContext({permissions:['camera','microphone']});
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/__rtc') return route.fulfill({body:'<!doctype html><meta charset="utf-8">'+template,contentType:'text/html'});
    return route.continue();
  });
  const page = await context.newPage();
  if (relay && !first) {
    await page.exposeFunction('readyToAnswer', () => {
      responders.add(page);
      if (responders.size === 2) releaseAnswers();
      return bothReady;
    });
  }
  page.on('pageerror', error => issues.push(error.message.slice(0,160)));
  await page.goto(base+'/__rtc');
  await page.addScriptTag({path:'static/js/call-controller.js'});
  await page.evaluate(async ({first,relay}) => {
    const $ = selector => document.querySelector(selector);
    const Peer = window.RTCPeerConnection;
    window.diagnostics={gathered:0,errors:[]};
    // Prevent even a transient use of public STUN, require a nominated
    // relay pair when running the optional local TURN test.
    window.RTCPeerConnection = class extends Peer {
      constructor(config) {
        super({...config, iceServers:[], iceTransportPolicy:relay ? 'relay' : 'all'});
        this.addEventListener('icecandidate',event=>{ if(event.candidate) diagnostics.gathered++; });
        this.addEventListener('icecandidateerror',event=>diagnostics.errors.push(event.errorCode));
      }
    };
    const data = await fetch(first ? '/api/auth/demo' : '/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(first ? {} : {username:'anton',password:'demo12345'})}).then(r=>r.json());
    if (!data.csrf_token) throw Error('missing fixture login');
    window.requestJson = async (path, init={}) => {
      const firstAnswer = relay && !first && !window.answerTracks && path.endsWith('/signals')
        && init.method === 'POST' && JSON.parse(init.body).type === 'answer';
      if (firstAnswer) {
        // Hold only the first SDP answer. Both sessions must actually have
        // their own live capture and WebRTC peer before racing the server.
        window.answerTracks = state.callStream.getTracks();
        window.answerPeer = state.rtcPeer;
        if (['audio','video'].some(kind=>!answerTracks.some(track=>track.kind===kind && track.readyState==='live'))) {
          throw Error('Missing local media at answer');
        }
        await window.readyToAnswer();
      }
      const response = await fetch(path,{...init, headers:{'Content-Type':'application/json','X-CSRF-Token':data.csrf_token}});
      if (firstAnswer) window.answerStatus = response.status;
      if (!response.ok) throw Object.assign(new Error('request failed '+response.status),{status:response.status});
      return response.json();
    };
    const state = window.state = {activeChatId:1, serverState:await requestJson('/api/state'), currentView:'chats',
      currentCall:null,rtcPeer:null,callStream:null,signalTimer:0,lastSignalId:0,pendingIceCandidates:[]};
    window.toasts = [];
    window.api = window.TaktCallController({state,app:document,headerName:$('[data-call-title]'),headerAvatar:$('[data-call-avatar]'),
      callAvatar:$('[data-call-avatar]'),callStatus:$('[data-call-status]'),callTitle:$('[data-call-title]'),
      localVideo:$('[data-local-video]'),remoteVideo:$('[data-remote-video]'),callDialog:$('[data-call-dialog]'),
      dismissedCallIds:new Set(),openAppDialog:d=>d.showModal(),setAvatar:()=>{}, showToast:text=>toasts.push(text),
      loadState:async()=>{},tr:ru=>ru,make:(tag,cl,text)=>Object.assign(document.createElement(tag),{textContent:text}),
      requestJson,waitForClientOperation:(promise,limit)=>Promise.race([promise,new Promise((_,fail)=>setTimeout(()=>fail(Error('timeout')),limit))])});
    window.stats = async () => {
      const pc = state.rtcPeer;
      if (!pc) return null;
      const report = await pc.getStats();
      const records = [...report.values()];
      const selected = report.get(records.find(r=>r.type==='transport')?.selectedCandidatePairId);
      const local = report.get(selected?.localCandidateId);
      const bytes = kind => records.filter(r=>r.type==='inbound-rtp' && r.kind===kind).reduce((n,r)=>n+r.bytesReceived,0);
      return {kind:local?.candidateType,transport:local?.relayProtocol, audio:bytes('audio'),video:bytes('video'),
        width:$('[data-remote-video]').videoWidth, connection:pc.connectionState};
    };
  }, {first,relay});
  seen.push(page);
  return page;
}
try {
  for (let i=0;i<160;i++) {
    if (server.exitCode != null) throw Error('Server stopped before startup');
    try { if ((await fetch(base+'/api/version')).ok) break; } catch {}
    await pause(100);
  }
  browser = await chromium.launch({executablePath:process.env.TAKT_BROWSER || '/usr/bin/chromium',headless:true,
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling']});
  const a = await client(true), recipients = [await client(false)];
  if (relay) recipients.push(await client(false));
  await a.evaluate(()=>api.startOutgoingCall('video'));
  const initialId = await a.evaluate(()=>state.currentCall.id);
  await Promise.all(recipients.map(page=>page.evaluate(async()=>{
    const call = (await requestJson('/api/state')).incoming_call;
    if (!call) throw Error('No incoming call');
    api.showIncomingCall(call);
  })));
  await Promise.all(recipients.map(page=>page.evaluate(()=>api.acceptIncomingCall())));
  let b = recipients[0], other;
  if (relay) {
    await Promise.all(recipients.map(page=>page.waitForFunction(()=>window.answerStatus,null,{timeout:18000})));
    const statuses = await Promise.all(recipients.map(page=>page.evaluate(()=>window.answerStatus)));
    assert.deepEqual([...statuses].sort(),[201,410]);
    b = recipients[statuses.indexOf(201)];
    other = recipients[statuses.indexOf(410)];
    await other.waitForFunction(()=>!state.currentCall && !state.callStream && !state.rtcPeer
      && answerPeer.connectionState==='closed' && answerTracks.every(track=>track.readyState==='ended'),null,{timeout:8500});
  }
  const waitConnected = async page => {
    let result;
    const until = Date.now() + 22000;
    while (Date.now() < until) {
      result = await page.evaluate(()=>stats());
      if (result?.connection==='connected' && result.width && result.audio>0 && result.video>0) break;
      await pause(250);
    }
    assert(result?.connection==='connected' && result.width && result.audio>0 && result.video>0,'No two-way video');
    if (relay) {
      assert.equal(result.kind,'relay');
      assert.equal(result.transport,localRelay.split('=').at(-1));
    }
    return result;
  };
  const pair = [a,b];
  const before = await Promise.all(pair.map(waitConnected));
  if (other) {
    const conflict = await other.evaluate(async id=>{
      try { await requestJson('/api/calls/'+id,{method:'PATCH',body:JSON.stringify({status:'ended'})}); }
      catch (error) { return error.status; }
    },initialId);
    assert.equal(conflict,409);
    assert.equal(await b.evaluate(async id=>(await requestJson('/api/calls/'+id)).call.status,initialId),'active');
  }
  const ufrag = await a.evaluate(()=>state.rtcPeer.localDescription.sdp.match(/a=ice-ufrag:([^\r]+)/)[1]);
  await b.evaluate(async()=> {
    api.toggleCallTrack('audio');
    await requestJson('/api/calls/'+state.currentCall.id+'/signals',{method:'POST',body:JSON.stringify({type:'restart'})});
  });
  await a.evaluate(()=>api.pollCallSignals());
  await a.waitForFunction(previous=>state.rtcPeer.localDescription.sdp.match(/a=ice-ufrag:([^\r]+)/)[1]!==previous,
    ufrag,{timeout:11000});
  await b.evaluate(()=>api.pollCallSignals());
  await a.waitForFunction(()=>state.rtcPeer.signalingState==='stable' && state.rtcPeer.connectionState==='connected',null,{timeout:14000});
  await b.evaluate(()=>{ if (state.callStream.getAudioTracks()[0].enabled) throw Error('Mute lost'); api.toggleCallTrack('audio'); });
  await pause(750);
  const after = await Promise.all(pair.map(waitConnected));
  assert.equal(await a.evaluate(()=>state.currentCall.id),initialId);
  for (const i of [0,1]) {
    assert(after[i].video>before[i].video && after[i].audio>before[i].audio);
  }
  await a.evaluate(()=>api.endCurrentCall());
  await b.evaluate(()=>api.pollCallSignals());
  for (const page of seen) {
    await page.waitForFunction(()=>!state.currentCall && !state.callStream && !state.rtcPeer,null,{timeout:9500});
  }
  assert.deepEqual(issues,[]);
  console.log('Takt RTC verified',JSON.stringify({relay,before,after,oneCall:true,mutedWhileReconnecting:true,
    simultaneousReceivers:responders.size,lateHangupRejected:relay}));
} catch (error) {
  console.error('Test failed, local server log in',dir,issues);
  for (const page of seen) console.error(await page.evaluate(async()=>({status:document.querySelector('[data-call-status]').textContent,
    signals:state.lastSignalId, diagnostics, gathering:state.rtcPeer?.iceGatheringState, peer:await stats(), notices:toasts.length})).catch(()=>null));
  throw error;
} finally {
  await browser?.close();
  server.stdin.end();
  if (server.exitCode===null) await once(server,'exit');
}
