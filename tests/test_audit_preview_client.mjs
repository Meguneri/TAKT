import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

// Exercise the exact browser predicates without starting the full P0 fixture.
const audit = readFileSync(new URL('../scripts/audit-performance.mjs', import.meta.url), 'utf8');
const predicates = audit.slice(audit.indexOf('const installPreviewDiagnostics'), audit.indexOf('const revealPreviews'));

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
  const samples = await page.evaluate(probe=>window.auditPreviewFrames(probe,true),cold);
  assert.equal(samples[0].tiles[1].frames[1].retained,true);
  assert.ok(!JSON.stringify(samples).includes('data:image'));
  assert.equal(await ready({display:true}),false,'a 160px thumbnail is still not a display preview');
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
  assert.equal(await ready({display:true,all:true}),4);
  await page.evaluate(()=>window.main.closest('figure').classList.add('is-unavailable'));
  assert.equal(await ready({messageId:'2'}),false);
  assert.equal(await ready({messageId:'1'}),1);
});
