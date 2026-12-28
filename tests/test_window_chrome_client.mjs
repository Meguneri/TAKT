import {setAppearanceMedia} from '../scripts/audit-appearance-media.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
import {settleAuditLayout} from '../scripts/audit-layout-settled.mjs';
const source=readFileSync(new URL('../native-shell/native-transport.js',import.meta.url),'utf8');
const pageHtml=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');

test('Windows window controls are restricted to the bundled main window',()=>{
  const capability=JSON.parse(readFileSync(new URL('../src-tauri/capabilities/local-windows-chrome.json',import.meta.url),'utf8'));
  assert.equal(capability.local,true);assert.deepEqual(capability.platforms,['windows']);assert.deepEqual(capability.windows,['main']);assert.equal(capability.remote,undefined);
  const rust=readFileSync(new URL('../src-tauri/src/lib.rs',import.meta.url),'utf8');
  assert.match(rust,/window\.label\(\) != "main"/);assert.match(rust,/"minimize" => window\.minimize\(\)/);assert.match(rust,/"close" => window\.close\(\)/);
});

test('integrated Windows bar preserves controls, dragging region and browser/macOS layout isolation',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:820}});
    const bar=pageHtml.match(/<div class="windows-titlebar"[\s\S]+?<\/div>\s*<\/div>/)[0];
    await page.setContent(`<html data-app-shell="native" data-native-platform="windows" data-theme="dark"><style>${css}</style>${bar}<div class="messenger-app"><div class="app-shell"></div></div></html>`);
    const from=source.indexOf("    if (document.documentElement.dataset.nativePlatform === 'windows')"),to=source.indexOf("    const token = await invoke('native_transport_token');",from);
    await page.addScriptTag({content:`window.commands=[];const invoke=async(command,args)=>window.commands.push([command,args.action]);${source.slice(from,to)}`});
    assert.equal(await page.locator('.windows-titlebar').evaluate(node=>node.getBoundingClientRect().height),34);
    assert.equal(await page.locator('.messenger-app').evaluate(node=>node.getBoundingClientRect().top),34);
    for(const action of ['minimize','maximize','close'])await page.locator(`[data-window-control="${action}"]`).click();
    await page.locator('.windows-titlebar > span').dblclick();
    assert.deepEqual(await page.evaluate(()=>window.commands),[['native_window_control','minimize'],['native_window_control','maximize'],['native_window_control','close'],['native_window_control','maximize']]);
    assert.equal(await page.locator('.windows-titlebar').getAttribute('data-tauri-drag-region'),'');
    await page.evaluate(()=>{const dialog=document.createElement('dialog');dialog.id='first-modal';dialog.innerHTML='<div class="dialog-shell">Профиль</div>';document.body.append(dialog);dialog.showModal();});
    await page.locator('[data-window-control="minimize"]').click();assert.equal(await page.locator('.windows-titlebar').evaluate(node=>node.parentElement.id),'first-modal');assert.equal(await page.locator('.windows-titlebar').evaluate(node=>node.getBoundingClientRect().top),0);
    await page.evaluate(()=>{const dialog=document.createElement('dialog');dialog.id='second-modal';dialog.innerHTML='<div class="dialog-shell">Медиа</div>';document.body.prepend(dialog);dialog.showModal();});
    await page.locator('[data-window-control="maximize"]').click();assert.equal(await page.locator('.windows-titlebar').evaluate(node=>node.parentElement.id),'second-modal');
    await page.evaluate(()=>{const dialog=document.querySelector('#second-modal');dialog.close();dialog.remove();});await page.locator('[data-window-control="close"]').click();assert.equal(await page.locator('.windows-titlebar').evaluate(node=>node.parentElement.id),'first-modal');
    await page.evaluate(()=>document.querySelector('#first-modal').close());await page.waitForFunction(()=>document.querySelector('.windows-titlebar').parentElement===document.body);
    await page.evaluate(()=>document.documentElement.dataset.nativePlatform='macos');assert.equal(await page.locator('.windows-titlebar').isVisible(),false);
    await page.evaluate(()=>{delete document.documentElement.dataset.appShell;delete document.documentElement.dataset.nativePlatform;});assert.equal(await page.locator('.messenger-app').evaluate(node=>node.getBoundingClientRect().top),0);
  }finally{await browser.close();}
});

