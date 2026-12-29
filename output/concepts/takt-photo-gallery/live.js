(() => {
'use strict';
const $ = selector => document.querySelector(selector), all = selector => [...document.querySelectorAll(selector)];
const app = $('.device'), input = $('.input-row textarea'), send = $('#send'), messages = $('#messages');
const picker = $('#files'), options = $('#options'), viewer = $('#viewer');
const tr = ru => ru, key = () => '1:7', drafts = new Map(), states = new Map();
const compression = () => 'balanced';
let serial=0;
if (!crypto.randomUUID) crypto.randomUUID = ()=>'demo-'+(++serial);
const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if(cls) node.className=cls;
  if(text) node.textContent = text;
  return node;
};
const media = window.TaktMessageMedia({make,tr,revealedSpoilers:new Set()});
const formatSize = n => n>1048576 ? (n/1048576).toFixed(1).replace('.',',')+' МБ' : Math.ceil(n/1024)+' КБ';
const time = () => make('time','',new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}));
const icon = name => '<svg class="ui-icon" aria-hidden="true"><use href="#icon-'+name+'"/></svg>';
const files = () => drafts.get(7) || [];
const bottom = () => { $('.chat').scrollTop = $('.chat').scrollHeight; };
let noteTimer, generation = 0, running = false, hasSeed = false;
const notify = message => {
  const notice=$('#demo-note');
  clearTimeout(noteTimer);
  notice.textContent=message; notice.hidden=false;
  const clear=()=>{notice.hidden=true;};
  notice.onclick=clear; noteTimer=setTimeout(clear,3000);
};
const sync = () => {
  send.disabled = running || (!files().length && !input.value.trim());
  input.placeholder=files().length>1?'Подпись к альбому…':files().length?'Подпись к фото…':'Напишите сообщение...';
  app.querySelector('[data-attachment]').disabled=running;
};
const open = ({url,ownsUrl}) => {
  viewer.querySelector('img').src=url;
  viewer.showModal();
  viewer.addEventListener('close',()=>{
    viewer.querySelector('img').removeAttribute('src');
    if(ownsUrl) URL.revokeObjectURL(url);
  },{once:true});
};
viewer.addEventListener('click',()=>viewer.close());
const base = {
  app, tr, getLocale:()=> 'ru', make, formatSize, iconMarkup:icon, getChatId:()=>7, messageArea:$('.chat'),
  getCompression:compression, getCompressUploads:compression, messageInput:input, showToast:notify,
  composerAttachments:$('[data-composer-attachments]'), composerAttachmentCount:$('[data-composer-attachment-count]'),
  composerImagePreparations:new WeakMap(), composerPreparationStates:states, localComposerDrafts:new Map(),
  composerAttachmentDrafts:drafts, composerDraftAttachments:files, composerKey:key, preparedComposerUploadBlobs:new WeakSet(),
  mobileLayoutPreference:{matches:true}, mediaAlbumLayout:media.mediaAlbumLayout, syncComposerState:sync, normalizedImageFile:f=>f,
  durableBlobCopy:async f=>f, persistDraft:async()=>{}, attachmentStorageUnavailable:()=>false, openStandaloneMedia:open,
  dismissMobileKeyboard:()=>input.blur(), waitForClientOperation:task=>task,
  composerStorageErrorCopy:()=> 'Не удалось загрузить фото. Повторите попытку.',
};
const feedback = window.TaktComposerDrafts({...base, getState:()=>({current_user:{id:1}})});
const upload = window.TaktAttachmentUpload(base);
const editor = window.TaktComposerAttachments({...base,...upload, syncComposerFeedback:feedback.syncComposerFeedback});
const queue = window.TaktComposerSend({...base,...upload,...editor});
app.addEventListener('click',editor.handleComposerAttachmentClick);
$('.input-row [data-attachment]').onclick=()=>{ input.blur(); picker.click(); };
picker.onchange=()=>{
  const list = [...picker.files].filter(file=>file.type.startsWith('image/'));
  if(list.length) editor.stageComposerFiles(list);
  if(list.length!==picker.files.length) notify('Для этого примера выберите фотографии.');
  picker.value='';
};
const resize = () => {
  input.style.height='auto';
  input.style.height=Math.min(input.scrollHeight,88)+'px';
  sync();
};
input.addEventListener('input',resize);
input.addEventListener('keydown',e=>{
  if (e.key==='Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) {
    e.preventDefault(); send.click();
  }
});
new ResizeObserver(()=>bottom()).observe($('.chat'));
const ownUrls = new Map();
const releaseRow = row => {
  for(const url of ownUrls.get(row)||[]) URL.revokeObjectURL(url);
  ownUrls.delete(row);row.remove();
};
function simulate(row,count,fail){
  const state=make('div','status'), bar=make('progress'), text=make('span');
  const caption=row.querySelector('.caption'), stamp=caption.querySelector('time');
  let confirmed=0;
  row.append(state);
  const tick=()=>{
    if(stamp.parentNode!==caption)caption.append(stamp);
    state.classList.remove('is-failed');
    state.replaceChildren(text,bar);
    bar.max=100; bar.value=confirmed*100/count;
    text.textContent='Загрузка '+(confirmed+1)+' из '+count;
    const which=Math.min(2,count);
    const started=performance.now();
    const timer=setInterval(()=>{
      if(!row.isConnected) {clearInterval(timer);return;}
      const local=Math.min(1,(performance.now()-started)/(850+(count-confirmed)*90));
      const fraction=(confirmed+local*(count-confirmed))/count;
      bar.value=fraction*100;
      text.textContent='Загрузка '+Math.min(count,Math.floor(fraction*count)+1)+' из '+count;
      if(fail && fraction>(which-.65)/count) {
        clearInterval(timer);fail=false;confirmed=which-1;
        state.replaceChildren(stamp);
        state.classList.add('is-failed');
        const {retry,discard}=window.TaktPhotoSurface.appendFailure(state,'Прервалась связь.',tr);
        retry.onclick=tick;
        discard.onclick=()=>releaseRow(row);
      } else if(fraction>=1) {
        clearInterval(timer); state.remove();
        stamp.insertAdjacentHTML('beforeend',icon('mail-open'));
      }
      bottom();
    },60);
  };
  tick();
}
function addMessage(batch,caption,fault){
  const parts=batch.type==='album'?batch.attachments:batch.type==='attachment'?[batch]:[];
  const row=make('div','bubble mine'+(parts.length?' album':''));
  row.dataset.messageId='pending-'+batch.clientId;
  ownUrls.set(row,[]);
  if(parts.length){
    const slots=media.mediaAlbumLayout(parts), gallery=make('div',parts.length===1?'attachment-image':'message-media-album');
    parts.forEach((photo,i)=>{
      const cell=make('div','cell message-media'), b=make('button','message-media-open'), img=make('img');
      b.setAttribute('aria-label','Фото '+(i+1));
      cell.style.gridColumnEnd='span '+slots[i].span;
      cell.style.aspectRatio=parts.length===1?String(photo.width/photo.height || 1.15):String(slots[i].ratio);
      if(parts.length===1)cell.style.maxHeight='330px';
      const url=URL.createObjectURL(photo.file);
      ownUrls.get(row).push(url); img.src=url; img.alt='';img.decoding='async';
      b.append(img); b.onclick=()=>open({url});
      cell.append(b);
      gallery.append(media.applyMediaSpoiler(cell,{url,spoiler:photo.spoiler}));
    });
    row.append(gallery);
  }
  const body=make('div',parts.length?'caption':'',caption);
  body.append(time());row.append(body); messages.append(row);
  if(parts.length) simulate(row,parts.length,fault==='drop');
  bottom();
}
async function submit(){
  if (send.disabled) return;
  running=true;sync();input.blur();
  const task = generation, attachments=files(), caption=input.value;
  const preparation={index:0,total:attachments.length};
  const fault=$('[name=state]:checked').value;
  if(attachments.length)$('[name=state][value=ok]').checked=true;
  feedback.clearComposerFeedback();
  states.set(key(),preparation);
  try{
    if(fault==='read' && attachments.length){
      preparation.index=Math.min(2,attachments.length);
      throw new DOMException('example','NotReadableError');
    }
    const [batch] = await queue.prepareComposerItems({attachments,body:caption,chatId:7,userId:1},preparation);
    if(task!==generation || preparation.cancelled) return;
    const settle = editor.capturePhotoMotion(batch.clientId);
    editor.clearComposerAttachments();
    if(input.value===caption) input.value='';
    else if(input.value.startsWith(caption)) input.value=input.value.slice(caption.length);
    resize(); addMessage(batch,caption.trim(),fault); settle?.();
  } catch(error){
    if(task!==generation || error.cancelled) return;
    feedback.showComposerSaveError(error,true,feedback.composerKey(7),preparation.index);
  } finally {
    if(task===generation) { states.clear();running=false;editor.renderComposerAttachments();sync(); }
  }
}
send.onclick=submit;
$('[data-composer-retry]').onclick=submit;
$('#more').onclick=$('#configure').onclick=()=>options.showModal();
$('#light').onchange=e=>{document.documentElement.dataset.theme=e.target.checked?'light':'dark';};
all('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!$('dialog[open]')&&!e.defaultPrevented) {
    $('[data-photo-composer]')?.dispatchEvent(new Event('cancel',{cancelable:true}));
  }
});
const history=messages.innerHTML;
const sampleFiles=[];
async function preset(){
  if (!hasSeed) return;
  ++generation;
  if(options.open) options.close();
  for (const row of ownUrls.keys()) releaseRow(row);
  messages.innerHTML=history;
  editor.clearComposerAttachments(); feedback.clearComposerFeedback();
  input.value='Вот этот вечер 🌊';
  states.clear(); running=false;
  $('[name=state][value=ok]').checked=true;
  editor.stageComposerFiles(sampleFiles);
  // Start with a draft of four photos and eight reversible choices.
  all('.photo-mark').slice(4).reverse().forEach(button=>button.click());
  resize();bottom();
}
all('[data-reset]').forEach(button=>button.onclick=preset);
async function init(){
  input.disabled = true; send.disabled=true;
  $('[data-attachment]').disabled=true;
  const sheet=$('#sheet');await sheet.decode();
  const canvas=make('canvas');canvas.width=376;canvas.height=334;
  const ctx=canvas.getContext('2d');
  for(const id of [0,1,2,4,3,5,7,8,6,9,10,11]){
    ctx.drawImage(sheet,Math.floor((id%4)*384)+4,Math.floor(id/4)*341+4,376,334,0,0,376,334);
    const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.94));
    sampleFiles.push(new File([blob],'Море '+(id+1)+'.jpg',{type:blob.type}));
  }
  hasSeed=true; input.disabled=false; await preset();
  document.documentElement.dataset.ready='true';
  await TaktAurora.paintStill($('.sky'));
  document.documentElement.dataset.artwork='true';
}
init().catch(e=>{console.error(e.name); notify('Не удалось открыть пример.');});
})();
