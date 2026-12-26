import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const template = read('templates/messenger.html');
const icons = template.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const settings = template.match(/<dialog data-settings-dialog[\s\S]*?<\/dialog>/)[0].replaceAll(/src="[^"]+"/g,'');
const css = read('static/css/messenger.css') + read('static/css/account-security.css');

test('password risk remains compact, requires explicit acceptance and resets on edits', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion:'reduce'});
  await page.setContent('<!doctype html><html lang="ru" data-theme="dark"><style>'+css+'</style><body>'+icons+'<main class="messenger-app">'+settings+'</main></body></html>');
  for (const file of ['settings-commands','account-security']) await page.addScriptTag({content:read('static/js/'+file+'.js')});
  await page.evaluate(async () => {
    const root = document.querySelector('main');
    const user = () => ({id:1,display_name:'Алексей',username:'alexey'});
    const state = {password_auth:true,password_leaked:true,google_available:true,google_linked:true,sessions:2,login_alerts:true};
    window.ui = TaktAccountUI({root,user,tr:ru=>ru,openDialog:d=>d.showModal(),setCsrf:()=>{},
      request:async (url,options) => {
        if (url === '/api/account/security') return state;
        if (url === '/api/account/password') {
          if (!JSON.parse(options.body).accept_risk) throw Object.assign(new Error('Этот пароль уже был в утечках'),{code:'PASSWORD_LEAKED'});
          return {csrf_token:'new'};
        }
        throw new Error(url);
      }});
    await ui.open();
  });
  for (const width of [1280,390,320]) {
    await page.setViewportSize({width,height:width>820?900:844});
    const dialog = page.locator('.account-security-dialog');
    assert.ok(await dialog.locator('.identity-summary.leaked').isVisible());
    assert.ok(await dialog.locator('.account-security-row.leaked').isVisible());
    assert.equal(await dialog.locator('.settings-nav').isVisible(),width>820);
    assert.ok(await dialog.evaluate(d=>d.scrollWidth <= d.clientWidth+1 && d.querySelector('.account-security-content').scrollWidth<=d.querySelector('.account-security-content').clientWidth+1));
    const separators = await dialog.locator('.identity-list .account-security-row + button').evaluateAll(rows =>
      rows.map(row => {
        const rule = getComputedStyle(row, '::before');
        return [rule.left,rule.right,rule.height,getComputedStyle(row).paddingLeft];
      }));
    assert.ok(separators.length >= 3);
    for (const [left,right,height,inset] of separators) {
      assert.equal(left,right);
      assert.equal(left,inset);
      assert.equal(height,'1px');
    }
    if (process.env.TAKT_SHOTS) await page.screenshot({path:process.env.TAKT_SHOTS+'/risk-'+width+'.png'});
  }
  await page.locator('.identity-summary.leaked').click();
  await page.locator('[name=current_password]').fill('sample-original');
  for (const name of ['new_password','repeat_password']) await page.locator('[name='+name+']').fill('sample-next');
  await page.locator('.account-security-content [type=submit]').click();
  const checkbox = page.locator('.risk-accept input');
  await checkbox.check();
  await page.locator('[name=new_password]').fill('a-new-value');
  assert.equal(await checkbox.isChecked(),false);
  assert.equal(await checkbox.isVisible(),false);
  await page.locator('[name=repeat_password]').fill('a-new-value');
  await page.locator('.account-security-content [type=submit]').click();
  await checkbox.check();
  await page.locator('.account-security-content [type=submit]').click();
  await page.locator('.identity-summary.leaked').waitFor();
});

