import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
import {capturePreviewValidation} from '../scripts/audit-preview-cache.mjs';

const path = '/api/attachments/1?preview=display';
const initial = [{url:path, bytes:3}];
const empty = {url:path, bytes:300, encoded:0, decoded:0};

test('warm preview audit requires the matching 304 and all original bytes for zero body sizes', async () => {
  const probe = (status, body, entry, url = path) => {
    const cdp = new EventEmitter();
    cdp.send = async (method, args) => {
      assert.equal(method, 'Network.getResponseBody');
      assert.equal(args.requestId, '1');
      return {body:Buffer.from(body).toString('base64'), base64Encoded:true};
    };
    const validate = capturePreviewValidation(cdp);
    cdp.emit('Network.requestWillBeSent', {requestId:'1', request:{url:'http://127.0.0.1' + url}});
    cdp.emit('Network.responseReceivedExtraInfo', {requestId:'1', statusCode:status});
    return validate(initial, [{...entry}]);
  };
  await probe(304, 'abc', empty);
  await probe(200, 'abc', {...empty, bytes:0, encoded:3, decoded:3});
  await assert.rejects(probe(200, 'abc', empty), /304/);
  await assert.rejects(probe(304, 'abc', empty, '/api/attachments/2?preview=display'), /304/);
  await assert.rejects(probe(304, 'abc', {...empty, bytes:0}), /Missing body sizes/);
  await assert.rejects(probe(304, '', empty), /Empty revalidated/);
  await assert.rejects(probe(304, 'ab', empty), /length differs/);
  await assert.rejects(probe(200, 'abc', {...empty, bytes:303, encoded:3, decoded:3}), /downloaded/);
});

test('a resumed cold preview must revalidate the complete representation, not its last range', async () => {
  const base = 'http://127.0.0.1:8899';
  const probe = async ({bytes = 553752, status = 304, total = 553752, range = 'bytes 64500-553751/553752',
    url = base + path, length = 489252} = {}) => {
    const cdp = new EventEmitter();
    cdp.send = async (method, {requestId}) => {
      assert.equal(method, 'Network.getResponseBody');
      assert.equal(requestId, 'warm');
      return {body:Buffer.alloc(bytes).toString('base64'), base64Encoded:true};
    };
    const validate = capturePreviewValidation(cdp, base);
    const request = (requestId, url) => cdp.emit('Network.requestWillBeSent', {requestId, request:{url}});
    request('start', url);
    if (total) cdp.emit('Network.responseReceived', {requestId:'start', response:{url, status:200, headers:{'Content-Length':String(total)}}});
    cdp.emit('Network.loadingFailed', {requestId:'start'});
    request('resume', url);
    cdp.emit('Network.responseReceivedExtraInfo', {requestId:'resume', statusCode:206,
      headers:{'content-range':range, 'content-length':String(length)}});
    cdp.emit('Network.loadingFinished', {requestId:'resume'});
    validate.startWarm();
    request('warm', base + path);
    cdp.emit('Network.responseReceivedExtraInfo', {requestId:'warm', statusCode:status});
    const entry = {...empty};
    await validate([{url:path, bytes:0}, {url:path, bytes:489252}], [entry]);
    return entry.cachedBytes;
  };
  assert.equal(await probe(), 553752);
  assert.equal(await probe({total:null}), 553752); // The interrupted request may have no visible headers.
  await assert.rejects(probe({bytes:489252}), /length differs/);
  await assert.rejects(probe({status:200}), /304/);
  await assert.rejects(probe({total:553753}), /conflict/i);
  await assert.rejects(probe({length:489251}), /invalid/i);
  await assert.rejects(probe({range:'bytes 64500-553751/*'}), /invalid/i);
  await assert.rejects(probe({range:'bytes 64501-553752/553752'}), /invalid/i);
  await assert.rejects(probe({bytes:2, total:2, range:'bytes 1-1/2', length:1}), /length differs/);
  await assert.rejects(probe({url:base + path.replace('display', 'thumb')}), /conflict/i);
  await assert.rejects(probe({url:'http://127.0.0.1:8900' + path}), /conflict/i);
});

test('Chromium exposes the cached bytes and 304 for a revalidated preview', async t => {
  const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  const responses = [];
  const server = createServer((request, response) => {
    if (request.url !== path) {
      response.writeHead(200, {'Content-Type':'text/html'}).end('<img src="' + path + '">');
      return;
    }
    const status = request.headers['if-none-match'] === '"cached"' ? 304 : 200;
    responses.push(status);
    if (status === 200) response.setHeader('Content-Length', image.length);
    response.writeHead(status, {'Content-Type':'image/gif', ETag:'"cached"', 'Cache-Control':'private, no-cache'});
    response.end(status === 200 ? image : undefined);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  const base = 'http://127.0.0.1:' + server.address().port;
  const validate = capturePreviewValidation(cdp, base);
  await cdp.send('Network.enable');
  await page.goto(base);
  validate.startWarm();
  await page.reload();
  assert.deepEqual(responses, [200, 304]);
  assert.equal(await page.evaluate(() => document.images[0].naturalWidth), 1);
  // Exercise the Chromium 156 timing variant even on builds returning positive sizes.
  const entry = {...empty};
  await validate([{url:path, bytes:0}, {url:path, bytes:image.length}], [entry]);
  assert.deepEqual(responses, [200, 304]);
  assert.equal(entry.validationStatus, 304);
  assert.equal(entry.cachedBytes, image.length);
});
