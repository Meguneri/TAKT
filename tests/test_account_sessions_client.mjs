import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html = read('templates/messenger.html');
const icons = html.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const dialog = html.match(/<dialog class="sessions-dialog"[\s\S]*?<\/dialog>/)[0];

test('end other sessions confirms once, refreshes counts and leaves this device active', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for(const width of [360,1280]) {
    const page = await browser.newPage({viewport:{width,height:780},hasTouch:width<500});
    await page.setContent(`<!doctype html><html data-theme="dark" lang="ru"><style>${read('static/css/messenger.css')}</style>
      <body>${icons}<main class="messenger-app">${dialog}<section data-action="sessions"><b></b></section>
      <span data-security-session-count></span></main></body></html>`);
    await page.addScriptTag({content:read('static/js/account-sessions.js')});
    await page.evaluate(async()=>{
      const app=document.querySelector('main');
      window.requests=[];
      window.accept=false;
      const sessions=['Takt / Android','Takt / Windows','Safari / macOS'].map((label,i)=>({id:String(i),current:i===1,label}));
      const ui=window.TaktAccountSessions({app,settingsDialog:app,profilePopover:{},getSessionGeneration:()=>1,
        tr:ru=>ru,formatTime:()=>'19:18',openAppDialog:el=>el.showModal(),showToast:()=>{},
        make:(tag,cls='',text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text}),
        requestAppConfirmation:async options=>{window.promptText=options.message;return window.accept;},
        requestJson:async (path,options)=>{
          if(options?.method==='DELETE'){
            window.requests.push(path);
            sessions.filter(s=>!s.current).forEach(s=>s.revoked_at='now');
            return {ok:true,revoked:2};
          }
          return window.legacy ? {sessions} : {sessions,can_end_others:true};
        }});
      window.legacy=true;
      await ui.openSessions();
      window.openModern=async()=>{window.legacy=false;await ui.openSessions();};
    });
    const end=page.getByRole('button',{name:'Завершить все другие сеансы',exact:true});
    assert.equal(await end.count(),0,'older server has no bulk action');
    await page.evaluate(()=>window.openModern());
    assert.equal(await end.count(),1);
    assert.equal(await page.locator('[data-session-id]').count(),2);
    assert.equal(await page.locator('[data-session-id="1"]').count(),0);
    assert.equal(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    await end.click();
    assert.deepEqual(await page.evaluate(()=>window.requests),[]);
    assert.match(await page.evaluate(()=>window.promptText),/этом устройстве/i);
    await page.evaluate(()=>{window.accept=true;});
    await end.click();
    await end.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.requests),['/api/sessions/others']);
    assert.match(await page.locator('.session-row:visible').innerText(),/Windows.*это устройство/);
    for (const selector of ['[data-security-session-count]','[data-action="sessions"] b'])
      assert.equal(await page.locator(selector).textContent(),'1');
    await page.close();
  }
});
