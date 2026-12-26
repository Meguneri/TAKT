import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
import {avatars, imageSources} from './helpers/image-context.mjs';

const gif = readFileSync(new URL('./fixtures/avatar-animated.gif', import.meta.url)).toString('base64');

test('chat portraits recover from a temporary outage in place and on scrolling back into view', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const pages = await Promise.all([390, 1280].map(async width => {
      const page = await browser.newPage({viewport:{width,height:720},hasTouch:width<800,isMobile:width<800});
      await page.route('https://takt.test/', r => r.fulfill({contentType:'text/html', body:
        '<meta name="viewport" content="width=device-width"><style>button{width:48px;height:48px}img{width:40px}</style><main><button class="message-author-avatar"><i class="online-dot"></i></button><button id="peer"></button><button id="changed"></button><button id="wrong"></button><div style="height:1300px"></div><button id="below"></button></main>'}));
      await page.goto('https://takt.test/');
      await page.addScriptTag({content:imageSources + '\n' + avatars});
      await page.evaluate(encoded => {
        const app = document.querySelector('main');
        const gifBytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
        window.requests = [];
        window.fetch = async (url, init) => {
          window.requests.push({url,cache:init.cache});
          if (!window.healthy) return new Response('', {status:503});
          return new Response(gifBytes, {headers:{'Content-Type':'image/gif'}});
        };
        const {setAvatar} = window.TaktAvatars({app, ...window.TaktImageSources, canReachServer:()=>true});
        window.assign = (selector, id, revision = 'v1', owner = id) =>
          setAvatar(app.querySelector(selector), '/api/users/' + id + '/avatar?v=' + revision, '🌴Следопыт за облаками🌴', owner);
        window.initials = ['🌴Следопыт за облаками🌴','🎧 Музыка','🧑🏽‍💻','🌾 7 дней'].map(name =>
          setAvatar(document.createElement('div'), Array.from(name)[0], name, 7).textContent);
        window.assign('.message-author-avatar', 7);
        window.assign('#peer', 7);
        window.assign('#below', 8);
        window.assign('#changed', 9);
        window.assign('#wrong', 10, 'v1', 11);
      }, gif);
      await page.waitForFunction(()=>document.querySelectorAll('[data-avatar-state="error"]').length===4, null, {timeout:6000});
      const fallback = await page.locator('.message-author-avatar').textContent();
      const firstLoads = await page.evaluate(()=>window.requests.filter(r=>r.url.includes('/7/')).length);
      assert.equal(firstLoads, 3, 'all visible copies share one request per attempt');
      await page.evaluate(()=>{window.healthy=true;window.assign('#changed', 9, 'v2');window.assign('#wrong', 10);});
      return {page, fallback};
    }));
    await Promise.all(pages.map(async ({page, fallback}) => {
      await page.waitForFunction(()=>document.querySelectorAll('[data-avatar-state="visible"] img').length===4,null,{timeout:5500});
      assert.equal(fallback,'СЗ');
      assert.deepEqual(await page.evaluate(()=>window.initials), ['СЗ','М','?','7Д']);
      assert.equal(await page.locator('.online-dot').count(),1);
      assert.equal(await page.locator('#below').getAttribute('data-avatar-state'),'error');
      await page.locator('#below').scrollIntoViewIfNeeded();
      await page.waitForFunction(()=>document.querySelector('#below img')?.naturalWidth>0,null,{timeout:3000});
      const requests = await page.evaluate(()=>window.requests);
      for (const id of [7,8]) {
        const loads = requests.filter(r=>r.url.includes('/'+id+'/'));
        assert.equal(loads.length,4);
        assert.equal(loads[0].cache,'force-cache');
        assert.equal(loads.at(-1).cache,'reload');
      }
      assert.equal(requests.filter(r=>r.url.endsWith('/9/avatar?v=v1')).length,3);
      assert.equal(requests.filter(r=>r.url.includes('/10/')).length,1);
      assert.equal(await page.locator('#changed').getAttribute('data-avatar-value'), '/api/users/9/avatar?v=v2');
      assert.equal(await page.evaluate(()=>[...document.images].every(img=>img.complete && img.naturalWidth>0)),true);
    }));
  } finally { await browser.close(); }
});
