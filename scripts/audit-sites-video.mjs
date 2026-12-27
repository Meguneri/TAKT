// Decode and seek generated silent originals through the actual Worker paths.
// All browser requests are intercepted. No live Sites instance is contacted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from './audit-python.mjs';
import { client, freshDatabase, localD1, LocalBucket, seedHistory, temporary, uploadFixture } from './sites-fixture.mjs';

const db = freshDatabase();
seedHistory(db);
const env = {DB:localD1(db), FILES:new LocalBucket()};
const paths = new Map();
const base = 'https://fixture.invalid';
// HTML media elements do not send the application's custom device header.
const viewer = client(env, 2, null);
const checks = [];
let browser;
try {
  for (const [extension, encoder] of [
    ['mp4', ['-c:v','libx264','-movflags','+faststart']],
    ['webm', ['-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','8']],
  ]) {
    const name = 'synthetic.' + extension, path = join(temporary, name);
    execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x96:rate=12:duration=2',
      '-an','-pix_fmt','yuv420p','-g','6','-threads','1',...encoder,path], {timeout:20000});
    const message = await uploadFixture(env, readFileSync(path), 'video/' + extension, name, {width:'160', height:'96'});
    paths.set(extension, message.attachment.url);
  }

  browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  for (const width of [1280,390]) {
    const context = await browser.newContext({viewport:{width,height:844}, isMobile:width<820, hasTouch:width<820, serviceWorkers:'block'});
    const ranges = [];
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== base) return route.abort();
      if (url.pathname === '/') return route.fulfill({contentType:'text/html',
        body:'<!DOCTYPE html><meta name="viewport" content="width=device-width"><video muted playsinline></video>'});
      if (![...paths.values()].includes(url.pathname)) return route.abort();
      const response = await viewer(url.pathname + url.search, {method:request.method(), headers:request.headers()});
      if (response.status === 206) ranges.push(url.pathname);
      await route.fulfill({status:response.status, headers:Object.fromEntries(response.headers),
        body:Buffer.from(await response.arrayBuffer())});
    });
    const page = await context.newPage();
    await page.goto(base);
    for (const [format, path] of paths) {
      const result = await page.evaluate(async path => {
        const video = document.querySelector('video');
        video.muted = true;
        const decode = async () => {
          video.src = path + '?playback=original';
          await video.play();
          const frame = () => new Promise(resolve => video.requestVideoFrameCallback((_, info) => resolve(info.mediaTime)));
          const first = await frame();
          const seeked = new Promise(resolve => video.addEventListener('seeked', resolve, {once:true}));
          video.currentTime = 1.25;
          await seeked;
          const after = await frame();
          video.pause();
          return {size:[video.videoWidth,video.videoHeight], duration:video.duration, first, after};
        };
        let timer;
        const timedOut = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Video timeout ' + (video.error?.message || video.readyState))), 10000);
        });
        try { return await Promise.race([decode(),timedOut]); } finally { clearTimeout(timer); }
      }, path);
      assert.deepEqual(result.size, [160,96]);
      assert.ok(Math.abs(result.duration - 2) < 0.2);
      assert.ok(result.first < 1.25 && result.after >= 1.2);
      const partial = ranges.filter(key => key === path).length;
      assert.ok(partial > 0);
      checks.push({width,format,partial,...result});
    }
    await context.close();
  }
  console.log(JSON.stringify({chromium:browser.version(), checks}));
} finally {
  await browser?.close();
  db.close();
}
