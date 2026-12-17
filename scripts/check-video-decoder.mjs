// Test the same paused H.264 first frame as the player audit, before a long release run.
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';

const dir = mkdtempSync(join(tmpdir(), 'takt-decoder-'));
const file = join(dir, 'sample.mp4');
let browser;
try {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24',
    '-frames:v', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', file], {encoding:'utf8', timeout:15000});
  if (result.error || result.status !== 0) throw result.error || new Error(result.stderr || 'FFmpeg failed');
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless:true, timeout:15000});
  const page = await browser.newPage();
  const status = await page.evaluate(base64 => new Promise(resolve => {
    const video = document.createElement('video');
    document.body.append(video);
    video.preload = 'auto';
    video.muted = true;
    const finish = reason => resolve({reason, ready:video.readyState, width:video.videoWidth,
      error:video.error?.message, h264:video.canPlayType('video/mp4; codecs="avc1.42C028"')});
    video.onloadeddata = () => finish('loadeddata');
    video.onerror = () => finish('error');
    setTimeout(() => finish('timeout'), 10000);
    video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], {type:'video/mp4'}));
    video.load();
  }), readFileSync(file, 'base64'));
  console.log('H.264', browser.version(), status);
  if (status.reason !== 'loadeddata' || status.ready < 2 || status.width !== 1920) process.exitCode = 2;
} finally {
  rmSync(file, {force:true});
  rmdirSync(dir);
  await browser?.close();
}
