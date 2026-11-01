import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';

const output=resolve('output/ui-audit',`paste-spacing-${Date.now()}`);
mkdirSync(output,{recursive:true});
const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
const report={scenarios:[],errors:[]};
try {
  for(const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900},isMobile:width<821,hasTouch:width<821});
    page.on('pageerror',error=>report.errors.push(error.message));
    await page.setContent('<textarea data-message-input></textarea><div class="message-bubble"><p class="message-body"></p></div>');
    await page.addStyleTag({content:readFileSync('static/css/messenger.css','utf8')});
    for(const name of ['text-formatting.js','rich-editor.js'])await page.addScriptTag({content:readFileSync('static/js/'+name,'utf8')});
    const scenarios=[
      {name:'empty-editable-blocks',html:'<div>Первая</div><div><br></div><div><br></div><div><strong>Вторая</strong></div>',plain:'Первая\n\n\nВторая'},
      {name:'nested-layout-wrappers',html:'<div><div><div><p>Первая</p></div></div><div><br></div><div><br></div><div><div><p><strong>Вторая</strong></p></div></div></div>',plain:'Первая\n\n\nВторая'},
      {name:'explicit-breaks',html:'<p>Первая<br><br><br><strong>Вторая</strong></p>',plain:'Первая\n\n\nВторая'},
      {name:'ordinary-paragraphs',html:'<p>Первая</p><p><strong>Вторая</strong></p>',plain:'Первая\n\nВторая'},
      {name:'plain-intentional-blank-lines',html:'',plain:'Первая'+'\n'.repeat(12)+'Вторая'},
      {name:'preformatted-code',html:'<pre><code>Первая\n\n\nВторая</code></pre>',plain:'Первая\n\n\nВторая'},
      {name:'link-and-unicode',html:'<div><p>До <a href="https://example.com/a">ссылка</a></p><p><em>После 🙂</em></p></div>',plain:'До ссылка\n\nПосле 🙂'},
    ];
    for(const scenario of scenarios)for(const method of scenario.html?['api','native','native-plain']:['native']) {
      const result=await page.evaluate(({scenario,method})=>{
        const input=document.querySelector('[data-rich-editor]');input.value='';input.focus();
        if(method==='api')input.richEditor.pasteHTML(scenario.html,scenario.plain);
        else {
          if(method==='native-plain')input.dispatchEvent(new KeyboardEvent('keydown',{key:'Shift',keyCode:16,shiftKey:true,bubbles:true}));
          const data=new DataTransfer();data.setData('text/plain',scenario.plain);if(scenario.html)data.setData('text/html',scenario.html);
          input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
          if(method==='native-plain')input.dispatchEvent(new KeyboardEvent('keyup',{key:'Shift',keyCode:16,bubbles:true}));
        }
        const wire=input.value,plain=TaktTextFormatting.plain(TaktTextFormatting.parse(wire));
        input.setSelectionRange(0,wire.length);
        const copy=new DataTransfer();input.dispatchEvent(new ClipboardEvent('copy',{clipboardData:copy,bubbles:true,cancelable:true}));
        const target=document.querySelector('.message-body');target.replaceChildren();TaktTextFormatting.render(target,wire);
        return {wire,plain,copy:copy.getData('text/plain'),bold:!!target.querySelector('strong'),link:target.querySelector('a')?.href,
          height:target.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(target).lineHeight)};
      },{scenario,method});
      const entry={width,name:scenario.name,method,...result};report.scenarios.push(entry);
      if(result.plain!==scenario.plain)report.errors.push(`${width} ${scenario.name} ${method}: ${JSON.stringify(result.plain)}`);
      if(result.copy!==scenario.plain)report.errors.push(`${width} ${scenario.name} ${method} copy: ${JSON.stringify(result.copy)}`);
      if(scenario.html.includes('<strong>')&&result.bold!==(method!=='native-plain'))report.errors.push(`${width} ${scenario.name} ${method}: incorrect bold`);
      if(scenario.name==='link-and-unicode'&&method!=='native-plain'&&result.link!=='https://example.com/a')report.errors.push(`${width} ${scenario.name} ${method}: lost link`);
      if(!scenario.name.includes('code')&&result.height>(scenario.plain.split('\n').length*result.lineHeight+1))report.errors.push(`${width} ${scenario.name} ${method}: oversized gap`);
      if(scenario.name==='nested-layout-wrappers'&&method==='native')await page.screenshot({path:resolve(output,`paragraphs-${width}.png`)});
    }
    const protections=await page.evaluate(()=>{
      const input=document.querySelector('[data-rich-editor]');input.value='До';input.richEditor.setOwner('undo-audit');input.setSelectionRange(2,2);
      input.richEditor.pasteHTML('<p><b>Первая</b></p><p>Вторая</p>','Первая\n\nВторая');const pasted=input.value;
      const undone=input.richEditor.undo()&&input.value==='До',redone=input.richEditor.redo()&&input.value===pasted;
      input.disabled=true;const disabled=!input.richEditor.pasteHTML('<p>Нельзя</p>','Нельзя')&&input.value===pasted;input.disabled=false;
      input.value='```\nКод\n```';input.richEditor.setOwner('code-audit');input.setSelectionRange(input.value.indexOf('Код')+3,input.value.indexOf('Код')+3);
      input.richEditor.insertText('\n\nследующая');
      return {undone,redone,disabled,code:input.querySelector('pre')?.textContent};
    });
    assert.deepEqual(protections,{undone:true,redone:true,disabled:true,code:'Код\n\nследующая'});
    await page.screenshot({path:resolve(output,`paste-${width}.png`)});await page.close();
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;console.error(error.message);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser.close();console.log(resolve(output,'report.json'));}
