import {setAuditAppearance} from './audit-appearance.mjs';
// Real app image selection: preserve the existing crop, tint, layout and motion.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';
import {settleAuditLayout} from './audit-layout-settled.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`cosmos-resolution-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
const checkWallpaperDuringTyping = async (page, width, height, canvas) => {
  // Theme changes and keyboard resizing must be measured independently.
  await settleAuditLayout(code => page.evaluate(code));
  const wallpaper = await page.evaluate(() => document.documentElement.dataset.themeVariant==='cosmos'
    ? ['.cosmos-parallax',null] : ['.messenger-app','::before']);
  const measure = () => page.evaluate(([selector, pseudo]) => {
    const el = document.querySelector(selector);
    const style = getComputedStyle(el, pseudo);
    return {image:style.backgroundImage, height:style.height,
      y:el.getBoundingClientRect().top + (pseudo ? parseFloat(style.top) : 0)};
  }, wallpaper);
  await page.waitForFunction(({wallpaper:[selector,pseudo],canvas}) => {
    const el = document.querySelector(selector);
    const style = getComputedStyle(el,pseudo);
    return parseFloat(style.height) === canvas.height
      && Math.abs(el.getBoundingClientRect().top + (pseudo ? parseFloat(style.top) : 0) - canvas.y) < 0.5;
  }, {wallpaper,canvas});
  assert.equal(await page.locator('.chat-panel').evaluate(el=>getComputedStyle(el,'::before').backgroundImage),'none');
  const before = await measure();
  assert.match(before.image, /url\(/);
  assert.ok(parseFloat(before.height) > 0);
  const input = page.locator('[data-message-input]');
  await input.focus();
  await page.setViewportSize({ width, height: height - 290 });
  await page.waitForFunction(expected => document.documentElement.style.getPropertyValue('--takt-viewport-height') === `${expected}px`, height - 290);
  assert.equal(await page.locator('html').getAttribute('data-composer-keyboard'), '');
  await input.fill('Проверка положения фона');
  assert.deepEqual(await measure(), before, 'Typing in the resized viewport must preserve the wallpaper canvas');
  await input.fill('');
  await input.blur();
  await page.setViewportSize({ width, height });
  await page.waitForFunction(expected => document.documentElement.style.getPropertyValue('--takt-viewport-height') === `${expected}px`, height);
  assert.deepEqual(await measure(), before, 'Closing the keyboard must keep the same wallpaper crop');
};
const geometry=()=>{
  const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
  const image=document.querySelector('[data-cosmos-panorama]'),style=getComputedStyle(image);
  return{app:rect('.app-shell'),rail:rect('.nav-rail'),list:rect('.list-panel'),chat:rect('.chat-panel'),panorama:rect('[data-cosmos-panorama]'),
    panoramaLayout:{left:style.left,top:style.top,width:style.width,height:style.height,origin:style.transformOrigin},filter:style.filter,objectPosition:style.objectPosition,objectFit:style.objectFit};
};
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  let baseline;
  const cases=[['before-1440p',2560,1440,1,'cosmos','cosmos-real-sky-fast.jpg',true],
    ['compact',1280,720,1,'cosmos','cosmos-real-sky-fast.jpg'],['full-hd',1920,1080,1,'cosmos','cosmos-real-sky.jpg'],
    ['desktop-1440p',2560,1440,1,'cosmos','cosmos-real-sky-6000.webp'],['high-dpi',1440,900,2,'cosmos','cosmos-real-sky-6000.webp'],
    ['desktop-4k',3840,2160,1,'cosmos','cosmos-real-sky-6000.webp'],['motion-1440p',2560,1440,1,'cosmos','cosmos-real-sky-6000.webp',false,true],
    ['mobile',390,844,3,'cosmos',null],['graphite',1920,1080,1,'graphite',null]];
  for(const[name,width,height,deviceScaleFactor,theme,expected,old=false,motion=false]of cases){
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor,reducedMotion:motion?'no-preference':'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.addInitScript(theme=>localStorage.setItem('takt.theme',theme),theme);
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    const appearance=await setAuditAppearance(context,base,auth.csrf_token,{theme,message_color:'auto'});
    assert.equal(appearance.status(),200,'Fixture account and local theme agree before loading the page');
    await context.addInitScript(()=>{localStorage.setItem('takt.wallpaper.rotate','false');localStorage.setItem('takt.wallpaper.selected','nebula');});page=await context.newPage();
    if(old)await page.route(base+'/',async route=>{const response=await route.fetch();await route.fulfill({response,body:(await response.text()).replace(/ data-cosmos-(?:srcset|sizes)="[^"]*"/g,'')});});
    const requested=[];page.on('request',request=>{if(/cosmos-real-sky/.test(request.url()))requested.push(new URL(request.url()).pathname.split('/').at(-1));});
    page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);await page.evaluate(()=>document.fonts.ready);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    if(expected){
      await page.waitForFunction(()=>{const image=document.querySelector('[data-cosmos-panorama]');return image.complete&&image.naturalWidth>0&&image.classList.contains('is-ready');});
      const current=await page.locator('[data-cosmos-panorama]').evaluate(image=>new URL(image.currentSrc).pathname.split('/').at(-1));
      assert.equal(current,expected,`${name}: resolution matches the actual render budget`);
      assert.deepEqual(requested,[expected],`${name}: preload and panorama request exactly one candidate`);
      const bounds=await page.evaluate(geometry);
      if(old)baseline=bounds;
      if(name==='desktop-1440p'){
        // The preserved passive drift has a different phase in each new context.
        const{panorama:before,...beforeLayout}=baseline,{panorama:after,...afterLayout}=bounds;
        assert.deepEqual(afterLayout,beforeLayout,'App layout, cover crop, overscan and tint stay identical');
        assert.ok(Math.abs(after.width-before.width)<.01&&Math.abs(after.height-before.height)<.01,'Parallax scale is preserved');
      }
      if(!old){
        const pixels={'cosmos-real-sky-fast.jpg':2560,'cosmos-real-sky.jpg':3200,'cosmos-real-sky-6000.webp':6000}[current];
        const required=Math.max(bounds.panorama.width,bounds.panorama.height*2)*deviceScaleFactor;
        assert.ok(pixels>=required-3,`${name}: ${pixels} source pixels cover ${required} display pixels`);
      }
      if(old||name==='desktop-1440p'){
        await page.screenshot({path:resolve(output,`${name}.png`)});
        await page.screenshot({path:resolve(output,`${name}-detail.png`),clip:{x:1550,y:580,width:850,height:480}});
      }
      const scenario={name,width,height,deviceScaleFactor,current,requested:[...requested],passed:true};
      if(motion){
        await page.bringToFront();
        const before=await page.locator('[data-cosmos-panorama]').evaluate(node=>getComputedStyle(node).transform);
        await page.mouse.move(width*.8,height*.3);
        const frames=await page.evaluate(()=>new Promise(done=>{const times=[];const frame=time=>{times.push(time);if(times.length===46)done(times.slice(1).map((time,i)=>time-times[i]));else requestAnimationFrame(frame);};requestAnimationFrame(frame);}));
        const p95=frames.slice().sort((a,b)=>a-b)[Math.floor(frames.length*.95)];
        assert.ok(p95<120,`Background animation stalled: p95=${p95}ms`);
        assert.notEqual(await page.locator('[data-cosmos-panorama]').evaluate(node=>getComputedStyle(node).transform),before,'The original parallax keeps moving');
        scenario.frameP95Ms=p95;
      }
      if(name==='compact'){
        await page.locator('[data-cosmos-panorama]').evaluate(node=>globalThis.auditPanorama=node);
        await page.waitForFunction(()=>{const retained=document.querySelector('[data-cosmos-retained]');return retained?.complete&&retained.naturalWidth>0;});
        let releaseDetail,requestedDetail;
        const waiting=new Promise(done=>{requestedDetail=done;});
        await page.route('**/cosmos-real-sky-6000.webp?*',async route=>{requestedDetail();await new Promise(done=>{releaseDetail=done;});await route.continue().catch(()=>{});});
        await page.setViewportSize({width:2560,height:1440});
        try{
          await waiting;
          await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-cosmos-retained]')).visibility==='visible');
          const frames=await page.evaluate(()=>new Promise(done=>{const samples=[];const frame=()=>{samples.push([...document.querySelectorAll('.cosmos-panorama')].some(image=>image.complete&&image.naturalWidth>0&&getComputedStyle(image).visibility==='visible'));if(samples.length===16)done(samples);else requestAnimationFrame(frame);};requestAnimationFrame(frame);}));
          assert.equal(frames.every(Boolean),true,'A decoded panorama remains painted while a maximized window waits for its larger source');
          scenario.retainedResizeFrames=frames.length;
          await page.screenshot({path:resolve(output,'resize-waiting-for-detail.png')});
        }finally{releaseDetail?.();}
        await page.waitForFunction(()=>{const image=document.querySelector('[data-cosmos-panorama]');return image.currentSrc.includes('cosmos-real-sky-6000.webp')&&image.complete&&image.naturalWidth>0&&getComputedStyle(image).visibility==='visible';});
        assert.equal(await page.locator('[data-cosmos-panorama]').evaluate(node=>node===globalThis.auditPanorama),true,'Resize keeps the same panorama element');
        scenario.resizeRequested=[...requested];assert.deepEqual(requested,['cosmos-real-sky-fast.jpg','cosmos-real-sky-6000.webp']);
      }
      report.scenarios.push(scenario);
    }else{
      await page.waitForFunction(()=>!document.querySelector('#messenger-app').classList.contains('is-booting'));
      assert.deepEqual(requested,[],`${name}: no unused raster panorama download`);
      if(name==='mobile') {
        await page.evaluate(()=>{
          const root=document.documentElement;
          root.dataset.appShell='native';root.dataset.nativePlatform='android';
          root.style.setProperty('--takt-native-safe-top','32px');
          root.style.setProperty('--takt-native-safe-bottom','24px');
        });
        assert.match(await page.locator('.cosmos-parallax').evaluate(node=>getComputedStyle(node).backgroundImage),/cosmos-mobile-nebula\.png/);
        const portrait=await page.evaluate(async()=>{
          const image=new Image();image.src='/static/images/cosmos-mobile-nebula.png';await image.decode();
          return {width:image.naturalWidth,height:image.naturalHeight};
        });
        assert.ok(portrait.width>=800 && portrait.height/portrait.width>2);
        assert.equal(await page.locator('.cosmos-mobile-credit').count(),0);
        await page.screenshot({path:resolve(output,'mobile-list.png')});
        await page.locator('.view-card[data-chat-id="1"]').click();
        await page.waitForTimeout(450);
        await page.screenshot({path:resolve(output,'mobile-chat.png')});
        await checkWallpaperDuringTyping(page,width,height,{height,y:0});
        await page.locator('[data-mobile-theme-choice="kda-firestar"]').evaluate(node=>node.click());
        await page.waitForFunction(()=>document.documentElement.dataset.themeVariant==='kda-firestar');
        await checkWallpaperDuringTyping(page,width,height,{height,y:0});
        for (const wallpaper of ['evelynn','kaisa','ahri','akali','evelynn-allout','akali-metro','ahri-baddest','kaisa-portrait']) {
          await page.locator('[data-wallpaper-settings] select').evaluate((select,value)=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));},wallpaper);
          assert.equal(await page.evaluate(()=>document.documentElement.dataset.mobileWallpaper),wallpaper);
          assert.equal(await page.locator('[data-wallpaper-settings] input').isChecked(),false);
          const background=await page.locator('.messenger-app').evaluate(node=>getComputedStyle(node,'::before').backgroundImage);
          assert.ok(background.includes(wallpaper==='kaisa-portrait'?'kda-desktop-kaisa.jpg':wallpaper));
          await page.screenshot({path:resolve(output,`mobile-wallpaper-${wallpaper}.png`)});
          await page.locator('[data-action="mobile-back"]').click();
          await page.waitForTimeout(350);
          const chrome=await page.evaluate(()=>{
            const style=selector=>getComputedStyle(document.querySelector(selector));
            const app=document.querySelector('.messenger-app').getBoundingClientRect();
            return {canvas:getComputedStyle(document.querySelector('.messenger-app'),'::before').backgroundImage,top:app.top,
              listBackground:style('.list-panel').backgroundImage,
              railBackground:style('.nav-rail').backgroundColor,railBottom:document.querySelector('.nav-rail').getBoundingClientRect().bottom,
              listColor:style('.list-panel').backgroundColor,shade:getComputedStyle(document.querySelector('.messenger-app'),'::after').backgroundColor,
              fade:getComputedStyle(document.querySelector('.nav-rail'),'::before').backgroundImage,
              icon:style('.rail-button:not(.is-active)').color,
              headerIcon:style('.list-header .icon-button').color,
              safeTop:document.querySelector('.app-shell').getBoundingClientRect().top};
          });
          assert.ok(chrome.canvas.includes(wallpaper==='kaisa-portrait'?'kda-desktop-kaisa.jpg':wallpaper));
          assert.equal(chrome.top,0);assert.equal(chrome.safeTop,32);
          assert.equal(chrome.listBackground,'none');assert.notEqual(chrome.shade,'rgba(0, 0, 0, 0)');assert.equal(chrome.railBackground,'rgba(0, 0, 0, 0)');
          assert.equal(chrome.railBottom,height-24);assert.equal(chrome.railBackground,chrome.listColor);assert.equal(chrome.fade,'none');
          assert.equal(chrome.icon,chrome.headerIcon,'Header and navigation use the same wallpaper palette');
          await page.screenshot({path:resolve(output,`mobile-chrome-${wallpaper}.png`)});
          if (['evelynn','kaisa','ahri','akali'].includes(wallpaper)) {
            const card=await page.locator('.view-card[data-chat-id="1"]').evaluate(node=>({background:getComputedStyle(node).backgroundColor,border:getComputedStyle(node).borderTopWidth}));
            assert.notEqual(card.background,'rgba(0, 0, 0, 0)');assert.equal(card.border,'1px');
          }
          await page.locator('.view-card[data-chat-id="1"]').click();await page.waitForTimeout(350);
        }
        await page.locator('[data-action="mobile-back"]').click();await page.waitForTimeout(350);
        await page.locator('.mobile-settings-button').click();
        await page.locator('[data-settings-dialog][open] [data-settings-page="appearance"]:visible').click();
        const chooser=page.locator('[data-wallpaper-settings] select');
        await chooser.waitFor({state:'visible'});
        await chooser.click();
        await page.locator('.app-choice-dialog[open]').waitFor();
        await page.screenshot({path:resolve(output,'mobile-themed-choice.png')});
        await page.locator('.app-choice-dialog').getByRole('option',{name:'Эвелинн',exact:true}).click();
        assert.equal(await chooser.inputValue(),'evelynn');
        assert.equal(await page.locator('[data-wallpaper-settings] input').isChecked(),false);
        await page.locator('.app-choice-dialog').waitFor({state:'detached'});
        await chooser.focus();await page.keyboard.press('Enter');
        await page.locator('.app-choice-dialog[open]').waitFor();
        await page.keyboard.press('End');await page.keyboard.press('Enter');
        assert.equal(await chooser.inputValue(),'kaisa-portrait');
        assert.equal(await page.locator('html').getAttribute('data-mobile-wallpaper'),'kaisa-portrait');
        await page.locator('.app-choice-dialog').waitFor({state:'detached'});
        await chooser.focus();await page.keyboard.press('Enter');
        await page.locator('.app-choice-dialog[open]').waitFor();
        await page.keyboard.press('ArrowUp');await page.keyboard.press('Enter');
        assert.equal(await chooser.inputValue(),'ahri-baddest');
        await page.locator('.app-choice-dialog').waitFor({state:'detached'});
        assert.equal(await page.locator('canvas.aurora-wallpaper').count(),0);
        await chooser.click();await page.keyboard.press('Escape');
        // Native dialog cancellation queues its close event; the picker removes
        // itself in that handler. Check the completed close, not the same task.
        await page.locator('.app-choice-dialog').waitFor({state:'detached',timeout:2000});
        assert.equal(await page.locator('.app-choice-dialog').count(),0);
        assert.equal(await chooser.isVisible(),true,'Closing the chooser preserves its parent settings');
        await chooser.click();
        assert.equal(await page.evaluate(()=>!window.dispatchEvent(new CustomEvent('takt-native-back',{cancelable:true}))),true);
        await page.waitForFunction(()=>!document.querySelector('.app-choice-dialog'));
        assert.equal(await chooser.isVisible(),true);

      }
      report.scenarios.push({name,width,height,deviceScaleFactor,requested,passed:true});
    }
    console.log('Passed',name);await context.close();
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
