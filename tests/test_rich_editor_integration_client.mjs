import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test, {before, after} from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const formatting=readFileSync(new URL('../static/js/text-formatting.js',import.meta.url),'utf8');
const rich=readFileSync(new URL('../static/js/rich-editor.js',import.meta.url),'utf8');
const spelling=readFileSync(new URL('../static/js/spelling.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
let browser;
before(async()=>{browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});});
after(async()=>{await browser?.close();});

async function fixture({mobile=false,native=false}={}) {
  const context=await browser.newContext({viewport:{width:mobile?390:1440,height:844},isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage();page.setDefaultTimeout(5000);
  await page.setContent(`<html ${native?'data-app-shell="native" data-native-platform="android"':''}><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}
    body{margin:0}.composer{position:fixed;bottom:20px;left:12px;right:12px}.composer-row{position:relative}
  </style><form class="composer"><div class="composer-row"><textarea data-message-input aria-label="Сообщение" placeholder="Напишите сообщение…" spellcheck="true"></textarea></div></form><div id="result"></div></html>`);
  await page.addScriptTag({content:formatting});
  await page.addScriptTag({content:rich});
  await page.evaluate(()=>{
    window.richInput=document.querySelector('[data-message-input]');window.ownerKey='1:10';window.events={changes:0,submit:0};
    window.formatter=TaktTextFormatting.bind(richInput,{owner:()=>ownerKey,onChange:()=>events.changes++});
    richInput.addEventListener('keydown',event=>{
      if(event.defaultPrevented)return;
      if(event.key==='Enter'&&!event.shiftKey&&!matchMedia('(pointer: coarse), (hover: none)').matches){event.preventDefault();event.stopImmediatePropagation();events.submit++;}
    },true);
    richInput.closest('form').addEventListener('submit',event=>event.preventDefault());
  });
  return {context,page,input:page.locator('[data-message-input]')};
}
async function value(input,wire){await input.evaluate((node,value)=>{node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));},wire);}
async function select(input,start,end){await input.focus();await input.evaluate((node,{start,end})=>node.setSelectionRange(start,end),{start,end});}
async function contextAction(page,input,kind){await input.dispatchEvent('contextmenu',{bubbles:true,cancelable:true,clientX:70,clientY:650});await page.locator('[data-formatting-submenu]').click();await page.locator(`[data-text-format="${kind}"]`).click();}

test('actual rich editor formats selected text visually and preserves keyboard undo on both layouts',async()=>{
  for(const mobile of [false,true]){
    const {context,page,input}=await fixture({mobile});
    try{
      assert.equal(await input.evaluate(node=>node.isRich),true);
      await value(input,'начало СЛОВО конец');await select(input,7,12);
      await contextAction(page,input,'bold');
      assert.equal(await input.locator('strong').textContent(),'СЛОВО');
      assert.equal(await input.evaluate(node=>node.plainValue),'начало СЛОВО конец');
      assert.equal(await input.evaluate(node=>node.value),'начало **СЛОВО** конец');
      assert.equal(await input.textContent(),'начало СЛОВО конец');
      assert.equal(await page.locator('.text-formatting-toggle').count(),0);
      await page.keyboard.press('ControlOrMeta+Z');
      assert.equal(await input.locator('strong').count(),0);
      assert.equal(await input.evaluate(node=>node.value),'начало СЛОВО конец');
      await select(input,7,12);await page.keyboard.press('ControlOrMeta+I');
      assert.equal(await input.locator('em').textContent(),'СЛОВО');
      await page.keyboard.press('ControlOrMeta+Z');
      await select(input,17,17);await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(()=>events.submit),mobile?0:1);
      if(mobile)assert.ok((await input.evaluate(node=>node.plainValue)).includes('\n'));
      assert.equal(await input.evaluate(node=>node.spellcheck),true);
    }finally{await context.close();}
  }
});

