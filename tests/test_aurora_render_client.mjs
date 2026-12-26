import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const script = readFileSync(new URL('../static/js/aurora-scene.js',import.meta.url),'utf8');
const pageSource = '<style>body{margin:0}canvas{width:100vw;height:100vh}</style><canvas></canvas><script src="/aurora-scene.js"></script>';
test('aurora decouples input and window sizing from painting, including the WebView fallback', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const mode of ['worker', 'unavailable', 'blocked']) {
    await t.test(mode, async () => {
      const page = await browser.newPage({viewport:{width:480,height:320},reducedMotion:'no-preference'});
      await page.route('http://127.0.0.1:30912/**', route => {
        if (!route.request().url().endsWith('.js')) return route.fulfill({contentType:'text/html',body:pageSource});
        if (mode === 'blocked' && route.request().headers()['sec-fetch-dest'] === 'worker') return route.abort();
        return route.fulfill({contentType:'text/javascript',body:script});
      });
      await page.goto('http://127.0.0.1:30912/');
      await page.evaluate(mode => {
        if (mode === 'unavailable') window.Worker = undefined;
        const c = document.querySelector('canvas');
        window.stopScene = TaktAurora.mount(c, {input:window, wallpaper:true});
        window.sample = () => {
          const sample = document.createElement('canvas');
          sample.width = 24; sample.height = 14;
          const ctx = sample.getContext('2d');
          ctx.drawImage(c,0,0,24,14);
          const pixels = new Uint32Array(ctx.getImageData(0,0,24,14).data.buffer);
          return new Set(pixels).size > 36 ? String(pixels) : '';
        };
      }, mode);
      await page.waitForFunction(() => window.sample());
      const initial = await page.evaluate(() => window.sample());
      await page.waitForFunction(old => window.sample() && window.sample() !== old, initial);
      if (mode === 'worker') assert.equal(page.workers().length,1);
      const reads = await page.evaluate(() => {
        const c = document.querySelector('canvas');
        const original = c.getBoundingClientRect.bind(c);
        let calls = 0;
        c.getBoundingClientRect = () => {calls++; return original();};
        window.resizes = 0;
        new MutationObserver(records => window.resizes += records.length).observe(c,{attributeFilter:['width']});
        for(let i=0; i<50; i++) window.dispatchEvent(new PointerEvent('pointermove',{isPrimary:true, clientX:200+i, clientY:100}));
        for(let i=0;i<8;i++){
          c.style.width = (410+i*3)+'px';
          window.dispatchEvent(new Event('resize'));
        }
        return calls;
      });
      assert.equal(reads,0);
      await page.waitForFunction(() => document.querySelector('canvas').width === 431 && window.sample());
      assert.equal(await page.evaluate(() => window.resizes),1);
      await page.evaluate(() => document.body.classList.add('media-viewer-open'));
      await page.waitForTimeout(180);
      const paused = await page.evaluate(() => window.sample());
      await page.waitForTimeout(350);
      assert.equal(await page.evaluate(() => window.sample()),paused,'The background must yield to the media player');
      await page.evaluate(() => document.body.classList.remove('media-viewer-open'));
      await page.waitForFunction(old => window.sample() && window.sample() !== old,paused);
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.waitForTimeout(300);
      const still = await page.evaluate(() => window.sample());
      assert.ok(still);
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.sample()),still);
      await page.evaluate(() => {
        document.querySelector('canvas').style.width = '320px';
        window.dispatchEvent(new Event('resize'));
        window.stopScene();
      });
      await page.waitForTimeout(170);
      assert.equal(page.workers().length,0);
      assert.equal(await page.evaluate(() => window.resizes),1);
      await page.close();
    });
  }
});

