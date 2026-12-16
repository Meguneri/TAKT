import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test,{before,after} from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const formatting=readFileSync(new URL('../static/js/text-formatting.js',import.meta.url),'utf8');
const rich=readFileSync(new URL('../static/js/rich-editor.js',import.meta.url),'utf8');
const catalog=readFileSync(new URL('../static/js/hots-catalog.js',import.meta.url),'utf8');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});});
after(async()=>{await browser?.close();});
async function fixture({mobile=false,native=false,value=''}={}) {
  const context=await browser.newContext({viewport:{width:mobile?390:1280,height:844},isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage();
  await page.route('**/*',route=>route.abort());
  await page.setContent(`<html${native?' data-app-shell="native" data-native-platform="android"':''}><meta name="viewport" content="width=device-width,initial-scale=1"><style>.takt-rich-editor{white-space:pre-wrap;min-height:100px;padding:12px;font:16px/24px sans-serif}p{margin:0}</style><form><textarea placeholder="Сообщение"></textarea></form>`);
  await page.locator('textarea').evaluate((node,value)=>{node.value=value;},value);
  await page.addScriptTag({content:formatting});await page.addScriptTag({content:catalog});await page.addScriptTag({content:rich});
  await page.evaluate(()=>{window.editor=TaktRichEditor.upgrade(document.querySelector('textarea'));window.controller=TaktTextFormatting.bind(editor,{owner:()=> '1:7'});});
  return {context,page};
}
const state=page=>page.evaluate(()=>({wire:editor.value,plain:editor.plainValue,html:editor.innerHTML,start:editor.selectionStart,end:editor.selectionEnd,direction:editor.selectionDirection,selected:editor.richEditor.selectedText()}));

test('Takt and HoTS emoji keep their artwork and formatting on draft restore, without converting code or unknown names',async()=>{
  const wire='**Привет :takt_panda_wave:** :hots_murky_happy::takt_ghost_hug::takt_gems_heart: :takt_nox_work::takt_spark_comet::takt_pixel_mail: `:takt_ghost_hug:` :takt_unknown_test:';
  const {context,page}=await fixture({mobile:true,native:true,value:wire});
  try {
    const restored=await page.evaluate(()=>{
      const saved=editor.value;editor.value='';editor.value=saved;
      return {wire:editor.value,images:[...editor.querySelectorAll('img[data-takt-emoji]')].map(img=>img.alt),
        code:editor.querySelector('code').textContent,unknown:editor.textContent.endsWith(':takt_unknown_test:')};
    });
    assert.deepEqual(restored,{wire,images:[
      ':takt_panda_wave:',':hots_murky_happy:',':takt_ghost_hug:',':takt_gems_heart:',
      ':takt_nox_work:',':takt_spark_comet:',':takt_pixel_mail:',
    ],code:':takt_ghost_hug:',unknown:true});
  }finally{await context.close();}
});

test('rich composition preserves text dragging while custom emoji cannot become a file drop',async()=>{
  const {context,page}=await fixture({value:'обычный текст :hots_murky_happy:'});
  try {
    const result=await page.evaluate(()=>{
      const drag=target=>{const event=new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()});target.dispatchEvent(event);return event.defaultPrevented;};
      editor.focus();editor.setSelectionRange(0,7);
      return {text:drag(editor.querySelector('p')),emoji:drag(editor.querySelector('img[data-takt-emoji]'))};
    });
    assert.deepEqual(result,{text:false,emoji:true});
  }finally{await context.close();}
});

