import {auditClientScript} from './audit-client-script.mjs';
// Real Chromium regressions for the shared video viewer, using isolated data.
// Native transport/decoder behavior still needs a physical Android device.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', `video-player-${Date.now()}`);
mkdirSync(output, { recursive: true });
const movie = resolve(output, 'viewer-detail.mp4');
const still = resolve(output, 'viewer-image.png');
const portrait = resolve(output, 'viewer-portrait.mp4');
for (const args of [
  ['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', movie],
  ['-i', movie, '-frames:v', '1', still],
  ['-f', 'lavfi', '-i', 'testsrc2=size=480x854:rate=24', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', portrait],
]) {
  const generated = spawnSync('ffmpeg', ['-v', 'error', ...args], { encoding: 'utf8', windowsHide: true });
  if (generated.error) throw generated.error;
  assert.equal(generated.status, 0, generated.stderr || 'ffmpeg terminated by ' + generated.signal);
}
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_HOST: '127.0.0.1', PORT: String(port) };
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], { cwd: root, env, stdio: ['pipe', log, log], windowsHide: true });
closeSync(log);
const report = { scenarios: [], errors: [] };
let browser;
let page;
const readyVideo = page => page.waitForFunction(() => {
  const video = document.querySelector('[data-media-viewer-video]');
  return video && !video.hidden && video.readyState >= 2;
}, null, { timeout: 120000 }).catch(async error => {
  const state = await page.evaluate(() => {
    const video = document.querySelector('[data-media-viewer-video]');
    return video && {hidden:video.hidden, ready:video.readyState, network:video.networkState,
      paused:video.paused, error:video.error?.message, code:video.error?.code,
      source:video.currentSrc.split(':')[0], h264:video.canPlayType('video/mp4; codecs="avc1.42C028"'),
      notice:document.querySelector('[data-viewer-video-notice]')?.textContent};
  }).catch(() => null);
  throw new Error(`Video frame unavailable: ${JSON.stringify(state)}. ${error.message}`, {cause:error});
});
const openVideoSetting = async (page, setting, label) => {
  const control = page.locator('[data-viewer-video-' + setting + ']');
  const bounds = await control.boundingBox();
  await page.mouse.move(bounds.x + bounds.width/2, bounds.y + bounds.height/2);
  if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) await control.tap();
  else await control.click();
  assert.equal(await page.locator('.app-choice-dialog[open]').count(), 0, 'Video choices must not open another modal');
  const list = page.locator('[data-media-viewer-video-controls] [role="listbox"]');
  await list.waitFor({ timeout: 2500 });
  const geometry = await list.evaluate(node => {
    const r = node.getBoundingClientRect();
    const panel = node.closest('[data-media-viewer-video-controls]').getBoundingClientRect();
    return { visible: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.width <= 184,
      anchored: r.bottom <= panel.top && panel.top - r.bottom <= 16,
      focused: node.contains(document.activeElement), selected: node.querySelectorAll('[aria-selected=true]').length,
      fullscreen: !document.fullscreenElement || document.fullscreenElement.contains(node) };
  });
  assert.deepEqual(geometry, { visible: true, anchored: true, focused: true, selected: 1, fullscreen: true });
  await page.screenshot({path: resolve(output, label + '-' + setting + '.png')});
  return list;
};
const startInlineTransitionAudit = page => page.evaluate(() => {
  const viewer=document.querySelector('[data-media-viewer]'),shell=viewer.querySelector('.media-viewer-shell');
  const originalRequest=shell.requestFullscreen,originalAnimate=Element.prototype.animate,originalShow=viewer.showModal;
  const audit={requests:0,opens:0,videoTransforms:0,shellFades:0};
  shell.requestFullscreen=function(...args){
    audit.requests++;
    return originalRequest.apply(this,args).then(()=>new Promise(resolve=>setTimeout(resolve,600)));
  };
  viewer.showModal=function(...args){audit.opens++;return originalShow.apply(this,args);};
  Element.prototype.animate=function(frames,...args){
    if(this.matches?.('[data-media-viewer-video]')&&frames.some(frame=>frame.transform))audit.videoTransforms++;
    if(this===shell&&!frames.some(frame=>frame.transform))audit.shellFades++;
    return originalAnimate.call(this,frames,...args);
  };
  window.inlineTransitionAudit={audit,restore(){shell.requestFullscreen=originalRequest;viewer.showModal=originalShow;Element.prototype.animate=originalAnimate;}};
});
const finishInlineTransitionAudit = async page => {
  await page.waitForFunction(()=>{
    const viewer=document.querySelector('[data-media-viewer]'),video=viewer.querySelector('video');
    return document.fullscreenElement&&!viewer.dataset.fullscreenTransition&&video.readyState>=2&&!video.seeking&&!viewer.querySelector('[data-media-viewer-stage]').classList.contains('is-loading');
  });
  const audit=await page.evaluate(()=>{
    const result={...window.inlineTransitionAudit.audit,shellAnimation:getComputedStyle(document.querySelector('.media-viewer-shell')).animationName};
    window.inlineTransitionAudit.restore();delete window.inlineTransitionAudit;return result;
  });
  assert.equal(audit.requests,1,'Repeated clicks must share one fullscreen entry');
  assert.equal(audit.opens,1,'Repeated clicks must not reopen the media viewer');
  assert.equal(audit.videoTransforms,0,'A decoded frame must not start another zoom after fullscreen resize');
  assert.equal(audit.shellFades,1,'Inline fullscreen must have one coordinated fade');
  assert.equal(audit.shellAnimation,'none','The shell CSS must not scale while the platform resizes fullscreen');
  return audit;
};
const showControls = async page => {
  await page.locator('[data-media-viewer-video]').evaluate(video => video.pause());
  await page.mouse.move(20, 20);
};
const dismissToast = async page => {
  const dismiss = page.locator('[data-download-dismiss]:visible, [data-toast-dismiss]:visible').first();
  if (await dismiss.isVisible()) {
    await dismiss.click();
    await page.locator('[data-download-status]:visible, [data-toast]:visible').first().waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[data-media-viewer]').evaluate(viewer => viewer.open && !viewer.dataset.closing), true,
      'Dismissing a download toast closed the media viewer');
  }
};
const assertDownloadToast = async (page, bottomControls, fullscreen = false) => {
  const toast = page.locator('[data-download-status][data-tone="success"]');
  await toast.waitFor();
  assert.match(await toast.innerText(), /Файл сохранён|File saved/);
  const shape = await toast.evaluate((el, selector) => {
    const viewer = el.closest('[data-media-viewer]');
    const bounds = el.getBoundingClientRect();
    const controls = viewer.querySelector(selector).getBoundingClientRect();
    return {
      bottomHalf: bounds.top > viewer.clientHeight / 2,
      clearsControls: bounds.bottom <= controls.top,
      insideViewport: bounds.left >= 0 && bounds.right <= innerWidth,
      inFullscreen: Boolean(document.fullscreenElement?.contains(el)),
    };
  }, bottomControls);
  assert.deepEqual(shape, { bottomHalf: true, clearsControls: true, insideViewport: true, inFullscreen: fullscreen });
  await dismissToast(page);
};
const assertControlsFit = async (page, label) => {
  const result = await page.locator('[data-media-viewer-video-controls]').evaluate(controls => {
    const inside = element => {
      const r = element.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= -.5 && r.top >= -.5 && r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5;
    };
    const elements = [...controls.querySelectorAll('button, select, input, time')].filter(element => getComputedStyle(element).display !== 'none');
    return { fit: inside(controls) && elements.every(inside), overflow: controls.scrollWidth > controls.clientWidth + 1,
      timeVisible: inside(controls.querySelector('[data-viewer-video-time]')),
      qualityVisible: inside(controls.querySelector('[data-viewer-video-quality]')),
      speedVisible: inside(controls.querySelector('[data-viewer-video-speed]')),
      width: innerWidth, height: innerHeight };
  });
  assert.equal(result.fit && !result.overflow && result.timeVisible && result.qualityVisible && result.speedVisible, true, `${label}: ${JSON.stringify(result)}`);
  return result;
};
const assertGalleryArrowsFit = async (page, label) => {
  const arrows = await page.locator('[data-media-viewer] .media-viewer-nav:not(:disabled)').evaluateAll(elements => elements.map(element => {
    const r = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return { action: element.dataset.action, left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      visible: style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0,
      inside: r.left >= -.5 && r.top >= -.5 && r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5,
      centered: Math.abs((r.top + r.bottom) / 2 - innerHeight / 2) <= innerHeight * .08 };
  }));
  assert.ok(arrows.length > 0, `${label}: fixture must have a navigable gallery neighbour`);
  assert.ok(arrows.every(arrow => arrow.visible && arrow.inside && arrow.centered), `${label}: ${JSON.stringify(arrows)}`);
  return arrows;
};
const measureFade = async page => {
  const hiddenAfter = await page.evaluate(async () => {
    const start = performance.now();
    const controls = document.querySelector('[data-media-viewer-video-controls]');
    let fading = false;
    while (performance.now() - start < 2500) {
      const opacity = Number(getComputedStyle(controls).opacity);
      if (!opacity) break;
      if (opacity < 1) fading = true;
      await new Promise(requestAnimationFrame);
    }
    return {elapsed:performance.now()-start,fading};
  });
  assert.ok(hiddenAfter.fading && hiddenAfter.elapsed <= 2000, JSON.stringify(hiddenAfter));
  return hiddenAfter;
};
const assertAutohideRecovery = async page => {
  const video = page.locator('[data-media-viewer-video]');
  await video.evaluate(video => { video.loop = true; video.currentTime = 0; });
  await page.locator('[data-viewer-video-play]').click();
  await page.waitForFunction(() => !document.querySelector('[data-media-viewer-video]').paused);
  assert.equal(await page.locator('[data-viewer-video-play]').isVisible(), false, 'Desktop fullscreen must hide the central control as soon as playback starts');
  await page.locator('[data-viewer-video-quality]').focus();
  // Controls must stay available while the keyboard user works with a setting.
  await page.waitForTimeout(2600);
  assert.equal(await page.locator('[data-media-viewer]').evaluate(viewer => viewer.classList.contains('video-controls-hidden')), false,
    'Autohide removed the focused quality control');
  await page.locator('[data-viewer-video-quality]').evaluate(select => select.blur());
  const viewport = page.viewportSize();
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  const hiddenAfter = await measureFade(page);
  await page.mouse.move(viewport.width / 2 + 5, viewport.height / 2 + 5);
  await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').classList.contains('video-controls-hidden'));
  assert.equal(await page.locator('[data-viewer-video-play]').isVisible(), false, 'Pointer movement must not bring back the central desktop control during playback');
  await video.evaluate(video => { video.pause(); video.loop = false; });
  await page.locator('[data-viewer-fill]').click();
  assert.equal(await video.evaluate(v=>getComputedStyle(v).objectFit), 'contain');
  await page.mouse.move(2, 2);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-media-viewer-video-controls]')).opacity === '0');
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-media-viewer-video-controls]')).opacity === '1');
  await page.locator('[data-viewer-video-play]').waitFor({ state: 'visible' });
  return { pausedHoverRestored: true, focusedControlsRetained: true, idleControlsHidden: true, pointerRestored: true, hiddenAfter };
};