test('call history filters missed calls and video, then offers a choice before dialing',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:800}});
  await page.setContent('<!doctype html><html lang="ru" data-theme="dark"><style>'+css+'</style><body>'+icons+'<main><button data-action="call">Выбор</button><div id="list"></div></main></body></html>');
  await page.addScriptTag({content:read('static/js/conversation-list.js')});
  await page.evaluate(()=>{
    const app=document.querySelector('main');
    const make=(tag,cls,text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
    window.TaktConversationCards=()=>({});
    const date=new Date().toISOString();
    const common={title:'Саша',status:'ended',created_at:date,initiator_id:3};
    const state={current_user:{id:2},calls:[{...common,chat_id:7,mode:'audio',missed:1},{...common,chat_id:8,mode:'video'}]};
    window.dials=[];
    let id;
    app.querySelector('button').onclick=()=>window.dials.push(id);
    const ui=TaktConversationList({app,list:app.querySelector('#list'),getState:()=>state,make,tr:ru=>ru,
      getLocale:()=> 'ru',getActiveChatId:()=>id,navigateToChat:async value=>{id=value;},
      makeAvatar:()=>make('span','avatar','С'),iconMarkup:()=>'',formatTime:()=> '15:30'});
    ui.renderCalls();
  });
  await page.getByRole('button',{name:'Пропущенные'}).click();
  assert.equal(await page.locator('.history-call').count(),1);
  await page.locator('.caller-info').click();
  assert.equal(await page.locator('.caller-entry.missed').count(),1);
  await page.getByRole('button',{name:'Закрыть'}).click();
  await page.getByRole('button',{name:'Видео',exact:true}).click();
  assert.equal(await page.locator('.history-call').count(),1);
  assert.deepEqual(await page.evaluate(()=>window.dials),[]);
  await page.locator('.redial').click();
  assert.deepEqual(await page.evaluate(()=>window.dials),[8]);
});

test('existing accounts can activate password checks, see last result and retry state', async t => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const width of [320,1280]) {
    const page=await browser.newPage({viewport:{width,height:850}});
    await page.setContent('<!doctype html><html lang="ru" data-theme="dark"><style>'+css+'</style><body>'+icons+'<main class="messenger-app">'+settings+'</main></body></html>');
    await page.addScriptTag({content:read('static/js/account-security.js')});
    await page.evaluate(async () => {
      window.state={password_auth:true,password_monitor:{status:'needs_password'}};
      const ui=TaktAccountUI({root:document.querySelector('main'),user:()=>({id:5}),tr:ru=>ru,openDialog:d=>d.showModal(),
        request:async (url,options)=>{
          if(url==='/api/account/security')return structuredClone(state);
          if(url==='/api/account/identity'){
            window.data=JSON.parse(options.body);
            if (window.data.action === 'check-password-now') {
              if (window.rechecked) throw Object.assign(Error('Rate limited'), {status:429,retryAfter:42});
              window.rechecked = true;
              state.password_monitor.checked_at = 1750000000;
              return structuredClone(state);
            }
            state.password_monitor={status:'active',checked_at:1700000000};
            return {ok:true};
          }
          throw Error(url);
        }});
      await ui.open();
    });
    await page.clock.install();
    const row=page.locator('.password-monitor');
    assert.match(await row.innerText({timeout:1500}),/Подтвердите пароль/);
    await row.click();
    await page.locator('[name=current_password]').fill('current-test');
    await page.locator('.account-security-content [type=submit]').click();
    await page.locator('.password-monitor').waitFor({timeout:1500});
    assert.deepEqual(await page.evaluate(()=>window.data),{action:'check-password',current_password:'current-test'});
    assert.match(await row.innerText(),/6 ч/);
    assert.match(await row.innerText(),/2023/);
    assert.match(await row.innerText(),/Pwned Passwords/);
    assert.match(await row.innerText(),/Проверить сейчас/);
    await row.click();
    assert.deepEqual(await page.evaluate(()=>window.data),{action:'check-password-now'});
    assert.equal(await page.locator('[name=current_password]').count(),0);
    assert.match(await row.innerText(),/2025/);
    assert.ok(await row.isDisabled());
    assert.match(await page.locator('.account-security-status').innerText(), /Pwned Passwords/);
    await page.clock.fastForward(61000);
    assert.ok(await row.isEnabled());
    await row.click();
    assert.match(await row.innerText(),/42 с/);
    assert.ok(await row.isDisabled());
    assert.match(await row.innerText(),/2025/);
    assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if (process.env.TAKT_SHOTS) await page.screenshot({path:process.env.TAKT_SHOTS+'/monitor-'+width+'.png'});
    await page.evaluate(()=>{
      state.password_monitor.status='retry';
      state.password_leaked=true;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.match(await row.innerText(),/15 мин/);
    assert.equal(await page.locator('.account-security-status').isVisible(),false,'Updated status clears an obsolete manual result');
    assert.ok(await page.locator('.identity-summary.leaked').isVisible());
    await page.close();
  }
});