test('actual rich bundle roundtrips safe wire syntax, nested marks, quotes, code and blank lines',async()=>{
  const {context,page}=await fixture();
  try {
    const cases=[
      ['Привет **жирный** и *курсив*\n__низ__ ~~нет~~ ||тайна||','Привет жирный и курсив\nниз нет тайна'],
      ['***вместе*** и **жирный *курсив* __линия__**','вместе и жирный курсив линия'],
      ['[**ссылка**](https://example.com/a_%28b%29)','ссылка'],
      ['> одна\n> **две**\nпосле','одна\nдве\nпосле'],
      ['```\nconst x = `a`;\nreturn 1;\n```','const x = `a`;\nreturn 1;'],
      ['> ```\n> one `x`\n> two\n> ```','one `x`\ntwo'],
      ['``x ` y``','x ` y'],
      ['\nпервая\n\nпоследняя\n','\nпервая\n\nпоследняя\n'],
    ];
    for(const [wire,plain]of cases) {
      const result=await page.evaluate(wire=>{editor.value=wire;const once=editor.value,html=editor.innerHTML,plain=editor.plainValue;editor.value='';editor.value=once;return {once,twice:editor.value,plain,restored:editor.plainValue,html,restoredHTML:editor.innerHTML};},wire);
      assert.equal(result.plain,plain,wire);assert.equal(result.restored,plain,wire);
      assert.equal(result.twice,result.once,`Stable canonical wire: ${wire}`);
      assert.equal(result.restoredHTML,result.html,`Same rendered result: ${wire}`);
    }
    const emoji=await page.evaluate(()=>{editor.value=':hots_murky_happy:';return {plain:editor.plainValue,wire:editor.value,token:editor.querySelector('img[data-takt-emoji]')?.dataset.taktEmoji};});
    assert.equal(emoji.plain,':hots_murky_happy:');assert.equal(emoji.wire,':hots_murky_happy:');
    assert.equal(emoji.token,':hots_murky_happy:',JSON.stringify(emoji));
  } finally {await context.close();}
});

test('typing and plain insertion preserve literal markup rather than turning it into hidden formatting',async()=>{
  const {context,page}=await fixture();
  try {
    const literal='**literally** [text](https://example.com)\n> quote\n||hidden|| _ ` \\';
    await page.evaluate(text=>editor.richEditor.insertText(text),literal);
    let result=await state(page);assert.equal(result.plain,literal);assert.equal(await page.locator('.takt-rich-editor strong,.takt-rich-editor a,.takt-rich-editor blockquote,.takt-rich-editor [data-spoiler]').count(),0);
    await page.evaluate(()=>{const wire=editor.value;editor.value='';editor.value=wire;});
    result=await state(page);assert.equal(result.plain,literal);assert.equal(await page.locator('.takt-rich-editor strong,.takt-rich-editor a,.takt-rich-editor blockquote,.takt-rich-editor [data-spoiler]').count(),0);
  } finally {await context.close();}
});

test('selection APIs target the exact visible characters through marks, replacements and backwards selection',async()=>{
  const {context,page}=await fixture({value:'left hello right'});
  try {
    await page.evaluate(()=>{editor.focus();editor.setSelectionRange(5,10);editor.richEditor.applyFormat('bold');});
    let result=await state(page);assert.equal(result.wire,'left **hello** right');assert.equal(result.selected,'hello');
    await page.evaluate(()=>{editor.setSelectionRange(7,12,'backward');editor.richEditor.applyFormat('italic');});
    result=await state(page);assert.equal(result.selected,'hello');assert.equal(await page.locator('.takt-rich-editor strong em').textContent(),'hello');
    const ranges=await page.evaluate(()=>editor.domRanges(5,10).map(range=>range.toString()).join(''));assert.equal(ranges,'hello');
    await page.evaluate(()=>editor.setRangeText('new',editor.selectionStart,editor.selectionEnd,'select'));
    result=await state(page);assert.equal(result.plain,'left new right');assert.equal(result.selected,'new');
    await page.evaluate(()=>editor.richEditor.deleteSelection());assert.equal((await state(page)).plain,'left  right');
  } finally {await context.close();}
});

