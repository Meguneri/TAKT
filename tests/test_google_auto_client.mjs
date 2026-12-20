import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const read = file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');

test('native Google callback signs in automatically and registration still collects Takt credentials',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const auth=read('templates/messenger.html').match(/<dialog class="auth-dialog"[\s\S]*?<\/dialog>/)[0];
  await page.setContent('<main>'+auth+'</main>');
  await page.addScriptTag({content:read('static/js/client-session.js')});
  await page.evaluate(()=>{
    window.calls=[];
    const authDialog=document.querySelector('dialog'),authForm=document.querySelector('form');
    const session={authMode:'login'};
    window.__TAURI__={core:{Channel:class{},invoke:async(cmd,options)=>{
      if(cmd==='begin_google_return'){
        window.callback=options.onReturn;
        return 'http://127.0.0.1:43217/takt/'+'f'.repeat(48);
      }
      if(cmd==='open_external_url'){callback.onmessage('p'.repeat(32));return;}
      throw Error(cmd);
    }}};
    const ui=TaktClientSession({authDialog,authForm,authError:authForm.querySelector('[data-auth-error]'),app:document.querySelector('main'),
      session,tr:ru=>ru,requestJson:async(path,opts)=>{
        const body=JSON.parse(opts.body);calls.push({path,body});
        if(path.endsWith('/google/start'))return{url:'https://accounts.google.com/o/oauth2/v2/auth',ticket:'local-ticket'};
        throw Error('End of fixture');
      }});
    ui.bindAuthForm();
    window.mode=name=>{ui.setAuthMode(name);authForm.querySelector('[data-google]').hidden=false;};
    mode('login');authDialog.showModal();
  });
  await page.locator('[data-google]').click();
  await page.waitForFunction(()=>calls.length===2);
  const calls=await page.evaluate(()=>window.calls);
  assert.equal(calls[0].body.mode,'login');
  assert.match(calls[0].body.return_to,/^http:\/\/127.0.0.1:/);
  assert.equal(calls[1].path,'/api/auth/identity');
  assert.deepEqual(calls[1].body,{method:'google',proof:'p'.repeat(32),ticket:'local-ticket'});
  assert.equal(await page.locator('[name=proof]').count(),0);
  await page.evaluate(()=>mode('register'));
  await page.locator('[data-google]').click();
  await page.locator('[name=username]').fill('demo_user');
  await page.locator('[name=display_name]').fill('Demo');
  await page.locator('[name=password]').fill('demo-test-credentials');
  assert.equal(await page.evaluate(()=>calls.length),3);
  await page.locator('[data-auth-submit]').click();
  await page.waitForFunction(()=>calls.length===4);
  const result=await page.evaluate(()=>calls.at(-1));
  assert.equal(result.path,'/api/auth/register');
  assert.equal(result.body.username,'demo_user');
  assert.equal(result.body.method,'google');
  assert.equal(result.body.proof,'p'.repeat(32));
  assert.equal(result.body.password,'demo-test-credentials');
});
