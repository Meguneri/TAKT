import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const template=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const transport=readFileSync(new URL('../native-shell/native-transport.js',import.meta.url),'utf8');
const previousStartup=`const image=document.querySelector('[data-cosmos-panorama]');
  image.sizes=image.dataset.cosmosSizes;image.srcset=image.dataset.cosmosSrcset;image.src=image.dataset.cosmosSrc;window.auditMainStarted=true;`;

test('Windows update restart paints the saved sky while the new client or native transport is still starting',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const native of [false,true]) {
      const context=await browser.newContext({viewport:{width:1280,height:820},serviceWorkers:'block'});
      await context.addInitScript(()=>{
        window.__TAURI__={core:{invoke:command=>command==='native_transport_token'?new Promise(()=>{}):Promise.resolve()}};
      });
      const requests=[];
      let version='previous',releaseMain;
      await context.route('http://takt.test/**',async route=>{
        const url=new URL(route.request().url());
        if(url.pathname==='/') {
          let html=template.replaceAll('__RELEASE_VERSION__',version).replace('__APP_SHELL_ATTRIBUTE__',native?' data-app-shell="native"':'')
            .replace(/\{\{ url_for\('static', filename='([^']+)'\) \}\}/g,'/static/$1').replace(/\{\{ url_for\('messenger'\) \}\}/g,'/');
          // Use the real Windows transport on the new launch. Its token can be
          // delayed by native session/storage startup independently of the sky.
          if(native&&version==='next')html=html.replace(/<script defer src="\/static\/js\/messenger\.js[^>]+><\/script>/,'<script defer src="/native-transport.js"></script>');
          return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
        }
        if(url.pathname==='/native-transport.js')return route.fulfill({contentType:'text/javascript',body:transport});
        if(url.pathname==='/static/js/messenger.js') {
          if(version==='previous')return route.fulfill({contentType:'text/javascript',body:previousStartup});
          await new Promise(resolve=>{releaseMain=resolve;});
          return route.fulfill({contentType:'text/javascript',body:'window.auditMainStarted=true;'}).catch(()=>{});
        }
        if(/cosmos-real-sky/.test(url.pathname))requests.push(url.pathname);
        if(url.pathname.startsWith('/static/')) {
          const type=url.pathname.endsWith('.css')?'text/css':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.jpg')?'image/jpeg':url.pathname.endsWith('.webp')?'image/webp':url.pathname.endsWith('.svg')?'image/svg+xml':'application/octet-stream';
          return route.fulfill({contentType:type,body:readFileSync(new URL(`..${url.pathname}`,import.meta.url))});
        }
        return route.abort();
      });
      const page=await context.newPage();
      // Save the user's choice once, then keep the same origin/storage through
      // replacement of the installed document. Do not reseed it on the restart.
      await page.goto('http://takt.test/');
      await page.evaluate(()=>{localStorage.setItem('takt.theme','cosmos');localStorage.setItem('takt.message-color','rose');});
      await page.reload();
      await page.waitForFunction(()=>document.querySelector('[data-cosmos-panorama]').naturalWidth>0);
      const before=await page.locator('[data-cosmos-panorama]').evaluate(image=>({source:image.currentSrc,filter:getComputedStyle(image).filter,fit:getComputedStyle(image).objectFit,position:getComputedStyle(image).objectPosition}));
      version='next';requests.length=0;
      try {
        await page.reload({waitUntil:'commit'});
        await page.waitForFunction(()=>{
          const image=document.querySelector('[data-cosmos-panorama]');
          return image?.complete&&image.naturalWidth>0;
        },null,{timeout:process.env.TAKT_SLOW_CI === '1' ? 30000 : 2500});
        const restored=await page.evaluate(()=>{
          const image=document.querySelector('[data-cosmos-panorama]');
          const style=getComputedStyle(image),background=getComputedStyle(image.parentElement);
          return {started:Boolean(window.auditMainStarted),theme:document.documentElement.dataset.themeVariant,color:document.documentElement.dataset.messageColor,
            source:image.currentSrc,filter:style.filter,fit:style.objectFit,position:style.objectPosition,visible:background.visibility,opacity:background.opacity};
        });
        assert.equal(restored.started,false,'Background readiness must not wait for the main client');
        assert.equal(restored.theme,'cosmos');assert.equal(restored.color,'rose');
        for(const key of ['source','filter','fit','position'])assert.equal(restored[key],before[key],key);
        assert.equal(restored.visible,'visible');assert.equal(restored.opacity,'1');
        assert.equal(requests.length,1,'Preload and early image must share one responsive source');
      } finally {releaseMain?.();await context.close();}
    }
  } finally {await browser.close();}
});
