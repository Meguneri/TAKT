import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/outbox-transport.js', import.meta.url), 'utf8');
const photo = clientId => ({ clientId, file: new File(['original'], 'photo.jpg', { type: 'image/jpeg' }),
  fileName: 'photo.jpg', kind: 'image', spoiler: true });
const single = () => ({ type:'attachment', ...photo('test'), chatId:7, userId:1 });
const album = () => ({ type:'album', attachments:[photo('a'), photo('b')], clientId:'group', chatId:7, userId:1 });
const broken = () => Object.assign(new Blob(['unreadable']), { arrayBuffer: async () => { throw new Error('private file path'); } });
const accepted = { status:201, response:{message:{id:44}} };
const staged = { status:201, response:{message:null, staged:true} };

function transport(replies, locale='ru') {
  const forms = [], activeUploadRequests = new Map();
  const window = { setTimeout, clearTimeout };
  class Request {
    upload = {addEventListener() {}};
    events = {};
    open() {}
    setRequestHeader() {}
    getResponseHeader() {return null;}
    addEventListener(name, listener) { this.events[name] = listener; }
    send(form) {
      forms.push(form);
      const reply = replies.shift();
      try {
        if (!reply) throw new Error('Unexpected upload');
        Object.assign(this, reply);
        this.events[reply.event || 'load']();
      } finally { this.events.loadend(); }
    }
  }
  vm.runInNewContext(source, {window, XMLHttpRequest:Request, Blob, File, FormData, navigator:{ userAgent:'Android' }});
  const api = window.TaktOutboxTransport({
    activeUploadRequests, cancelledUploadIds:new Set(), tr:(ru,en) => locale==='ru'?ru:en,
    getUserId:()=>1, isSessionPaused:()=>false, retryAfterSeconds:Number,
    getUploadCredentials:()=>({}), renderOutboxItem() {}, async putOutboxItem() {},
  });
  return { send:api.sendOutboxItem, forms, activeUploadRequests };
}

test('an unreadable optional preview or thumbnail cannot block the original or discard a usable derivative', async()=>{
  for (const key of ['preview','thumbnail']) {
    const {send,forms}=transport([accepted]);
    const other = key==='preview'?'thumbnail':'preview';
    const item={...single(),[key]:broken(),[other]:new Blob(['small'])};
    assert.equal((await send(item)).message.id,44);
    assert.equal(forms.length,1);
    assert.equal(forms[0].get(key),null);
    assert.equal(await forms[0].get(other).text(),'small');
    assert.equal(await forms[0].get('file').text(),'original');
    assert.equal(forms[0].get('spoiler'),'1');
  }
});

test('a native multipart read failure retries once without optional files, retaining the photo identity', async()=>{
  const failure={event:'error', taktTransportFailureCode:'UPLOAD_BODY_READ'};
  const {send,forms}=transport([failure,accepted]);
  await send({...single(),preview:new Blob(['display']),thumbnail:new Blob(['thumb'])});
  assert.equal(forms.length,2);
  assert.equal(forms[1].has('thumbnail')||forms[1].has('preview'),false);
  for (const key of ['client_id','message_client_id','spoiler']) assert.equal(forms[1].get(key),forms[0].get(key));
  const twice=transport([failure,failure]);
  await assert.rejects(twice.send({...single(),preview:new Blob(['bad'])}),e=>e.status===422&&e.code==='LOCAL_FILE_UNREADABLE');
  assert.equal(twice.forms.length,2);
  const server=transport([{status:422,response:{error:'Повреждённое изображение',code:'LOCAL_FILE_UNREADABLE'}}]);
  await assert.rejects(server.send({...single(),preview:new Blob(['ok'])}),e=>e.status===422);
  assert.equal(server.forms.length,1);
  const session=transport([failure,accepted]);
  await assert.rejects(session.send({...single(),preview:new Blob(['bad'])},()=>!session.forms.length),e=>e.cancelled);
  assert.equal(session.forms.length,1);
});

test('unreadable original names the exact album position, keeps the first confirmation and requires reselection', async()=>{
  const {send,forms}=transport([staged,accepted]);
  const item=album();
  item.attachments[1].file=broken();
  await assert.rejects(send(item),e=>e.status===422 && e.code==='LOCAL_FILE_UNREADABLE'
    && /^Фото №2\..*прочитать.*выберите/i.test(e.message) && !/черновик|из 2|альбом|private/i.test(e.message));
  assert.equal(forms.length,1);
  assert.equal(item.attachments[0].uploadState,'sent');
  item.attachments[1]=photo('b');
  assert.equal((await send(item)).message.id,44);
  assert.deepEqual(forms.map(f=>f.get('client_id')),['a','b']);
});

test('missing and empty photos are local failures and cannot leave an active upload',async()=>{
  for (const file of [undefined,new Blob()]) {
    const {send,forms,activeUploadRequests}=transport([]);
    await assert.rejects(send({...single(),file}),e=>e.status===422&&e.code==='LOCAL_FILE_UNREADABLE');
    assert.equal(forms.length,0);
    assert.equal(activeUploadRequests.size,0);
  }
});