test('cancelling a fallback switch immediately never allocates or repaints the old sky', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  await page.setContent('<style>canvas{width:100vw;height:100vh}</style><canvas></canvas>');
  await page.addScriptTag({content:script});
  const painted = await page.evaluate(async () => {
    window.Worker = undefined;
    const canvas = document.querySelector('canvas');
    const stop = TaktAurora.mount(canvas,{wallpaper:true});
    stop();
    await new Promise(resolve => setTimeout(resolve,150));
    return [canvas.width,canvas.hasAttribute('data-painted')];
  });
  assert.deepEqual(painted,[300,false]);
});

test('phone wallpaper responds to motion and ignores pointer coordinates',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:true,viewport:{width:320,height:620}});
  await page.setContent('<html data-native-platform="android"><canvas></canvas></html>');
  await page.addScriptTag({content:script.replace('dx += (tx-dx)*follow;', 'window.target=[tx,ty]; dx += (tx-dx)*follow;')});
  await page.evaluate(()=>{
    window.stopSky=TaktAurora.mount(document.querySelector('canvas'),{input:window,wallpaper:true});
    window.dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch',isPrimary:true,clientX:240,clientY:70}));
  });
  await page.waitForFunction(()=>window.target);
  assert.deepEqual(await page.evaluate(()=>window.target),[0,0]);
  await page.evaluate(()=>{
    for (const x of [0,2]) window.dispatchEvent(Object.assign(new Event('devicemotion'),{accelerationIncludingGravity:{x,y:1,z:8}}));
  });
  await page.waitForFunction(()=>window.target[0]>.1,null,{timeout:4000});
  await page.evaluate(()=>window.stopSky());
});

test('chat interaction yields the wallpaper renderer until scrolling or typing settles', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:480,height:320}});
  await page.setContent('<canvas></canvas><div class="message-area"></div><div class="composer"><input></div>');
  await page.addScriptTag({content:script});
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    window.paints = 0;
    const ctx = canvas.getContext('2d');
    const draw = ctx.drawImage.bind(ctx);
    ctx.drawImage = (...args) => { window.paints++; return draw(...args); };
    window.stopScene = TaktAurora.mount(canvas, {input:window, wallpaper:true});
  });
  await page.waitForFunction(() => window.paints > 0);
  for (const [selector,event] of [['.message-area','scroll'],['.composer input','input']]) {
    const count = await page.evaluate(async ([selector,event]) => {
      const target = document.querySelector(selector);
      for (let i=0;i<10;i++) {
        target.dispatchEvent(new Event(event,{bubbles:event!=='scroll'}));
        await new Promise(requestAnimationFrame);
      }
      const start = window.paints;
      for (let i=0;i<10;i++) {
        target.dispatchEvent(new Event(event,{bubbles:event!=='scroll'}));
        await new Promise(requestAnimationFrame);
      }
      return window.paints - start;
    },[selector,event]);
    assert.equal(count, 0);
    await page.waitForFunction(last => window.paints > last, await page.evaluate(()=>window.paints));
  }
  await page.evaluate(()=>window.stopScene());
});

test('a stationary wallpaper sleeps between frames and stops scheduling during typing',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<html data-native-platform="android"><canvas width="150" height="90"></canvas><div class="composer"></div>');
  await page.addScriptTag({content:script});
  const result=await page.evaluate(async ()=>{
    const original=window.requestAnimationFrame;
    let calls=0;
    window.requestAnimationFrame=callback=>{calls++;return original(callback)};
    const stop=TaktAurora.mount(document.querySelector('canvas'),{input:window,wallpaper:true});
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    await wait(4500);
    calls=0;
    await wait(1000);
    const idle=calls;
    document.querySelector('.composer').dispatchEvent(new Event('input'));
    calls=0;
    await wait(220);
    const typing=calls;
    await wait(450);
    const resumed=calls;
    stop();
    calls=0;
    await wait(200);
    return {idle,typing,resumed,stopped:calls};
  });
  assert.ok(result.idle>0 && result.idle<=12,JSON.stringify(result));
  assert.ok(result.typing<=1 && result.resumed>result.typing,JSON.stringify(result));
  assert.equal(result.stopped,0);
});
