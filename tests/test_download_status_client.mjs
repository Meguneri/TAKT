import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html = read('templates/messenger.html');
const viewer = html.match(/<dialog class="media-viewer"[\s\S]*?<\/dialog>/)[0];

test('progress follows video out of the viewer and only a confirmed save shows success', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const width of [390,1280]) {
    const page = await browser.newPage({viewport:{width,height:760}});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror',e => errors.push(String(e)));
    await page.setContent(`<style>${read('static/css/messenger.css')}</style>
      <div id="app" class="messenger-app chat-open">
        <div class="list-header" style="position:fixed;inset:0 0 auto;height:86px"></div>
        <main class="chat-panel" style="position:fixed;inset:0 0 0 ${width>820?340:0}px">
          <header class="chat-header"></header>
        </main>${viewer}<dialog id="settings"><button>Обновить</button></dialog>
      </div>`);
    await page.addScriptTag({content:read('static/js/media-download.js')});
    await page.evaluate(() => {
      const dialog = document.querySelector('dialog');
      dialog.showModal();
      const jobs = [];
      window.TaktNativeDownloads = {download:(_url,_name,progress) =>
        new Promise((resolve,reject) => jobs.push({progress,resolve,reject}))};
      const api = window.TaktMediaDownload({
        app:document.querySelector('#app'), topAppDialog:()=>settings.open ? settings : dialog.open ? dialog : null,
        mediaViewerDownload:dialog.querySelector('[data-viewer-download]'),
        mediaViewerVideoDownload:dialog.querySelector('[data-viewer-video-download]'),
        getItem:()=>({kind:'video',url:'https://takt.test/api/attachments/1',download:'movie.mp4'}),
        formatSize:n=>n+' B', tr:ru=>ru, iconMarkup:()=>'<svg></svg>',
      });
      Object.assign(window,{jobs,dialog,api});
      void api.downloadViewerMedia();
    });
    const status = page.locator('[data-download-status]');
    const dismiss = page.locator('[data-download-dismiss]');
    await page.evaluate(() => jobs[0].progress({received:40,total:100}));
    await page.locator('dialog [data-download-status]').waitFor();
    assert.match(await status.innerText(),/40%/);
    await page.evaluate(() => {dialog.close(); jobs[0].progress({received:88,total:100});});
    await page.locator('#app > [data-download-status]').waitFor();
    assert.match(await status.innerText(),/88%/);
    await page.evaluate(() => { settings.showModal(); jobs[0].progress({received:91,total:100}); });
    assert.equal(await status.count(),0,'an unrelated dialog must never host the transfer panel');
    await page.evaluate(() => settings.close());
    await status.waitFor();
    assert.match(await status.innerText(),/91%/);
    const box = await status.boundingBox();
    const header = await page.locator('.chat-header').boundingBox();
    assert.ok(box.y >= header.y+header.height && box.x>=0 && box.x+box.width<=width);
    assert.ok(Math.abs(box.x+box.width/2-header.x-header.width/2)<2);
    if (width === 390) {
      await page.evaluate(() => { document.querySelector('.chat-panel').inert = true; });
      await page.waitForFunction(() => {
        const list = document.querySelector('.list-header').getBoundingClientRect();
        return document.querySelector('[data-download-status]').getBoundingClientRect().top === list.bottom + 10;
      });
      assert.match(await status.innerText(),/91%/);
      await page.evaluate(() => { document.querySelector('.chat-panel').inert = false; });
    }
    await page.evaluate(() => jobs[0].progress({received:100,total:100}));
    assert.match(await status.innerText(),/Сохраняем/);
    assert.doesNotMatch(await status.innerText(),/Файл сохранён/);
    await page.evaluate(() => jobs[0].resolve({status:'saved',fileName:'movie (2).mp4'}));
    assert.match(await status.innerText(),/Файл сохранён[\s\S]*movie \(2\).mp4/);
    await dismiss.click();
    await page.evaluate(() => {dialog.showModal(); void api.downloadViewerMedia(); jobs[1].resolve({status:'saved'});});
    await page.locator('dialog [data-download-status][data-tone="success"]').waitFor();
    await page.evaluate(() => dialog.close());
    await page.locator('#app > [data-download-status][data-tone="success"]').waitFor();
    await dismiss.click();
    await page.evaluate(() => {void api.downloadViewerMedia(); jobs[2].resolve({status:'cancelled'});});
    assert.equal(await status.count(),0);
    await page.evaluate(() => {void api.downloadViewerMedia(); jobs[3].reject(new Error('disk full'));});
    assert.match(await status.innerText(),/Не удалось скачать/);
    await dismiss.click();
    await page.evaluate(() => {
      void api.downloadViewerMedia();
      jobs[4].progress({received:800,total:0});
      void api.downloadViewerMedia({kind:'file',url:'https://takt.test/b',download:'doc.pdf'},document.createElement('button'));
    });
    assert.match(await status.innerText(),/doc.pdf/);
    await page.evaluate(() => jobs[5].resolve({status:'saved'}));
    await dismiss.click();
    assert.match(await status.innerText(),/800 B/);
    await page.evaluate(() => {api.resetDownloadStatus(); jobs[4].resolve({status:'saved'});});
    assert.equal(await status.count(),0);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});

