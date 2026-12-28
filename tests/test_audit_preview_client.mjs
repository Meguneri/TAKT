import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

// Exercise the exact browser predicates without starting the full P0 fixture.
const audit = readFileSync(new URL('../scripts/audit-performance.mjs', import.meta.url), 'utf8');
test('the group avatar audit scrolls the current row after history replaces a placeholder', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:800,height:600}});
  const reveal = audit.slice(audit.indexOf('const revealGroupAvatar='), audit.indexOf('const inspectPeerAvatar='));
  const selector = '.message-author-avatar[data-avatar-expected-user-id="3"]';
  await page.setContent('<div class="message-area" aria-busy="true" style="height:100px;overflow:auto">' +
    '<div style="height:400px"></div><div class="message-author-avatar" data-avatar-expected-user-id="3">Old</div></div>');
  await page.addScriptTag({content:reveal + ';window.reveal = revealGroupAvatar;'});
  const check = () => page.evaluate(selector => window.reveal(selector), selector);
  assert.equal(await check(), false);
  await page.evaluate(() => {
    const area = document.querySelector('.message-area');
    const row = area.lastElementChild.cloneNode(true);
    row.textContent = 'Current';
    area.lastElementChild.replaceWith(row);
    area.removeAttribute('aria-busy');
  });
  assert.equal(await check(), true);
  assert.ok(await page.locator('.message-area').evaluate(area => area.scrollTop > 0));
});

const predicates = audit.slice(audit.indexOf('const installPreviewDiagnostics'), audit.indexOf('const revealPreviews'));

test('cold preview diagnostics include unfinished transfers without logging URLs or query values', () => {
  const cdp = new EventEmitter();
  const base = 'http://127.0.0.1:8080/';
  const capture = runInNewContext(predicates + ';watchPreviewTransfers', {URL, base});
  const stop = capture(cdp);
  for (const [requestId, url] of [
    ['a', base + 'api/attachments/4?preview=thumb&token=fixture-private'],
    ['b', base + 'api/attachments/4?preview=display'],
    ['c', base + 'api/attachments/1?preview=fixture-private'],
    ['d', 'https://example.invalid/api/attachments/2?preview=thumb'],
  ]) cdp.emit('Network.requestWillBeSent', {requestId, request:{url}});
  cdp.emit('Network.responseReceived', {requestId:'a', response:{status:200}});
  cdp.emit('Network.loadingFinished', {requestId:'a', encodedDataLength:100});
  cdp.emit('Network.loadingFailed', {requestId:'c'});
  const records = stop(Date.now());
  assert.equal(records.length, 3);
  assert.equal(records[0].status, 200);
  assert.equal(records[0].bytes, 100);
  assert.equal(records[1].variant, 'display');
  assert.ok(!Object.hasOwn(records[1], 'durationMs'));
  assert.equal(records[2].failed, true);
  assert.doesNotMatch(JSON.stringify(records), /https?:|attachments|fixture-private/);
  assert.equal(cdp.eventNames().length, 0);
});

