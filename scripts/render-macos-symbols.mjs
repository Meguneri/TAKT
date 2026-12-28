// Reuse the exact outlines already shipped by Takt. The installed app draws
// template images via SwiftUI and never reads the HTML or runs JavaScript.
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const html = await readFile(new URL('../templates/messenger.html',import.meta.url),'utf8');
const defs = html.match(/<defs><linearGradient id="takt-status-mark-top".*?<\/defs>/)?.[0];
assert.ok(defs);
const symbols = [...html.matchAll(/<symbol id="icon-([a-z0-9-]+)" viewBox="([0-9 ]+)">([\s\S]*?)<\/symbol>/g)];
assert.ok(symbols.length >= 50);
const keys = symbols.map(m => m[1]);
assert.equal(new Set(keys).size,keys.length);
const png = new URL('../macOS/Resources/takt-symbols.png',import.meta.url);
const browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
try {
  const page = await browser.newPage();
  const pixels = await page.evaluate(async sources => {
    const canvas = document.createElement('canvas');
    canvas.width = 128*8;
    canvas.height = 128*Math.ceil(sources.length/8);
    const ctx = canvas.getContext('2d');
    for (let i=0;i<sources.length;i++) {
      const icon = new Image();
      icon.src = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(sources[i]);
      await icon.decode();
      const x = i%8*128, y = Math.floor(i/8)*128;
      ctx.drawImage(icon,x,y);
      if (!ctx.getImageData(x,y,128,128).data.some((v,n) => n%4===3 && v)) throw Error('Empty icon ' + i);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  },symbols.map(([,name,box,body]) => '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="' +
    box + '" color="black" fill="none" stroke="' + (name === 'takt-mark' ? 'none' : 'currentColor') +
    '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + defs + body + '</svg>'));
  await writeFile(png,Buffer.from(pixels,'base64'));
  await writeFile(new URL('takt-symbols.json',png),JSON.stringify(keys)+'\n');
  console.log(keys.length,'Takt icons');
} finally {
  await browser.close();
}
