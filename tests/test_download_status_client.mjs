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
        </main>${viewer}
      </div>`);
    await page.addScriptTag({content:read('static/js/media-download.js')});
    await page.evaluate(() => {
      const dialog = document.querySelector('dialog');
      dialog.showModal();
      const jobs = [];
      window.TaktNativeDownloads = {download:(_url,_name,progress) =>
        new Promise((resolve,reject) => jobs.push({progress,resolve,reject}))};
      const api = window.TaktMediaDownload({
        app:document.querySelector('#app'), topAppDialog:()=>dialog.open ? dialog : null,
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
      assert.match(await status.innerText(),/88%/);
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
