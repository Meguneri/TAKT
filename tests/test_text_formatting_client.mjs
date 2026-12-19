import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const script=readFileSync(new URL('../static/js/text-formatting.js',import.meta.url),'utf8');
const context=vm.createContext({window:{},URL});vm.runInContext(script,context);const api=context.window.TaktTextFormatting;

test('formatting preserves ordinary URLs, emoji tokens, escapes and safe explicit links',()=>{
  const body='hello :hots_jaina_happy: https://example.com/a__b__?x=1';
  assert.equal(api.plain(api.parse(body)),body);
  const formatted='**жирный** *курсив* __линия__ ~~нет~~ ||секрет|| `a*b`';
  assert.equal(api.plain(api.parse(formatted)),'жирный курсив линия нет секрет a*b');
  for(const bad of ['javascript:alert(1)','data:text/html,a','file:///C:/x','https://user:pass@example.com']){
    assert.equal(api.safeLink(bad),'');assert.equal(api.transform('ссылка',0,6,'link',bad),null);
  }
  const linked=api.transform('слово [1]',0,9,'link','https://example.com/a(b)');
  assert.equal(api.plain(api.parse(linked.value)),'слово [1]');assert.equal(linked.end-linked.start,11);
  assert.equal(api.plain(api.parse('\\*\\*буквально\\*\\*')),'**буквально**');
  assert.equal(api.plain(api.parse('> первая\n> вторая')),'первая\nвторая');
  assert.equal(api.plain(api.parse('***вместе*** **жирный *курсив*** *курсив **жирный** текст*')),'вместе жирный курсив курсив жирный текст');
  assert.equal(api.transform('**текст**',2,7,'bold').value,'текст');
  assert.equal(api.transform('**текст**',0,9,'bold').value,'текст');
});

test('selection menu and shortcuts keep editing, undo and safe rendering working on phone and desktop',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try{
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});
      await page.setContent('<div class="composer"><div class="composer-row"><textarea></textarea><button class="emoji-button">🙂</button></div></div><div id="message"></div>');
      await page.addScriptTag({content:script});await page.evaluate(()=>TaktTextFormatting.bind(document.querySelector('textarea')));
      const input=page.locator('textarea');await input.fill('Точный текст');await input.focus();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.press('ControlOrMeta+B');
      assert.equal(await input.inputValue(),'**Точный текст**');await page.keyboard.press('ControlOrMeta+Z');assert.equal(await input.inputValue(),'Точный текст');
      await input.selectText();await input.evaluate(node=>node.dispatchEvent(new KeyboardEvent('keydown',{key:'и',code:'KeyB',ctrlKey:true,bubbles:true,cancelable:true})));assert.equal(await input.inputValue(),'**Точный текст**');await page.keyboard.press('ControlOrMeta+B');assert.equal(await input.inputValue(),'Точный текст');
      assert.equal(await page.locator('.text-formatting-toggle').count(),0);await input.selectText();await page.keyboard.press('Shift+F10');await page.locator('[data-formatting-submenu]').click();await page.locator('[data-text-format="underline"]').click();assert.equal(await input.inputValue(),'__Точный текст__');
      const result=await page.evaluate(()=>{
        const node=document.querySelector('#message');TaktTextFormatting.render(node,'***bold*** <img src=x onerror=alert(1)> ||secret|| [**ok**](https://example.com)');
        return {bold:node.querySelector('strong em').textContent,unsafe:!!node.querySelector('img'),spoiler:node.querySelector('.text-format-spoiler').getAttribute('aria-expanded'),url:node.querySelector('a').href,linkBold:!!node.querySelector('a strong')};
      });
      assert.deepEqual(result,{bold:'bold',unsafe:false,spoiler:'false',url:'https://example.com/',linkBold:true});
      await page.locator('#message .text-format-spoiler').click();assert.equal(await page.locator('#message .text-format-spoiler').getAttribute('aria-expanded'),'true');await page.close();
    }
  }finally{await browser.close();}
});

test('plain runs and adjacent special characters preserve the full message around formatting',()=>{
  const body='['.repeat(12000)+'\n0:01 __первая__\\* не курсив\\*\n> хвост';
  assert.equal(api.plain(api.parse(body)),'['.repeat(12000)+'\n0:01 первая* не курсив*\nхвост');
  for(const literal of ['', 'обычный текст', 'строка\nдругая', '[[текст]', 'файл_a_975.ogg', 'Такт 🌌 ::#', 'раз ~ два | три', 'Имя > 3']){
    assert.equal(api.plain(api.parse(literal)),literal);
  }
  assert.equal(api.parse('Привет **мир**')[1].type,'bold');
  assert.equal(api.parse('строка\n> ответ')[1].type,'quote');
  assert.equal(api.parse('[ссылка](https://example.com)')[0].type,'link');
});

test('untrusted long bracket sequences keep the formatter responsive',()=>{
  for(const body of ['['.repeat(12000),'['.repeat(11000)+'](not-a-link)', '*'.repeat(12000)]){
    const times=[];for(let i=0;i<3;i++){const start=performance.now();api.parse(body);times.push(performance.now()-start);}
    assert.ok(Math.min(...times)<100,`Formatting blocked the UI: ${JSON.stringify(times)}`);
  }
});

test('variable backtick fences preserve literal code and inline padding',()=>{
  const cases=[
    ['``a`b``','code','a`b'],
    ['````a``b````','code','a``b'],
    ['```` a```b ````','code','a```b'],
    ['`` `edge` ``','code','`edge`'],
    ['`  spaced  `','code',' spaced '],
    ['`   `','code','   '],
    ['```legacy```','pre','legacy'],
    ['````\nconst fence = ```;\n````','pre','const fence = ```;'],
    ['`````\none ```` two\n`````','pre','one ```` two'],
  ];
  for(const[value,type,text]of cases){const nodes=api.parse(value);assert.equal(nodes.length,1,value);assert.equal(nodes[0].type,type,value);assert.equal(nodes[0].text,text,value);}
  for(const value of ['``unclosed ` literal','```unclosed `` literal'])assert.equal(api.plain(api.parse(value)),value);
  assert.equal(api.plain(api.parse('начало\n\\> обычный текст')),'начало\n> обычный текст');
  assert.equal(api.parse('\\> обычный текст')[0].type,'text');
});

test('previews conceal nested spoilers while explicit copy and clear keep the text',()=>{
  const nodes=api.parse('Начало **||секрет||** и `||буквально||` конец');
  assert.equal(api.plain(nodes,{hideSpoilers:true}),'Начало Скрытый текст и ||буквально|| конец');
  assert.equal(api.plain(nodes),'Начало секрет и ||буквально|| конец');
  assert.equal(api.plain(api.parse('||тайна||'),{hideSpoilers:true,hiddenLabel:'Hidden text'}),'Hidden text');
});
