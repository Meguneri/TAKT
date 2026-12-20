import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../'+path, import.meta.url),'utf8');

test('Android disables WebView page zoom without intercepting media gestures', () => {
  const activity = read('src-tauri/gen/android/app/src/main/java/chat/meguneri/takt/MainActivity.kt');
  const init = activity.slice(activity.indexOf('override fun onWebViewCreate'));
  assert.ok(init.includes('webView.settings.setSupportZoom(false)'));
  assert.ok(init.includes('webView.settings.builtInZoomControls = false'));
  assert.ok(!init.includes('setOnTouchListener'));
});

test('phone pinch keeps the Android chat list at scale 1 while the web page stays zoomable', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const native of [false,true]) {
    const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await page.setContent(`<html ${native?'data-app-shell="native" data-native-platform="android"':''}>
      ${read('templates/messenger.html').match(/<meta name="viewport"[^>]+>/)[0]}
      <style>${read('static/css/messenger.css')}</style>
      <body><div class="messenger-app"><div class="app-shell"><aside class="list-panel">
      <div class="inbox-list"><article class="view-card">Чат</article></div></aside></div></div></body></html>`);
    const session = await page.context().newCDPSession(page);
    await page.locator('.view-card').waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const move = (type, distance) => session.send('Input.dispatchTouchEvent',{type,
      touchPoints:distance?[{id:1,x:180-distance,y:290},{id:2,x:180+distance,y:290}]:[]});
    await move('touchStart',35);
    for (let d=45;d<145;d+=10) await move('touchMove',d);
    await move('touchEnd',0);
    await page.waitForTimeout(250);
    const scale=await page.evaluate(()=>visualViewport.scale);
    if (native) assert.equal(scale,1);
    else assert.ok(scale>1.1,'Browser control must respond to pinch');
    await page.close();
  }
});