test('a partial match is distinct from a breach and the extra source needs explicit consent', async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const width of [320,390,1280]) {
    const page=await browser.newPage({viewport:{width,height:780},reducedMotion:'reduce'});
    page.setDefaultTimeout(4000);
    await page.setContent(`<!doctype html><html lang="ru" data-theme="dark"><style>${css}</style><body>${icons}<main class="messenger-app"></main></body></html>`);
    await page.addScriptTag({content:read('static/js/account-security.js')});
    await page.evaluate(async()=>{
      window.sent=[];
      const extra={enabled:false,possible:false,unavailable:false,checked_at:null};
      const state={password_auth:true,password_leaked:false,password_monitor:{status:'active',checked_at:1765006000,common:[],xon:extra}};
      const ui=TaktAccountUI({root:document.querySelector('main'),user:()=>({id:3}),tr:ru=>ru,openDialog:d=>d.showModal(),
        request:async (url,options)=>{
          if(url==='/api/account/security')return structuredClone(state);
          const data=JSON.parse(options.body);
          sent.push(data);
          extra.enabled=data.action==='enable-xon';
          extra.possible=true;
          extra.checked_at=1765006000;
          return {ok:true};
        }});
      await ui.open();
    });
    const source=page.locator('.password-source-link'), warning=page.locator('.account-security-row.leaked');
    const fits=async()=>assert.ok(await page.locator('.account-security-shell').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await fits();
    assert.match(await source.innerText(),/1 база и словари/);
    if(process.env.TAKT_SHOTS)await page.screenshot({path:process.env.TAKT_SHOTS+'/main-'+width+'.jpg'});
    await source.click();
    await fits();
    assert.match(await page.locator('.password-sources').innerText(),/Django \+ zxcvbn/);
    if(process.env.TAKT_SHOTS)await page.screenshot({path:process.env.TAKT_SHOTS+'/sources-'+width+'.jpg'});
    await page.getByRole('button',{name:'Подключить XposedOrNot'}).click();
    const input=page.locator('[name=current_password]'), consent=page.locator('[name=consent]');
    await input.fill('demo-only');
    const submit=page.locator('.account-security-content [type=submit]');
    await submit.click();
    assert.deepEqual(await page.evaluate(()=>sent),[]);
    await fits();
    await consent.check();
    await submit.click();
    await source.waitFor();
    assert.deepEqual(await page.evaluate(()=>sent),[{action:'enable-xon',current_password:'demo-only',consent:true}]);
    assert.match(await warning.innerText(),/Возможное совпадение/);
    assert.doesNotMatch(await warning.innerText(),/Пароль найден в утечках/);
    assert.match(await source.innerText(),/2 базы и словари/);
    if(process.env.TAKT_SHOTS)await page.screenshot({path:process.env.TAKT_SHOTS+'/possible-'+width+'.jpg'});
    await fits();
    await source.click();
    await page.getByRole('button',{name:'Отключить XposedOrNot'}).click();
    assert.equal(await consent.count(),0);
    await input.fill('demo-only');
    await submit.click();
    await source.waitFor();
    assert.match(await warning.innerText(),/Возможное совпадение/);
    assert.deepEqual(await page.evaluate(()=>sent[1]),{action:'disable-xon',current_password:'demo-only'});
    await page.close();
  }
});