test('all compatible nested formats and multiline code survive draft reload without leaking delimiters',async()=>{
  const {context,page}=await fixture({value:'одна\nдве'});
  try {
    const result=await page.evaluate(()=>{
      for(const kind of ['bold','italic','underline','strike','spoiler','link','quote']){editor.select();editor.richEditor.applyFormat(kind,kind==='link'?'https://example.com':'');}
      const wire=editor.value,plain=editor.plainValue;
      const marks=()=>['strong','em','u','s','[data-spoiler]','a','blockquote'].map(selector=>[...editor.querySelectorAll(selector)].map(node=>node.textContent).join(''));
      const before=marks();editor.value='';editor.value=wire;return {wire,plain,afterPlain:editor.plainValue,before,after:marks()};
    });
    assert.equal(result.plain,'одна\nдве');assert.equal(result.afterPlain,result.plain,JSON.stringify(result));assert.deepEqual(result.after,result.before,JSON.stringify(result));
    const code=await page.evaluate(()=>{editor.value='a `` b\nc';editor.select();editor.richEditor.applyFormat('code');const wire=editor.value,plain=editor.plainValue;editor.value='';editor.value=wire;return {wire,plain,afterPlain:editor.plainValue,code:[...editor.querySelectorAll('code')].map(node=>node.textContent).join(''),pre:editor.querySelectorAll('pre').length};});
    assert.equal(code.afterPlain,code.plain);assert.equal(code.code,code.plain.replace(/\n/g,''));assert.equal(code.pre,0,'Inline code with two backticks must not become a fenced block');
  } finally {await context.close();}
});

test('Undo and Redo edit the current draft but setter and send clearing cannot resurrect previous messages',async()=>{
  const {context,page}=await fixture({value:'draft'});
  try {
    await page.evaluate(()=>{editor.setSelectionRange(editor.value.length,editor.value.length);editor.richEditor.insertText(' new');});
    assert.equal((await state(page)).plain,'draft new');
    assert.equal(await page.evaluate(()=>editor.richEditor.undo()),true);assert.equal((await state(page)).plain,'draft');
    assert.equal(await page.evaluate(()=>editor.richEditor.redo()),true);assert.equal((await state(page)).plain,'draft new');
    await page.evaluate(()=>{editor.value='';});assert.equal(await page.evaluate(()=>editor.richEditor.undo()),false);assert.equal((await state(page)).plain,'');
    await page.evaluate(()=>{editor.richEditor.insertText('unsent');editor.value='another chat';});
    assert.equal(await page.evaluate(()=>editor.richEditor.undo()),false);assert.equal((await state(page)).plain,'another chat');
  } finally {await context.close();}
});

test('same-owner Undo stays available while identical drafts in another chat or account cannot reveal private history',async()=>{
  const {context,page}=await fixture({value:'private draft'});
  try {
    await page.evaluate(()=>{editor.richEditor.setOwner('1:7');editor.select();editor.richEditor.insertText('shared');});
    assert.equal(await page.evaluate(()=>editor.richEditor.setOwner('1:7')),false);
    assert.equal(await page.evaluate(()=>editor.richEditor.undo()),true,'An unchanged owner must retain the current draft history');
    assert.equal((await state(page)).plain,'private draft');
    assert.equal(await page.evaluate(()=>editor.richEditor.redo()),true);
    assert.equal((await state(page)).plain,'shared');
    for(const owner of ['1:8','2:8']) {
      const result=await page.evaluate(owner=>{
        editor.value='private draft';editor.select();editor.richEditor.insertText('shared');editor.setSelectionRange(1,4,'backward');
        const before={wire:editor.value,start:editor.selectionStart,end:editor.selectionEnd,direction:editor.selectionDirection,selected:editor.richEditor.selectedText()},node=editor.firstChild;
        const changed=editor.richEditor.setOwner(owner);editor.value='shared';
        return {before,after:{wire:editor.value,start:editor.selectionStart,end:editor.selectionEnd,direction:editor.selectionDirection,selected:editor.richEditor.selectedText()},changed,sameNode:node===editor.firstChild,undo:editor.richEditor.undo(),redo:editor.richEditor.redo(),plain:editor.plainValue};
      },owner);
      assert.equal(result.changed,true,owner);assert.equal(result.sameNode,true,'Changing owner keeps the current document DOM');
      assert.deepEqual(result.after,result.before,'Changing owner preserves document and selection');
      assert.equal(result.undo,false,owner);assert.equal(result.redo,false,owner);assert.equal(result.plain,'shared');
    }
  } finally {await context.close();}
});