test('Windows chrome never covers media, fullscreen or short-window dialog actions',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const bar=pageHtml.match(/<div class="windows-titlebar"[\s\S]+?<\/div>\s*<\/div>/)[0];
  const viewer=pageHtml.match(/<dialog class="media-viewer"[\s\S]+?<\/dialog>/)[0];
  const from=source.indexOf("    if (document.documentElement.dataset.nativePlatform === 'windows')"),to=source.indexOf("    const token = await invoke('native_transport_token');",from);
  try {
    for(const [width,height] of [[1280,820],[1280,420],[390,844]]) {
      const page=await browser.newPage({viewport:{width,height}});
      await page.setContent(`<html data-app-shell="native" data-native-platform="windows" data-theme="dark" data-theme-variant="cosmos"><style>${css}</style>${bar}<div class="messenger-app"><div class="app-shell"></div></div>${viewer}<dialog class="youtube-dialog is-app-fullscreen"><section class="dialog-shell youtube-shell"><header class="dialog-header"><h2>YouTube</h2><button type="button" id="youtube-close">Закрыть</button></header></section></dialog><dialog id="tall-dialog"><section class="dialog-shell" style="height:100dvh"><header class="dialog-header"><h2>Настройки</h2><button type="button" id="settings-close">Закрыть</button></header></section></dialog></html>`);
      await page.addScriptTag({content:`window.commands=[];window.clicked=[];document.addEventListener('click',event=>{if(event.target.closest('[data-viewer-download]'))window.clicked.push('download');});const invoke=async(command,args)=>window.commands.push([command,args.action]);${source.slice(from,to)}`});
      for(const [selector,video] of [['.media-viewer',false],['.media-viewer',true],['.youtube-dialog',false],['#tall-dialog',false]]) {
        await page.locator(selector).evaluate((dialog,video)=>{dialog.classList.toggle('is-video-viewer',video);dialog.showModal();},video);
        await settleAuditLayout(code=>page.evaluate(code));
        const state=await page.locator(selector).evaluate(dialog=>{
          const bar=document.querySelector('.windows-titlebar').getBoundingClientRect();
          const actions=[...dialog.querySelectorAll('.media-viewer-actions > :not([hidden]), .dialog-header > button')].filter(node=>node.getClientRects().length>0).map(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom,hit:node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};});
          return {barBottom:bar.bottom,actions};
        });
        assert.ok(state.actions.length>0);
        assert.ok(state.actions.every(action=>action.top>=state.barBottom&&action.bottom<=height&&action.hit),`${width}x${height} ${selector}: ${JSON.stringify(state)}`);
        if(video){
          const playback=await page.locator(selector).evaluate(dialog=>{
            dialog.querySelector('[data-media-viewer-image]').hidden=true;
            for(const selector of ['[data-media-viewer-video]','[data-viewer-video-play]','[data-media-viewer-video-controls]'])dialog.querySelector(selector).hidden=false;
            const stage=dialog.querySelector('[data-media-viewer-stage]'),play=dialog.querySelector('[data-viewer-video-play]'),r=play.getBoundingClientRect();
            return {height:parseFloat(getComputedStyle(stage).height),viewport:dialog.getBoundingClientRect().height,playHit:play.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
          });
          assert.ok(playback.height>=playback.viewport-1&&playback.playHit,`${width}x${height}: full video stage and central play remain available: ${JSON.stringify(playback)}`);
        }
        await page.locator('[data-window-control="minimize"]').click();
        await page.locator(selector).evaluate(dialog=>{dialog.close();dialog.classList.remove('is-video-viewer');});
        await settleAuditLayout(code=>page.evaluate(code));
      }
      await page.locator('.media-viewer').evaluate(dialog=>dialog.showModal());await page.locator('[data-viewer-download]').click();assert.deepEqual(await page.evaluate(()=>window.clicked),['download']);
      await page.locator('.media-viewer').evaluate(dialog=>dialog.close());
      const style=await page.locator('.windows-titlebar').evaluate(node=>({background:getComputedStyle(node).backgroundColor,border:getComputedStyle(node).borderBottomWidth,blur:getComputedStyle(node).backdropFilter}));
      assert.deepEqual(style,{background:'rgba(0, 0, 0, 0)',border:'0px',blur:'none'},'The window controls share the app wallpaper without a separate opaque band');
      await page.close();
    }
  } finally {await browser.close();}
});