test('photo failures preserve HTTP status, server code, Retry-After and actionable safe explanations',async()=>{
  for(const [status,reason,code,pattern] of [
    [413,'Файл больше 100 МБ','TOO_LARGE',/100 МБ.*(уменьш|выберите)/i],
    [429,'Слишком много запросов','LIMIT',/^Слишком много запросов\.$/],
    [409,'Параметры медиагруппы изменились','MEDIA_GROUP_CONFLICT',/Параметры медиагруппы изменились/],
    [408,'','TIMEOUT',/не подтвердил.*не ответил/i],
    [403,'Доступ к чату изменился','CHAT_MEMBERSHIP_CHANGED',/Доступ к чату изменился/],
    [503,'<html>token=private<\/html>','UNAVAILABLE',/не подтвердил.*временно недоступен/i],
  ]){
    const {send}=transport([{status,response:{error:reason,code,retry_after:33}}]);
    await assert.rejects(send(single()),e=>e.status===status&&e.code===code&&e.retryAfter===33
      && pattern.test(e.message)&&!/черновик|private|html|повторит|№|альбом/i.test(e.message));
  }
});

test('network failure remains retryable and does not resend optional previews on its own',async()=>{
  const {send,forms,activeUploadRequests}=transport([{event:'error'}]);
  await assert.rejects(send({...single(),preview:new Blob(['display'])}),e=>!e.status&&!e.cancelled
    && /^Сервер не подтвердил отправку\. Прервалась связь\.$/.test(e.message));
  assert.equal(forms.length,1);
  assert.equal(activeUploadRequests.size,0);
  const en=transport([{event:'error'}],'en');
  await assert.rejects(en.send(single()),/did not confirm delivery.*connection lost/i);
});

test('only a file-specific error names a photo, and recovery resumes the same group',async()=>{
  for (const locale of ['ru','en']) {
    const ru=locale==='ru';
    const {send,forms}=transport([staged,{event:'error'},{status:413,response:{}},staged,staged,{event:'error'},accepted],locale);
    const item=album();
    item.attachments.push(photo('c'),photo('d'));
    await assert.rejects(send(item),e=>!e.status&&e.message===(ru?'Прервалась связь.':'Connection lost.'));
    await assert.rejects(send(item),e=>e.status===413&&
      (ru ? /^Фото №2\. Лимит.*100 МБ.*выберите/ : /^Photo #2\. The limit.*100 MB.*select/).test(e.message));
    await assert.rejects(send(item),e=>!e.status&&e.message===(ru
      ? 'Сервер не подтвердил отправку. Прервалась связь.'
      : 'The server did not confirm delivery. Connection lost.'));
    assert.equal((await send(item)).message.id,44);
    assert.deepEqual(forms.map(f=>f.get('client_id')),['a','b','b','b','c','d','d']);
    assert.ok(forms.every(f=>f.get('message_client_id')==='group' && f.get('total')==='4'));
  }
});

test('the queued photo retry notice never becomes part of the stored reason or the failure menu',()=>{
  const window={};
  vm.runInNewContext(readFileSync(new URL('../static/js/outbox-messages.js', import.meta.url),'utf8'),{window});
  for (const ru of [true,false]) {
    const optimisticMessagesByChat=new Map(), failedSendsByChat=new Map();
    const {renderOutboxItem}=window.TaktOutboxMessages({
      getChatId:()=>-1,getState:()=>null,tr:(r,e)=>ru?r:e,outboxPreviewUrl:()=>'blob:demo',
      optimisticMessagesByChat,failedSendsByChat,conversationDirty:new Set(),
    });
    const reason=ru?'Прервалась связь.':'Connection lost.';
    const queued=reason+(ru?' Такт повторит попытку.':' Takt will retry.');
    const restored=(ru?'Не удалось загрузить фото 2 из 4. ':'Could not upload photo 2 of 4. ')+queued;
    const item={...album(),uploadIndex:2,error:reason,status:'queued',autoRetry:true};
    renderOutboxItem(item);
    assert.equal(optimisticMessagesByChat.get(7).get('pending-group').send_error,reason);
    assert.equal(item.error,reason);
    renderOutboxItem({...item,autoRetry:false});
    assert.equal(optimisticMessagesByChat.get(7).get('pending-group').send_error,reason);
    for (const error of [reason,queued,restored]) {
      renderOutboxItem({...item,status:'failed',error});
      assert.equal(failedSendsByChat.get(7)[0].send_error,reason);
    }
  }
});

test('2xx without publication never confirms a single photo or a final album position',async()=>{
  const {send}=transport([{status:200,response:{}},staged,staged]);
  await assert.rejects(send(single()),e=>!e.status&&e.message==='Сервер не подтвердил отправку.');
  const item=album();
  await assert.rejects(send(item),e=>!e.status&&e.message==='Сервер не подтвердил отправку.');
  assert.deepEqual(item.attachments.map(a=>a.uploadState),['queued','queued']);
  const empty=transport([{status:201,response:{message:{id:-1}}}]);
  await assert.rejects(empty.send(single()),e=>!e.status&&e.message==='Сервер не подтвердил отправку.');
});

test('an invalid intermediate response cannot advance the album or discard confirmed positions', async()=>{
  const {send,forms}=transport([staged,{status:200,response:{}},staged,accepted]);
  const item=album();
  item.attachments.push(photo('c'));
  await assert.rejects(send(item),e=>!e.status&&e.message==='Сервер не подтвердил загрузку фото.');
  assert.equal(item.attachments[0].uploadState,'sent');
  assert.equal((await send(item)).message.id,44);
  assert.deepEqual(forms.map(f=>f.get('client_id')),['a','b','b','c']);
});

test('cancellation and non-photo uploads retain their original semantics',async()=>{
  const {send,forms}=transport([{event:'abort'},{status:409,response:{error:'Документ изменился'}}]);
  await assert.rejects(send({...single(),thumbnail:new Blob(['thumb'])}),e=>e.cancelled===true&&!e.status);
  await assert.rejects(send({...single(),kind:'file'}),e=>e.status===409&&e.message==='Документ изменился');
  assert.equal(forms.length,2);
});
