// Real codecs, authorized API, composer, galleries and viewer; isolated data only.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=resolve(root,'output/ui-audit',`image-formats-${Date.now()}`);mkdirSync(output,{recursive:true});
const generated=spawnSync(resolveAuditPython(root),['-c',`
import base64,io,json
from PIL import Image,ImageDraw
import takt_media
result=[]
for format,extension,mime in [('AVIF','avif','image/avif'),('HEIF','heic','image/heic'),('BMP','bmp','image/bmp'),('TIFF','tiff','image/tiff'),('JPEG2000','jp2','image/jp2'),('QOI','qoi','image/qoi')]:
 image=Image.new('RGB',(512,384),'#3868a0');draw=ImageDraw.Draw(image);draw.rectangle((40,40,240,160),fill='#acd9c2');draw.ellipse((280,180,460,350),fill='#e9b86a')
 data=io.BytesIO();image.save(data,format=format)
 result.append({'format':format,'extension':extension,'mime':mime,'data':base64.b64encode(data.getvalue()).decode()})
print(json.dumps(result))
`],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
assert.equal(generated.status,0,String(generated.error||generated.stderr));const fixtures=JSON.parse(generated.stdout);
const port=await new Promise(done=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const value=socket.address().port;socket.close(()=>done(value));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
const report={scenarios:[],errors:[]};let browser,page;
try {
  let ready=false;for(let i=0;i<100;i++){assert.equal(server.exitCode,null);try{if((await fetch(base+'/api/version')).ok){ready=true;break;}}catch{}await new Promise(done=>setTimeout(done,100));}assert.ok(ready);
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  for(const width of [1440,390]) {
    const context=await browser.newContext({viewport:{width,height:900},isMobile:width<821,hasTouch:width<821,serviceWorkers:'block'});
    const auth=await(await context.request.post(base+'/api/auth/demo')).json();
    const sent=[];
    for(const fixture of fixtures) {
      const response=await context.request.post(base+'/api/chats/1/attachments',{headers:{'X-CSRF-Token':auth.csrf_token},multipart:{
        file:{name:`picture-${width}.${fixture.extension}`,mimeType:'application/octet-stream',buffer:Buffer.from(fixture.data,'base64')},
        body:`Формат ${fixture.format}`,client_id:`image-${width}-${fixture.extension}`,
      }});
      assert.equal(response.status(),201);const message=(await response.json()).message;
      assert.equal(message.attachment.content_type,fixture.mime);sent.push({fixture,message});
      assert.deepEqual(await(await context.request.get(base+message.attachment.url+'?download=1')).body(),Buffer.from(fixture.data,'base64'));
    }
    page=await context.newPage();page.on('pageerror',error=>report.errors.push(`${width}: ${error.message}`));
    await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
    for(const {fixture,message} of sent) {
      const row=page.locator(`.message-row[data-message-id="${message.id}"]`);await row.scrollIntoViewIfNeeded();
      assert.equal(await row.locator('.file-card').count(),0);
      await page.waitForFunction(id=>{const img=document.querySelector(`.message-row[data-message-id="${id}"] .attachment-image img`);return img?.complete&&img.naturalWidth>0;},message.id);
      await row.locator('[data-open-media]').click();
      await page.locator('[data-media-viewer][open]').waitFor();
      await page.waitForFunction(({url,compatible})=>{const img=document.querySelector('[data-media-viewer-image]');if(!img?.complete||img.naturalWidth!==512)return false;const src=new URL(img.src);return src.pathname===url&&src.searchParams.get('preview')===(compatible?'full':null);},{url:message.attachment.url,compatible:fixture.format!=='AVIF'});
      assert.equal(new URL(await page.locator('[data-viewer-open]').getAttribute('href'),base).pathname,message.attachment.url);
      assert.equal(new URL(await page.locator('[data-viewer-open]').getAttribute('href'),base).searchParams.has('preview'),false);
      assert.equal(await page.locator('[data-media-viewer-error]').evaluate(node=>node.hidden),true);
      await page.keyboard.press('Escape');await page.locator('[data-media-viewer][open]').waitFor({state:'hidden'});
      report.scenarios.push({width,format:fixture.format,photo:true,viewer:true,originalExact:true});
    }
    const fixture=fixtures[0];await page.locator('[data-file-input]').setInputFiles({name:`composer-${width}.avif`,mimeType:'application/octet-stream',buffer:Buffer.from(fixture.data,'base64')});
    await page.waitForFunction(()=>!document.querySelector('.composer .send-button').disabled);
    const response=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/api/chats/1/attachments'));
    await page.locator('.composer .send-button').click();const message=(await(await response).json()).message;
    assert.equal(message.attachment.content_type,'image/avif');
    await page.waitForFunction(id=>document.querySelector(`.message-row[data-message-id="${id}"] .attachment-image img`)?.naturalWidth>0,message.id);
    assert.deepEqual(await(await context.request.get(base+message.attachment.url+'?download=1')).body(),Buffer.from(fixture.data,'base64'));
    report.scenarios.push({width,composerWithoutMime:true,originalExact:true});
    await page.locator('[data-action="shared-materials"]').evaluate(button=>button.click());
    await page.locator('[data-shared-dialog][open]').waitFor();
    await page.locator('[data-shared-kind="photos"]').click();
    for(const {message} of sent) {
      const tile=page.locator(`[data-shared-results] [data-open-media][data-media-original-url="${message.attachment.url}"]`);
      await tile.waitFor();await tile.scrollIntoViewIfNeeded();
      await page.waitForFunction(url=>{const img=document.querySelector(`[data-shared-results] [data-media-original-url="${url}"] img`);return img?.complete&&img.naturalWidth>0;},message.attachment.url);
    }
    await page.screenshot({path:resolve(output,`images-${width}.png`)});
    report.scenarios.push({width,photosTab:true,formats:sent.length});
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
}catch(error){report.failure=error.stack;process.exitCode=1;console.error(error.stack);await page?.screenshot({path:resolve(output,'failure.png')}).catch(()=>{});}
finally{writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();server.stdin.end();await new Promise(done=>{if(server.exitCode!==null){done();return;}const timer=setTimeout(()=>{server.kill();done();},5000);server.once('exit',()=>{clearTimeout(timer);done();});});console.log(resolve(output,'report.json'));}
