// Decode and seek generated silent originals through the actual Worker paths.
// Loopback only. Playwright route interception would disable the HTTP cache.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from './audit-python.mjs';
import { client, freshDatabase, localD1, LocalBucket, seedHistory, temporary, uploadFixture } from './sites-fixture.mjs';

const db = freshDatabase();
seedHistory(db);
const env = {DB:localD1(db), FILES:new LocalBucket()};
const paths = new Map();
// HTML media elements do not send the application's custom device header.
const viewer = client(env, 2, null);
const checks = [];
const requests = [];
const server = createServer(async (request, response) => {
  if (request.url === '/') {
    response.writeHead(200, {'content-type':'text/html','cache-control':'no-store',
      'content-security-policy':"default-src 'none'; media-src 'self'; connect-src 'self'"});
    return response.end('<!DOCTYPE html><meta name="viewport" content="width=device-width"><video muted playsinline></video>');
  }
  const path = request.url.split('?')[0];
  if (!['GET','HEAD'].includes(request.method) || ![...paths.values()].includes(path)) {
    response.writeHead(404);
    return response.end();
  }
  const headers = new Headers();
  for (const name of ['range','if-range','if-none-match']) {
    if (request.headers[name]) headers.set(name, request.headers[name]);
  }
  const result = await viewer(request.url, {method:request.method, headers});
  requests.push({path, status:result.status, conditional:headers.has('if-none-match')});
  response.writeHead(result.status, Object.fromEntries(result.headers));
  response.end(Buffer.from(await result.arrayBuffer()));
});

async function checkCache(browser, base, expected) {
  const context = await browser.newContext({serviceWorkers:'block'});
  const file = paths.get('mp4'), urls = [file,file + '?preview=thumb'];
  const visit = async offline => {
    const page = await context.newPage();
    await page.goto(base);
    if (offline) await context.setOffline(true);
    const result = await page.evaluate(urls => Promise.all(urls.map(async url => {
      try {
        const response = await fetch(url);
        return [response.status, response.ok ? (await response.arrayBuffer()).byteLength : 0];
      } catch { return [0,0]; }
    })), urls);
    if (offline) await context.setOffline(false);
    await page.close();
    return result;
  };
  const start = requests.length;
  assert.deepEqual(await visit(), expected);
  assert.deepEqual(await visit(), expected);
  assert.deepEqual(await visit(true), [[0,0],[0,0]]);
  db.exec("UPDATE chat_members SET removed_at='now' WHERE user_id=2");
  assert.deepEqual(await visit(), [[404,0],[404,0]]);
  const network = requests.slice(start);
  assert.deepEqual(network.map(row => row.status), [200,200,304,304,404,404]);
  assert.ok(network.slice(2).every(row => row.conditional));
  await context.close();
  return network.map(row => row.status);
}

let browser;
try {
  const png = execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=s=16x16:c=blue',
    '-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'], {timeout:10000});
  const thumbnail = new File([png], 'thumb.png', {type:'image/png'});
  let mp4Size;
  for (const [extension, encoder] of [
    ['mp4', ['-c:v','libx264','-movflags','+faststart']],
    ['webm', ['-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','8']],
  ]) {
    const name = 'synthetic.' + extension, path = join(temporary, name);
    execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x96:rate=12:duration=2',
      '-an','-pix_fmt','yuv420p','-g','6','-threads','1',...encoder,path], {timeout:20000});
    const message = await uploadFixture(env, readFileSync(path), 'video/' + extension, name, {width:'160', height:'96', thumbnail});
    paths.set(extension, message.attachment.url);
    if (extension === 'mp4') mp4Size = message.attachment.size;
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true,
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  for (const width of [1280,390]) {
    const context = await browser.newContext({viewport:{width,height:844}, isMobile:width<820, hasTouch:width<820, serviceWorkers:'block'});
    const start = requests.length;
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
      const partial = requests.slice(start).filter(row => row.path === path && row.status === 206).length;
      assert.ok(partial > 0);
      checks.push({width,format,partial,...result});
    }
    await context.close();
  }
  const cache = await checkCache(browser, base, [[200,mp4Size],[200,thumbnail.size]]);
  console.log(JSON.stringify({chromium:browser.version(), checks, cache}));
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  db.close();
}
