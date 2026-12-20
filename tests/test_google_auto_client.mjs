import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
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

test('the Google callback is available only to the installed Takt main window', () => {
  assert.match(read('src-tauri/src/lib.rs'), /google_return::begin_google_return,/);
  assert.match(read('src-tauri/build.rs'), /"begin_google_return"/);
  const caps = readdirSync(new URL('../src-tauri/capabilities/',import.meta.url))
    .filter(name=>name.endsWith('.json')).map(name=>JSON.parse(read('src-tauri/capabilities/'+name)));
  const grants=caps.filter(cap=>cap.permissions.includes('allow-begin-google-return'));
  assert.equal(grants.length,1);
  assert.deepEqual(grants[0].windows,['main']);
  assert.deepEqual(grants[0].platforms,['android','macOS','windows']);
  assert.equal(grants[0].local,true);
  assert.equal(grants[0].remote,undefined);
});

test('Google uses the bundled full-colour sign-in artwork on both entry points',()=>{
  assert.match(read('templates/messenger.html'), /data-google hidden><span class="google-mark"/);
  assert.match(read('static/js/account-security.js'), /make\('span',\s*'google-mark'\)/);
  assert.match(read('static/css/account-security.css'), /\.google-mark\s*\{[^}]*\.\.\/icons\/google\.svg/);
  const svg=read('static/icons/google.svg');
  for(const color of ['4285F4','34A853','FBBC05','EA4335']) assert.ok(svg.includes('#'+color));
});

test('Android native rejections show a useful error, leave no stray cancel and allow retry',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  page.setDefaultTimeout(5000);
  const auth=read('templates/messenger.html').match(/<dialog class="auth-dialog"[\s\S]*?<\/dialog>/)[0];
  await page.setContent('<html data-app-shell="native" data-native-platform="android"><main><button data-action="account-security"></button>'+auth+'</main></html>');
  await page.addScriptTag({content:read('static/js/client-session.js')});
  await page.evaluate(async()=>{
    const authDialog=document.querySelector('dialog'),authForm=document.querySelector('form');
    window.__TAURI__={core:{Channel:class{},invoke:async(cmd,options)=>{
      if(cmd===window.blocked) throw 'Command '+cmd+' not allowed by ACL';
      if(cmd==='begin_google_return'){
        window.callback=options.onReturn;
        return 'http://127.0.0.1:43217/takt/'+'f'.repeat(48);
      }
      if(cmd==='open_external_url') callback.onmessage('p'.repeat(32));
    }}};
    const ui=TaktClientSession({authDialog,authForm,authError:authForm.querySelector('[data-auth-error]'),
      app:document.querySelector('main'),session:{authMode:'login'},tr:ru=>ru,
      requestStartupJson:async()=>({google_available:true,authenticated:false}),
      prepareDeviceKey:async()=>{},waitForClientOperation:p=>p,openAppDialog:d=>d.showModal(),
      composerSizing:{clear(){}},cancelStartupJson(){},invalidateStateRequests(){},resetAccountSecurity(){},
      resetJournalDeduplication(){},cancelVoiceRecording(){},closeDisputeAnalysis(){},completeInitialBoot(){},
      requestJson:async path=>{
        if(path.endsWith('/google/start'))return{url:'https://accounts.google.com/o/oauth2/v2/auth',ticket:'local-ticket'};
        throw new Error('Unexpected request');
      }});
    ui.bindAuthForm();ui.setAuthMode('login');await ui.resumeStartupSession();
  });
  for(const [cmd,msg] of [['begin_google_return',/Google/],['open_external_url',/браузер/]]){
    await page.evaluate(cmd=>window.blocked=cmd,cmd);
    await page.locator('[data-google]').tap();
    const error=page.locator('[data-auth-error]');
    await error.waitFor({state:'visible'});
    assert.match(await error.textContent(),msg);
    assert.doesNotMatch(await error.textContent(),/ACL|begin_google_return|open_external_url/);
    assert.ok(await page.locator('[data-google-cancel]').isHidden());
    assert.ok(await page.locator('[data-google-status]').isHidden());
    assert.ok(await page.locator('[data-google]').isEnabled());
    assert.ok(await page.locator('[data-auth-submit]').isEnabled());
    await page.evaluate(async()=>{
      try { await TaktIdentity.google('link'); throw Error('unexpected success'); }
      catch(error){ if(!error.message?.includes('Google') && !error.message?.includes('браузер')) throw Error('Missing link failure message'); }
    });
  }
  await page.evaluate(()=>window.blocked=null);
  assert.deepEqual(await page.evaluate(()=>TaktIdentity.google('link')),{ticket:'local-ticket',proof:'p'.repeat(32)});
});
