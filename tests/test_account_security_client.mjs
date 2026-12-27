import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const component = readFileSync(new URL('../static/js/account-security.js', import.meta.url), 'utf8');

test('account UI protects pending secrets, clears one-time codes and applies rotated CSRF before refresh', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage();
    await page.setContent('<main></main>');
    await page.addScriptTag({content: component});
    await page.evaluate(() => {
      window.calls = []; window.csrf = 'old';
      window.ui = window.TaktAccountUI({root:document.querySelector('main'),user:()=>({id:1,username:'test_user'}),tr:ru=>ru,
        openDialog:dialog=>dialog.showModal(),confirm:async()=>false,setCsrf:value=>{window.csrf=value;},
        request:async(path,options)=>{
          window.calls.push([path,window.csrf]);
          if(path==='/api/account/security') return {password_auth:true,recovery_ready:false,service_moderator:false};
          if(path==='/api/account/recovery-code') return new Promise(resolve=>{window.issue=()=>resolve({recovery_code:'ONE-TIME-SECRET'});});
          if(path==='/api/account/password') return {csrf_token:'rotated',recovery_code_invalidated:true};
          throw new Error('Unexpected request');
        }});
    });
    await page.evaluate(()=>window.ui.open());
    assert.equal(await page.getByRole('button',{name:'Модерация сервиса',exact:false}).count(),0);
    await page.getByRole('button',{name:'Код восстановления',exact:false}).click();
    await page.locator('[name=current_password]').fill('initial-password');
    await page.getByRole('button',{name:'Создать код',exact:true}).click();
    assert.equal(await page.locator('.dialog-header button').isDisabled(),true);
    assert.equal(await page.evaluate(()=>document.querySelector('dialog').dispatchEvent(new Event('cancel',{cancelable:true}))),false);
    await page.evaluate(()=>window.issue());
    assert.equal(await page.locator('.account-recovery-code').inputValue(),'ONE-TIME-SECRET');
    await page.locator('.dialog-header button').click();
    // HTMLDialogElement queues its close event; inspect cleanup after that
    // event has run, rather than racing the browser's next task.
    await page.locator('.account-recovery-code').waitFor({state:'detached',timeout:2000});
    assert.equal(await page.locator('.account-recovery-code').count(),0);
    await page.evaluate(()=>window.ui.open());
    assert.ok(!(await page.locator('main').innerText()).includes('ONE-TIME-SECRET'));
    await page.getByRole('button',{name:'Код восстановления',exact:false}).click();
    await page.locator('[name=current_password]').fill('initial-password');
    await page.getByRole('button',{name:'Создать код',exact:true}).click();
    await page.evaluate(()=>window.issue());
    const secret=await page.locator('.account-recovery-code').elementHandle();
    const before=await page.evaluate(()=>window.calls.length);
    await page.getByRole('button',{name:'Я сохранил код',exact:true}).click();
    assert.deepEqual(await secret.evaluate(node=>[node.isConnected,node.value]),[false,'']);
    assert.equal(await page.evaluate(()=>window.calls.length),before);
    await page.getByRole('button',{name:/Код восстановления.*Создан/}).waitFor({timeout:1500});
    await page.getByRole('button',{name:/Пароль.*Сменить пароль/}).click();
    await page.locator('[name=current_password]').fill('initial-password');
    await page.locator('[name=new_password]').fill('new-password');
    await page.locator('[name=repeat_password]').fill('new-password');
    await page.getByRole('button',{name:'Сохранить пароль',exact:true}).click();
    await page.getByText('Пароль изменён. Другие сеансы завершены. Создайте новый код восстановления.',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls.slice(-2)),[
      ['/api/account/password','old'],['/api/account/security','rotated'],
    ]);
  } finally { await browser.close(); }
});

