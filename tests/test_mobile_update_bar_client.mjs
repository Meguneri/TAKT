import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path,import.meta.url),'utf8');
const html = read('templates/messenger.html');
const icons = html.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const rail = html.match(/<aside class="nav-rail"[\s\S]*?<\/aside>/)[0].replaceAll(/src="[^"]+"/g,'');
const panel = html.match(/<section class="list-panel"[\s\S]*?<\/section>/)[0];
test('Android update strip sits between scrollable chats and navigation and collapses when current', async t => {
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  await page.setContent(`<!doctype html><html lang="ru" data-app-shell="native" data-native-platform="android" data-theme="dark"
    style="--takt-native-safe-top:28px;--takt-native-safe-bottom:24px;--takt-navigation-height:76px">
    <meta name="viewport" content="width=device-width,initial-scale=1"><style>${read('static/css/messenger.css')}</style>
    <body>${icons}<div class="messenger-app"><div class="app-shell">${rail}${panel}</div></div></body></html>`);
  await page.evaluate(()=>{
    document.querySelector('[data-mobile-update-slot]').prepend(document.querySelector('[data-update-banner]'));
    document.querySelector('[data-update-banner]').hidden=false;
    document.querySelector('.inbox-list').innerHTML='<div style="height:2200px"></div>';
  });
  for(const [width,height,theme] of [[390,844,'dark'],[320,640,'light'],[844,390,'dark']]){
    await page.setViewportSize({width,height});
    const m=await page.evaluate(async theme=>{
      document.documentElement.dataset.theme=theme;
      const app=document.querySelector('.messenger-app'), rail=app.querySelector('.nav-rail');
      document.documentElement.style.setProperty('--takt-navigation-height',rail.offsetHeight+'px');
      const list=app.querySelector('.inbox-list'),banner=app.querySelector('[data-update-banner]');
      banner.hidden=false;
      const button=banner.querySelector('button');
      const b=button.getBoundingClientRect(),l=list.getBoundingClientRect(),n=rail.getBoundingClientRect();
      const taps=[b.left+4,b.right-4].every(x=>document.elementFromPoint(x,b.top+b.height/2)?.closest('button')===button);
      banner.hidden=true;
      const reclaimed=list.getBoundingClientRect().height-l.height;
      banner.hidden=false;
      app.classList.add('chat-open');
      const inChat=getComputedStyle(button).visibility;
      app.classList.remove('chat-open');
      return {width:b.width,height:b.height,gap:n.top-b.bottom,overlap:l.bottom-b.top,taps,reclaimed,inChat};
    },theme);
    assert.ok(m.width>=width-40 && m.width<=width-16 && m.height>=44 && m.height<=54,JSON.stringify(m));
    assert.ok(m.gap>=4 && m.gap<=14 && m.overlap<=0 && m.taps && m.reclaimed>=44,JSON.stringify(m));
    assert.equal(m.inChat,'hidden');
  }
});

test('windowed header icons stay centered at fractional display scales with or without badges', async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for(const deviceScaleFactor of [1,1.25,1.5]){
    const page=await browser.newPage({deviceScaleFactor,reducedMotion:'reduce'});
    await page.setContent(`<!doctype html><html data-app-shell="native" data-native-platform="windows" data-theme="dark" data-theme-variant="aurora">
      <style>${read('static/css/messenger.css')}</style><body>${icons}<div class="messenger-app"><div class="app-shell">${rail}${panel}</div></div></body></html>`);
    for(const width of [900,1240,1440,1920]){
      await page.setViewportSize({width,height:760});
      const errors=await page.evaluate(()=>{
        const list=document.querySelector('.list-header-actions');
        const badge=list.querySelector('b');
        const offsets=[];
        for(const hidden of [true,false]){
          badge.hidden=hidden;badge.textContent='15';
          for(const button of list.querySelectorAll('button')){
            const a=button.getBoundingClientRect(),b=button.querySelector('svg').getBoundingClientRect();
            offsets.push([button.ariaLabel,b.x+b.width/2-a.x-a.width/2,b.y+b.height/2-a.y-a.height/2]);
          }
        }
        return offsets.filter(([,x,y])=>Math.abs(x)>.25||Math.abs(y)>.25);
      });
      if(process.env.TAKT_SHOTS && width===900 && deviceScaleFactor===1.5){
        await page.locator('.list-header-actions b').evaluate(el=>el.hidden=true);
        const {x,y,width:w,height:h}=await page.locator('.list-header-actions').boundingBox();
        await page.screenshot({path:process.env.TAKT_SHOTS+'/icons.png',clip:{x:x-9,y:y-8,width:w+18,height:h+16}});
      }
      assert.deepEqual(errors,[],String(width)+' @ '+deviceScaleFactor);
    }
    await page.close();
  }
});
