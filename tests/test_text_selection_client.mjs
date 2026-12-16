import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test, {before, after} from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const script=readFileSync(new URL('../static/js/text-formatting.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
let sharedBrowser;
before(async()=>{sharedBrowser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true,timeout:20000});});
after(async()=>{await sharedBrowser?.close();});
const selectionTest=(title,body)=>test(title,{timeout:45000},async context=>{
  const abort=()=>{void sharedBrowser?.close().catch(()=>{});};
  context.signal.addEventListener('abort',abort,{once:true});
  try {await body();} finally {context.signal.removeEventListener('abort',abort);}
});
const androidAgent='Mozilla/5.0 (Linux; Android 14; Test) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

async function fixture(browser,{mobile=false,native=false,inline=false,keyboard=false}={}) {
  const context=await browser.newContext({viewport:{width:mobile?390:1280,height:844},isMobile:mobile,hasTouch:mobile,userAgent:mobile?androidAgent:undefined});
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent(`<html${native?' data-app-shell="native" data-native-platform="android"':''}><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}
    body{margin:0;min-height:844px}form.selection-fixture{position:fixed;left:20px;right:20px;${keyboard?'top:260px':'bottom:20px'};margin:0}
    .selection-fixture textarea{box-sizing:border-box;display:block;width:100%;height:70px;padding:12px;font:16px/24px monospace;resize:none}
  </style><form class="selection-fixture"${inline?' data-inline-message-editor':''}><div class="composer-row"><textarea aria-label="Редактор"></textarea></div></form><input aria-label="Пароль" type="password"></html>`);
  if(keyboard)await page.evaluate(()=>{
    const viewport=new EventTarget();Object.assign(viewport,{width:390,height:360,offsetTop:80,offsetLeft:0,scale:1});
    Object.defineProperty(window,'visualViewport',{configurable:true,value:viewport});
  });
  await page.addScriptTag({content:script});
  await page.evaluate(()=>{
    window.ownerKey='1:10';window.editorEvents={cancel:0,submit:0,changes:0};
    const input=document.querySelector('textarea'),form=input.closest('form');
    TaktTextFormatting.bind(input,{owner:()=>window.ownerKey,onChange:()=>window.editorEvents.changes++});
    form.addEventListener('submit',event=>{event.preventDefault();window.editorEvents.submit++;});
    input.addEventListener('keydown',event=>{
      if(event.key==='Escape'){window.editorEvents.cancel++;event.preventDefault();}
      if(event.key==='Enter'&&!event.shiftKey){window.editorEvents.submit++;event.preventDefault();}
    });
  });
  return {context,page,input:page.locator('textarea')};
}

async function select(input,start,end) {
  await input.focus();
  await input.evaluate((node,{start,end})=>{
    node.setSelectionRange(start,end);node.dispatchEvent(new Event('select',{bubbles:true}));
    document.dispatchEvent(new Event('selectionchange'));
    // Finish the user's selection gesture; queued programmatic selection
    // notifications alone must not reopen a dismissed touch menu.
    node.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:matchMedia('(pointer: coarse)').matches?'touch':'mouse'}));
  },{start,end});
}

async function openContext(page,input) {
  // A real right-click inside the selected word must retain its exact range.
  await input.click({button:'right',position:{x:106,y:24}});
  await page.locator('[data-text-format-context]').waitFor({state:'visible'});
}