test('narrow fullscreen YouTube keeps its close action visible and clickable on every platform',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const platform of ['windows','macos','android','browser']) {
      const page=await browser.newPage({viewport:{width:390,height:844}});
      const attributes=platform==='browser'?'':`data-app-shell="native" data-native-platform="${platform}"`;
      await page.setContent(`<html ${attributes}><style>${css}</style><dialog class="youtube-dialog is-app-fullscreen"><section class="dialog-shell youtube-shell"><header class="dialog-header"><h2>YouTube</h2><button type="button">Закрыть</button></header></section></dialog></html>`);
      await page.locator('dialog').evaluate(dialog=>dialog.showModal());
      await settleAuditLayout(code=>page.evaluate(code));
      const bounds=await page.locator('button').evaluate(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,hit:node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};});
      assert.ok(bounds.top>=(platform==='windows'?34:0)&&bounds.bottom<=844&&bounds.left>=0&&bounds.right<=390&&bounds.hit,`${platform}: ${JSON.stringify(bounds)}`);
      await page.locator('button').click();await page.close();
    }
  } finally {await browser.close();}
});

test('Windows inset follows the visible viewport and leaves browser, Android and macOS untouched',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const bar=pageHtml.match(/<div class="windows-titlebar"[\s\S]+?<\/div>\s*<\/div>/)[0];
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setContent(`<html data-app-shell="native" data-native-platform="windows"><style>${css}</style>${bar}<div class="messenger-app chat-open"><div class="app-shell"><section class="chat-panel"><header class="chat-header">Чат</header></section></div></div><dialog class="peer-profile-dialog"><section class="dialog-shell peer-profile-shell"><header class="dialog-header"><button>Закрыть профиль</button></header></section></dialog><div class="message-youtube-player is-app-fullscreen"><details class="message-video-menu"><summary>Полный экран</summary></details></div></html>`);
    await page.evaluate(()=>{document.documentElement.style.setProperty('--takt-viewport-height','500px');});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const appBounds=await page.locator('.messenger-app').evaluate(node=>({bottom:node.getBoundingClientRect().bottom,top:node.getBoundingClientRect().top,height:getComputedStyle(node).height,inset:getComputedStyle(document.documentElement).getPropertyValue('--takt-window-chrome-height'),viewport:getComputedStyle(node).getPropertyValue('--takt-viewport-height')}));
    assert.equal(appBounds.bottom,500,`A narrow Windows window preserves the visible keyboard viewport: ${JSON.stringify(appBounds)}`);
    assert.equal(await page.locator('.chat-header').evaluate(node=>node.getBoundingClientRect().top),34,'The chat does not apply the window inset a second time');
    const inline=await page.locator('.message-youtube-player').evaluate(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom};});assert.deepEqual(inline,{top:34,bottom:844});
    await page.locator('.peer-profile-dialog').evaluate(dialog=>dialog.showModal());
    const profile=await page.locator('.peer-profile-shell').evaluate(node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom};});assert.ok(profile.top>=34&&profile.bottom<=844,JSON.stringify(profile));
    await page.locator('.peer-profile-dialog').evaluate(dialog=>dialog.close());await page.close();
    for(const platform of ['android','macos','browser']) {
      const isolated=await browser.newPage({viewport:{width:platform==='android'?390:1280,height:844}});
      const attributes=platform==='browser'?'':`data-app-shell="native" data-native-platform="${platform}"`;
      await isolated.setContent(`<html ${attributes}><style>${css}</style>${bar}<dialog class="media-viewer"><section class="media-viewer-shell"><header class="media-viewer-header"><div class="media-viewer-actions"><button>Закрыть</button></div></header></section></dialog></html>`);
      await isolated.locator('dialog').evaluate(dialog=>dialog.showModal());
      assert.equal(await isolated.locator('.windows-titlebar').isVisible(),false);
      const bounds=await isolated.locator('dialog').evaluate(node=>{const r=node.getBoundingClientRect();return {top:r.top,height:r.height,chrome:getComputedStyle(document.documentElement).getPropertyValue('--takt-window-chrome-height')};});
      assert.deepEqual(bounds,{top:0,height:844,chrome:''},platform);await isolated.close();
    }
  } finally {await browser.close();}
});

