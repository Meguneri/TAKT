(() => {
'use strict';

// These two small, seamless textures are made once. They never sample the
// hidden photo. Scrolling and idle motion don't run a canvas render loop.
let dust;
const texture = (count, gain, seed) => {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 384;
  const g = tile.getContext('2d');
  if (!g) return 'none';
  const random = () => ((seed = Math.imul(1664525,seed) + 1013904223 >>> 0) / 4294967296);
  for (let i=0;i<count;i++) {
    const x = random()*384, y = random()*384;
    const k = random()**3;
    g.globalAlpha = (.22+.74*random())*(.73+.27*k);
    g.fillStyle = ['#fff','#e8f4ff','#ffffff','#b0fffa','#f6e1ff'][i%5];
    g.beginPath();
    g.arc(x,y,gain*(.57+k*1.1),0,Math.PI*2);
    g.fill();
    if (k>.98 && gain>1) {
      g.globalAlpha *= .36;
      g.fillRect(x-5,y-.5,10,1);
      g.fillRect(x-.5,y-5,1,10);
    }
  }
  return 'url("' + tile.toDataURL() + '")';
};

const createVeil = () => {
  const veil = document.createElement('span');
  veil.className = 'photo-veil';
  veil.setAttribute('aria-hidden','true');
  if (!dust) {
    try { dust = [texture(1760,.96,3571),texture(624,1.34,899)]; }
    catch { dust = ['none','none']; }
  }
  veil.style.setProperty('--veil-fine',dust[0]);
  veil.style.setProperty('--veil-bright',dust[1]);
  const mark = document.createElement('span');
  mark.className = 'photo-veil-mark';
  veil.append(mark);
  return veil;
};

// Reuse the opaque layer for the outgoing animation. The tap belongs to
// this cover alone. It never clicks through to the viewer underneath.
const reveal = (veil, host, event) => {
  if (!veil || !veil.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    veil?.remove();
    return;
  }
  const rect = veil.getBoundingClientRect(), w = veil.offsetWidth, h = veil.offsetHeight;
  if (!w || !h || !rect.width || !rect.height) { veil.remove(); return; }
  const x = event?.detail ? Math.max(0,Math.min(w,(event.clientX-rect.left)*w/rect.width)) : w/2;
  const y = event?.detail ? Math.max(0,Math.min(h,(event.clientY-rect.top)*h/rect.height)) : h/2;
  const end = Math.hypot(Math.max(x,w-x),Math.max(y,h-y))*1.28;
  if (host !== veil.parentElement) host.append(veil);
  veil.classList.add('is-opening');
  const hole = radius => ({
    maskSize: `100% 100%, ${radius*2}px ${radius*2}px`,
    maskPosition: `0px 0px, ${x-radius}px ${y-radius}px`,
  });
  // A soft circular cutout spreads from the finger, or the centre for keys.
  const radial = window.CSS?.supports('mask-composite','exclude');
  const frames = radial ? [hole(0),hole(end)] : [{opacity:1},{opacity:0}];
  const animation = veil.animate(frames,{duration:radial ? 465 : 220,easing:'cubic-bezier(.22,.62,.26,1)',fill:'forwards'});
  const retire = () => veil.remove();
  animation.finished.then(retire,retire);
};

const conceal = (button, hidden, animate = false) => {
  const veil = button.querySelector('.photo-veil:not(.is-opening)');
  if (hidden && !veil) {
    button.querySelector('.photo-veil.is-opening')?.remove();
    button.append(createVeil());
  } else if (!hidden && veil) {
    if (animate) reveal(veil,button);
    else veil.remove();
  }
};

// Both the hold action and the failed-send menu stay local to their row.
// A native popover escapes overflow clipping without detaching action
// buttons from the message command handler. Older WebViews use inline UI.
const present = (anchor, panel, {focus = false, onClose} = {}) => {
  const topLayer = typeof panel.showPopover === 'function';
  const controller = new AbortController();
  const watch = (node, type, fn, capture=false) =>
    node.addEventListener(type, fn, {capture,signal:controller.signal});
  const close = (restore = false) => {
    if (controller.signal.aborted) return;
    controller.abort();
    if (topLayer && panel.matches(':popover-open')) panel.hidePopover();
    panel.hidden = true;
    anchor.setAttribute('aria-expanded','false');
    onClose?.();
    if (restore && anchor.isConnected) anchor.focus({preventScroll:true});
  };
  if (topLayer) panel.setAttribute('popover','manual');
  panel.hidden = false;
  anchor.setAttribute('aria-expanded','true');
  if (topLayer) {
    panel.showPopover();
    const box = anchor.getBoundingClientRect();
    const frame = anchor.closest('.chat-panel, .device')?.getBoundingClientRect();
    const left = Math.max(0,frame?.left ?? 0), right = Math.min(innerWidth,frame?.right ?? innerWidth);
    const width = panel.offsetWidth, height = panel.offsetHeight;
    const roomAbove = box.top - height - 8;
    panel.style.left = Math.round(Math.max(left+6,Math.min(box.left+(box.width-width)/2,right-width-6)))+'px';
    panel.style.top = Math.round(Math.max(6,roomAbove >= 6 ? roomAbove : Math.min(box.bottom+8,innerHeight-height-6)))+'px';
    watch(panel,'toggle',()=>{ if (!panel.matches(':popover-open')) close(); });
  }
  watch(document,'pointerdown',event=>{
    if (!panel.contains(event.target) && !anchor.contains(event.target)) close();
  },true);
  watch(document,'keydown',event=>{
    if (event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation(); close(true);
  },true);
  watch(document,'focusin',event=>{
    if (!panel.contains(event.target) && !anchor.contains(event.target)) close();
  },true);
  watch(document,'scroll',event=>{ if (!panel.contains(event.target)) close(); },true);
  watch(window,'resize',()=>close());
  watch(window,'blur',()=>close());
  if (focus) panel.querySelector('button')?.focus({preventScroll:true});
  return close;
};

const appendFailure = (meta, details, tr) => {
  const status = document.createElement('button');
  status.type = 'button';
  status.className = 'photo-unsent';
  status.textContent = tr('Не отправлено','Not sent');
  status.setAttribute('aria-expanded','false');
  const alert = document.createElement('span');
  alert.setAttribute('aria-hidden','true');
  alert.textContent = '!';
  status.append(alert);
  const panel = document.createElement('div');
  panel.className = 'photo-popup photo-failure-actions';
  panel.hidden = true;
  if (details) {
    const reason = document.createElement('small');
    reason.className = 'message-send-error';
    reason.textContent = details;
    panel.append(reason);
  }
  const command = (action,cls,label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = cls;
    button.dataset.action = action;
    button.textContent = label;
    panel.append(button);
    return button;
  };
  const retry = command('retry-message','message-retry',tr('Повторить','Retry'));
  const discard = command('discard-failed-message','message-discard',tr('Убрать','Remove'));
  let dismiss;
  status.addEventListener('click',event=>{
    event.stopPropagation();
    if (dismiss) return dismiss();
    dismiss = present(status,panel,{focus:!event.detail,onClose:()=>{ dismiss=null; }});
  });
  panel.addEventListener('click',event=>{
    if (event.target.closest('button')) dismiss?.();
  });
  meta.append(status,panel);
  return {retry,discard};
};

window.TaktPhotoSurface = {createVeil,conceal,reveal,present,appendFailure};
})();