test('photos continue quietly after closing and retry the failed photo, not a newer one', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const width of [390,1280]) {
    const page = await browser.newPage({viewport:{width,height:760}});
    const toast = html.match(/<div class="toast" popover="manual"[\s\S]*?<\/div>/)[0];
    await page.setContent(`<style>${read('static/css/messenger.css')}</style><div id="app" class="messenger-app">${viewer}${toast}</div>`);
    for (const script of ['status-toast','media-download']) await page.addScriptTag({content:read('static/js/'+script+'.js')});
    await page.evaluate(() => {
      const dialog = document.querySelector('dialog');
      const button = dialog.querySelector('[data-viewer-download]');
      const jobs = [];
      window.TaktNativeDownloads = {download:(url,name,progress) =>
        new Promise((resolve,reject) => jobs.push({url,name,progress,resolve,reject}))};
      const shared = {app:document.querySelector('#app'), topAppDialog:()=>dialog.open ? dialog : null,
        tr:ru=>ru, iconMarkup:()=>'<svg></svg>'};
      const {showToast} = window.TaktStatusToast({...shared,toast:document.querySelector('[data-toast]'),
        motionPreference:{matches:true}, motionValue:()=>0, playMotion(){}, cancelMotion(){}});
      let item;
      const api = window.TaktMediaDownload({...shared,showToast,mediaViewerDownload:button,
        mediaViewerVideoDownload:dialog.querySelector('[data-viewer-video-download]'),getItem:()=>item});
      const select = id => {
        item = id ? {kind:'image',url:'https://takt.test/api/attachments/'+id+'?preview=full',
          originalUrl:'https://takt.test/api/attachments/'+id,download:id+'.png'} : null;
        if (id && !dialog.open) dialog.showModal();
        if (!id) dialog.close();
        api.syncPhotoDownload?.();
      };
      Object.assign(window,{jobs,api,select,button});
      select(1);
    });
    const panels = page.locator('[data-download-status], [data-toast].is-visible');
    const control = page.locator('[data-viewer-download]');
    const layout = () => control.evaluate(b => [b.offsetLeft,b.offsetTop,b.offsetWidth,b.offsetHeight]);
    const box = await layout();
    assert.deepEqual(box.slice(2),[44,44]);
    const readProgress = () => control.evaluate(button => ({
      progress:button.dataset.downloadProgress,
      text:getComputedStyle(button,'::after').content,
      icon:getComputedStyle(button.querySelector('svg')).visibility,
    }));
    await page.evaluate(()=>{
      void api.downloadViewerMedia();
      jobs[0].progress({received:20,total:0});
    });
    assert.equal((await readProgress()).progress,undefined,'no percentage without a total');
    assert.equal((await readProgress()).icon,'visible');
    for (const received of [0,20,100]) {
      await page.evaluate(received=>jobs[0].progress({received,total:100}),received);
      assert.deepEqual(await readProgress(),{progress:received+'%',text:'"'+received+'%"',icon:'hidden'});
      assert.deepEqual(await layout(),box,'progress does not move or enlarge the viewer button');
      assert.match(await control.getAttribute('aria-description'),new RegExp(received+'%'));
    }
    assert.equal(await panels.count(),0,'no download panel or toast while a photo transfers');
    assert.ok(await control.isDisabled());
    await page.evaluate(()=>select(2));
    assert.equal((await readProgress()).progress,undefined);
    assert.equal((await readProgress()).icon,'visible');
    assert.equal(await control.getAttribute('aria-description'),null);
    const state=await page.evaluate(()=>{
      const enabled=!button.disabled;
      void api.downloadViewerMedia();
      jobs[1].progress({received:37,total:100});
      select(1);
      jobs[1].progress({received:61,total:100});
      const busy=button.disabled;
      const progress=button.dataset.downloadProgress;
      void api.downloadViewerMedia();
      select(null);
      jobs[1].progress({received:80,total:100});
      jobs[0].resolve({status:'saved'});
      return {enabled,busy,progress,urls:jobs.map(job=>job.url)};
    });
    assert.deepEqual(state,{enabled:true,busy:true,progress:'100%',urls:['https://takt.test/api/attachments/1','https://takt.test/api/attachments/2']});
    assert.equal(await panels.count(),0);
    await page.evaluate(()=>select(2));
    assert.equal((await readProgress()).progress,'80%','reopening restores only this original');
    await page.evaluate(()=>{select(3);jobs[1].reject(new Error('disk full'));});
    assert.equal(await panels.count(),1);
    const retry=page.getByRole('button',{name:'Повторить'});
    await retry.click();
    assert.equal(await page.evaluate(()=>jobs[2].url),'https://takt.test/api/attachments/2');
    assert.ok(await page.locator('[data-viewer-download]').isEnabled());
    await page.evaluate(()=>{select(2);jobs[1].progress({received:99,total:100});});
    assert.equal((await readProgress()).progress,undefined,'late progress cannot overwrite a retry');
    await page.evaluate(()=>{jobs[2].progress({received:15,total:100});});
    assert.equal((await readProgress()).progress,'15%');
    await page.evaluate(()=>{api.resetDownloadStatus();jobs[2].progress({received:16,total:100});jobs[2].reject(new Error('old account'));});
    assert.ok(await control.isEnabled());
    assert.equal((await readProgress()).progress,undefined);
    assert.equal(await panels.count(),0,'old-account errors must be silent');
    await page.evaluate(()=>{
      select(4); void api.downloadViewerMedia();
      select(5); void api.downloadViewerMedia();
      jobs[3].reject(new Error('disk full')); jobs[4].reject(new Error('disk full'));
    });
    await page.getByRole('button',{name:'Повторить все'}).click();
    assert.deepEqual(await page.evaluate(()=>jobs.slice(5).map(job=>job.name)),['4.png','5.png']);
    await page.evaluate(()=>{jobs[5].reject(new Error('disk full'));jobs[6].resolve({status:'saved'});});
    await retry.waitFor();
    await page.evaluate(()=>api.resetDownloadStatus());
    assert.equal(await panels.count(),0,'retry must disappear when the account changes');
    await page.close();
  }
});