test('account and moderation confirmations cannot act on a closed or replaced account screen', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    for (const action of ['delete', 'review']) for (const transition of ['close', 'same-account', 'other-account']) {
      const page = await browser.newPage();
      await page.setContent('<main></main>');
      await page.addScriptTag({content: component});
      await page.evaluate(() => {
        window.calls = []; window.effects = []; window.activeUser = {id:1, username:'test_user'};
        window.ui = window.TaktAccountUI({root:document.querySelector('main'), user:()=>window.activeUser, tr:ru=>ru,
          openDialog:dialog=>dialog.showModal(), confirm:()=>new Promise(resolve=>{window.confirmResolve=resolve;}),
          setCsrf:()=>window.effects.push('csrf'), beforeDelete:()=>window.effects.push('before'),
          afterDelete:()=>window.effects.push('after'), deleteFailed:()=>window.effects.push('failed'),
          request:async(path,options)=>{
            window.calls.push([path,options?.method || 'GET']);
            if(path==='/api/account/security') return {password_auth:true,service_moderator:true};
            if(path.startsWith('/api/moderation/reports')) return {reports:[{id:7,status:'open',reason:'spam',created_at:'2026-01-01',message_excerpt:'Reported message',reporter_name:'Reporter'}]};
            return {ok:true,status:'actioned'};
          }});
      });
      await page.evaluate(()=>window.ui.open());
      if (action === 'delete') {
        await page.getByRole('button',{name:'Удалить аккаунт',exact:false}).click();
        await page.locator('[name=confirmation]').fill('test_user');
        await page.locator('[name=current_password]').fill('original-password');
        await page.getByRole('button',{name:'Удалить мой аккаунт',exact:true}).click();
      } else {
        await page.getByRole('button',{name:'Модерация сервиса',exact:false}).click();
        await page.getByRole('button',{name:'Удалить сообщение',exact:true}).click();
      }
      assert.equal(await page.evaluate(()=>typeof window.confirmResolve), 'function');
      await page.evaluate(()=>new Promise(resolve=>{
        document.querySelector('dialog').addEventListener('close',resolve,{once:true}); window.ui.reset();
      }));
      if (transition !== 'close') await page.evaluate(async transition=>{
        if(transition==='other-account') window.activeUser={id:2,username:'other_user'};
        await window.ui.open();
      },transition);
      await page.evaluate(async()=>{window.confirmResolve(true); await new Promise(resolve=>setTimeout(resolve,0));});
      assert.deepEqual(await page.evaluate(()=>window.effects), [], `${action}/${transition} must not affect another screen`);
      assert.deepEqual(await page.evaluate(()=>window.calls.filter(([,method])=>method!=='GET')), [], `${action}/${transition} must not send a stale mutation`);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('account changes during deletion preparation cannot issue a request for the next user', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage(); await page.setContent('<main></main>');
    await page.addScriptTag({content:component});
    await page.evaluate(()=>{
      window.calls=[]; window.activeUser={id:1,username:'test_user'};
      window.ui=window.TaktAccountUI({root:document.querySelector('main'),user:()=>window.activeUser,tr:ru=>ru,
        openDialog:dialog=>dialog.showModal(),confirm:async()=>true,setCsrf:()=>{},
        beforeDelete:()=>new Promise(resolve=>{window.prepared=resolve;}),afterDelete:()=>{},deleteFailed:()=>{},
        request:async(path,options)=>{window.calls.push([path,options?.method||'GET']);return{password_auth:true};}});
    });
    await page.evaluate(()=>window.ui.open());
    await page.getByRole('button',{name:'Удалить аккаунт',exact:false}).click();
    await page.locator('[name=confirmation]').fill('test_user');
    await page.locator('[name=current_password]').fill('original-password');
    await page.getByRole('button',{name:'Удалить мой аккаунт',exact:true}).click();
    await page.waitForFunction(()=>typeof window.prepared==='function');
    await page.evaluate(()=>new Promise(resolve=>{document.querySelector('dialog').addEventListener('close',resolve,{once:true});window.ui.reset();}));
    await page.evaluate(async()=>{window.activeUser={id:2,username:'other_user'};await window.ui.open();window.prepared();await new Promise(resolve=>setTimeout(resolve,0));});
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(([,method])=>method!=='GET')),[]);
  } finally { await browser.close(); }
});

test('a late password response cannot replace the next account CSRF token', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const page = await browser.newPage(); await page.setContent('<main></main>');
    await page.addScriptTag({content:component});
    await page.evaluate(()=>{
      window.csrf='first-token'; window.activeUser={id:1,username:'first_user'};
      window.ui=window.TaktAccountUI({root:document.querySelector('main'),user:()=>window.activeUser,tr:ru=>ru,
        openDialog:dialog=>dialog.showModal(),confirm:async()=>false,setCsrf:token=>{window.csrf=token;},
        request:async path=>path==='/api/account/password'
          ? new Promise(resolve=>{window.passwordResponse=resolve;}) : {password_auth:true}});
    });
    await page.evaluate(()=>window.ui.open());
    await page.getByRole('button',{name:/Пароль.*Сменить пароль/}).click();
    await page.locator('[name=current_password]').fill('initial-password');
    await page.locator('[name=new_password]').fill('new-password');
    await page.locator('[name=repeat_password]').fill('new-password');
    await page.getByRole('button',{name:'Сохранить пароль',exact:true}).click();
    await page.waitForFunction(()=>typeof window.passwordResponse==='function');
    await page.evaluate(()=>new Promise(resolve=>{document.querySelector('dialog').addEventListener('close',resolve,{once:true});window.ui.reset();}));
    await page.evaluate(async()=>{
      window.activeUser={id:2,username:'next_user'};window.csrf='next-account-token';await window.ui.open();
      window.passwordResponse({csrf_token:'late-old-account-token'});await new Promise(resolve=>setTimeout(resolve,0));
    });
    assert.equal(await page.evaluate(()=>window.csrf),'next-account-token');
    assert.equal(await page.locator('#account-security-title').innerText(),'Вход и защита');
  } finally { await browser.close(); }
});

