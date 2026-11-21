'use strict';
const $ = selector => document.querySelector(selector);
const clips = [
  {file:'coast', title:'После заката', duration:18, sizes:[720,360], sound:true},
  {file:'sky', title:'Млечный Путь', duration:15, sizes:[540,270], sound:false}
];
const shapes = {
  play:'<path fill="currentColor" stroke="none" d="M7 4.8c0-.9 1-1.4 1.8-.9l12 7.2a1.1 1.1 0 0 1 0 1.8l-12 7.2c-.8.5-1.8 0-1.8-.9z"/>',
  pause:'<path fill="currentColor" stroke="none" d="M6 4h4v16H6zm8 0h4v16h-4z"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  expand:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  collapse:'<path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5"/>',
  prev:'<path d="m14 5-7 7 7 7"/>',next:'<path d="m10 5 7 7-7 7"/>',
  settings:'<path d="M4 7h7m5 0h4M4 17h3m5 0h8"/><circle cx="13.5" cy="7" r="2.5"/><circle cx="9.5" cy="17" r="2.5"/>',
  sound:'<path d="M3 9h4l5-4v14l-5-4H3zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  muted:'<path d="M3 9h4l5-4v14l-5-4H3zm13 0 6 6m0-6-6 6"/>'
};
function icon(element,name,label){
  element.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">'+shapes[name]+'</svg>';
  if(label){element.title=label;element.setAttribute('aria-label',label)}
}
document.querySelectorAll('[data-icon]').forEach(el=>icon(el,el.dataset.icon));
const v=$('#video'), dialog=$('#viewer'), panel=$('#options'), seek=$('#seek');
const extension=v.canPlayType('video/mp4; codecs="avc1.42E01E"')?'mp4':'webm';
const memory=clips.map(()=>({time:0,quality:0}));
const transport = $('.transport');
let current=0, rate=1, idleTimer, pending=null, opener=null;
let mousePosition = null, seekingWithPointer = false, leaveTimer;
function setMode(name){
  dialog.classList.toggle('deck',name==='deck');
  for(const id of ['overlay','deck'])$('#'+id).setAttribute('aria-pressed',id===name);
}
$('#overlay').onclick=()=>setMode('overlay');$('#deck').onclick=()=>setMode('deck');
function inside(element, point) {
  const {left, right, top, bottom} = element.getBoundingClientRect();
  return point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
}
function insideFrame(point) {
  if (!inside(v, point)) return false;
  if (!v.videoWidth) return true;
  // The video element fills the stage, but object-fit leaves space around the frame.
  const frame = v.getBoundingClientRect();
  const scale = Math.min(frame.width / v.videoWidth, frame.height / v.videoHeight);
  return Math.abs(point.x - (frame.left + frame.width / 2)) <= v.videoWidth * scale / 2
    && Math.abs(point.y - (frame.top + frame.height / 2)) <= v.videoHeight * scale / 2;
}
function wake() {
  clearTimeout(idleTimer);
  if (!dialog.open) return;
  if (mousePosition) {
    dialog.classList.add('mouse-controls');
    const visible = !dialog.classList.contains('idle');
    const overControls = visible && (inside(transport, mousePosition)
      || (!panel.hidden && inside(panel, mousePosition)));
    if (insideFrame(mousePosition) || overControls || seekingWithPointer) {
      clearTimeout(leaveTimer);
      leaveTimer = undefined;
      dialog.classList.remove('idle');
    } else if (visible && leaveTimer === undefined) {
      leaveTimer = setTimeout(() => {
        leaveTimer = undefined;
        panel.hidden = true;
        $('#settings').setAttribute('aria-expanded', 'false');
        dialog.classList.add('idle');
      }, 180);
    }
    return;
  }
  clearTimeout(leaveTimer);
  leaveTimer = undefined;
  dialog.classList.remove('mouse-controls', 'idle');
  if (!v.paused && panel.hidden) idleTimer = setTimeout(() => dialog.classList.add('idle'), 2700);
}
function options(open){panel.hidden=!open;$('#settings').setAttribute('aria-expanded',open);wake()}
$('#settings').onclick=()=>options(panel.hidden);
function choice(parent,label,onClick){
  const b=document.createElement('button');b.textContent=label;b.onclick=onClick;parent.append(b);return b;
}
const rates=[0.5,1,1.5,2];
rates.forEach(n=>choice($('#rates'),String(n).replace('.',',')+'×',()=>{rate=n;v.playbackRate=n;updateChoices()}));
function updateChoices(){
  Array.from($('#rates').children).forEach((b,i)=>b.setAttribute('aria-pressed',rates[i]===rate));
  Array.from($('#qualities').children).forEach((b,i)=>b.setAttribute('aria-pressed',i===memory[current].quality));
}
function load(time,resume){
  const clip=clips[current];pending={time,resume};
  v.src=clip.file+(memory[current].quality?'-small':'')+'.'+extension;
  v.playbackRate=rate;v.poster=clip.file+'.jpg';
  if(resume)start(); // Keep the user's click as the playback gesture on WebKit.
}
function start(){v.play().catch(err=>{
  if(err.name!=='AbortError'&&dialog.open&&v.paused)$('#notice').textContent='Нажмите кнопку воспроизведения.';
})}
v.onloadedmetadata=()=>{
  if(!dialog.open||!pending)return;
  const {time}=pending;pending=null;
  v.currentTime=Math.min(time,v.duration);v.playbackRate=rate;renderTime();
};
function selectClip(index){
  if(index<0||index>=clips.length)return;
  current=index;const clip=clips[index];options(false);$('#notice').textContent='';
  $('#title').textContent=clip.title;$('#count').textContent=(index+1)+' / '+clips.length;
  $('#download').href=location.protocol==='file:' ? 'data:video/mp4;base64,'+window.taktOriginals[clip.file] : clip.file+'.mp4';$('#download').download=clip.title+'.mp4';
  $('#prev').disabled=index===0;$('#next').disabled=index===clips.length-1;
  $('#sound').disabled=!clip.sound;renderSound();
  $('#qualities').replaceChildren();
  clip.sizes.forEach((size,i)=>choice($('#qualities'),size+'p',()=>{
    if(memory[current].quality===i)return;
    const time=pending?.time??v.currentTime,resume=pending?.resume??!v.paused;
    memory[current].quality=i;updateChoices();load(time,resume);
  }));
  Array.from($('#strip').children).forEach((b,i)=>b.setAttribute('aria-current',i===index));
  updateChoices();load(memory[index].time,true);
}
function remember(){memory[current].time=v.ended?0:pending?.time??v.currentTime}
function move(index){if(index===current||!clips[index])return;remember();selectClip(index)}
for(const [i,clip] of clips.entries()){
  const b=choice($('#strip'),'',()=>move(i));b.setAttribute('aria-label',clip.title);
  const img=new Image();img.src=clip.file+'.jpg';img.alt='';b.append(img);
}
document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>{
  opener=b;mousePosition=null;dialog.showModal();dialog.focus();selectClip(Number(b.dataset.open));
});
async function closeViewer(){
  remember();pending=null;seekingWithPointer=false;v.pause();
  clearTimeout(idleTimer);
  clearTimeout(leaveTimer);
  leaveTimer = undefined;
  if(document.fullscreenElement)await document.exitFullscreen().catch(()=>{});
  dialog.close();opener?.focus();
}
$('#close').onclick=closeViewer;
dialog.oncancel=e=>{e.preventDefault();if(!panel.hidden){options(false);$('#settings').focus()}else closeViewer()};
$('#prev').onclick=()=>move(current-1);$('#next').onclick=()=>move(current+1);
function clock(t){t=Math.floor(t||0);return Math.floor(t/60)+':'+String(t%60).padStart(2,'0')}
function renderTime(){
  const duration=Number.isFinite(v.duration)?v.duration:clips[current].duration;
  seek.max=duration;seek.value=v.currentTime;
  seek.style.setProperty('--pct',(100*v.currentTime/duration)+'%');
  seek.setAttribute('aria-valuetext',clock(v.currentTime)+' из '+clock(duration));
  $('#elapsed').value=clock(v.currentTime);$('#length').value=clock(duration);
}
v.ontimeupdate=renderTime;seek.oninput=()=>{if(v.readyState)v.currentTime=+seek.value;wake()};
function toggle(){if(v.paused)start();else v.pause()}
$('#pause').onclick=toggle;
v.onclick=()=>{if(!panel.hidden)options(false);else if(dialog.classList.contains('idle'))wake();else toggle()};
function playbackState(){
  icon($('#pause'),v.paused?'play':'pause',v.paused?'Воспроизвести':'Пауза');
  if(!v.paused)$('#notice').textContent='';wake();
}
v.onplay=v.onpause=v.onended=playbackState;playbackState();
function renderSound(){
  const silent=!clips[current].sound;
  icon($('#sound'),silent||v.muted?'muted':'sound',silent?'Видео без звука':v.muted?'Включить звук':'Выключить звук');
}
$('#sound').onclick=()=>{v.muted=!v.muted;renderSound()};
v.onerror=()=>{pending=null;$('#notice').textContent='Видео не загрузилось. Попробуйте другое качество.';wake()};
async function fullscreen(){
  try{if(document.fullscreenElement)await document.exitFullscreen();
    else if($('.layout').requestFullscreen)await $('.layout').requestFullscreen();
    else if(v.webkitEnterFullscreen)v.webkitEnterFullscreen();
    else $('#notice').textContent='Видео уже занимает всё доступное окно.';
  }catch{$('#notice').textContent='Полный экран недоступен в этом браузере.'}
}
$('#full').onclick=fullscreen;
document.onfullscreenchange=()=>icon($('#full'),document.fullscreenElement?'collapse':'expand',document.fullscreenElement?'Выйти из полного экрана':'Полный экран');
dialog.addEventListener('pointermove', event => {
  mousePosition = event.pointerType === 'mouse' ? {x:event.clientX, y:event.clientY} : null;
  wake();
});
dialog.addEventListener('pointerleave', event => {
  if (event.pointerType !== 'mouse') return;
  mousePosition = {x:-1, y:-1};
  wake();
});
dialog.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'mouse') {
    mousePosition = null;
    wake();
  }
  if (event.target === seek) seekingWithPointer = true;
});
function finishSeeking() {
  if (!seekingWithPointer) return;
  seekingWithPointer = false;
  wake();
}
window.addEventListener('pointerup', finishSeeking);
window.addEventListener('pointercancel', finishSeeking);
window.addEventListener('resize', wake);
dialog.addEventListener('pointerdown',e=>{if(!panel.hidden&&!e.target.closest('#options,#settings'))options(false)});
dialog.onkeydown=e=>{
  mousePosition = null;
  wake();
  if(e.target.matches('input')||e.ctrlKey||e.altKey||e.metaKey)return;
  if(e.code==='Space'&&!e.target.closest('button,a')){e.preventDefault();toggle()}
  if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();if(v.readyState)v.currentTime=Math.min(v.duration,Math.max(0,v.currentTime+(e.key==='ArrowRight'?5:-5)));wake()}
};
