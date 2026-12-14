(() => {
  'use strict';
  const catalog = [
    ['classic', 'Такт', 'Takt', 'Знакомый двойной сигнал', 'The original two-note tone'],
    ['drop', 'Капля', 'Drop', 'Короткий и округлый', 'Short and rounded'],
    ['crystal', 'Кристалл', 'Crystal', 'Светлый стеклянный звон', 'A bright glass chime'],
    ['velvet', 'Бархат', 'Velvet', 'Тёплый и мягкий', 'Warm and soft'],
    ['orbit', 'Орбита', 'Orbit', 'Воздушный электронный перелив', 'An airy electronic shimmer'],
    ['pulse', 'Пульс', 'Pulse', 'Три чёткие ноты · для шумной обстановки', 'Three clear notes · for noisy surroundings'],
    ['north', 'Север', 'North', 'Три лёгкие ноты по восходящей', 'Three light, rising notes'],
    ['dew', 'Капля росы', 'Dewdrop', 'Две ноты от высокой к низкой', 'Two falling notes'],
    ['dusk', 'Сумерки', 'Dusk', 'Тёплое трезвучие', 'A warm arpeggio'],
    ['spark', 'Искра', 'Spark', 'Один короткий мягкий звук', 'A single soft pluck'],
  ];
  if (globalThis.TaktFirebasePush?.getNotificationTone) catalog.unshift(
    ['system', 'Системный', 'System', 'Звук, выбранный в Android', 'The sound chosen in Android']);
  const normalize = id => catalog.some(tone => tone[0] === id) ? id : 'classic';
  const key = 'takt.notificationTone';
  const selected = () => {
    try {
      const native = globalThis.TaktFirebasePush?.getNotificationTone?.();
      return normalize(native || localStorage.getItem(key));
    } catch { return 'classic'; }
  };
  const select = id => {
    if (normalize(id) !== id) throw new Error('Unknown notification tone');
    const old = localStorage.getItem(key);
    localStorage.setItem(key, id);
    try {
      if (globalThis.TaktFirebasePush?.setNotificationTone?.(id) === false) throw new Error('Native sound preference was not saved');
    } catch (error) {
      if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
      throw error;
    }
  };
  // Resolve beside this script: works in VPS, packaged apps and /assets hosting.
  const assetRoot = new URL('../sounds/', document.currentScript.src);
  const players = new Map();
  let preview = null, incoming = null;
  const player = (id, isPreview) => {
    const key = `${id}:${isPreview}`;
    if (!players.has(key)) {
      const audio = new Audio(new URL(`${normalize(id)}-v1.wav`, assetRoot));
      audio.preload = 'auto';
      // Keep phone/channel loudness unchanged; desktop previews and messages
      // use the same comfortable level as native playback (about -10 dB).
      audio.volume = globalThis.TaktFirebasePush || /Android|iPhone|iPad/i.test(globalThis.navigator?.userAgent || '') ? 1 : .32;
      players.set(key, audio);
    }
    return players.get(key);
  };
  const stopPreview = () => {
    try { globalThis.TaktFirebasePush?.stopNotificationTonePreview?.(); } catch { /* Closing the picker must remain available. */ }
    if (preview) { preview.pause(); preview.currentTime = 0; preview = null; }
  };
  const play = async (id = selected(), isPreview = false) => {
    if (id === 'system' && isPreview) {
      stopPreview();
      if (!globalThis.TaktFirebasePush?.previewSystemNotificationTone?.()) throw new Error('System channel is silent');
      return;
    }
    const audio = player(id === 'system' ? 'classic' : id, isPreview);
    if (isPreview) { stopPreview(); preview = audio; }
    else { if (incoming) incoming.pause(); incoming = audio; }
    audio.currentTime = 0;
    await audio.play();
  };
  const open = ({app, openDialog, tr, icon, notify}) => {
    const trigger = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'notification-sound-dialog';
    dialog.setAttribute('aria-labelledby', 'notification-sound-title');
    const shell = document.createElement('section');
    shell.className = 'dialog-shell notification-sound-shell';
    const header = document.createElement('header'); header.className = 'dialog-header';
    const title = document.createElement('h2'); title.id = 'notification-sound-title';
    title.textContent = tr('Звук уведомлений', 'Notification sound');
    const close = document.createElement('button'); close.type = 'button';
    close.setAttribute('aria-label', tr('Закрыть', 'Close')); close.innerHTML = icon('close');
    close.addEventListener('click', () => dialog.close()); header.append(title, close);
    const description = document.createElement('p'); description.className = 'notification-sound-hint';
    description.textContent = tr('Выберите сигнал для этого устройства. Кнопка ▶ позволяет послушать, не меняя выбор.',
      'Choose a tone for this device. Use ▶ to listen without changing your selection.');
    const list = document.createElement('div'); list.className = 'notification-sound-list';
    list.setAttribute('role', 'radiogroup'); list.setAttribute('aria-label', title.textContent);
    const update = () => list.querySelectorAll('[role="radio"]').forEach(button => {
      const active = button.dataset.tone === selected();
      button.setAttribute('aria-checked', String(active)); button.tabIndex = active ? 0 : -1;
    });
    for (const [id, ru, en, hintRu, hintEn] of catalog) {
      const row = document.createElement('div'); row.className = 'notification-sound-row';
      const choice = document.createElement('button'); choice.type = 'button'; choice.dataset.tone = id;
      choice.className = 'notification-sound-choice'; choice.setAttribute('role', 'radio');
      const copy = document.createElement('span');
      const name = document.createElement('strong'); name.textContent = tr(ru, en);
      const hint = document.createElement('small'); hint.textContent = tr(hintRu, hintEn);
      copy.append(name, hint);
      const mark = document.createElement('span'); mark.className = 'notification-sound-mark'; mark.setAttribute('aria-hidden','true');
      mark.textContent = '✓'; choice.append(copy, mark);
      choice.addEventListener('click', () => {
        try { select(id); update(); if (id !== 'system') player(id, false); }
        catch { notify(tr('Не удалось сохранить звук. Попробуйте ещё раз.', 'Could not save the tone. Please try again.')); }
      });
      const listen = document.createElement('button'); listen.type = 'button'; listen.className = 'notification-sound-preview';
      listen.setAttribute('aria-label', tr(`Послушать: ${ru}`, `Preview: ${en}`)); listen.innerHTML = icon('play');
      listen.addEventListener('click', () => {
        void play(id, true).catch(error => {
          // Stopping a preview to start another intentionally rejects play().
          if (error?.name !== 'AbortError') notify(tr('Не удалось воспроизвести звук.', 'Could not play the tone.'));
        });
      });
      row.append(choice, listen); list.append(row);
    }
    list.addEventListener('keydown', event => {
      if (!event.target.matches('[role="radio"]') || !['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      event.preventDefault(); const options = [...list.querySelectorAll('[role="radio"]')];
      const step = ['ArrowDown','ArrowRight'].includes(event.key) ? 1 : -1;
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
        : (options.indexOf(event.target) + step + options.length) % options.length;
      options[index].click(); options[index].focus({preventScroll:true});
      options[index].scrollIntoView({block:'nearest'});
    });
    shell.append(header, description, list); dialog.append(shell); app.append(dialog); update();
    let backdrop = false;
    dialog.addEventListener('pointerdown', event => { backdrop = event.target === dialog; });
    dialog.addEventListener('click', event => { if (backdrop && event.target === dialog) dialog.close(); backdrop = false; });
    dialog.addEventListener('close', () => { stopPreview(); dialog.remove(); if (trigger?.isConnected) trigger.focus({preventScroll:true}); }, {once:true});
    openDialog(dialog);
    // The longer list can extend below the fold. Leave room for the sticky
    // mobile heading when Home or the arrow keys bring an earlier row back.
    shell.style.scrollPaddingTop = header.offsetHeight + 'px';
    list.querySelector('[aria-checked="true"]')?.scrollIntoView({block:'nearest'});
  };
  globalThis.TaktNotificationSounds = {catalog, normalize, selected, select, play, stopPreview, open};
  // Warm only the selected tone, even when more sounds join the catalog.
  if (!['classic','system'].includes(selected())) player(selected(), false);
})();
