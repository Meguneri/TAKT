import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const html = read('templates/messenger.html');
const menu = html.match(/<div class="attachment-popover"[\s\S]*?<\/div>(?=\s*<section class="media-picker")/)[0];
const input = html.match(/<input type="file"[^>]*data-file-input[^>]*>/)[0];

test('photo defaults stay folded in the phone picker and remain directly accessible on desktop', async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:320,height:568},hasTouch:true,isMobile:true});
  p.setDefaultTimeout(4000);
  await p.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <main><button data-action="attach">Attach</button>${menu}<textarea></textarea>${input}</main>`);
  await p.addStyleTag({content:read('static/css/messenger.css')});
  await p.addScriptTag({content:read('static/js/composer-input.js')});
  await p.evaluate(()=>{
    const app=document.querySelector('main'), find=selector=>app.querySelector(selector);
    const noop=()=>{};
    let enabled=true;
    TaktComposerInput({
      app, tr:ru=>ru, fileInput:find('[data-file-input]'),messageInput:find('textarea'),
      compressUploadsInput:find('[data-compress-uploads]'),mobileLayoutPreference:matchMedia('(max-width:820px)'),
      readCompression:()=>enabled,setCompression:value=>{enabled=value;},getChatId:()=>1,composerDraftAttachments:()=>[],
      warmComposerImages:noop,syncComposerAttachmentCount:noop,
    }).bindComposerInput();
    find('[data-action="attach"]').onclick=()=>{const box=find('[data-attachment-popover]');box.hidden=!box.hidden;};
  });
  const open=p.locator('[data-action="attach"]'),defaults=p.locator('.attachment-defaults summary');
  const preset=p.locator('[data-compression-preset]'),toggle=p.locator('.attachment-compression > span');
  await open.tap();
  assert.equal(await preset.isVisible(),false);
  assert.equal(await toggle.isVisible(),false);
  assert.match(await defaults.innerText(),/SD/);
  await defaults.tap();
  await preset.selectOption('detail');
  await toggle.tap();
  assert.match(await defaults.innerText(),/HD/);
  await open.tap();await open.tap();
  assert.equal(await toggle.isVisible(),false);
  await p.setViewportSize({width:1280,height:800});
  await toggle.waitFor();
  assert.equal(await defaults.isVisible(),false);
  await toggle.click();
  assert.equal(await preset.inputValue(),'detail');
  await p.setViewportSize({width:320,height:568});
  await defaults.waitFor();
  assert.equal(await preset.isVisible(),false);
  assert.match(await defaults.innerText(),/SD/);
});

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
        mobileLayoutPreference:matchMedia('(max-width:820px)'),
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
