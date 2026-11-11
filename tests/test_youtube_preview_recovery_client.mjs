import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1sAAAAASUVORK5CYII=', 'base64');

test('YouTube cover recovers after an outage in browser and native layouts without losing the player link', async () => {
  const browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
  try {
    for (const native of [false, true]) for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      let available = false;
      let imageRequests = 0;
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/metadata')) {
          await route.fulfill({ status: available ? 200 : 502, json: available ? { title: 'Название ролика' } : {} });
        } else if (url.pathname.startsWith('/api/link-preview/')) {
          imageRequests++;
          await route.fulfill({ status: available ? 200 : 502, contentType: 'image/png', body: available ? png : '',
            headers: { 'access-control-allow-origin': 'http://127.0.0.1', 'access-control-allow-credentials': 'true', 'cache-control': 'no-store' } });
        } else await route.fulfill({ contentType: 'text/html', body: '<body></body>' });
      });
      await page.goto('http://127.0.0.1');
      await page.addStyleTag({ content: readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8') });
      const setup = `
        const app = document.body;
        const canReachServer = () => true;
        const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node; };
        const tr = ru => ru;
        const firstMessageUrl = text => new URL(text);
        const youtubeVideoId = url => url.pathname.split('/').pop();
        const requestJson = async url => { const r = await fetch(url); if (!r.ok) throw Error('offline'); return r.json(); };
        ${section('  const isNativeApiImageSource =', '  const previewableAttachmentTypes =')}
        ${section('  let lastImageRecoveryAt =', '  const makeAvatar =')}
        ${section('  const youtubePreviewTitleRequests =', '  const youtubeDialog =')}
        ${section('  const spotifyTrackId =', '  const spotifyRequests =')}
        ${section('  const messageLinkPreview =', '  const messageSignature =')}
        window.retryPreview = retryVisibleImages;
        document.body.append(messageLinkPreview('https://youtube.com/shorts/LkYDhPCYWHE'));
      `;
      if (native) await page.evaluate(() => {
        window.taktNativeApiResourceUrl = path => `http://takt-api.localhost${path}?__takt_native_token=test-session`;
      });
      await page.evaluate(setup);
      await page.waitForSelector('.youtube-preview-media.is-unavailable');
      assert.equal(await page.locator('.youtube-preview-media img').count(), 1, 'A temporary outage must not permanently remove the cover');
      const failedRequests = imageRequests;
      assert.ok(failedRequests <= 3, 'Retries must be bounded');
      available = true;
      await page.evaluate(() => window.retryPreview());
      await page.waitForSelector('.youtube-preview-media.is-ready');
      await page.waitForFunction(() => document.querySelector('.youtube-preview-title').textContent === 'Название ролика');
      assert.ok(await page.locator('.youtube-preview-media img').evaluate(image => image.naturalWidth > 0));
      if (native) assert.match(await page.locator('.youtube-preview-media img').getAttribute('src'), /^blob:/);
      assert.equal(await page.locator('.youtube-preview').getAttribute('href'), 'https://youtube.com/shorts/LkYDhPCYWHE');
      assert.equal(await page.locator('.youtube-preview-play').count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.close();
    }
  } finally { await browser.close(); }
});