test('wallpaper percentages follow the original across controls and never cover settings', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<style>${read('static/css/messenger.css')}</style>
    <div id="app" class="messenger-app">${viewer}
      <button data-action="save-aestryon-original"><svg class="ui-icon"></svg></button>
      <div class="header-menu"><button data-action="save-aestryon-original"><span>Сохранить оригинал</span></button></div>
      <dialog id="settings"><button>Приватность</button></dialog>
      <dialog id="update"><button>Обновить</button></dialog>
    </div>`);
  await page.addScriptTag({content:read('static/js/media-download.js')});
  await page.evaluate(() => {
    const jobs = [], buttons = [...document.querySelectorAll('[data-action="save-aestryon-original"]')];
    window.TaktNativeDownloads = {download:(url,name,progress) =>
      new Promise(resolve => jobs.push({url,name,progress,resolve}))};
    const api = window.TaktMediaDownload({
      app:document.querySelector('#app'), topAppDialog:()=>document.querySelector('dialog[open]'),
      mediaViewerDownload:document.querySelector('[data-viewer-download]'),
      getItem:()=>null, tr:ru=>ru, iconMarkup:()=>'', showToast:()=>{throw Error('unexpected toast');},
    });
    const art = n => ({url:'https://takt.test/api/appearance/aestryon/original/'+n,kind:'image',download:'Aestryon.jpg'});
    Object.assign(window,{api,art,jobs,buttons});
    api.syncWallpaperDownload(art(1));
    void api.downloadViewerMedia(art(1),buttons[0]);
    jobs[0].progress({received:54,total:100});
    settings.showModal();
    update.showModal();
  });
  const controls = page.locator('[data-action="save-aestryon-original"]');
  const progress = () => controls.evaluateAll(rows=>rows.map(b=>[b.disabled,b.dataset.downloadProgress||'']));
  assert.deepEqual(await progress(),[[true,'54%'],[true,'54%']]);
  assert.equal(await page.locator('[data-download-status], [data-viewer-download][data-download-progress]').count(),0);
  await page.evaluate(() => {
    api.syncWallpaperDownload(art(2));
    jobs[0].progress({received:55,total:100});
  });
  assert.deepEqual(await progress(),[[false,''],[false,'']]);
  await page.evaluate(() => {
    api.syncWallpaperDownload(art(1));
    void api.downloadViewerMedia(art(1),buttons[1]);
  });
  assert.deepEqual(await progress(),[[true,'55%'],[true,'55%']]);
  assert.deepEqual(await page.evaluate(()=>jobs.map(job=>job.name)),['Aestryon.jpg']);
  await page.evaluate(() => jobs[0].resolve({status:'saved'}));
  assert.deepEqual(await progress(),[[false,''],[false,'']]);
  assert.equal(await page.locator('[data-download-status]').count(),0);
});