test('an explicit empty clear removes history even when the editor is already empty',async()=>{
  const {context,page}=await fixture({value:'private draft'});
  try {
    await page.evaluate(()=>{editor.select();editor.richEditor.deleteSelection();});
    assert.equal((await state(page)).plain,'');
    assert.equal(await page.evaluate(()=>editor.richEditor.undo()),true,'Deleting all text initially remains undoable');
    assert.equal((await state(page)).plain,'private draft');
    await page.evaluate(()=>{editor.select();editor.richEditor.deleteSelection();editor.value='';});
    assert.equal(await page.evaluate(()=>editor.richEditor.undo()),false);
    assert.equal(await page.evaluate(()=>editor.richEditor.redo()),false);
    assert.equal((await state(page)).plain,'');
  } finally {await context.close();}
});

test('removed editor forms release their view while cached fragments retain selection and Undo until discarded',async()=>{
  const {context,page}=await fixture({value:'draft'});
  try {
    await page.evaluate(()=>{editor.setSelectionRange(editor.value.length,editor.value.length);editor.richEditor.insertText(' new');window.cachedEditor=document.createDocumentFragment();cachedEditor.append(editor.closest('form'));});
    await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
    assert.equal(await page.evaluate(()=>editor.richEditor.destroyed),false,'A cached conversation owns its disconnected editor');
    assert.equal(await page.evaluate(()=>editor.richEditor.undo()),true);
    assert.equal((await state(page)).plain,'draft');
    await page.evaluate(()=>document.body.append(cachedEditor));
    assert.equal(await page.evaluate(()=>editor.richEditor.destroyed),false);
    assert.equal(await page.evaluate(()=>editor.richEditor.redo()),true);
    assert.equal((await state(page)).plain,'draft new');
    await page.evaluate(()=>cachedEditor.append(editor.closest('form')));
    await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
    assert.equal(await page.evaluate(()=>editor.richEditor.destroyed),false);
    await page.evaluate(()=>TaktRichEditor.releaseTree(cachedEditor));
    assert.equal(await page.evaluate(()=>editor.richEditor.destroyed),true,'Evicting the cached conversation releases its document listeners');
    await page.evaluate(()=>{const form=document.createElement('form'),input=document.createElement('textarea');form.append(input);document.body.append(form);window.removedEditor=TaktRichEditor.upgrade(input);form.remove();});
    await page.waitForFunction(()=>removedEditor.richEditor.destroyed);
    assert.equal(await page.evaluate(()=>removedEditor.richEditor.destroyed),true);
  } finally {await context.close();}
});

