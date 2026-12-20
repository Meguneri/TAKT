import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const html = read('templates/messenger.html');
const icons = html.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const dialogs = html.match(/<dialog class="auth-dialog"[\s\S]*?<\/dialog>\s*<dialog data-native-update-dialog[\s\S]*?<\/dialog>\s*<dialog data-settings-dialog[\s\S]*?<\/dialog>/)[0]
  .replaceAll(/src="[^"]+"/g,'src="data:image/svg+xml;base64,'+Buffer.from(read('static/icons/favicon.svg')).toString('base64')+'"');
test('settings pages, authentication and update fit phone, keyboard and desktop',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  await page.setContent(`<!doctype html><html lang="ru" data-theme="dark" data-theme-variant="graphite"><style>${read('static/css/messenger.css')+read('static/css/account-security.css')}</style><body>${icons}<main class="messenger-app">${dialogs}</main></body></html>`);
  await page.addScriptTag({content:read('static/js/settings-commands.js')});
  const shot=async name=>{if(process.env.TAKT_SHOTS)await page.screenshot({path:process.env.TAKT_SHOTS+'/'+name+'.png'});};
  await page.evaluate(()=>{
    const auth=document.querySelector('[data-auth-dialog]');
    auth.querySelector('[data-google]').hidden=false;
    auth.querySelector('[data-cancel-account-switch]').hidden=false;
    auth.showModal();
  });
  for(const [width,height] of [[390,844],[320,391],[1280,800]]){
    await page.setViewportSize({width,height});
    const auth=page.locator('.auth-shell');
    const google=auth.locator('[data-google]'), login=auth.locator('[name=username]');
    assert.ok(Math.abs((await google.boundingBox()).width-(await login.boundingBox()).width)<1);
    assert.ok(await auth.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot('auth-'+width);
    await auth.locator('[data-auth-submit]').scrollIntoViewIfNeeded();
    assert.ok((await auth.locator('[data-auth-submit]').boundingBox()).y < height);
    await auth.evaluate(el=>el.scrollTop=0);
  }
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{
    document.querySelector('[data-auth-dialog]').close();
    const settingsDialog=document.querySelector('[data-settings-dialog]');
    settingsDialog.querySelector('[data-native-update-settings]').hidden=false;
    settingsDialog.querySelector('[data-native-update-version]').textContent='Версия 0.8.201';
    window.commands=TaktSettingsCommands({settingsDialog,tr:r=>r,session:{serverState:{current_user:{display_name:'Иван',username:'ivan'}}},
      refreshCacheSettingsHint(){},closeFloatingMenus(){},openAppDialog:d=>d.showModal()});
    commands.settings();
  });
  const dialog=page.locator('[data-settings-dialog]');
  await shot('settings');
  assert.equal(await dialog.locator('.appearance-scope').isVisible(),false);
  await dialog.locator('[data-settings-page="appearance"]').click({timeout:1500});
  assert.equal(await dialog.locator('.appearance-scope').isVisible(),true);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await shot('appearance');
  await dialog.locator('[data-settings-back]').click();
  await dialog.locator('.mobile-settings-search').fill('Google');
  assert.equal(await dialog.locator('.settings-shell [data-action=account-security]').isVisible(),true);
  await page.evaluate(()=>{commands['close-settings']();commands.settings();});
  await page.setViewportSize({width:1280,height:800});
  assert.ok(await dialog.locator('.settings-nav').isVisible());
  assert.ok(await dialog.locator('.appearance-scope').isVisible());
  await page.evaluate(()=>{commands['close-settings']();const d=document.querySelector('[data-native-update-dialog]');d.querySelector('p').textContent='У вас актуальная версия 0.8.201.';d.showModal();});
  await shot('update');
});
