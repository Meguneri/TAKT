import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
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