selectionTest('desktop selection context formats only the selected substring and keeps native undo',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser);
    assert.equal(await page.locator('.text-formatting-toggle').count(),0,'The composer has no permanent Aa control');
    await input.fill('начало СЛОВО конец');await select(input,7,12);await openContext(page,input);
    assert.deepEqual(await input.evaluate(node=>[node.selectionStart,node.selectionEnd]),[7,12]);
    await page.locator('[data-formatting-submenu]').click();await page.locator('[data-text-format="bold"]').click();
    assert.equal(await input.inputValue(),'начало **СЛОВО** конец');
    assert.equal(await input.evaluate(node=>document.activeElement===node),true);
    await page.keyboard.press('ControlOrMeta+Z');assert.equal(await input.inputValue(),'начало СЛОВО конец');
    assert.equal(await page.locator('[data-text-format-context]:visible').count(),0);
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('selection-menu Escape and keyboard activation never cancel or submit the inline edit',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{inline:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);
    await page.keyboard.press('Shift+F10');await page.locator('[data-text-format-context]').waitFor({state:'visible'});
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-text-format-context]:visible').count(),0);
    assert.deepEqual(await page.evaluate(()=>({cancel:editorEvents.cancel,submit:editorEvents.submit})),{cancel:0,submit:0});
    await select(input,7,12);await openContext(page,input);await page.locator('[data-formatting-submenu]').click();
    await page.locator('[data-text-format="underline"]').focus();await page.keyboard.press('Enter');
    assert.equal(await input.inputValue(),'начало __СЛОВО__ конец');
    assert.deepEqual(await page.evaluate(()=>({cancel:editorEvents.cancel,submit:editorEvents.submit})),{cancel:0,submit:0});
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('native selection snapshots reject changed owners, reset sessions and remote draft replacements',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true,native:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);
    assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    await page.evaluate(()=>window.ownerKey='2:10');
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('bold')),false);
    assert.equal(await input.inputValue(),'начало СЛОВО конец');
    assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    await page.evaluate(()=>TaktTextFormatting.reset());
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('bold')),false);
    await select(input,7,12);assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    await input.evaluate(node=>{node.value='Обновлённый черновик';});
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('bold')),false);
    assert.equal(await input.inputValue(),'Обновлённый черновик');
    await page.getByLabel('Пароль').fill('password');await page.getByLabel('Пароль').focus();
    assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),false);
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('a delayed link dialog cannot format text in another account',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser);
    await input.fill('начало СЛОВО конец');await select(input,7,12);await openContext(page,input);
    await page.locator('[data-formatting-submenu]').click();await page.locator('[data-text-format="link"]').click();
    const dialog=page.locator('.text-format-link-dialog');await dialog.waitFor({state:'visible'});
    await dialog.locator('input[type="url"]').fill('https://example.com');await page.evaluate(()=>window.ownerKey='2:10');
    await dialog.locator('button[type="submit"]').click();assert.equal(await input.inputValue(),'начало СЛОВО конец');
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('mobile browser formatting follows text selection within the visual keyboard viewport',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true,keyboard:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);
    const menu=page.locator('[data-text-format-context]');await menu.waitFor({state:'visible'});
    assert.equal(await page.locator('.text-formatting-toggle').count(),0);
    await page.locator('[data-formatting-submenu]').click();
    const geometry=await menu.evaluate(node=>{const r=node.getBoundingClientRect(),v=window.visualViewport;return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,viewportTop:v.offsetTop,viewportBottom:v.offsetTop+v.height,width:v.width};});
    assert.ok(geometry.left>=0&&geometry.right<=geometry.width+1,JSON.stringify(geometry));
    assert.ok(geometry.top>=geometry.viewportTop-1&&geometry.bottom<=geometry.viewportBottom+1,JSON.stringify(geometry));
    await page.locator('[data-text-format="underline"]').click();assert.equal(await input.inputValue(),'начало __СЛОВО__ конец');
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('native Android selection keeps its ActionMode without a duplicate browser formatting popup',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true,native:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);await page.waitForTimeout(250);
    assert.equal(await page.locator('[data-text-format-context]:visible').count(),0);
    assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('bold')),true);
    assert.equal(await input.inputValue(),'начало **СЛОВО** конец');
    assert.equal(await page.locator('[data-text-format-context]:visible').count(),0);
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('formatting labels and shortcuts stay readable at 200 percent text size',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true,keyboard:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);
    const menu=page.locator('[data-text-format-context]');await menu.waitFor({state:'visible'});await page.locator('[data-formatting-submenu]').click();
    const layout=await menu.evaluate(node=>{
      const elements=[node,...node.querySelectorAll('*')],sizes=elements.map(item=>parseFloat(getComputedStyle(item).fontSize));
      elements.forEach((item,index)=>item.style.setProperty('font-size',`${sizes[index]*2}px`,'important'));
      window.dispatchEvent(new Event('resize'));
      const visible=[...node.querySelectorAll('button')].filter(button=>button.getBoundingClientRect().height);
      return {scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,clipped:visible.filter(button=>button.scrollWidth>button.clientWidth+1).map(button=>button.textContent)};
    });
    assert.ok(layout.scrollWidth<=layout.clientWidth+1,JSON.stringify(layout));assert.deepEqual(layout.clipped,[]);
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('editing menu preserves cut, copy, paste and undo on the exact inline selection',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{inline:true});
    await page.evaluate(()=>{
      window.clipboardText='';const nativeExec=document.execCommand.bind(document);
      document.execCommand=(command,...args)=>command==='copy'?false:nativeExec(command,...args);
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.clipboardText=text;},readText:async()=>window.clipboardText}});
    });
    await input.fill('начало СЛОВО конец');await select(input,7,12);await openContext(page,input);
    await page.getByRole('menuitem',{name:'Копировать Ctrl+C',exact:true}).click();assert.equal(await page.evaluate(()=>window.clipboardText),'СЛОВО');
    await select(input,7,12);await openContext(page,input);await page.getByRole('menuitem',{name:'Вырезать Ctrl+X',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('textarea').value==='начало  конец');
    await page.keyboard.press('ControlOrMeta+Z');assert.equal(await input.inputValue(),'начало СЛОВО конец');
    await page.evaluate(()=>window.clipboardText='НОВОЕ');await select(input,7,12);await openContext(page,input);
    await page.getByRole('menuitem',{name:'Вставить Ctrl+V',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('textarea').value==='начало НОВОЕ конец');
    assert.deepEqual(await page.evaluate(()=>({cancel:editorEvents.cancel,submit:editorEvents.submit})),{cancel:0,submit:0});
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('asynchronous clipboard reads cannot paste into another owner or reset session',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{inline:true});
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:()=>new Promise(resolve=>window.finishClipboard=resolve)}}));
    await input.fill('начало СЛОВО конец');
    for(const invalidation of ['owner','reset']) {
      await select(input,7,12);await openContext(page,input);await page.getByRole('menuitem',{name:'Вставить Ctrl+V',exact:true}).click();
      await page.waitForFunction(()=>typeof window.finishClipboard==='function');
      await page.evaluate(invalidation=>{
        if(invalidation==='owner')window.ownerKey='2:20';else TaktTextFormatting.reset();
        window.finishClipboard('НЕ ВСТАВЛЯТЬ');window.finishClipboard=null;
      },invalidation);
      await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
      assert.equal(await input.inputValue(),'начало СЛОВО конец');
    }
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('the mobile formatting list can scroll with a finger while preserving the selected text',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true,keyboard:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);
    const menu=page.locator('[data-text-format-context]');await menu.waitFor({state:'visible'});await page.locator('[data-formatting-submenu]').click();
    const bounds=await menu.boundingBox(),session=await context.newCDPSession(page);
    const x=bounds.x+bounds.width/2,from=bounds.y+bounds.height-25,to=bounds.y+25;
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:from}]});
    for(let step=1;step<=8;step++) {
      await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:from+(to-from)*step/8}]});
      await page.waitForTimeout(16);
    }
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForFunction(()=>document.querySelector('[data-text-format-context]').scrollTop>10);
    assert.deepEqual(await input.evaluate(node=>[node.selectionStart,node.selectionEnd]),[7,12]);
    assert.equal(await input.inputValue(),'начало СЛОВО конец');
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('the mobile selection affordance never steals ordinary Space or IME candidate keys',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true});
    await input.fill('начало СЛОВО конец');await select(input,7,12);
    await page.locator('[data-formatting-submenu]').waitFor({state:'visible'});
    await page.keyboard.press('Space');
    assert.equal(await input.inputValue(),'начало   конец');
    assert.equal(await page.locator('[data-text-format-context]:visible').count(),0);
    for(const mode of ['isComposing','legacy229']) {
      await input.fill('начало СЛОВО конец');await select(input,7,12);
      await page.locator('[data-formatting-submenu]').waitFor({state:'visible'});
      const candidate=await input.evaluate((node,mode)=>{
        const event=new KeyboardEvent('keydown',{key:'ArrowDown',code:'ArrowDown',isComposing:mode==='isComposing',bubbles:true,cancelable:true});
        if(mode==='legacy229')Object.defineProperty(event,'keyCode',{value:229});
        node.dispatchEvent(event);
        return {prevented:event.defaultPrevented,focused:document.activeElement===node,selection:[node.selectionStart,node.selectionEnd]};
      },mode);
      assert.deepEqual(candidate,{prevented:false,focused:true,selection:[7,12]},mode);
      assert.equal(await input.inputValue(),'начало СЛОВО конец');
      assert.equal(await page.locator('[data-text-format-context]:visible').count(),0);
    }
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});

selectionTest('a delayed mobile selection menu is invalidated by reset, owner or remote text changes',async()=>{
  const browser=sharedBrowser;
  try {
    const {context,page,input}=await fixture(browser,{mobile:true});
    // Keep driver latency outside the 140ms menu delay on busy CI hosts.
    const now = new Date('2026-01-01T00:00:00Z');
    await page.clock.install({time:now});
    await page.clock.pauseAt(new Date(now.getTime()+60000));
    for(const change of ['reset','owner','remote']) {
      await input.fill('начало СЛОВО конец');await select(input,7,12);
      await page.clock.runFor(30);
      await page.evaluate(change=>{
        if(change==='reset')TaktTextFormatting.reset();
        else if(change==='owner')window.ownerKey+=':new';
        else document.querySelector('textarea').value='Другой удалённый черновик';
        // A queued notification for the original selection can arrive late.
        document.dispatchEvent(new Event('selectionchange'));
      },change);
      await page.clock.runFor(200);
      assert.equal(await page.locator('[data-text-format-context]:visible').count(),0,change);
    }
    await context.close();
  } finally {for(const context of browser.contexts())await context.close();}
});
