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
    response.writeHead(status, {'Content-Type':'image/gif', ETag:'"cached"', 'Cache-Control':'private, no-cache'});
    response.end(status === 200 ? image : undefined);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await page.goto('http://127.0.0.1:' + server.address().port);
  const validate = capturePreviewValidation(cdp);
  await page.reload();
  assert.deepEqual(responses, [200, 304]);
  assert.equal(await page.evaluate(() => document.images[0].naturalWidth), 1);
  // Exercise the Chromium 156 timing variant even on builds returning positive sizes.
  const entry = {...empty};
  await validate([{url:path, bytes:image.length}], [entry]);
  assert.equal(entry.validationStatus, 304);
  assert.equal(entry.cachedBytes, image.length);
});
