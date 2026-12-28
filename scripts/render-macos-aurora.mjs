// Regenerate with the same local renderer as the web app. No remote content,
// WebView, JavaScript or browser is used by the installed macOS client.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';

const resource = name => new URL('../macOS/Resources/' + name, import.meta.url);
const source = await readFile(new URL('../static/js/aurora-scene.js', import.meta.url), 'utf8');
const expose = (input,pattern,replacement) => {
  assert.equal(input.split(pattern).length, 2, 'Check native Aurora export hook: ' + pattern);
  return input.replace(pattern, replacement);
};
const layerSource = expose(expose(source,
  'globalThis.TaktAurora = {mount, paintStill};', 'globalThis.exportScene = {paintStill, sky, forest, view, starSprites, stars};'),
  'return (ctx, time, dx, dy) => {', 'globalThis.starsForMac = points; return (ctx, time, dx, dy) => {');
const browser = await chromium.launch({executablePath: resolveAuditBrowser(),headless:true});
try {
  const page = await browser.newPage();
  await page.addScriptTag({content:layerSource});
  const layers = await page.evaluate(async () => {
    const art = globalThis.exportScene;
    // Include the full 2120-unit field; the Mac crops around the original
    // view centre for each window size. Do not stretch the forest to fit.
    const v = art.view(3180,1536);
    const still = document.createElement('canvas');
    still.width = v.w;
    still.height = v.h;
    await art.paintStill(still);
    art.stars(v);
    return {
      images: {
        'aurora-desktop.webp': still.toDataURL('image/webp',.98),
        'aurora-sky.webp': art.sky(v).toDataURL('image/webp',.94),
        'aurora-forest.webp': art.forest(v).toDataURL('image/webp',.98),
        'aurora-atlas.png': art.starSprites().toDataURL('image/png')
      },
      points: globalThis.starsForMac.flatMap(s => [
        s.x/v.sx+v.left, s.y/v.sy, s.size/v.unit, s.phase, s.frequency, s.distance/v.unit, s.color, s.type
      ])
    };
  });
  assert.ok(layers.points.length > 1600*8 && layers.points.every(Number.isFinite));
  assert.equal(layers.points.length%8,0);
  const points = Buffer.alloc(layers.points.length*4);
  layers.points.forEach((x,i) => points.writeFloatLE(x,i*4));
  await writeFile(resource('aurora-stars.bin'),points);
  for (const [name,url] of Object.entries(layers.images)) {
    assert.ok(url.startsWith('data:image/' + name.split('.').pop() + ';base64,'));
    const bytes = Buffer.from(url.split(',')[1],'base64');
    await writeFile(resource(name),bytes);
    console.log(name,bytes.length);
  }
  console.log('Stars',points.length/32);
} finally {
  await browser.close();
}