try {
  let ready = false;
  for (let attempt = 0; attempt < 300; attempt++) {
    assert.equal(server.exitCode, null, 'Fixture server exited');
    try { if ((await fetch(`${base}/api/version`)).ok) { ready = true; break; } } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(ready, 'Isolated video server must be ready before testing playback');
  browser = await chromium.launch({ executablePath: process.env.TAKT_VIDEO_BROWSER || resolveAuditBrowser(), headless: true });
  const setup = await browser.newContext();
  const auth = await (await setup.request.post(`${base}/api/auth/demo`)).json();
  const upload = async (path, name, mimeType, fields = {}) => {
    const response = await setup.request.post(`${base}/api/chats/1/attachments`, {
      headers: { 'X-CSRF-Token': auth.csrf_token }, multipart: { ...fields, file: { name, mimeType, buffer: readFileSync(path) } },
    });
    assert.equal(response.status(), 201, await response.text());
    return (await response.json()).message;
  };
  const firstImage = await upload(still, 'viewer-first.png', 'image/png');
  const secondImage = await upload(still, 'viewer-second.png', 'image/png');
  const videoMessage = await upload(movie, 'viewer-detail.mp4', 'video/mp4');
  const mixedVideo = await upload(portrait, 'album-portrait.mp4', 'video/mp4', {client_id:'audit-mixed-video',message_client_id:'audit-mixed-album'});
  const mixedPhoto = await upload(still, 'album-image.png', 'image/png', {client_id:'audit-mixed-photo',message_client_id:'audit-mixed-album'});
  assert.equal(mixedPhoto.id, mixedVideo.id, 'Mixed media fixture must be one album');
  await setup.close();

  for (const [name, width, height] of [['windows', 1280, 800], ['mobile', 390, 844]]) {
    const mobile = name === 'mobile';
    const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await context.request.post(`${base}/api/auth/demo`);
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    await auditClientScript(page, 'messenger-shell', source => {
      const end = source.lastIndexOf('  return {');
      assert.ok(end > 0);
      return source.slice(0, end)
        + 'window.auditMedia = { messageAttachment, messageAttachmentAlbum };\n' + source.slice(end);
    });
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    if (!mobile) await page.evaluate(() => {
      document.documentElement.dataset.appShell = 'native';
      document.documentElement.dataset.nativePlatform = 'windows';
    });
    const result = { name, responsive: [] };
    const imageTrigger = id => page.locator(`.message-row[data-message-id="${id}"] [data-open-media]`);
    await imageTrigger(videoMessage.id).evaluate(trigger => trigger.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(id => {
      const image = document.querySelector(`.message-row[data-message-id="${id}"] img.video-thumbnail`);
      return image?.complete && image.naturalWidth > 0;
    }, videoMessage.id, { timeout: 30000 });
    // A read-state refresh may legitimately replace this row while fonts settle.
    // Capture the page region rather than holding a stale element handle.
    const previewBounds = await imageTrigger(videoMessage.id).boundingBox();
    assert.ok(previewBounds, 'Video preview has no visible bounds');
    await page.screenshot({ path: resolve(output, `${name}-preview.png`), clip: previewBounds });
    const uploadBadges = await imageTrigger(videoMessage.id).evaluate((trigger, message) => {
      const preview = window.auditMedia.messageAttachment({
        ...message, attachment: { ...message.attachment, upload_state: 'uploading', upload_progress: 43 },
      });
      preview.style.position = 'absolute';
      preview.style.height = '160px';
      trigger.closest('.message-bubble').append(preview);
      try {
        return [240, 114, 88].map(width => {
          preview.style.width = `${width}px`;
          const meta = preview.querySelector('.video-preview-meta');
          const badge = preview.querySelector('[data-attachment-upload-state]');
          const box = preview.getBoundingClientRect();
          const size = meta.getBoundingClientRect();
          const progress = badge.getBoundingClientRect();
          const overlaps = size.left < progress.right && size.right > progress.left
            && size.top < progress.bottom && size.bottom > progress.top;
          return {
            width, overlaps, label: badge.textContent, size: meta.textContent,
            fits: [size, progress].every(rect => rect.left >= box.left && rect.right <= box.right && rect.bottom <= box.bottom),
          };
        });
      } finally {
        preview.remove();
      }
    }, videoMessage);
    for (const { width, overlaps, label, size, fits } of uploadBadges) {
      assert.equal(overlaps, false, `Upload status overlaps the file size at ${width}px`);
      assert.equal(fits, true, `A video badge is clipped at ${width}px`);
      assert.equal(label, '43%');
      assert.match(size, /(?:МБ|MB)/);
    }
    const albumWidth = mobile ? 210 : 510;
    result.albumUpload = await imageTrigger(videoMessage.id).evaluate((trigger, { message, albumWidth }) => {
      const attachments = Array.from({ length: 3 }, (_, index) => ({
        ...message.attachment, id: -100 - index, width: 1920, height: 1080,
        upload_state: 'uploading', upload_progress: 43,
      }));
      const album = window.auditMedia.messageAttachmentAlbum({ ...message, attachments });
      Object.assign(album.style, { position: 'absolute', width: `${albumWidth}px` });
      trigger.closest('.message-bubble').append(album);
      try {
        return [...album.children].map(tile => {
          const thumbnail = tile.querySelector('.message-media-open').getBoundingClientRect();
          const play = tile.querySelector('.video-play-indicator').getBoundingClientRect();
          const badge = tile.querySelector('[data-attachment-upload-state]');
          const meta = tile.querySelector('.video-preview-meta');
          const tileBounds = tile.getBoundingClientRect();
          const inFooter = element => {
            const rect = element.getBoundingClientRect();
            return rect.top >= thumbnail.bottom && rect.bottom <= tileBounds.bottom
              && rect.left >= tileBounds.left && rect.right <= tileBounds.right;
          };
          const status = badge.textContent;
          const controlsFit = play.top >= thumbnail.top && play.bottom <= thumbnail.bottom
            && inFooter(badge) && inFooter(meta) && meta.scrollWidth <= meta.clientWidth + 1;
          badge.remove();
          return {
            status, controlsFit, size: meta.innerText,
            stableHeight: Math.abs(tile.getBoundingClientRect().height - tileBounds.height) < 1,
          };
        });
      } finally {
        album.remove();
      }
    }, { message: videoMessage, albumWidth });
    assert.equal(result.albumUpload.length, 3);
    for (const tile of result.albumUpload) {
      assert.equal(tile.status, '43%');
      assert.match(tile.size, /(?:МБ|MB)/);
      assert.ok(tile.controlsFit && tile.stableHeight, JSON.stringify(tile));
    }
    await imageTrigger(firstImage.id).click();
    await page.waitForFunction(() => {
      const image = document.querySelector('[data-media-viewer-image]');
      return image.complete && image.naturalWidth > 0 && !image.hidden;
    });
    const image = page.locator('[data-media-viewer-image]');
    await page.waitForTimeout(400);
    if (!mobile) {
      assert.notEqual(await image.evaluate(el=>getComputedStyle(el).cursor), 'zoom-in', 'Zoom cursor active on open');
      await page.mouse.move(width/2, height/2);
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-media-viewer-image]')).cursor === 'zoom-in');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-media-viewer-image]')).cursor !== 'zoom-in', null, {timeout:2000});
      await page.mouse.move(width/2 + 10, height/2);
      await page.mouse.move((await image.boundingBox()).x+1, (await image.boundingBox()).y+1);
      assert.notEqual(await image.evaluate(el=>getComputedStyle(el).cursor), 'zoom-in', 'Zoom cursor leaked into the margin');
    }
    await page.screenshot({path:resolve(output,name+'-photo.png')});
    await page.locator('[data-viewer-save]').click({timeout:4000});
    await page.locator('[data-viewer-save].is-saved').waitFor({timeout:4000});
    assert.equal(await page.locator('[data-toast][data-tone="saved"]').isVisible(),false);
    await dismissToast(page);
    const savedPhoto = page.locator('[data-viewer-save].is-saved:enabled');
    assert.equal(await savedPhoto.getAttribute('aria-pressed'), 'true');
    assert.equal(await savedPhoto.getAttribute('aria-label'), 'Удалить из избранного');
    await savedPhoto.click();
    await page.locator('[data-viewer-save][aria-pressed="false"]:enabled').waitFor();
    assert.equal(await page.locator('[data-viewer-save]').getAttribute('aria-label'), 'Добавить в избранное');
    await dismissToast(page);
    // Keyboard zoom is shared with the touch/pointer path and must survive the video redesign.
    await image.focus(); await image.press('Enter');
    assert.equal(await page.locator('[data-media-viewer-stage]').evaluate(stage => stage.classList.contains('is-zoomed')), true);
    await image.press('Enter');
    assert.equal(await page.locator('[data-media-viewer-stage]').evaluate(stage => stage.classList.contains('is-zoomed')), false);
    await page.evaluate(() => {
      window.auditDownloads = [];
      window.auditPhotoCompletions = [];
      window.TaktNativeDownloads = { download: (url, fileName, onProgress) => new Promise(resolve => {
        window.auditDownloads.push({ url, fileName }); onProgress({ received: 5, total: 10 });
        window.auditFinishDownload = () => resolve({ status: 'saved' });
        window.auditPhotoCompletions.push(window.auditFinishDownload);
      }) };
    });
    await page.locator('[data-viewer-download]').click();
    assert.equal(await page.locator('[data-viewer-download]').getAttribute('data-download-progress'), '50%');
    await page.locator('[data-action="viewer-next"]').click();
    assert.equal(await page.locator('[data-media-viewer-title]').textContent(), 'viewer-second.png');
    const photoDownload = page.locator('[data-viewer-download]');
    assert.equal(await photoDownload.isEnabled(), true, 'A different photo must be available independently');
    assert.equal(await photoDownload.getAttribute('data-download-progress'), null);
    await photoDownload.click();
    assert.equal(await page.evaluate(() => window.auditDownloads.length), 2);
    await page.locator('[data-action="viewer-previous"]').click();
    assert.equal(await photoDownload.isDisabled(), true, 'The original transfer must still be active');
    assert.equal(await photoDownload.getAttribute('data-download-progress'), '50%');
    await page.evaluate(() => window.auditPhotoCompletions[0]());
    await page.waitForFunction(() => !document.querySelector('[data-viewer-download]').disabled);
    await page.locator('[data-action="viewer-next"]').click();
    assert.equal(await photoDownload.getAttribute('data-download-progress'), '50%', 'Finishing a different file must not clear progress');
    await page.evaluate(() => window.auditPhotoCompletions[1]());
    await page.waitForFunction(() => !document.querySelector('[data-viewer-download]').disabled);
    assert.equal(await photoDownload.getAttribute('data-download-progress'), null);
    assert.equal(await page.locator('[data-download-status]:visible').count(), 0, 'Photo downloads stay on their controls');
    result.images = { zoom: true, navigation: true, download: true };

    // At startup a paused element emits timeupdate before its first decoded frame.
    await page.evaluate(() => {
      const stage = document.querySelector('[data-media-viewer-stage]');
      const video = stage.querySelector('video');
      const observer = new MutationObserver(() => {
        if (video.hidden || !video.paused || !stage.classList.contains('is-loading')) return;
        observer.disconnect();
        video.dispatchEvent(new Event('timeupdate'));
        const visible = selector => Boolean(stage.querySelector(selector).getClientRects().length);
        window.auditStartup = { loading: visible('.media-viewer-loading'), play: visible('[data-viewer-video-play]') };
      });
      observer.observe(stage, { attributes: true, attributeFilter: ['class'] });
    });

    // Deterministic one-shot autoplay rejection. The next trusted play click uses the real decoder.
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play;
      window.auditBlockedPlay = 0;
      HTMLMediaElement.prototype.play = function () {
        if (this.matches('[data-media-viewer-video]') && !window.auditBlockedPlay++) {
          return Promise.reject(new DOMException('Autoplay blocked by test policy', 'NotAllowedError'));
        }
        return play.call(this);
      };
    });
    await page.locator('[data-action="viewer-next"]').click();
    await readyVideo(page);
    const video = page.locator('[data-media-viewer-video]');
    const frame = await video.boundingBox();
    assert.ok(frame.width < width && frame.height < height, 'Default playback must leave reachable translucent margins');
    assert.ok(!await page.evaluate(()=>document.fullscreenElement));
    await page.screenshot({path:resolve(output,name+'-viewer.png')});
    assert.equal(await video.evaluate(video => video.paused), true);
    assert.deepEqual(await page.evaluate(() => window.auditStartup), { loading: true, play: false });
    assert.equal(await page.locator('[data-viewer-video-play]').isVisible(), true, 'Blocked autoplay must leave an obvious play action');
    await page.locator('[data-viewer-video-play]').click();
    await page.waitForFunction(() => document.querySelector('[data-media-viewer-video]').currentTime > .1).catch(async error => {
      const state = await video.evaluate(video => ({ time: video.currentTime, paused: video.paused, ready: video.readyState,
        error: video.error?.message, playCalls: window.auditBlockedPlay,
        notice: document.querySelector('[data-viewer-video-notice]').textContent,
        stage: document.querySelector('[data-media-viewer-stage]').className }));
      throw new Error(`Blocked autoplay recovery failed: ${JSON.stringify(state)}; ${error.message}`);
    });
    result.blockedAutoplayRecovery = true;
    if (!mobile) {
      assert.equal(await page.locator('[data-viewer-video-play]').isVisible(), false, 'Resuming after blocked autoplay must hide the central desktop control');
      // Pointer hover is independent of dragging. The original audit only
      // held the mouse down on a paused, already transcoded rendition.
      const controls = page.locator('[data-media-viewer-video-controls]');
      await page.mouse.move(2,2);
      await page.waitForTimeout(2520);
      const idle = await controls.evaluate(panel => {
        const v = document.querySelector('[data-media-viewer-video]');
        return { gap:panel.getBoundingClientRect().top - v.getBoundingClientRect().bottom,
          opacity:getComputedStyle(panel).opacity, interactive:getComputedStyle(panel).pointerEvents !== 'none' };
      });
      assert.ok(idle.gap >= 0 && idle.opacity === '1' && idle.interactive, JSON.stringify(idle));
      const rail = await page.locator('[data-viewer-video-progress]').boundingBox();
      await video.evaluate(v => { window.auditHoverSeeks=0; v.addEventListener('seeking',()=>window.auditHoverSeeks++); });
      await page.mouse.move(rail.x+rail.width*.73, rail.y+rail.height/2);
      await page.waitForSelector('.viewer-preview canvas[data-ready="true"]',{timeout:8000});
      await page.waitForSelector('.viewer-samples canvas[data-ready="true"]:last-child',{timeout:12000});
      const hover = await page.evaluate(()=>{
        const p=document.querySelector('.viewer-preview canvas');
        const colors=canvas=>{
          const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
          const rgb=new Uint32Array(pixels.data.buffer);
          return new Set(rgb).size;
        };
        const samples=Array.from(document.querySelectorAll('.viewer-samples canvas'));
        return {mainSeeks:window.auditHoverSeeks,previewColors:colors(p),samples:samples.length,
          source:document.querySelector('.viewer-samples').dataset.painted,
          realFrames:samples.filter(c=>colors(c)>20).length, timestamp:document.querySelector('.viewer-preview span').textContent};
      });
      assert.equal(hover.mainSeeks,0,'A hover must leave playback alone');
      assert.ok(hover.previewColors>20 && hover.realFrames===hover.samples && hover.samples>=5,JSON.stringify(hover));
      result.playingHover={idle,hover};
      await page.screenshot({path:resolve(output,'windows-hover.png')});
      await page.mouse.move(width/2,height/2);
      await page.locator('[data-viewer-filmstrip]').waitFor({state:'hidden'});
    }
    await showControls(page);
    const speeds = await openVideoSetting(page, 'speed', name);
    await speeds.getByRole('option', {name:'1,5×', exact:true}).click();
    assert.equal(await video.evaluate(video => video.playbackRate), 1.5);
    await page.locator('[data-viewer-video-progress]').fill('250');
    await page.locator('[data-viewer-video-progress]').dispatchEvent('input');
    assert.ok(Math.abs(await video.evaluate(video => video.currentTime) - 2) < .2, 'Scrubber did not seek');
    const qualities = await openVideoSetting(page, 'quality', name);
    await qualities.getByRole('option', {name:'720p', exact:true}).click();
    await page.waitForFunction(() => {
      const video = document.querySelector('[data-media-viewer-video]');
      const stage = document.querySelector('[data-media-viewer-stage]');
      // Decoded dimensions can advance before the loadedmetadata and seeked
      // callbacks restore playback state. Sample the released viewer instead.
      return video.readyState >= 2 && video.videoWidth === 1280 && !video.seeking
        && stage.getAttribute('aria-busy') === 'false';
    }, null, { timeout: 120000 });
    const retained = await video.evaluate(video => ({ time: video.currentTime, rate: video.playbackRate, paused: video.paused }));
    assert.ok(Math.abs(retained.time - 2) < .2 && retained.rate === 1.5 && retained.paused, JSON.stringify(retained));
    result.qualityRetainedState = retained;
    const qualityLabel = await page.locator('[data-viewer-video-quality] option:checked').textContent();
    assert.equal(qualityLabel, '720p', 'Visible quality must match the decoded height without a ceiling prefix');
    result.qualityLabel = qualityLabel;
    if (mobile) await page.setViewportSize({width:667,height:360});
    const choices = await openVideoSetting(page, 'speed', mobile ? 'landscape' : 'desktop');
    await openVideoSetting(page, 'quality', mobile ? 'landscape' : 'desktop');
    assert.equal(await choices.count(), 1);
    await page.locator('[data-viewer-video-time]').click();
    assert.equal(await choices.count(), 0, 'A click outside the list must dismiss just the choices');
    assert.equal(await video.evaluate(v => v.paused && v.playbackRate === 1.5), true);
    if (mobile) await page.setViewportSize({width,height});
    const slider = page.locator('[data-viewer-video-progress]');
    const track = await slider.boundingBox();
    const touch = mobile ? await context.newCDPSession(page) : null;
    const scrubTo = ratio => ({x:track.x + track.width * ratio, y:track.y + track.height/2, id:47});
    if (mobile) {
      await touch.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[scrubTo(.25)]});
      await touch.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[scrubTo(.5)]});
    } else {
      await page.mouse.move(track.x+track.width*.5, track.y+track.height*.5);
      await page.mouse.down();
    }
    await page.waitForSelector('.viewer-samples canvas[data-ready="true"]:last-child',{timeout:8000});
    await page.waitForSelector('.viewer-preview canvas[data-ready="true"]',{timeout:5000});
    assert.ok(await slider.isVisible());
    await page.screenshot({path:resolve(output,name+'-scrub.png')});
    if (mobile) await touch.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
    else await page.mouse.up();
    assert.ok(Math.abs(await video.evaluate(v=>v.currentTime) - 4)<.2);
    await page.locator('[data-viewer-filmstrip]').waitFor({state:'hidden'});
    await page.locator('[data-viewer-jump="-5"]').click();
    assert.equal(await video.evaluate(v=>v.currentTime),0);
    await page.locator('[data-viewer-jump="5"]').click();
    assert.equal(await video.evaluate(v=>v.currentTime),5);
    await video.evaluate(v=>{v.currentTime=2});
    await page.waitForFunction(()=>!document.querySelector('[data-media-viewer-video]').seeking);
    if (mobile) {
      await page.locator('[data-viewer-video-play]').tap();
      await page.waitForFunction(() => !document.querySelector('[data-media-viewer-video]').paused);
      await page.locator('[data-viewer-video-play]').tap();
      await page.waitForFunction(() => document.querySelector('[data-media-viewer-video]').paused);
      await page.waitForTimeout(2600);
      assert.equal(await page.locator('[data-viewer-video-play]').isVisible(), true, 'Pause removed the central control');
      assert.equal(await page.locator('[data-media-viewer]').evaluate(viewer => viewer.classList.contains('video-controls-hidden')), false);
      result.touchPauseRetained = true;
    }
    await showControls(page);
    const roundControl = page.locator('[data-media-viewer-video-controls] [data-action="viewer-toggle-play"]');
    await page.keyboard.press('Tab');
    await roundControl.focus();
    const focusShape = await roundControl.evaluate(button => {
      const style = getComputedStyle(button);
      return {radius:style.borderRadius, outline:style.outlineStyle, shadow:style.boxShadow, tap:style.webkitTapHighlightColor};
    });
    assert.equal(focusShape.radius, '50%');
    assert.equal(focusShape.outline, 'none');
    assert.match(focusShape.shadow, /inset/);
    assert.equal(focusShape.tap, 'rgba(0, 0, 0, 0)');
    result.roundControlFocus = focusShape;
    result.responsive.push(await assertControlsFit(page, name));
    if (!mobile) result.galleryArrows = [{ mode: 'viewer', arrows: await assertGalleryArrowsFit(page, 'windows-gallery') }];
    await page.screenshot({ path: resolve(output, `${name}-video.png`) });

    await page.locator('[data-action="viewer-download"]:visible').first().click();
    const downloaded = await page.evaluate(() => window.auditDownloads.at(-1));
    assert.equal(new URL(downloaded.url).pathname, videoMessage.attachment.url);
    assert.equal(new URL(downloaded.url).searchParams.has('playback'), false, 'Download must preserve the original video');
    await page.evaluate(() => window.auditFinishDownload());
    await page.waitForFunction(() => !document.querySelector('[data-viewer-video-download]').disabled);
    await assertDownloadToast(page, '[data-media-viewer-video-controls]');
    result.originalDownload = true;

    if (!mobile) {
      const fullscreenButton = page.locator('[data-action="viewer-video-fullscreen"]');
      const fullscreenBox = await fullscreenButton.boundingBox();
      assert.ok(fullscreenBox, 'The fullscreen button must retain its position while the controls are hidden');
      await page.mouse.move(fullscreenBox.x + fullscreenBox.width / 2, fullscreenBox.y + fullscreenBox.height / 2);
      await fullscreenButton.click();
      await page.waitForFunction(() => document.fullscreenElement);
      assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement.querySelector('[data-media-viewer-video]')
        && document.fullscreenElement.querySelector('[data-media-viewer-video-controls]'))), true, 'Fullscreen excluded the custom video controls');
      result.responsive.push(await assertControlsFit(page, 'windows-fullscreen'));
      result.galleryArrows.push({ mode: 'fullscreen', arrows: await assertGalleryArrowsFit(page, 'windows-fullscreen-gallery') });
      await page.locator('[data-viewer-download]').click();
      await page.evaluate(() => window.auditFinishDownload());
      await assertDownloadToast(page, '[data-media-viewer-video-controls]', true);
      const fullscreenChoices = await openVideoSetting(page, 'speed', 'fullscreen');
      await page.keyboard.press('Escape');
      await fullscreenChoices.waitFor({state:'detached', timeout:2000});
      assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true);
      await openVideoSetting(page, 'speed', 'fullscreen');
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      assert.equal(await video.evaluate(video => video.playbackRate), 2);
      await page.screenshot({ path: resolve(output, 'windows-fullscreen.png') });
      await page.locator('[data-viewer-fill]').click();
      assert.equal(await video.evaluate(v=>getComputedStyle(v).objectFit), 'cover');
      result.autohide = await assertAutohideRecovery(page);
      await page.evaluate(() => document.exitFullscreen());
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-media-viewer-video]')).objectFit==='contain');
    } else {
      const expand = page.locator('[data-action="viewer-video-fullscreen"]');
      await expand.tap();
      await page.locator('[data-media-viewer][data-video-fullscreen="true"]').waitFor();
      await page.locator('[data-viewer-fill]').tap();
      await video.evaluate(v=>{v.currentTime=0;});
      await page.locator('[data-viewer-video-play]').tap();
      result.touchFade = await measureFade(page);
      await page.touchscreen.tap(width/2,height/2);
      const controls = await page.locator('.media-viewer-video-play, .viewer-jump').evaluateAll(buttons =>
        buttons.map(button => [getComputedStyle(button).opacity,getComputedStyle(button).transitionDuration]));
      assert.deepEqual(controls, Array(3).fill(['1','0s']));
      await page.locator('[data-viewer-video-play]').tap();
      await expand.tap();
      await page.waitForFunction(()=>!document.querySelector('[data-media-viewer]').dataset.videoFullscreen);
      for (const [w, h] of [[320, 720], [844, 390], [390, 844]]) {
        await page.setViewportSize({ width: w, height: h });
        await showControls(page);
        result.responsive.push(await assertControlsFit(page, `mobile-${w}x${h}`));
        await page.screenshot({ path: resolve(output, `mobile-${w}x${h}.png`) });
      }
      // Exercise Android CSS/insets separately from its native networking bridge.
      await page.evaluate(() => {
        const html = document.documentElement;
        html.dataset.appShell = 'native'; html.dataset.nativePlatform = 'android';
        html.style.setProperty('--takt-native-safe-top', '32px');
        html.style.setProperty('--takt-native-safe-bottom', '24px');
      });
      result.androidSafeAreaCss = await assertControlsFit(page, 'android-safe-area');
      const insets = await page.evaluate(() => ({
        closeTop: document.querySelector('[data-action="close-media-viewer"]').getBoundingClientRect().top,
        playBottom: document.querySelector('[data-media-viewer-video-controls] [data-action="viewer-toggle-play"]').getBoundingClientRect().bottom,
        height: innerHeight,
      }));
      assert.ok(insets.closeTop >= 32 && insets.playBottom <= insets.height - 24, JSON.stringify(insets));
      await page.screenshot({ path: resolve(output, 'android-safe-area.png') });
      await page.evaluate(() => {
        const html = document.documentElement;
        delete html.dataset.appShell; delete html.dataset.nativePlatform;
        html.style.removeProperty('--takt-native-safe-top'); html.style.removeProperty('--takt-native-safe-bottom');
      });
    }
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
    assert.equal(await video.getAttribute('src'), null, 'Closing left the video transport alive');
    if (!mobile) {
      await imageTrigger(videoMessage.id).click();
      await readyVideo(page);
      await page.mouse.click(4, height*.35);
      await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
      await imageTrigger(videoMessage.id).click({modifiers:['Shift']});
      const inline = page.locator('.message-youtube-player video');
      await page.waitForFunction(() => document.querySelector('.message-youtube-player video')?.readyState >= 2);
      await inline.evaluate(video => { video.pause(); video.currentTime = 3; video.playbackRate = 1.5; video.muted = true; video.volume = .35; });
      const inlineBox = await page.locator('.message-youtube-player').boundingBox();
      assert.ok(inlineBox.width >= 420, `Desktop playback stayed at thumbnail size: ${JSON.stringify(inlineBox)}`);
      assert.equal(await inline.evaluate(video => video.controlsList.contains('nofullscreen')), false,
        'The bottom native fullscreen control must not be disabled on desktop');
      await page.locator('.message-youtube-player').screenshot({ path: resolve(output, 'windows-inline.png') });
      await startInlineTransitionAudit(page);
      await page.locator('[data-inline-video-expand]').click();
      await page.locator('[data-action="viewer-video-fullscreen"]').evaluate(button=>{button.click();button.click();});
      result.inlineTransition=await finishInlineTransitionAudit(page);
      await readyVideo(page);
      const handoff = await video.evaluate(video => ({ time: video.currentTime, rate: video.playbackRate, paused: video.paused,
        muted: video.muted, volume: video.volume }));
      assert.ok(Math.abs(handoff.time - 3) < .2 && handoff.rate === 1.5 && handoff.paused && handoff.muted
        && Math.abs(handoff.volume - .35) < .001, JSON.stringify(handoff));
      result.inlineHandoff = handoff;
      await page.evaluate(() => document.exitFullscreen());
      await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
      await page.waitForFunction(() => document.querySelector('.message-youtube-player video')?.readyState >= 2);
      const returned = await page.locator('.message-youtube-player video').evaluate(video => ({time:video.currentTime,rate:video.playbackRate,paused:video.paused,muted:video.muted,volume:video.volume}));
      assert.ok(Math.abs(returned.time-3)<.2 && returned.rate===1.5 && returned.paused && returned.muted && Math.abs(returned.volume-.35)<.001, JSON.stringify(returned));
      result.singleFullscreenExit = {returnedToInline:true,playback:returned};
      // The lower browser control requests fullscreen on the video element.
      // Exercise that path independently from the upper custom expand button.
      await page.waitForFunction(() => document.querySelector('.message-youtube-player video')?.readyState >= 2);
      await page.locator('.message-youtube-player video').evaluate(async video => {
        video.pause(); video.currentTime = 2; video.playbackRate = 1.5; video.muted = true;
        await video.requestFullscreen();
      });
      await page.waitForFunction(() => {
        const viewer = document.querySelector('[data-media-viewer]');
        return viewer.open && (document.fullscreenElement === viewer.querySelector('.media-viewer-shell')
          || viewer.dataset.videoFullscreen === 'true');
      });
      await readyVideo(page);
      const bottomHandoff = await video.evaluate(video => ({time:video.currentTime,rate:video.playbackRate,paused:video.paused,muted:video.muted}));
      assert.ok(Math.abs(bottomHandoff.time - 2) < .2 && bottomHandoff.rate === 1.5 && bottomHandoff.paused && bottomHandoff.muted,
        JSON.stringify(bottomHandoff));
      result.bottomInlineHandoff = bottomHandoff;
      await page.locator('[data-action="close-media-viewer"]').click();
      await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
    } else {
      const attachmentRoute = `**${videoMessage.attachment.url}*`;
      const interruptMedia = route => route.request().resourceType() === 'media'
        ? route.abort('connectionreset') : route.continue();
      await page.route(attachmentRoute, interruptMedia);
      await imageTrigger(videoMessage.id).click();
      await page.locator('[data-viewer-video-retry]').waitFor({ state: 'visible', timeout: 120000 });
      await page.screenshot({ path: resolve(output, 'mobile-retry.png') });
      await page.unroute(attachmentRoute, interruptMedia);
      await page.locator('[data-viewer-video-retry]').click();
      await readyVideo(page);
      assert.equal(await page.locator('[data-viewer-video-retry]').isVisible(), false, 'Retry stayed over a playable video');
      result.networkRetry = true;
      await page.locator('[data-action="close-media-viewer"]').click();
      await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);
    }
    await imageTrigger(secondImage.id).click();
    await page.waitForFunction(() => document.querySelector('[data-media-viewer-image]').naturalWidth > 0);
    assert.equal(await page.locator('[data-media-viewer-stage]').evaluate(stage => stage.classList.contains('is-zoomed')), false);
    assert.equal(await page.locator('[data-media-viewer-video-controls]').isVisible(), false, 'Video controls leaked into an image');
    if (mobile) {
      const cdp = await context.newCDPSession(page);
      // A decoded thumbnail can still be moving from the chat into the viewer.
      // Require a stationary touch target before sampling swipe coordinates.
      await image.tap({trial:true});
      const center = await image.evaluate(image => {
        const r = image.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...center, id: 77 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: center.x + 100, y: center.y, id: 77 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.equal(await page.locator('[data-media-viewer-title]').textContent(), 'viewer-first.png', 'Image swipe navigation regressed');
      result.images.touchSwipe = true;
    }
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);

    const mixedRow = page.locator(`.message-row[data-message-id="${mixedVideo.id}"]`);
    const mixedTrigger = mixedRow.locator('[data-open-media][data-media-kind="video"]');
    await mixedTrigger.scrollIntoViewIfNeeded();
    await page.waitForFunction(id => [...document.querySelectorAll(`.message-row[data-message-id="${id}"] img`)].every(image=>image.complete&&image.naturalWidth>0),mixedVideo.id);
    const previewFit = await mixedRow.locator('.message-media-album .message-media-open > img').evaluateAll(images=>images.map(image=>getComputedStyle(image).objectFit));
    assert.ok(previewFit.length===2&&previewFit.every(fit=>fit==='contain'),'Mixed media previews must preserve the complete photo and video frame');
    await mixedRow.screenshot({path:resolve(output,`${name}-mixed-preview.png`)});
    await mixedTrigger.click({ modifiers: mobile ? [] : ['Shift'] });
    if (!mobile) {
      await page.waitForFunction(()=>document.querySelector('.message-media-album .message-youtube-player video')?.readyState>=2);
      await page.locator('.message-media-album .message-youtube-player video').evaluate(video=>{video.pause();video.currentTime=2;video.playbackRate=1.5;video.muted=true;video.volume=.4;});
      const shape=await mixedRow.locator('.message-media-album').evaluate(album=>{
        const player=album.querySelector('.message-youtube-player'),photo=album.querySelector('.attachment-image'),p=player.getBoundingClientRect(),i=photo.getBoundingClientRect(),a=album.getBoundingClientRect();
        const image=photo.querySelector('img');
        return {albumWidth:a.width,playerWidth:p.width,playerHeight:p.height,photoWidth:i.width,photoHeight:i.height,photoNaturalRatio:image.naturalWidth/image.naturalHeight,photoTop:i.top,playerBottom:p.bottom,photoFit:getComputedStyle(image).objectFit,overflow:document.documentElement.scrollWidth>innerWidth};
      });
      assert.ok(Math.abs(shape.photoWidth-shape.albumWidth)<2&&shape.photoTop>=shape.playerBottom-1&&shape.photoFit==='contain'&&!shape.overflow,JSON.stringify(shape));
      assert.ok(shape.playerHeight<=Math.min(420,height*.56)+1,JSON.stringify(shape));
      assert.ok(Math.abs(shape.photoHeight-Math.min(shape.photoWidth/shape.photoNaturalRatio,380,height*.48))<2,JSON.stringify(shape));
      await mixedRow.screenshot({path:resolve(output,'windows-mixed-playing.png')});
      await mixedRow.locator('[data-inline-video-expand]').click();
      await readyVideo(page);
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>!document.querySelector('[data-media-viewer]').open&&!document.fullscreenElement);
      await page.waitForFunction(()=>document.querySelector('.message-media-album .message-youtube-player video')?.readyState>=2);
      const resume=await page.locator('.message-media-album .message-youtube-player video').evaluate(video=>({time:video.currentTime,rate:video.playbackRate,paused:video.paused,muted:video.muted,volume:video.volume}));
      assert.ok(Math.abs(resume.time-2)<.2&&resume.rate===1.5&&resume.paused&&resume.muted&&Math.abs(resume.volume-.4)<.001,JSON.stringify(resume));
      await page.locator('.message-media-album .message-youtube-player video').evaluate(video=>video.play());
      await mixedRow.locator('[data-inline-video-expand]').click();
      await readyVideo(page);
      await page.waitForFunction(()=>document.querySelector('[data-media-viewer-video]').currentTime>2.3);
      const playingTime=await video.evaluate(video=>video.currentTime);
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>!document.querySelector('[data-media-viewer]').open&&!document.fullscreenElement);
      await page.waitForFunction(()=>{const video=document.querySelector('.message-media-album .message-youtube-player video');return video?.readyState>=2&&!video.paused;});
      const playingResume=await page.locator('.message-media-album .message-youtube-player video').evaluate(video=>({time:video.currentTime,rate:video.playbackRate,paused:video.paused,muted:video.muted}));
      assert.ok(playingResume.time>=playingTime-.2&&playingResume.rate===1.5&&!playingResume.paused&&playingResume.muted,JSON.stringify(playingResume));
      await mixedRow.locator('.message-video-menu summary').click();
      await mixedRow.locator('.message-youtube-actions button').filter({hasText:'Свернуть'}).click();
      assert.equal(await mixedRow.locator('.message-youtube-player').count(),0);
      assert.equal(await mixedRow.locator('.message-media-album').evaluate(album=>album.classList.contains('has-inline-video')),false,'Collapsing must restore the preview mosaic');
      result.mixedAlbum={previewUncropped:true,shape,oneEscapeReturnsToInline:true,resume,playingResume,mosaicRestored:true};
    } else {
      await readyVideo(page);
      await page.locator('[data-action="close-media-viewer"]').click();
      await page.waitForFunction(()=>!document.querySelector('[data-media-viewer]').open);
      assert.equal(await mixedRow.locator('.attachment-image [data-open-media]').count(),1);
      result.mixedAlbum={previewUncropped:true,mobileViewerPreserved:true};
    }
    await page.locator('[data-action="chat-menu"]').click();
    await page.locator('[data-action="shared-materials"]').click();
    await page.locator('.shared-card').first().waitFor();
    await page.waitForTimeout(450);
    assert.equal(await page.locator('[data-shared-kind]').count(), 7);
    const mediaBounds = await page.locator('[data-shared-dialog] .dialog-shell').evaluate(shell => ({
      width: shell.getBoundingClientRect().width, overflow: shell.scrollWidth > shell.clientWidth + 1,
      previews: [...shell.querySelectorAll('.shared-preview')].map(item => item.getBoundingClientRect().width),
      types: [...shell.querySelectorAll('.shared-media-kind')].map(item => item.title),
    }));
    assert.equal(mediaBounds.overflow, false);
    assert.ok(mediaBounds.types.includes('Фото') && mediaBounds.types.includes('Видео'), JSON.stringify(mediaBounds));
    assert.ok(mediaBounds.previews.every(width => width < 210), JSON.stringify(mediaBounds));
    await page.screenshot({path: resolve(output, `${name}-shared-media.png`)});
    await page.locator('[data-shared-kind="videos"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.shared-card').length === 2
      && document.querySelectorAll('.shared-media-kind').length === 2
      && [...document.querySelectorAll('.shared-media-kind')].every(type=>type.title==='Видео'));
    await page.locator('[data-shared-dialog] button[type="submit"]').click();
    await page.locator('[data-action="chat-menu"]').click();
    await page.locator('[data-action="summary"]').click();
    const summarySource = page.locator(`[data-summary-dialog] [data-summary-message-id="${videoMessage.id}"]`);
    await summarySource.waitFor();
    const focusedRequest = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === '/api/chats/1/messages' && url.searchParams.get('focus') === String(videoMessage.id);
    });
    await summarySource.click();
    const focusedUrl = new URL((await focusedRequest).url());
    assert.equal(focusedUrl.searchParams.get('peek'), '1', 'A summary source jump must not mark later unseen messages read');
    await page.waitForFunction(id => {
      const row = document.querySelector(`.message-row[data-message-id="${id}"]`);
      const area = document.querySelector('[data-message-area]') || document.querySelector('.message-area');
      if (!row || !area) return false;
      const r = row.getBoundingClientRect(), bounds = area.getBoundingClientRect();
      return r.top < bounds.bottom && r.bottom > bounds.top;
    }, videoMessage.id);
    result.summarySourceFocus = true;
    result.sharedMedia = mediaBounds;
    report.scenarios.push(result);
    await context.close();
    page = null;
    console.log(`${name}: video, quality, autoplay, original download and image regressions passed`);
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  if (page) await page.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  report.errors.push(String(error));
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  server.kill();
  await Promise.race([browser?.close(), new Promise(done => setTimeout(done, 5000))]);
  console.log(resolve(output, 'report.json'));
}