test('HTML paste keeps allowed styles while active content, arbitrary attributes and unsafe URLs never execute',async()=>{
  const {context,page}=await fixture();
  try {
    await page.evaluate(()=>{window.pasteExecuted=0;editor.richEditor.pasteHTML(`<p onclick="window.pasteExecuted++"><strong>bold</strong> <em>italic</em> <a href="https://example.com" onclick="window.pasteExecuted++">safe</a><a href="javascript:window.pasteExecuted++">bad</a><span style="color:red;position:fixed">plain</span><script>window.pasteExecuted++</script><img src="data:image/png;base64,broken" onerror="window.pasteExecuted++"><iframe srcdoc="<script>parent.pasteExecuted++<\/script>"></iframe></p>`);});
    await page.waitForTimeout(150);
    const result=await page.evaluate(()=>({executed:window.pasteExecuted,plain:editor.plainValue,strong:editor.querySelector('strong')?.textContent,italic:editor.querySelector('em')?.textContent,links:[...editor.querySelectorAll('a')].map(a=>a.href),unsafe:editor.querySelectorAll('script,iframe,img,[onclick],[onerror],[style]').length}));
    assert.equal(result.executed,0,'Untrusted HTML must be inert before schema parsing, including detached-image error handlers');
    assert.equal(result.strong,'bold');assert.equal(result.italic,'italic');assert.deepEqual(result.links,['https://example.com/']);assert.equal(result.unsafe,0);
    assert.equal(result.plain,'bold italic safebadplain');
  } finally {await context.close();}
});

test('Android native selection action formats the rich selection and keeps its visual result',async()=>{
  const {context,page}=await fixture({mobile:true,native:true,value:'до нужный текст после'});
  try {
    const result=await page.evaluate(()=>{editor.focus();editor.setSelectionRange(3,15);const offered=TaktTextFormatting.nativeSelectionAvailable(),applied=TaktTextFormatting.applyNativeSelection('bold');return {offered,applied,wire:editor.value,visible:editor.querySelector('strong')?.textContent,plain:editor.plainValue,markupText:editor.textContent.includes('**')};});
    assert.equal(result.offered,true);assert.equal(result.applied,true);assert.equal(result.visible,'нужный текст');assert.equal(result.plain,'до нужный текст после');assert.equal(result.markupText,false);
    assert.equal(await page.locator('.text-format-context').count(),0,'Android action mode does not add a second web menu');
  } finally {await context.close();}
});

test('real keyboard editing shows formatting immediately and mobile Enter retains a normal multiline draft',async()=>{
  for(const mobile of [false,true]) {
    const {context,page}=await fixture({mobile,native:mobile});
    try {
      await page.locator('.takt-rich-editor').focus();await page.keyboard.type('hello');await page.keyboard.press('ControlOrMeta+a');await page.keyboard.press('ControlOrMeta+b');
      assert.equal(await page.locator('.takt-rich-editor strong').textContent(),'hello');assert.equal((await state(page)).wire,'**hello**');
      await page.keyboard.type('replacement');assert.equal((await state(page)).plain,'replacement');assert.equal(await page.locator('.takt-rich-editor strong').textContent(),'replacement');
      await page.keyboard.press('ControlOrMeta+z');assert.equal((await state(page)).plain,'hello');
      await page.keyboard.press('ControlOrMeta+Shift+z');assert.equal((await state(page)).plain,'replacement');
      if(mobile) {
        await page.evaluate(()=>editor.value='hello');await page.keyboard.press('End');await page.keyboard.press('Enter');await page.keyboard.type('world');
        assert.equal((await state(page)).plain,'hello\nworld');
      }
    } finally {await context.close();}
  }
});

test('typing at the end of a long mobile composer reveals the caret without moving the page', async()=>{
  const {context,page}=await fixture({mobile:true});
  try {
    const result=await page.evaluate(()=>{
      editor.dataset.messageInput='';
      Object.assign(editor.style,{height:'120px',overflowY:'auto'});
      editor.focus();
      editor.value='Проверка отзывчивости '.repeat(60);
      editor.scrollTop=0;
      const before=scrollY;
      editor.richEditor.insertText('1');
      return {overflow:editor.scrollHeight>editor.clientHeight, gap:editor.scrollHeight-editor.clientHeight-editor.scrollTop,
        moved:before!==scrollY, caret:editor.selectionStart===editor.value.length};
    });
    assert.ok(result.overflow && result.caret && !result.moved && Math.abs(result.gap)<=1,JSON.stringify(result));
  } finally {await context.close();}
});
