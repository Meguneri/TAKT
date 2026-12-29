import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const html = read('templates/messenger.html');
const menu = html.match(/<div class="attachment-popover"[\s\S]*?<\/div>(?=\s*<section class="media-picker")/)[0];
const input = html.match(/<input type="file"[^>]*data-file-input[^>]*>/)[0];

test('an OS picker result belongs to its user, conversation and login across backgrounding', {timeout:45000}, async t => {
  const bindings = read('static/js/messenger-bindings.js').match(/window\.TaktComposerInput\(\{[\s\S]*?\}\);/)[0];
  assert.match(bindings,/\bgetSessionGeneration\b/);
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const phone of [true,false]) {
    const page = await browser.newPage({viewport:{width:phone?360:1280,height:740},hasTouch:phone,isMobile:phone});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<!doctype html><html data-native-platform="${phone?'android':'windows'}">
      <body><main>${menu}<textarea></textarea>${input}</main></body></html>`);
    for (const name of ['composer-input', 'messenger-interactions']) {
      await page.addScriptTag({content:read('static/js/'+name+'.js')});
    }
    await page.evaluate(() => {
      const app=document.querySelector('main'), fileInput=app.querySelector('[data-file-input]');
      const owner=window.owner={user:2, chat:7, generation:1};
      window.staged=[]; window.openings=0;
      fileInput.addEventListener('click', event => { event.preventDefault(); window.openings++; });
      const deps = {
        app, fileInput, tr: ru => ru, attachmentPopover: app.querySelector('.attachment-popover'),
        messageInput: app.querySelector('textarea'), readCompression: () => false,
        getChatId: () => owner.chat, getUserId: () => owner.user, getSessionGeneration: () => owner.generation,
        handleAction(){}, handleMessageTap(){}, handleComposerAttachmentClick(){}, handleMediaPickerClick(){}, handleMediaPickerKey(){},
        dismissMobileKeyboard(){}, showToast(){},
        stageComposerFiles(files, {asFile}) { window.staged.push([owner.chat,asFile,files.length]); },
      };
      window.TaktMessengerInteractions(deps).bindMessengerInteractions();
      window.TaktComposerInput(deps).bindComposerInput();
    });
    const file = page.locator('[data-file-input]');
    const choose = async () => {
      await file.setInputFiles({name:'photo.jpg',mimeType:'image/jpeg',buffer:Buffer.from('sample')});
      assert.equal(await file.inputValue(),'');
      return page.evaluate(() => window.staged.splice(0));
    };
    const open = async kind => {
      await page.evaluate(() => { document.querySelector('.attachment-popover').hidden=false; });
      const button = page.locator('[data-attachment="'+kind+'"]');
      if (phone) await button.tap(); else await button.press('Enter');
      assert.equal(await page.evaluate(() => {const n=window.openings; window.openings=0; return n;}),1);
      // A system gallery may blur the WebView and end the busy indicator long before change.
      await page.evaluate(() => { window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('visibilitychange')); });
    };
    assert.deepEqual(await choose(),[[7,false,1]],'change without an input click');
    for (const field of ['chat','user','generation']) {
      await open('photo');
      await page.evaluate(field => { window.owner[field]++; },field);
      assert.deepEqual(await choose(),[],field+' changed while the picker was open');
    }
    await open('photo');
    await file.dispatchEvent('cancel');
    await page.evaluate(() => { window.owner.chat++; });
    assert.deepEqual(await choose(),[[9,false,1]],'cancel releases the old owner');
    await open('file');
    await file.evaluate(input => { input.dataset.asFile='false'; });
    assert.deepEqual(await choose(),[[9,true,1]],'same owner, original file mode');
    await open('photo');
    assert.deepEqual(await choose(),[[9,false,1]],'same owner, photo mode');
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
