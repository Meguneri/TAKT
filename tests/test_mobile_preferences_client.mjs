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
  const checkSessionCount=async container=>{
    const counter=container.locator('[data-action=sessions] b');
    assert.ok(await counter.isVisible());
    const clipped=await counter.evaluate(b=>{
      const button=b.closest('button'),original=b.textContent;
      for(const node of [button,b]) node.style.fontSize=parseFloat(getComputedStyle(node).fontSize)*2+'px';
      const failures=['2','12','123'].filter(count=>{
        b.textContent=count;
        const digits=document.createRange();
        digits.selectNodeContents(b);
        return digits.getClientRects().length!==1 || b.scrollWidth>b.clientWidth || button.scrollWidth>button.clientWidth;
      });
      b.textContent=original;
      for(const node of [button,b]) node.style.removeProperty('font-size');
      return failures;
    });
    assert.deepEqual(clipped,[],'Active session counts must fit on one line with 200% text');
  };
  await checkSessionCount(dialog.locator('.settings-shell'));
  await shot('settings');
  assert.equal(await dialog.locator('.appearance-scope').isVisible(),false);
  await dialog.locator('[data-settings-page="appearance"]').click({timeout:1500});
  assert.equal(await dialog.locator('.appearance-scope').isVisible(),true);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const preview=dialog.locator('[data-appearance-example]');
  await preview.waitFor({state:'visible',timeout:1400});
  const quote=preview.locator('q');
  const fitsExample=()=>preview.evaluate(el=>el.scrollHeight<=el.clientHeight+1 &&
    el.querySelector('.outgoing').getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom &&
    el.getBoundingClientRect().bottom<=el.nextElementSibling.getBoundingClientRect().top);
  assert.ok(await fitsExample());
  const fill=()=>quote.evaluate(el=>getComputedStyle(el).backgroundColor);
  const plain=await fill();
  await page.evaluate(()=>document.documentElement.dataset.messageColor='plum');
  await page.setViewportSize({width:320,height:562});
  assert.notEqual(await fill(),plain);
  assert.ok(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
  await shot('appearance');
  await dialog.locator('[data-settings-back]').click();
  assert.ok(await dialog.locator('[data-settings-page="appearance"]').evaluate(el=>el===document.activeElement),
    'Back should focus the mobile settings link that opened Appearance');
  const dataPage=dialog.locator('[data-settings-page="data"]');
  const homeTop=await dataPage.evaluate(el=>{
    el.scrollIntoView({block:'center',behavior:'instant'});
    return el.closest('.settings-shell').scrollTop;
  });
  assert.ok(homeTop>0);
  await dataPage.press('Enter');
  await dialog.locator('[data-settings-back]').waitFor({state:'visible',timeout:1500});
  await page.keyboard.press('Escape');
  await dialog.locator('.settings-shell[data-page="home"]').waitFor({timeout:1500});
  assert.ok(await dataPage.evaluate(el=>el===document.activeElement),
    'Escape should return to the visible Data and storage link without closing settings');
  assert.equal(await dialog.locator('.settings-shell').evaluate(el=>el.scrollTop),homeTop);
  await dialog.locator('.mobile-settings-search').fill('Google');
  assert.equal(await dialog.locator('.settings-shell [data-action=account-security]').isVisible(),true);
  await page.evaluate(()=>{commands['close-settings']();commands.settings();});
  await page.setViewportSize({width:1280,height:800});
  // The media query changes before the settings navigation moves to the rail.
  await dialog.locator('.settings-shell[data-wide][data-page="appearance"]').waitFor({timeout:1500});
  assert.ok(await dialog.locator('.settings-nav').isVisible());
  assert.ok(await dialog.locator('.appearance-scope').isVisible());
  assert.ok(await fitsExample());
  const rail=dialog.locator('.settings-nav');
  await checkSessionCount(rail);
  const storage=rail.locator('[data-settings-page="data"]');
  assert.equal(await dialog.locator('[data-action=privacy]').count(),1);
  assert.equal(await rail.locator('[data-action=privacy]').isVisible(),true);
  assert.equal(await dialog.locator('[data-action=clear-cache]').isVisible(),false);
  await rail.locator('input').fill('кэш');
  await rail.locator('input').press('ArrowDown');
  assert.ok(await storage.evaluate(el=>el===document.activeElement));
  await storage.press('Enter');
  assert.ok(await dialog.locator('[data-cache-current]').isVisible());
  assert.equal(await dialog.locator('[data-cache-settings-hint]').isVisible(),false);
  await dialog.locator('.cache-details summary').click();
  assert.ok(await dialog.locator('[data-cache-settings-hint]').isVisible());
  assert.equal(await dialog.locator('.appearance-scope').isVisible(),false);
  await page.setViewportSize({width:360,height:690});
  await dialog.locator('.settings-shell:not([data-wide]) [data-settings-page="data"]').waitFor({timeout:1500});
  assert.equal(await dialog.locator('[data-action=privacy]').isVisible(),true);
  await page.setViewportSize({width:1280,height:800});
  await page.evaluate(()=>{commands['close-settings']();commands.settings();});
  assert.equal(await dialog.locator('[data-action=privacy]').count(),1);
  assert.equal(await rail.locator('[data-settings-page="appearance"][aria-current="page"]').isVisible(),true);
  await page.evaluate(()=>{commands['close-settings']();const d=document.querySelector('[data-native-update-dialog]');d.querySelector('p').textContent='У вас актуальная версия 0.8.201.';d.showModal();});
  await shot('update');
});

