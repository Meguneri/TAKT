import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const modulePath=new URL('../static/js/list-panel-resize.js',import.meta.url);
const template=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const header=template.match(/<header class="list-header"[\s\S]*?<\/header>/)[0];

test('list width is resizable, bounded, remembered and absent from mobile; history and vertical list scrolling survive',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const platform of ['web','windows','macos']) {
      const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.route('http://panel.test/**',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
      await page.goto('http://panel.test/');
      const mount=async()=>{
        await page.setContent(`<html data-theme="dark" data-app-shell="${platform==='web'?'web':'native'}" data-native-platform="${platform}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><main class="messenger-app" id="messenger-app"><div class="app-shell"><nav class="nav-rail"></nav><section class="list-panel" aria-label="Чаты">${header}<div class="inbox-list">${Array.from({length:25},(_,i)=>`<article class="view-card" tabindex="0"><div class="avatar">А</div><div class="view-card-copy"><div class="view-card-heading"><strong>ОченьДлинноеИмя${'А'.repeat(80)}</strong><time>15:19</time></div><span>Текст сообщения</span></div><button class="view-card-menu-button">…</button></article>`).join('')}</div></section><section class="chat-panel"><div class="message-area"><p>История сохранена</p></div><div class="composer"><textarea>Черновик сохранён</textarea></div></section></div></main></html>`);
        if(existsSync(modulePath)) {
          await page.addScriptTag({path:modulePath.pathname.replace(/^\/(\w:)/,'$1')});
          await page.evaluate(()=>window.TaktListPanelResize({app:document.querySelector('main'),mobileLayoutPreference:matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)'),tr:ru=>ru}));
        }
        await page.waitForTimeout(60);
      };
      await mount();
      const handle=page.locator('[data-list-resizer]'),panel=page.locator('.list-panel');
      assert.equal(await handle.count(),1,'Desktop needs an accessible resize handle');
      const width=async()=>Math.round((await panel.boundingBox()).width);
      const expectWidth=async expected=>{
        await page.waitForFunction(value=>Math.round(document.querySelector('.list-panel').getBoundingClientRect().width)===value,expected,{timeout:4000});
        assert.equal(await width(),expected);
      };
      const original=await width();
      const drag=async delta=>{const box=await handle.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+100);await page.mouse.down();await page.mouse.move(box.x+box.width/2+delta,box.y+100,{steps:8});await page.mouse.up();await page.waitForTimeout(60);};
      await drag(140);assert.ok(Math.abs(await width()-original-140)<=2);
      const enlarged=await width();
      assert.equal(await page.evaluate(()=>Number(localStorage.getItem('takt.chat-list-width.v1'))),enlarged,'Save width on release');
      await mount();await expectWidth(enlarged);
      await handle.focus();await page.keyboard.press('ArrowLeft');await expectWidth(enlarged-16);
      await page.keyboard.press('End');await expectWidth(Number(await handle.getAttribute('aria-valuemax')));
      const maximum=await width();await drag(900);assert.equal(await width(),maximum,'Cannot cover the conversation');
      assert.equal(await page.locator('.is-list-resizing').count(),0,'Releasing outside the window must finish resizing');
      await handle.focus();await page.keyboard.press('Home');await expectWidth(Number(await handle.getAttribute('aria-valuemin')));
      const minimum=await width();
      const box=await handle.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+100);await page.mouse.down();await page.mouse.move(box.x+100,box.y+100);await page.keyboard.press('Escape');await page.mouse.up();await expectWidth(minimum);
      await handle.dblclick();await expectWidth(original);
      await drag(140);await expectWidth(enlarged);
      await page.setViewportSize({width:900,height:800});
      await page.waitForFunction(()=>document.querySelector('.chat-panel').getBoundingClientRect().width>=399,null,{timeout:4000});
      assert.ok(await page.locator('.chat-panel').evaluate(n=>n.getBoundingClientRect().width)>=399);
      const geometry=await page.evaluate(()=>{const n=document.querySelector('.inbox-list');n.scrollTop=500;return {x:n.scrollWidth-n.clientWidth,y:n.scrollTop,overflow:getComputedStyle(n).overflowX,body:document.documentElement.scrollWidth-innerWidth};});
      assert.ok(geometry.x<=1&&geometry.body<=1,JSON.stringify(geometry));assert.equal(geometry.overflow,'hidden');assert.ok(geometry.y>0);
      assert.equal(await page.locator('textarea').inputValue(),'Черновик сохранён');
      assert.equal(await page.locator('.message-area p').textContent(),'История сохранена');
      if(platform!=='macos') {
        await page.setViewportSize({width:390,height:844});
        await handle.waitFor({state:'hidden',timeout:4000});
        await page.waitForFunction(()=>document.querySelector('.list-panel').getBoundingClientRect().width>=380,null,{timeout:4000});
        assert.equal(await handle.isVisible(),false);
        assert.ok(await width()>=380,'Mobile keeps its full-width list');
        await page.setViewportSize({width:1280,height:800});await expectWidth(enlarged);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {await browser.close();}
});
