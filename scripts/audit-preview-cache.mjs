import assert from 'node:assert/strict';

// Chromium 156 can report both body sizes as zero for a revalidated image.
// Confirm that exact request was a 304 and returned the complete cached body.
export function capturePreviewValidation(cdp) {
  const statuses = new Map(), requests = new Map();
  const rememberStatus = ({requestId, statusCode}) => statuses.set(requestId, statusCode);
  const rememberRequest = ({requestId, request}) => {
    const url = new URL(request.url);
    if (!/^\/api\/attachments\/\d+$/.test(url.pathname) || !url.searchParams.has('preview')) return;
    const key = url.pathname + url.search;
    if (!requests.has(key)) requests.set(key, []);
    requests.get(key).push(requestId);
  };
  cdp.on('Network.requestWillBeSent', rememberRequest);
  cdp.on('Network.responseReceivedExtraInfo', rememberStatus);
  return async (cold, warm) => {
    cdp.off('Network.requestWillBeSent', rememberRequest);
    cdp.off('Network.responseReceivedExtraInfo', rememberStatus);
    assert.ok(warm.length > 0, 'Warm load did not request cached previews');
    for (const entry of warm) {
      const requestId = requests.get(entry.url)?.shift();
      assert.ok(entry.bytes === 0 || entry.bytes === 300, 'Warm previews downloaded bytes again');
      if (entry.decoded > 0 && entry.encoded > 0) continue;
      assert.ok(entry.bytes === 300 && entry.encoded === 0 && entry.decoded === 0,
        'Missing body sizes without a validated preview');
      entry.validationStatus = statuses.get(requestId);
      assert.equal(entry.validationStatus, 304, 'Expected a 304 for the exact preview');
      const {body, base64Encoded} = await cdp.send('Network.getResponseBody', {requestId});
      entry.cachedBytes = Buffer.byteLength(body, base64Encoded ? 'base64' : 'utf8');
      assert.ok(entry.cachedBytes > 0, 'Empty revalidated preview');
      assert.equal(entry.cachedBytes, cold.find(item => item.url === entry.url)?.bytes,
        'Revalidated preview length differs from the initial preview');
    }
  };
}
