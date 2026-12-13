import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/messenger-motion.js',import.meta.url),'utf8');
const brandSource=readFileSync(new URL('../scripts/takt-brand.mjs',import.meta.url),'utf8');
const iconGenerator=readFileSync(new URL('../scripts/generate-icons.mjs',import.meta.url),'utf8');
test('sidebar retains the original animated vector at its final size without blur or rescaling',()=>{
  assert.match(brandSource,/shape-rendering="geometricPrecision"/);
  assert.match(brandSource,/C44\.2 25\.62 25\.8 31\.93 15\.2 35\.55/);
  assert.match(brandSource,/C19\.8 38\.38 38\.2 32\.07 48\.8 28\.45/);
  assert.match(iconGenerator,/const samples = 8;/);
  const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
  const rules = Array.from(css.matchAll(/\.brand-mark \.takt-brand\s*\{([^}]+)\}/g), m => m[1]);
  assert.equal(rules.length, 1);
  assert.match(rules[0], /width: 100%; height: 100%/);
  assert.doesNotMatch(rules[0], /blur\(|scale\(|backface-visibility/);
  assert.match(css,/\.brand-icon \{[^}]*width: 32px; height: 32px/);
  assert.match(css,/\.brand-icon, \.brand-mark img \{ width: 40px; height: 40px/);
  assert.match(css,/\.brand-icon \{ width: 44px; height: 44px/);
});
test('Windows rail has a smooth, narrow diagonal at 150% and keeps the two-part message animation', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1920, height: 1024}, deviceScaleFactor: 1.5, reducedMotion: 'no-preference'});
    const template = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
    const brand = template.match(/<a class="brand-mark"[\s\S]*?<\/a>/)[0];
    const png = readFileSync(new URL('../static/icons/app-icon-192.png', import.meta.url));
    const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
    const mount = async src => {
      const link = brand.replace(/\{\{ url_for\('static', filename='icons\/app-icon-192\.png'\) \}\}\?v=__RELEASE_VERSION__/, src);
      await page.setContent('<!doctype html><html data-app-shell="native" data-native-platform="windows" data-theme="dark" data-theme-variant="cosmos">'
        + '<style>' + css + '</style><body><main class="messenger-app"><div class="app-shell"><nav class="nav-rail">' + link + '</nav></div></main></body></html>');
      await page.addScriptTag({content: source});
      await page.evaluate(() => {
        for (const effect of document.getAnimations()) {
          if (Number.isFinite(effect.effect.getComputedTiming().endTime)) effect.finish();
        }
        window.motion = TaktMessengerMotion({app: document.body, motionPreference: matchMedia('(prefers-reduced-motion: reduce)')});
      });
    };
    await mount('data:image/png;base64,' + png.toString('base64'));
    const icon = page.locator('.brand-icon');
    const svg = icon.locator('svg');
    const still = icon.locator('img');
    const box = await icon.boundingBox();
    assert.equal(box.width, 40);
    const shot = await page.screenshot({clip: box});
    const edge = await page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      // Sample the central half of the two diagonals, excluding the round corners.
      // In Cosmos the blue channel is ~58 in the gap and >200 inside either band.
      const pixels = ctx.getImageData(15, 17, 30, 26).data;
      const shades = new Set();
      let partial = 0;
      for (let i = 2; i < pixels.length; i += 4) {
        if (pixels[i] <= 76 || pixels[i] >= 190) continue;
        shades.add(pixels[i] >> 3);
        partial++;
      }
      return {shades: shades.size, partial};
    }, shot.toString('base64'));
    assert.ok(edge.shades >= 9, 'too few intermediate edge tones: ' + JSON.stringify(edge));
    assert.ok(edge.partial <= 65, 'edge spreads over too many pixels: ' + JSON.stringify(edge));
    assert.equal(await still.isVisible(), true);
    assert.equal(await svg.isVisible(), false);
    await page.evaluate(() => window.motion.animateBrandMessage());
    assert.equal(await svg.isVisible(), true);
    assert.equal(await still.isVisible(), false);
    assert.deepEqual(await svg.locator('path').evaluateAll(parts => parts.map(p => getComputedStyle(p).animationName)),
      ['takt-meeting-ask', 'takt-meeting-answer']);
    await still.waitFor({state: 'visible', timeout: 4000});
    assert.deepEqual(await icon.boundingBox(), box);
    await mount('data:image/png;base64,AAAA');
    assert.equal(await svg.isVisible(), true, 'failed download must leave the vector visible');
    assert.equal(await still.isVisible(), false);
  } finally { await browser.close(); }
});
test('Windows ICO exposes a full-resolution first entry for Tauri and retains native small sizes',()=>{
  const ico=readFileSync(new URL('../src-tauri/icons/icon.ico',import.meta.url));
  assert.equal(ico.readUInt16LE(2),1);
  const sizes=Array.from({length:ico.readUInt16LE(4)},(_,i)=>{
    const offset=6+i*16,size=ico[offset]||256;
    const pngOffset=ico.readUInt32LE(offset+12);
    assert.equal(ico.readUInt32BE(pngOffset+16),size);
    assert.equal(ico.readUInt32BE(pngOffset+20),size);
    return size;
  });
  assert.equal(sizes[0],256);
  assert.deepEqual([...sizes].sort((a,b)=>a-b),[16,24,32,48,64,128,256]);
});
test('brand feedback coalesces incoming bursts and stops on backgrounding',()=>{
  const classes=new Set();let callback,schedules=0;
  const mark={classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)}};
  const context=vm.createContext({
    app:{querySelector:()=>mark,classList:{toggle(){}}},document:{hidden:false},
    motionPreference:{matches:false},window:{setTimeout:fn=>{callback=fn;schedules++;return schedules;},clearTimeout(){}},
  });
  vm.runInContext(source + 'globalThis.api = window.TaktMessengerMotion(globalThis);',context);
  context.api.animateBrandMessage();context.api.animateBrandMessage();assert.equal(schedules,1);assert.ok(classes.has('is-message'));
  callback();assert.equal(classes.size,0);
  context.api.animateBrandMessage();context.document.hidden=true;context.api.syncBrandVisibility();assert.equal(classes.size,0);
  context.api.animateBrandMessage();assert.equal(schedules,2);
  context.document.hidden=false;context.motionPreference.matches=true;context.api.animateBrandMessage();assert.equal(schedules,2);
});