test('Google linking asks for the Takt password only at confirmation and lets the user correct it', async t => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  t.after(() => browser.close());
  for (const width of [1280,390]) {
    const page = await browser.newPage({viewport:{width,height:820}});
    await page.setContent('<main></main>');
    await page.addScriptTag({content:component});
    await page.evaluate(async two_factor => {
      const state = {password_auth:true,google_available:true,two_factor};
      window.calls = [];
      window.TaktIdentity = {supportsKey:()=>false,google:async mode => {
        calls.push(mode);
        return {ticket:'test-ticket',proof:'example-code'};
      }};
      const ui = TaktAccountUI({root:document.querySelector('main'),user:()=>({id:1}),tr:ru=>ru,
        openDialog:d=>d.showModal(),request:async (url,opts)=>{
          if (url==='/api/account/security') return state;
          if (url!=='/api/account/identity') throw new Error('Unexpected request');
          const data = JSON.parse(opts.body);
          calls.push(data);
          if (data.current_password!=='correct') throw Object.assign(new Error('Подтвердите текущий пароль'),{code:'REAUTH_REQUIRED'});
          state.google_linked=true;
          return {ok:true};
        }});
      await ui.open();
    },width===390);
    const password=page.locator('[name=current_password]'), proof=page.locator('[name=proof]');
    await page.getByRole('button',{name:/Google.*Подключить/}).click();
    assert.equal(await password.count(),0);
    assert.equal(await page.locator('[name=otp]').count(),0);
    await page.getByRole('button',{name:'Выбрать аккаунт Google'}).click();
    assert.equal(await proof.count(),0);
    assert.deepEqual(await page.evaluate(()=>calls),['link']);
    await page.getByLabel('Пароль Такта',{exact:true}).fill('wrong');
    if (width===390) await page.locator('[name=otp]').fill('123456');
    const submit=page.getByRole('button',{name:'Подключить',exact:true});
    await submit.click();
    await page.getByRole('status').filter({hasText:'Пароль Такта не подошёл'}).waitFor();
    assert.equal(await password.inputValue(),'');
    assert.equal(await proof.count(),0);
    await password.fill('correct');
    await submit.click();
    await page.getByRole('button',{name:/Google.*Подключён/}).waitFor();
    const last=await page.evaluate(()=>calls.at(-1));
    assert.deepEqual(last,{action:'google-link',ticket:'test-ticket',proof:'example-code',current_password:'correct',
      ...(width===390?{otp:'123456'}:{})});
    assert.equal(await proof.count(),0);
    await page.close();
  }
});

test('support shows the exact optional local diagnostics for bugs and never adds them to another report', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(),headless:true});
  try {
    const page = await browser.newPage({viewport:{width:320,height:640}});
    await page.setContent('<main></main>');
    await page.addStyleTag({path:'static/css/account-security.css'});
    await page.addScriptTag({content:component});
    await page.evaluate(() => {
      window.reports = [];
      window.stats = {seconds:58, source:'long-animation-frame', slow:5, longest:136, sends:2, maxSend:87, previews:3,
        name:'PERSONAL',url:'https://private.invalid/'};
      window.ui = TaktAccountUI({
        root:document.querySelector('main'), user:()=>({id:1,username:'not-in-diagnostics'}),
        localTiming:{report:()=>window.stats}, tr:ru=>ru, openDialog:dialog=>dialog.showModal(),
        request:async(path,options)=>{
          if (path !== '/api/support') throw new Error('Unexpected request');
          reports.push(Object.fromEntries(options.body));
          return {id:reports.length};
        },
      });
      ui.open('feedback');
    });
    const preview=page.locator('.support-timing-preview');
    const include=page.locator('.support-timing input');
    const entries=page.locator('.support-form textarea');
    const submit=page.locator('.support-form button[type=submit]');
    assert.equal(await preview.isVisible(),false);
    assert.equal(await include.isChecked(),false);
    await entries.fill('Тест');
    await include.check();
    await page.evaluate(()=>{stats.longest=400;});
    const snapshot=await preview.innerText();
    assert.match(snapshot,/58 с/); assert.match(snapshot,/136 мс/); assert.match(snapshot,/87 мс/);
    assert.doesNotMatch(snapshot,/PERSONAL|private\.invalid|not-in-diagnostics|400/);
    assert.equal(await page.evaluate(()=>reports.length),0);
    await entries.fill('x'.repeat(2000));
    await submit.click();
    assert.equal(await page.evaluate(()=>reports.length),0);
    assert.equal((await entries.inputValue()).length,2000);
    assert.match(await page.locator('.account-security-status').innerText(),/2000/);
    await entries.fill('Набор текста');
    await submit.click();
    assert.equal(await page.evaluate(()=>reports[0].details),'Набор текста\n\n'+snapshot);
    await page.evaluate(()=>ui.open('feedback'));
    assert.equal(await include.isChecked(),false);
    await entries.fill('Обычный отчёт');
    await include.check();
    await page.locator('select[name=kind]').selectOption('complaint');
    assert.equal(await include.isVisible(),false);
    assert.equal(await preview.textContent(),'');
    await submit.click();
    assert.equal(await page.evaluate(()=>reports[1].details),'Обычный отчёт');
    await page.evaluate(()=>{ window.stats=null; ui.open('feedback'); });
    assert.equal(await include.isVisible(),false);
  } finally { await browser.close(); }
});
