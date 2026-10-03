import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const template=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('revoked VPS sessions show usable password login on phone and desktop',async()=>{
 const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 try {
 for(const width of [390,1280]) {
 const page=await browser.newPage({viewport:{width,height:844}});
 const dialog=template.match(/<dialog class="auth-dialog"[\s\S]*?<\/dialog>/)[0];
 await page.setContent(`<style>${css}</style><main class="messenger-app">${dialog}</main>`);
 await page.addScriptTag({content:`
 const app=document.querySelector('.messenger-app'),authDialog=app.querySelector('[data-auth-dialog]'),authForm=app.querySelector('[data-auth-form]'),authError=app.querySelector('[data-auth-error]'),demoAuth=app.querySelector('[data-demo-auth]');
 let hostedAuth=false,csrfToken='',authMode='register',outboxSessionPaused=false;
 const tr=(ru)=>ru,openAppDialog=dialog=>dialog.showModal(),completeInitialBoot=()=>{};
 const requestStartupJson=async()=>({authenticated:false,hosted_auth:false,session_revoked:true,demo_available:false});
 ${section('  const showAuth =','  const handleStartupFailure =')}
 ${section('  const setAuthMode =','  const syncAttentionIndicator =')}
 globalThis.start=establishFrontendSession;
 `});
 assert.equal(await page.evaluate(()=>start()),false);
 assert.equal(await page.locator('[data-auth-submit]').isVisible(),true);
 assert.equal(await page.locator('input[name=password]').isVisible(),true);
 assert.equal(await page.locator('[data-renew-session]').isVisible(),false);
 assert.match(await page.locator('[data-auth-error]').innerText(),/Войдите заново/);
 await page.locator('input[name=username]').fill('alexey');await page.locator('input[name=password]').fill('test-password');
 await page.locator('[data-auth-submit]').scrollIntoViewIfNeeded();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.close();
 }
 }finally{await browser.close();}
});
