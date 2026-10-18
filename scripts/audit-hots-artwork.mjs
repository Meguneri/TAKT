import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';
const root=process.cwd(),catalog=JSON.parse(await readFile('static/packs/hots/catalog.json','utf8'));
const output=resolve('output/ui-audit',`hots-artwork-${Date.now()}`);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
try {
 const page=await browser.newPage({viewport:{width:1440,height:1500},deviceScaleFactor:1});
 await page.route('http://hots-artwork.test/**',async route=>{
  const name=new URL(route.request().url()).pathname.slice(1);
  assert.ok(/^stickers-(?:v1|heroes-v2-0[1-7])\.svg$/.test(name));
  await route.fulfill({contentType:'image/svg+xml',headers:{'access-control-allow-origin':'*'},body:await readFile(resolve(root,'static/packs/hots',name))});
 });
 await page.setContent(`<style>*{box-sizing:border-box}body{margin:0;background:#171321;color:#eee5fa;font:13px Arial}h1{margin:24px;font-size:25px}main{display:grid;grid-template-columns:repeat(10,144px)}figure{margin:0;display:grid;justify-items:center;padding:6px;border:1px solid #30283e}img{width:128px;height:128px;object-fit:contain;background:repeating-conic-gradient(#251e30 0 25%,#201a29 0 50%) 0/16px 16px}figcaption{height:32px;display:grid;place-items:center;text-align:center}</style><h1>Такт · 90 героев Heroes of the Storm</h1><main>${catalog.heroes.map(hero=>`<figure><img crossorigin="anonymous" src="http://hots-artwork.test/${hero.stickerPack||'stickers-v1.svg'}#${hero.id}" alt="${hero.en}"><figcaption>${hero.ru}</figcaption></figure>`).join('')}</main>`);
 await page.evaluate(()=>Promise.all([...document.images].map(image=>image.decode())));
 const alphas=await page.evaluate(()=>[...document.images].map(image=>{
  const canvas=document.createElement('canvas');canvas.width=128;canvas.height=128;const context=canvas.getContext('2d');context.drawImage(image,0,0,128,128);
  const pixels=context.getImageData(0,0,128,128).data;let clear=0,ink=0;
  for(let index=3;index<pixels.length;index+=4){if(pixels[index]===0)clear++;if(pixels[index]>32)ink++;}
  return {hero:image.alt,clear,ink};
 }));
 for(const result of alphas){assert.ok(result.clear>500,JSON.stringify(result));assert.ok(result.ink>1500,JSON.stringify(result));}
 await page.screenshot({path:resolve(output,'all-stickers.png'),fullPage:true});
 await writeFile(resolve(output,'report.json'),JSON.stringify({passed:true,stickers:alphas},null,2));
 console.log(JSON.stringify({passed:true,output,stickers:alphas.length}));
}finally{await browser.close();}
