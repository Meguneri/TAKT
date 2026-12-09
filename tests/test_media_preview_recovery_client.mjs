import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { imageSources, mediaPreviews } from './helpers/image-context.mjs';


const settle = () => new Promise(resolve => setImmediate(resolve));
function harness({probeStatus = 503, fetchProbe} = {}) {
  const loads = [], timers = new Map();
  const probes = [];
  const observers = [];
  let nextTimer = 0;
  let elapsed = 0;
  class Image {
    constructor() { this.dataset = {}; this.listeners = new Map(); this.isConnected = true; this.naturalWidth = 96; this.naturalHeight = 72; this.src = ''; }
    addEventListener(type, callback, options) { const list = this.listeners.get(type) || []; list.push({callback, once: options?.once}); this.listeners.set(type, list); }
    removeEventListener(type, callback) { this.listeners.set(type, (this.listeners.get(type) || []).filter(entry => entry.callback !== callback)); }
    dispatch(type) { for (const entry of [...(this.listeners.get(type) || [])]) { if (entry.once) this.removeEventListener(type, entry.callback); entry.callback(); } }
    getAttribute(name) { return this[name]; }
    removeAttribute(name) { delete this[name]; }
    decode() { return Promise.resolve(); }
  }
  const context = vm.createContext({Image, Date, URL, AbortController, location: {href: 'https://takt.test/'},
    MutationObserver: class { constructor(callback) { observers.push(callback); } observe() {} disconnect() {} },
    fetch: async (url, options) => {
      probes.push({ url, options });
      if (fetchProbe) return fetchProbe(options.signal);
      return { ok: probeStatus === 200, status: probeStatus };
    },
    document: {body: {}, createElement: () => new Image()}, performance: {getEntriesByName: () => []}, recordUiMetric() {},
    previewableAttachmentKind: type => type.startsWith('video/') ? 'video' : 'image',
    window: {setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, {callback, delay}); return id; }, clearTimeout: id => timers.delete(id)},
    loadImageSource(image, url, options = {}) { image.src = url; loads.push({image, url, options}); },
  });
  vm.runInContext(imageSources + mediaPreviews, context);
  context.api = context.window.TaktMediaPreviews({
    ...context.window.TaktImageSources,
    loadImageSource: context.loadImageSource,
    previewableAttachmentKind: context.previewableAttachmentKind,
    recordUiMetric: context.recordUiMetric,
  });
  const create = (id = 1, options = {}) => context.api.attachmentPreviewImage({url: `/api/attachments/${id}`, content_type: 'image/png', ...options.attachment}, 'display', undefined, options.onUnavailable);
  const retry = () => {
    const entry = [...timers].find(([, value]) => value.delay < 10000);
    assert.ok(entry, 'a bounded preview retry was scheduled');
    timers.delete(entry[0]); elapsed += entry[1].delay; entry[1].callback();
  };
  return {api: context.api, create, loads, probes, retry, timers, elapsed: () => elapsed, removed: () => observers.forEach(callback => callback())};
}

test('simultaneous failures share a status probe only for the same authenticated URL', async () => {
  const h = harness({ probeStatus: 503 });
  for (const token of ['one', 'one', 'two']) h.create(1, { attachment: { url: '/api/attachments/1?token=' + token } });
  for (const load of [...h.loads]) load.options.onError();
  for (const load of h.loads.slice(3)) load.options.onError();
  await settle();
  assert.deepEqual(h.probes.map(({url}) => new URL(url).searchParams.get('token')), ['one', 'two']);
  assert.ok(h.probes.every(({options}) => options.method === 'HEAD' && options.credentials === 'include'));
  for (let index = 0; index < 3; index++) h.retry();
  assert.equal(h.loads.length, 9, 'Each consumer still retries its own image');
});

test('clearing previews suppresses probes queued by the previous session', async () => {
  const h = harness(); h.create();
  h.loads[0].options.onError(); h.loads[1].options.onError();
  h.api.clearReadyMediaPreviews();
  await settle();
  assert.equal(h.probes.length, 0);
  assert.equal(h.timers.size, 0);
});