test('settings starts one read per tap and ignores dismissed, superseded and other-account responses',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true});
  await page.setContent(`<dialog><button data-action="sessions"><span>Устройства</span></button>
    <button data-action="trash">Корзина</button><button data-settings-page="data">Данные</button>
    <input type="search"></dialog>`);
  await page.addScriptTag({content:read('static/js/settings-commands.js')});
  await page.evaluate(()=>{
    const dialog=document.querySelector('dialog');
    dialog.showModal();
    const tasks=[], seen=[], errors=[];
    const state={generation:1,chatId:1};
    const read=signal=>new Promise((resolve,reject)=>tasks.push({signal,resolve,reject}));
    const enterPage=window.TaktSettingsPages({
      dialog, topAppDialog:()=>dialog.open?dialog:null, showToast:message=>errors.push(message), tr:r=>r,
      getSessionGeneration:()=>state.generation,getActiveChatId:()=>state.chatId,
      pages:new Map([['sessions',read],['trash',read],['data',read]]),
    });
    for (const button of dialog.querySelectorAll('button')) {
      button.onclick=()=>enterPage(button,value=>seen.push(value));
    }
    Object.assign(window,{dialog,tasks,seen,state,errors});
  });
  const devices=page.locator('[data-action=sessions]'),trash=page.locator('[data-action=trash]');
  const data=page.locator('[data-settings-page=data]');
  await devices.locator('span').tap();
  await devices.tap();
  assert.equal(await page.evaluate(()=>tasks.length),1);
  assert.equal(await devices.getAttribute('aria-busy'),'true');
  await trash.tap();
  assert.equal(await page.evaluate(()=>tasks[0].signal.aborted),true);
  await page.evaluate(()=>{tasks[0].resolve('late');tasks[1].resolve('trash');});
  assert.deepEqual(await page.evaluate(()=>seen),['trash']);
  await devices.press('Enter');
  await page.evaluate(()=>{state.generation++;tasks[2].resolve('old account');});
  await devices.tap();
  await page.evaluate(()=>{state.chatId++;tasks[3].resolve('other chat');});
  await data.tap();
  await page.evaluate(()=>{dialog.close();tasks[4].resolve(51);});
  await page.waitForFunction(()=>!document.querySelector('[aria-busy]'));
  await page.evaluate(()=>dialog.showModal());
  await data.tap();
  await page.evaluate(()=>tasks[5].resolve(62));
  await trash.tap();
  await page.evaluate(()=>tasks[6].reject(new Error('offline')));
  await devices.tap();
  await page.locator('input').fill('Тема');
  await page.evaluate(()=>tasks[7].resolve('replaced by search'));
  assert.deepEqual(await page.evaluate(()=>({seen,errors})),{seen:['trash',62],errors:['offline']});
  assert.equal(await page.locator('[aria-busy]').count(),0);
});
