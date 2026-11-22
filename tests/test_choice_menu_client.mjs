import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const code=source.slice(source.indexOf('// Keep form controls as the source of truth'),source.indexOf('// End themed choices'));
test('themed choices preserve forms, disabled options, dynamic values and keyboard cancellation on desktop and mobile',async()=>{
 const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 try {for(const width of [1280,390]){
 const page=await browser.newPage({viewport:{width,height:844},hasTouch:width===390,isMobile:width===390});
 await page.setContent('<dialog id="parent"><form><label>Quality <select name="quality"><option value="auto">Auto</option><option value="high">High</option><option value="blocked" disabled>Blocked</option></select></label><button type="button">Other</button></form></dialog>');
 await page.evaluate(()=>{document.querySelector('#parent').showModal();window.changes=0;document.querySelector('select').addEventListener('change',()=>window.changes++);});
 await page.addScriptTag({content:code});
 await page.locator('select').click();await page.locator('.app-choice-dialog[open]').waitFor();
 assert.equal(await page.locator('.app-choice-list button').last().isDisabled(),true);
 await page.locator('.app-choice-list').getByRole('option',{name:'High',exact:true}).click();
 // The native dialog close event is asynchronous. Reopen only once the
 // previous picker has actually left the top layer, as a user would see it.
 await page.waitForFunction(()=>!document.querySelector('.app-choice-dialog'));
 assert.equal(await page.locator('select').inputValue(),'high');assert.equal(await page.evaluate(()=>changes),1);
 await page.locator('select').focus();await page.keyboard.press('Enter');
 await page.evaluate(()=>{const option=new Option('New','new');document.querySelector('select').append(option);});
 await page.locator('.app-choice-list').getByRole('option',{name:'New',exact:true}).waitFor();
 await page.keyboard.press('End');await page.keyboard.press('Enter');
 await page.waitForFunction(()=>!document.querySelector('.app-choice-dialog'));
 assert.equal(await page.evaluate(()=>new FormData(document.querySelector('form')).get('quality')),'new');
 await page.locator('select').click();await page.keyboard.press('Escape');
 await page.waitForFunction(()=>!document.querySelector('.app-choice-dialog'));
 assert.equal(await page.locator('#parent').getAttribute('open'),'');assert.equal(await page.locator('select').inputValue(),'new');
 assert.equal(await page.evaluate(()=>changes),2);
 await page.close();
 }}finally{await browser.close();}
});