test('a failed tiny thumbnail immediately tries an available clear preview', async () => {
  const h = harness(); const image = h.create();
  h.loads[0].options.onError();
  assert.equal(h.loads.length, 2, 'A failed thumbnail must immediately try the independently available display preview');
  assert.equal(new URL(h.loads[1].url).searchParams.get('preview'), 'display');
  h.loads[1].image.dispatch('load');
  await settle();
  assert.equal(new URL(image.src).searchParams.get('preview'), 'display');
  assert.equal(h.timers.size, 0);
});

test('an unreadable prepared outbox preview reaches its original immediately without a server preparation backoff',async()=>{
  const h=harness();let unavailable=0;
  const image=h.create(1,{attachment:{url:'blob:original',local_preview_url:'blob:prepared'},onUnavailable:()=>{unavailable++;}});
  assert.equal(image.src,'blob:prepared');
  h.loads[0].options.onError();await settle();
  assert.equal(h.loads.at(-1).url,'blob:original');
  assert.equal(h.timers.size,0);
  h.loads.at(-1).options.onError();assert.equal(unavailable,1);
});

test('a nine-photo album limits clear-preview upgrades and recovers temporary errors', async () => {
  const h = harness(); const images = Array.from({length: 9}, (_, i) => h.create(i + 1));
  const thumbs = [...h.loads];
  thumbs.forEach(load => load.image.dispatch('load'));
  let display = h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display');
  assert.equal(display.length, 4, 'at most four cold display previews may prepare together');
  display[0].options.onError();
  assert.equal(images[0].src, thumbs[0].url, 'the successful thumbnail remains visible');
  await settle();
  h.retry();
  const seen = new Set();
  for (let turn = 0; turn < 10; turn++) {
    display = h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display');
    for (const load of display) if (!seen.has(load) && load !== display[0]) { seen.add(load); load.image.dispatch('load'); }
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(images.every(image => new URL(image.src).searchParams.get('preview') === 'display'));
  assert.ok(h.loads.every(load => new URL(load.url).searchParams.has('preview')), 'temporary preparation never downloads a full original');
});

test('logout prevents a scheduled preview retry from making another authenticated request', async () => {
  const h = harness(); h.create(); h.loads[0].options.onError();
  h.loads[1].options.onError();
  await settle();
  h.api.clearReadyMediaPreviews();
  h.retry();
  assert.equal(h.loads.length, 2);
});

test('removed thumbnails release queued upgrades without issuing new requests', async () => {
  const h = harness(); const images = Array.from({length: 9}, (_, i) => h.create(i + 1));
  const thumbs = [...h.loads]; thumbs.forEach(load => load.image.dispatch('load'));
  images.slice(4).forEach(image => { image.isConnected = false; });
  const display = h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display');
  display.forEach(load => load.image.dispatch('load'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display').length, 4);
});

test('a stalled clear preview releases its queue slot and cannot commit a late frame', async () => {
  const h = harness(); const images = Array.from({length: 5}, (_, i) => h.create(i + 1));
  const thumbs = [...h.loads]; thumbs.forEach(load => load.image.dispatch('load'));
  const display = h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display');
  const deadline = [...h.timers].find(([, value]) => value.delay === 20000);
  h.timers.delete(deadline[0]); deadline[1].callback();
  assert.equal(h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display').length, 5);
  display[0].image.dispatch('load');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(images[0].src, thumbs[0].url);
  assert.equal(h.api.cachedMediaPreview(display[0].url), null);
});

test('an animated original stays visible when its clear preview finishes later', async () => {
  const h = harness(); const image = h.create(); h.loads[0].image.dispatch('load');
  const display = h.loads.at(-1);
  image.src = 'https://takt.test/api/attachments/1';
  display.image.dispatch('load');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(image.src, 'https://takt.test/api/attachments/1');
});

test('persistently unavailable previews expose Retry within fifteen seconds without downloading the original', async () => {
  let unavailable = 0;
  const h = harness(); h.create(1, {onUnavailable: () => unavailable++});
  h.loads[0].options.onError();
  for(let attempt=0;attempt<3;attempt++) {
    h.loads.at(-1).options.onError();
    await settle();
    if(attempt<2) h.retry();
  }
  assert.equal(unavailable, 1, 'The media figure receives the signal that exposes its existing Retry control');
  assert.equal(h.loads.length, 4);
  assert.ok(h.elapsed() <= 15000);
  assert.ok(h.loads.every(load => new URL(load.url).searchParams.has('preview')));
  assert.equal(h.timers.size, 0, 'No unlimited retry loop remains after all preview attempts fail');
});

test('missing legacy previews reach the original without preparation backoff', async () => {
  const h = harness({probeStatus: 404}); h.create();
  h.loads[0].options.onError(); await settle();
  assert.equal(new URL(h.loads[1].url).searchParams.get('preview'), 'display');
  h.loads[1].options.onError(); await settle();
  assert.equal(h.loads[2].url, '/api/attachments/1');
  assert.equal(h.timers.size, 0);
});

test('a failed non-API original reports unavailable without making a preview probe', async () => {
  let unavailable = 0;
  const h = harness(); h.create(1, {attachment: {url: 'blob:https://takt.test/original'}, onUnavailable: () => unavailable++});
  h.loads[0].options.onError(); await settle();
  assert.equal(unavailable, 1);
  assert.equal(h.loads.length, 1);
  assert.equal(h.timers.size, 0);
});

test('removing active album images immediately releases slots for the next visible album', async () => {
  const h = harness(); const images = Array.from({length: 5}, (_, i) => h.create(i + 1));
  const thumbs = [...h.loads]; thumbs.forEach(load => load.image.dispatch('load'));
  images.slice(0, 4).forEach(image => { image.isConnected = false; });
  h.removed(); await settle();
  assert.equal(h.loads.filter(load => new URL(load.url).searchParams.get('preview') === 'display').length, 5);
  assert.equal([...h.timers.values()].filter(timer => timer.delay === 20000).length, 1);
});

test('a loaded thumbnail does not silently suppress exhausted clear-preview recovery', async () => {
  let unavailable = 0;
  const h = harness(); const image = h.create(1, {onUnavailable: () => unavailable++});
  h.loads[0].image.dispatch('load'); await settle();
  for (let attempt = 0; attempt < 4; attempt++) {
    h.loads.at(-1).options.onError(); await settle();
    if (attempt < 3) h.retry();
  }
  assert.equal(unavailable, 1, 'A blurred thumbnail must become recoverable after clear-preview retries expire');
  assert.equal(image.dataset.previewQuality, 'thumb');
  assert.ok(h.loads.every(load => new URL(load.url).searchParams.has('preview')));
  const thumbnailUrl = image.src;
  image.retryClearPreview();
  assert.equal(image.src, thumbnailUrl, 'Retry keeps the visible thumbnail');
  h.loads.at(-1).image.dispatch('load'); await settle();
  assert.equal(image.dataset.previewQuality, 'display');
  assert.equal(new URL(image.src).searchParams.get('preview'), 'display');
  const count = h.loads.length;
  image.retryClearPreview();
  assert.equal(h.loads.length, count, 'A clear image is not loaded again');
});

test('reset aborts active HEAD probes, and reopening the same URL starts a new probe', async () => {
  const h = harness({fetchProbe: signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  })});
  const fail = () => {
    h.create();
    h.loads.at(-1).options.onError();
    h.loads.at(-1).options.onError();
  };
  fail();
  await settle();
  assert.equal(h.probes.length, 1);
  assert.equal(h.probes[0].options.signal.aborted, false);
  h.api.clearReadyMediaPreviews();
  fail();
  await settle();
  assert.equal(h.probes.length, 2);
  assert.equal(h.probes[0].options.signal.aborted, true);
  assert.equal(h.probes[1].options.signal.aborted, false);
  h.api.clearReadyMediaPreviews();
  await settle();
  assert.equal(h.timers.size, 0);
});

test('the preview queue drains stale work without recursive callbacks or freeing extra slots', () => {
  const window = {};
  vm.runInNewContext(mediaPreviews, { window });
  const runtime = window.TaktMediaPreviewRuntime();
  const active = [];
  for (let index = 0; index < 4; index++) runtime.queueAttachmentPreviewUpgrade(release => active.push(release));
  let skipped = 0;
  for (let index = 0; index < 6000; index++) runtime.queueAttachmentPreviewUpgrade(release => {
    skipped++;
    release();
  });
  assert.equal(skipped, 0);
  active[0]();
  assert.equal(skipped, 6000);
  runtime.queueAttachmentPreviewUpgrade(release => active.push(release));
  runtime.queueAttachmentPreviewUpgrade(release => active.push(release));
  assert.equal(active.length, 5);
  active[0]();
  assert.equal(active.length, 5);
  active[1]();
  assert.equal(active.length, 6);
});
