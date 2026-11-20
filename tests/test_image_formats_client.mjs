import assert from 'node:assert/strict';
import test from 'node:test';
import { createMediaContext } from './helpers/image-context.mjs';

const { window: { TaktImageSources: api } } = createMediaContext();

test('compatible views retain authorization parameters and leave native formats and originals alone',()=>{
  const image={url:'/api/attachments/12?token=private',content_type:'image/heic'};
  assert.equal(api.attachmentViewUrl(image),'https://takt.test/api/attachments/12?token=private&preview=full');
  assert.equal(image.url,'/api/attachments/12?token=private');
  for(const content_type of ['image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','application/pdf'])assert.equal(api.attachmentViewUrl({...image,content_type}),image.url);
  for(const url of ['blob:https://takt.test/local','https://provider.test/image.tiff'])assert.equal(api.attachmentViewUrl({...image,url}),url);
});

test('raster formats are photos while active document formats remain files',()=>{
  for(const mime of ['image/jpeg','image/png','image/gif','image/webp','image/avif','image/heic','image/heif',
    'image/bmp','image/x-ms-bmp','image/tiff','image/x-tiff','image/vnd.microsoft.icon','image/jp2',
    'image/x-pcx','image/x-tga','image/x-portable-pixmap','image/qoi','image/vnd-ms.dds','image/vnd.adobe.photoshop']){
    assert.equal(api.previewableAttachmentKind(mime),'image',mime);
  }
  for(const mime of ['image/svg+xml','application/pdf','text/html','application/octet-stream'])assert.equal(api.previewableAttachmentKind(mime),'',mime);
  assert.equal(api.previewableAttachmentKind('video/mp4'),'video');
});

test('legacy generic MIME can be recognized by name, but an explicit document MIME is authoritative',()=>{
  for(const name of ['IMAGE.AVIF','photo.heif','scan.tiff','picture.bmp','photo.jp2']){
    assert.equal(api.previewableAttachmentKind({name,content_type:'application/octet-stream'}),'image',name);
  }
  assert.equal(api.previewableAttachmentKind({name:'fake.avif',content_type:'text/html'}),'');
  assert.equal(api.previewableAttachmentKind({name:'photo.svg',content_type:'image/svg+xml'}),'');
});

test('normalizing a missing or aliased MIME preserves exact original bytes and lastModified',async()=>{
  assert.equal(typeof api.normalizedImageFile,'function');
  const bytes=new Uint8Array([1,2,3,4,5]);
  for(const [name,type,expected] of [['photo.AVIF','','image/avif'],['photo.heif','application/octet-stream','image/heic'],['photo.tif','image/x-tiff','image/tiff']]){
    const original=new File([bytes],name,{type,lastModified:7});
    const corrected=api.normalizedImageFile(original);
    assert.equal(corrected.type,expected);assert.equal(corrected.lastModified,7);assert.equal(corrected.name,name);
    assert.deepEqual(new Uint8Array(await corrected.arrayBuffer()),bytes);
  }
  const original=new File([bytes],'photo.png',{type:'image/png'});
  assert.equal(api.normalizedImageFile(original),original);
  const document=new File(['<svg/>'],'vector.svg',{type:'image/svg+xml'});
  assert.equal(api.normalizedImageFile(document),document);
});