test('Android native selection applies visual formatting and rejects stale owner or draft ranges',async()=>{
  const {context,page,input}=await fixture({mobile:true,native:true});
  try{
    await value(input,'начало СЛОВО конец');await select(input,7,12);
    assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('underline')),true);
    assert.equal(await input.locator('u').textContent(),'СЛОВО');
    assert.equal(await input.textContent(),'начало СЛОВО конец');
    await select(input,9,14);assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    await page.evaluate(()=>window.ownerKey='2:10');
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('bold')),false);
    assert.equal(await input.locator('strong').count(),0);
    assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    await page.evaluate(()=>TaktTextFormatting.reset());
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('strike')),false);
    await select(input,9,14);assert.equal(await page.evaluate(()=>TaktTextFormatting.nativeSelectionAvailable()),true);
    await value(input,'другой черновик');
    assert.equal(await page.evaluate(()=>TaktTextFormatting.applyNativeSelection('spoiler')),false);
    assert.equal(await input.textContent(),'другой черновик');
  }finally{await context.close();}
});

test('rich context paste treats plain symbols literally and sanitized HTML keeps only supported formatting',async()=>{
  const {context,page,input}=await fixture();
  try{
    await value(input,'заменить');await select(input,0,8);
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=>'*буквально*'}}));
    await input.dispatchEvent('contextmenu',{bubbles:true,cancelable:true,clientX:70,clientY:650});
    await page.getByRole('menuitem',{name:'Вставить Ctrl+V',exact:true}).click();
    await page.waitForFunction(()=>richInput.plainValue==='*буквально*');
    assert.equal(await input.locator('em').count(),0);
    assert.equal(await input.evaluate(node=>node.value),'\\*буквально\\*');
    await page.keyboard.press('ControlOrMeta+Z');
    assert.equal(await input.textContent(),'заменить');
    await value(input,'');
    await page.evaluate(()=>richInput.richEditor.pasteHTML('<strong>Жирный</strong><script>window.compromised=true</script><img src=x onerror="window.compromised=true"><a href="javascript:alert(1)"> опасный</a><a href="https://example.com"> ссылка</a>'));
    assert.equal(await input.locator('strong').textContent(),'Жирный');
    assert.equal(await input.locator('script,img,a[href^="javascript:"]').count(),0);
    assert.equal(await input.locator('a').getAttribute('href'),'https://example.com/');
    assert.equal(await page.evaluate(()=>Boolean(window.compromised)),false);
  }finally{await context.close();}
});

test('actual rich DOM ranges align spelling to the visual characters rather than wire delimiters',async()=>{
  const {context,page,input}=await fixture({mobile:true});
  try{
    await value(input,'**превет** *helo* ');await select(input,20,20);
    await page.evaluate(()=>{window.workers=[];window.Worker=class{constructor(){this.requests=[];workers.push(this);}postMessage(request){this.requests.push(request);}terminate(){}};});
    await page.addScriptTag({content:spelling});
    await page.evaluate(()=>{window.checker=TaktSpelling.attach(richInput,{workerUrl:'/worker.js'});});
    await page.waitForFunction(()=>workers[0]?.requests.length===1);
    assert.equal(await page.evaluate(()=>workers[0].requests[0].text),'превет helo ');
    await page.evaluate(()=>workers[0].onmessage({data:{id:workers[0].requests[0].id,ranges:[{start:0,end:6},{start:7,end:11}]}}));
    assert.deepEqual(await page.locator('.spelling-mistake').allTextContents(),['превет','helo']);
    const geometry=await page.evaluate(()=>{
      const line=document.querySelector('.spelling-mistake span').getBoundingClientRect(),text=richInput.domRanges(0,6)[0].getBoundingClientRect();
      return {left:line.left-text.left,width:line.width-text.width};
    });
    assert.ok(Math.abs(geometry.left)<1&&Math.abs(geometry.width)<1,JSON.stringify(geometry));
    assert.equal(await input.evaluate(node=>node.value),'**превет** *helo* ');
    assert.equal(await input.locator('.spelling-mistake').count(),0);
  }finally{await context.close();}
});