test('All themes share the Aestryon inset Windows frame with unobstructed controls', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion:'reduce'});
  const body = pageHtml.slice(pageHtml.indexOf('<body>'), pageHtml.lastIndexOf('</body>'))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'');
  await page.setContent(`<html data-app-shell="native" data-native-platform="windows" data-theme="dark">
    <style>${css}</style>${body}</body></html>`);
  await page.locator('.messenger-app').evaluate(el => el.classList.remove('is-booting'));
  for (const theme of ['aestryon','aurora','kda-firestar','cosmos','light','dark','graphite']) {
    // Force the previous layout, then read the next one in the very same
    // frame. The reduced-motion override must not animate layout properties.
    await page.setViewportSize({width:1440, height:780});
    const firstFrame=await page.evaluate(theme=>{
      const top=()=>document.querySelector('.app-shell').getBoundingClientRect().top;
      const root=document.documentElement;
      root.dataset.themeVariant='aestryon';
      const classic=top();
      root.dataset.theme=theme==='light'?'light':'dark';
      root.dataset.themeVariant=theme;
      return {classic,next:top(),ongoing:document.querySelector('.messenger-app').getAnimations().map(a=>a.transitionProperty)};
    },theme);
    assert.ok(firstFrame.classic>=34 && firstFrame.next===firstFrame.classic,theme+' '+JSON.stringify(firstFrame));
    for (const width of [2560,2048,1440,1081,940,821]) {
      await page.setViewportSize({width, height:width>=1800?1114:780});
      for (const empty of [true, false]) {
        await page.locator('.chat-panel').evaluate((el, empty) => el.classList.toggle('has-no-chat', empty),empty);
        const layout = await page.evaluate(empty => {
          const rect = sel => document.querySelector(sel).getBoundingClientRect();
          const controls = rect('.windows-window-controls');
          const drag = rect('.windows-titlebar');
          const previous = rect(empty ? '.art-corner' : '.chat-actions');
          const clickable = [...document.querySelectorAll('[data-window-control]')].every(button => {
            const {x,y,width,height} = button.getBoundingClientRect();
            return width >= 40 && height >= 32 && button.contains(document.elementFromPoint(x+width/2, y+height/2));
          });
          // Tauri drag works only on an actual hit, not on a header obscured by a profile button.
          let room = 0, widest = 0;
          for (let x=Math.ceil(drag.left); x<controls.left && widest < 48; x++) {
            const target = document.elementFromPoint(x, drag.top + drag.height / 2);
            room = target?.hasAttribute('data-tauri-drag-region') ? room + 1 : 0;
            widest = Math.max(widest, room);
          }
          const shell=rect('.app-shell');
          const bounded = empty || ['.message-area','.composer'].every(sel => {
            const style = getComputedStyle(document.querySelector(sel));
            return parseFloat(style.paddingLeft) <= 36 && parseFloat(style.paddingRight) <= 36;
          });
          return {bounded,inset:shell.top>=controls.bottom+6 && shell.left>=(innerWidth>=1800?innerWidth*.038:7) && shell.bottom<innerHeight && parseFloat(getComputedStyle(document.querySelector('.app-shell')).borderRadius)>0, right:controls.right, clear:!previous.height || previous.top>=controls.bottom,
            clickable, draggable:widest >= 48 && drag.y === 0 && drag.height >= 32};
        }, empty);
        assert.deepEqual(layout,{bounded:true,inset:true,right:width,clear:true,clickable:true,draggable:true},[theme,width,empty].join('/'));
      }
    }
  }
});

