(() => {
'use strict';

// Mobile-only view of the existing draft. No library enumeration or upload.
// Only the selected array goes back to storage. Unchecked photos live until
// the picker is collapsed, sent or detached from this chat.
window.TaktPhotoComposer = ({
  host, messageArea, layout, tr, getLocale, getCompression, formatSize, limit,
  currentKey, onPick, openPhoto, onChange, onClose, release, getPreparation, dismissMobileKeyboard,
}) => {
  const create = (tag, cls) => {
    const el = document.createElement(tag);
    el.className = cls;
    return el;
  };
  const label = (el, value) => el.setAttribute('aria-label', value);
  const icon = name => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"/></svg>`;
  const root = create('section', 'photo-composer');
  root.dataset.photoComposer = '';
  const button = (action, symbol = '') => `<button type="button" data-photo-action="${action}">${symbol ? icon(symbol) : ''}</button>`;
  root.innerHTML = `
    <div class="photo-stage" hidden>
      <div class="photo-live"></div>
    </div>
    <div class="photo-panel">
      <div class="photo-head">
        <span class="photo-grip" aria-hidden="true"></span>
        <button type="button" class="photo-count" data-photo-action="fold">
          <strong></strong>${icon('chevron-down')}<small></small>
        </button>
        <div class="photo-quality" role="radiogroup">
          <button type="button" role="radio" data-quality="sd">SD</button>
          <button type="button" role="radio" data-quality="hd">HD</button>
        </div>
        ${button('add','plus')}${button('grid', 'grid')}
        <button type="button" data-cancel-composer-preparation hidden></button>
      </div>
      <div class="photo-rack"></div>
    </div>
    <div class="photo-popup photo-context" hidden>
      <button type="button" class="photo-conceal" data-photo-action="spoiler"></button>
    </div>`;
  const find = selector => root.querySelector(selector);
  const action = key => find(`[data-photo-action="${key}"]`);
  const head = find('.photo-head'), stage = find('.photo-stage'), live = find('.photo-live');
  const rack = find('.photo-rack'), add = action('add');
  const menu = find('.photo-context'), spoiler = action('spoiler');
  const discard = create('button','photo-mark');
  discard.type = 'button'; discard.dataset.photoAction = 'discard';
  discard.innerHTML = icon('plus');
  const surface = window.TaktPhotoSurface;
  const summary = find('.photo-count'), summaryIcon = summary.querySelector('use');
  const quality = find('.photo-quality'), levels = quality.querySelectorAll('[data-quality]');
  const qualityKey = compression => compression === false ? 'hd' : 'sd';
  const cancel = find('[data-cancel-composer-preparation]');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const entries = new Map();
  let owner, locale, selected = [], mode = 'film', preset, progress, frozen, limitError;
  let drag = null, frame = 0, dirtyFrame = 0, suppressClick = false, closed = false;
  let reviewReturn = null, context = null, revealing = '';
  const solo = () => selected.length === 1 && entries.size === 1;
  const current = () => !closed && owner === currentKey();
  const moving = () => !reduced.matches && !document.hidden && typeof root.animate === 'function';
  const canEdit = () => current() && !frozen;
  const setText = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  const selectedIndex = id => selected.findIndex(item => item.id === id);
  const localize = () => {
    locale = getLocale();
    label(root,tr('Фотографии перед отправкой','Photos to send'));
    label(live,tr('Так будет выглядеть сообщение','Message preview'));
    label(rack,tr('Удерживайте фото для спойлера или перетащите его для изменения порядка.',
      'Hold a photo for spoiler options, or drag after holding to reorder.'));
    label(add,tr('Добавить фото','Add photos'));
    label(quality,tr('Качество только для этой отправки','Quality for this send only'));
    label(levels[0],tr('SD · Сжатие по настройкам','SD · Use saved compression'));
    label(levels[1],tr('HD · Оригиналы без сжатия','HD · Uncompressed originals'));
    label(discard,tr('Убрать фото','Remove photo'));
  };

  const animations = new WeakMap();
  const animate = (el, from, to = {transform:'none',opacity:1}, duration = 245) => {
    if (!moving()) return;
    animations.get(el)?.cancel();
    animations.set(el,el.animate([from,to],{duration,easing:'cubic-bezier(.2,.78,.22,1)'}));
  };
  const bounds = () => {
    const positions = new Map();
    if (moving()) for (const {tile,shot} of entries.values()) {
      for (const node of [tile,shot]) if (node.isConnected) positions.set(node,node.getBoundingClientRect());
    }
    return positions;
  };
  const settle = positions => {
    if (!moving()) return;
    // Clear our old transforms together. Alternating animation cancellation
    // and measurement caused a style flush per cell on a fast drag.
    const changes = [], visible = [];
    for (const {tile,shot} of entries.values()) for (const node of [tile,shot]) {
      if (!node.isConnected || node === drag?.tile) continue;
      animations.get(node)?.cancel();
      animations.delete(node);
      visible.push(node);
    }
    for (const node of visible) {
      const prior = positions.get(node);
      const after = node.getBoundingClientRect();
      if (!after.width || !after.height || after.bottom <= 0 || after.top > innerHeight || after.right <= 0 || after.left > innerWidth) continue;
      if (!prior?.width) changes.push([node,{transform:'translateY(8px) scale(.92)',opacity:0}]);
      else {
        const dx = prior.x - after.x, dy = prior.y - after.y;
        if (Math.abs(dx)+Math.abs(dy)+Math.abs(prior.width-after.width)+Math.abs(prior.height-after.height) < 1) continue;
        changes.push([node,{transform:`translate(${dx}px,${dy}px) scale(${prior.width/after.width},${prior.height/after.height})`}]);
      }
    }
    for (const [node,from] of changes) animate(node,from,undefined,drag ? 145 : 255);
  };
  const place = (parent, node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node,parent.children[index] || null);
  };

  const newEntry = item => {
    const tile = create('div','photo-tile'), thumb = create('button','photo-thumb');
    const mark = create('button','photo-mark');
    const shot = create('button','photo-shot');
    tile.dataset.photoId = shot.dataset.photoId = item.id;
    thumb.type = mark.type = shot.type = 'button';
    mark.innerHTML = icon('plus');
    thumb.setAttribute('aria-keyshortcuts','Shift+F10 Alt+ArrowLeft Alt+ArrowRight');
    shot.setAttribute('aria-keyshortcuts','Shift+F10');
    tile.append(thumb,mark);
    for (const target of [shot,thumb]) {
      const img = create('img','photo-image');
      img.alt = ''; img.decoding = 'async'; img.draggable = false;
      img.onerror = () => target.classList.add('is-unavailable');
      img.onload = () => target.classList.remove('is-unavailable');
      target.append(img);
    }
    return {tile,shot,mark,thumb,item,selected:true};
  };
  const dispose = e => {
    e.tile.remove(); e.shot.remove();
    if (e.url) URL.revokeObjectURL(e.url);
    if (!e.selected) release(e.item);
    entries.delete(e.item.id);
  };
  const loadImage = e => {
    const {item,thumb,shot} = e;
    const job = getPreparation(item);
    const data = job?.result;
    // The upload pipeline already decodes one file at a time. During a large
    // selection never start a second parallel decode of 20 camera originals.
    const full = Boolean(selected.length === 1 && e.selected && data?.preview);
    const blob = full ? data.preview : data?.thumbnail;
    const wait = job?.pending && (item.file.size > 1024*1024 || (entries.size > 4 && item.file.size > 96*1024));
    const source = blob || (wait ? null : item.file);
    // Copying bytes for Android storage changes Blob identity, not pixels.
    // Keep the painted URL unless quality or the display size changes.
    const retained = blob && e.job === job && e.full === full && e.url && !shot.classList.contains('is-unavailable');
    if (e.source !== source && source && !retained) {
      const old = e.url;
      e.source = source; e.job = job; e.full = full;
      e.url = blob ? URL.createObjectURL(blob) : '';
      thumb.firstElementChild.src = e.url || item.previewUrl;
      if (old) URL.revokeObjectURL(old);
    }
    shot.classList.toggle('is-pending',!source && !e.source);
    e.tile.classList.toggle('is-pending',!source && !e.source);
    shot.dataset.unavailable = tr('Нет превью','No preview');
    e.tile.classList.toggle('has-error',e.selected && Boolean(job?.failed));
    e.dimensions = data?.width && data?.height ? {width:data.width,height:data.height} : {};
  };


  // The strip and the expanded grid already show the selected order. Only
  // mount the second image layer when it is the sole visible way to review.
  const drawAlbum = () => {
    const single = solo();
    rack.hidden = single || mode === 'album';
    stage.hidden = !rack.hidden || mode === 'folded';
    if (stage.hidden || !single || frozen) discard.remove();
    if (stage.hidden) {
      if (live.childElementCount) {
        for (const shot of live.children) shot.firstElementChild.removeAttribute('src');
        live.replaceChildren();
      }
      return;
    }
    if (single && stage.parentNode !== root) root.prepend(stage);
    if (!single && stage.parentNode === root) rack.before(stage);
    const cells = selected.map(item => entries.get(item.id));
    const sizes = cells.map(e => e.dimensions || {});
    const slots = cells.length ? layout(sizes) : [];
    let inverse = 0, units = 0;
    cells.forEach(({shot,item,thumb},index) => {
      const src = thumb.firstElementChild.getAttribute('src');
      if (src && src !== shot.firstElementChild.getAttribute('src')) shot.firstElementChild.src = src;
      const {width,height} = sizes[index];
      const {span,ratio} = slots[index];
      const aspect = cells.length === 1 ? (width && height ? width / height : 1.2) : ratio;
      if (!units) inverse += span / (6*aspect);
      units = (units+span)%6;
      shot.style.gridColumnEnd = 'span ' + span;
      shot.style.aspectRatio = String(aspect);
      shot.classList.toggle('is-concealed',!!item.spoiler);
      surface.conceal(shot,!!item.spoiler,revealing === item.id);
      label(shot,tr('Открыть фото ','Open photo ') + (index + 1) + (item.spoiler ? tr(', спойлер',', spoiler') : ''));
      place(live,shot,index);
    });
    live.style.setProperty('--photo-shape',String(inverse ? 1/inverse : 1));
    live.classList.toggle('is-single',cells.length === 1);
    if (single && !frozen && !discard.isConnected) live.append(discard);
  };
  const updateHead = () => {
    const count = selected.length;
    const name = tr(count + ' фото', count + (count === 1 ? ' photo' : ' photos'));
    const folded = mode === 'folded', grid = mode === 'grid', review = mode === 'album';
    const single = solo();
    root.classList.toggle('is-solo',single);
    root.dataset.mode = mode;
    const sending = Boolean(progress?.total);
    const step = Math.min(progress?.total || 0,Math.max(progress?.index || 0,1));
    setText(find('.photo-count strong'),sending ? tr('Подготовка ','Preparing ') + step + '/' + progress.total
      : review ? tr('Назад','Back') : name);
    const detail = find('.photo-count small');
    const ready = selected.map(item => getPreparation(item)?.result);
    const info = limitError ? tr('Лимит ','Limit ') + limit : count && ready.every(Boolean)
      ? formatSize(ready.reduce((sum,item)=>sum + (item.fileSize || item.file.size),0)) : '';
    setText(detail,sending || !info ? '' : '· ' + info);
    const canReview = !folded && !single && !!count;
    const glyph = review ? 'chevron-left' : canReview ? 'image' : 'chevron-down';
    if (summaryIcon.getAttribute('href') !== '#icon-' + glyph) summaryIcon.setAttribute('href','#icon-' + glyph);
    label(summary, name + ' · ' + (!count ? tr('Закрыть','Close') : folded ? tr('Развернуть','Expand') :
      review ? tr('Назад к выбору фото','Back to selection') : canReview ? tr('Посмотреть альбом','Review album') : tr('Свернуть','Collapse')));
    summary.setAttribute('aria-expanded',String(canReview ? review : !folded));
    const gridButton = action('grid');
    label(gridButton,grid ? tr('Показать ленту','Show filmstrip') : tr('Развернуть сетку','Expand grid'));
    gridButton.setAttribute('aria-expanded',String(grid));
    gridButton.hidden = sending || single;
    cancel.hidden = !sending;
    cancel.disabled = !!progress?.cancelled;
    if (sending) setText(cancel,cancel.disabled ? tr('Отменяем…','Cancelling…') : tr('Отменить','Cancel'));
    const fallback = getCompression();
    const picked = qualityKey(count ? selected[0].compression ?? fallback : preset ?? fallback);
    const mixed = selected.some(item => qualityKey(item.compression ?? fallback) !== picked);
    quality.dataset.value = mixed ? 'mixed' : picked;
    quality.hidden = sending;
    levels.forEach((level,index) => {
      const checked = level.dataset.quality === quality.dataset.value;
      level.setAttribute('aria-checked',String(checked));
      level.tabIndex = checked || (mixed && index === 0) ? 0 : -1;
      level.disabled = frozen;
    });
    add.disabled = frozen || count >= limit;
    add.hidden = sending || count >= limit;
  };
  const showSpoiler = (anchor,focus = false) => {
    const id = anchor.closest('[data-photo-id]')?.dataset.photoId;
    const entry = entries.get(id);
    if (!canEdit() || !entry?.selected || !anchor.isConnected) return;
    if (context?.anchor === anchor) return;
    context?.close();
    const hidden = !!entry.item.spoiler;
    spoiler.setAttribute('aria-pressed',String(hidden));
    setText(spoiler, hidden ? tr('Снять спойлер','Remove spoiler') : tr('Скрыть под спойлер','Hide with spoiler'));
    const close = surface.present(anchor,menu,{focus,onClose:()=>{context=null;}});
    context = {id,anchor,close};
  };
  const refresh = (key, atLimit) => {
    if (dirtyFrame) { cancelAnimationFrame(dirtyFrame); dirtyFrame = 0; }
    if (owner !== key || !current()) return;
    limitError = atLimit;
    for (const entry of entries.values()) loadImage(entry);
    if (!drag?.moving) drawAlbum();
    updateHead();
  };
  const queueRefresh = (key, atLimit) => {
    if (owner !== key || dirtyFrame) return;
    dirtyFrame = requestAnimationFrame(()=>refresh(key,atLimit));
  };
  const reveal = id => {
    const tile = entries.get(id)?.tile;
    if (!tile || mode === 'folded') return;
    const view = rack.getBoundingClientRect(), cell = tile.getBoundingClientRect();
    if (mode === 'grid') {
      if (cell.bottom > view.bottom) rack.scrollTop += cell.bottom-view.bottom;
      else if (cell.top < view.top) rack.scrollTop += cell.top-view.top;
    } else {
      if (cell.right > view.right) rack.scrollLeft += cell.right-view.right;
      else if (cell.left < view.left) rack.scrollLeft += cell.left-view.left;
    }
  };

  const reset = () => {
    if (dirtyFrame) { cancelAnimationFrame(dirtyFrame); dirtyFrame = 0; }
    stopDrag(false);
    context?.close();
    for (const e of entries.values()) dispose(e);
    selected = []; owner = undefined; preset = undefined; mode = 'film'; reviewReturn = null;
    rack.scrollLeft = rack.scrollTop = 0;
  };
  let pendingDrop;
  const render = state => {
    if (state.owner !== owner) reset();
    const first = owner === undefined;
    if (locale !== getLocale()) localize();
    if (drag && (state.locked || selected !== state.items)) stopDrag(false);
    const positions = first || state.locked || drag ? null : pendingDrop?.positions || bounds();
    owner = state.owner; frozen = state.locked; progress = state.preparation;
    selected = state.items;
    // An explicit choice travels with a restored album, including originals (false).
    if (first && selected.length && selected.every(item=>item.compression === selected[0].compression)) {
      preset = selected[0].compression;
    }
    const ids = new Set(selected.map(item=>item.id));
    const added = selected.filter(item=>!entries.has(item.id));
    if (added.length && (mode === 'folded' || mode === 'album')) {
      mode = reviewReturn?.mode || 'film';
      reviewReturn = null;
    }
    if (context && (frozen || !ids.has(context.id) || added.length)) context.close();
    for (const [id,e] of entries) {
      if (!ids.has(id) && e.selected) dispose(e);
      else if (!ids.has(id) && (frozen || entries.size + added.length > limit)) dispose(e);
    }
    for (const item of selected) {
      if (!entries.has(item.id)) entries.set(item.id,newEntry(item));
      const e = entries.get(item.id);
      e.item = item; e.selected = true;
    }
    // Moving the first photo to the end should move one DOM node, not
    // detach and reinsert each neighbour. Keep unchecked slots fixed below.
    if (pendingDrop && entries.size === selected.length) {
      const index = selectedIndex(pendingDrop.id);
      if (index >= 0) rack.insertBefore(entries.get(pendingDrop.id).tile,entries.get(selected[index+1]?.id)?.tile || null);
    }
    // Unchecked cells stay under the finger. Reorders permute only selected
    // slots, so unchecking a frame doesn't make the next target jump.
    const sequence = [...rack.querySelectorAll('.photo-tile')].map(el=>entries.get(el.dataset.photoId)).filter(Boolean);
    for (const item of added) sequence.push(entries.get(item.id));
    let index = 0;
    sequence.forEach((entry,i)=>{
      const e = entry.selected ? entries.get(selected[index++].id) : entry;
      const {tile,thumb,mark,item,shot} = e;
      place(rack,tile,i);
      const number = e.selected ? String(index) : '';
      if (!e.selected) shot.remove();
      mark.disabled = frozen;
      surface.conceal(thumb,!!item.spoiler,revealing === item.id);
      tile.classList.toggle('is-checked',e.selected);
      tile.classList.toggle('is-concealed',!!item.spoiler);
      tile.classList.toggle('is-busy',!!progress && e.selected && progress.index === index);
      label(mark,e.selected ? tr('Убрать фото ','Remove photo ') + number : tr('Вернуть фото ','Restore photo ') + (i+1));
      label(thumb,tr('Открыть фото ','Open photo ') + (e.selected ? number : i+1)
        + (item.spoiler ? tr(', спойлер',', spoiler') : ''));
    });
    if (solo() && (mode === 'grid' || mode === 'album')) mode = 'film';
    refresh(owner,state.limitError);
    if (!first && added.length) reveal(added[0].id);
    if (first) animate(root,{transform:'translateY(18px)',opacity:0});
    else if (positions) settle(positions);
  };
  const fold = () => {
    for (const e of entries.values()) if (!e.selected) dispose(e);
    if (!selected.length) { reset(); onClose(); return; }
    changeMode('folded');
  };
  const changeMode = next => {
    if (next === mode) return;
    const positions = bounds(), oldTop = head.getBoundingClientRect().top;
    const previous = mode === 'album' ? reviewReturn : null;
    reviewReturn = next === 'album' ? {mode, x:rack.scrollLeft, y:rack.scrollTop} : null;
    context?.close();
    mode = next;
    updateHead(); drawAlbum();
    if (previous?.mode === mode) {
      rack.scrollTo({left:previous.x,top:previous.y,behavior:'instant'});
    } else {
      rack.scrollTop = rack.scrollLeft = stage.scrollTop = 0;
      if (!rack.hidden) reveal(selected[0]?.id);
    }
    if (mode === 'folded') animate(head,{transform:`translateY(${Math.max(-55,oldTop-head.getBoundingClientRect().top)}px)`});
    else settle(positions);
    if (mode === 'album' || previous) animate(rack.hidden ? live : rack,{transform:'translateY(8px)',opacity:.65});
  };
  const toggle = e => {
    if (!canEdit()) return;
    if (e.selected) {
      e.selected = false;
      if (!onChange(owner,selected.filter(item=>item.id!==e.item.id))) e.selected = true;
      else if (!selected.length && mode !== 'grid') fold();
    } else if (selected.length < limit) {
      const item = preset === undefined ? e.item : {...e.item,compression:preset};
      onChange(owner,[...selected,item]);
    }
  };
  const move = (id, direction) => {
    const index = selectedIndex(id), target = index + direction;
    if (!canEdit() || index < 0 || target < 0 || target >= selected.length) return;
    const next = selected.slice();
    next.splice(target,0,...next.splice(index,1));
    if (onChange(owner,next)) reveal(id);
  };
  const chooseQuality = value => {
    if (!canEdit() || value === quality.dataset.value) return;
    const previous = preset;
    preset = value === 'hd' ? false : getCompression(true);
    if (!selected.length) return updateHead();
    if (!onChange(owner,selected.map(item=>({...item,compression:preset})))) preset = previous;
  };

  root.addEventListener('click',event=>{
    const button = event.target.closest('button');
    if (!button || !current() || button.disabled || button === cancel) return;
    if (suppressClick && event.detail) { event.preventDefault(); return; }
    if (button.dataset.quality) return chooseQuality(button.dataset.quality);
    const id = button.closest('[data-photo-id]')?.dataset.photoId;
    const e = entries.get(id);
    if (e) {
      if (button === e.mark) return toggle(e);
      if (context?.anchor === button) { context.close(); return; }
      return openPhoto(e.item,button);
    }
    const what = button.dataset.photoAction;
    if ((what === 'grid' || what === 'fold') && document.documentElement.hasAttribute('data-composer-keyboard')) {
      dismissMobileKeyboard?.();
      if (what === 'fold') return changeMode('film');
    }
    if (what === 'grid') return !selected.length ? fold() : changeMode(mode === 'grid' ? 'film' : 'grid');
    if (what === 'fold') {
      if (mode === 'folded') return changeMode('film');
      if (mode === 'album') return changeMode(reviewReturn.mode);
      return !solo() && selected.length ? changeMode('album') : fold();
    }
    if (!canEdit()) return;
    if (what === 'add') { onPick(); return; }
    if (what === 'spoiler' && context) {
      const {id,close} = context;
      close(!event.detail);
      if (!entries.get(id)?.selected) return;
      revealing = id;
      try { onChange(owner,selected.map(item=>item.id === id ? {...item,spoiler:!item.spoiler} : item)); }
      finally { revealing = ''; }
    }
    if (button === discard && solo()) {
      const removed = selected[0];
      if (onChange(owner,[])) { release(removed); fold(); }
    }
  });
  const back = () => {
    if (drag) stopDrag(false);
    else if (context) context.close(true);
    else if (mode === 'album') changeMode(reviewReturn.mode);
    else if (mode === 'grid') changeMode('film');
    else if (mode !== 'folded') fold();
    else return false;
    return true;
  };
  root.addEventListener('cancel',event=>{ if (back()) event.preventDefault(); });
  root.addEventListener('keydown',event=>{
    if (event.target.matches('.photo-thumb,.photo-shot') &&
      (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault(); event.stopPropagation();
      showSpoiler(event.target,true);
      return;
    }
    if (event.target.dataset.quality && ['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Home','End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const target = event.key === 'Home' ? levels[0] : event.key === 'End' ? levels[1] :
        event.target === levels[0] ? levels[1] : levels[0];
      chooseQuality(target.dataset.quality);
      target.focus({preventScroll:true});
      return;
    }
    if (event.key === 'Escape' && back()) { event.preventDefault(); event.stopPropagation(); }
    if (event.target === summary && event.key === 'ArrowDown') { event.preventDefault(); fold(); }
    const tile = event.target.closest('.photo-tile');
    if (tile && event.altKey && ['ArrowLeft','ArrowRight'].includes(event.key)) {
      event.preventDefault();
      move(tile.dataset.photoId,event.key === 'ArrowLeft' ? -1 : 1);
      event.target.focus({preventScroll:true});
    }
  });

  // A swipe scrolls. A stationary hold shows the one action. Movement
  // after pickup takes over the same pointer without changing the draft.
  const drawDrag = (now = performance.now()) => {
    frame = 0;
    const d = drag;
    if (!d?.moving) return;
    if (!d.tile) {
      const delta = Math.max(-62, Math.min(62,(d.y-d.y0)*.55));
      if (moving()) root.style.transform = `translateY(${delta}px)`;
      return;
    }
    const grid = mode === 'grid', view = rack.getBoundingClientRect();
    const axis = grid ? 'scrollTop' : 'scrollLeft';
    const before = rack[axis];
    const edge = (grid ? Math.min(view.height/4,36) : 32);
    const start = grid ? d.y - view.top : d.x - view.left;
    const end = grid ? view.bottom - d.y : view.right - d.x;
    const speed = Math.min(1, Math.max(0,1-Math.min(start,end)/edge));
    const elapsed = d.lastFrame ? Math.max(0,Math.min(32,now-d.lastFrame)) : 16;
    d.lastFrame = now;
    if (speed) rack[axis] = Math.min(d.range,Math.max(0,before + (start < end ? -1 : 1) * speed * .6 * elapsed));
    if (before !== rack[axis]) frame = requestAnimationFrame(drawDrag);
    // Keep layout fixed until drop. Measure once on pickup and translate
    // just the cells between the old and proposed indices on each crossing.
    const left = view.left-rack.scrollLeft, top = view.top-rack.scrollTop;
    const x = Math.max(view.left+2,Math.min(view.right-2,d.x)) - left;
    const y = Math.max(view.top+2,Math.min(view.bottom-2,d.y)) - top;
    let target = d.slots.findIndex(s => x >= s.x && x <= s.right && y >= s.y && y <= s.bottom);
    const last = d.slots[d.slots.length-1];
    if (target < 0 && grid && y >= last.y && x > last.right) target = d.slots.length-1;
    const from = d.order.findIndex(item=>item.id===d.id);
    if (target >= 0 && target !== from) {
      d.order.splice(target,0,...d.order.splice(from,1));
      for (let i=Math.min(from,target);i<=Math.max(from,target);i++) {
        const id = d.order[i].id, e = entries.get(id);
        if (id !== d.id) {
          const initial = d.origins.get(id), to = d.slots[i];
          e.tile.style.transform = `translate3d(${to.x-initial.x}px,${to.y-initial.y}px,0)`;
        }
      }
    }
    // Transforms affect scrollable overflow. Bound the lifted cell to the
    // original content, otherwise holding at the last row grows it forever.
    const origin = d.origins.get(d.id);
    const dx = Math.min(d.maxX, Math.max(0,d.x - d.anchorX - left)) - origin.x;
    const dy = Math.min(d.maxY, Math.max(0,d.y - d.anchorY - top)) - origin.y;
    d.tile.style.transform = `translate3d(${dx}px,${dy}px,0)`;
  };
  const stopDrag = commit => {
    if (!drag) return;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const d = drag;
    clearTimeout(d.timer);
    if (commit && d.moving && d.tile && d.moved) {
      drawDrag();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
    drag = null;
    if (root.hasPointerCapture(d.pointer)) root.releasePointerCapture(d.pointer);
    if (!d.moving) return;
    suppressClick = true;
    if (!commit) context?.close();
    else if (d.anchor && !d.moved && !d.offTarget) showSpoiler(d.anchor);
    if (d.anchor && !d.tile) return;
    if (!d.tile) {
      const dy = d.y - d.y0;
      root.style.transform = '';
      if (commit && Math.abs(dy) > 30) {
        if (dy < 0) changeMode(mode === 'folded' || solo() ? 'film' : 'grid');
        else if (mode === 'grid') changeMode('film');
        else fold();
      }
      return;
    }
    const positions = d.moved ? bounds() : null;
    rack.classList.remove('is-sorting');
    d.tile.classList.remove('is-dragging');
    if (!d.moved) return;
    for (const e of entries.values()) e.tile.style.transform = '';
    const changed = selected.some((item,i)=>item !== d.order[i]);
    if (commit && changed && canEdit()) {
      pendingDrop = {positions,id:d.id};
      try { if (onChange(owner,d.order)) { reveal(d.id); return; } }
      finally { pendingDrop = null; }
    }
    settle(positions);
  };
  const beginDrag = d => {
    if (drag !== d) return;
    if (!current() || !root.isConnected || document.hidden || (d.tile && (!canEdit() || !d.tile.offsetWidth))) {
      stopDrag(false); return;
    }
    try { root.setPointerCapture(d.pointer); }
    catch { stopDrag(false); return; }
    d.moving = true;
    // Let a drag start at pickup. Show the spoiler option only for a
    // stationary hold, so the menu doesn't flash on every reorder.
    if (d.anchor) d.timer = setTimeout(()=>{
      if (drag === d && !d.moved && !d.offTarget) showSpoiler(d.anchor);
    },165);
    if (!d.tile) return;
    const tiles = [...rack.querySelectorAll('.photo-tile')];
    let width = rack.clientWidth, height = rack.clientHeight;
    d.origins = new Map();
    d.slots = tiles.map(tile => {
      const x = tile.offsetLeft, y = tile.offsetTop, right = x+tile.offsetWidth, bottom = y+tile.offsetHeight;
      width = Math.max(width,right); height = Math.max(height,bottom);
      if (!entries.get(tile.dataset.photoId).selected) return null;
      const slot = {x,y,right,bottom};
      d.origins.set(tile.dataset.photoId,slot);
      return slot;
    }).filter(Boolean);
    d.maxX = width-d.tile.offsetWidth;
    d.maxY = height-d.tile.offsetHeight;
    d.range = mode === 'grid' ? height-rack.clientHeight : width-rack.clientWidth;
    for (const tile of tiles) animations.get(tile)?.cancel();
    d.tile.classList.add('is-dragging');
  };
  // Touch-action can't be changed retroactively after pointerdown. Claim
  // only moves for a completed hold, leaving normal swipes to the WebView.
  root.addEventListener('touchmove',event=>{
    if (event.touches.length > 1) { stopDrag(false); return; }
    if (drag?.anchor && drag.moving && event.cancelable) event.preventDefault();
  },{passive:false});
  root.addEventListener('contextmenu',event=>{
    const anchor = event.target.closest('.photo-thumb,.photo-shot');
    if (!anchor && !event.target.closest('.photo-mark,.photo-tile')) return;
    event.preventDefault();
    if (anchor && !drag && !suppressClick) showSpoiler(anchor);
  });
  root.addEventListener('pointerdown',event=>{
    if (drag && !event.isPrimary) { stopDrag(false); return; }
    suppressClick = false;
    if (drag || !event.isPrimary || event.button !== 0 || !current()) return;
    const mark = event.target.closest('.photo-mark');
    const anchor = event.target.closest('.photo-thumb,.photo-shot');
    if (!anchor && !mark && !event.target.closest('.photo-count,.photo-grip')) return;
    if (anchor && (!canEdit() || selectedIndex(anchor.closest('[data-photo-id]').dataset.photoId)<0)) return;
    const tile = selected.length>1 ? anchor?.closest('.photo-tile') : null;
    const rect = tile?.getBoundingClientRect();
    drag = {pointer:event.pointerId, tile, anchor, mark, id:tile?.dataset.photoId, order:selected.slice(),
      x0:event.clientX,y0:event.clientY,x:event.clientX,y:event.clientY,
      anchorX:rect && event.clientX-rect.x,anchorY:rect && event.clientY-rect.y};
    if (anchor) {
      const press = drag;
      press.timer = setTimeout(()=>beginDrag(press),320);
    } else if (mark) {
      // A long press on the corner isn't a request to discard anything.
      drag.timer = setTimeout(()=>{ suppressClick = true; },485);
    }
  });
  root.addEventListener('pointermove',event=>{
    const d = drag;
    if (!d || event.pointerId !== d.pointer) return;
    d.x = event.clientX; d.y = event.clientY;
    if (!d.moved) {
      if (Math.hypot(d.x-d.x0,d.y-d.y0)<8) return;
      if (d.mark || (d.anchor && !d.moving)) { suppressClick = true; stopDrag(false); return; }
      if (!d.moving) beginDrag(d);
      if (!d.moving) return;
      context?.close();
      if (d.anchor && !d.tile) { d.offTarget = true; return; }
      if (d.tile) rack.classList.add('is-sorting');
      d.moved = true;
    }
    if (!frame) frame = requestAnimationFrame(drawDrag);
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture','pointerleave']) {
    root.addEventListener(type,event=>{
      if (drag?.pointer !== event.pointerId) return;
      if (type === 'pointerleave' && drag.moving) return;
      if (type === 'lostpointercapture' && event.target !== root) return;
      if (type === 'pointerup') { drag.x = event.clientX; drag.y = event.clientY; }
      else suppressClick = true;
      stopDrag(type === 'pointerup');
    });
  }

  const captureSendMotion = clientId => {
    if (!clientId || !current() || !selected.length || mode === 'folded' || !moving()) return null;
    const from = (solo() ? live : rack.hidden ? stage : rack).getBoundingClientRect(), key = owner;
    if (!from.width || !from.height) return null;
    // Animate only the newly painted album in its final clipping container.
    // No screenshot, unmasked clone or timer touches the user's photos.
    return () => requestAnimationFrame(() => {
      if (key !== currentKey() || !moving()) return;
      const row = messageArea?.querySelector(`[data-message-id="pending-${CSS.escape(clientId)}"]`);
      const target = row?.querySelector('.message-media-album, .attachment-image');
      if (!target) return;
      const to = target.getBoundingClientRect(), view = messageArea.getBoundingClientRect();
      if (!to.width || !to.height || to.bottom < view.top || to.top > view.bottom) return;
      // A narrow portrait or short filmstrip must not pop out larger than
      // the message. Extra-tall albums enter locally so the visible end of
      // a long album never flies in from outside the chat.
      if (to.height > view.height) {
        target.animate([{transform:'translateY(12px)',opacity:.75},{transform:'none',opacity:1}],
          {duration:220,easing:'ease-out'});
        return;
      }
      const scale = Math.min(1,from.width/to.width,from.height/to.height);
      const x = from.x + from.width/2 - to.x - to.width/2;
      const y = from.y + from.height/2 - to.y - to.height/2;
      target.animate([{transform:`translate(${x}px,${y}px) scale(${scale})`,opacity:.6},{transform:'none',opacity:1}],
        {duration:320,easing:'cubic-bezier(.2,.76,.2,1)'});
    });
  };

  host.classList.add('has-photo-composer');
  host.append(root);
  return {render,queueRefresh,reset,captureSendMotion,
    takePreview: item => {
      const e = entries.get(item.id);
      if (!current() || !e?.selected || e.item.file !== item.file) return null;
      const image = e.thumb.firstElementChild;
      image.onload = image.onerror = null;
      image.className = '';
      if (e.url) {
        // A mixed draft reuses the decoded thumbnail. Move ownership of
        // that URL to the regular attachment instead of revoking it here.
        release(item);
        item.previewUrl = e.url;
        e.url = '';
      }
      return image;
    },
    hasSelection:key=>key === owner && entries.size > 0,
    quality:key=>key === owner ? preset : undefined,
    destroy:()=>{ closed=true; reset(); root.remove(); host.classList.remove('has-photo-composer'); },
  };
};
})();
