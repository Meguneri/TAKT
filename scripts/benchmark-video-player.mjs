// Non-gating, offline probe. Supply a local 11-second 1080x1920 MP4 and
// optionally a local commit. Example in docs/AURORA-AND-MESSAGING-PREVIEW-2026-12-19.md.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const [, , file, reference] = process.argv;
if (!file || (reference && !/^[a-f0-9]{7,40}$/i.test(reference))) {
  throw Error('Usage: node scripts/benchmark-video-player.mjs example.mp4 [local-commit-hash]');
}
const clip = readFileSync(file, 'base64');
const files = ['video-playback', 'native-video-source', 'viewer-fullscreen', 'media-download',
  'viewer-scrub', 'media-viewer-gestures', 'media-viewer'];
const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
try {
  for (const commit of (reference ? [reference, null] : [null])) {
    const read = path => commit
      ? execFileSync('git', ['show', commit + ':' + path], {cwd:root, encoding:'utf8'})
      : readFileSync(root + '/' + path, 'utf8');
    const dialog = read('templates/messenger.html').match(/<dialog class="media-viewer"[\s\S]*?<\/dialog>/)[0];
    const page = await browser.newPage({viewport:{width:1440, height:900}, offline:true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<!doctype html><html data-theme="dark" data-app-shell="native" data-native-platform="windows">' +
      '<style>' + read('static/css/messenger.css') + '</style><body><button id="clip">Sample</button>' + dialog + '</body></html>');
    await page.addScriptTag({content:files.map(name => read('static/js/' + name + '.js')).join('\n;\n')});
    await page.evaluate(data => {
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c=>c.charCodeAt(0))], {type:'video/mp4'}));
      const viewer = document.querySelector('dialog'), trigger = document.getElementById('clip');
      const video = viewer.querySelector('video'), bar = viewer.querySelector('[data-viewer-video-progress]');
      const panel = viewer.querySelector('[data-media-viewer-video-controls]');
      const rect = Element.prototype.getBoundingClientRect;
      const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
      let writes = 0, reads = 0;
      // Instrument only the visible player. Independent preview seeks are expected.
      Object.defineProperty(video, 'currentTime', {...time, set(value) { writes++; time.set.call(this, value); }});
      for (const element of [bar, video, panel]) {
        element.getBoundingClientRect = () => { reads++; return rect.call(element); };
      }
      const ui = window.TaktMediaViewer({
        mediaViewer:viewer, mediaViewerFavorite:viewer.querySelector('[data-viewer-favorite]'),
        motionPreference:{matches:true}, mobileLayoutPreference:matchMedia('(max-width:820px)'),
        tr:ru=>ru, make:(tag,c='',t='')=>Object.assign(document.createElement(tag),{className:c,textContent:t}),
        stopInlinePlayback(){}, syncCosmosAnimation(){}, playMotion(){}, motionValue:()=>0, easingValue:()=>'linear',
        requestJson:async()=>({}), waitForClientOperation:x=>x, openAppDialog:d=>d.showModal(),
        mediaItemsInConversation:()=>[{trigger, url, title:'Sample', kind:'video', width:1080, height:1920, ownedPreviewUrl:url}],
      });
      video.loop = true;
      ui.openMediaViewer(trigger, {muted:true, paused:false});
      window.measure = () => {
        const {totalVideoFrames:total,droppedVideoFrames:dropped} = video.getVideoPlaybackQuality();
        return {writes, total, dropped, visible:getComputedStyle(panel).opacity === '1',
          gap:Math.round(rect.call(panel).top - rect.call(video).bottom),
          preview:!!viewer.querySelector('.viewer-preview canvas[data-ready]'),
          samples:viewer.querySelectorAll('.viewer-samples canvas[data-ready]').length};
      };
      window.sweep = () => {
        const {x,y,width,height} = rect.call(bar), before = reads;
        for (let i=1; i<=120; ++i) bar.dispatchEvent(new PointerEvent('pointermove',
          {bubbles:true, isPrimary:true, pointerType:'mouse', clientX:x+width*i/134, clientY:y+height/2}));
        return reads - before;
      };
      window.drag = () => {
        for (let i=1; i<=120; ++i) {
          bar.value = String(Math.round(Number(bar.max)*i/153));
          bar.dispatchEvent(new Event('input',{bubbles:true}));
        }
      };
    }, clip);
    await page.waitForFunction(()=>document.querySelector('video').currentTime > .1, null, {timeout:8000});
    const shape = await page.evaluate(()=>{
      const {videoWidth,videoHeight,duration} = document.querySelector('video');
      return [videoWidth,videoHeight,duration];
    });
    if (shape[0]!==1080 || shape[1]!==1920 || Math.abs(shape[2]-11)>.1) throw Error('Use an 11-second 1080x1920 fixture');
    const sample = () => page.evaluate(()=>window.measure());
    await page.mouse.move(723,365);
    await page.waitForTimeout(2550);
    const idle = await sample();
    const bar = await page.locator('[data-viewer-video-progress]').boundingBox();
    await page.mouse.move(bar.x + bar.width*.46, bar.y + bar.height*.5);
    await page.waitForTimeout(320);
    const initial = await sample();
    const burstReads = await page.evaluate(()=>window.sweep());
    await page.waitForTimeout(1200);
    const hover = await sample();
    await page.mouse.down();
    await page.evaluate(()=>window.drag());
    const holding = await sample();
    await page.mouse.up();
    await page.waitForTimeout(450);
    const released = await sample();
    await page.mouse.move(15,15);
    await page.waitForTimeout(350);
    const after = await sample();
    if (errors.length) throw Error(errors.join('\n'));
    console.log(JSON.stringify({version:commit || 'current', browser:browser.version(), shape, idle,
      previewAt320ms:initial.preview, burstReads, hover, hoverWrites:hover.writes - idle.writes,
      dragWrites:holding.writes - hover.writes, committedWrites:released.writes - hover.writes, after}));
    await page.close();
  }
} finally {
  await browser.close();
}