test('photos and video share a labelled Takt loading ring that clears on ready or error',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  const viewer=pageHtml.match(/<dialog class="media-viewer"[\s\S]+?<\/dialog>/)[0];
  const sprite=pageHtml.match(/<svg class="icon-sprite"[\s\S]+?<\/svg>/)[0];
  await page.setContent(`<meta name="viewport" content="width=device-width"><style>${css}</style>${sprite}${viewer}`);
  await page.locator('.media-viewer').evaluate(d=>d.showModal());
  const stage=page.locator('[data-media-viewer-stage]');
  const status=stage.locator('.media-viewer-loading[role=status]');
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:800});
    for(const video of [false,true]){
      await stage.evaluate((s,video)=>{
        s.closest('dialog').classList.toggle('is-video-viewer',video);
        s.classList.remove('has-error');
        s.classList.add('is-loading');
      },video);
      assert.ok(await status.isVisible());
      assert.match(await status.textContent(),/Загрузка/);
      assert.equal(await stage.evaluate(s=>getComputedStyle(s,'::after').content),'none');
      assert.equal(await status.evaluate(s=>getComputedStyle(s).pointerEvents),'none');
      assert.equal(await status.locator('use').count(),0);
      assert.equal(await status.evaluate(s=>getComputedStyle(s).backgroundColor),'rgba(0, 0, 0, 0)');
      const ring=status.locator('.media-viewer-loading-ring');
      assert.equal(await ring.locator('path').count(),2);
      const opacity=await ring.evaluate(r=>Number(getComputedStyle(r).opacity));
      assert.ok(opacity>=.9 && opacity<1);
      const box=await ring.boundingBox();
      assert.ok(box.width===box.height && box.width<=64);
      assert.equal(await ring.evaluate(r=>getComputedStyle(r).animationName),'none');
      await page.emulateMedia({reducedMotion:'no-preference'});
      assert.equal(await ring.evaluate(r=>getComputedStyle(r).animationName),'viewer-loading-turn');
      await page.emulateMedia({reducedMotion:'reduce'});
      await stage.evaluate(s=>s.classList.remove('is-loading'));
      assert.ok(await status.isHidden());
      await stage.evaluate(s=>s.classList.add('is-loading','has-error'));
      assert.ok(await status.isHidden());
    }
  }
});