test('cold previews count tiles, require the visible primary frame and check the exact retry', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  await page.setContent(`<style>
    body,figure{margin:0}.message-area{width:300px;height:200px;overflow:auto}
    .message-media-open,img{display:block;width:280px;height:100px}
    .message-media-open{position:relative}
    .attachment-preview-retained,.attachment-preview-upgrade{position:absolute;inset:0;pointer-events:none}
  </style><main class="message-area">${[1,2,3,4].map(id=>
    `<article data-message-id="${id}"><figure class="attachment-image"><div class="message-media-open">
       <img data-preview-quality="thumb"></div></figure></article>`).join('')}</main>`);
  await page.addScriptTag({content:predicates+';installPreviewDiagnostics();window.check=visiblePreviewsReady;'});
  await page.evaluate(async () => {
    const canvas=document.createElement('canvas');
    canvas.width=160; canvas.height=90;
    const images=[...document.images];
    for (const image of images) image.src=canvas.toDataURL();
    await Promise.all(images.map(image=>image.decode()));
    const main=images[1], retained=main.cloneNode();
    retained.className='attachment-preview-retained';main.after(retained);
    await retained.decode();
    Object.assign(window,{main,retained,images});
  });
  const ready = (options={}) => page.evaluate(options=>window.check(options),options);
  const cold = {started:Date.now()-1200,limit:3500};
  assert.equal(await ready(cold),2,'a duplicate retained thumbnail must not make a fifth tile');
  await page.evaluate(()=>{
    document.querySelector('.message-area').setAttribute('aria-busy','true');
    setTimeout(()=>document.querySelector('.message-area').removeAttribute('aria-busy'),85);
  });
  assert.equal(await ready({timeout:2000}),2,'the async predicate must retry the initial false result');
  await assert.rejects(ready({display:true,timeout:120}),/did not decode within/);
  const samples = await page.evaluate(probe=>window.auditPreviewFrames(probe,true),cold);
  assert.equal(samples[0].tiles[1].frames[1].retained,true);
  assert.ok(!JSON.stringify(samples).includes('data:image'));
  assert.equal(await ready({display:true}),false,'a 160px thumbnail is still not a display preview');
  await page.evaluate(()=>{ window.main.decode=async()=>{throw new Error('decode failure');}; });
  assert.equal(await ready(),false,'a complete frame may still fail to decode');
  await page.evaluate(async()=>{
    delete window.main.decode;
    const small=document.createElement('canvas');
    small.width=96; small.height=64;
    window.retained.src=small.toDataURL();
    await window.retained.decode();
  });
  assert.equal(await ready(),false,'a different poster covers the main image even with pointer-events:none');
  await page.evaluate(async()=>{
    window.images[2].src=window.retained.src;
    window.retained.src=window.main.src;
    await Promise.all([window.images[2].decode(),window.retained.decode()]);
  });
  for (const style of ['visibility:hidden','opacity:0','width:0','transform:translateX(600px)']) {
    await page.evaluate(style=>window.main.style.cssText=style,style);
    assert.equal(await ready(),false,style);
  }
  await page.evaluate(()=>{window.main.style.cssText=''; window.main.remove();});
  assert.equal(await ready(),false,'a retained frame alone is not a successful load');
  assert.equal(await ready({messageId:'2'}),false);
  await page.evaluate(()=>{window.retained.before(window.main); window.main.className='attachment-preview-upgrade';});
  assert.equal(await ready(),false,'a pending crossfade is not a primary frame');
  await page.evaluate(()=>{
    window.main.className='';
    const cover=document.createElement('aside');
    cover.style.cssText='position:absolute;inset:0;background:black';
    window.main.after(cover);
  });
  assert.equal(await ready(),false,'a covered primary image must not count');
  await page.evaluate(()=>{
    document.querySelector('aside').remove();
    for (const image of window.images) image.dataset.previewQuality='display';
    window.images[2].closest('figure').classList.add('is-loading');
  });
  assert.equal(await ready({display:true}),2);
  assert.equal(await ready({display:true,all:true}),false,'recovery must include offscreen tiles');
  await page.evaluate(()=>window.images[2].closest('figure').classList.remove('is-loading'));
  assert.equal(await ready({display:true,all:true}),false,'a 96px display is too small');
  await page.evaluate(async()=>{window.images[2].src=window.main.src; await window.images[2].decode();});
  assert.equal(await ready({display:true,all:true}),4);
  assert.equal(await ready({display:true,index:2}),false,'the requested tile is offscreen');
  assert.equal(await ready({display:true,index:1}),1);
  await page.evaluate(()=>window.main.closest('figure').classList.add('is-unavailable'));
  assert.equal(await ready({messageId:'2'}),false);
  assert.equal(await ready({messageId:'1'}),1);
  // The editor moved the viewport to the latest photo. A history gesture
  // must detach from the live edge before online refreshes this exact row.
  await page.evaluate(()=>{
    const area = document.querySelector('.message-area');
    area.scrollTop = area.scrollHeight;
    const retry = document.createElement('button');
    retry.className = 'media-load-retry';
    retry.style.cssText = 'position:absolute;inset:20px';
    window.main.after(retry);
    let follow = true;
    area.addEventListener('wheel', event => { if (event.deltaY < 0) follow = false; });
    window.addEventListener('online', () => {
      if (follow) area.scrollTop = area.scrollHeight;
      retry.remove();
      window.main.closest('figure').classList.remove('is-unavailable');
    });
  });
  assert.equal(await ready({messageId:'1'}),false);
  const revealForReconnect = runInNewContext(predicates + '\nrevealForReconnect');
  await revealForReconnect(page,'2');
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  assert.equal(await ready({messageId:'2'}),1,'the specific recovered photo should stay in view');
});
