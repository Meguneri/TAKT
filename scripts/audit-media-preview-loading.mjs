// Actual Chromium image requests exercise the shared preview loader with cold
// thumbnails and temporary server preparation responses. No user data is used.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';
import {generateAuditPhoto, assertVisiblePhoto} from './audit-photo-fixture.mjs';

const moduleSource = (name) => readFileSync(resolve('static/js', name + '.js'), 'utf8');
const messageMedia = moduleSource('message-media');
const withRetryAction = messageMedia.replace('return { attachmentUploadState,', 'return { appendMediaRetry, attachmentUploadState,');
assert.notEqual(withRetryAction, messageMedia, 'The audit needs the real retry action.');
const loader = `${moduleSource('image-sources')}
${moduleSource('media-preview-runtime')}
${moduleSource('media-previews')}
${withRetryAction}
${moduleSource('avatars')}
const make = (tag, className, text) => { const node=document.createElement(tag);node.className=className;node.textContent=text||'';return node; };
const { attachmentPreviewImage } = window.TaktMediaPreviews({
  ...window.TaktImageSources, recordUiMetric: () => {}, motionPreference: matchMedia('(prefers-reduced-motion: reduce)'),
});
const { appendMediaRetry } = window.TaktMessageMedia({
  make, tr: text => text, releaseObservedMedia: () => { throw new Error('Partial recovery discarded the visible figure'); },
});
const { retryVisibleImages } = window.TaktAvatars({ app: document, canReachServer: () => true });
window.createPartial = () => {
  document.querySelector('main').style.display='block';
  const row=make('div','message-row has-media');
  const figure=make('figure','message-media attachment-image is-loading');figure.id='partial';
  figure.style.cssText='width:320px;height:240px;max-width:none';
  const button=make('button','message-media-open');
  button.style.cssText='width:320px;height:240px';
  const image=attachmentPreviewImage({url:'/api/attachments/12',content_type:'image/png'},'display',()=>figure.classList.remove('is-loading'),partial=>{
    figure.classList.add(partial===true?'is-preview-retry':'is-unavailable');
  });
  window.partialImage=image;
  button.append(image);figure.append(button);row.append(appendMediaRetry(figure,{}));document.querySelector('main').append(row);
};
window.recoverVisible=retryVisibleImages;
window.createAlbum = (first = 1) => {
  const host = document.querySelector('main');
  host.replaceChildren();
  window.decodedUpgrades = [];
  for(let index=first;index<first+9;index++) {
    const row=document.createElement('div');row.className='message-row has-media';
    const figure=document.createElement('figure');figure.className='message-media attachment-image is-loading';
    const button=document.createElement('button');button.className='message-media-open';
    const thumb=attachmentPreviewImage({url:'/api/attachments/'+index,content_type:'image/png'},'display',()=>figure.classList.remove('is-loading'));
    let ready=false;
    thumb.addEventListener('load',()=>{ready=true;});
    button.append(thumb);
    const observer=new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.dataset?.previewQuality !== 'display') continue;
        const fading=node.classList.contains('attachment-preview-upgrade');
        window.decodedUpgrades.push({index,ready,fading,decoded:node.complete && node.naturalWidth>0,
          visible:fading ? thumb.isConnected && thumb.naturalWidth>0 :
            getComputedStyle(node).opacity==='1' && !figure.classList.contains('is-loading')});
        // A fading image is moved a second time when it replaces the thumb.
        observer.disconnect();
        return;
      }
    });
    observer.observe(button,{childList:true});
    figure.append(button);row.append(figure);host.append(row);
  }
};
window.createLegacy = () => {
  const image=attachmentPreviewImage({url:'/api/attachments/10',content_type:'image/png'},'display');
  image.dataset.legacy='true';document.querySelector('main').append(image);
};
window.createInvalidBlob = () => {
  const url=URL.createObjectURL(new Blob(['invalid isolated image'],{type:'image/png'}));
  document.querySelector('main').append(attachmentPreviewImage({url,content_type:'image/png'},'display',undefined,()=>{window.invalidBlobUnavailable=true;URL.revokeObjectURL(url);}));
};
window.createBlocked = () => {
  const figure=document.createElement('figure');
  figure.append(attachmentPreviewImage({url:'/api/attachments/11',content_type:'image/png'},'display',undefined,()=>{
    const retry=document.createElement('button');retry.textContent='Повторить загрузку';retry.dataset.retry='true';figure.append(retry);
  }));
  document.querySelector('main').append(figure);
};`;
const output = resolve(process.env.TAKT_AUDIT_OUTPUT || resolve('output/ui-audit', `media-preview-loading-${Date.now()}`));
mkdirSync(output, {recursive: true});
const png = generateAuditPhoto(process.cwd(), resolve(output, 'photo.png'), 320, 240);
const report = {scenarios: [], errors: []};
let state;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if(url.pathname === '/') {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end('<!doctype html><html><head><style>body{margin:8px}main{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;width:min(100%,390px)}figure{margin:0}button{position:relative;display:block;width:100%;height:96px;border:0;padding:0}.is-loading img{opacity:0}img{width:100%;height:96px;object-fit:cover;background:#403060}.attachment-preview-upgrade{position:absolute;inset:0;pointer-events:none;transition:opacity 220ms ease-out}</style></head><body><main></main></body></html>');
    return;
  }
  if(url.pathname === '/messenger.css') {response.setHeader('content-type','text/css');response.end(readFileSync(resolve('static/css/messenger.css')));return;}
  if(!/^\/api\/attachments\/\d+$/.test(url.pathname)) { response.writeHead(404); response.end(); return; }
  const id = Number(url.pathname.split('/').at(-1)), variant = url.searchParams.get('preview');
  const key = `${id}:${variant}`;
  state.attempts[key] = (state.attempts[key] || 0) + 1;
  if(!variant) state.originals++;
  if(variant === 'display' && request.method === 'GET') { state.active++; state.maximum = Math.max(state.maximum, state.active); response.on('close', () => state.active--); }
  if (id >= 21 && variant === 'display') await state.thumbsReady;
  const cold = state.attempts[key] <= 2 && (variant === 'thumb' && id >= 8 && id <= 9 || variant === 'display' && [1,4,7].includes(id));
  setTimeout(() => {
    if(id === 10 && variant) { response.writeHead(404, {'cache-control': 'no-store'}); response.end(); }
    else if(cold || id === 11 && variant || id === 12 && variant === 'display' && !state.partialReady) { state.preparing++; response.writeHead(503, {'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '2'}); response.end('{"code":"PREVIEW_UNAVAILABLE"}'); }
    else { response.writeHead(200, {'content-type': 'image/png', 'cache-control': 'private, max-age=86400'}); response.end(png); }
  }, 70);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for(const viewport of [{width: 390, height: 844}, {width: 1280, height: 800}]) {
    state = {attempts: {}, active: 0, maximum: 0, originals: 0, preparing: 0};
    const context = await browser.newContext({viewport});
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(base);
    await page.addScriptTag({content: loader});
    await page.evaluate(() => window.createAlbum());
    const waitForAlbum = () => page.waitForFunction(() => {
      if (document.querySelector('.attachment-preview-upgrade')) return false;
      const images = [...document.querySelectorAll('main img')];
      return images.length === 9 && images.every(image => image.dataset.previewQuality === 'display' && image.naturalWidth > 0 && new URL(image.src).searchParams.get('preview') === 'display');
    }, null, {timeout: 20000});
    await waitForAlbum();
    assert.equal(state.preparing, 8, 'Cold tiny failures must skip immediately to clear previews while display GET/HEAD failures recover');
    assert.equal(state.originals, 0, 'A temporary preparation response downloaded a full original');
    assert.ok(state.maximum <= 4, `Clear-preview preparation concurrency exceeded four (${state.maximum})`);
    const decoded = await page.evaluate(() => window.decodedUpgrades);
    assert.equal(decoded.length, 9, 'Every cold photo must promote a decoded display frame');
    assert.ok(decoded.every(frame=>frame.decoded && frame.visible && frame.fading===frame.ready),
      'Only a loaded thumbnail may crossfade. A missing thumbnail needs an immediately visible frame.');
    assert.deepEqual(decoded.filter(frame=>frame.index>=8 && !frame.fading).map(frame=>frame.index).sort(),[8,9]);
    const visiblePhotos=[];
    for(const index of [0,7,8]) visiblePhotos.push(await assertVisiblePhoto(process.cwd(),page.locator('main img').nth(index),resolve(output,`${viewport.width}-photo-${index+1}.png`)));
    const allOpaque=await page.locator('main img').evaluateAll(images=>images.every(image=>getComputedStyle(image).opacity==='1' && !image.closest('.is-loading')));
    assert.ok(allOpaque,'All final photos must remain opaque after decode/crossfade');
    const result = {viewport, loaded: 9, decodedCrossfades: decoded.filter(frame=>frame.fading).length, temporary503: state.preparing, maximumDisplayRequests: state.maximum, originalDownloads: state.originals, allOpaque, visiblePhotos};
    report.scenarios.push(result);
    await page.screenshot({path: resolve(output, `${viewport.width}-preview-recovery.png`)});
    // Exercise all nine crossfades deterministically as well. Hold only this
    // second album's clear responses until every real thumbnail is painted.
    let releaseDisplays;
    state.thumbsReady = new Promise(resolve=>{releaseDisplays=resolve;});
    await page.evaluate(()=>window.createAlbum(21));
    try {
      await page.waitForFunction(()=>document.querySelectorAll('main img').length===9 &&
        [...document.querySelectorAll('main img')].every(img=>img.complete && img.naturalWidth>0 &&
          img.dataset.previewQuality==='thumb' && getComputedStyle(img).opacity==='1'),null,{timeout:5000});
    } finally { releaseDisplays(); }
    await waitForAlbum();
    const transitions=await page.evaluate(()=>window.decodedUpgrades);
    assert.equal(transitions.length,9);
    assert.ok(transitions.every(frame=>frame.decoded && frame.visible && frame.ready && frame.fading),
      'Every available thumbnail must crossfade a decoded clear preview');
    assert.equal(state.originals,0);
    assert.ok(state.maximum<=4);
    report.scenarios.push({viewport,readyThumbnails:9,decodedCrossfades:transitions.length,maximumDisplayRequests:state.maximum});
    const beforeLegacy=Date.now();
    await page.evaluate(()=>window.createLegacy());
    await page.waitForFunction(()=>{
      const image=document.querySelector('[data-legacy]');
      return image.naturalWidth>0 && new URL(image.src).searchParams.get('preview')===null;
    },null,{timeout:2500});
    const legacyMs=Date.now()-beforeLegacy;
    assert.equal(state.originals,1,'Only the legacy missing-preview case may fall back to the original');
    await page.evaluate(()=>window.createInvalidBlob());
    await page.waitForFunction(()=>window.invalidBlobUnavailable===true,null,{timeout:2500});
    report.scenarios.push({viewport,legacyMissingPreviewMs:legacyMs,invalidLocalOriginalReportsUnavailable:true});
    const beforeBlocked=Date.now();
    await page.evaluate(()=>window.createBlocked());
    await page.locator('[data-retry]').waitFor({state:'visible',timeout:15000});
    const blockedMs=Date.now()-beforeBlocked;
    assert.equal(state.originals,1,'Persistent preparation must offer Retry without downloading an original');
    report.scenarios.push({viewport,persistent503RetryMs:blockedMs,persistent503OriginalDownloads:0});
    await page.evaluate(()=>document.querySelector('main').replaceChildren());
    await page.addStyleTag({url:base+'/messenger.css'});
    await page.addStyleTag({content:'#partial > .media-load-retry{width:auto;height:auto}'});
    await page.evaluate(()=>window.createPartial());
    await page.locator('#partial.is-preview-retry').waitFor({timeout:20000});
    const partial=page.locator('#partial');
    assert.equal(await partial.locator('img').evaluate(img=>getComputedStyle(img).opacity),'1');
    assert.equal(await partial.locator('img').evaluate(img=>img===window.partialImage),true);
    const before=await partial.boundingBox();
    await assertVisiblePhoto(process.cwd(),partial.locator('img'),resolve(output,`${viewport.width}-partial-visible.png`));
    state.partialReady=true;
    await page.evaluate(()=>window.recoverVisible());
    assert.equal(await partial.locator('img').first().evaluate(img=>img===window.partialImage),true,'Foreground retry retains the image');
    await page.waitForFunction(()=>{
      const figure=document.querySelector('#partial'),img=figure.querySelector('img');
      return !figure.classList.contains('is-preview-retry') && !figure.querySelector('.attachment-preview-upgrade') && img.dataset.previewQuality==='display';
    },null,{timeout:5000});
    assert.deepEqual(await partial.boundingBox(),before,'Recovery must not shift the photo');
    assert.equal(await partial.locator('img').evaluate(img=>getComputedStyle(img).filter),'none');
    await assertVisiblePhoto(process.cwd(),partial.locator('img'),resolve(output,`${viewport.width}-partial-recovered.png`));
    assert.equal(state.originals,1,'Partial recovery must never download the original');
    report.scenarios.push({viewport,blurredThumbnailRecovery:true,retainedVisibleFrame:true,stableGeometry:true,originalDownloads:0});
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch(error) { report.status = 'failed'; report.failure = error.stack; throw error; }
finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  await new Promise(done => server.close(done));
}
console.log(JSON.stringify({output, ...report}));
