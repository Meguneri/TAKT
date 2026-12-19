// Non-gating Chromium probe. Compare with a local commit using
// TAKT_BROWSER=/path/to/chromium node scripts/benchmark-aurora.mjs 26facaa
// Measures work on the UI thread, not the frame rate of the artwork.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';

const workdir = fileURLToPath(new URL('..', import.meta.url));
const reference = process.argv[2];
if (reference && !/^[a-f0-9]{7,40}$/i.test(reference)) throw Error('Expected a local commit hash');
const renderer = readFileSync(new URL('../static/js/aurora-scene.js', import.meta.url), 'utf8');
const scenarios = [['current', renderer], ['no-worker', renderer]];
if (reference) {
  const before = execFileSync('git', ['show', reference + ':static/js/aurora-scene.js'], {cwd:workdir, encoding:'utf8'});
  scenarios.unshift([reference, before]);
}

const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
try {
  for (const [name, script] of scenarios) {
    const page = await browser.newPage({viewport:{width:1280,height:800}, reducedMotion:'no-preference'});
    let workers = 0;
    const errors = [];
    page.on('worker', () => workers++);
    page.on('pageerror', error => errors.push(error.message));
    // No running server or user account. The script and the worker have the
    // same origin in this fixture, just as in the actual client.
    const origin = 'http://127.0.0.1:19876';
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === origin + '/aurora-scene.js') return route.fulfill({contentType:'text/javascript',body:script});
      if (url !== origin + '/') return route.abort();
      return route.fulfill({contentType:'text/html', body:
        '<style>body{margin:0}canvas{display:block;width:100%;height:100vh}</style>' +
        '<canvas></canvas><script src="/aurora-scene.js"></script>'});
    });
    await page.goto(origin);
    const result = await page.evaluate(async disableWorker => {
      if (disableWorker) window.Worker = undefined;
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      const canvas = document.querySelector('canvas');
      const getRect = canvas.getBoundingClientRect.bind(canvas);
      let reads = 0, resizes = 0, firstFrameMs;
      canvas.getBoundingClientRect = () => { reads++; return getRect(); };
      const sizes = new MutationObserver(records => {
        resizes += records.length;
        // The canvas is sized in the same task that commits its first frame.
        firstFrameMs ??= Math.round(performance.now() - start);
      });
      sizes.observe(canvas, {attributeFilter:['width']});
      const longTasks = [];
      const tasks = new PerformanceObserver(entries => longTasks.push(...entries.getEntries().map(t => Math.round(t.duration))));
      tasks.observe({type:'longtask'});
      const start = performance.now();
      const stop = TaktAurora.mount(canvas, {input:window, wallpaper:true});
      const mountMs = Math.round(performance.now() - start);
      await pause(1200);
      reads = resizes = 0;
      const move = x => window.dispatchEvent(new PointerEvent('pointermove', {isPrimary:true,clientX:x,clientY:300}));
      const begin = performance.now();
      for (let i=0; i<120; i++) move(200+i);
      const synchronousPointerReads = reads;
      for (let i=0; i<16; i++) {
        canvas.style.width = (1280-i*9) + 'px';
        window.dispatchEvent(new Event('resize'));
      }
      const dispatchMs = Math.round(performance.now() - begin);
      await pause(500);
      const intervals = [];
      const end = performance.now() + 2500;
      let previous = 0;
      await new Promise(resolve => {
        const tick = t => {
          if (t >= end) return resolve();
          move(640 + 500*Math.sin(t*.002));
          if (previous) intervals.push(Math.round(t-previous));
          previous = t;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const sample = document.createElement('canvas');
      sample.width = 16; sample.height = 9;
      const context = sample.getContext('2d');
      context.drawImage(canvas,0,0,16,9);
      const colors = new Set(new Uint32Array(context.getImageData(0,0,16,9).data.buffer)).size;
      const width = canvas.width;
      stop(); tasks.disconnect(); sizes.disconnect();
      if (width !== 1145 || colors < 30) throw Error('Expected a painted, resized landscape');
      intervals.sort((a,b) => a-b);
      return {mountMs, firstFrameMs, synchronousPointerReads, dispatchMs, resizes,
        uiIntervals:intervals.length, uiP95Ms:intervals[Math.floor(.95*intervals.length)],
        longTasks:longTasks.length, longestTaskMs:Math.max(0,...longTasks), width, colors};
    }, name === 'no-worker');
    if (errors.length) throw Error(errors.join('\n'));
    console.log(JSON.stringify({name, browser:browser.version(), workers, ...result}));
    await page.close();
  }
} finally {
  await browser.close();
}