test('Windows controls share one glass capsule with independent highlights and full edge targets', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1100, height:700}, reducedMotion:'reduce'});
  await setAppearanceMedia(page, {reducedMotion:'reduce'});
  const bar = pageHtml.match(/<div class="windows-titlebar"[\s\S]+?<\/div>\s*<\/div>/)[0];
  await page.setContent(`<html data-app-shell="native" data-native-platform="windows" data-theme="dark"><style>${css}</style>${bar}</html>`);
  const group = page.locator('.windows-window-controls');
  const buttons = group.locator('button');
  const highlights = () => buttons.evaluateAll(nodes => nodes.map(node => getComputedStyle(node,'::before').backgroundColor));
  const clear = 'rgba(0, 0, 0, 0)';
  for (const theme of ['dark','light']) {
    await page.evaluate(value => document.documentElement.dataset.theme = value,theme);
    await page.mouse.move(100,10);
    const shape = await group.evaluate(node => {
      const glass = getComputedStyle(node,'::before');
      return {
        filter:glass.backdropFilter, radius:parseFloat(glass.borderRadius),
        sizes:[...node.children].map(el => [el.offsetWidth,el.offsetHeight]),
        corner:document.elementFromPoint(innerWidth-1,1)?.closest('button')?.dataset.windowControl,
      };
    });
    assert.match(shape.filter,/blur/);
    assert.ok(shape.radius>=15);
    assert.deepEqual(shape.sizes,[[46,34],[46,34],[46,34]]);
    assert.equal(shape.corner,'close');
    assert.deepEqual(await highlights(),[clear,clear,clear]);
    await buttons.nth(1).hover();
    const normal = await highlights();
    assert.notEqual(normal[1],clear);
    assert.deepEqual([normal[0],normal[2]],[clear,clear]);
    await buttons.last().hover();
    const closing = await highlights();
    assert.deepEqual(closing.slice(0,2),[clear,clear]);
    const [red,green,blue] = closing[2].match(/[0-9]+/g).map(Number);
    assert.ok(red > green*2 && red > blue*2);
  }
  await page.mouse.move(100,10);
  await page.keyboard.press('Tab');
  assert.equal(await buttons.first().evaluate(el => getComputedStyle(el,'::before').outlineStyle),'solid');
  await page.evaluate(() => document.documentElement.dataset.nativePlatform = 'android');
  assert.equal(await group.isVisible(),false);
});

test('the Windows caption stays quiet on each surface and restores contrast for focus and accessibility',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  const bar=pageHtml.match(/<div class="windows-titlebar"[\s\S]+?<\/div>\s*<\/div>/)[0];
  try {
    const page=await browser.newPage();
    for (const [width,theme] of [[640,'light'],[1440,'dark']]) {
      await page.setViewportSize({width,height:600});
      await page.setContent(`<html data-app-shell="native" data-native-platform="windows" data-theme="${theme}"><style>${css}</style>${bar}</html>`);
      const result=await page.locator('.windows-window-controls').evaluate(node=>{
        const glass=getComputedStyle(node,'::before');
        return [glass.width,glass.height,glass.borderRadius,getComputedStyle(node).color,
          ...Array.from(node.querySelectorAll('button'),b=>[b.offsetWidth,b.offsetHeight])];
      });
      const foreground = theme === 'light' ? 'rgb(34, 46, 67)' : 'rgb(240, 244, 255)';
      assert.deepEqual(result,['134px','32px','999px',foreground,[46,34],[46,34],[46,34]]);
      const caption=page.locator('.windows-window-controls');
      const state=()=>caption.evaluate(node=>{
        const glass=getComputedStyle(node,'::before');
        return {shadow:glass.boxShadow,edge:glass.borderTopColor,
          opacity:[...node.querySelectorAll('svg')].map(icon=>Number(getComputedStyle(icon).opacity))};
      });
      await page.emulateMedia({reducedMotion:'reduce',forcedColors:'none'});
      await page.mouse.move(6,5);
      const idle=await state();
      assert.equal(idle.shadow,'none');
      assert.equal(idle.edge,'rgba(0, 0, 0, 0)');
      assert.ok(idle.opacity.every(alpha=>alpha>=.8 && alpha<.95));
      await caption.locator('button').nth(1).hover();
      assert.deepEqual((await state()).opacity,[idle.opacity[0],1,idle.opacity[2]]);
      await page.mouse.move(6,5);
      await page.keyboard.press('Tab');
      assert.equal((await state()).opacity[0],1);
      await page.emulateMedia({forcedColors:'active'});
      assert.deepEqual((await state()).opacity,[1,1,1]);
      await page.emulateMedia({forcedColors:'none'});
    }
  } finally {await browser.close();}
});
