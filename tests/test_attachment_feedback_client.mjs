import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
test('opening the Android gallery gives feedback immediately, dispatches once and clears on cancel or selection', async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const menu=read('templates/messenger.html').match(/<div class="attachment-popover"[\s\S]*?<\/div>(?=\s*<section class="media-picker")/)[0];
  assert.match(menu,/data-compression-preset/);
  await page.setContent(`<html data-app-shell="native" data-native-platform="android"><body><main>${menu}<input type="file" multiple hidden></main></body></html>`);
  await page.addScriptTag({content:read('static/js/messenger-interactions.js')});
  await page.evaluate(()=>{
    const app=document.querySelector('main'), attachmentPopover=app.querySelector('.attachment-popover');
    const fileInput=app.querySelector('[type=file]');
    window.openings=[];
    fileInput.addEventListener('click',e=>{e.preventDefault();window.openings.push([fileInput.accept,fileInput.dataset.asFile]);});
    document.addEventListener('click',e=>{if(!attachmentPopover.contains(e.target))attachmentPopover.hidden=true;});
    TaktMessengerInteractions({app,attachmentPopover,fileInput,tr:ru=>ru,handleAction(){},handleMessageTap(){},
      handleComposerAttachmentClick(){},handleMediaPickerClick(){},dismissMobileKeyboard(){}}).bindMessengerInteractions();
  });
  for(const [kind,done] of [['photo','cancel'],['file','change']]){
    const result=await page.evaluate(kind=>{
      const menu=document.querySelector('.attachment-popover'), btn=menu.querySelector('[data-attachment='+kind+']');
      menu.hidden=false;
      btn.click();btn.click();
      return [!menu.hidden,btn.getAttribute('aria-busy'),window.openings.splice(0)];
    },kind);
    assert.deepEqual(result,[true,'true',[[kind==='photo'?'image/*,video/*':'',String(kind==='file')]]]);
    await page.locator('[type=file]').dispatchEvent(done);
    assert.ok(await page.locator('.attachment-popover').isHidden());
    assert.equal(await page.locator('button[aria-busy=true]').count(),0);
  }
});
