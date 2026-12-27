import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const uploadSource = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const uploadSection = (a, b) => uploadSource.slice(uploadSource.indexOf(a), uploadSource.indexOf(b, uploadSource.indexOf(a)));
const outboxSource = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const rowModuleSource = readFileSync(new URL('../static/js/message-rows.js', import.meta.url), 'utf8');
const mediaCatalogSource = readFileSync(new URL('../static/js/media-catalog.js', import.meta.url), 'utf8');
const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));

function compressor(enabled = true, {actualType, size=100, width=4096, height=3072}={}) {
  const encoded = [], canvases = []; let closed = 0, decodes = 0;
  const context = vm.createContext({compressUploads: enabled, Date, File,
    createImageBitmap: async () => { decodes++; return {width, height, close: () => closed++}; },
    document: {createElement: () => {
      const canvas = {getContext: () => ({drawImage(){}}), toBlob(callback, type, quality) {
        encoded.push({type, quality, width: this.width, height: this.height});
        callback(new Blob([new Uint8Array(size)], {type:actualType || type}));
      }};
      canvases.push(canvas); return canvas;
    }},
  });
  vm.runInContext(uploadSection('  const compressImageForUpload =', '  const readUploadMediaDimensions =')
    + 'const getCompression = () => compressUploads; globalThis.api={compressImageForUpload,encodeUploadPreviews};', context);
  return {api: context.api, encoded, canvases, closed: () => closed, decodes: () => decodes};
}

test('screenshots, animated and already optimized formats retain their exact bytes', async () => {
  const h = compressor();
  for (const type of ['image/png', 'image/webp', 'image/avif', 'image/gif', 'image/svg+xml']) {
    const file = new File([new Uint8Array(2 * 1024 * 1024)], 'original', {type});
    assert.equal(await h.api.compressImageForUpload(file), file, type);
  }
  assert.equal(h.decodes(), 0);
});

test('photo optimization retains 3K detail at high quality and disabled compression is exact', async () => {
  const file = new File([new Uint8Array(2 * 1024 * 1024)], 'photo.jpg', {type:'image/jpeg'});
  const h = compressor();
  const compressed = await h.api.compressImageForUpload(file);
  assert.equal(compressed.name, 'photo.webp');
  assert.equal(h.encoded[0].width, 3072);
  assert.ok(h.encoded[0].quality >= .9);
  assert.equal(h.closed(), 1);
  assert.equal(await compressor(false).api.compressImageForUpload(file), file);
});

test('upload posters reserve retina detail while tiny previews stay bounded', async () => {
  const h = compressor();
  await h.api.encodeUploadPreviews({}, 4096, 3072);
  assert.deepEqual(h.encoded.map(item => item.width), [1280, 160]);
  assert.equal(h.canvases.length, 1);
  assert.equal(h.canvases[0].width, 0);
  assert.equal(h.canvases[0].height, 0);
  assert.ok(h.encoded[0].quality >= .88);
});

test('photo presets preserve portrait aspect, respect the old default and never upscale',async()=>{
  const file=new File([new Uint8Array(1024*1024)],'portrait.jpg',{type:'image/jpeg'});
  for(const [preset,width,height,quality] of [['detail',3072,4096,.95],['balanced',2304,3072,.9],
    [true,2304,3072,.9],['compact',1440,1920,.82],['unknown',2304,3072,.9]]) {
    const h=compressor(preset,{width:3456,height:4608});
    assert.equal((await h.api.compressImageForUpload(file)).type,'image/webp');
    assert.deepEqual(h.encoded,[{type:'image/webp',width,height,quality}]);
    assert.equal(h.closed(),1);
  }
  const h=compressor('detail',{width:1280,height:960});await h.api.compressImageForUpload(file);
  assert.equal(h.encoded[0].width,1280);assert.equal(h.encoded[0].height,960);
});
test('small photos, unsupported WebP encoders and marginal savings preserve the original file',async()=>{
  const file=new File([new Uint8Array(1024*1024)],'photo.heif',{type:'image/heif'});
  const small=new File([file.slice(0,-1)],'short.jpg',{type:'image/jpeg'});
  const h=compressor('compact');
  assert.equal(await h.api.compressImageForUpload(small),small);assert.equal(h.decodes(),0);
  for(const result of [{size:Math.ceil(file.size*.92)},{actualType:'image/png'},{size:0}]) {
    assert.equal(await compressor('compact',result).api.compressImageForUpload(file),file);
  }
});

