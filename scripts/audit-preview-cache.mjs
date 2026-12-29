import assert from 'node:assert/strict';

// A resumed transfer's Content-Length covers just the requested range.
// Keep only the representation length, never the headers or response body.
function previewLength(status, headers = {}) {
  if (status !== 200 && status !== 206) return;
  const header = name => headers[Object.keys(headers).find(key => key.toLowerCase() === name)];
  const length = header('content-length');
  if (length != null && (!/^\d+$/.test(length) || !Number.isSafeInteger(+length) || +length < 1)) return NaN;
  if (status === 200) return length == null ? undefined : +length;
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header('content-range'));
  if (!range) return NaN;
  const [, start, end, total] = range.map(Number);
  if (!Number.isSafeInteger(total) || start > end || end >= total ||
      (length != null && +length !== end - start + 1)) return NaN;
  return total;
}

// Chromium 156 can report both body sizes as zero for a revalidated image.
// Confirm that exact request was a 304 and returned the complete cached body.
export function capturePreviewValidation(cdp, base) {
  const origin = base && new URL(base).origin;
  const statuses = new Map(), requests = new Map();
  const coldRequests = new Map(), lengths = new Map();
  let collectingCold = Boolean(base);
  const rememberRequest = ({requestId, request}) => {
    const url = new URL(request.url);
    if (origin && url.origin !== origin) return;
    if (!/^\/api\/attachments\/\d+$/.test(url.pathname) || !url.searchParams.has('preview')) return;
    const key = url.pathname + url.search;
    if (collectingCold) return coldRequests.set(requestId, key);
    if (!requests.has(key)) requests.set(key, []);
    requests.get(key).push(requestId);
  };
  const rememberLength = (requestId, status, headers) => {
    const key = coldRequests.get(requestId);
    if (!key) return;
    const size = previewLength(status, headers);
    if (size === undefined) return;
    if (!lengths.has(key)) lengths.set(key, new Set());
    lengths.get(key).add(size);
  };
  // Chromium can expose the assembled 200 and the wire-level 206 separately.
  const rememberResponse = ({requestId, response}) => rememberLength(requestId, response.status, response.headers);
  const rememberStatus = ({requestId, statusCode, headers}) => {
    if (collectingCold) rememberLength(requestId, statusCode, headers);
    else statuses.set(requestId, statusCode);
  };
  cdp.on('Network.requestWillBeSent', rememberRequest);
  cdp.on('Network.responseReceivedExtraInfo', rememberStatus);
  if (collectingCold) cdp.on('Network.responseReceived', rememberResponse);
  const validate = async (cold, warm) => {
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
      const initial = cold.filter(item => item.url === entry.url);
      // A cancelled request may report zero and its successor only the tail.
      // Without HTTP metadata, require an unambiguous timing measurement.
      const sizes = lengths.get(entry.url) ?? new Set(initial.map(item => item.bytes));
      assert.ok(!sizes.has(NaN), 'Invalid cold preview length or range');
      assert.equal(sizes.size, 1, 'Conflicting or missing cold preview lengths');
      const [expected] = sizes;
      const mismatch = 'Revalidated preview length differs from the initial preview';
      assert.ok(initial.length && initial.every(item => item.bytes <= expected), mismatch);
      assert.equal(entry.cachedBytes, expected, mismatch);
    }
  };
  validate.startWarm = () => {
    cdp.off('Network.responseReceived', rememberResponse);
    coldRequests.clear();
    collectingCold = false;
  };
  return validate;
}
