import assert from 'node:assert/strict';
import test from 'node:test';

import worker from '../dist/server/index.js';


test('built Sites worker serves the app with security headers', async () => {
  const response = await worker.fetch(new Request('https://takt.test/'), {});
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(response.headers.get('content-security-policy'), /api\.giphy\.com/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('permissions-policy'), /camera=\(self\)/);
  assert.match(html, /Такт — всё важное остаётся/);
  assert.doesNotMatch(html, /\{\{\s*url_for/);
  assert.match(html, /data-later-minutes="30"/);
  assert.match(html, /data-view="chats"/);
  assert.match(html, /data-view="inbox" aria-label="Важное"/);
  assert.doesNotMatch(html, /<small>Входящие<\/small>/);
  assert.doesNotMatch(html, /class="detail-panel"/);
  assert.doesNotMatch(html, /class="privacy-note"/);
  assert.doesNotMatch(html, /data-action="info"/);
  assert.match(html, /data-message-menu/);
  assert.match(html, /data-call-dialog/);
  assert.match(html, /data-sessions-dialog/);
  assert.match(html, /data-language-toggle/);
  assert.match(html, /data-language-label/);
  assert.match(html, /data-media-picker/);
  assert.match(html, /Powered by <strong>GIPHY<\/strong>/);
  assert.match(html, /id="icon-mail-open"/);
  assert.doesNotMatch(html, /✓✓/);
});

test('built Sites worker serves its static assets without an asset binding', async () => {
  const cssResponse = await worker.fetch(new Request('https://takt.test/assets/messenger.css'), {});
  const scriptResponse = await worker.fetch(new Request('https://takt.test/assets/messenger.js'), {});
  const faviconResponse = await worker.fetch(new Request('https://takt.test/assets/favicon.svg?v=20260827g'), {});
  const manifestResponse = await worker.fetch(new Request('https://takt.test/assets/manifest.webmanifest?v=20260828a'), {});
  const appIconResponse = await worker.fetch(new Request('https://takt.test/assets/icons/app-icon-192.png?v=20260828a'), {});

  assert.equal(cssResponse.status, 200);
  assert.equal(cssResponse.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.match(await cssResponse.text(), /\.messenger-app/);
  assert.equal(scriptResponse.status, 200);
  assert.equal(scriptResponse.headers.get('content-type'), 'application/javascript; charset=utf-8');
  const script = await scriptResponse.text();
  assert.match(script, /const state =/);
  assert.match(script, /receiptStatus = message\.pending \? 'sending'/);
  assert.match(script, /iconMarkup\('mail-open'\)/);
  assert.match(script, /compactText = chatKind === 'direct'/);
  assert.match(script, /pendingSendsByChat/);
  assert.match(script, /failedSendsByChat/);
  assert.match(script, /retry-message/);
  assert.match(script, /let currentView = 'chats'/);
  assert.match(script, /reply_to_id: replySnapshot/);
  assert.match(script, /reply-message/);
  assert.match(script, /document\.hidden \? 10000 : 1000/);
  assert.match(script, /RTCPeerConnection/);
  assert.match(script, /prepareDeviceKey/);
  assert.match(script, /\/draft/);
  assert.match(script, /toggleReaction/);
  assert.match(script, /takt\.locale/);
  assert.match(script, /English interface enabled/);
  assert.match(script, /api\.giphy\.com\/v1/);
  assert.match(script, /takt\.emoji\.recent/);
  assert.match(script, /sendGiphyMedia/);
  assert.match(script, /pending-media-/);
  assert.match(script, /preview_url: item\.previewUrl/);
  assert.match(script, /image\.loading = 'eager'/);
  assert.doesNotMatch(script, /Отправляем GIF/);
  assert.equal(faviconResponse.status, 200);
  assert.equal(faviconResponse.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  const favicon = await faviconResponse.text();
  assert.match(favicon, /<svg[^>]+viewBox="0 0 40 40"/);
  assert.doesNotMatch(favicon, /fill="#151515"/);
  assert.equal(manifestResponse.status, 200);
  assert.equal(manifestResponse.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
  assert.match(await manifestResponse.text(), /icons\/app-icon-512\.png/);
  assert.equal(appIconResponse.status, 200);
  assert.equal(appIconResponse.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await appIconResponse.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
});


test('built Sites worker fails closed without configured storage', async () => {
  const response = await worker.fetch(new Request('https://takt.test/api/state'), {});
  const payload = await response.json();

  assert.equal(response.status, 503);
  assert.equal(payload.error, 'Хранилище не подключено');
});


test('built Sites worker returns 404 for unknown browser routes', async () => {
  const response = await worker.fetch(new Request('https://takt.test/unknown'), {});
  assert.equal(response.status, 404);
});