test('a sent sticker uses the detailed rendition without enlarging catalog downloads', () => {
  const context = vm.createContext({motionPreference: {matches: false}, mediaTab:'sticker'});
  vm.runInContext(mediaCatalogSource.slice(mediaCatalogSource.indexOf('  const giphyRendition ='), mediaCatalogSource.indexOf('  const giphyPoster =')) + 'globalThis.select=giphyRendition;', context);
  const item = {images: {
    fixed_width_small: {url:'https://giphy.test/preview.gif',width:'100',height:'100'},
    fixed_width: {url:'https://giphy.test/small.gif',width:'200',height:'200'},
    original: {webp:'https://giphy.test/detail.webp',webp_size:'500000',width:'512',height:'512'},
  }};
  assert.equal(context.select(item, false, 'sticker').width, 512);
  assert.equal(context.select(item, true, 'sticker').width, 100);
  item.images.original.webp_size = String(40 * 1024 * 1024);
  assert.equal(context.select(item, false, 'sticker').width, 200);
});

test('album progress reflects file sizes and confirmed positions rather than equal steps', () => {
  const context = vm.createContext({});
  vm.runInContext(outboxSection('  const albumUploadProgress =', '  const sendOutboxItem =') + 'globalThis.progress=albumUploadProgress;', context);
  const attachments = [{fileSize: 100, uploadState: 'sent', uploadProgress:100}, {fileSize:900,uploadState:'uploading',uploadProgress:0}];
  assert.equal(context.progress(attachments), 10);
  attachments[1].uploadProgress = 50;
  assert.equal(context.progress(attachments), 55);
  attachments[1].uploadProgress = 100;
  assert.equal(context.progress(attachments), 99, 'Unconfirmed message never claims 100%');
});

test('upload progress reuses its badge DOM instead of restarting the element', () => {
  let replaced = 0;
  const badge = {className:'message-attachment-upload-state is-uploading', textContent:'12%', title:'Uploading · 12%',
    replaceWith(){replaced++;},setAttribute(){},remove(){throw Error('active upload removed');}};
  const context = vm.createContext({attachmentUploadState: () => ({className:badge.className,textContent:'38%',title:'Uploading · 38%'})});
  vm.runInContext(rowModuleSource.slice(rowModuleSource.indexOf('  const syncAttachmentUploadStates ='), rowModuleSource.indexOf('  const messageUploadStatusLabel =')) + 'globalThis.sync=syncAttachmentUploadStates;',context);
  context.sync({querySelectorAll:()=>[badge]}, {attachments:[{upload_state:'uploading',upload_progress:38}]});
  assert.equal(replaced,0);
  assert.equal(badge.textContent,'38%');
});

test('catalog shares pending configuration and cancels superseded searches', async () => {
  const window = {};
  vm.runInNewContext(mediaCatalogSource, { window, AbortController, URLSearchParams });
  let releaseConfig;
  const config = new Promise(resolve => { releaseConfig = resolve; });
  const queries = [];
  let notifySearch;
  let configReads = 0;
  const catalog = window.TaktMediaCatalog({
    motionPreference: { matches: false }, tr: ru => ru,
    requestJson(url, options) {
      if (url.endsWith('/config')) {
        configReads++;
        return config;
      }
      return new Promise(resolve => {
        queries.push({ url, signal: options.signal, resolve });
        notifySearch?.();
      });
    },
  });
  const find = query => catalog.search({ kind: 'gif', lang: 'ru', query });
  const first = find('old');
  const second = find('new');
  releaseConfig({ enabled: true });
  assert.equal(await first, null);
  assert.equal(configReads, 1);
  assert.equal(queries.length, 1);
  assert.match(queries[0].url, /q=new$/);

  const searchStarted = new Promise(resolve => { notifySearch = resolve; });
  const third = find('latest');
  await searchStarted;
  assert.equal(queries[0].signal.aborted, true);
  queries[0].resolve({ data: [] });
  queries[1].resolve({ data: [] });
  assert.equal(await second, null);
  assert.equal((await third).length, 0);
});
