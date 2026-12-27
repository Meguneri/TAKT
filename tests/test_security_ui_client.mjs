import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/client-session.js',import.meta.url),'utf8');
const template=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const sizingSource=readFileSync(new URL('../static/js/composer-sizing.js',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('revoked VPS sessions show usable password login on phone and desktop',async()=>{
 const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 try {
 for(const width of [390,1280]) {
 const page=await browser.newPage({viewport:{width,height:844}});
 const dialog=template.match(/<dialog class="auth-dialog"[\s\S]*?<\/dialog>/)[0];
 await page.setContent(`<style>${css}</style><main class="messenger-app"><button data-action="account-security">Security</button>${dialog}</main>`);
 await page.addScriptTag({content:`
 const app=document.querySelector('.messenger-app'),authDialog=app.querySelector('[data-auth-dialog]'),authForm=app.querySelector('[data-auth-form]'),authError=app.querySelector('[data-auth-error]'),demoAuth=app.querySelector('[data-demo-auth]');
 const session={hostedAuth:false,csrfToken:'',authMode:'register',outboxSessionPaused:false,cachedStartupPending:false,startupViewGeneration:0};
 ${sizingSource}
 const draftHost=document.createElement('div'), draftInput=document.createElement('textarea');
 draftInput.value='Private draft';draftHost.append(draftInput);app.append(draftHost);
 const composerSizing=window.TaktComposerSizing(draftInput,()=>!app.classList.contains('is-locked'));
 const writeComposerJournal=()=>{};writeComposerJournal.last={value:'Private draft'};
 const startupCache=null, invalidateStateRequests=()=>{}, resetAccountSecurity=()=>{}, closeDisputeAnalysis=()=>{};
 globalThis.downloadResets=0; const resetDownloadStatus=()=>{globalThis.downloadResets++;};
 const resetJournalDeduplication=()=>{writeComposerJournal.last=null;};
 const tr=(ru)=>ru,openAppDialog=dialog=>dialog.showModal(),completeInitialBoot=()=>{},cancelVoiceRecording=()=>{},cancelStartupJson=()=>{};
 const requestStartupJson=async()=>({authenticated:false,hosted_auth:false,session_revoked:true,demo_available:false});
 ${section('  const showAuth =','  const handleStartupFailure =')}
 ${section('  const setAuthMode =','  const bootAuthenticated =')}
 globalThis.start=establishFrontendSession;globalThis.setMode=setAuthMode;
 `});
 assert.equal(await page.evaluate(async()=>{
  composerSizing.schedule(); await new Promise(requestAnimationFrame);
  if (draftHost.children[1]?.value !== 'Private draft') throw new Error('Expected a draft in the measuring element');
  return start();
 }),false);
 assert.equal(await page.evaluate(()=>globalThis.downloadResets),1);
 assert.equal(await page.evaluate(()=>draftHost.children.length),1);
 assert.equal(await page.evaluate(()=>writeComposerJournal.last),null);
 assert.equal(await page.locator('[data-auth-submit]').isVisible(),true);
 assert.equal(await page.locator('input[name=password]').isVisible(),true);
 assert.equal(await page.locator('[data-renew-session]').isVisible(),false);
 assert.match(await page.locator('[data-auth-error]').innerText(),/Войдите заново/);
 assert.equal(await page.locator('#auth-title').innerText(),'Войти в Такт');
 await page.evaluate(()=>setMode('register'));
 assert.equal(await page.locator('#auth-title').innerText(),'Создать аккаунт');
 assert.equal(await page.locator('[data-auth-name]').isVisible(),true);
 await page.evaluate(()=>setMode('recover'));
 assert.equal(await page.locator('#auth-title').innerText(),'Восстановить доступ');
 assert.equal(await page.locator('[name=recovery_code]').isEnabled(),true);
 assert.equal(await page.locator('[name=password]').getAttribute('autocomplete'),'new-password');
 await page.locator('[name=recovery_code]').fill('SECRET-ONCE');
 await page.evaluate(()=>setMode('login'));
 assert.equal(await page.locator('[name=recovery_code]').inputValue(),'');
 assert.equal(await page.locator('[name=recovery_code]').isDisabled(),true);
 await page.locator('input[name=username]').fill('alexey');await page.locator('input[name=password]').fill('test-password');
 await page.locator('[data-auth-submit]').scrollIntoViewIfNeeded();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.close();
 }
 }finally{await browser.close();}
});

test('explicit Sites sign-in after a revoked session goes through platform sign-out', async () => {
  const vm = await import('node:vm');
  const window = {location:{href:'https://fixture.invalid/'}};
  const localStorage = new Map();
  vm.runInNewContext(readFileSync(new URL('../static/js/account-actions.js', import.meta.url), 'utf8'), {
    window, crypto, localStorage:{setItem:(key,value) => localStorage.set(key,value)},
  });
  const session = {hostedAuth:false}, authError = {};
  let code = 'SESSION_REVOKED';
  const actions = window.TaktAccountActions({
    session, authDialog:{open:true}, authError,
    requestJson: async () => { throw Object.assign(new Error(code), {code}); },
  });
  await actions.renewSession();
  assert.equal(authError.textContent, 'SESSION_REVOKED');
  assert.equal(localStorage.size, 0);
  session.hostedAuth = true;
  code = 'NETWORK_UNAVAILABLE';
  await actions.renewSession();
  assert.equal(authError.textContent, code);
  assert.equal(localStorage.size, 0);
  assert.equal(window.location.href, 'https://fixture.invalid/');
  code = 'SESSION_REVOKED';
  await actions.renewSession();
  assert.match(localStorage.get('takt.device.id'), /^[a-f0-9]{32}$/);
  assert.equal(window.location.href, '/signout-with-chatgpt?return_to=/');
});
