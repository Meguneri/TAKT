import {setAuditAppearance} from './audit-appearance.mjs';
// Check device-local/account appearance and desktop wallpaper recovery in the real UI.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`device-appearance-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const contexts=[];
  const setup=async(name,width,native=false,lateWallpaper=false)=>{
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block',...(native==='android'?{userAgent:'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130.0 Safari/537.36'}:{})});contexts.push(context);
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    await context.addInitScript(()=>{localStorage.setItem('takt.wallpaper.rotate','false');localStorage.setItem('takt.wallpaper.selected','akali');});
    const page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    if(native)await page.route(base+'/',async route=>{const response=await route.fetch();let html=(await response.text()).replace('<html ', `<html data-app-shell="native" data-native-platform="${native==='android'?'android':'windows'}" `);if(lateWallpaper)html=html.replace(/<script[^>]+(?:boot|wallpaper-preferences)\.js[^>]*><\/script>/g,'');await route.fulfill({response,body:html});});
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    return {context,page,auth,name};
  };
  const state=async device=>(await(await device.context.request.get(base+'/api/state')).json()).appearance;
  const settings=async device=>device.page.locator('[data-settings-dialog]').evaluate(node=>{if(!node.open)node.showModal();});
  const close=async device=>device.page.locator('[data-settings-dialog]').evaluate(node=>node.close());
  const selectTheme=async(device,theme)=>{await settings(device);await device.page.locator(`[data-mobile-theme-choice="${theme}"]`).click();};
  const eventually=async fn=>{for(let i=0;i<100;i++){if(await fn())return;await new Promise(done=>setTimeout(done,100));}assert.fail('Expected appearance synchronization');};
  const desktop=await setup('windows',1440,true),phone=await setup('phone',390);
  await setAuditAppearance(desktop.context,base,desktop.auth.csrf_token,{theme:'dark',message_color:'auto'});
  await desktop.page.reload();await desktop.page.locator('.view-card[data-chat-id="1"]').waitFor();
  let desktopWrites=0;desktop.page.on('request',request=>{if(request.method()==='PATCH'&&new URL(request.url()).pathname==='/api/preferences/appearance')desktopWrites++;});
  await settings(desktop);await desktop.page.locator('[data-appearance-scope]').selectOption('device');
  await selectTheme(desktop,'kda-firestar');await desktop.page.locator('[data-message-color-choice="rose"]').click();await close(desktop);
  await desktop.page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='kda-firestar');
  assert.equal((await state(desktop)).theme,'dark');assert.equal(desktopWrites,0);
  await desktop.page.reload();await desktop.page.locator('.view-card[data-chat-id="1"]').waitFor();
  assert.equal(await desktop.page.locator('html').getAttribute('data-theme-variant'),'kda-firestar');assert.equal(await desktop.page.locator('html').getAttribute('data-message-color'),'rose');
  await selectTheme(phone,'graphite');await close(phone);await eventually(async()=>(await state(phone)).theme==='graphite');
  await desktop.page.reload();await desktop.page.locator('.view-card[data-chat-id="1"]').waitFor();
  assert.equal(await desktop.page.locator('html').getAttribute('data-theme-variant'),'kda-firestar');assert.equal(desktopWrites,0);
  const bodyBackground=await desktop.page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage);assert.match(bodyBackground,/kda-desktop-akali\.jpg/);
  await desktop.page.locator('.view-card[data-chat-id="1"]').click();await desktop.page.screenshot({path:resolve(output,'windows-device-only.png')});
  await settings(desktop);await desktop.page.locator('[data-appearance-scope]').selectOption('account');await close(desktop);
  await eventually(async()=>(await state(desktop)).theme==='kda-firestar');assert.equal(desktopWrites,1);
  await phone.page.reload();await phone.page.locator('.view-card[data-chat-id="1"]').waitFor();
  assert.equal(await phone.page.locator('html').getAttribute('data-theme-variant'),'kda-firestar');assert.equal(await phone.page.locator('html').getAttribute('data-message-color'),'rose');
  assert.match(await phone.page.locator('.messenger-app').evaluate(node=>getComputedStyle(node,'::before').backgroundImage),/wallpaper-akali\.png/);
  await settings(phone);await phone.page.locator('[data-appearance-scope]').scrollIntoViewIfNeeded();await phone.page.screenshot({path:resolve(output,'phone-scope-setting.png')});await close(phone);
  const late=await setup('windows-late-wallpaper',2560,true,true);
  assert.equal(await late.page.evaluate(()=>typeof globalThis.TaktWallpaperPreferences),'undefined');
  const fallback=await late.page.evaluate(()=>({ink:getComputedStyle(document.documentElement).getPropertyValue('--wallpaper-ink').trim(),background:getComputedStyle(document.body).backgroundImage}));
  assert.ok(fallback.ink);assert.match(fallback.background,/kda-desktop-akali\.jpg/);
  await late.page.addScriptTag({url:base+'/static/js/wallpaper-preferences.js'});assert.equal(await late.page.locator('[data-wallpaper-settings] select option').count(),10);
  await late.page.addScriptTag({url:base+'/static/js/wallpaper-preferences.js'});assert.equal(await late.page.locator('[data-wallpaper-settings] select option').count(),10,'recovery never duplicates controls or rotation');
  await settings(late);
  const picker=late.page.locator('[data-wallpaper-settings] select');
  await picker.selectOption('firestar');
  assert.equal(await late.page.locator('.kda-lineup').evaluate(node=>getComputedStyle(node).display),'grid');
  const lineup=await late.page.locator('.kda-lineup > i').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node,'::before').backgroundImage));
  assert.deepEqual(lineup.map(image=>image.match(/wallpaper-([a-z]+)\.png/)?.[1]),['akali','ahri','evelynn','kaisa']);
  for(const identity of ['evelynn','evelynn-allout','kaisa','ahri','ahri-baddest','akali','akali-metro','kda-allout','kda-rooftop']){
    await late.page.locator('[data-wallpaper-settings] select').selectOption(identity);
    const extension=['kaisa','akali','kda-allout'].includes(identity)?'jpg':'webp';
    assert.ok((await late.page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage)).includes(`kda-desktop-${identity}.${extension}`));
    const response=await late.context.request.get(base+`/static/images/kda-desktop-${identity}.${extension}`);assert.equal(response.status(),200);
  }
  await close(late);
  await late.page.locator('.view-card[data-chat-id="1"]').click();await late.page.screenshot({path:resolve(output,'windows-wide-recovered.png')});
  await late.page.reload();await late.page.locator('.view-card[data-chat-id="1"]').waitFor();
  // This fixture deliberately strips boot/preferences on every document.
  // Repeat the late script arrival when verifying persisted desktop choices.
  await late.page.addScriptTag({url:base+'/static/js/wallpaper-preferences.js'});
  assert.match(await late.page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage),/kda-desktop-kda-rooftop\.webp/);
  await late.page.setViewportSize({width:390,height:844});await settings(late);
  assert.equal(await late.page.locator('[data-wallpaper-settings] select option').count(),8);
  assert.match(await late.page.locator('.messenger-app').evaluate(node=>getComputedStyle(node,'::before').backgroundImage),/wallpaper-akali\.png/);
  await late.page.setViewportSize({width:1440,height:900});
  assert.equal(await late.page.locator('[data-wallpaper-settings] select').inputValue(),'kda-rooftop');
  await close(late);
  await settings(desktop);await desktop.page.locator('[data-appearance-scope]').scrollIntoViewIfNeeded();await desktop.page.screenshot({path:resolve(output,'desktop-scope-setting.png')});
  const android=await setup('android-wide',1200,'android');
  const androidDesktopRequests=[];android.page.on('request',request=>{if(request.url().includes('/kda-desktop-'))androidDesktopRequests.push(request.url());});
  await selectTheme(android,'kda-firestar');
  const androidMobileChoices=await android.page.locator('[data-wallpaper-settings] select option').count();
  assert.equal(androidMobileChoices,8);
  assert.match(await android.page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage),/wallpaper-akali\.png/);
  await android.page.locator('[data-wallpaper-settings] select').selectOption('ahri');await close(android);
  assert.match(await android.page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage),/wallpaper-ahri\.png/);
  assert.deepEqual(androidDesktopRequests,[],'Existing phone portraits do not fetch landscape images');
  await settings(android);
  for(const [id,file] of [['evelynn-allout','evelynn-allout.webp'],['akali-metro','akali-metro.webp'],['ahri-baddest','ahri-baddest.webp'],['kaisa-portrait','kaisa.jpg']]){
    await android.page.locator('[data-wallpaper-settings] select').selectOption(id);
    assert.ok((await android.page.locator('body').evaluate(node=>getComputedStyle(node).backgroundImage)).includes('kda-desktop-'+file));
  }
  await android.page.locator('[data-wallpaper-settings] select').selectOption('ahri');await close(android);
  await android.page.screenshot({path:resolve(output,'android-wide-mobile-wallpapers.png')});
  report.scenarios.push({androidPortraitsVerified:true,androidMobileChoices});
  for(const device of [desktop,phone,late])assert.equal(await device.page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  report.scenarios.push({deviceOnlyPersists:true,accountWritesSuppressed:true,remoteChangesIgnoredLocally:true,explicitAccountSync:true,phonePortraitPreserved:true,nativeFallbackPalette:true,lateInitialization:true,allDesktopWallpapers:true});
  assert.deepEqual(report.errors,[]);for(const context of contexts)await context.close();
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
