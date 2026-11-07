import {setAuditAppearance} from './audit-appearance.mjs';
// Real app sound settings: preview, persistence, keyboard and mobile back.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`notification-tones-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for (const [name,width,height,theme,android] of [['desktop',1280,900,'dark',false],['mobile',390,844,'cosmos',false],['compact-light',320,640,'light',false],['android',390,844,'dark',true]]) {
    const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    await context.addInitScript(({theme,android})=>{
      localStorage.setItem('takt.theme',theme);localStorage.setItem('takt.wallpaper.rotate','false');localStorage.setItem('takt.wallpaper.selected','evelynn');
      window.tonePlayed=[];const play=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(){const result=play.call(this);result.then(()=>window.tonePlayed.push(this.src),()=>{});return result;};
      if(android){let selected=localStorage.getItem('android.test.tone')||'system';window.TaktFirebasePush={getNotificationTone:()=>selected,setNotificationTone:id=>{selected=id;localStorage.setItem('android.test.tone',id);return true;},stopNotificationTonePreview:()=>{}};}
    },{theme,android});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    await setAuditAppearance(context,base,auth.csrf_token,{theme,message_color:'auto'});
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').waitFor();
    const settings=async()=>{if(width<821)await page.locator('.mobile-settings-button').click();else{await page.locator('[data-action="profile"]').click();await page.locator('[data-profile-popover] [data-action="settings"]').click();}};
    await settings();await page.locator('[data-action="notification-sounds"]').click();
    const dialog=page.locator('.notification-sound-dialog');await dialog.waitFor();
    assert.equal(await dialog.getByRole('radio').count(),android?7:6);
    await dialog.getByRole('button',{name:'Послушать: Капля',exact:true}).click();
    await page.waitForFunction(()=>window.tonePlayed.some(url=>url.includes('drop-v1.wav')));
    assert.equal(await page.evaluate(()=>TaktNotificationSounds.selected()),android?'system':'classic');
    await dialog.locator('[data-tone="pulse"]').click();
    assert.equal(await dialog.locator('[data-tone="pulse"]').getAttribute('aria-checked'),'true');
    assert.equal(await page.evaluate(()=>localStorage.getItem('takt.notificationTone')),'pulse');
    assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'No horizontal overflow');
    const small=await dialog.locator('.notification-sound-preview').evaluateAll(nodes=>nodes.some(node=>node.getBoundingClientRect().width<44||node.getBoundingClientRect().height<44));assert.equal(small,false);
    await page.screenshot({path:resolve(output,name+'.png')});
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('.notification-sound-dialog'));assert.equal(await dialog.count(),0);assert.equal(await page.locator('[data-settings-dialog]').evaluate(node=>node.open),true);
    await page.reload();await page.locator('.view-card[data-chat-id="1"]').waitFor();await settings();await page.locator('[data-action="notification-sounds"]').click();
    assert.equal(await page.locator('[data-tone="pulse"]').getAttribute('aria-checked'),'true');
    await page.locator('[data-tone="pulse"]').focus();await page.keyboard.press('Home');assert.equal(await page.evaluate(()=>TaktNotificationSounds.selected()),android?'system':'classic');
    assert.equal(await page.evaluate(()=>!window.dispatchEvent(new CustomEvent('takt-native-back',{cancelable:true}))),true);
    await page.waitForFunction(()=>!document.querySelector('.notification-sound-dialog'));assert.equal(await page.locator('[data-settings-dialog]').evaluate(node=>node.open),true);
    if(name==='desktop'){
      const decoded=await page.evaluate(async()=>{const audio=new AudioContext();const results=[];for(const id of ['classic','drop','crystal','velvet','orbit','pulse']){const bytes=await(await fetch('/static/sounds/'+id+'-v1.wav')).arrayBuffer();const buffer=await audio.decodeAudioData(bytes);results.push([id,buffer.duration]);}await audio.close();return results;});
      assert.ok(decoded.every(([,duration])=>duration>.3&&duration<.7));report.decoded=decoded;
    }
    report.scenarios.push({name,passed:true});console.log('Passed',name);await context.close();
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});console.error(error.stack);}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
