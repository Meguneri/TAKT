import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const code=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const from=code.includes('  const rasterImageExtensions =')?'  const rasterImageExtensions =':'  const previewableAttachmentTypes =';
const context=vm.createContext({URL,File,location:{href:'https://takt.test/'}});
vm.runInContext(code.slice(code.indexOf(from),code.indexOf('  const videoThumbnailCache ='))+
  code.slice(code.indexOf('  const attachmentViewUrl ='),code.indexOf('  const attachmentPlaybackUrl ='))+
  'globalThis.api={kind:previewableAttachmentKind,view:typeof attachmentViewUrl==="function"?attachmentViewUrl:null,type:typeof imageAttachmentType==="function"?imageAttachmentType:null,normalize:typeof normalizedImageFile==="function"?normalizedImageFile:null};',context);

test('compatible views retain authorization parameters and leave native formats and originals alone',()=>{
  const image={url:'/api/attachments/12?token=private',content_type:'image/heic'};
  assert.equal(context.api.view(image),'https://takt.test/api/attachments/12?token=private&preview=full');
  assert.equal(image.url,'/api/attachments/12?token=private');
  for(const content_type of ['image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','application/pdf'])assert.equal(context.api.view({...image,content_type}),image.url);
  for(const url of ['blob:https://takt.test/local','https://provider.test/image.tiff'])assert.equal(context.api.view({...image,url}),url);
});

test('raster formats are photos while active document formats remain files',()=>{
  for(const mime of ['image/jpeg','image/png','image/gif','image/webp','image/avif','image/heic','image/heif',
    'image/bmp','image/x-ms-bmp','image/tiff','image/x-tiff','image/vnd.microsoft.icon','image/jp2',
    'image/x-pcx','image/x-tga','image/x-portable-pixmap','image/qoi','image/vnd-ms.dds','image/vnd.adobe.photoshop']){
    assert.equal(context.api.kind(mime),'image',mime);
  }
  for(const mime of ['image/svg+xml','application/pdf','text/html','application/octet-stream'])assert.equal(context.api.kind(mime),'',mime);
  assert.equal(context.api.kind('video/mp4'),'video');
});

test('legacy generic MIME can be recognized by name, but an explicit document MIME is authoritative',()=>{
  for(const name of ['IMAGE.AVIF','photo.heif','scan.tiff','picture.bmp','photo.jp2']){
    assert.equal(context.api.kind({name,content_type:'application/octet-stream'}),'image',name);
  }
  assert.equal(context.api.kind({name:'fake.avif',content_type:'text/html'}),'');
  assert.equal(context.api.kind({name:'photo.svg',content_type:'image/svg+xml'}),'');
});

test('normalizing a missing or aliased MIME preserves exact original bytes and lastModified',async()=>{
  assert.equal(typeof context.api.normalize,'function');
  const bytes=new Uint8Array([1,2,3,4,5]);
  for(const [name,type,expected] of [['photo.AVIF','','image/avif'],['photo.heif','application/octet-stream','image/heic'],['photo.tif','image/x-tiff','image/tiff']]){
    const original=new File([bytes],name,{type,lastModified:7});
    const corrected=context.api.normalize(original);
    assert.equal(corrected.type,expected);assert.equal(corrected.lastModified,7);assert.equal(corrected.name,name);
    assert.deepEqual(new Uint8Array(await corrected.arrayBuffer()),bytes);
  }
  const original=new File([bytes],'photo.png',{type:'image/png'});
  assert.equal(context.api.normalize(original),original);
  const document=new File(['<svg/>'],'vector.svg',{type:'image/svg+xml'});
  assert.equal(context.api.normalize(document),document);
});
