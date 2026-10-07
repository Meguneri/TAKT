import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd();
const source=readFileSync(resolve(root,'native-shell/native-transport.js'),'utf8');
const policy=source.slice(source.indexOf('  if (/Android'),source.indexOf('  const fail ='));
const browser=await chromium.launch({executablePath:resolveAuditBrowser(root),headless:true});
const result=[];
try {
  for(const platform of ['Android','Windows']) {
    const context=await browser.newContext({userAgent:platform});
    let frames=0;
    await context.route('https://frame.invalid/**',async route=>{frames++;await route.fulfill({contentType:'text/html',body:'isolated frame'});});
    const page=await context.newPage();
    await page.setContent('<html><head></head><body><video></video></body></html>');
    await page.addScriptTag({content:policy});
    await page.evaluate(()=>{const frame=document.createElement('iframe');frame.src='https://frame.invalid/isolated';document.body.append(frame);});
    if(platform==='Windows') await page.waitForFunction(()=>document.querySelector('iframe').contentWindow!==null && document.querySelector('iframe').getAttribute('src'));
    await page.waitForTimeout(400);
    assert.equal(frames,platform==='Android'?0:1);
    assert.equal(await page.locator('video').count(),1,'Native media is retained');
    result.push({platform,thirdPartyRequests:frames,passed:true});
    await context.close();
  }
}finally{await browser.close();}
const output=resolve(root,'output/ui-audit',`native-frame-policy-${Date.now()}`);
mkdirSync(output,{recursive:true});writeFileSync(resolve(output,'report.json'),JSON.stringify(result,null,2));
console.log(resolve(output,'report.json'));
